import clsx from 'clsx';
import { useState } from 'react';
import { Link, useInRouterContext, useNavigate } from 'react-router-dom';

import { getResolvedClientKey } from '../../../api/client';
import { useMediaQuery } from '../../../hooks/useMediaQuery';
import { invButton, invButtonDanger, invButtonPrimary, invField, invSeg, invTag } from '../../kiosk/inventory/inventoryUi';
import { formatResourceCdWithJapaneseNames } from '../../kiosk/leaderOrderBoard/formatResourceCdWithJapaneseNames';
import { ViewerStartPageButton } from '../../kiosk/viewer/ViewerStartPageButton';
import { selfInspectionModeDisplayLabel } from '../selfInspectionModeDisplayLabel';

import { inspectionDrawingLineageGroupKey } from './inspectionDrawingLineageGroupKey';
import { INSPECTION_DRAWING_PRINT_PRODUCTION_ENABLED } from './inspectionDrawingPrintConstants';
import { activeResourceCdsForTemplate } from './inspectionDrawingResourceCdHelpers';
import { InspectionDrawingTemplateHistoryDialog } from './InspectionDrawingTemplateHistoryDialog';
import { formatVisualLibraryTimestamp } from './inspectionDrawingVisualLibraryHelpers';
import { kioskInspectionDrawingTemplatePrintPath } from './kioskInspectionDrawingRoutes';
import { KioskInspectionDrawingVisualRenameModal } from './KioskInspectionDrawingVisualRenameModal';
import { TabletInspectionDrawingLocalRows } from './TabletInspectionDrawingLocalRows';
import { tabletEditorPaths, useTabletDrawingRotation } from './tabletInspectionDrawingRoutes';
import { useInspectionDrawingLibrary } from './useInspectionDrawingLibrary';
import { useInspectionDrawingVisualLibrary } from './useInspectionDrawingVisualLibrary';

import type { PartMeasurementVisualTemplateDto } from '../types';
import type { ReactNode } from 'react';
import type { NavigateFunction } from 'react-router-dom';

const processOptions = [['cutting', '切削'], ['grinding', '研削']] as const;
const tabOptions = [['templates', 'テンプレート'], ['visuals', '図面ライブラリ']] as const;
const row = 'flex min-h-[60px] items-center gap-2 border-b border-inv-line px-2 py-1.5 max-sm:flex-wrap';
const details = 'flex min-w-0 flex-1 flex-col gap-0.5';
const rowMeta = 'flex flex-wrap items-center gap-x-2 text-xs font-semibold text-inv-muted';
const touch = 'min-h-12 min-w-12';
const action = clsx(invButton, touch, '!px-2.5');
const primaryAction = clsx(invButtonPrimary, touch, '!px-2.5');
const dangerAction = clsx(invButtonDanger, touch, '!px-2.5');
const field = clsx(invField, touch);
const pane = 'min-h-0 min-w-0 flex-1 overflow-y-auto';
const notice = 'px-3 py-2 text-sm font-semibold text-inv-muted';

export function TabletInspectionDrawingLibraryRoute() {
  return (
    <div className="flex h-dvh min-h-0 flex-col">
      <TabletInspectionDrawingLibrary />
    </div>
  );
}

type LibraryProps = { onBack?: () => void };

export default function TabletInspectionDrawingLibrary(props: LibraryProps) {
  return useInRouterContext() ? <RoutedLibrary {...props} /> : <TabletLibrary {...props} />;
}

function RoutedLibrary(props: LibraryProps) {
  const navigate = useNavigate();
  return <TabletLibrary {...props} navigate={navigate} />;
}

function EditorAnchor({ to, children, ...props }: { to: string; children: ReactNode; className?: string; title?: string }) {
  return <a href={to} {...props}>{children}</a>;
}

