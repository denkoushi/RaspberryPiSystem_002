import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AssemblyProcedureOverlayLayer, assemblyProcedureOverlayElementLabel } from '../AssemblyProcedureOverlayLayer';
import { KioskDocumentPageImage } from '../KioskDocumentPageImage';
import { DEFAULT_PROCEDURE_PAGE_ASPECT } from '../useAssemblyProcedurePageSize';

import { EditorIconButton } from './EditorIconButton';

import type { AssemblyProcedureDocumentPageDto, AssemblyProcedureOverlayAssetDto } from '../types';
import type { AssemblyProcedureOverlayBBox, AssemblyProcedureOverlayElement } from '@raspi-system/shared-types';
import type { ReactNode, RefObject } from 'react';

type Props = {
  elements: AssemblyProcedureOverlayElement[];
  pageIndex: number;
  pages?: AssemblyProcedureDocumentPageDto[];
  pageAspect?: number;
  onDuplicate: (id: string) => void;
  assets?: Record<string, AssemblyProcedureOverlayAssetDto>;
  selectedOverlayId: string | null;
  hiddenOverlayIds: Set<string>;
  onSelect: (id: string) => void;
  onBringForward: (id: string) => void;
  onSendBackward: (id: string) => void;
  onToggleHidden: (id: string) => void;
  readOnly: boolean;
  busy: boolean;
  locked?: boolean;
  materials?: ReactNode;
};

function previewBounds(bbox: AssemblyProcedureOverlayBBox, pageAspect: number) {
  const xRatio = Math.max(0, bbox.xRatio - bbox.widthRatio * 0.06);
  const yRatio = Math.max(0, bbox.yRatio - bbox.heightRatio * 0.06);
  const widthRatio = Math.min(1, bbox.xRatio + bbox.widthRatio * 1.06) - xRatio;
  const heightRatio = Math.min(1, bbox.yRatio + bbox.heightRatio * 1.06) - yRatio;
  const crop = { xRatio, yRatio, widthRatio, heightRatio };
  const ratio = widthRatio / heightRatio * pageAspect;
  const width = Math.min(224, 96 * ratio);
  const height = width / ratio;
  return { crop, width, height, ratio };
}

export const AssemblyProcedureDocumentEditorPartsPane = memo(function AssemblyProcedureDocumentEditorPartsPane({ elements, pageIndex, pages, pageAspect = DEFAULT_PROCEDURE_PAGE_ASPECT, onDuplicate, assets, selectedOverlayId, hiddenOverlayIds, onSelect, onBringForward, onSendBackward, onToggleHidden, readOnly, busy, locked = false, materials }: Props) {
  const [source, setSource] = useState<'current' | 'other' | 'material'>('current');
  const [ratios, setRatios] = useState<Record<string, number>>({});
  const paths = useMemo(() => new Map(pages?.map(page => [page.pageIndex, page.imageRelativePath])), [pages]);
  const sorted = useMemo(() => elements
    .map((element, index) => ({ element, index }))
    .sort((a, b) => b.element.zIndex - a.element.zIndex || b.index - a.index), [elements]);
  const currentRows = sorted.filter(({ element }) => element.pageIndex === pageIndex);
  const otherRows = sorted.filter(({ element }) => element.pageIndex !== pageIndex)
    .sort((a, b) => a.element.pageIndex - b.element.pageIndex);
  const rows = source === 'current' ? currentRows : otherRows;
  const unmeasuredPaths = source === 'other'
    ? new Set(otherRows.map(({ element }) => paths.get(element.pageIndex)).filter((path): path is string => Boolean(path && !ratios[path])))
    : [];
  const selectedRow = useRef<HTMLButtonElement | null>(null);
  const selectedIndex = rows.findIndex(({ element }) => element.id === selectedOverlayId);
  useEffect(() => {
    selectedRow.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedOverlayId, selectedIndex, source]);
  const disabled = selectedIndex < 0 || readOnly || busy;
  const hidden = selectedOverlayId != null && hiddenOverlayIds.has(selectedOverlayId);
  const pageNumbers = new Map<number, number>();
  const showCurrent = useCallback(() => setSource('current'), []);

  return <aside aria-label="部品" className="grid min-h-0 grid-rows-[56px_minmax(0,1fr)_auto] border-r border-[#27313b] bg-[#161c22]">
    {[...unmeasuredPaths].map(path => <KioskDocumentPageImage key={path} pageUrl={path} className="hidden" errorFallback={<></>}
      onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
        if (naturalWidth && naturalHeight) setRatios(current => ({ ...current, [path]: naturalWidth / naturalHeight }));
      }} />)}
    <div className="flex h-14 items-center gap-1 border-b border-[#27313b] px-2">
      <h2 className="whitespace-nowrap text-base font-black tracking-[0.06em]">部品</h2>
      <div role="group" aria-label="部品の表示元" className="flex w-max gap-0.5 rounded-lg border border-[#344252] p-[3px]">
        {(['current', 'other', 'material'] as const).map(value => <button key={value} type="button" disabled={locked} aria-pressed={source === value} onClick={() => setSource(value)} className={`h-[34px] whitespace-nowrap rounded-[5px] px-1.5 text-sm ${source === value ? 'bg-[#27313b] text-[#eef3f6]' : 'text-[#9fadb9]'}`}>
          {value === 'current' ? 'このページ' : value === 'other' ? 'ほか' : '素材'}{value !== 'material' ? <span className="ml-[5px] font-mono text-[#9fadb9]">{value === 'current' ? currentRows.length : otherRows.length}</span> : null}
        </button>)}
      </div>
    </div>
    <div role="listbox" aria-label={source === 'current' ? 'このページの部品' : source === 'other' ? 'ほかのページの部品' : '素材'} className="grid min-h-0 content-start gap-1.5 overflow-y-auto p-2">
      {source === 'material' ? materials : rows.map(({ element }, index) => {
        const pageStart = index === 0 || rows[index - 1].element.pageIndex !== element.pageIndex;
        const number = (pageNumbers.get(element.pageIndex) ?? 0) + 1;
        pageNumbers.set(element.pageIndex, number);
        return <PartRow key={element.id} element={element} number={number} pageStart={pageStart}
          pageAspect={source === 'current' ? pageAspect : ratios[paths.get(element.pageIndex) ?? ''] ?? DEFAULT_PROCEDURE_PAGE_ASPECT}
          source={source} selected={source === 'current' && element.id === selectedOverlayId}
          hidden={hiddenOverlayIds.has(element.id)} selectedRow={selectedRow} assets={assets}
          locked={locked} disabled={source === 'other' && (readOnly || busy)}
          onDuplicate={onDuplicate} onSelect={onSelect} onCopied={showCurrent} />;
      })}
    </div>
    {source === 'current' ? <div className="grid grid-cols-3 gap-1.5 border-t border-[#27313b] p-2">
      <EditorIconButton label="前へ出す" icon={<path d="M6 14l6-6 6 6" />} onClick={() => selectedOverlayId && onBringForward(selectedOverlayId)} disabled={disabled || selectedIndex === 0} tipSide="top" className="w-full rounded-lg" />
      <EditorIconButton label="後ろへ下げる" icon={<path d="M6 10l6 6 6-6" />} onClick={() => selectedOverlayId && onSendBackward(selectedOverlayId)} disabled={disabled || selectedIndex === rows.length - 1} tipSide="top" className="w-full rounded-lg" />
      <EditorIconButton label={hidden ? '出す' : '隠す'} icon={<><path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z" /><circle cx="12" cy="12" r="2.5" /></>} onClick={() => selectedOverlayId && onToggleHidden(selectedOverlayId)} disabled={disabled} tipSide="top" className="w-full rounded-lg" />
    </div> : null}
  </aside>;
});

