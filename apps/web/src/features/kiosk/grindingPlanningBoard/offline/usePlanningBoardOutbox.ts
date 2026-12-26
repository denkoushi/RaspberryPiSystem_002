import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { getResolvedClientKey } from '../../../../api/client';
import { getMobilePlacementClientCapabilities } from '../../../../api/domains/mobile-placement';
import {
  updateKioskGrindingPlanningBoardOverrides, updateKioskGrindingPlanningBoardResourceMove,
  updateKioskGrindingPlanningBoardSeibanOrder, updateKioskGrindingPlanningBoardSeibanChecks,
  updateKioskGrindingPlanningBoardArrival, updateKioskGrindingPlanningBoardFirstProcessArrival,
  updateKioskGrindingPlanningBoardMountTiming, updateKioskGrindingPlanningBoardPins, updateKioskGrindingPlanningBoardRank,
  updateKioskGrindingPlanningBoardResourceOrder, updateKioskGrindingPlanningBoardResourceOrderBulk
} from '../../../../api/domains/production-schedule/grinding-planning-board';
import { savePlanningBoardCompletion } from '../../../../api/domains/production-schedule/schedule';

import { sendAdvanced } from './planningBoardAdvancedReplay';
import { createPlanningBoardOutbox, PlanningBoardOutboxInvalidResponseError, PlanningBoardOutboxPreconditionError, project, scopeKey } from './planningBoardOutbox';
import { isMinutesWrite, isSettings, overlaps } from './planningBoardOutboxSettings';
import { readTimes } from './planningBoardResolution';
import { partition } from './planningBoardSnapshotStore';

import type { RestoreDisplay } from '../planningBoardPageModel';
import type { Confirmed, OutboxData } from './planningBoardOutbox';
import type { PlanningBoardWriteGate } from './planningBoardWriteGate';
import type {
  GrindingPlanningBoardItem, GrindingPlanningBoardLaneRevisions, GrindingPlanningBoardResponse,
  PlanningBoardLocalOperationType, PlanningBoardOperation, PlanningBoardOperationRequest
} from '@raspi-system/shared-types';

async function send(op: PlanningBoardOperation, board: GrindingPlanningBoardResponse) {
  switch (op.operationType) {
    default: return sendAdvanced(op, board.sourceRevision);
    case 'overrides': return updateKioskGrindingPlanningBoardOverrides(op.payload, op);
    case 'resource-move': return updateKioskGrindingPlanningBoardResourceMove(op.payload, op);
    case 'seiban-order':
    case 'seiban-checks': {
      const result = op.operationType === 'seiban-order' ? await updateKioskGrindingPlanningBoardSeibanOrder(op.payload, op)
        : await updateKioskGrindingPlanningBoardSeibanChecks(op.payload, op);
      if (!Array.isArray(result?.uncheckedFseibans) || (op.operationType === 'seiban-order' &&
          !('seibanOrder' in result && Array.isArray(result.seibanOrder)))) throw new PlanningBoardOutboxInvalidResponseError('未確認の応答');
      return { ...result, items: [] };
    }
    case 'arrival':
    case 'first-process-arrival':
    case 'mount-timing':
    case 'completion': {
      const { itemId } = op.payload;
      const projected = project({ ...op, board }, [op]);
      const items = projected.items.filter(i => i.itemId === itemId);
      const result = { sourceRevision: board.sourceRevision, items };
      const invalid = new PlanningBoardOutboxInvalidResponseError('未確認の応答');
      if (op.operationType === 'mount-timing') {
        const countingStartedAt = (await updateKioskGrindingPlanningBoardMountTiming(op.payload, op))?.countingStartedAt;
        if (!Number.isFinite(Date.parse(countingStartedAt))) throw invalid;
        return { ...result, countingStartedAt, items: items.map(i => ({ ...i, countingStartedAt })),
          testBars: board.testBars?.map(i => i.itemId === itemId ? { ...i, countingStartedAt } : i) };
      }
      if (op.operationType === 'completion') {
        const saved = await savePlanningBoardCompletion({ ...op.payload, laneCategory: op.category }, op);
        if (saved?.itemId !== itemId || !saved.itemRevision || !Number.isInteger(saved.overrideVersion) ||
            saved.isCompleted !== (op.payload.intent === 'complete')) throw invalid;
        return { ...result, sourceRevision: saved.sourceRevision, laneRevisions: saved.laneRevisions, previousLaneRevisions: saved.previousLaneRevisions,
          items: items.map(i => ({ ...i, itemRevision: saved.itemRevision, version: saved.overrideVersion })) };
      }
      if (op.operationType === 'arrival') {
        const saved = await updateKioskGrindingPlanningBoardArrival(op.payload, op);
        if (saved?.itemId !== itemId || saved.manualArrivalDate === undefined) throw invalid;
        return { ...result, items: items.map(i => ({ ...i, manualArrivalDate: saved.manualArrivalDate })) };
      }
      const saved = await updateKioskGrindingPlanningBoardFirstProcessArrival(op.payload, op);
      if (saved?.itemId !== itemId || saved.firstProcessState !== op.payload.state) throw invalid;
      return result;
    }
    case 'pins': return updateKioskGrindingPlanningBoardPins(op.payload, op);
    case 'resource-order': return updateKioskGrindingPlanningBoardResourceOrder(op.payload, op);
    case 'resource-order/bulk': return updateKioskGrindingPlanningBoardResourceOrderBulk(op.payload, op);
    case 'rank': {
      const original = board.items.find(i => i.itemId === op.payload.itemId);
      const result = await updateKioskGrindingPlanningBoardRank(op.payload, op);
      if (result?.itemId !== op.payload.itemId || !result.itemRevision) throw new PlanningBoardOutboxInvalidResponseError('未確認の応答');
      if (result.itemId.startsWith('test:')) {
        if (!('testBar' in result) || !('items' in result) || !Array.isArray(result.items)) throw new PlanningBoardOutboxInvalidResponseError('未確認の応答');
        return result as typeof result & import('./planningBoardOutbox').Result;
      }
      return { ...result, items: [{ ...original, itemId: result.itemId, alternateRank: result.alternateRank, version: result.overrideVersion,
        itemRevision: result.itemRevision } as GrindingPlanningBoardItem, ...(result.laterItems ?? [])] };
    }
  }
}

