import { useMemo } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';

import { Button } from '../../components/ui/Button';
import { KioskSopLauncher, KIOSK_SOP_POPUP_ENABLED } from '../../features/kiosk-sop';
import {
  INSPECTION_DRAWING_SOP_BY_SCREEN,
  InspectionDrawingCanvas,
  InspectionDrawingCanvasZoomControls,
  InspectionDrawingCreateCompactHeader,
  InspectionDrawingCreateToolbar,
  InspectionDrawingVisualSourceControl,
  inspectionDrawingCreateCanvasColumnClassName,
  inspectionDrawingCreatePageRootClassName,
  inspectionDrawingCreateSideAsideClassName,
  inspectionDrawingCreateWorkspaceClassName,
  INSPECTION_DRAWING_PRINT_PRODUCTION_ENABLED,
  kioskInspectionDrawingTemplateEditPath,
  kioskInspectionDrawingTemplatePrintPath,
  inspectionDrawingSopTargetProps,
  useInspectionDrawingUnsavedChangesGuard
} from '../../features/part-measurement/inspection-drawing';
import { InspectionDrawingCreateSidebar } from '../../features/part-measurement/inspection-drawing/InspectionDrawingCreateSidebar';
import { InspectionDrawingProposalLegend } from '../../features/part-measurement/inspection-drawing/InspectionDrawingProposalPanel';
import { InspectionDrawingResourceCdMultiSelect } from '../../features/part-measurement/inspection-drawing/InspectionDrawingResourceCdMultiSelect';
import { useInspectionDrawingEditor } from '../../features/part-measurement/inspection-drawing/useInspectionDrawingEditor';
import { partMeasurementDrawingPreviewConvertingLabel } from '../../features/part-measurement/partMeasurementDrawingLocalPreview';
import { KIOSK_DRAWING_EDITOR_DISPLAY_WIDTH } from '../../features/part-measurement/usePartMeasurementDrawingBlobUrl';

import { parseKioskInspectionDrawingReturnFromLocation } from './kioskInspectionDrawingReturnNavigation';

