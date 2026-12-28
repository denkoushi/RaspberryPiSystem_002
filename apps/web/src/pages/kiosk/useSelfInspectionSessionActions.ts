import { useCallback, useEffect, useMemo, useState } from 'react';

import { templateItemToDrawingPoint } from '../../features/part-measurement/inspection-drawing';
import { applySelfInspectionEntrySaveToSessionCache } from '../../features/part-measurement/mergeSelfInspectionSessionAfterEntrySave';
import { resolveNextRequiredSelfInspectionEntryIndex } from '../../features/part-measurement/resolveNextRequiredSelfInspectionEntryIndex';
import { listDirtySelfInspectionEntryIndices, selfInspectionEntryPageCountForSession, selfInspectionEntryPageForEntryIndex, selfInspectionEntrySlotsForPage } from '../../features/part-measurement/selfInspectionEntryDraft';
import { inspectorSlotStateForEntry, resolveFirstInspectorUsableEntryIndex } from '../../features/part-measurement/selfInspectionInspectorSlotState';
import { buildSelfInspectionMeasurementStatusOverrides, resolveSelfInspectionOutOfToleranceUiState } from '../../features/part-measurement/selfInspectionOutOfToleranceUiState';
import { KIOSK_SELF_INSPECTION_LIST_PATH } from '../../features/part-measurement/selfInspectionRoutes';
import {
  hasDirtySelfInspectionDrafts,
  resolveSelfInspectionCompleteActionState,
  resolveSelfInspectionResumeGuideActionState,
  resolveSelfInspectionSaveActionState,
  selfInspectionActionReasonMessage
} from '../../features/part-measurement/selfInspectionSessionActionState';
import { resolveSelfInspectionSessionNotice } from '../../features/part-measurement/selfInspectionSessionNotice';
import { resolveSelfInspectionTemplateItemInputStatus } from '../../features/part-measurement/selfInspectionTemplateItemInputStatus';
import { buildMeasurementValuePayload } from '../../features/part-measurement/useSelfInspectionEntryDrafts';

import { getSelfInspectionApiErrorMessage } from './useSelfInspectionSessionContext';

import type { useSelfInspectionSessionContext, ValuePanelCommit } from './useSelfInspectionSessionContext';
import type { SelfInspectionValueCommitPayload } from '../../features/part-measurement/selfInspectionGuidedFocus';
import type { SelfInspectionLotEntryDto } from '../../features/part-measurement/types';