type Store = ReturnType<typeof createPlanningBoardOutbox>;
type PendingMove = { op: PlanningBoardOperation; followUp: boolean; save: Promise<void> };
const SHOWN_AT_ONCE: readonly string[] = ['resource-move', 'overrides', 'resource-order', 'resource-order/bulk'];
let followingUp = false;

export function usePlanningBoardOutbox(enabled: boolean, gate: PlanningBoardWriteGate, online: boolean, interval: number) {
  const [site, setSite] = useState('');
  const [state, setState] = useState<{ devicePartition: string; data: OutboxData; store: Store }>();
  const [supportedOperations, setSupported] = useState<readonly PlanningBoardLocalOperationType[]>([]);
  const [failed, setFailed] = useState(false);
  const [previews, setPreviews] = useState<PlanningBoardOperation[]>([]);
  const [saving, setSaving] = useState(0);
  const [sendBlocked, setBlocked] = useState(false);
  const optedOut = useRef(false);
  const moves = useRef<PendingMove[]>([]);
  const lastMove = useRef<PendingMove | undefined>(undefined);
  const saves = useRef(new Set<Promise<void>>());
  const active = useRef<Store | undefined>(undefined);
  const replay = useCallback(async () => {
    const store = active.current;
    if (store && gate.canWrite()) await store.replay().then(() => false, () => true).then(result => {
      if (store === active.current) setFailed(result);
    });
  }, [gate]);

  useLayoutEffect(() => {
    if (!enabled || !site) return;
    const accepted = saves.current;
    let disposed = false;
    optedOut.current = false;
    const identity = getResolvedClientKey();
    let store: Store | undefined;
    const current = (op: PlanningBoardOperation) => !disposed && op.siteKey === site && identity === getResolvedClientKey() && gate.canWrite();
    void partition(identity).then(async device => {
      if (disposed || !device) return;
      const { devicePartition } = device;
      store = createPlanningBoardOutbox(devicePartition, {
        current, send, syncClock: true,
        async canSend(op) {
          const decision = (allowed: boolean) => {
            if (!disposed) setBlocked(!allowed);
            return allowed;
          };
          if (!current(op)) return decision(false);
          const caps = await getMobilePlacementClientCapabilities().catch(() => undefined);
          if (!current(op)) return decision(false);
          const supported = caps?.planningBoardSupportedOperations ?? [];
          setSupported(old => JSON.stringify(old) === JSON.stringify(supported) ? old : supported);
          if (caps?.localOperationEnabled === false || (caps?.planningBoardSiteKey && caps.planningBoardSiteKey !== site)) optedOut.current = true;
          return decision(!optedOut.current && caps?.localOperationEnabled === true && caps.planningBoardSiteKey === op.siteKey &&
            supported.includes(op.operationType));
        },
        changed(data) {
          const source = store;
          if (!disposed && source) setState(old => old?.store === source && old.data === data
            ? old : { data, devicePartition, store: source });
        }
      });
      const data = await store.read();
      if (disposed) return;
      active.current = store;
      setState({ data, devicePartition, store });
      void replay();
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => {
      disposed = true;
      active.current = undefined;
      setPreviews([]);
      moves.current = [];
      // The operator already sees these edits, so store them before closing.
      void Promise.allSettled(accepted).then(() => store?.close()).catch(() => undefined);
    };
  }, [enabled, gate, site, replay]);

  useLayoutEffect(() => {
    if (!enabled || !site) return;
    if (online) {
      void readTimes(site, []).catch(() => undefined);
      void replay();
    }
    let disposed = false;
    const timer = setInterval(() => {
      if (gate.canWrite()) void replay();
      else if (active.current) {
        const store = active.current;
        void store.read().then(data => {
          if (disposed || store !== active.current) return;
          setFailed(false);
          setBlocked(online && data.operations.some(op => op.siteKey === site));
          setState(old =>
            old?.store === store && old.data !== data ? { ...old, data } : old);
        }).catch(() => { if (!disposed && store === active.current) setFailed(true); });
      }
    }, interval);
    return () => { disposed = true; clearInterval(timer); };
  }, [enabled, site, online, interval, replay, gate]);

  const enqueue = useCallback(async (input: Parameters<Store['enqueue']>[0]) => {
    if (!active.current || optedOut.current || !gate.canAcceptLocal() || failed || input.siteKey !== site) throw new Error('端末に保存できません');
    const store = active.current;
    setSaving(count => count + 1);
    let move: PendingMove | undefined;
    const save = store.enqueue(input, op => {
      if (SHOWN_AT_ONCE.includes(op.operationType)) {
        // The transaction may rewrite test bar IDs and restore positions.
        const shown = { op: structuredClone(op), followUp: followingUp, save: Promise.resolve() };
        move = shown;
        setPreviews(previous => [...previous, shown.op]);
      }
      // An edit made on top of a shown move must not outlive its failed save. A follow-up belongs to a move already saved.
      const earlier = followingUp ? [] : moves.current.filter(other => overlaps(other.op, op));
      return earlier.length ? Promise.all(earlier.map(other => other.save)) : undefined;
    });
    saves.current.add(save);
    if (move) { move.save = save; moves.current = [...moves.current, move]; lastMove.current = move; }
    try { await save; }
    catch (error) {
      if (store === active.current && !(error instanceof PlanningBoardOutboxPreconditionError)) setFailed(true);
      throw error;
    } finally {
      saves.current.delete(save);
      moves.current = moves.current.filter(other => other !== move);
      if (move) setPreviews(previous => previous.filter(op => op !== move!.op));
      setSaving(count => count - 1);
    }
    void replay();
  }, [gate, site, failed, replay]);
  /** Undefined when no shown move is being saved. Otherwise tells whether the last one was saved, with the saves that follow it, and is still the last move. */
  const movesSaved = useCallback(() => !moves.current.length ? undefined : (async () => {
    let pending = moves.current, saved = false;
    const known = new Set(pending);
    while (pending.length) {
      saved = (await Promise.allSettled(pending.map(move => move.save))).at(-1)!.status === 'fulfilled';
      // onSaved starts the follow-up right after the save settles.
      await new Promise(resolve => setTimeout(resolve, 0));
      pending = moves.current.filter(move => move.followUp);
      for (const move of pending) known.add(move);
    }
    return saved && lastMove.current !== undefined && known.has(lastMove.current);
  })(), []);
  const operations = useMemo(() => state?.data.operations.filter(o => o.siteKey === site) ?? [], [site, state]);
  const issues = useMemo(() => operations.filter(o => o.state === 'failed' || o.state === 'conflict'), [operations]);
  useLayoutEffect(() => {
    if (!operations.length) setBlocked(false);
  }, [operations.length]);
  const blocked = operations.length > 0 && (sendBlocked || (online && !gate.canWrite()));
  return useMemo(() => ({ site, setSite, blocked, operations, previews, issues, pendingCount: operations.length, supportedOperations, enqueue, replay, failed, saving: saving > 0, movesSaved,
    resourceCapacity: state?.data.resourceCapacity, saveCapacity: state?.store.saveCapacity,
    sameModelResourceGroups: state?.data.sameModelResourceGroups, saveGroups: state?.store.saveGroups,
    resourceMinutes: state?.data.resourceMinutes, saveMinutes: state?.store.saveMinutes,
    staleBoardParts: state?.data.staleBoardParts, freshBoardSnapshots: state?.data.freshBoardSnapshots, markBoardFresh: state?.store.markBoardFresh,
    readPairParts: state?.store.readPairParts, savePairParts: state?.store.savePairParts,
    pairs: state?.data.pairs, savePairs: state?.store.savePairs, testBarIds: state?.data.testBarIds,
    devicePartition: state?.devicePartition, bases: state?.data.bases, baseQueries: state?.data.baseQueries }),
  [site, blocked, operations, previews, issues, supportedOperations, enqueue, replay, failed, saving, movesSaved, state]);
}


export function useProjectedBoard(outbox: ReturnType<typeof usePlanningBoardOutbox> | null,
  board: GrindingPlanningBoardResponse | undefined, ready: boolean,
  { category, scheduleSource, plant, completionFilter, dueSource }: Pick<Confirmed, 'category' | 'scheduleSource' | 'plant' | 'completionFilter' | 'dueSource'>,
  refresh: (key: string) => Promise<boolean>) {
  const setSite = outbox?.setSite;
  useLayoutEffect(() => { setSite?.(board?.siteKey ?? ''); }, [setSite, board?.siteKey]);
  const { devicePartition, bases, baseQueries, operations, previews, staleBoardParts, freshBoardSnapshots, markBoardFresh } = outbox ?? {};
  const pendingRead = useRef<{ key: string; snapshotId: string } | undefined>(undefined);
  const localBase = useMemo(() => {
    if (!devicePartition || !board || !ready) return;
    const scope = { devicePartition, siteKey: board.siteKey, category, plant, scheduleSource, completionFilter, dueSource };
    const key = scopeKey(scope);
    const saved = bases?.[key];
    const pending = operations?.some(op => scopeKey(op) === key);
    // A recovery read can precede acknowledgement of an ambiguous send.
    // Keep its replacement until a subsequent, post-ack read arrives.
    const held = pendingRead.current;
    const query = baseQueries?.[key];
    const matchesQuery = !query || (query.view === board.view && query.completionFilter === completionFilter && query.dueSource === dueSource);
    const useSaved = saved && saved.view === board.view && matchesQuery && (pending || saved.snapshotId === board.snapshotId ||
      (held?.key === key && held.snapshotId === board.snapshotId));
    return { ...scope, board: useSaved ? saved : board };
  }, [devicePartition, bases, baseQueries, operations, board, ready, category, plant, scheduleSource, completionFilter, dueSource]);
  const currentQuery = localBase && board
    ? `${scopeKey(localBase)}\0${board.view}\0${completionFilter ?? ''}\0${dueSource ?? ''}` : '';
  const boardRef = useRef<{ queryKey: string; snapshotId: string } | undefined>(undefined);
  boardRef.current = board && currentQuery ? { queryKey: currentQuery, snapshotId: board.snapshotId } : undefined;
  const minutesPending = operations?.some(op => 'expectedSettingsVersion' in op.payload || isMinutesWrite(op));
  const hadMinutes = useRef(false);
  useLayoutEffect(() => {
    if (hadMinutes.current && !minutesPending) {
      for (const key of ['resource-minutes', 'resource-capacity', 'same-model-resource-groups', 'load']) void refresh(key).catch(() => undefined);
      void refresh('board').catch(() => undefined);
    }
    hadMinutes.current = Boolean(minutesPending);
  }, [minutesPending, refresh]);
  const staleSeq = useMemo(() => {
    const parts = board ? staleBoardParts?.[board.siteKey] : undefined;
    const seqs = parts ? Object.values(parts) : [];
    return seqs.length ? Math.max(...seqs) : 0;
  }, [board, staleBoardParts]);
  const refreshingStale = useRef('');
  const pendingFresh = useRef<{ queryKey: string; staleSeq: number; beforeSnapshotId: string } | undefined>(undefined);
  const tabFreshSeq = useRef<Map<string, number>>(new Map());
  useLayoutEffect(() => {
    if (!localBase || !board || !currentQuery || !staleSeq || !markBoardFresh) return;
    const key = scopeKey(localBase);
    const snapshotSeq = freshBoardSnapshots?.[key]?.[board.snapshotId] ?? 0;
    if (snapshotSeq >= staleSeq) {
      tabFreshSeq.current.set(currentQuery, Math.max(tabFreshSeq.current.get(currentQuery) ?? 0, snapshotSeq));
      return;
    }
    const awaiting = pendingFresh.current;
    if (awaiting && awaiting.queryKey === currentQuery && awaiting.staleSeq === staleSeq && board.snapshotId !== awaiting.beforeSnapshotId) {
      pendingFresh.current = undefined;
      tabFreshSeq.current.set(currentQuery, Math.max(tabFreshSeq.current.get(currentQuery) ?? 0, awaiting.staleSeq));
      void markBoardFresh(key, board.snapshotId, awaiting.staleSeq).catch(() => undefined);
      return;
    }
    // This tab already loaded a post-confirmation board for this exact query; carry freshness to subsequent periodic reloads without an extra GET.
    if ((tabFreshSeq.current.get(currentQuery) ?? 0) >= staleSeq) {
      void markBoardFresh(key, board.snapshotId, staleSeq).catch(() => undefined);
      return;
    }
    const token = `${currentQuery}\0${staleSeq}\0${board.snapshotId}`;
    if (refreshingStale.current === token) return;
    refreshingStale.current = token;
    const beforeSnapshotId = board.snapshotId;
    void refresh('board').then(ok => {
      if (refreshingStale.current === token) refreshingStale.current = '';
      if (!ok || boardRef.current?.queryKey !== currentQuery) return;
      if (boardRef.current.snapshotId !== beforeSnapshotId) {
        pendingFresh.current = undefined;
        tabFreshSeq.current.set(currentQuery, Math.max(tabFreshSeq.current.get(currentQuery) ?? 0, staleSeq));
        void markBoardFresh(key, boardRef.current.snapshotId, staleSeq).catch(() => undefined);
      } else {
        pendingFresh.current = { queryKey: currentQuery, staleSeq, beforeSnapshotId };
      }
    }).catch(() => {
      if (refreshingStale.current === token) refreshingStale.current = '';
    });
  }, [localBase, board, currentQuery, staleSeq, freshBoardSnapshots, markBoardFresh, refresh]);
  useLayoutEffect(() => {
    if (!localBase || !board) return;
    const key = scopeKey(localBase);
    const previous = pendingRead.current;
    if (operations?.some(op => scopeKey(op) === key)) {
      pendingRead.current = { key, snapshotId: board.snapshotId };
    } else if (previous?.key === key && previous.snapshotId === board.snapshotId) {
      void refresh('board').catch(() => undefined);
      pendingRead.current = undefined;
    }
  }, [localBase, board, operations, refresh]);
  const projected = useMemo(() => {
    if (!localBase || !operations) return board;
    // project sorts previews last and skips IDs already published by changed.
    return project(localBase, previews?.length ? [...operations, ...previews] : operations);
  }, [board, localBase, operations, previews]);
  return { localBase, projected };
}

export function enqueueLocalPlanningBoardWrite(params: {
  outbox: ReturnType<typeof usePlanningBoardOutbox> | null;
  base: Confirmed | undefined;
  local: PlanningBoardOperationRequest & RestoreDisplay;
  dueSource: 'excel' | 'scaw' | undefined;
  laneResources: readonly (string | null)[] | undefined;
  laneBaseline: GrindingPlanningBoardLaneRevisions | undefined;
  laneKey: (resource: string | null) => string;
  itemIds: readonly string[];
  staleError: () => unknown;
  isCurrent: () => boolean;
  onSaved?: () => void;
  onFailed?: (error: unknown) => void;
  onError: (error: unknown) => void;
}): boolean {
  const { outbox, base, local, dueSource, laneResources, laneBaseline, laneKey, itemIds, staleError, isCurrent, onSaved, onFailed, onError } = params;
  if (!base || !outbox) return false;
  const request = structuredClone(local);
  if (!isSettings(request) && request.operationType !== 'seiban-order' && request.operationType !== 'seiban-checks' &&
      request.operationType !== 'mount-timing' && request.operationType !== 'pair/create' && request.operationType !== 'pair/delete' && request.operationType !== 'resource-minutes/value') request.payload.dueSource = dueSource;
  if ('tempId' in request.payload || 'expectedVersion' in request.payload || request.operationType === 'rank' || request.operationType === 'resource-order' || request.operationType === 'resource-order/bulk' ||
      request.operationType === 'overrides' || request.operationType === 'resource-move') {
    const lanes = (laneResources ?? []).map(laneKey);
    if (!lanes.length || lanes.some(key => !laneBaseline?.[key])) {
      onError(staleError());
      return false;
    }
    Object.assign(request.payload, { laneCategory: base.category, laneRevisions: Object.fromEntries(lanes.map(key => [key, laneBaseline![key]])) });
  }
  void outbox.enqueue({ ...base, ...request, targetIds: [...itemIds] }).then(() => {
    if (!isCurrent()) return;
    followingUp = true;
    try { onSaved?.(); } finally { followingUp = false; }
  }, error => {
    if (!isCurrent()) return;
    onFailed?.(error);
    onError(error);
  });
  return true;
}
