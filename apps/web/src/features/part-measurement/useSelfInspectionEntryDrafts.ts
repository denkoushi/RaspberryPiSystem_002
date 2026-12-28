import { useCallback, useEffect, useRef, useState } from 'react';

import { useUpsertSelfInspectionDraftEntry } from '../../api/hooks';
import { isRetryableHttpError } from '../../lib/retryable-http-error';
import { useMountedRef } from '../../lib/useMountedRef';

import { isSelfInspectionEntryDraftDirty } from './selfInspectionEntryDraft';
import { buildSelfInspectionOutOfToleranceAcknowledgements } from './selfInspectionOutOfToleranceUiState';
import {
  buildSelfInspectionDraftBoundKey,
  canRebindSelfInspectionEntryDraft,
  createSelfInspectionEntryDraftBinding,
  isSelfInspectionEntryIndexSavedOnServer,
  resolveSelfInspectionDraftBoundKeySyncWithoutRebind,
  resolveSelfInspectionEntryRevision
} from './selfInspectionSessionDraftBinding';
import { consumeSelfInspectionSeededEntry } from './selfInspectionSessionPlaceholder';
import { resolveSelfInspectionTemplateItemInputStatus } from './selfInspectionTemplateItemInputStatus';
import { shouldAutosaveSelfInspectionDraftEntry } from './shouldAutosaveSelfInspectionDraftEntry';

import type { SelfInspectionLotEntryDto, SelfInspectionSessionDetailDto } from './types';

/** 通信のせいで下書きの自動保存が3回の送り直しまで失敗したとき、つながったかを見るために送り直す間隔。 */
const AUTOSAVE_RESEND_INTERVAL_MS = 15_000;

/** 送る前の自動保存1件分。key は送る値で、入力がその後に変わったかを見分ける。 */
type DraftAutosave = { entryIndex: number; key: string; transmit: () => void };

export function buildMeasurementValuePayload(
  session: SelfInspectionSessionDetailDto,
  draft: Record<string, string>,
  acknowledgedByPointId: Record<string, boolean> = {}
) {
  return session.template.items.map((item) => {
    const raw = draft[item.id] ?? '';
    if (item.valueKind === 'judgement') {
      return {
        templateItemId: item.id,
        judgementResult: raw === 'PASS' || raw === 'FAIL' ? raw : null
      } as const;
    }
    return {
      templateItemId: item.id,
      value: raw,
      outOfToleranceAcknowledged: acknowledgedByPointId[item.id] === true ? true : undefined
    } as const;
  });
}

// The instrument screen unmounts the inspector page. Retain its drafts in this tab for the return trip.
let inspectorBorrowDrafts: {
  sessionId: string;
  entryIndex: number;
  values: Record<number, Record<string, string>>;
  saved: Record<number, Record<string, string>>;
  acknowledged: Record<number, Record<string, boolean>>;
} | null = null;

export function discardInspectorBorrowDrafts() {
  inspectorBorrowDrafts = null;
}

type Options = {
  session: SelfInspectionSessionDetailDto | undefined;
  routeSessionId: string | undefined;
  requestedEntryIndex: number;
  selectedEntryIndex: number;
  isSessionIdentityReady: boolean;
  isInspectorMode: boolean;
  isSessionReadOnly: boolean;
  sessionEmployeeGateReady: boolean;
  isSessionPlaceholderData: boolean;
  isInspectorSessionFetching: boolean;
  isEntryFreshnessPending: boolean;
  activeMeasurementActorAuthentication: { id: string } | null;
  measuringInstrumentTagUid: string | null;
  onRequestedEntryChange: (session: SelfInspectionSessionDetailDto, entryIndex: number) => void;
  setActionError: (error: string) => void;
};

