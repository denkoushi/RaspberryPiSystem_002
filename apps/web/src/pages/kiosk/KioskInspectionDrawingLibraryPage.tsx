import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { kioskPageTitleClassName } from '../../features/kiosk/kioskTheme';
import {
  KioskSopLauncher,
  KIOSK_SOP_POPUP_ENABLED
} from '../../features/kiosk-sop';
import {
  INSPECTION_DRAWING_SOP_BY_SCREEN,
  inspectionDrawingSopTargetProps,
  InspectionDrawingDigitTenkey,
  InspectionDrawingLibraryFilterBar,
  InspectionDrawingLibraryTemplateTable,
  InspectionDrawingTemplateHistoryDialog,
  INSPECTION_DRAWING_PRINT_PRODUCTION_ENABLED,
  KioskInspectionDrawingVisualLibrarySection,
  KioskInspectionDrawingVisualUploadModal,
  kioskInspectionDrawingTemplateEditPath,
  kioskInspectionDrawingTemplatePrintPath,
  inspectionDrawingLineageGroupKey
} from '../../features/part-measurement/inspection-drawing';
import { useInspectionDrawingLibrary } from '../../features/part-measurement/inspection-drawing/useInspectionDrawingLibrary';
import {
  loadPersistedInspectionDrawingLibraryFilters,
  usePersistedInspectionDrawingLibraryFilters
} from '../../features/part-measurement/inspection-drawing/usePersistedInspectionDrawingLibraryFilters';

import { INSPECTION_DRAWING_RETURN_TO_LIBRARY_STATE } from './kioskInspectionDrawingReturnNavigation';

import type { PartMeasurementVisualTemplateDto } from '../../features/part-measurement/types';

