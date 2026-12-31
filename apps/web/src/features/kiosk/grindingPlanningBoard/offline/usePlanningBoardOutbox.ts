import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { getResolvedClientKey } from '../../../../api/client';
import { reportKioskException } from '../../errorTelemetry';
import { sharePlanningBoardItems } from '../usePlanningBoardQueryData';

import { createPlanningBoardOutbox, PlanningBoardOutboxPreconditionError, scopeKey } from './planningBoardOutbox';
import { readSendRights, sendPlanningBoardOperation as send } from './planningBoardOutboxSender';
import { isMinutesWrite, isSettings, overlaps } from './planningBoardOutboxSettings';
import { resolveAliases } from './planningBoardOutboxTestBars';
import { projectDisplay } from './planningBoardProjection';
import { readTimes } from './planningBoardResolution';
import { partition } from './planningBoardSnapshotStore';

import type { RestoreDisplay } from '../planningBoardPageModel';
import type { Confirmed, OutboxData } from './planningBoardOutbox';
import type { Refusal } from './planningBoardResolution';
import type { PlanningBoardWriteGate } from './planningBoardWriteGate';
import type {
  GrindingPlanningBoardLaneRevisions, GrindingPlanningBoardResponse,
  PlanningBoardLocalOperationType, PlanningBoardOperation, PlanningBoardOperationRequest
} from '@raspi-system/shared-types';

type Store = ReturnType<typeof createPlanningBoardOutbox>;
type Item = GrindingPlanningBoardResponse['items'][number];
type PendingMove = { op: PlanningBoardOperation; followUp: boolean; save: Promise<void> };
const UNDO_MOVES: readonly string[] = ['placements', 'resource-move', 'overrides', 'resource-order', 'resource-order/bulk', 'test-bar/completion'];
const undoMove = (move: PendingMove) => UNDO_MOVES.includes(move.op.operationType);
export const RECENT_COMPLETIONS = 10;
let followingUp = false;