const PartRow = memo(function PartRow({ element, number, pageStart, pageAspect, source, selected, hidden, selectedRow, assets, locked, disabled, onDuplicate, onSelect, onCopied }: {
  element: AssemblyProcedureOverlayElement;
  number: number;
  pageStart: boolean;
  pageAspect: number;
  source: 'current' | 'other';
  selected: boolean;
  hidden: boolean;
  selectedRow: RefObject<HTMLButtonElement | null>;
  assets?: Record<string, AssemblyProcedureOverlayAssetDto>;
  locked: boolean;
  disabled: boolean;
  onDuplicate: (id: string) => void;
  onSelect: (id: string) => void;
  onCopied: () => void;
}) {
  const { crop, width, height, ratio } = previewBounds(element.bbox, pageAspect);
  return <>
    {source === 'other' && pageStart ? <h3 className="mb-0.5 mt-1 px-1 font-mono text-[15px] text-[#9fadb9]">p{element.pageIndex + 1}</h3> : null}
    <button
    ref={selected ? selectedRow : undefined}
    type="button"
    role="option"
    aria-selected={selected}
    aria-label={source === 'current' ? `${number}: ${assemblyProcedureOverlayElementLabel(element)}` : `p${element.pageIndex + 1}から置く: ${assemblyProcedureOverlayElementLabel(element)}`}
    disabled={locked || disabled}
    onClick={() => {
      if (source === 'other') {
        onDuplicate(element.id);
        onCopied();
      } else onSelect(element.id);
    }}
    className={`grid h-28 grid-cols-[minmax(0,1fr)_20px] items-center gap-1 rounded-[10px] border bg-white px-1 py-2 ${selected ? 'border-[#5fc3e8] ring-2 ring-[#5fc3e8]' : 'border-[#27313b] hover:border-[#344252]'} ${hidden ? 'opacity-40' : ''} disabled:cursor-default disabled:opacity-40`}
  >
    <span aria-hidden="true" className="pointer-events-none grid h-24 min-w-0 place-items-center overflow-hidden">
      <span className="grid min-h-6 min-w-6 max-w-full place-items-center bg-white" style={{ width: Math.max(24, width), height: Math.max(24, height) }}>
        <span className="relative block max-w-full bg-white" style={{ width, aspectRatio: ratio }}>
          <AssemblyProcedureOverlayLayer elements={[element]} assets={assets} crop={crop} className="pointer-events-none" />
        </span>
      </span>
    </span>
    <span className={`text-right font-mono text-sm ${selected ? 'text-[#5fc3e8]' : 'text-[#9fadb9]'}`}>{number}</span>
  </button>
  </>;
});
