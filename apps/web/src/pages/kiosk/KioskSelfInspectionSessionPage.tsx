import clsx from 'clsx';

import { useKioskConfig } from '../../api/hooks';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { DEFAULT_UNSAVED_NAVIGATION_MESSAGE } from '../../features/navigation/useUnsavedChangesGuard';
import { InspectionDrawingCanvas, InspectionDrawingPointSummaryList, InspectionDrawingValuePanel, inspectionDrawingCanvasColumnClassName } from '../../features/part-measurement/inspection-drawing';
import { SelfInspectionAutosaveBadge } from '../../features/part-measurement/SelfInspectionAutosaveBadge';
import { buildSelfInspectionEntryDraft, listDirtySelfInspectionEntryIndices, selfInspectionEntryPageForEntryIndex } from '../../features/part-measurement/selfInspectionEntryDraft';
import { SelfInspectionEntrySlotSelector } from '../../features/part-measurement/SelfInspectionEntrySlotSelector';
import { SelfInspectionFingerInput } from '../../features/part-measurement/SelfInspectionFingerInput';
import { SelfInspectionInspectorJudgementPanel } from '../../features/part-measurement/SelfInspectionInspectorJudgementPanel';
import { SelfInspectionKioskButton } from '../../features/part-measurement/SelfInspectionKioskButton';
import { selfInspectionModeDisplayLabel } from '../../features/part-measurement/selfInspectionModeDisplayLabel';
import { SelfInspectionNfcRegistrationPanel } from '../../features/part-measurement/SelfInspectionNfcRegistrationPanel';
import { SelfInspectionOutOfToleranceControl } from '../../features/part-measurement/SelfInspectionOutOfToleranceControl';
import { KIOSK_SELF_INSPECTION_LIST_PATH } from '../../features/part-measurement/selfInspectionRoutes';
import { selfInspectionDrawingZoomEnabled } from '../../features/part-measurement/selfInspectionSessionDrawingPanelState';
import { SelfInspectionSessionHeader } from '../../features/part-measurement/SelfInspectionSessionHeader';
import { useSelfInspectionPath } from '../../features/part-measurement/selfInspectionTabletRoutes';

import { WorkerPicker } from './self-inspection-tablet/WorkerPicker';
import { useSelfInspectionLeaveLock } from './useSelfInspectionLeaveLock';
import { useSelfInspectionSessionActions } from './useSelfInspectionSessionActions';
import { useSelfInspectionSessionContext } from './useSelfInspectionSessionContext';

import type { SelfInspectionSessionPageProps } from './useSelfInspectionSessionContext';