export function usePlanningBoardOutbox(enabled: boolean, gate: PlanningBoardWriteGate, online: boolean, interval: number) {
  const [site, setSite] = useState('');
  const [state, setState] = useState<{ devicePartition: string; data: OutboxData; store: Store }>();
  const [supportedOperations, setSupported] = useState<readonly PlanningBoardLocalOperationType[]>();
  const [failed, setFailed] = useState(false);
  const [previews, setPreviews] = useState<PlanningBoardOperation[]>([]);
  const [saving, setSaving] = useState(0);
  const [sendBlocked, setBlocked] = useState(false);
  const optedOut = useRef(false);
  const moves = useRef<PendingMove[]>([]);
  const lastMove = useRef<PendingMove | undefined>(undefined);
  const saves = useRef(new Set<Promise<void>>());
  const completionListeners = useRef(new Set<(item: Item, intent: 'complete' | 'incomplete') => void>());
  const subscribeCompletion = useCallback((listener: (item: Item, intent: 'complete' | 'incomplete') => void) => {
    completionListeners.current.add(listener);
    return () => { completionListeners.current.delete(listener); };
  }, []);
  const refusalListeners = useRef(new Set<(reason: Refusal) => void>());
  const subscribeRefusal = useCallback((listener: (reason: Refusal) => void) => {
    refusalListeners.current.add(listener);
    return () => { refusalListeners.current.delete(listener); };
  }, []);
  const completions = useRef<{ operationId: string; parentItemId?: string; before?: number; items: Item[] }[]>([]);
  /** The row as this terminal's own completions left it, from the given operation's reply or else from the given row. */
  const savedCompletion = useCallback((item: Item, operationId?: string) => {
    let row = operationId === undefined ? item : undefined;
    for (const reply of completions.current) {
      // Pieces share a set version, so a later completion of a sibling moves it too. Another kiosk's save breaks the chain.
      if (!row ? reply.operationId === operationId : row.kind === 'piece' && reply.parentItemId === row.parentItemId && reply.before === row.pieceSetVersion) {
        row = reply.items.find(({ itemId }) => itemId === item.itemId) ?? row;
      }
    }
    return row;
  }, []);
  const active = useRef<Store | undefined>(undefined);
  const reload = useRef<(() => void) | undefined>(undefined);
  // Causes already reported. Each side is forgotten only when that side works again.
  const readCauses = useRef(new Set<string>());
  const writeCauses = useRef(new Set<string>());
  const markFailed = useCallback((error: unknown, write = false) => {
    setFailed(true);
    // Only the name and message leave this screen. A DOMException is not an Error everywhere.
    const { name, message } = (error ?? {}) as Partial<Error>;
    const cause = `${name ?? 'Error'}: ${message ?? 'Unknown exception'}`;
    const known = readCauses.current.has(cause) || writeCauses.current.has(cause);
    (write ? writeCauses : readCauses).current.add(cause);
    if (known) return;
    reportKioskException('window_error', new Error('Planning board outbox unavailable: ' + cause));
  }, []);
  const markWorking = useCallback(() => {
    setFailed(false);
    readCauses.current.clear();
  }, []);
  const replay = useCallback(async () => {
    const store = active.current;
    if (store && gate.canWrite()) await store.replay().then(
      () => { if (store === active.current) markWorking(); },
      error => { if (store === active.current) markFailed(error); });
  }, [gate, markFailed, markWorking]);

  useLayoutEffect(() => {
    if (!enabled || !site) return;
    const accepted = saves.current, replies = completions.current;
    let disposed = false;
    optedOut.current = false;
    setSupported(undefined);
    const identity = getResolvedClientKey();
    let store: Store | undefined;
    const current = (op: PlanningBoardOperation) => !disposed && op.siteKey === site && identity === getResolvedClientKey() && gate.canWrite();
    const load = () => void partition(identity).then(async device => {
      if (disposed || !device) return;
      const { devicePartition } = device;
      store ??= createPlanningBoardOutbox(devicePartition, {
        current, send, syncClock: true, generation: () => gate.generation(),
        async canSend(op, publish = apply => apply()) {
          const decision = (allowed: boolean) => {
            if (!disposed) setBlocked(!allowed);
            return allowed;
          };
          if (!current(op)) { publish(() => decision(false)); return false; }
          const rights = await readSendRights(op, site);
          if (!current(op)) { publish(() => decision(false)); return false; }
          const { supported } = rights;
          publish(() => {
            setSupported(old => JSON.stringify(old) === JSON.stringify(supported) ? old : supported);
            if (rights.optedOut) optedOut.current = true;
            decision(!optedOut.current && rights.allowed);
          });
          return !optedOut.current && !rights.optedOut && rights.allowed;
        },
        saved(op, { items }) {
          if (disposed || (op.operationType !== 'completion' && op.operationType !== 'piece/completion' && op.operationType !== 'piece/op-completion')) return;
          const operationId = op.originalOperationId ?? op.operationId;
          if (replies.some(reply => reply.operationId === operationId)) return;
          replies.push({ operationId, items,
            ...(op.operationType !== 'completion' && { parentItemId: op.payload.parentItemId, before: op.payload.expectedPieceSetVersion }) });
          if (replies.length > RECENT_COMPLETIONS) replies.shift();
          const target = items.find(item => item.itemId === op.payload.itemId);
          if (target) for (const listener of completionListeners.current) listener(target, op.payload.intent);
        },
        refused(_, reason) {
          if (!disposed) for (const listener of refusalListeners.current) listener(reason);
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
      markWorking();
      setState({ data, devicePartition, store });
      void replay();
    }).catch(error => {
      if (disposed) return;
      reload.current = load;
      markFailed(error);
    });
    load();
    return () => {
      disposed = true;
      reload.current = undefined;
      active.current = undefined;
      replies.length = 0;
      setPreviews([]);
      moves.current = [];
      // The operator already sees these edits, so store them before closing.
      void Promise.allSettled(accepted).then(() => store?.close()).catch(() => undefined);
    };
  }, [enabled, gate, site, replay, markFailed, markWorking]);

  useLayoutEffect(() => {
    if (!enabled || !site) return;
    if (online) {
      void readTimes(site, []).catch(() => undefined);
      void replay();
    }
    let disposed = false;
    const timer = setInterval(() => {
      if (reload.current) {
        const load = reload.current;
        reload.current = undefined;
        load();
      } else if (gate.canWrite()) void replay();
      else if (active.current) {
        const store = active.current;
        void store.read().then(data => {
          if (disposed || store !== active.current) return;
          markWorking();
          setBlocked(online && data.operations.some(op => op.siteKey === site));
          setState(old =>
            old?.store === store && old.data !== data ? { ...old, data } : old);
        }).catch(error => { if (!disposed && store === active.current) markFailed(error); });
      }
    }, interval);
    return () => { disposed = true; clearInterval(timer); };
  }, [enabled, site, online, interval, replay, gate, markFailed, markWorking]);

  const enqueue = useCallback(async (input: Parameters<Store['enqueue']>[0]) => {
    if (!active.current || optedOut.current || !gate.canAcceptLocal() || failed || input.siteKey !== site) throw new Error('端末に保存できません');
    const store = active.current;
    setSaving(count => count + 1);
    let move: PendingMove | undefined;
    let operationId!: string;
    const save = store.enqueue(input, op => {
      operationId = op.operationId;
      if (UNDO_MOVES.includes(op.operationType) || op.operationType === 'seiban-checks' || op.operationType === 'due-scope' ||
          (op.operationType === 'seiban-order' && !op.payload.addByDueDate)) {
        // The transaction may rewrite test bar IDs and restore positions.
        const shown = { op: structuredClone(op), followUp: followingUp, save: Promise.resolve() };
        if (state && op.operationType === 'placements') resolveAliases(state.data, shown.op);
        move = shown;
        setPreviews(previous => [...previous, shown.op]);
      }
      // An edit made on top of a shown move must not outlive its failed save. A follow-up belongs to a move already saved.
      const earlier = followingUp ? [] : moves.current.filter(other => overlaps(other.op, op));
      return earlier.length ? Promise.all(earlier.map(other => other.save)) : undefined;
    });
    saves.current.add(save);
    if (move) {
      move.save = save;
      moves.current = [...moves.current, move];
      if (undoMove(move)) lastMove.current = move;
    }
    try {
      await save;
      writeCauses.current.clear();
    }
    catch (error) {
      if (store === active.current && !(error instanceof PlanningBoardOutboxPreconditionError)) markFailed(error, true);
      throw error;
    } finally {
      saves.current.delete(save);
      moves.current = moves.current.filter(other => other !== move);
      if (move) setPreviews(previous => previous.filter(op => op !== move!.op));
      setSaving(count => count - 1);
    }
    void replay();
    return operationId;
  }, [gate, site, failed, replay, state, markFailed]);
  /** Undefined when no shown move is being saved. Otherwise tells whether the last one was saved, with the saves that follow it, and is still the last move. */
  const movesSaved = useCallback(() => !moves.current.some(undoMove) ? undefined : (async () => {
    let pending = moves.current.filter(undoMove), saved = false;
    const known = new Set(pending);
    while (pending.length) {
      saved = (await Promise.allSettled(pending.map(move => move.save))).at(-1)!.status === 'fulfilled';
      // onSaved starts the follow-up right after the save settles.
      await new Promise(resolve => setTimeout(resolve, 0));
      pending = moves.current.filter(move => move.followUp && undoMove(move));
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
  return useMemo(() => ({ site, setSite, blocked, operations, previews, issues, pendingCount: operations.length, supportedOperations, enqueue, savedCompletion, subscribeCompletion, subscribeRefusal, replay, failed, saving: saving > 0, movesSaved,
    resourceCapacity: state?.data.resourceCapacity, saveCapacity: state?.store.saveCapacity,
    sameModelResourceGroups: state?.data.sameModelResourceGroups, saveGroups: state?.store.saveGroups,
    resourceMinutes: state?.data.resourceMinutes, saveMinutes: state?.store.saveMinutes,
    staleBoardParts: state?.data.staleBoardParts, freshBoardSnapshots: state?.data.freshBoardSnapshots, markBoardFresh: state?.store.markBoardFresh,
    readPairParts: state?.store.readPairParts, savePairParts: state?.store.savePairParts,
    pairs: state?.data.pairs, savePairs: state?.store.savePairs, testBarIds: state?.data.testBarIds,
    restoreBase: state?.store.restoreBase, devicePartition: state?.devicePartition, bases: state?.data.bases, baseQueries: state?.data.baseQueries }),
  [site, blocked, operations, previews, issues, supportedOperations, enqueue, savedCompletion, subscribeCompletion, subscribeRefusal, replay, failed, saving, movesSaved, state]);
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
    if (saved && saved.view === board.view && matchesQuery) {
      if (pending || saved.snapshotId === board.snapshotId || (held?.key === key && held.snapshotId === board.snapshotId)) {
        return { ...scope, board: saved };
      }
      // Reconcile a new snapshot before both preview and enqueue.
      const items = sharePlanningBoardItems(saved.items, board.items);
      return { ...scope, board: { ...board, items } };
    }
    return { ...scope, board };
  }, [devicePartition, bases, baseQueries, operations, board, ready, category, plant, scheduleSource, completionFilter, dueSource]);
  const restoreBase = outbox?.restoreBase, replay = outbox?.replay;
  useLayoutEffect(() => {
    if (!localBase || !board || board.nextCursor != null || !restoreBase) return;
    const key = scopeKey(localBase), query = baseQueries?.[key];
    if (bases?.[key] || !operations?.some(op => scopeKey(op) === key)) return;
    if (query && (query.view !== board.view || query.completionFilter !== completionFilter || query.dueSource !== dueSource)) return;
    void restoreBase(key, board).then(() => replay?.()).catch(() => undefined);
  }, [localBase, board, restoreBase, bases, operations, baseQueries, completionFilter, dueSource, replay]);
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
  const previous = useRef<ReturnType<typeof projectDisplay> | undefined>(undefined);
  const projection = useMemo(() => {
    if (!localBase || !operations) return;
    return projectDisplay(localBase, previews?.length ? [...operations, ...previews] : operations, previous.current);
  }, [localBase, operations, previews]);
  useLayoutEffect(() => { previous.current = projection; }, [projection]);
  const projected = projection?.board ?? board;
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
  refuse?: (reason: 'blocked' | 'reported') => boolean;
  isCurrent: () => boolean;
  onSaved?: () => void;
  onFailed?: (error: unknown) => void;
  onError: (error: unknown) => void;
}): boolean {
  const { outbox, base, local, dueSource, laneResources, laneBaseline, laneKey, itemIds, staleError, refuse, isCurrent, onSaved, onFailed, onError } = params;
  if (!base || !outbox) return refuse?.('blocked') ?? false;
  const request = structuredClone(local);
  if (!isSettings(request) && request.operationType !== 'seiban-order' && request.operationType !== 'seiban-checks' &&
      request.operationType !== 'mount-timing' && request.operationType !== 'pair/create' && request.operationType !== 'pair/delete' && request.operationType !== 'resource-minutes/value') request.payload.dueSource = dueSource;
  if ('tempId' in request.payload || 'expectedVersion' in request.payload || request.operationType === 'rank' || request.operationType === 'resource-order' || request.operationType === 'resource-order/bulk' ||
      request.operationType === 'overrides' || request.operationType === 'resource-move') {
    const lanes = (laneResources ?? []).map(laneKey);
    if (!lanes.length || lanes.some(key => !laneBaseline?.[key])) {
      onError(staleError());
      return refuse?.('reported') ?? false;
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