export function useSelfInspectionEntryDrafts({
  session,
  routeSessionId,
  requestedEntryIndex,
  selectedEntryIndex,
  isSessionIdentityReady,
  isInspectorMode,
  isSessionReadOnly,
  sessionEmployeeGateReady,
  isSessionPlaceholderData,
  isInspectorSessionFetching,
  isEntryFreshnessPending,
  activeMeasurementActorAuthentication,
  measuringInstrumentTagUid,
  onRequestedEntryChange,
  setActionError
}: Options) {
  const { mutateAsync: upsertDraftEntry } = useUpsertSelfInspectionDraftEntry();
  const retainedOnReturn = useRef(inspectorBorrowDrafts);
  useEffect(() => {
    const retained = retainedOnReturn.current;
    if (!retained) return;
    if (inspectorBorrowDrafts === retained) discardInspectorBorrowDrafts();
    if (!isInspectorMode || retained.sessionId !== routeSessionId || retained.entryIndex !== requestedEntryIndex) {
      retainedOnReturn.current = null;
    }
  }, [isInspectorMode, requestedEntryIndex, routeSessionId]);
  const latestSessionRef = useRef(session);
  latestSessionRef.current = session;
  const [draftValuesByEntryIndex, setDraftValuesByEntryIndex] = useState<Record<number, Record<string, string>>>({});
  const [savedDraftByEntryIndex, setSavedDraftByEntryIndex] = useState<Record<number, Record<string, string>>>({});
  const [outOfToleranceAcknowledgedByEntryIndex, setOutOfToleranceAcknowledgedByEntryIndex] = useState<
    Record<number, Record<string, boolean>>
  >({});
  /** entry 単位で baseline draft が束ねられたキー */
  const [draftBoundKey, setDraftBoundKey] = useState<string | null>(null);
  const [draftAutosaveStatus, setDraftAutosaveStatus] = useState<'idle' | 'pending' | 'saved' | 'unsynced'>(
    'idle'
  );
  const [draftAutosaveAtLabel, setDraftAutosaveAtLabel] = useState<string | null>(null);
  const persistInFlightRef = useRef(false);
  // ガイド用の boundKey が更新されても、保存の前提は入力値の版に固定する。
  const draftRevisionsRef = useRef<Partial<Record<number, string | null>>>({});
  const lastAutosavedDraftKeys = useRef<Record<number, string>>({});
  const autosaveDraftOwners = useRef<Record<number, { key: string; authenticationId: string }>>({});
  const pendingAutosave = useRef<DraftAutosave | null>(null);
  /** 件ごとの、今の入力の値。送っている間に入力が変わった古い値を、後から送り直さない。 */
  const wantedDraftKeys = useRef<Record<number, string | null>>({});
  /** 通信のせいで届いていない自動保存。件を切り替えても、届くまで送り直す。 */
  const unsentAutosaves = useRef(new Map<number, DraftAutosave>());
  const [staleAutosaveCount, setStaleAutosaveCount] = useState(0);
  const selectedIndexRef = useRef(selectedEntryIndex);
  selectedIndexRef.current = selectedEntryIndex;
  const autosaveInFlight = useRef<Promise<void> | null>(null);
  /** 自動保存が返した記入。画面の検査票データが追いつく前に保存ボタンが押されたときに使う。 */
  const autosavedEntriesRef = useRef<Partial<Record<number, SelfInspectionLotEntryDto>>>({});
  const sessionKey = session?.id;
  const focusedEntry = session?.focusedEntry;
  // 保存ボタンが自動保存を待つ間に入力が変わっても、待った後は最新の入力で送る。
  const latestDraftValuesRef = useRef(draftValuesByEntryIndex);
  latestDraftValuesRef.current = draftValuesByEntryIndex;
  const latestAcknowledgedRef = useRef(outOfToleranceAcknowledgedByEntryIndex);
  latestAcknowledgedRef.current = outOfToleranceAcknowledgedByEntryIndex;
  const selectedDraft = draftValuesByEntryIndex[selectedEntryIndex];
  const valuesDirty = Boolean(session && selectedDraft && isSelfInspectionEntryDraftDirty(
    session, selectedEntryIndex, selectedDraft, savedDraftByEntryIndex[selectedEntryIndex]
  ));
  const selectedEntry = focusedEntry?.entryIndex === selectedEntryIndex
    ? focusedEntry : session?.entries.find((entry) => entry.entryIndex === selectedEntryIndex);
  const canAutosave = shouldAutosaveSelfInspectionDraftEntry(selectedEntry?.persistenceStatus);
  const measurementActorAuthenticationId = activeMeasurementActorAuthentication?.id;

  const flushAutosave = useCallback(() => {
    const next = pendingAutosave.current;
    if (!next || persistInFlightRef.current) return;
    if (autosaveInFlight.current) {
      void autosaveInFlight.current.then(() => { if (pendingAutosave.current === next) flushAutosave(); });
      return;
    }
    pendingAutosave.current = null;
    next.transmit();
  }, []);
  const resendUnsentAutosaves = useCallback(() => {
    for (const [entryIndex, autosave] of unsentAutosaves.current) {
      if (persistInFlightRef.current || autosaveInFlight.current) return;
      unsentAutosaves.current.delete(entryIndex);
      autosave.transmit();
    }
  }, []);
  const screenAlive = useMountedRef();
  /**
   * 送信中の自動保存が終わるまで待つ。保存ボタンが古い版で送って 409 になるのを防ぐ。
   * 呼ぶ側は待つ前に persistInFlightRef を立て、新しい自動保存が始まらないようにする。
   * 送り直しの間は待たない。通信が切れた失敗の後の15秒の待ちは送信中に数えず、確定の保存が先に進める。
   */
  const waitForAutosaveIdle = useCallback(async () => {
    while (autosaveInFlight.current) await autosaveInFlight.current;
  }, []);
  useEffect(() => {
    lastAutosavedDraftKeys.current = {};
    autosaveDraftOwners.current = {};
    autosavedEntriesRef.current = {};
    pendingAutosave.current = null;
    wantedDraftKeys.current = {};
    unsentAutosaves.current.clear();
    setDraftAutosaveStatus('idle');
    setDraftAutosaveAtLabel(null);
    const sendAll = () => {
      flushAutosave();
      resendUnsentAutosaves();
    };
    window.addEventListener('pagehide', flushAutosave);
    window.addEventListener('online', sendAll);
    const timer = window.setInterval(sendAll, AUTOSAVE_RESEND_INTERVAL_MS);
    return () => {
      window.removeEventListener('pagehide', flushAutosave);
      window.removeEventListener('online', sendAll);
      window.clearInterval(timer);
      sendAll();
    };
  }, [flushAutosave, resendUnsentAutosaves, sessionKey]);

  useEffect(() => {
    const left = pendingAutosave.current;
    if (left && left.entryIndex !== selectedEntryIndex && wantedDraftKeys.current[left.entryIndex] === left.key) {
      unsentAutosaves.current.set(left.entryIndex, left);
    }
    pendingAutosave.current = null;
    if (!session || !isSessionIdentityReady || isInspectorMode || isSessionReadOnly ||
        !sessionEmployeeGateReady || isSessionPlaceholderData || isEntryFreshnessPending ||
        !measurementActorAuthenticationId || !selectedDraft) return;

    const acknowledged = outOfToleranceAcknowledgedByEntryIndex[selectedEntryIndex] ?? {};
    const savedAcknowledgements = buildSelfInspectionOutOfToleranceAcknowledgements(selectedEntry?.values ?? []);
    const acknowledgementsDirty = Object.entries(acknowledged).some(
      ([pointId, checked]) => checked !== (savedAcknowledgements[pointId] === true)
    );
    const values = buildMeasurementValuePayload(session, selectedDraft, acknowledged);
    const draftKey = JSON.stringify(values);
    wantedDraftKeys.current[selectedEntryIndex] = draftKey;
    if (unsentAutosaves.current.get(selectedEntryIndex)?.key !== draftKey) unsentAutosaves.current.delete(selectedEntryIndex);
    const lastSavedKey = lastAutosavedDraftKeys.current[selectedEntryIndex];
    if (!canAutosave || (!valuesDirty && !acknowledgementsDirty && lastSavedKey === undefined)) {
      setDraftAutosaveStatus('idle');
      return;
    }
    if (lastSavedKey === draftKey) {
      setDraftAutosaveStatus('saved');
      return;
    }
    // 認証が変わっても、予約済みの値を新しい測定者で送り直さない。
    const owner = autosaveDraftOwners.current[selectedEntryIndex];
    if (owner?.key === draftKey && owner.authenticationId !== measurementActorAuthenticationId) {
      setDraftAutosaveStatus('unsynced');
      return;
    }
    autosaveDraftOwners.current[selectedEntryIndex] = { key: draftKey, authenticationId: measurementActorAuthenticationId };
    if (session.template.items.some((item) =>
      resolveSelfInspectionTemplateItemInputStatus(item, selectedDraft[item.id] ?? '') === 'invalid'
    )) {
      setDraftAutosaveStatus('unsynced');
      return;
    }

    const transmit = () => {
      unsentAutosaves.current.delete(selectedEntryIndex);
      if (lastAutosavedDraftKeys.current[selectedEntryIndex] === draftKey) return;
      const revision = draftRevisionsRef.current[selectedEntryIndex];
      if (revision === undefined) return;
      let delivered = false;
      autosaveInFlight.current = upsertDraftEntry({
        sessionId: session.id,
        body: {
          entryIndex: selectedEntryIndex,
          measurementActorAuthenticationId,
          measuringInstrumentTagUid,
          ifUnmodifiedSince: revision,
          values
        }
      }).then((entry) => {
        delivered = true;
        if (latestSessionRef.current?.id !== session.id) return;
        if (entry.persistenceStatus !== 'draft') {
          if (selectedIndexRef.current === selectedEntryIndex && !pendingAutosave.current) setDraftAutosaveStatus('unsynced');
          return;
        }
        if (draftRevisionsRef.current[selectedEntryIndex] === revision) {
          draftRevisionsRef.current[selectedEntryIndex] = entry.updatedAt;
          autosavedEntriesRef.current[selectedEntryIndex] = entry;
        }
        lastAutosavedDraftKeys.current[selectedEntryIndex] = draftKey;
        // 送っている間に前の値へ戻されていたら、戻した値を送る
        if (!pendingAutosave.current && wantedDraftKeys.current[selectedEntryIndex] !== draftKey) setStaleAutosaveCount((count) => count + 1);
        if (selectedIndexRef.current === selectedEntryIndex &&
            autosaveDraftOwners.current[selectedEntryIndex]?.key === draftKey && !pendingAutosave.current) {
          setDraftAutosaveAtLabel(new Date().toTimeString().slice(0, 8));
          setDraftAutosaveStatus('saved');
        }
      }).catch((error: unknown) => {
        if (latestSessionRef.current?.id !== session.id) return;
        if (selectedIndexRef.current === selectedEntryIndex && !pendingAutosave.current) setDraftAutosaveStatus('unsynced');
        // 通信のせいなら、つながるまで同じ内容を送り直す。サーバーが断った失敗と、その後に変わった値は送り直さない。
        if (isRetryableHttpError(error) && wantedDraftKeys.current[selectedEntryIndex] === draftKey) unsentAutosaves.current.set(selectedEntryIndex, autosave);
      }).finally(() => {
        autosaveInFlight.current = null;
        if (delivered || !screenAlive.current) resendUnsentAutosaves();
      });
    };
    const autosave: DraftAutosave = { entryIndex: selectedEntryIndex, key: draftKey, transmit };
    pendingAutosave.current = autosave;
    setDraftAutosaveStatus('pending');
    const timer = window.setTimeout(() => { if (pendingAutosave.current === autosave) flushAutosave(); }, 400);
    return () => window.clearTimeout(timer);
  }, [
    canAutosave, flushAutosave, isEntryFreshnessPending, isInspectorMode, isSessionIdentityReady, isSessionPlaceholderData,
    isSessionReadOnly, measurementActorAuthenticationId, measuringInstrumentTagUid,
    outOfToleranceAcknowledgedByEntryIndex, resendUnsentAutosaves, screenAlive, selectedDraft, selectedEntry, selectedEntryIndex, session,
    sessionEmployeeGateReady, staleAutosaveCount, upsertDraftEntry, valuesDirty
  ]);

  const preserveInspectorDraftsForBorrow = () => {
    if (!isInspectorMode || !session) return;
    inspectorBorrowDrafts = {
      sessionId: session.id,
      entryIndex: selectedEntryIndex,
      values: draftValuesByEntryIndex,
      saved: savedDraftByEntryIndex,
      acknowledged: outOfToleranceAcknowledgedByEntryIndex
    };
  };

  const handleDraftChange = useCallback((entryIndex: number, draft: Record<string, string>) => {
    setDraftValuesByEntryIndex((prev) => ({
      ...prev,
      [entryIndex]: draft
    }));
  }, []);

  useEffect(() => {
    const currentSession = latestSessionRef.current;
    if (!session?.id || !currentSession) return;
    onRequestedEntryChange(currentSession, requestedEntryIndex);
    if (retainedOnReturn.current) return;
    setDraftBoundKey(null);
    const binding = createSelfInspectionEntryDraftBinding(currentSession, requestedEntryIndex);
    draftRevisionsRef.current = {
      [requestedEntryIndex]: resolveSelfInspectionEntryRevision(currentSession, requestedEntryIndex)
    };
    setDraftValuesByEntryIndex({ [requestedEntryIndex]: binding.draft });
    setSavedDraftByEntryIndex({ [requestedEntryIndex]: binding.saved });
    setOutOfToleranceAcknowledgedByEntryIndex({});
    setDraftBoundKey(binding.boundKey);
  }, [isInspectorMode, onRequestedEntryChange, requestedEntryIndex, session?.id]);

  useEffect(() => {
    const retained = retainedOnReturn.current;
    if (!retained || session?.id !== retained.sessionId || isSessionPlaceholderData || isInspectorSessionFetching) return;
    retainedOnReturn.current = null;
    draftRevisionsRef.current = Object.fromEntries(Object.keys(retained.values).map((index) => [
      index, resolveSelfInspectionEntryRevision(session, Number(index))
    ]));
    setDraftValuesByEntryIndex(retained.values);
    setSavedDraftByEntryIndex(retained.saved);
    setOutOfToleranceAcknowledgedByEntryIndex(retained.acknowledged);
    setDraftBoundKey(buildSelfInspectionDraftBoundKey(session, requestedEntryIndex));
  }, [isInspectorSessionFetching, isSessionPlaceholderData, requestedEntryIndex, session]);

  const rebindEntryDraft = useCallback((currentSession: SelfInspectionSessionDetailDto, entryIndex: number) => {
    const binding = createSelfInspectionEntryDraftBinding(currentSession, entryIndex);
    draftRevisionsRef.current[entryIndex] = resolveSelfInspectionEntryRevision(currentSession, entryIndex);
    setDraftValuesByEntryIndex((prev) => ({ ...prev, [entryIndex]: binding.draft }));
    setSavedDraftByEntryIndex((prev) => ({ ...prev, [entryIndex]: binding.saved }));
    setDraftBoundKey(binding.boundKey);
  }, []);

  useEffect(() => {
    if (!focusedEntry) return;
    const acknowledgedByPointId = buildSelfInspectionOutOfToleranceAcknowledgements(
      focusedEntry.values
    );
    if (Object.keys(acknowledgedByPointId).length === 0) return;
    setOutOfToleranceAcknowledgedByEntryIndex((prev) => ({
      ...prev,
      [focusedEntry.entryIndex]: {
        ...(prev[focusedEntry.entryIndex] ?? {}),
        ...acknowledgedByPointId
      }
    }));
  }, [focusedEntry]);

  useEffect(() => {
    if (!session?.id || !draftBoundKey) return;
    if (
      canRebindSelfInspectionEntryDraft({
        session,
        entryIndex: selectedEntryIndex,
        isPlaceholderData: isSessionPlaceholderData,
        draftValuesByEntryIndex,
        savedDraftByEntryIndex
      })
    ) {
      if (
        draftBoundKey === buildSelfInspectionDraftBoundKey(session, selectedEntryIndex) &&
        draftRevisionsRef.current[selectedEntryIndex] === resolveSelfInspectionEntryRevision(session, selectedEntryIndex)
      ) return;
      rebindEntryDraft(session, selectedEntryIndex);
      return;
    }

    const boundKeySync = resolveSelfInspectionDraftBoundKeySyncWithoutRebind({
      session,
      entryIndex: selectedEntryIndex,
      isPlaceholderData: isSessionPlaceholderData,
      draftBoundKey,
      draftValuesByEntryIndex,
      savedDraftByEntryIndex
    });
    if (boundKeySync) {
      setDraftBoundKey(boundKeySync);
    }
  }, [
    draftBoundKey,
    draftValuesByEntryIndex,
    isSessionPlaceholderData,
    rebindEntryDraft,
    savedDraftByEntryIndex,
    selectedEntryIndex,
    session
  ]);

  // 仮表示した entry を個別に記録する。確認前に別 entry へ移っても、戻ったときにサーバー照合を必ず行う。
  const seededEntryKeysRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!session?.id) return;
    const action = consumeSelfInspectionSeededEntry(seededEntryKeysRef.current, {
      entryKey: `${session.id}:${selectedEntryIndex}`,
      isSeedPending: isEntryFreshnessPending,
      isSavedOnServer: isSelfInspectionEntryIndexSavedOnServer(session, selectedEntryIndex)
    });
    if (action !== 'rebind_to_server') return;
    // 仮表示中に他端末が同じ slot を保存していた。入力途中でもサーバー値に置き換え、上書きを防ぐ。
    rebindEntryDraft(session, selectedEntryIndex);
    setActionError('他の端末でこの件数が保存されていたため、最新の値を表示しました。');
  }, [isEntryFreshnessPending, rebindEntryDraft, selectedEntryIndex, session, setActionError]);

  const currentDraftBoundKey = session
    ? buildSelfInspectionDraftBoundKey(session, selectedEntryIndex)
    : null;
  const isDraftReadyForGuidedFocus =
    Boolean(session?.id) &&
    draftBoundKey === currentDraftBoundKey &&
    draftValuesByEntryIndex[selectedEntryIndex] !== undefined;

  const getDraftForSave = (currentSession: SelfInspectionSessionDetailDto, entryIndex: number) => {
    const draft = latestDraftValuesRef.current[entryIndex];
    const acknowledged = latestAcknowledgedRef.current[entryIndex] ?? {};
    const revision = draftRevisionsRef.current[entryIndex];
    if (!draft || revision === undefined) return null;

    const autosaved = autosavedEntriesRef.current[entryIndex];
    const existing = currentSession.entries.find((entry) => entry.entryIndex === entryIndex) ??
      (revision !== null && autosaved?.updatedAt === revision ? autosaved : undefined);
    if (Boolean(existing) !== (revision !== null)) {
      setActionError('他端末で更新されています。再読み込みしてください。');
      return null;
    }
    return { draft, acknowledged, revision, existing };
  };

  const recordSavedDraft = (entryIndex: number, draft: Record<string, string>, savedEntry: SelfInspectionLotEntryDto) => {
    draftRevisionsRef.current[entryIndex] = savedEntry.updatedAt;
    wantedDraftKeys.current[entryIndex] = null;
    unsentAutosaves.current.delete(entryIndex);
    setSavedDraftByEntryIndex((prev) => ({
      ...prev,
      [entryIndex]: { ...draft }
    }));
    setOutOfToleranceAcknowledgedByEntryIndex((prev) => ({
      ...prev,
      [entryIndex]: Object.fromEntries(
        savedEntry.values
          .filter((value) => value.reviewStatus !== 'NOT_REQUIRED')
          .map((value) => [value.templateItemId, true])
      )
    }));
  };

  return {
    latestSessionRef,
    persistInFlightRef,
    draftValuesByEntryIndex,
    setDraftValuesByEntryIndex,
    savedDraftByEntryIndex,
    outOfToleranceAcknowledgedByEntryIndex,
    setOutOfToleranceAcknowledgedByEntryIndex,
    draftAutosaveStatus: !canAutosave && valuesDirty ? 'unsynced' as const : draftAutosaveStatus,
    draftAutosaveAtLabel,
    isDraftReadyForGuidedFocus,
    handleDraftChange,
    getDraftForSave,
    recordSavedDraft,
    flushAutosave,
    waitForAutosaveIdle,
    preserveInspectorDraftsForBorrow
  };
}