export function KioskInspectionDrawingLibraryPage() {
  const navigate = useNavigate();
  const [visualUploadOpen, setVisualUploadOpen] = useState(false);
  const [visualLibraryRefreshToken, setVisualLibraryRefreshToken] = useState(0);
  const [persisted] = useState(() => loadPersistedInspectionDrawingLibraryFilters(Date.now()));
  const [digitQuery, setDigitQuery] = useState(persisted?.digitQuery ?? '');
  const {
    templateLibrary, filters, debouncedDigitQuery, templateMessage, setTemplateMessage, historyGroupKey,
    setHistoryGroupKey, retireBusy, showInactiveTemplates, setShowInactiveTemplates, resourceCdsByVisualId,
    processGroupsByVisualId, resourceNameMap, resourceOptions, visibleTemplateRows, templateDigitSearchHasMore,
    activeHistoryTemplates, activeHistoryTitle, reloadTemplatesAndVisualAvailability, handleRetireTemplate
  } = useInspectionDrawingLibrary({
    digitQuery,
    visualLibraryRefreshToken,
    initialFilters: persisted
      ? { processFilter: persisted.processFilter, resourceCd: persisted.resourceCd }
      : undefined
  });
  usePersistedInspectionDrawingLibraryFilters({
    initial: persisted,
    processFilter: filters.processFilter,
    resourceCd: filters.resourceCd,
    digitQuery,
    setProcessFilter: templateLibrary.setProcessFilter,
    setResourceCd: templateLibrary.setResourceCd,
    setDigitQuery
  });

  const handleVisualUploadSuccess = useCallback((visual: PartMeasurementVisualTemplateDto) => {
    setVisualUploadOpen(false);
    setVisualLibraryRefreshToken((token) => token + 1);
    setTemplateMessage(`図面「${visual.name}」を登録しました。`);
  }, [setTemplateMessage]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 bg-slate-800 p-2 text-white">
      <div data-kiosk-sop-coverage className="flex h-[60px] flex-nowrap items-center gap-2 overflow-hidden rounded border border-white/15 bg-slate-900/70 p-2">
        <div className="min-w-0 shrink-0" {...inspectionDrawingSopTargetProps('inspection-navigation')}>
          <h1 className={kioskPageTitleClassName}>検査図面</h1>
        </div>
        <div className="min-w-0 flex-1" {...inspectionDrawingSopTargetProps('drawing-digit-search')}>
          <InspectionDrawingDigitTenkey value={digitQuery} onChange={setDigitQuery} disabled={retireBusy} />
        </div>
        {KIOSK_SOP_POPUP_ENABLED ? (
          <KioskSopLauncher {...INSPECTION_DRAWING_SOP_BY_SCREEN.library} />
        ) : null}
      </div>

      <KioskInspectionDrawingVisualUploadModal
        isOpen={visualUploadOpen}
        onClose={() => setVisualUploadOpen(false)}
        onSuccess={handleVisualUploadSuccess}
      />

      <div className="grid min-h-0 flex-1 grid-cols-1 items-stretch gap-2 overflow-auto 2xl:grid-cols-[31rem_minmax(0,1fr)] 2xl:overflow-hidden">
        <KioskInspectionDrawingVisualLibrarySection
          refreshToken={visualLibraryRefreshToken}
          onRegisterClick={() => setVisualUploadOpen(true)}
          onVisualRenamed={reloadTemplatesAndVisualAvailability}
          resourceCdsByVisualId={resourceCdsByVisualId}
          processGroupsByVisualId={processGroupsByVisualId}
          resourceNameMap={resourceNameMap}
          digitQuery={debouncedDigitQuery}
        />

        <section
          className="flex min-h-0 min-w-0 flex-col gap-1.5 rounded border border-white/15 bg-slate-950/45 p-1.5"
          aria-labelledby="inspection-drawing-template-pane-heading"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <h2 id="inspection-drawing-template-pane-heading" className="text-[1.08rem] font-bold text-white/90">
              検査図面テンプレート
            </h2>
            <span className="text-sm font-semibold text-white/55">{visibleTemplateRows.length}件</span>
          </div>

          <InspectionDrawingLibraryFilterBar
            fhincd={filters.fhincd}
            onFhincdChange={templateLibrary.setFhincd}
            visualName={filters.visualName}
            onVisualNameChange={templateLibrary.setVisualName}
            resourceCd={filters.resourceCd}
            onResourceCdChange={templateLibrary.setResourceCd}
            resourceOptions={resourceOptions}
            resourceNameMap={resourceNameMap}
            processFilter={filters.processFilter}
            onProcessFilterChange={templateLibrary.setProcessFilter}
            includeInactive={filters.includeInactive}
            onIncludeInactiveChange={templateLibrary.setIncludeInactive}
            showInactiveTemplates={showInactiveTemplates}
            onShowInactiveTemplatesChange={setShowInactiveTemplates}
            showInactiveTemplatesDisabled={retireBusy}
            onReload={templateLibrary.reload}
            onReset={templateLibrary.resetFilters}
            resetDisabled={!templateLibrary.hasActiveFilters}
            busy={templateLibrary.loading || retireBusy}
          />

          {templateDigitSearchHasMore ? (
            <p role="status" className="px-1 text-sm font-semibold text-amber-200">
              一致するテンプレートが40件を超えています。数字を追加して絞り込んでください。
            </p>
          ) : null}

          {templateLibrary.error ?? templateMessage ? (
            <p className="px-1 text-[1rem] font-semibold text-amber-200">{templateLibrary.error ?? templateMessage}</p>
          ) : null}

          <InspectionDrawingTemplateHistoryDialog
            isOpen={Boolean(historyGroupKey)}
            templateName={activeHistoryTitle}
            templates={activeHistoryTemplates}
            onClose={() => setHistoryGroupKey(null)}
            onOpen={(template) => {
              setHistoryGroupKey(null);
              void navigate(kioskInspectionDrawingTemplateEditPath(template.id), {
                state: INSPECTION_DRAWING_RETURN_TO_LIBRARY_STATE
              });
            }}
          />

          <div className="min-h-0 flex-1 rounded bg-slate-950/35 p-1">
            <InspectionDrawingLibraryTemplateTable
              templates={visibleTemplateRows}
              resourceNameMap={resourceNameMap}
              busy={templateLibrary.loading || retireBusy}
              onHistoryClick={setHistoryGroupKey}
              lineageGroupKey={inspectionDrawingLineageGroupKey}
              onRetireClick={(template) => void handleRetireTemplate(template)}
              printPath={
                INSPECTION_DRAWING_PRINT_PRODUCTION_ENABLED
                  ? kioskInspectionDrawingTemplatePrintPath
                  : undefined
              }
            />
          </div>
        </section>
      </div>
    </div>
  );
}
