import clsx from 'clsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useMatch, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { resolveSelfInspectionNfcTagUid } from '../../api/client';
import {
  useCompleteSelfInspectionSession,
  useAuthenticateSelfInspectionMeasurementActor,
  useCreateSelfInspectionEntry,
  useCreateSelfInspectionInspectorEntry,
  useResetSelfInspectionSession,
  useResolveSelfInspectionSession,
  useSelfInspectionInspectorMeasurementSession,
  useSelfInspectionRegistrationPolicy,
  useSelfInspectionSession,
  useSaveSelfInspectionInspectorJudgements,
  useUpdateSelfInspectionEntry,
  useUpdateSelfInspectionInspectorEntry
} from '../../api/hooks';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import {
  InspectionDrawingCanvas,
  InspectionDrawingPointSummaryList,
  InspectionDrawingValuePanel,
  inspectionDrawingCanvasColumnClassName,
  normalizeInspectionDrawingProcessGroup,
  templateItemToDrawingPoint,
  useInspectionDrawingZoom
} from '../../features/part-measurement/inspection-drawing';
import { applySelfInspectionEntrySaveToSessionCache } from '../../features/part-measurement/mergeSelfInspectionSessionAfterEntrySave';
import { resolveNextRequiredSelfInspectionEntryIndex } from '../../features/part-measurement/resolveNextRequiredSelfInspectionEntryIndex';
import { SelfInspectionAutosaveBadge } from '../../features/part-measurement/SelfInspectionAutosaveBadge';
import {
  buildSelfInspectionEntryDraft,
  listDirtySelfInspectionEntryIndices,
  selfInspectionEntryPageCountForSession,
  selfInspectionEntryPageForEntryIndex,
  selfInspectionEntrySlotsForPage
} from '../../features/part-measurement/selfInspectionEntryDraft';
import { SelfInspectionEntrySlotSelector } from '../../features/part-measurement/SelfInspectionEntrySlotSelector';
import { SelfInspectionInspectorJudgementPanel } from '../../features/part-measurement/SelfInspectionInspectorJudgementPanel';
import {
  inspectorSlotStateForEntry,
  presentSelfInspectionInspectorSlotState,
  resolveFirstInspectorUsableEntryIndex
} from '../../features/part-measurement/selfInspectionInspectorSlotState';
import { SelfInspectionKioskButton } from '../../features/part-measurement/SelfInspectionKioskButton';
import { selfInspectionModeDisplayLabel } from '../../features/part-measurement/selfInspectionModeDisplayLabel';
import { SelfInspectionNfcRegistrationPanel } from '../../features/part-measurement/SelfInspectionNfcRegistrationPanel';
import { SelfInspectionOutOfToleranceControl } from '../../features/part-measurement/SelfInspectionOutOfToleranceControl';
import {
  buildSelfInspectionMeasurementStatusOverrides,
  resolveSelfInspectionOutOfToleranceUiState
} from '../../features/part-measurement/selfInspectionOutOfToleranceUiState';
import { KIOSK_SELF_INSPECTION_LIST_PATH, kioskSelfInspectionSessionPath } from '../../features/part-measurement/selfInspectionRoutes';
import {
  hasDirtySelfInspectionDrafts,
  resolveSelfInspectionCompleteActionState,
  resolveSelfInspectionResumeGuideActionState,
  resolveSelfInspectionSaveActionState,
  selfInspectionActionReasonMessage
} from '../../features/part-measurement/selfInspectionSessionActionState';
import {
  resolveSelfInspectionDrawingPanelPhase,
  selfInspectionDrawingZoomEnabled
} from '../../features/part-measurement/selfInspectionSessionDrawingPanelState';
import { resolveSelfInspectionRequiredEntryCount } from '../../features/part-measurement/selfInspectionSessionEntryCount';
import { SelfInspectionSessionHeader } from '../../features/part-measurement/SelfInspectionSessionHeader';
import { resolveSelfInspectionSessionNotice } from '../../features/part-measurement/selfInspectionSessionNotice';
import { resolveSelfInspectionTemplateItemInputStatus } from '../../features/part-measurement/selfInspectionTemplateItemInputStatus';
import { usePartMeasurementDrawingBlobUrl, resolveKioskDrawingDisplayWidth } from '../../features/part-measurement/usePartMeasurementDrawingBlobUrl';
import {
  buildMeasurementValuePayload,
  useSelfInspectionEntryDrafts
} from '../../features/part-measurement/useSelfInspectionEntryDrafts';
import { useSelfInspectionGuidedFocus } from '../../features/part-measurement/useSelfInspectionGuidedFocus';
import { useSelfInspectionNfcRegistration } from '../../features/part-measurement/useSelfInspectionNfcRegistration';
import { useSelfInspectionWorkbenchCameraExperiment } from '../../features/part-measurement/useSelfInspectionWorkbenchCameraExperiment';
import { useNfcStream } from '../../hooks/useNfcStream';

