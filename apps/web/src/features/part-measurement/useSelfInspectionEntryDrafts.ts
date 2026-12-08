import { useCallback, useEffect, useRef, useState } from 'react';

import { useUpsertSelfInspectionDraftEntry } from '../../api/hooks';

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
import { shouldAutosaveSelfInspectionDraftEntry } from './shouldAutosaveSelfInspectionDraftEntry';

import type { SelfInspectionLotEntryDto, SelfInspectionSessionDetailDto } from './types';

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

type Options = {
  session: SelfInspectionSessionDetailDto | undefined;
  requestedEntryIndex: number;
  selectedEntryIndex: number;
  isSessionIdentityReady: boolean;
  isInspectorMode: boolean;
  isSessionReadOnly: boolean;
  sessionEmployeeGateReady: boolean;
  isSessionPlaceholderData: boolean;
  isEntryFreshnessPending: boolean;
  activeMeasurementActorAuthentication: { id: string } | null;
  measuringInstrumentTagUid: string | null;
  onRequestedEntryChange: (session: SelfInspectionSessionDetailDto, entryIndex: number) => void;
  setActionError: (error: string) => void;
};

export function useSelfInspectionEntryDrafts({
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
  measuringInstrumentTagUid,
  onRequestedEntryChange,
  setActionError
}: Options) {
  const { mutateAsync: upsertDraftEntry } = useUpsertSelfInspectionDraftEntry();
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
  const lastAutosavedDraftKeyRef = useRef<string | null>(null);

  useEffect(() => {
    lastAutosavedDraftKeyRef.current = null;
    setDraftAutosaveStatus('idle');
    setDraftAutosaveAtLabel(null);
  }, [session?.id]);

  useEffect(() => {
    if (
      !session ||
      !isSessionIdentityReady ||
      isInspectorMode ||
      isSessionReadOnly ||
      !sessionEmployeeGateReady ||
      isSessionPlaceholderData ||
      isEntryFreshnessPending ||
      persistInFlightRef.current
    ) {
      return;
    }
    const draft = draftValuesByEntryIndex[selectedEntryIndex];
    const revision = draftRevisionsRef.current[selectedEntryIndex];
    if (!draft || revision === undefined) return;

    const acknowledgedByPointId = outOfToleranceAcknowledgedByEntryIndex[selectedEntryIndex] ?? {};
    const valuesPayload = buildMeasurementValuePayload(session, draft, acknowledgedByPointId);
    const hasAnyValue = valuesPayload.some((row) =>
      'judgementResult' in row
        ? row.judgementResult != null
        : String(row.value ?? '').trim().length > 0
    );
    const existing = session.entries.find((entry) => entry.entryIndex === selectedEntryIndex);
    const focusedForSelected =
      session.focusedEntry?.entryIndex === selectedEntryIndex ? session.focusedEntry : null;
    const persistenceStatus = focusedForSelected?.persistenceStatus ?? existing?.persistenceStatus;
    if (!shouldAutosaveSelfInspectionDraftEntry(persistenceStatus)) {
      return;
    }
    if (!hasAnyValue && !existing) {
      return;
    }

    const draftKey = `${session.id}:${selectedEntryIndex}:${JSON.stringify(valuesPayload)}:${activeMeasurementActorAuthentication?.id ?? ''}:${measuringInstrumentTagUid ?? ''}`;
    if (lastAutosavedDraftKeyRef.current === draftKey) return;

    setDraftAutosaveStatus('pending');
    const timer = window.setTimeout(() => {
      if (persistInFlightRef.current) return;
      void upsertDraftEntry({
        sessionId: session.id,
        body: {
          entryIndex: selectedEntryIndex,
          measurementActorAuthenticationId: activeMeasurementActorAuthentication!.id,
          measuringInstrumentTagUid,
          ifUnmodifiedSince: revision,
          values: valuesPayload
        }
      })
        .then((entry) => {
          if (latestSessionRef.current?.id !== session.id) return;
          if (entry.persistenceStatus !== 'draft') {
            setDraftAutosaveStatus('unsynced');
            return;
          }
          if (draftRevisionsRef.current[selectedEntryIndex] === revision) {
            draftRevisionsRef.current[selectedEntryIndex] = entry.updatedAt;
          }
          lastAutosavedDraftKeyRef.current = draftKey;
          const now = new Date();
          setDraftAutosaveAtLabel(
            `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`
          );
          setDraftAutosaveStatus('saved');
        })
        .catch(() => {
          setDraftAutosaveStatus('unsynced');
        });
    }, 400);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    draftValuesByEntryIndex,
    isEntryFreshnessPending,
    isInspectorMode,
    isSessionIdentityReady,
    isSessionReadOnly,
    isSessionPlaceholderData,
    activeMeasurementActorAuthentication,
    measuringInstrumentTagUid,
    selectedEntryIndex,
    session,
    sessionEmployeeGateReady,
    outOfToleranceAcknowledgedByEntryIndex,
    upsertDraftEntry
  ]);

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
    setDraftBoundKey(null);
    const binding = createSelfInspectionEntryDraftBinding(currentSession, requestedEntryIndex);
    draftRevisionsRef.current = {
      [requestedEntryIndex]: resolveSelfInspectionEntryRevision(currentSession, requestedEntryIndex)
    };
    setDraftValuesByEntryIndex({ [requestedEntryIndex]: binding.draft });
    setSavedDraftByEntryIndex({ [requestedEntryIndex]: binding.saved });
    setOutOfToleranceAcknowledgedByEntryIndex({});
    setDraftBoundKey(binding.boundKey);
  }, [onRequestedEntryChange, requestedEntryIndex, session?.id]);

  const focusedEntry = session?.focusedEntry;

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
    if (!session?.id) return;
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
    const draft = draftValuesByEntryIndex[entryIndex];
    const revision = draftRevisionsRef.current[entryIndex];
    if (!draft || revision === undefined) return null;

    const existing = currentSession.entries.find((entry) => entry.entryIndex === entryIndex);
    if (Boolean(existing) !== (revision !== null)) {
      setActionError('他端末で更新されています。再読み込みしてください。');
      return null;
    }
    return { draft, revision, existing };
  };

  const recordSavedDraft = (entryIndex: number, draft: Record<string, string>, savedEntry: SelfInspectionLotEntryDto) => {
    draftRevisionsRef.current[entryIndex] = savedEntry.updatedAt;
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
    draftAutosaveStatus,
    draftAutosaveAtLabel,
    isDraftReadyForGuidedFocus,
    handleDraftChange,
    getDraftForSave,
    recordSavedDraft
  };
}
