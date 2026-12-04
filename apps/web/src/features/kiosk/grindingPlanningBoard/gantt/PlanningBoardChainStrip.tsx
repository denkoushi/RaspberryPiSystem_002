import clsx from 'clsx';
import { Fragment, useContext, useEffect, useState } from 'react';

import { SelfInspectionNonconformityPanel } from '../../../work-instructions/SelfInspectionNonconformityPanel';
import { normalizeMachineName } from '../../productionSchedule/machineName';
import { usePlanningBoardOffline } from '../offline/planningBoardOfflineContext';
import { pageZoom } from '../pageZoom';
import { PlanningBoardCompletionButton } from '../PlanningBoardCompletionButton';
import { PlanningBoardNonconformitiesContext, planningBoardNonconformities } from '../planningBoardNonconformities';
import { PlanningBoardPiecePopover } from '../PlanningBoardPiecePopover';

import { ganttResourceLabel } from './ganttResourceLabel';
import { planningBoardProcessGroupKey } from './planningBoardChainStripBars';
import { PlanningBoardPalletKeypad } from './PlanningBoardPalletKeypad';

import type { NormalGanttBar as GanttBar } from './planningBoardGanttLayout';
import type { PlanningBoardMount } from './planningBoardGanttViewTypes';
import type { PlanningBoardChainView } from './usePersistedPlanningBoardChainView';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import type { CSSProperties, Ref } from 'react';

type Props = {
  ref?: Ref<HTMLDivElement>;
  bottom: number;
  selectedItemIds: ReadonlySet<string>;
  onCompleteToggle?: (item: GrindingPlanningBoardItem, intent: 'complete' | 'incomplete') => void;
  mount?: PlanningBoardMount;
  /** Steps of items that cannot carry a mark get no 「段」 button. */
  canMount?: (item: GrindingPlanningBoardItem) => boolean;
  completionPendingItemIds?: ReadonlySet<string>;
  disabled?: boolean;
  pieceDisabled?: boolean;
  bars: Pick<GanttBar, 'item' | 'resource'>[];
  resourceNameMap: Record<string, string[]>;
  currentItemId: string | null;
  nonconformityResourceCd?: string;
  onStep: (bar: Pick<GanttBar, 'item' | 'resource'>) => void;
  onClose: () => void;
  chainView?: PlanningBoardChainView;
  onChainViewToggle?: () => void;
  palletRequest?: { itemId: string; seq: number } | null;
};
function nonconformityPanelStyle(button: HTMLButtonElement, count: number): CSSProperties {
  const zoom = pageZoom();
  const strip = button.closest('[role=region]')!.getBoundingClientRect();
  const bar = [...document.querySelectorAll('[data-testid^=planning-gantt-bar-][aria-pressed=true]')].map((element) => element.getBoundingClientRect()).find((rect) => rect.right > 0 && rect.left < innerWidth);
  return { width: `min(calc(${100 / zoom}vw - 16px), ${count > 1 ? 96 : 48}rem)`, maxWidth: 'none',
    ...(strip.top < innerHeight / 2 ? { top: strip.bottom / zoom + 8, maxHeight: (innerHeight - strip.bottom) / zoom - 16 } : { bottom: (innerHeight - strip.top) / zoom + 8, maxHeight: strip.top / zoom - 16 }),
    ...(bar && bar.left < 600 ? { right: 8 } : { left: 8 }) };
}