export function KioskSelfInspectionSessionPage(props: SelfInspectionSessionPageProps) {
  const nameEnabled = useKioskConfig({ select: config => config.selfInspectionNameAuthEnabled === true }).data;
  const byName = props.nameAuthDevice ?? (props.mode === 'inspector' && nameEnabled === true);
  const sessionContext = useSelfInspectionSessionContext({ ...props, nameAuthDevice: byName });
  const pathFor = useSelfInspectionPath();
  const {
    resolvedSessionId, resolveMutation, startState, resolveError, sessionQuery, session,
    isSessionIdentityReady, isInspectorMode, requiredEntryCount, measurementActorLabel,
    activeMeasurementActorAuthentication, guideMode, guideActionsEnabled, drawingBlobUrl,
    handleManualZoom, zoomIn, zoomOut, handleFitToView, fitToView, resumeGuided, navigate,
    setResetPhase, workbenchCameraEnabled, toggleWorkbenchCamera, resetPhase,
    fingerCamera, fingerInputEnabled, toggleFingerInput,
    pendingOutOfToleranceCommit, isDrawingCanvasReady, sessionEmployeeGateReady,
    handleSelectPointManual, zoom, fitGeneration, focusRequest, handleUserScroll, drawingPanelPhase,
    drawingLoadError, registration, requireMeasuringInstrumentTag, selectedEntryIndex,
    inspectorSlotStates, selectedInspectorSlotNotice, draftAutosaveStatus, draftAutosaveAtLabel,
    entryIndexPage, setEntryIndexPage, markUserStarted, consumeNextBlurGuideAdvance, flushAutosave,
    handleUserEntrySelect, setSelectedEntryIndex, setActionError,
    setDraftValuesByEntryIndex,
    selectedInspectorSlotBlocked, setInspectorJudgementsByValueId, goToNextPointManual,
    operatorValuesByPointId,
  } = sessionContext;
  const {
    sessionHeaderNotice, resumeGuideActionState, resetDisabled, resetDestructiveDescriptionText,
    runSessionReset, cancelOutOfToleranceCommit, confirmOutOfToleranceCommit, activeDraft,
    selectedPoint, selectedSavedEntry, visibleEntrySlots, selectedSlotLabel, entryPageCount,
    selectedItem, isSessionInputLocked, isPointSelectionLocked, onValuePanelCommit, selectedOutOfToleranceState,
    fingerInputBlocked, onFingerCommit, clearAcknowledgementIfChanged,
    requestSelectedOutOfToleranceAcknowledgement, usesInspectorFinalJudgement,
    pendingInspectorJudgementValues, selectedInspectorDraft, selectedInspectorJudgements,
    isSavingEntry, inspectorActionsBlocked, saveInspectorJudgements, saveActionState,
    persistCurrentEntry, isPersistingEntry, completeActionState, completeActionHint, completeSession,
    measurementStatusOverrides,
  } = useSelfInspectionSessionActions(sessionContext, pathFor(KIOSK_SELF_INSPECTION_LIST_PATH));
  const isLeaveLocked = useSelfInspectionLeaveLock(isSavingEntry);
  const backToList = () => {
    if (session) {
      const dirty = listDirtySelfInspectionEntryIndices(
        session, sessionContext.draftValuesByEntryIndex, sessionContext.savedDraftByEntryIndex
      );
      if (session.entries.some(entry => entry.persistenceStatus === 'confirmed' && dirty.includes(entry.entryIndex)) &&
          !window.confirm(DEFAULT_UNSAVED_NAVIGATION_MESSAGE)) return;
    }
    flushAutosave();
    navigate(pathFor(KIOSK_SELF_INSPECTION_LIST_PATH));
  };

  if (!resolvedSessionId && resolveMutation.isPending) {
    return <div className="flex min-h-0 flex-1 items-center justify-center bg-slate-900 text-white">セッション作成中…</div>;
  }

  if (!resolvedSessionId && !startState) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center bg-slate-900 p-4 text-center text-amber-200">
        自主検査の開始情報が不足しています。一覧または順位ボードから開き直してください。
      </div>
    );
  }

  if (!resolvedSessionId && resolveError) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center bg-slate-900 p-4 text-center text-amber-200">
        {resolveError}
      </div>
    );
  }

  if (sessionQuery.isError && !isSessionIdentityReady) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-slate-900 p-4 text-center text-amber-200">
        <p role="alert">検査記録を表示できません。</p>
        <SelfInspectionKioskButton size="compact" onClick={() => navigate(pathFor(KIOSK_SELF_INSPECTION_LIST_PATH))}>
          一覧へ
        </SelfInspectionKioskButton>
      </div>
    );
  }

  if (!session || !isSessionIdentityReady) {
    return <div className="flex min-h-0 flex-1 items-center justify-center bg-slate-900 text-white">読込中…</div>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1 bg-slate-900 p-1 text-white" data-saving={isSavingEntry || undefined}>
      <SelfInspectionSessionHeader
        productNo={session.productNo}
        fhincd={session.fhincd}
        resourceCd={session.resourceCd}
        fhinmei={session.fhinmei}
        modeLabel={selfInspectionModeDisplayLabel(
          session.selfInspectionMode,
          session.selfInspectionFixedCount ?? session.selfInspectionSampleSize
        ) + (isInspectorMode ? ' / 検査員再測定' : '')}
        requiredEntryCount={requiredEntryCount}
        entryCountBlockedReason={session.entryCountBlockedReason ?? null}
        actorLabel={measurementActorLabel}
        actorDisplayName={activeMeasurementActorAuthentication?.employeeDisplayName}
        notice={sessionHeaderNotice}
        guideMode={guideMode}
        guideActionsEnabled={guideActionsEnabled}
        canResumeGuide={resumeGuideActionState.enabled}
        zoomEnabled={selfInspectionDrawingZoomEnabled(drawingBlobUrl)}
        onZoomIn={() => {
          handleManualZoom();
          zoomIn();
        }}
        onZoomOut={() => {
          handleManualZoom();
          zoomOut();
        }}
        onFitToView={() => {
          handleFitToView();
          fitToView();
        }}
        onResumeGuide={resumeGuided}
        onBackToList={backToList}
        backDisabled={isLeaveLocked}
        onReset={isInspectorMode ? undefined : () => setResetPhase('destructive')}
        resetDisabled={resetDisabled}
        workbenchCameraEnabled={workbenchCameraEnabled}
        onToggleWorkbenchCamera={toggleWorkbenchCamera}
        fingerInputEnabled={fingerInputEnabled}
        fingerInputDisabled={fingerInputBlocked && !fingerInputEnabled}
        onToggleFingerInput={fingerCamera ? toggleFingerInput : undefined}
      />

      <ConfirmDialog
        isOpen={resetPhase === 'destructive'}
        title="自主検査を初期化しますか？"
        description={resetDestructiveDescriptionText}
        confirmLabel="初期化する"
        tone="danger"
        onCancel={() => setResetPhase(null)}
        onConfirm={() => {
          if (session.completedAt) {
            setResetPhase('completed');
            return;
          }
          void runSessionReset(false);
        }}
      />
      <ConfirmDialog
        isOpen={resetPhase === 'completed'}
        title="完了済みの実績を削除します"
        description="完了済みを含む本番の入力実績がすべて削除され、最新図面の新しいセッションで再開します。この操作は取り消せません。"
        confirmLabel="削除して再開"
        tone="danger"
        onCancel={() => setResetPhase(null)}
        onConfirm={() => void runSessionReset(true)}
      />
      <ConfirmDialog
        isOpen={pendingOutOfToleranceCommit !== null}
        title="公差外の測定値です"
        description={
          pendingOutOfToleranceCommit
            ? `測定値 ${pendingOutOfToleranceCommit.value} は合格範囲外です。再入力するか、公差外のまま次へ進みます。`
            : undefined
        }
        cancelLabel="再入力"
        confirmLabel="公差外のまま進む"
        tone="danger"
        onCancel={cancelOutOfToleranceCommit}
        onConfirm={confirmOutOfToleranceCommit}
      />

      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto xl:flex-row xl:overflow-visible">
        <div
          className={clsx(
            inspectionDrawingCanvasColumnClassName,
            'relative rounded border border-white/15 bg-slate-950/50 p-1'
          )}
        >
          {isDrawingCanvasReady && drawingBlobUrl ? (
            <InspectionDrawingCanvas
              imageUrl={drawingBlobUrl}
              points={activeDraft?.points ?? []}
              inputStatusByPointId={activeDraft?.inputStatusByPointId}
              mode="test"
              selectedPointId={selectedPoint?.id ?? null}
              onSelectPoint={sessionEmployeeGateReady ? handleSelectPointManual : () => undefined}
              zoom={zoom}
              fitGeneration={fitGeneration}
              focusRequest={sessionEmployeeGateReady ? focusRequest : undefined}
              onUserScroll={handleUserScroll}
            />
          ) : drawingPanelPhase === 'loading' ? (
            <div className="flex flex-1 items-center justify-center text-white/60">図面を読み込み中…</div>
          ) : drawingPanelPhase === 'error' ? (
            <div className="flex flex-1 items-center justify-center text-amber-200">
              {drawingLoadError ?? '図面の読み込みに失敗しました'}
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center text-white/60">図面がありません。</div>
          )}
          {fingerInputEnabled && (
            <SelfInspectionFingerInput
              scopeKey={`${session.id}:${selectedEntryIndex}`}
              blocked={fingerInputBlocked}
              point={selectedPoint}
              item={selectedItem}
              onOpen={markUserStarted}
              onCommit={onFingerCommit}
            />
          )}
          {!sessionEmployeeGateReady && byName ? (
            <WorkerPicker key={session.id} inspector sessionId={session.id} onAuthenticated={({ id, employee }) => {
              sessionContext.setActiveMeasurementActorAuthentication({ id, employeeDisplayName: employee.displayName });
              setActionError(null);
            }} />
          ) : !sessionEmployeeGateReady ? (
            <div
              className="absolute inset-0 z-20 flex items-center justify-center bg-slate-950/75 p-4"
              data-self-inspection-employee-gate
            >
              <div className="max-w-md rounded-xl border border-cyan-300/40 bg-slate-900/95 px-5 py-4 text-center shadow-lg">
                <h3 className="text-lg font-bold text-cyan-100">{measurementActorLabel}NFCタグをスキャン</h3>
                <p className="mt-2 text-sm leading-relaxed text-white/75">
                  スキャンするまで測定値を選べません。社員タグをリーダーにかざしてください。
                </p>
                <div className="mt-3 inline-flex items-center justify-center rounded-full border border-cyan-300/50 px-4 py-1 text-xs font-semibold tracking-widest text-cyan-200">
                  NFC
                </div>
              </div>
            </div>
          ) : null}
        </div>

        <div
          className="flex min-h-0 min-w-0 shrink-0 flex-col gap-1.5 xl:w-[360px]"
          data-testid="self-inspection-session-right-pane"
        >
          {!byName && <SelfInspectionNfcRegistrationPanel
            registration={registration}
            requireMeasuringInstrumentTag={requireMeasuringInstrumentTag}
            instrumentUsages={selectedSavedEntry?.instrumentUsages ?? []}
            messagePlacement="external"
            compact
          />}

          <SelfInspectionEntrySlotSelector
            slots={visibleEntrySlots}
            selectedEntryIndex={selectedEntryIndex}
            isInspectorMode={isInspectorMode}
            sessionEmployeeGateReady={sessionEmployeeGateReady}
            inspectorSlotStates={inspectorSlotStates}
            selectedSlotNotice={selectedInspectorSlotNotice}
            isSaving={isSavingEntry}
            autosaveBadge={
              !isInspectorMode && sessionEmployeeGateReady ? (
                <SelfInspectionAutosaveBadge
                  status={draftAutosaveStatus}
                  savedAtLabel={draftAutosaveAtLabel}
                />
              ) : null
            }
            headerRight={
              <>
                <span className="shrink-0 whitespace-nowrap text-xs text-white/70">{selectedSlotLabel} / {requiredEntryCount}</span>
                {entryPageCount > 1 ? (
                  <div className="flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-white/70">
                    <SelfInspectionKioskButton
                      type="button"
                      size="actionCompact"
                      disabled={entryIndexPage <= 0}
                      onClick={() => setEntryIndexPage((page) => Math.max(0, page - 1))}
                    >
                      前へ
                    </SelfInspectionKioskButton>
                    <span>{entryIndexPage + 1} / {entryPageCount}</span>
                    <SelfInspectionKioskButton
                      type="button"
                      size="actionCompact"
                      disabled={entryIndexPage >= entryPageCount - 1}
                      onClick={() => setEntryIndexPage((page) => Math.min(entryPageCount - 1, page + 1))}
                    >
                      次へ
                    </SelfInspectionKioskButton>
                  </div>
                ) : null}
              </>
            }
            onRefresh={() => void sessionQuery.refetch()}
            onPointerDownCapture={consumeNextBlurGuideAdvance}
            onSelect={(entryIndex) => {
              if (entryIndex !== selectedEntryIndex) flushAutosave();
              handleUserEntrySelect(entryIndex);
              setSelectedEntryIndex(entryIndex);
              setEntryIndexPage(selfInspectionEntryPageForEntryIndex(session, entryIndex));
              setActionError(null);
            }}
          />

          <div className="shrink-0" onPointerDownCapture={isSessionInputLocked ? undefined : markUserStarted} onInputCapture={markUserStarted}>
            <InspectionDrawingValuePanel
              point={selectedPoint}
              savedTemplateItem={selectedItem ?? undefined}
              valueInputMode="self_inspection_options"
              hundredthsKeypadLayout="singleRowCompact"
              showInputStatus={false}
              valueCommitScopeKey={
                session ? `${session.id}:${selectedEntryIndex}` : undefined
              }
              readOnly={isSessionInputLocked}
              onValueChange={(value) => {
                if (!selectedPoint || isSessionInputLocked || !session) return;
                clearAcknowledgementIfChanged(value);
                setDraftValuesByEntryIndex((prev) => {
                  const current =
                    prev[selectedEntryIndex] ?? buildSelfInspectionEntryDraft(session, selectedEntryIndex);
                  return {
                    ...prev,
                    [selectedEntryIndex]: {
                      ...current,
                      [selectedPoint.id]: value
                    }
                  };
                });
              }}
              // 保存中も渡したままにする。外すと欄が作り直され、カーソルが動く(確定は readOnly で止まる)。
              onCommitValue={isPointSelectionLocked ? undefined : onValuePanelCommit}
            />
            <SelfInspectionOutOfToleranceControl
              state={selectedOutOfToleranceState}
              disabled={isSessionInputLocked}
              onRequestAcknowledgement={requestSelectedOutOfToleranceAcknowledgement}
            />
          </div>

          <div className="flex shrink-0 flex-col gap-1 rounded border border-white/15 bg-slate-800/70 p-1">
            {isInspectorMode && usesInspectorFinalJudgement ? (
              <SelfInspectionInspectorJudgementPanel
                values={pendingInspectorJudgementValues.map((value) => ({
                  ...value, value: selectedInspectorDraft?.[value.templateItemId] ?? value.value
                }))}
                templateItems={session.template.items}
                selectedByItemId={selectedInspectorJudgements}
                isSaving={isSavingEntry}
                disabled={selectedInspectorSlotBlocked || inspectorActionsBlocked}
                onSelect={(templateItemId, status) => {
                  const value = pendingInspectorJudgementValues.find((row) => row.templateItemId === templateItemId);
                  if (value) setInspectorJudgementsByValueId((previous) => ({ ...previous, [value.id]: status }));
                }}
                onSave={() => void saveInspectorJudgements()}
              />
            ) : null}
            <div
              className="grid w-full max-w-[360px] shrink-0 gap-1"
              data-self-inspection-session-actions
            >
              <div className="grid grid-cols-2 gap-1">
                <SelfInspectionKioskButton
                  type="button"
                  size="actionCompact"
                  data-save-button
                  aria-label="入力を保存"
                  disabled={!saveActionState.enabled}
                  highlighted={saveActionState.enabled}
                  onPointerDownCapture={consumeNextBlurGuideAdvance}
                  onClick={() => void persistCurrentEntry()}
                >
                  {isPersistingEntry ? '保存中' : '入力を保存'}
                </SelfInspectionKioskButton>
                <SelfInspectionKioskButton
                  type="button"
                  size="actionCompact"
                  onPointerDownCapture={() => consumeNextBlurGuideAdvance()}
                  onPointerDown={() => consumeNextBlurGuideAdvance()}
                  onTouchStart={() => consumeNextBlurGuideAdvance()}
                  onClick={goToNextPointManual}
                >
                  次の測定点
                </SelfInspectionKioskButton>
              </div>
              {!isInspectorMode || usesInspectorFinalJudgement ? <SelfInspectionKioskButton
                type="button"
                size="actionCompact"
                data-save-button
                disabled={!completeActionState.enabled || (isInspectorMode && inspectorActionsBlocked)}
                highlighted={completeActionState.enabled}
                title={completeActionHint ?? undefined}
                onPointerDownCapture={consumeNextBlurGuideAdvance}
                onClick={() => void completeSession()}
              >
                {isInspectorMode
                  ? '最終判定を確定して完了'
                  : session.decisionWorkflow === 'INSPECTOR_FINAL_JUDGEMENT' &&
                      session.recordApprovalRequiredAt &&
                      !session.recordApproval
                    ? '測定を終了'
                    : '自主検査を完了'}
              </SelfInspectionKioskButton> : null}
            </div>
          </div>

          <div
            className="flex min-h-0 flex-1 flex-col overflow-hidden rounded border border-white/15 bg-slate-800/70 p-1.5"
            data-testid="self-inspection-point-history-region"
          >
            <InspectionDrawingPointSummaryList
              points={activeDraft?.points ?? []}
              inputStatusByPointId={activeDraft?.inputStatusByPointId}
              selectedPointId={selectedPoint?.id ?? null}
              disabled={isPointSelectionLocked}
              showMeasurementStatus
              operatorValues={operatorValuesByPointId}
              measurementStatusOverrides={measurementStatusOverrides}
              layout="twoColumn"
              onSelectPointerDownCapture={consumeNextBlurGuideAdvance}
              onSelectPoint={(pointId) => {
                handleSelectPointManual(pointId);
                setActionError(null);
              }}
              variant="sidebar"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