import type { SelfInspectionValueCommitPayload } from '../../features/part-measurement/selfInspectionGuidedFocus';
import type { SelfInspectionLotEntryDto, SelfInspectionSessionDetailDto } from '../../features/part-measurement/types';

function readApiErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null && 'response' in error) {
    const message = (error as { response?: { data?: { message?: unknown } } }).response?.data?.message;
    if (typeof message === 'string' && message.trim().length > 0) {
      return message;
    }
  }
  return fallback;
}

type StartState = {
  id: string;
  templateId: string;
  productNo: string;
  fseiban: string;
  resourceCd: string;
  fhincd: string;
  fhinmei: string;
  machineName: string | null;
  processGroup: 'cutting' | 'grinding';
};

type ValuePanelCommit = {
  pointId: string;
  value: string;
  source: 'dropdown' | 'hundredths_button' | 'enter' | 'blur' | 'blur_without_guide';
};

type PendingOutOfToleranceCommit = ValuePanelCommit & {
  entryIndex: number;
};

type ActiveMeasurementActorAuthentication = {
  id: string;
  employeeDisplayName: string;
};

type Props = {
  mode?: 'operator' | 'inspector';
};

export function KioskSelfInspectionSessionPage({ mode = 'operator' }: Props) {
  const isInspectorMode = mode === 'inspector';
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { sessionId } = useParams();
  const startState = useMemo(() => {
    const locationState = (location.state ?? null) as StartState | null;
    if (locationState) return locationState;
    const templateId = searchParams.get('templateId')?.trim() ?? '';
    const productNo = searchParams.get('productNo')?.trim() ?? '';
    const processGroup = normalizeInspectionDrawingProcessGroup(searchParams.get('processGroup'));
    const resourceCd = searchParams.get('resourceCd')?.trim() ?? '';
    const fhincd = searchParams.get('fhincd')?.trim() ?? '';
    const fhinmei = searchParams.get('fhinmei')?.trim() ?? '';
    const scheduleRowId = searchParams.get('scheduleRowId')?.trim() ?? '';
    const fseiban = searchParams.get('fseiban')?.trim() ?? '';
    const machineName = searchParams.get('machineName')?.trim() ?? '';
    if (!templateId || !productNo || !resourceCd || !fhincd || !fhinmei || !scheduleRowId || !fseiban) return null;
    return {
      id: scheduleRowId,
      templateId,
      productNo,
      fseiban,
      resourceCd,
      fhincd,
      fhinmei,
      machineName: machineName || null,
      processGroup
    } satisfies StartState;
  }, [location.state, searchParams]);
  const requestedEntryIndex = useMemo(() => {
    const raw = searchParams.get('entryIndex');
    const parsed = raw != null ? Number(raw) : 0;
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
  }, [searchParams]);
  const resolveMutation = useResolveSelfInspectionSession();
  const authenticateActorMutation = useAuthenticateSelfInspectionMeasurementActor();
  const createEntryMutation = useCreateSelfInspectionEntry();
  const updateEntryMutation = useUpdateSelfInspectionEntry();
  const createInspectorEntryMutation = useCreateSelfInspectionInspectorEntry();
  const updateInspectorEntryMutation = useUpdateSelfInspectionInspectorEntry();
  const saveInspectorJudgementsMutation = useSaveSelfInspectionInspectorJudgements();
  const completeSessionMutation = useCompleteSelfInspectionSession();
  const resetSessionMutation = useResetSelfInspectionSession();
  const [resetPhase, setResetPhase] = useState<null | 'destructive' | 'completed'>(null);
  const [resolvedSessionId, setResolvedSessionId] = useState<string | null>(sessionId ?? null);
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [selectedEntryIndex, setSelectedEntryIndex] = useState(requestedEntryIndex);
  const [entryIndexPage, setEntryIndexPage] = useState(0);
  const [inspectorJudgementsByValueId, setInspectorJudgementsByValueId] = useState<
    Record<string, 'FINAL_OK' | 'FINAL_NG'>
  >({});
  const [pendingOutOfToleranceCommit, setPendingOutOfToleranceCommit] =
    useState<PendingOutOfToleranceCommit | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [activeMeasurementActorAuthentication, setActiveMeasurementActorAuthentication] =
    useState<ActiveMeasurementActorAuthentication | null>(null);
  const resolveAttemptedRef = useRef(false);
  const lastActorNfcEventKeyRef = useRef<string | null>(null);
  const isActiveRoute = useMatch(
    isInspectorMode
      ? '/kiosk/part-measurement/self-inspection/sessions/:sessionId/inspector'
      : '/kiosk/part-measurement/self-inspection/sessions/:sessionId'
  );
  const nfcEvent = useNfcStream(Boolean(isActiveRoute));

  useEffect(() => {
    if (sessionId) {
      setResolvedSessionId(sessionId);
    }
  }, [sessionId]);

  const operatorSessionQuery = useSelfInspectionSession(resolvedSessionId, {
    enabled: Boolean(resolvedSessionId) && !isInspectorMode,
    entryIndex: selectedEntryIndex
  });
  const inspectorSessionQuery = useSelfInspectionInspectorMeasurementSession(resolvedSessionId, {
    enabled: Boolean(resolvedSessionId) && isInspectorMode,
    entryIndex: selectedEntryIndex
  });
  const sessionQuery = isInspectorMode ? inspectorSessionQuery : operatorSessionQuery;
  const registrationPolicyQuery = useSelfInspectionRegistrationPolicy();
  const requireMeasuringInstrumentTag =
    registrationPolicyQuery.data?.requireMeasuringInstrumentTag ?? false;
  const session = sessionQuery.data;
  const isSessionPlaceholderData = sessionQuery.isPlaceholderData;
  const isEntryFocusFetching = sessionQuery.isFetching && isSessionPlaceholderData;
  // 未保存 slot をキャッシュから仮表示中。入力は許可し、書き込みは最新取得の完了まで待つ。
  const isEntryFreshnessPending = !isInspectorMode && operatorSessionQuery.isSeedPending;
  const requiredEntryCount = session ? resolveSelfInspectionRequiredEntryCount(session) : 0;
  const inspectorSlotStates = isInspectorMode ? session?.inspectorSlotStates : undefined;
  // 個体切替の直後は前の個体の応答が仮表示されるため、作業者の値は出さない。
  const focusedOperatorValues =
    isInspectorMode && !isSessionPlaceholderData ? session?.focusedOperatorValues : undefined;
  const operatorValuesByPointId = useMemo(
    () =>
      isInspectorMode
        ? Object.fromEntries(
            (focusedOperatorValues ?? []).map((v) => [v.templateItemId, v.judgementResult ?? v.value ?? ''])
          )
        : undefined,
    [isInspectorMode, focusedOperatorValues]
  );
  const selectedInspectorSlotState = isInspectorMode
    ? inspectorSlotStateForEntry(inspectorSlotStates, selectedEntryIndex)
    : null;
  const selectedInspectorSlotBlocked =
    isInspectorMode && selectedInspectorSlotState?.operatorState !== 'confirmed';
  const selectedInspectorSlotNotice =
    isInspectorMode && selectedInspectorSlotState
      ? presentSelfInspectionInspectorSlotState(selectedInspectorSlotState, `${selectedEntryIndex + 1}件目`).label
      : null;
  const isSessionIdentityReady = Boolean(session && resolvedSessionId && session.id === resolvedSessionId);
  const isSessionReadOnly = Boolean(session?.completedAt || session?.entryCountBlockedReason);
  const measurementActorLabel = isInspectorMode ? '検査員' : '測定者';
  const handleInstrumentTagResolvedForPreUseInspection = useCallback(
    (instrument: { tagUid: string }) => {
      if (!session || isSessionReadOnly || selectedInspectorSlotBlocked) return false;
      const params = new URLSearchParams({
        tagUid: instrument.tagUid,
        selfInspectionSessionId: session.id,
        selfInspectionEntryIndex: String(selectedEntryIndex),
        selfInspectionMode: isInspectorMode ? 'inspector' : 'operator',
        measurementActorAuthenticationId: activeMeasurementActorAuthentication?.id ?? ''
      });
      navigate(`/kiosk/instruments/borrow?${params.toString()}`);
      return true;
    },
    [
      activeMeasurementActorAuthentication?.id,
      isInspectorMode,
      isSessionReadOnly,
      navigate,
      selectedEntryIndex,
      selectedInspectorSlotBlocked,
      session
    ]
  );
  const { registration, registrationDirty, hasUnsavedRegistrationDrafts } =
    useSelfInspectionNfcRegistration({
    session,
    selectedEntryIndex,
    nfcEvent,
    enabled: Boolean(isActiveRoute && session && !isSessionReadOnly && activeMeasurementActorAuthentication),
    requireMeasuringInstrumentTag,
    ignoreEmployeeTags: true,
    onInstrumentTagResolved: handleInstrumentTagResolvedForPreUseInspection
  });

  const sessionEmployeeGateReady = useMemo(() => {
    return isSessionReadOnly || activeMeasurementActorAuthentication !== null;
  }, [activeMeasurementActorAuthentication, isSessionReadOnly]);

  useEffect(() => {
    setActiveMeasurementActorAuthentication(null);
    lastActorNfcEventKeyRef.current = null;
  }, [session?.id]);

  useEffect(() => {
    if (!session || !isActiveRoute || isSessionReadOnly || !nfcEvent?.uid) return;
    const eventKey = `${nfcEvent.uid}:${nfcEvent.timestamp ?? ''}`;
    if (lastActorNfcEventKeyRef.current === eventKey) return;
    lastActorNfcEventKeyRef.current = eventKey;
    void resolveSelfInspectionNfcTagUid(nfcEvent.uid)
      .then(async (result) => {
        if (result.kind !== 'employee') {
          if (!activeMeasurementActorAuthentication) {
            setActionError(`最初に${measurementActorLabel}の社員NFCタグをスキャンしてください。`);
          }
          return;
        }
        const authentication = await authenticateActorMutation.mutateAsync({
          sessionId: session.id,
          body: {
            employeeTagUid: result.employee.nfcTagUid,
            measurementMode: isInspectorMode ? 'inspector' : 'operator'
          }
        });
        setActiveMeasurementActorAuthentication({
          id: authentication.id,
          employeeDisplayName: authentication.employee.displayName
        });
        setActionError(null);
      })
      .catch((error: unknown) => {
        setActionError(readApiErrorMessage(error, 'NFC認証に失敗しました。'));
      });
  }, [
    activeMeasurementActorAuthentication,
    authenticateActorMutation,
    isActiveRoute,
    isInspectorMode,
    measurementActorLabel,
    isSessionReadOnly,
    nfcEvent,
    session
  ]);

  const handleRequestedEntryChange = useCallback((currentSession: SelfInspectionSessionDetailDto, entryIndex: number) => {
    setEntryIndexPage(selfInspectionEntryPageForEntryIndex(currentSession, entryIndex));
    setSelectedEntryIndex(entryIndex);
    setSelectedPointId(null);
    setPendingOutOfToleranceCommit(null);
  }, []);
  const {
    latestSessionRef,
    persistInFlightRef,
    draftValuesByEntryIndex,
    setDraftValuesByEntryIndex,
    savedDraftByEntryIndex,
    outOfToleranceAcknowledgedByEntryIndex,
    setOutOfToleranceAcknowledgedByEntryIndex,
    draftAutosaveStatus,
    draftAutosaveAtLabel,
    isDraftReadyForGuidedFocus,
    handleDraftChange,
    getDraftForSave,
    recordSavedDraft
  } = useSelfInspectionEntryDrafts({
    session,
    requestedEntryIndex,
    selectedEntryIndex,
    isSessionIdentityReady,
    isInspectorMode,
    isSessionReadOnly,
    sessionEmployeeGateReady,
    isSessionPlaceholderData,
    isEntryFreshnessPending,
    activeMeasurementActorAuthentication,
    measuringInstrumentTagUid: registration.measuringInstrumentTagUid,
    onRequestedEntryChange: handleRequestedEntryChange,
    setActionError
  });

  const { workbenchCameraEnabled, toggleWorkbenchCamera } = useSelfInspectionWorkbenchCameraExperiment({
    onLog: (cameraMetrics) => {
      console.debug('[self-inspection workbench camera experiment]', cameraMetrics);
    }
  });
  const { zoom, zoomIn, zoomOut, fitToView, fitGeneration, setZoomLevel } = useInspectionDrawingZoom();
  const drawingPath = session?.template.visualTemplate?.drawingImageRelativePath ?? null;
  const { blobUrl: drawingBlobUrl, error: drawingLoadError } = usePartMeasurementDrawingBlobUrl(drawingPath, {
    displayWidth: resolveKioskDrawingDisplayWidth()
  });
  const drawingPanelPhase = resolveSelfInspectionDrawingPanelPhase({
    drawingPath,
    blobUrl: drawingBlobUrl,
    loadError: drawingLoadError
  });
  const isDrawingCanvasReady = drawingPanelPhase === 'canvas';

  const {
    guideMode,
    focusRequest,
    guideHint,
    guideActionsEnabled,
    resumeGuided,
    goToNextPointManual,
    handleFitToView,
    handleManualZoom,
    handleUserScroll,
    handleSelectPointManual,
    handleUserEntrySelect,
    prepareAutoAdvanceToEntry,
    handleCommitValue,
    consumeNextBlurGuideAdvance,
    enterManualAfterPersist
  } = useSelfInspectionGuidedFocus({
    session,
    selectedEntryIndex,
    selectedPointId,
    draftValuesByEntryIndex,
    outOfToleranceAcknowledgedByEntryIndex,
    isSessionReadOnly,
    isDrawingCanvasReady,
    isDraftReadyForGuidedFocus,
    onDraftChange: handleDraftChange,
    onSelectPointId: setSelectedPointId,
    onZoomLevel: setZoomLevel,
    canvasZoom: zoom
  });

  const startStateKey = startState
    ? `${startState.templateId}:${startState.productNo}:${startState.resourceCd}:${startState.id}`
    : null;

  useEffect(() => {
    resolveAttemptedRef.current = false;
    setResolveError(null);
  }, [startStateKey]);

  useEffect(() => {
    if (isInspectorMode || resolvedSessionId || !startState || resolveAttemptedRef.current) {
      return;
    }
    resolveAttemptedRef.current = true;
    void resolveMutation
      .mutateAsync({
        templateId: startState.templateId,
        productNo: startState.productNo,
        processGroup: startState.processGroup,
        resourceCd: startState.resourceCd,
        scheduleRowId: startState.id,
        fseiban: startState.fseiban,
        fhincd: startState.fhincd,
        fhinmei: startState.fhinmei,
        machineName: startState.machineName
      })
      .then((nextSession) => {
        setResolveError(null);
        navigate(kioskSelfInspectionSessionPath(nextSession.id), { replace: true });
      })
      .catch((error: unknown) => {
        const message =
          typeof error === 'object' &&
          error !== null &&
          'response' in error &&
          typeof (error as { response?: { data?: { message?: unknown } } }).response?.data?.message === 'string'
            ? ((error as { response?: { data?: { message?: string } } }).response?.data?.message ?? null)
            : null;
        setResolveError(message ?? '自主検査セッションの開始に失敗しました。');
      });
  }, [isInspectorMode, navigate, resolvedSessionId, startState, startStateKey, resolveMutation]);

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
  }, [inspectorSlotStates, isInspectorMode, isSessionIdentityReady, selectedEntryIndex, session]);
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
  const canSaveInspectorJudgements =
    !selectedInspectorSlotBlocked &&
    pendingInspectorJudgementValues.length > 0 &&
    pendingInspectorJudgementValues.every((value) => {
      const status = selectedInspectorJudgements[value.templateItemId] ?? value.judgementStatus;
      return status === 'FINAL_OK' || status === 'FINAL_NG';
    });

  const isSavingEntry =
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
  const completeActionHint = isInspectorMode
    ? completeActionState.enabled
      ? null
      : completeActionState.reason === 'session_employee_gate'
        ? selfInspectionActionReasonMessage(completeActionState.reason)
        : completeActionState.reason === 'pending_review'
          ? '測定者側でNGだった全測定点に最終OK／NGを入力してください。'
          : '検査員の必要件数をすべて保存すると最終判定を確定できます。'
    : selfInspectionActionReasonMessage(completeActionState.reason);
  const saveReasonMessage = saveActionState.enabled
    ? null
    : selfInspectionActionReasonMessage(saveActionState.reason);
  const visibleCompleteHint =
    (completeActionState.reason === 'record_approval_required' || isInspectorMode)
      ? completeActionHint
      : null;
  const sessionHeaderNotice = resolveSelfInspectionSessionNotice({
    actionError,
    nfcMessage: registration.message,
    guideHint,
    saveReason: saveReasonMessage,
    saveReasonIsOutOfTolerance: saveActionState.reason === 'ng_value',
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

  const isSessionInputLocked =
    isSessionReadOnly ||
    isCompletingSession ||
    (isInspectorMode && (isSavingEntry || selectedInspectorEntryJudged)) ||
    isEntryFocusFetching ||
    !sessionEmployeeGateReady ||
    selectedInspectorSlotBlocked;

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
      navigate(kioskSelfInspectionSessionPath(result.newSession.id), { replace: true });
    } catch (error: unknown) {
      setActionError(readApiErrorMessage(error, '初期化に失敗しました。'));
    }
  };

  const persistEntry = async (entryIndex: number): Promise<SelfInspectionLotEntryDto | null> => {
    if (!session || !sessionActionContext || !isSessionIdentityReady || isSessionPlaceholderData || isEntryFreshnessPending || persistInFlightRef.current) {
      return null;
    }
    const draftForSave = getDraftForSave(session, entryIndex);
    if (!draftForSave) return null;
    const { draft, revision, existing } = draftForSave;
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
    const acknowledgedByPointId = outOfToleranceAcknowledgedByEntryIndex[entryIndex] ?? {};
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
      setActionError(readApiErrorMessage(error, '入力の保存に失敗しました。'));
      return null;
    } finally {
      persistInFlightRef.current = false;
    }
  };

  const persistCurrentEntry = async () => {
    if (!saveActionState.enabled || !activeDraft) return;
    const savedEntry = await persistEntry(activeDraft.entryIndex);
    if (!savedEntry) return;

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
      if (inspectorActionsBlocked || persistInFlightRef.current) return;
      for (const entryIndex of dirtyInspectorEntryIndices) {
        if (!(await persistEntry(entryIndex))) return;
      }
      setActionError(null);
      try {
        await completeSessionMutation.mutateAsync(session.id);
        navigate('/kiosk/part-measurement/self-inspection');
      } catch (error: unknown) {
        setActionError(readApiErrorMessage(error, '最終判定の確定に失敗しました。'));
      }
      return;
    }
    if (
      session.decisionWorkflow === 'INSPECTOR_FINAL_JUDGEMENT' &&
      session.recordApprovalRequiredAt &&
      !session.recordApproval
    ) {
      navigate('/kiosk/part-measurement/self-inspection');
      return;
    }
    setActionError(null);
    try {
      await completeSessionMutation.mutateAsync(session.id);
    } catch (error: unknown) {
      setActionError(readApiErrorMessage(error, '完了処理に失敗しました。'));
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
      setActionError(readApiErrorMessage(error, '最終判定の保存に失敗しました。'));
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
      session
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
    selectedPoint
  ]);

  const confirmOutOfToleranceCommit = () => {
    if (!pendingOutOfToleranceCommit) return;
    const commit = pendingOutOfToleranceCommit;
    setPendingOutOfToleranceCommit(null);
    setOutOfToleranceAcknowledgedByEntryIndex((prev) => ({
      ...prev,
      [commit.entryIndex]: {
        ...(prev[commit.entryIndex] ?? {}),
        [commit.pointId]: true
      }
    }));
    handleCommitValue({
      pointId: commit.pointId,
      entryIndex: commit.entryIndex,
      value: commit.value,
      source: commit.source,
      outOfToleranceConfirmed: true
    });
  };

  const cancelOutOfToleranceCommit = () => {
    setPendingOutOfToleranceCommit(null);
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
        <SelfInspectionKioskButton size="compact" onClick={() => navigate(KIOSK_SELF_INSPECTION_LIST_PATH)}>
          一覧へ
        </SelfInspectionKioskButton>
      </div>
    );
  }

  if (!session || !isSessionIdentityReady) {
    return <div className="flex min-h-0 flex-1 items-center justify-center bg-slate-900 text-white">読込中…</div>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1 bg-slate-900 p-1 text-white">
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
        onBackToList={() => navigate(KIOSK_SELF_INSPECTION_LIST_PATH)}
        onReset={isInspectorMode ? undefined : () => setResetPhase('destructive')}
        resetDisabled={resetDisabled}
        workbenchCameraEnabled={workbenchCameraEnabled}
        onToggleWorkbenchCamera={toggleWorkbenchCamera}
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
          {!sessionEmployeeGateReady ? (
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
          className="flex min-h-0 min-w-0 shrink-0 flex-col gap-2 xl:w-[360px]"
          data-testid="self-inspection-session-right-pane"
        >
          <SelfInspectionNfcRegistrationPanel
            registration={registration}
            requireMeasuringInstrumentTag={requireMeasuringInstrumentTag}
            instrumentUsages={selectedSavedEntry?.instrumentUsages ?? []}
            messagePlacement="external"
          />

          <SelfInspectionEntrySlotSelector
            slots={visibleEntrySlots}
            selectedEntryIndex={selectedEntryIndex}
            isInspectorMode={isInspectorMode}
            sessionEmployeeGateReady={sessionEmployeeGateReady}
            inspectorSlotStates={inspectorSlotStates}
            selectedSlotNotice={selectedInspectorSlotNotice}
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
                <span className="text-xs text-white/70">{selectedSlotLabel} / {requiredEntryCount}</span>
                {entryPageCount > 1 ? (
                  <div className="flex items-center gap-2 text-xs text-white/70">
                    <SelfInspectionKioskButton
                      type="button"
                      size="compact"
                      disabled={entryIndexPage <= 0}
                      onClick={() => setEntryIndexPage((page) => Math.max(0, page - 1))}
                    >
                      前へ
                    </SelfInspectionKioskButton>
                    <span>{entryIndexPage + 1} / {entryPageCount}</span>
                    <SelfInspectionKioskButton
                      type="button"
                      size="compact"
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
              handleUserEntrySelect(entryIndex);
              setSelectedEntryIndex(entryIndex);
              setEntryIndexPage(selfInspectionEntryPageForEntryIndex(session, entryIndex));
              setActionError(null);
            }}
          />

          <div className="shrink-0">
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
              onCommitValue={isSessionInputLocked ? undefined : onValuePanelCommit}
            />
            <SelfInspectionOutOfToleranceControl
              state={selectedOutOfToleranceState}
              disabled={isSessionInputLocked}
              onRequestAcknowledgement={requestSelectedOutOfToleranceAcknowledgement}
            />
          </div>

          <div className="flex shrink-0 flex-col gap-2 rounded border border-white/15 bg-slate-800/70 p-2">
            {isInspectorMode ? (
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
              className="grid w-full max-w-[360px] shrink-0 gap-1 rounded-md bg-slate-900/50 p-1"
              data-self-inspection-session-actions
            >
              <div className="grid grid-cols-2 gap-1">
                <SelfInspectionKioskButton
                  type="button"
                  size="compact"
                  disabled={!saveActionState.enabled}
                  highlighted={saveActionState.enabled}
                  onPointerDownCapture={consumeNextBlurGuideAdvance}
                  onClick={() => void persistCurrentEntry()}
                >
                  入力を保存
                </SelfInspectionKioskButton>
                <SelfInspectionKioskButton
                  type="button"
                  size="compact"
                  onPointerDownCapture={() => consumeNextBlurGuideAdvance()}
                  onPointerDown={() => consumeNextBlurGuideAdvance()}
                  onTouchStart={() => consumeNextBlurGuideAdvance()}
                  onClick={goToNextPointManual}
                >
                  次の測定点
                </SelfInspectionKioskButton>
              </div>
              <SelfInspectionKioskButton
                type="button"
                size="compact"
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
              </SelfInspectionKioskButton>
            </div>
          </div>

          <div
            className="flex min-h-0 flex-1 flex-col overflow-hidden rounded border border-white/15 bg-slate-800/70 p-2"
            data-testid="self-inspection-point-history-region"
          >
            <InspectionDrawingPointSummaryList
              points={activeDraft?.points ?? []}
              inputStatusByPointId={activeDraft?.inputStatusByPointId}
              selectedPointId={selectedPoint?.id ?? null}
              disabled={isSessionInputLocked}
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
