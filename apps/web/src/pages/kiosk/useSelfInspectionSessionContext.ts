import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import {
  useLocation,
  useMatch,
  useNavigate,
  useParams,
  useSearchParams
} from 'react-router-dom';

import { resolveSelfInspectionNfcTagUid } from '../../api/client';
import { getApiErrorMessage } from '../../api/errors';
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
import { useFingerInput } from '../../features/kiosk/finger-pointer/FingerPointer';
import { normalizeInspectionDrawingProcessGroup, useInspectionDrawingZoom } from '../../features/part-measurement/inspection-drawing';
import {
  buildSelfInspectionActorHandoffState,
  hasSelfInspectionActorHandoffState,
  matchSelfInspectionActorHandoff,
  sameEmployeeTagUid
} from '../../features/part-measurement/selfInspectionActorHandoff';
import { selfInspectionEntryPageForEntryIndex } from '../../features/part-measurement/selfInspectionEntryDraft';
import { inspectorSlotStateForEntry, presentSelfInspectionInspectorSlotState } from '../../features/part-measurement/selfInspectionInspectorSlotState';
import { kioskSelfInspectionSessionPath } from '../../features/part-measurement/selfInspectionRoutes';
import { resolveSelfInspectionDrawingPanelPhase } from '../../features/part-measurement/selfInspectionSessionDrawingPanelState';
import { resolveSelfInspectionRequiredEntryCount } from '../../features/part-measurement/selfInspectionSessionEntryCount';
import { useSelfInspectionPath } from '../../features/part-measurement/selfInspectionTabletRoutes';
import { useTabletInspection } from '../../features/part-measurement/tabletInspectionContext';
import { usePartMeasurementDrawingBlobUrl, resolveKioskDrawingDisplayWidth } from '../../features/part-measurement/usePartMeasurementDrawingBlobUrl';
import { useSelfInspectionEntryDrafts } from '../../features/part-measurement/useSelfInspectionEntryDrafts';
import { useSelfInspectionGuidedFocus } from '../../features/part-measurement/useSelfInspectionGuidedFocus';
import { useSelfInspectionNfcRegistration } from '../../features/part-measurement/useSelfInspectionNfcRegistration';
import { useSelfInspectionWorkbenchCameraExperiment } from '../../features/part-measurement/useSelfInspectionWorkbenchCameraExperiment';
import { useNfcStream } from '../../hooks/useNfcStream';

import type { SelfInspectionSessionDetailDto } from '../../features/part-measurement/types';