export function KioskInspectionDrawingCreatePage() {
  const { templateId } = useParams<{ templateId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const inspectionReturn = useMemo(
    () => parseKioskInspectionDrawingReturnFromLocation(location.state),
    [location.state]
  );
  const {
    isEditing,
    lineageLocked,
    readOnly,
    contentReadOnly,
    template,
    busy,
    message,
    handleActivate,
    placement,
    guidedTrial,
    metadata: {
      fhincd,
      setFhincd,
      fkojun,
      setFkojun,
      processGroup,
      setProcessGroup,
      handleLineageLockedProcessGroupChange,
      templateName,
      handleTemplateNameChange,
      selfInspectionMode,
      setSelfInspectionMode,
      selfInspectionFixedCount,
      setSelfInspectionFixedCount
    },
    resources: {
      resourceChips,
      resourceSelectOptions,
      resourceNameMap,
      resourceCollisions,
      loadConflictingResourceCds,
      handleResourceCdsChange,
      selectedResourceCds,
      handleAddResources,
      resourceAddBusy
    },
    drawing: {
      visualSource,
      selectedVisualTemplateId,
      selectedVisualLabel,
      visuals,
      visualsLoading,
      applyPickExistingVisual,
      applyUploadVisual,
      loadVisualTemplates,
      canvasImageUrl,
      hasDrawingImage,
      drawingLoadError,
      previewError,
      previewResolving,
      pendingPreviewFile,
      visualOcrNotice
    },
    zoomControls: {
      zoom,
      zoomIn,
      zoomOut,
      fitToView,
      fitGeneration
    },
    pointEditor: {
      points,
      selectedPoint,
      selectedPointId,
      selectedPointOcrState,
      measurementLabelSettings,
      mode,
      setMode,
      markerSwapUndo,
      undoMarkerSwap,
      swapSelectedMarkerNo,
      removeSelected,
      removeAllPoints,
      updatePoint,
      handlePointChange,
      handleSelectPointFromList,
      changeSelectedPoint,
      changeTestValue,
      addPoint,
      changeCalloutDims,
      adjustCalloutDims,
      setCalloutTip
    },
    saving: {
      groupSaveMode,
      setGroupSaveMode,
      saveDisabled,
      saveStatus,
      saveBlockLabel,
      hasUnsavedChanges,
      handleSave
    }
  } = useInspectionDrawingEditor({
    templateId,
    search: location.search,
    drawingDisplayWidth: KIOSK_DRAWING_EDITOR_DISPLAY_WIDTH,
    onTemplateVersionChange: (id) => {
      void navigate(kioskInspectionDrawingTemplateEditPath(id), {
        replace: true,
        state: inspectionReturn
      });
    }
  });
  useInspectionDrawingUnsavedChangesGuard(!contentReadOnly && hasUnsavedChanges);

  return (
    <div className={inspectionDrawingCreatePageRootClassName}>
      <InspectionDrawingCreateCompactHeader
        centerSlot={
          hasDrawingImage ? (
            <InspectionDrawingCanvasZoomControls
              enabled={hasDrawingImage}
              onZoomIn={zoomIn}
              onZoomOut={zoomOut}
              onFitToView={fitToView}
            />
          ) : undefined
        }
        metadata={{
          lineageLocked,
          fhincd,
          onFhincdChange: setFhincd,
          fkojun,
          onFkojunChange: setFkojun,
          processGroup,
          onProcessGroupChange: setProcessGroup,
          templateProcessGroup: template?.processGroup,
          onLineageLockedProcessGroupChange: lineageLocked ? handleLineageLockedProcessGroupChange : undefined,
          processGroupChangeDisabled: busy || resourceAddBusy || contentReadOnly,
          templateName,
          onTemplateNameChange: handleTemplateNameChange,
          selfInspectionMode,
          onSelfInspectionModeChange: setSelfInspectionMode,
          selfInspectionFixedCount,
          onSelfInspectionFixedCountChange: setSelfInspectionFixedCount,
          contentReadOnly,
          onDrawingFileChange: () => undefined,
          templateVersion: template?.version,
          templateIsActive: template?.isActive
        }}
        drawingSourceControl={
          <InspectionDrawingVisualSourceControl
            contentReadOnly={contentReadOnly}
            visualSource={visualSource}
            selectedVisualTemplateId={selectedVisualTemplateId}
            selectedVisualLabel={selectedVisualLabel}
            visuals={visuals}
            visualsLoading={visualsLoading}
            onPickExisting={applyPickExistingVisual}
            onUploadFile={applyUploadVisual}
            onSearchChange={loadVisualTemplates}
          />
        }
        toolbar={
          <InspectionDrawingCreateToolbar
            readOnly={readOnly}
            resources={
              <>
                <span aria-hidden className="mx-1.5 h-7 w-px bg-white/20" />
                <InspectionDrawingResourceCdMultiSelect
                  key={template?.id ?? 'new'}
                  values={resourceChips}
                  options={resourceSelectOptions}
                  resourceNameMap={resourceNameMap}
                  conflictingValues={new Set(resourceCollisions.map(({ cd }) => cd))}
                  loadConflictingResourceCds={loadConflictingResourceCds}
                  onRemove={isEditing ? undefined : (cd) =>
                    handleResourceCdsChange(selectedResourceCds.filter((value) => value !== cd))}
                  onAdd={handleAddResources}
                  disabled={busy || (isEditing && !template?.isActive)}
                />
                {isEditing && template?.siblingGroup ? (
                  <>
                    <span aria-hidden className="mx-1.5 h-7 w-px bg-white/20" />
                    <div role="group" aria-label="保存範囲" className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-semibold text-slate-400" {...inspectionDrawingSopTargetProps('save-scope-warning')}>
                        保存範囲
                      </span>
                      <label className="inline-flex min-h-10 items-center gap-1 rounded-md border border-white/15 px-2"
                        {...inspectionDrawingSopTargetProps('group-save')}>
                        <input
                          type="radio"
                          name="inspection-drawing-save-scope"
                          checked={groupSaveMode === 'group'}
                          disabled={contentReadOnly || resourceAddBusy}
                          onChange={() => setGroupSaveMode('group')}
                        />
                        兄弟テンプレをまとめて改版
                      </label>
                      <label className="inline-flex min-h-10 items-center gap-1 rounded-md border border-white/15 px-2"
                        {...inspectionDrawingSopTargetProps('single-save')}>
                        <input
                          type="radio"
                          name="inspection-drawing-save-scope"
                          checked={groupSaveMode === 'single'}
                          disabled={contentReadOnly || resourceAddBusy}
                          onChange={() => setGroupSaveMode('single')}
                        />
                        この資源だけ個別改版
                      </label>
                    </div>
                  </>
                ) : null}
              </>
            }
            mode={mode}
            onModeChange={setMode}
            hasDrawingImage={hasDrawingImage}
            hasMeasurementPoints={points.length > 0}
            onSave={contentReadOnly ? undefined : () => void handleSave()}
            saveDisabled={saveDisabled}
            saveBusy={busy}
            saveStatus={saveStatus}
            saveStatusText={saveStatus === 'blocked' ? saveBlockLabel : null}
            savedPrintPath={
              INSPECTION_DRAWING_PRINT_PRODUCTION_ENABLED && isEditing && templateId
                ? kioskInspectionDrawingTemplatePrintPath(templateId)
                : undefined
            }
            supplementalAction={
              KIOSK_SOP_POPUP_ENABLED && isEditing ? (
                <KioskSopLauncher {...INSPECTION_DRAWING_SOP_BY_SCREEN.templateEdit} />
              ) : undefined
            }
            returnTo={inspectionReturn.inspectionDrawingReturnTo}
            returnLabel={inspectionReturn.inspectionDrawingReturnLabel}
          />
        }
      />

      {readOnly ? (
        <p className="px-1 text-[1rem] font-semibold text-sky-200">
          履歴版は閲覧のみです。編集するには有効化してください。
        </p>
      ) : null}
      {message ? <p className="px-1 text-[1rem] font-semibold text-amber-200">{message}</p> : null}
      {previewError ? <p className="px-1 text-sm text-red-300">{previewError}</p> : null}
      {drawingLoadError ? <p className="px-1 text-sm text-red-300">{drawingLoadError}</p> : null}
      {visualOcrNotice ? <p className="px-1 text-sm font-semibold text-cyan-100/75">{visualOcrNotice}</p> : null}
      {template && readOnly ? (
        <div className="px-1">
          <Button
            type="button"
            variant="primary"
            disabled={busy}
            onClick={() => void handleActivate()}
            {...inspectionDrawingSopTargetProps('activate-history')}
          >
            {busy ? '処理中…' : 'この版を有効化して編集'}
          </Button>
        </div>
      ) : null}

      <div className={inspectionDrawingCreateWorkspaceClassName}>
        <div className={inspectionDrawingCreateCanvasColumnClassName}>
          {placement.proposals.length > 0 ? <InspectionDrawingProposalLegend /> : null}
          {canvasImageUrl ? (
            <InspectionDrawingCanvas
              imageUrl={canvasImageUrl}
              points={points}
              measurementLabelSettings={measurementLabelSettings}
              proposalMarkers={placement.proposals}
              selectedProposalId={placement.selectedProposalId}
              onSelectProposal={placement.selectProposal}
              onProposalMove={contentReadOnly ? undefined : placement.moveProposal}
              mode={mode === 'guidedTrial' ? 'test' : mode}
              zoom={zoom}
              fitGeneration={fitGeneration}
              focusRequest={mode === 'guidedTrial' ? guidedTrial.focusRequest : null}
              selectedPointId={selectedPointId}
              onSelectPoint={handleSelectPointFromList}
              onAddPoint={addPoint}
              onPointChange={contentReadOnly ? undefined : handlePointChange}
              onCalloutDimsChange={changeCalloutDims}
              onCalloutDimsAdjust={adjustCalloutDims}
              onSetCalloutTip={setCalloutTip}
            />
          ) : hasDrawingImage && !drawingLoadError && !previewError ? (
            <div className="flex flex-1 items-center justify-center rounded border border-dashed border-white/30 text-[1rem] text-white/60">
              {previewResolving
                ? partMeasurementDrawingPreviewConvertingLabel(pendingPreviewFile)
                : '図面を読み込み中…'}
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center rounded border border-dashed border-white/30 text-[1rem] text-white/60">
              図面を選ぶとここに表示されます
            </div>
          )}
        </div>

        <aside className={inspectionDrawingCreateSideAsideClassName}>
          <InspectionDrawingCreateSidebar
            placement={placement}
            busy={busy}
            onApplyOcrPointPatch={updatePoint}
            mode={mode}
            onModeChange={setMode}
            hasDrawingImage={hasDrawingImage}
            hasMeasurementPoints={points.length > 0}
            points={points}
            selectedPoint={selectedPoint}
            contentReadOnly={contentReadOnly}
            onSelectPoint={handleSelectPointFromList}
            onPointChange={changeSelectedPoint}
            onRemovePoint={contentReadOnly ? undefined : removeSelected}
            onRemoveAllPoints={contentReadOnly ? undefined : removeAllPoints}
            onSwapMarkerNo={contentReadOnly ? undefined : swapSelectedMarkerNo}
            onTestValueChange={changeTestValue}
            onCommitTestValue={
              mode === 'guidedTrial'
                ? (payload) => guidedTrial.handleCommitValue(payload)
                : undefined
            }
            guidedTrialHint={mode === 'guidedTrial' ? guidedTrial.hint : null}
            onResumeGuidedTrial={mode === 'guidedTrial' ? guidedTrial.resumeTrial : undefined}
            ocrCandidates={selectedPointOcrState?.candidates ?? []}
            ocrCandidateStatus={selectedPointOcrState?.status ?? null}
            ocrCandidateLoading={selectedPointOcrState?.loading ?? false}
            ocrCandidateError={selectedPointOcrState?.error ?? null}
            measurementLabelSettings={measurementLabelSettings}
          />
        </aside>
      </div>
      {markerSwapUndo ? (
        <div
          role="status"
          className="fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-xl border border-slate-500 bg-slate-800 py-2 pl-4 pr-2 text-[1.1rem] font-bold text-white shadow-lg"
        >
          <span className="tabular-nums">
            {markerSwapUndo.fromMarkerNo} と {markerSwapUndo.toMarkerNo} を入れ替えました
          </span>
          <button
            type="button"
            className="inline-flex h-11 items-center gap-1.5 rounded-lg bg-amber-300 px-4 text-[1.05rem] font-extrabold text-amber-950"
            onClick={undoMarkerSwap}
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={3}>
              <path d="M9 14 4 9l5-5" />
              <path d="M4 9h11a5 5 0 0 1 0 10h-3" />
            </svg>
            元に戻す
          </button>
        </div>
      ) : null}
    </div>
  );
}