function TabletLibrary({ onBack, navigate }: LibraryProps & { navigate?: NavigateFunction }) {
  useTabletDrawingRotation();
  const EditorLink = navigate ? Link : EditorAnchor;
  const landscape = useMediaQuery('(orientation: landscape)');
  const [activeTab, setActiveTab] = useState<typeof tabOptions[number][0]>('templates');
  const [renameTarget, setRenameTarget] = useState<PartMeasurementVisualTemplateDto | null>(null);
  const clientKey = getResolvedClientKey();
  const library = useInspectionDrawingLibrary({ tablet: true });
  const drawings = useInspectionDrawingVisualLibrary({ clientKey, tablet: true });
  const { filters, loading, error, setVisualName, setFhincd, setResourceCd, setProcessFilter } = library.templateLibrary;
  const busy = loading || library.retireBusy;
  const reload = () => {
    library.reloadTemplatesAndVisualAvailability();
    void drawings.reload();
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-inv-bg text-inv-text" aria-label="検査図面">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-inv-line bg-inv-s1 p-2">
        <button type="button" className={clsx(action, 'w-12')} aria-label="閲覧へ戻る"
          onClick={() => { window.location.assign('/kiosk/viewer'); onBack?.(); }}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
            <path d="M15 5l-7 7 7 7" />
          </svg>
        </button>
        <h2 className="shrink-0 text-lg font-black">検査図面</h2>
        {!landscape && (
          <div className="flex gap-1 rounded-xl bg-inv-bg p-1">
            {tabOptions.map(([value, label]) => (
              <button key={value} type="button" aria-pressed={activeTab === value}
                className={clsx(invSeg(activeTab === value), touch, 'whitespace-nowrap')}
                onClick={() => setActiveTab(value)}>
                {label}
              </button>
            ))}
          </div>
        )}
        <input className={clsx(field, 'w-36')} aria-label="品番" placeholder="品番" value={filters.fhincd}
          onChange={(event) => setFhincd(event.target.value)} />
        <input className={clsx(field, 'w-44')} aria-label="図面名" placeholder="図面名" value={filters.visualName}
          onChange={(event) => {
            setVisualName(event.target.value);
            drawings.setSearchQuery(event.target.value);
          }} />
        <div role="group" aria-label="工程" className="flex gap-1 rounded-xl bg-inv-bg p-1">
          {([['all', 'すべて'], ...processOptions] as const).map(([value, label]) => (
            <button key={value} type="button" aria-pressed={filters.processFilter === value}
              className={clsx(invSeg(filters.processFilter === value), touch, '!px-2.5')}
              onClick={() => setProcessFilter(value)}>
              {label}
            </button>
          ))}
        </div>
        <select className={clsx(field, 'w-32')} aria-label="資源CD" value={filters.resourceCd}
          onChange={(event) => setResourceCd(event.target.value)}>
          <option value="">資源CD</option>
          {library.resourceOptions.map((cd) => <option key={cd} value={cd}>{formatResourceCdWithJapaneseNames(cd, library.resourceNameMap)}</option>)}
        </select>
        <button type="button" className={library.showInactiveTemplates ? dangerAction : action}
          aria-pressed={library.showInactiveTemplates} disabled={library.retireBusy}
          onClick={() => library.setShowInactiveTemplates(!library.showInactiveTemplates)}>
          {library.showInactiveTemplates ? '無効ON' : '無効OFF'}
        </button>
        <button type="button" className={action} disabled={busy || drawings.loading} onClick={reload}>再読込</button>
        <ViewerStartPageButton page="inspectionDrawing" noticeBottom={16} />
      </div>

      <TabletInspectionDrawingLocalRows clientKey={clientKey} EditorLink={EditorLink} />
      <div className="flex min-h-0 flex-1">
        <section aria-label="図面ライブラリ" hidden={!landscape && activeTab !== 'visuals'}
          className={clsx(pane, landscape && 'w-[37%] flex-none border-r border-inv-line')}>
          {drawings.error && <p role="alert" className={notice}>{drawings.error}</p>}
          {drawings.visuals.length === 0 && !drawings.error && (
            <p className={notice}>{drawings.loading ? '読込中…' : drawings.debouncedQuery
              ? '条件に合う図面はありません。' : '登録済み図面はありません。'}</p>
          )}
          {drawings.visuals.map((visual) => (
            <div key={visual.id} className={row}>
              <div className={details}>
                <span className="truncate font-semibold" title={visual.name}>{visual.name}</span>
                <div className={rowMeta}>登録 {formatVisualLibraryTimestamp(visual.createdAt)}</div>
              </div>
              <div className="flex shrink-0 gap-1">
                {processOptions.map(([process, label]) =>
                  library.processGroupsByVisualId[visual.id]?.includes(process) ? (
                    <button key={process} type="button" className={action} disabled>{label}</button>
                  ) : (
                    <EditorLink key={process} className={primaryAction} to={tabletEditorPaths.create(visual.id, process)}
                      title={`${label}で新規作成`}>{label}</EditorLink>
                  )
                )}
                <button type="button" className={action} onClick={() => setRenameTarget(visual)}>名称</button>
              </div>
            </div>
          ))}
        </section>

        <section aria-label="テンプレート" hidden={!landscape && activeTab !== 'templates'} className={pane}>
          {(error ?? library.templateMessage) && <p role={error ? 'alert' : 'status'} className={notice}>{error ?? library.templateMessage}</p>}
          {library.visibleTemplateRows.length === 0 && !error && (
            <p className={notice}>{loading ? '読込中…' : '条件に合う検査図面はありません。'}</p>
          )}
          {library.visibleTemplateRows.map((template) => {
            const name = template.visualTemplate?.name ?? '未設定';
            const process = processOptions.find(([value]) => value === template.processGroup)?.[1] ?? '—';
            const resources = activeResourceCdsForTemplate(template);
            return (
              <div key={inspectionDrawingLineageGroupKey(template)} className={row}>
                <div className={details}>
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <b>{template.fhincd}</b>
                    <span className="truncate" title={name}>{name}</span>
                  </div>
                  <div className={rowMeta}>
                    <span className={invTag}>{process}</span>
                    <span title={resources.map((cd) => formatResourceCdWithJapaneseNames(cd, library.resourceNameMap)).join(' / ')}>
                      資源 {resources.join(', ')}
                    </span>
                    <span>点 {template.itemCount}</span>
                    <span>更新 {formatVisualLibraryTimestamp(template.updatedAt)}</span>
                    <span>{selfInspectionModeDisplayLabel(template.selfInspectionMode, template.selfInspectionFixedCount)}</span>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap gap-1">
                  <EditorLink to={tabletEditorPaths.edit(template.id)} className={primaryAction}>編集</EditorLink>
                  {INSPECTION_DRAWING_PRINT_PRODUCTION_ENABLED && (
                    <a href={kioskInspectionDrawingTemplatePrintPath(template.id)} target="_blank" rel="noopener noreferrer" className={action}>帳票</a>
                  )}
                  {template.isActive && <EditorLink to={tabletEditorPaths.draft(template.id)} className={action}>雛形</EditorLink>}
                  <button type="button" className={action}
                    onClick={() => library.setHistoryGroupKey(inspectionDrawingLineageGroupKey(template))}>履歴</button>
                  <button type="button" className={dangerAction} disabled={busy || !template.isActive}
                    onClick={() => void library.handleRetireTemplate(template)}>無効</button>
                </div>
              </div>
            );
          })}
        </section>
      </div>

      <InspectionDrawingTemplateHistoryDialog
        isOpen={Boolean(library.historyGroupKey)}
        templateName={library.activeHistoryTitle}
        templates={library.activeHistoryTemplates}
        onClose={() => library.setHistoryGroupKey(null)}
        onOpen={(template) => {
          library.setHistoryGroupKey(null);
          const path = tabletEditorPaths.edit(template.id);
          if (navigate) void navigate(path);
          else window.location.assign(path);
        }}
      />
      <KioskInspectionDrawingVisualRenameModal
        isOpen={renameTarget !== null}
        visual={renameTarget}
        clientKey={clientKey}
        onClose={() => setRenameTarget(null)}
        onSuccess={() => {
          setRenameTarget(null);
          reload();
        }}
      />
    </section>
  );
}