export function getSelfInspectionApiErrorMessage(error: unknown, fallback: string): string {
  return getApiErrorMessage(error, fallback, { responseOnly: true });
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

export type ValuePanelCommit = {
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
  /** 社員証で認証したときだけ入る。使用前点検から戻ったとき、同じ人か確かめるのに使う。 */
  employeeTagUid?: string;
};

export type SelfInspectionSessionPageProps = {
  mode?: 'operator' | 'inspector';
  sessionPath?: (id: string) => string;
  drawingWidth?: number;
  /** 名前確認の端末(aiwa タブレット)。サーバーと同じく測定器の使用前点検を求めない。 */
  nameAuthDevice?: boolean;
};

export function useSelfInspectionSessionContext({ mode = 'operator', sessionPath = kioskSelfInspectionSessionPath, drawingWidth, nameAuthDevice = false }: SelfInspectionSessionPageProps) {
  const tablet = useTabletInspection();
  const isInspectorMode = mode === 'inspector';
  const pathFor = useSelfInspectionPath();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { sessionId } = useParams();
  const startState = useMemo(() => {
    const locationState = (location.state ?? null) as StartState | null;
    if (locationState && !hasSelfInspectionActorHandoffState(locationState)) return locationState;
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
  const beforeInstrumentNavigation = useRef<() => void>(() => undefined);
  const flushBeforeActorChange = useRef<() => void>(() => undefined);
  const actorRequestGeneration = useRef(0);
  // 使用前点検から戻ったときに引き継ぐ測定者。最初に開いたときの状態だけを見る。
  const actorHandoffRef = useRef(
    matchSelfInspectionActorHandoff(location.state, { sessionId: sessionId ?? '', mode })
  );
  const lastActorNfcEventKeyRef = useRef<string | null>(null);
  const isActiveRoute = useMatch(
    isInspectorMode
      ? pathFor('/kiosk/part-measurement/self-inspection/sessions/:sessionId/inspector')
      : '/kiosk/part-measurement/self-inspection/sessions/:sessionId'
  );
  const nfcEvent = useNfcStream(Boolean(isActiveRoute) && !nameAuthDevice);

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
  const registrationPolicyQuery = useSelfInspectionRegistrationPolicy(tablet ? { enabled: false } : undefined);
  const requireMeasuringInstrumentTag =
    !nameAuthDevice && (registrationPolicyQuery.data?.requireMeasuringInstrumentTag ?? false);
  const session = sessionQuery.data;
  const isSessionPlaceholderData = sessionQuery.isPlaceholderData;
  const verifyingLocal = Boolean(tablet?.data.isVerifyingTabletSession(sessionQuery));
  const isEntryFocusFetching = verifyingLocal || (sessionQuery.isFetching && isSessionPlaceholderData);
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
  const measurementActorLabel: '検査員' | '測定者' = isInspectorMode ? '検査員' : '測定者';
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
      beforeInstrumentNavigation.current();
      navigate(`/kiosk/instruments/borrow?${params.toString()}`, {
        state: buildSelfInspectionActorHandoffState(activeMeasurementActorAuthentication, {
          sessionId: session.id,
          mode
        })
      });
      return true;
    },
    [
      activeMeasurementActorAuthentication,
      isInspectorMode,
      isSessionReadOnly,
      mode,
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
    enabled: Boolean(!nameAuthDevice && isActiveRoute && session && !isSessionReadOnly && activeMeasurementActorAuthentication),
    requireMeasuringInstrumentTag,
    ignoreEmployeeTags: true,
    onInstrumentTagResolved: handleInstrumentTagResolvedForPreUseInspection
  });

  const sessionEmployeeGateReady = useMemo(() => {
    return isSessionReadOnly || activeMeasurementActorAuthentication !== null;
  }, [activeMeasurementActorAuthentication, isSessionReadOnly]);

  // 受け取ったら(一致しなくても)すぐに状態を消し、読み込み直しや戻る操作で古い測定者が復活しないようにする。
  useEffect(() => {
    if (!hasSelfInspectionActorHandoffState(location.state)) return;
    navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, { replace: true, state: null });
  }, [location.hash, location.pathname, location.search, location.state, navigate]);

  const loadedSessionId = session?.id;
  useEffect(() => {
    const handoff = actorHandoffRef.current;
    if (handoff && isActiveRoute && (!loadedSessionId || loadedSessionId === handoff.sessionId)) {
      setActiveMeasurementActorAuthentication({
        id: handoff.authenticationId,
        employeeDisplayName: handoff.employeeDisplayName,
        employeeTagUid: handoff.employeeTagUid
      });
    } else {
      actorHandoffRef.current = null;
      setActiveMeasurementActorAuthentication(null);
    }
    lastActorNfcEventKeyRef.current = null;
    return () => { actorRequestGeneration.current += 1; };
  }, [isActiveRoute, isInspectorMode, loadedSessionId]);

  useEffect(() => {
    if (nameAuthDevice || !session || !isActiveRoute || isSessionReadOnly || !nfcEvent?.uid) return;
    const eventKey = nfcEvent.eventKey ?? `${nfcEvent.eventId ?? ''}:${nfcEvent.uid}:${nfcEvent.timestamp}`;
    if (lastActorNfcEventKeyRef.current === eventKey) return;
    lastActorNfcEventKeyRef.current = eventKey;
    const generation = ++actorRequestGeneration.current;
    void resolveSelfInspectionNfcTagUid(nfcEvent.uid)
      .then(async (result) => {
        if (generation !== actorRequestGeneration.current) return;
        if (result.kind !== 'employee') {
          if (!activeMeasurementActorAuthentication) {
            setActionError(`最初に${measurementActorLabel}の社員NFCタグをスキャンしてください。`);
          }
          return;
        }
        // 別の人に替わるときは、認証が終わるまで前の人の名前で保存できないようにする。失敗しても前の人へは戻さない。
        if (
          activeMeasurementActorAuthentication &&
          !sameEmployeeTagUid(activeMeasurementActorAuthentication.employeeTagUid, result.employee.nfcTagUid)
        ) {
          flushBeforeActorChange.current();
          actorHandoffRef.current = null;
          setActiveMeasurementActorAuthentication(null);
        }
        const authentication = await authenticateActorMutation.mutateAsync({
          sessionId: session.id,
          body: {
            employeeTagUid: result.employee.nfcTagUid,
            measurementMode: isInspectorMode ? 'inspector' : 'operator'
          }
        });
        if (generation !== actorRequestGeneration.current) return;
        flushBeforeActorChange.current();
        actorHandoffRef.current = null;
        setActiveMeasurementActorAuthentication({
          id: authentication.id,
          employeeDisplayName: authentication.employee.displayName,
          employeeTagUid: result.employee.nfcTagUid
        });
        setActionError(null);
      })
      .catch((error: unknown) => {
        if (generation !== actorRequestGeneration.current) return;
        setActionError(getSelfInspectionApiErrorMessage(error, 'NFC認証に失敗しました。'));
      });
  }, [
    activeMeasurementActorAuthentication,
    authenticateActorMutation,
    isActiveRoute,
    isInspectorMode,
    measurementActorLabel,
    nameAuthDevice,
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
    getDraftForSave, waitForAutosaveIdle,
    recordSavedDraft,
    flushAutosave,
    preserveInspectorDraftsForBorrow
  } = useSelfInspectionEntryDrafts({
    session,
    routeSessionId: sessionId,
    requestedEntryIndex,
    selectedEntryIndex,
    isSessionIdentityReady,
    isInspectorMode,
    isSessionReadOnly: isSessionReadOnly || verifyingLocal,
    sessionEmployeeGateReady,
    isSessionPlaceholderData,
    isInspectorSessionFetching: inspectorSessionQuery.isFetching,
    isEntryFreshnessPending,
    activeMeasurementActorAuthentication,
    measuringInstrumentTagUid: registration.measuringInstrumentTagUid,
    onRequestedEntryChange: handleRequestedEntryChange,
    setActionError
  });

  beforeInstrumentNavigation.current = preserveInspectorDraftsForBorrow;
  flushBeforeActorChange.current = flushAutosave;

  const { camera: fingerCamera, enabled: fingerInputEnabled, setEnabled: setFingerInputEnabled } = useFingerInput() ?? { camera: undefined, enabled: false, setEnabled: () => undefined };
  const { workbenchCameraEnabled, toggleWorkbenchCamera: toggleCamera } = useSelfInspectionWorkbenchCameraExperiment({
    onLog: (cameraMetrics) => {
      console.debug('[self-inspection workbench camera experiment]', cameraMetrics);
    }
  });
  useLayoutEffect(() => {
    if (fingerInputEnabled && workbenchCameraEnabled) toggleCamera();
  }, [fingerInputEnabled, workbenchCameraEnabled, toggleCamera]);
  const toggleWorkbenchCamera = () => {
    setFingerInputEnabled(false);
    toggleCamera();
  };
  const toggleFingerInput = () => {
    setFingerInputEnabled(!fingerInputEnabled);
  };
  const { zoom, zoomIn, zoomOut, fitToView, fitGeneration, setZoomLevel } = useInspectionDrawingZoom();
  const drawingPath = session?.template.visualTemplate?.drawingImageRelativePath ?? null;
  const { blobUrl: drawingBlobUrl, error: drawingLoadError } = usePartMeasurementDrawingBlobUrl(drawingPath, {
    tablet, drawingVersion: session?.template.visualTemplate?.updatedAt,
    displayWidth: drawingWidth ?? resolveKioskDrawingDisplayWidth()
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
    markUserStarted,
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
        navigate(sessionPath(nextSession.id), { replace: true });
      })
      .catch((error: unknown) => {
        setResolveError(getSelfInspectionApiErrorMessage(error, '自主検査セッションの開始に失敗しました。'));
      });
  }, [isInspectorMode, navigate, resolvedSessionId, startState, startStateKey, resolveMutation, sessionPath]);

  return {
    sessionPath, nameAuthDevice, setSelectedPointId, isDraftReadyForGuidedFocus, startState, isInspectorMode, resolvedSessionId,
    resolveMutation, navigate, session, entryIndexPage, isSessionIdentityReady, inspectorSlotStates,
    selectedEntryIndex, setSelectedEntryIndex, setEntryIndexPage, setActionError,
    draftValuesByEntryIndex, selectedPointId, outOfToleranceAcknowledgedByEntryIndex,
    sessionEmployeeGateReady, selectedInspectorSlotBlocked, requireMeasuringInstrumentTag,
    registration, inspectorJudgementsByValueId, savedDraftByEntryIndex, createEntryMutation,
    updateEntryMutation, createInspectorEntryMutation, updateInspectorEntryMutation,
    saveInspectorJudgementsMutation, completeSessionMutation, isEntryFreshnessPending: isEntryFreshnessPending || verifyingLocal,
    resetSessionMutation, isSessionReadOnly, isDrawingCanvasReady, guideMode, guideActionsEnabled,
    registrationDirty, actionError: verifyingLocal && sessionQuery.isError ? '最新を確認できません。' : actionError,
    guideHint, hasUnsavedRegistrationDrafts, isEntryFocusFetching,
    setResetPhase, isSessionPlaceholderData, persistInFlightRef, getDraftForSave, waitForAutosaveIdle,
    activeMeasurementActorAuthentication, setActiveMeasurementActorAuthentication, recordSavedDraft, latestSessionRef,
    enterManualAfterPersist, prepareAutoAdvanceToEntry, setPendingOutOfToleranceCommit,
    handleCommitValue, pendingOutOfToleranceCommit, setOutOfToleranceAcknowledgedByEntryIndex,
    resolveError, sessionQuery, requiredEntryCount, measurementActorLabel, drawingBlobUrl,
    handleManualZoom, zoomIn, zoomOut, handleFitToView, fitToView, resumeGuided,
    workbenchCameraEnabled, toggleWorkbenchCamera, resetPhase, handleSelectPointManual, zoom,
    fingerCamera, fingerInputEnabled, toggleFingerInput,
    fitGeneration, focusRequest, handleUserScroll, drawingPanelPhase, drawingLoadError,
    selectedInspectorSlotNotice, draftAutosaveStatus, draftAutosaveAtLabel,
    markUserStarted, consumeNextBlurGuideAdvance, flushAutosave, handleUserEntrySelect, setDraftValuesByEntryIndex,
    setInspectorJudgementsByValueId, goToNextPointManual, operatorValuesByPointId,
  };
}