export function PlanningBoardChainStrip({ ref, bottom, selectedItemIds, bars, resourceNameMap, currentItemId, nonconformityResourceCd = bars[0]!.resource, onStep, onClose, chainView, onChainViewToggle, onCompleteToggle, mount, canMount, completionPendingItemIds, disabled, pieceDisabled, palletRequest }: Props) {
  const part = bars[0]!.item;
  const [palletFor, setPalletFor] = useState<string | null>(null);
  useEffect(() => setPalletFor(null), [part.itemId, currentItemId]);
  useEffect(() => { if (palletRequest) setPalletFor(palletRequest.itemId); }, [palletRequest]);
  const palletBar = mount && palletFor ? bars.find((bar) => bar.item.itemId === palletFor && !bar.item.isCompleted && bar.item.mountedResourceCd === bar.resource) : undefined;
  const palletPending = palletFor !== null && Boolean(completionPendingItemIds?.has(palletFor));
  // A failed or refused mount leaves no mounted bar; forget it so a later mount from another kiosk does not open the pad.
  useEffect(() => { if (palletFor && !palletBar && !palletPending) setPalletFor(null); }, [palletFor, palletBar, palletPending]);
  const { frozen } = usePlanningBoardOffline();
  const nonconformities = useContext(PlanningBoardNonconformitiesContext);
  const processPositions = new Map<string, number>();
  const positions = bars.map(({ item }) => {
    const key = planningBoardProcessGroupKey(item);
    if (!processPositions.has(key)) processPositions.set(key, processPositions.size + 1);
    return processPositions.get(key)!;
  });
  const processCount = processPositions.size;
  return <div ref={ref} style={{ bottom }} data-testid="planning-gantt-chain-strip" role="region" aria-label="工程のつながり" className="absolute inset-x-0 z-50 border-t border-white shadow-[0_-8px_16px_rgba(0,0,0,.55)]">
    <div className="flex items-center gap-2 overflow-x-auto bg-slate-200 px-2 py-[3px] text-xs text-slate-900">
    <div className="flex shrink-0 items-baseline gap-2 whitespace-nowrap">
      <strong className="text-[15px]">{part.fhinmei || part.fhincd}</strong>
      <span className="text-[13px] text-slate-700">{part.fseiban} · {part.fhincd} · {processCount}工程</span>
    </div>
    <span className="contents [&>div>button]:h-[30px] [&>div>button]:min-h-0"><SelfInspectionNonconformityPanel key={part.itemId} variant="strip" items={planningBoardNonconformities(nonconformities, part.fhincd, nonconformityResourceCd)} panelStyle={nonconformityPanelStyle} /></span>
    {bars.map((bar, index) => <Fragment key={bar.item.itemId}>
      {index > 0 && (bars[index - 1]!.item.parentItemId ?? bars[index - 1]!.item.itemId) !== (bar.item.parentItemId ?? bar.item.itemId) && <span aria-hidden="true" className="text-slate-600">→</span>}
      <button type="button" aria-current={currentItemId === bar.item.itemId ? 'step' : undefined}
        className={clsx('flex h-[30px] shrink-0 items-center gap-1.5 rounded border px-2 text-left', currentItemId === bar.item.itemId ? 'border-slate-900 bg-yellow-400 ring-2 ring-slate-900' : 'border-slate-500 bg-white', bar.item.isCompleted && currentItemId !== bar.item.itemId && 'opacity-45')}
        disabled={bar.item.isCompleted}
        onClick={() => onStep(bar)}>
        <span className={clsx('grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full font-mono text-[11px] font-bold', currentItemId === bar.item.itemId ? 'bg-slate-900 text-yellow-400' : 'bg-slate-700 text-white')}>{positions[index]}</span>
        <span className="flex gap-1.5 whitespace-nowrap">
          <strong>工順{bar.item.processOrder}</strong>
          <strong className="text-slate-700">{ganttResourceLabel(normalizeMachineName(bar.resource), resourceNameMap[bar.resource])}</strong>
        </span>
      </button>
      {!bar.item.isCompleted && <span className="contents text-slate-900 [&_button]:text-slate-100 [&>span>button]:h-[30px] [&>span>button]:min-h-0"><PlanningBoardPiecePopover item={bar.item} variant="gantt" selected={selectedItemIds.has(bar.item.itemId)} disabled={pieceDisabled || disabled || completionPendingItemIds?.has(bar.item.itemId)} /></span>}
      {onCompleteToggle && <PlanningBoardCompletionButton item={bar.item} onToggle={onCompleteToggle} tone="light"
        disabled={disabled || completionPendingItemIds?.has(bar.item.itemId)} />}
      {mount && !bar.item.isCompleted && (!canMount || canMount(bar.item)) && <button type="button" aria-label="取り付け"
        aria-pressed={bar.item.mountedResourceCd === bar.resource} aria-disabled={frozen || undefined}
        disabled={disabled || mount.disabled || completionPendingItemIds?.has(bar.item.itemId) || bar.resource !== bar.item.effectiveResourceCd}
        className="grid h-[30px] min-w-[30px] shrink-0 place-items-center rounded-sm border-2 border-slate-700 bg-white px-1 font-bold tabular-nums text-slate-900 aria-pressed:bg-slate-900 aria-pressed:text-white disabled:opacity-60"
        onClick={() => {
          const mounted = bar.item.mountedResourceCd === bar.resource;
          mount.toggle(bar.item, bar.resource);
          setPalletFor(mounted ? null : bar.item.itemId);
        }}>{bar.item.mountedResourceCd === bar.resource && bar.item.mountedPalletNo != null ? bar.item.mountedPalletNo : '段'}</button>}
    </Fragment>)}
    {onChainViewToggle && <button type="button" aria-label={`線の表示を切り替える(今は${chainView === 'pieces' ? '分割' : '工順'})`} className="h-[30px] shrink-0 rounded border border-slate-500 bg-white px-2.5 text-xs" onClick={onChainViewToggle}>{chainView === 'pieces' ? '分割' : '工順'}</button>}
    <button type="button" aria-label="工程のつながりを閉じる" className="h-[30px] shrink-0 rounded border border-slate-500 bg-white px-2.5 text-xs" onClick={onClose}>× 閉じる</button>
    </div>
    {mount && palletBar && <PlanningBoardPalletKeypad key={palletBar.item.itemId} disabled={disabled || mount.disabled || completionPendingItemIds?.has(palletBar.item.itemId)}
      onSubmit={(palletNo) => { mount.setPallet(palletBar.item, palletBar.resource, palletNo); setPalletFor(null); }} onClose={() => setPalletFor(null)} />}
  </div>;
}
