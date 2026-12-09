import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { getResolvedClientKey, listKioskInspectionDrawingTemplates } from '../../../api/client';
import { getApiErrorMessage } from '../../../api/errors';
import { Dialog } from '../../../components/ui/Dialog';
import { invLabel, invSeg } from '../../kiosk/inventory/inventoryUi';

import { InspectionDrawingFhincdSuggestInput } from './InspectionDrawingFhincdSuggestInput';
import { inspectionDrawingLineageGroupKey } from './inspectionDrawingLineageGroupKey';
import { InspectionDrawingResourceCdMultiSelect } from './InspectionDrawingResourceCdMultiSelect';
import { tabletEditorPaths } from './tabletInspectionDrawingRoutes';
import { tabletAction, tabletField, tabletVersion } from './tabletInspectionDrawingUi';

import type { SelfInspectionMode } from '../types';
import type { useInspectionDrawingEditor } from './useInspectionDrawingEditor';

type Props = {
  editor: ReturnType<typeof useInspectionDrawingEditor>;
  open: boolean;
  landscape: boolean;
  conflict: boolean;
  onClose: () => void;
};

export function TabletInspectionDrawingMetadata({ editor, open, landscape, conflict, onClose }: Props) {
  const { metadata, template, resources, drawing, saving, busy, contentReadOnly, lineageLocked, isEditing } = editor;
  const { loadVisualTemplates } = drawing;
  const [panel, setPanel] = useState<'metadata' | 'drawing' | 'history'>('metadata');
  const [filter, setFilter] = useState('');
  const clientKey = getResolvedClientKey();
  useEffect(() => { void loadVisualTemplates(); }, [loadVisualTemplates]);
  useEffect(() => {
    if (!open || panel !== 'drawing' || !filter) return;
    const timer = window.setTimeout(() => { void loadVisualTemplates(filter); }, 400);
    return () => window.clearTimeout(timer);
  }, [filter, loadVisualTemplates, open, panel]);

  const history = useQuery({
    queryKey: ['tablet-inspection-drawing-history', template?.id, clientKey],
    enabled: open && panel === 'history' && Boolean(template),
    queryFn: async () => {
      const current = template!;
      const rows = await listKioskInspectionDrawingTemplates({
        fhincd: current.fhincd, fkojun: current.fkojun, includeInactive: true
      }, clientKey);
      return rows.filter((row) => inspectionDrawingLineageGroupKey(row) === inspectionDrawingLineageGroupKey(current))
        .sort((left, right) => right.version - left.version);
    }
  });
  const close = () => {
    if (panel !== 'metadata') {
      setPanel('metadata');
    } else {
      onClose();
    }
  };
  const title = panel === 'drawing' ? '既存から選択' : panel === 'history' ? '履歴' : 'テンプレート';
  const disabled = contentReadOnly || busy || resources.resourceAddBusy;
  const directWriteBlocked = saving.pending || conflict;
  const labelClassName = `${invLabel} whitespace-nowrap`;

  return (
    <Dialog isOpen={open} onClose={close} ariaLabel={title} size="full"
      overlayClassName={`!top-14 !p-0 ${landscape ? '!justify-end' : ''}`}
      className={`!m-0 !max-h-none !rounded-none !border-inv-line !bg-inv-s1 !p-3 !text-inv-text [color-scheme:dark] ${landscape ? '!w-[37.5%]' : '!w-full'}`}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-lg font-bold">{title}</h2>
        <button type="button" className={tabletAction} onClick={close}>閉じる</button>
      </div>
      {panel === 'metadata' && (
        <>
          <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
            <label className={labelClassName} htmlFor="tablet-inspection-part">品番</label>
            <div className="min-w-0 [&_input]:!min-h-12 [&_input]:!w-full [&_li[role=option]]:flex [&_li[role=option]]:min-h-12 [&_li[role=option]]:items-center">
              <InspectionDrawingFhincdSuggestInput id="tablet-inspection-part" value={metadata.fhincd}
                disabled={disabled || lineageLocked} onChange={metadata.setFhincd} />
            </div>
            <label className={labelClassName} htmlFor="tablet-inspection-process-order">工順</label>
            <input id="tablet-inspection-process-order" className={`${tabletField} w-full max-w-[90px]`}
              disabled={disabled || lineageLocked} value={metadata.fkojun}
              onChange={(event) => metadata.setFkojun(event.target.value)} />
            <span className={labelClassName}>工程</span>
            <div role="group" aria-label="工程" className="flex gap-1">
              {([['cutting', '切削'], ['grinding', '研削']] as const).map(([value, label]) => (
                <button type="button" key={value} className={`${invSeg(metadata.processGroup === value)} min-h-12 !px-1.5`}
                  aria-pressed={metadata.processGroup === value} disabled={disabled || (lineageLocked && directWriteBlocked)}
                  onClick={() => lineageLocked
                    ? void metadata.handleLineageLockedProcessGroupChange(value)
                    : metadata.setProcessGroup(value)}>
                  {label}
                </button>
              ))}
            </div>
            <label className={labelClassName} htmlFor="tablet-inspection-count">検査数</label>
            <div className="flex gap-1">
              <select id="tablet-inspection-count" className={`${tabletField} max-w-full !px-1`}
                value={metadata.selfInspectionMode} disabled={disabled}
                onChange={(event) => metadata.setSelfInspectionMode(event.target.value as SelfInspectionMode)}>
                <option value="full">全数</option>
                <option value="single">抜き取り1個</option>
                <option value="first_last">最初と最後</option>
                <option value="fixed_count">指定数</option>
              </select>
              {metadata.selfInspectionMode === 'fixed_count' && (
                <input aria-label="指定数" type="number" inputMode="numeric" min={1} step={1} disabled={disabled}
                  className={`${tabletField} w-16 !px-1`} value={metadata.selfInspectionFixedCount}
                  onChange={(event) => metadata.setSelfInspectionFixedCount(event.target.value)} />
              )}
            </div>
            <label className={labelClassName} htmlFor="tablet-inspection-name">テンプレ</label>
            <input id="tablet-inspection-name" className={`${tabletField} col-span-3`} value={metadata.templateName}
              disabled={disabled} onChange={(event) => metadata.handleTemplateNameChange(event.target.value)} />
            <span className={labelClassName}>図面</span>
            <div className="col-span-3 flex min-w-0 items-center gap-2">
              <button type="button" className={tabletAction} disabled={disabled} onClick={() => setPanel('drawing')}>
                既存から選択
              </button>
              <span className="truncate text-sm text-inv-muted" title={drawing.selectedVisualLabel ?? undefined}>
                {drawing.selectedVisualLabel}
              </span>
            </div>
            <div className="relative col-span-4 [&_div.relative]:static [&_button]:min-h-12 [&_button]:min-w-12 [&_input]:min-h-12 [&_input[type=checkbox]]:!min-h-0 [&_label]:min-h-12 [&_[role=dialog]]:!w-full">
              <InspectionDrawingResourceCdMultiSelect key={template?.id ?? 'new'}
                values={resources.resourceChips} options={resources.resourceSelectOptions}
                resourceNameMap={resources.resourceNameMap}
                conflictingValues={new Set(resources.resourceCollisions.map(({ cd }) => cd))}
                loadConflictingResourceCds={resources.loadConflictingResourceCds}
                onRemove={isEditing ? undefined : (cd) => resources.handleResourceCdsChange(
                  resources.selectedResourceCds.filter((value) => value !== cd)
                )}
                onAdd={resources.handleAddResources} disabled={disabled || (isEditing && (!template?.isActive || directWriteBlocked))} />
            </div>
          </div>
          {template?.siblingGroup && (
            <div className="mt-2" role="radiogroup" aria-label="保存範囲">
              <span className={labelClassName}>保存範囲</span>
              {([['group', '兄弟テンプレをまとめて改版'], ['single', 'この資源だけ個別改版']] as const).map(([mode, label]) => (
                <label key={mode} className="flex min-h-12 items-center gap-2">
                  <input type="radio" className="size-5 accent-inv-cyan" name="tablet-inspection-save-scope"
                    checked={saving.groupSaveMode === mode} disabled={disabled}
                    onChange={() => saving.setGroupSaveMode(mode)} />
                  {label}
                </label>
              ))}
            </div>
          )}
          {template && (
            <div className="mt-2 flex items-center gap-2">
              <span className={labelClassName}>版</span>
              <span className={tabletVersion}>v{template.version} {template.isActive ? '有効' : '履歴'}</span>
              <button type="button" className={tabletAction} onClick={() => setPanel('history')}>履歴</button>
              {contentReadOnly && (
                <button type="button" className={tabletAction} disabled={busy || directWriteBlocked} onClick={() => void editor.handleActivate()}>
                  この版を有効化して編集
                </button>
              )}
            </div>
          )}
          {editor.message && <p role="status" className="mt-2 text-sm text-amber-200">{editor.message}</p>}
        </>
      )}
      {panel === 'drawing' && (
        <>
          <input className={`${tabletField} mb-2 w-full`} aria-label="図面名" placeholder="図面名" value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
              if (!event.target.value) void loadVisualTemplates();
            }} />
          <div className="max-h-[min(65dvh,540px)] overflow-y-auto">
            {drawing.visualsLoading ? '読込中…' : drawing.visuals.map((visual) => (
              <button type="button" key={visual.id} className="block min-h-12 w-full border-b border-inv-line px-2 text-left"
                aria-pressed={drawing.selectedVisualTemplateId === visual.id} onClick={() => {
                  if (!drawing.applyPickExistingVisual(visual)) return;
                  setPanel('metadata');
                  onClose();
                }}>
                {visual.name}
              </button>
            ))}
          </div>
        </>
      )}
      {panel === 'history' && (
        <div className="max-h-[65dvh] overflow-y-auto">
          {history.isPending && '読込中…'}
          {history.isError && <p role="alert">{getApiErrorMessage(history.error, '履歴の取得に失敗しました。')}</p>}
          {history.data?.map((version) => (
            <div key={version.id} className="flex items-center justify-between gap-2 border-b border-inv-line py-1">
              <span className={tabletVersion}>v{version.version} {version.isActive ? '有効' : '履歴'}</span>
              <span className="text-sm text-inv-muted">{version.resourceCd}</span>
              <Link to={tabletEditorPaths.edit(version.id)} replace className={tabletAction} onClick={() => {
                setPanel('metadata');
                onClose();
              }}>
                {version.isActive ? '編集' : '表示'}
              </Link>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}