export function useSelfInspectionSessionActions(sessionContext: ReturnType<typeof useSelfInspectionSessionContext>, listPath = KIOSK_SELF_INSPECTION_LIST_PATH) {
  const {
    isInspectorMode, resolvedSessionId, navigate, session, entryIndexPage, isSessionIdentityReady, inspectorSlotStates,
    selectedEntryIndex, setSelectedEntryIndex, setEntryIndexPage, setActionError,
    draftValuesByEntryIndex, selectedPointId, outOfToleranceAcknowledgedByEntryIndex,
    sessionEmployeeGateReady, selectedInspectorSlotBlocked, requireMeasuringInstrumentTag,
    registration, inspectorJudgementsByValueId, savedDraftByEntryIndex, createEntryMutation,
    updateEntryMutation, createInspectorEntryMutation, updateInspectorEntryMutation,
    saveInspectorJudgementsMutation, completeSessionMutation, isEntryFreshnessPending,
    resetSessionMutation, isSessionReadOnly, isDrawingCanvasReady, guideMode, guideActionsEnabled,
    registrationDirty, actionError, guideHint, hasUnsavedRegistrationDrafts, isEntryFocusFetching,
    setResetPhase, isSessionPlaceholderData, persistInFlightRef, getDraftForSave, waitForAutosaveIdle,
    activeMeasurementActorAuthentication, recordSavedDraft, latestSessionRef,
    enterManualAfterPersist, prepareAutoAdvanceToEntry, setPendingOutOfToleranceCommit,
    handleCommitValue, pendingOutOfToleranceCommit, setOutOfToleranceAcknowledgedByEntryIndex,
  } = sessionContext;
  const entryPageCount = session ? selfInspectionEntryPageCountForSession(session) : 1;
  const visibleEntrySlots = useMemo(
    () => (session ? selfInspectionEntrySlotsForPage(session, entryIndexPage) : []),
    [session, entryIndexPage]
  );
  useEffect(() => {
    if (!isInspectorMode || !session || !isSessionIdentityReady || !inspectorSlotStates) return;
    const selectedState = inspectorSlotStateForEntry(inspectorSlotStates, selectedEntryIndex);
    if (selectedState.operatorState === 'confirmed') return;
    const nextEntryIndex = resolveFirstInspectorUsableEntryIndex(inspectorSlotStates);
    if (nextEntryIndex == null || nextEntryIndex === selectedEntryIndex) return;
    setSelectedEntryIndex(nextEntryIndex);
    setEntryIndexPage(selfInspectionEntryPageForEntryIndex(session, nextEntryIndex));
    setActionError(null);
  }, [inspectorSlotStates, isInspectorMode, isSessionIdentityReady, selectedEntryIndex, session, setActionError, setEntryIndexPage, setSelectedEntryIndex]);
  const selectedSlotLabel = useMemo(() => {
    if (!session) return '';
    const slot = visibleEntrySlots.find((s) => s.entryIndex === selectedEntryIndex);
    return slot?.entrySlotLabel ?? String(selectedEntryIndex + 1);
  }, [selectedEntryIndex, session, visibleEntrySlots]);

  const activeDraft = useMemo(() => {
    if (!session) return null;
    const values = draftValuesByEntryIndex[selectedEntryIndex] ?? {};
    return {
      entryIndex: selectedEntryIndex,
      values,
      points: session.template.items.map((item) => templateItemToDrawingPoint(item, values[item.id] ?? '')),
      inputStatusByPointId: Object.fromEntries(session.template.items.map((item) =>
        [item.id, resolveSelfInspectionTemplateItemInputStatus(item, values[item.id] ?? '')]))
    };
  }, [draftValuesByEntryIndex, selectedEntryIndex, session]);

  const selectedPoint = activeDraft?.points.find((point) => point.id === selectedPointId) ?? activeDraft?.points[0] ?? null;
  const templateItems = session?.template.items;
  const selectedItem = templateItems?.find((item) => item.id === selectedPoint?.id) ?? null;
  const acknowledgedByPointId = useMemo(
    () => outOfToleranceAcknowledgedByEntryIndex[selectedEntryIndex] ?? {},
    [outOfToleranceAcknowledgedByEntryIndex, selectedEntryIndex]
  );
  const selectedOutOfToleranceState = useMemo(
    () =>
      resolveSelfInspectionOutOfToleranceUiState(
        selectedItem,
        selectedPoint?.testValue ?? '',
        acknowledgedByPointId
      ),
    [acknowledgedByPointId, selectedItem, selectedPoint?.testValue]
  );
  const measurementStatusOverrides = useMemo(
    () =>
      buildSelfInspectionMeasurementStatusOverrides(
        templateItems ?? [],
        activeDraft?.values ?? {},
        acknowledgedByPointId
      ),
    [acknowledgedByPointId, activeDraft?.values, templateItems]
  );
  const selectedSavedEntry = useMemo(
    () => session?.entries.find((entry) => entry.entryIndex === selectedEntryIndex) ?? null,
    [selectedEntryIndex, session?.entries]
  );
  const entryRegistrationReady =
    sessionEmployeeGateReady &&
    !selectedInspectorSlotBlocked &&
    (!requireMeasuringInstrumentTag ||
      Boolean(registration.measuringInstrumentTagUid || selectedSavedEntry?.measuringInstrumentId));
  const selectedInspectorEntry =
    isInspectorMode && session?.focusedEntry?.entryIndex === selectedEntryIndex
      ? session.focusedEntry
      : null;
  const selectedInspectorEntryJudged = Boolean(selectedInspectorEntry?.values.some(
    (value) => value.judgementStatus === 'FINAL_OK' || value.judgementStatus === 'FINAL_NG'
  ));
  const pendingInspectorJudgementValues = useMemo(
    () =>
      selectedInspectorEntry?.values.filter(
        (value) => value.operatorReviewStatus === 'PENDING'
      ) ?? [],
    [selectedInspectorEntry]
  );
  const selectedInspectorJudgements = Object.fromEntries(pendingInspectorJudgementValues.map(
    (value) => [value.templateItemId, inspectorJudgementsByValueId[value.id]]
  ));
  const dirtyInspectorEntryIndices = isInspectorMode && session
    ? listDirtySelfInspectionEntryIndices(session, draftValuesByEntryIndex, savedDraftByEntryIndex) : [];
  const selectedInspectorDraft = dirtyInspectorEntryIndices.includes(selectedEntryIndex)
    ? draftValuesByEntryIndex[selectedEntryIndex] : undefined;
  const usesInspectorFinalJudgement = session?.decisionWorkflow === 'INSPECTOR_FINAL_JUDGEMENT';
  const canSaveInspectorJudgements =
    usesInspectorFinalJudgement &&
    !selectedInspectorSlotBlocked &&
    pendingInspectorJudgementValues.length > 0 &&
    pendingInspectorJudgementValues.every((value) => {
      const status = selectedInspectorJudgements[value.templateItemId] ?? value.judgementStatus;
      return status === 'FINAL_OK' || status === 'FINAL_NG';
    });

  const [isAwaitingAutosave, setIsAwaitingAutosave] = useState(false);
  const [isPersistingEntry, setIsPersistingEntry] = useState(false);
  const isSavingEntry =
    isAwaitingAutosave ||
    createEntryMutation.isPending ||
    updateEntryMutation.isPending ||
    createInspectorEntryMutation.isPending ||
    updateInspectorEntryMutation.isPending ||
    saveInspectorJudgementsMutation.isPending;
  const isCompletingSession = completeSessionMutation.isPending;
  const inspectorActionsBlocked = isSavingEntry || isCompletingSession || isEntryFreshnessPending || !isSessionIdentityReady;
  const isResettingSession = resetSessionMutation.isPending;
  const resetDisabled =
    !isSessionIdentityReady || isSavingEntry || isCompletingSession || isResettingSession;

  const sessionActionContext = useMemo(() => {
    if (!session) return null;
    return {
      session,
      selectedEntryIndex,
      draftValuesByEntryIndex,
      savedDraftByEntryIndex,
      isSessionReadOnly,
      isSavingEntry,
      isCompletingSession,
      isDrawingCanvasReady,
      guideMode,
      guideActionsEnabled,
      entryRegistrationReady,
      entryRegistrationDirty: registrationDirty,
      requireMeasuringInstrumentTag,
      sessionEmployeeGateReady,
      outOfToleranceAcknowledgedByEntryIndex
    };
  }, [
    draftValuesByEntryIndex,
    guideActionsEnabled,
    guideMode,
    isCompletingSession,
    isDrawingCanvasReady,
    isSavingEntry,
    isSessionReadOnly,
    entryRegistrationReady,
    registrationDirty,
    requireMeasuringInstrumentTag,
    savedDraftByEntryIndex,
    selectedEntryIndex,
    sessionEmployeeGateReady,
    outOfToleranceAcknowledgedByEntryIndex,
    session
  ]);

  const saveActionState = useMemo(
    () =>
      !sessionActionContext || !isSessionIdentityReady
        ? { enabled: false, reason: 'read_only' as const }
        : isEntryFreshnessPending
          ? { enabled: false, reason: 'syncing_latest' as const }
          : resolveSelfInspectionSaveActionState(sessionActionContext),
    [isEntryFreshnessPending, isSessionIdentityReady, sessionActionContext]
  );

  const completeActionState = useMemo(
    () => {
      if (isInspectorMode) {
        const measurementsComplete = session?.inspectorMeasurementState === 'complete';
        const judgementsComplete = (session?.pendingReviewCount ?? 0) === 0;
        return {
          enabled: Boolean(
            sessionEmployeeGateReady && session && measurementsComplete && judgementsComplete
          ),
          reason: !sessionEmployeeGateReady
            ? ('session_employee_gate' as const)
            : !measurementsComplete
              ? ('incomplete_values' as const)
              : !judgementsComplete
                ? ('pending_review' as const)
                : null
        };
      }
      if (!sessionActionContext || !isSessionIdentityReady) {
        return { enabled: false, reason: 'read_only' as const };
      }
      if (isEntryFreshnessPending) {
        return { enabled: false, reason: 'syncing_latest' as const };
      }
      const state = resolveSelfInspectionCompleteActionState(sessionActionContext);
      if (
        session?.decisionWorkflow === 'INSPECTOR_FINAL_JUDGEMENT' &&
        state.reason === 'record_approval_required'
      ) {
        return { enabled: true, reason: null };
      }
      return state;
    },
    [isEntryFreshnessPending, isInspectorMode, isSessionIdentityReady, session, sessionActionContext, sessionEmployeeGateReady]
  );
  // On name-auth devices the worker picker itself is the gate; an NFC prompt would be wrong.
  const reasonMessage = (reason: Parameters<typeof selfInspectionActionReasonMessage>[0]) =>
    sessionContext.nameAuthDevice && reason === 'session_employee_gate' ? null : selfInspectionActionReasonMessage(reason);
  const completeActionHint = isInspectorMode
    ? completeActionState.enabled
      ? null
      : completeActionState.reason === 'session_employee_gate'
        ? reasonMessage(completeActionState.reason)
        : completeActionState.reason === 'pending_review'
          ? '測定者側でNGだった全測定点に最終OK／NGを入力してください。'
          : '検査員の必要件数をすべて保存すると最終判定を確定できます。'
    : reasonMessage(completeActionState.reason);
  const saveReasonMessage = saveActionState.enabled
    ? null
    : reasonMessage(saveActionState.reason);
  const visibleCompleteHint =
    (completeActionState.reason === 'record_approval_required' || (isInspectorMode && usesInspectorFinalJudgement))
      ? completeActionHint
      : null;
  const sessionHeaderNotice = resolveSelfInspectionSessionNotice({
    actionError,
    nfcMessage: registration.message,
    guideHint,
    saveReason: saveReasonMessage,
    saveReasonIsOutOfTolerance: saveActionState.reason === 'ng_value',
    saveReasonIsNoChanges: saveActionState.reason === 'no_changes',
    completeHint: visibleCompleteHint
  });

  const resumeGuideActionState = useMemo(
    () =>
      sessionActionContext && isSessionIdentityReady
        ? resolveSelfInspectionResumeGuideActionState(sessionActionContext)
        : { enabled: false, reason: 'read_only' as const },
    [isSessionIdentityReady, sessionActionContext]
  );

  const hasUnsavedDraftChangesForReset = useMemo(() => {
    if (!session) return false;
    return (
      hasDirtySelfInspectionDrafts(session, draftValuesByEntryIndex, savedDraftByEntryIndex) ||
      hasUnsavedRegistrationDrafts
    );
  }, [draftValuesByEntryIndex, hasUnsavedRegistrationDrafts, savedDraftByEntryIndex, session]);

  const isPointSelectionLocked =
    isSessionReadOnly ||
    isCompletingSession ||
    (isInspectorMode && (isSavingEntry || selectedInspectorEntryJudged)) ||
    isEntryFocusFetching ||
    !sessionEmployeeGateReady ||
    selectedInspectorSlotBlocked;
  // 保存中に入れ直した値が、保存する値に混ざったり、保存済みの件に残ったりしないように、入力は保存中も止める。
  const isSessionInputLocked = isPointSelectionLocked || isSavingEntry;

  const resetDestructiveDescriptionText = hasUnsavedDraftChangesForReset
    ? '入力値と参照図面を初期化し、最新の有効検査図面でやり直します。未保存の入力またはNFC読み取りがあります。リセットすると破棄されます。'
    : '入力値と参照図面を初期化し、最新の有効検査図面でやり直します。';

  const runSessionReset = async (confirmCompletedSessionReset: boolean) => {
    if (!session || !resolvedSessionId) return;
    setResetPhase(null);
    setActionError(null);
    try {
      const result = await resetSessionMutation.mutateAsync({
        sessionId: resolvedSessionId,
        body: {
          confirmDestructiveReset: true,
          confirmCompletedSessionReset,
          requestId: crypto.randomUUID()
        }
      });
      navigate(sessionContext.sessionPath(result.newSession.id), { replace: true });
    } catch (error: unknown) {
      setActionError(getSelfInspectionApiErrorMessage(error, '初期化に失敗しました。'));
    }
  };

  const persistEntry = async (entryIndex: number): Promise<SelfInspectionLotEntryDto | null> => {
    if (!session || !sessionActionContext || !isSessionIdentityReady || isSessionPlaceholderData || isEntryFreshnessPending || persistInFlightRef.current) {
      return null;
    }
    // 待つ間は新しい自動保存を止める(押した時点の入力を、自動保存の後の版で送る)。
    persistInFlightRef.current = true;
    try {
      setIsAwaitingAutosave(true);
      await waitForAutosaveIdle();
    } finally {
      setIsAwaitingAutosave(false);
      persistInFlightRef.current = false;
    }
    if (latestSessionRef.current?.id !== session.id) return null;
    const draftForSave = getDraftForSave(latestSessionRef.current ?? session, entryIndex);
    if (!draftForSave) return null;
    const { draft, acknowledged: acknowledgedByPointId, revision, existing } = draftForSave;
    const isSelectedEntry = entryIndex === selectedEntryIndex;
    const saveState = resolveSelfInspectionSaveActionState({
      ...sessionActionContext,
      selectedEntryIndex: entryIndex,
      entryRegistrationReady: isSelectedEntry ? entryRegistrationReady
        : sessionEmployeeGateReady && (!requireMeasuringInstrumentTag || Boolean(existing?.measuringInstrumentId)),
      entryRegistrationDirty: isSelectedEntry && registrationDirty
    });
    if (!saveState.enabled) {
      const message = selfInspectionActionReasonMessage(saveState.reason);
      if (message) setActionError(message);
      return null;
    }
    if (!activeMeasurementActorAuthentication) {
      setActionError(
        selfInspectionActionReasonMessage(
          'missing_employee_registration'
        )
      );
      return null;
    }
    persistInFlightRef.current = true;
    setActionError(null);
    const payload = {
      measurementActorAuthenticationId: activeMeasurementActorAuthentication.id,
      measuringInstrumentTagUid: isSelectedEntry ? registration.measuringInstrumentTagUid : null,
      values: buildMeasurementValuePayload(session, draft, acknowledgedByPointId)
    };
    try {
      const savedEntry = isInspectorMode
        ? existing && revision !== null
          ? await updateInspectorEntryMutation.mutateAsync({
              sessionId: session.id,
              entryId: existing.id,
              body: {
                entryIndex,
                ...payload,
                ifUnmodifiedSince: revision
              }
            })
          : await createInspectorEntryMutation.mutateAsync({
              sessionId: session.id,
              body: {
                entryIndex,
                ...payload
              }
            })
        : existing && revision !== null
          ? await updateEntryMutation.mutateAsync({
              sessionId: session.id,
              entryId: existing.id,
              body: {
                ...payload,
                ifUnmodifiedSince: revision
              }
            })
          : await createEntryMutation.mutateAsync({
              sessionId: session.id,
              body: {
                entryIndex,
                ...payload
              }
            });
      recordSavedDraft(entryIndex, draft, savedEntry);
      return savedEntry;
    } catch (error: unknown) {
      setActionError(getSelfInspectionApiErrorMessage(error, '入力の保存に失敗しました。'));
      return null;
    } finally {
      persistInFlightRef.current = false;
    }
  };

  /** onSaved を渡すと、保存に成功したとき次の件へ自動で進まず、それを呼ぶ。 */
  const persistCurrentEntry = async (onSaved?: () => void) => {
    if (!saveActionState.enabled || !activeDraft) return;
    setIsPersistingEntry(true);
    const savedEntry = await persistEntry(activeDraft.entryIndex).finally(() => setIsPersistingEntry(false));
    if (!savedEntry) return;
    if (onSaved) {
      onSaved();
      return;
    }

    const baseSession = latestSessionRef.current ?? session;
    const sessionSnapshot = baseSession
      ? applySelfInspectionEntrySaveToSessionCache(baseSession, savedEntry, activeDraft.entryIndex)
      : undefined;
    if (!sessionSnapshot) {
      enterManualAfterPersist();
      return;
    }

    const nextEntryIndex = resolveNextRequiredSelfInspectionEntryIndex(
      sessionSnapshot,
      activeDraft.entryIndex
    );
    if (nextEntryIndex == null) {
      enterManualAfterPersist();
      return;
    }

    prepareAutoAdvanceToEntry(nextEntryIndex);
    setSelectedEntryIndex(nextEntryIndex);
    setEntryIndexPage(selfInspectionEntryPageForEntryIndex(sessionSnapshot, nextEntryIndex));
    setActionError(null);
  };

  const completeSession = async () => {
    if (!completeActionState.enabled || !session || !isSessionIdentityReady) {
      return;
    }
    if (isInspectorMode) {
      if (!usesInspectorFinalJudgement || inspectorActionsBlocked || persistInFlightRef.current) return;
      for (const entryIndex of dirtyInspectorEntryIndices) {
        if (!(await persistEntry(entryIndex))) return;
      }
      setActionError(null);
      try {
        await completeSessionMutation.mutateAsync(session.id);
        navigate(listPath);
      } catch (error: unknown) {
        setActionError(getSelfInspectionApiErrorMessage(error, '最終判定の確定に失敗しました。'));
      }
      return;
    }
    if (
      session.decisionWorkflow === 'INSPECTOR_FINAL_JUDGEMENT' &&
      session.recordApprovalRequiredAt &&
      !session.recordApproval
    ) {
      navigate(listPath);
      return;
    }
    setActionError(null);
    try {
      await completeSessionMutation.mutateAsync(session.id);
    } catch (error: unknown) {
      setActionError(getSelfInspectionApiErrorMessage(error, '完了処理に失敗しました。'));
    }
  };

  const saveInspectorJudgements = async () => {
    if (!session || !selectedInspectorEntry || !canSaveInspectorJudgements || inspectorActionsBlocked || persistInFlightRef.current) return;
    if (!activeMeasurementActorAuthentication) {
      setActionError(selfInspectionActionReasonMessage('missing_employee_registration'));
      return;
    }
    const entry = selectedInspectorDraft ? await persistEntry(selectedEntryIndex) : selectedInspectorEntry;
    if (!entry) return;
    setActionError(null);
    try {
      await saveInspectorJudgementsMutation.mutateAsync({
        sessionId: session.id,
        entryId: entry.id,
        body: {
          measurementActorAuthenticationId: activeMeasurementActorAuthentication.id,
          judgements: pendingInspectorJudgementValues.map((value) => ({
            templateItemId: value.templateItemId,
            inspectorMeasurementValueId: entry.values.find((row) => row.templateItemId === value.templateItemId)?.id ?? value.id,
            judgementStatus:
              selectedInspectorJudgements[value.templateItemId] ?? value.judgementStatus!
          }))
        }
      });
    } catch (error: unknown) {
      setActionError(getSelfInspectionApiErrorMessage(error, '最終判定の保存に失敗しました。'));
    }
  };

  const onValuePanelCommit = useCallback(
    (panelCommit: ValuePanelCommit) => {
      if (!session || isCompletingSession) return;
      const item = session.template.items.find((templateItem) => templateItem.id === panelCommit.pointId);
      if (!item) return;
      const status = resolveSelfInspectionTemplateItemInputStatus(item, panelCommit.value);
      const acknowledged =
        outOfToleranceAcknowledgedByEntryIndex[selectedEntryIndex]?.[panelCommit.pointId] === true;
      if (status === 'ng' && item.valueKind !== 'judgement' && !acknowledged) {
        setPendingOutOfToleranceCommit({ ...panelCommit, entryIndex: selectedEntryIndex });
        setActionError(null);
        return;
      }
      const commit: SelfInspectionValueCommitPayload = {
        pointId: panelCommit.pointId,
        entryIndex: selectedEntryIndex,
        value: panelCommit.value,
        source: panelCommit.source,
        outOfToleranceConfirmed: acknowledged
      };
      handleCommitValue(commit);
    },
    [
      handleCommitValue,
      isCompletingSession,
      outOfToleranceAcknowledgedByEntryIndex,
      selectedEntryIndex,
      session,
      setActionError,
      setPendingOutOfToleranceCommit
    ]
  );

  const requestSelectedOutOfToleranceAcknowledgement = useCallback(() => {
    if (
      !selectedPoint ||
      !selectedOutOfToleranceState ||
      selectedOutOfToleranceState.acknowledged ||
      isSessionInputLocked
    ) {
      return;
    }
    setPendingOutOfToleranceCommit({
      pointId: selectedPoint.id,
      value: selectedPoint.testValue,
      source: 'enter',
      entryIndex: selectedEntryIndex
    });
    setActionError(null);
  }, [
    isSessionInputLocked,
    selectedEntryIndex,
    selectedOutOfToleranceState,
    selectedPoint,
    setActionError,
    setPendingOutOfToleranceCommit
  ]);

  const commitAcknowledgedValue = (commit: ValuePanelCommit & { entryIndex: number }) => {
    setOutOfToleranceAcknowledgedByEntryIndex((prev) => ({
      ...prev,
      [commit.entryIndex]: {
        ...(prev[commit.entryIndex] ?? {}),
        [commit.pointId]: true
      }
    }));
    handleCommitValue({ ...commit, outOfToleranceConfirmed: true });
  };

  const confirmOutOfToleranceCommit = () => {
    if (!pendingOutOfToleranceCommit) return;
    setPendingOutOfToleranceCommit(null);
    commitAcknowledgedValue(pendingOutOfToleranceCommit);
  };

  const clearAcknowledgementIfChanged = (value: string) => {
    if (!selectedPoint || !session) return;
    const savedRow =
      session.focusedEntry?.entryIndex === selectedEntryIndex
        ? session.focusedEntry.values.find((row) => row.templateItemId === selectedPoint.id)
        : undefined;
    const savedValue =
      selectedPoint.valueKind === 'judgement'
        ? savedRow?.judgementResult
        : savedRow?.value;
    if (savedValue !== value) {
      setOutOfToleranceAcknowledgedByEntryIndex((prev) => {
        const current = prev[selectedEntryIndex] ?? {};
        if (current[selectedPoint.id] !== true) return prev;
        const nextForEntry = { ...current };
        delete nextForEntry[selectedPoint.id];
        return {
          ...prev,
          [selectedEntryIndex]: nextForEntry
        };
      });
    }
  };

  const fingerInputBlocked = !selectedPoint || !selectedItem || isSessionInputLocked || !sessionEmployeeGateReady || isInspectorMode ||
    sessionContext.resetPhase !== null || pendingOutOfToleranceCommit !== null;
  const onFingerCommit = (value: string, confirmed: boolean) => {
    if (fingerInputBlocked || !selectedItem) return;
    const status = resolveSelfInspectionTemplateItemInputStatus(selectedItem, value);
    const commit: ValuePanelCommit = { pointId: selectedItem.id, value, source: 'dropdown' };
    if (status === 'ng' && selectedItem.valueKind !== 'judgement') {
      if (confirmed) commitAcknowledgedValue({ ...commit, entryIndex: selectedEntryIndex });
      return;
    }
    if (status !== 'ok' && status !== 'ng') return;
    clearAcknowledgementIfChanged(value);
    onValuePanelCommit(commit);
  };

  const cancelOutOfToleranceCommit = () => {
    setPendingOutOfToleranceCommit(null);
  };

  return {
    sessionHeaderNotice, resumeGuideActionState, resetDisabled, resetDestructiveDescriptionText,
    hasUnsavedDraftChanges: hasUnsavedDraftChangesForReset,
    commitAcknowledgedValue, runSessionReset, cancelOutOfToleranceCommit, confirmOutOfToleranceCommit, activeDraft,
    selectedPoint, selectedSavedEntry, visibleEntrySlots, selectedSlotLabel, entryPageCount,
    selectedItem, isSessionInputLocked, isPointSelectionLocked, onValuePanelCommit, selectedOutOfToleranceState,
    fingerInputBlocked, onFingerCommit, clearAcknowledgementIfChanged,
    requestSelectedOutOfToleranceAcknowledgement, usesInspectorFinalJudgement,
    pendingInspectorJudgementValues, selectedInspectorDraft, selectedInspectorJudgements,
    isSavingEntry, inspectorActionsBlocked, saveInspectorJudgements, saveActionState,
    persistCurrentEntry, isPersistingEntry, completeActionState, completeActionHint, completeSession,
    measurementStatusOverrides,
  };
}
