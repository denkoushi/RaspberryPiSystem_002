import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { enqueueLocalPlanningBoardWrite } from './offline/usePlanningBoardOutbox';
import { planningBoardItemResource } from './planningBoardItemResource';
import { type RestoreDisplay, isOlderPlanningBoardRevision, parsePlanningBoardRevision } from './planningBoardPageModel';
import { PieceOperationBlockedError } from './planningBoardPieceOps';
import { isPlanningBoardWriteConflict, planningBoardReflectingWriteMessage, planningBoardStaleWriteMessage, planningBoardSwitchedWriteMessage, planningBoardUnreadWriteMessage } from './planningBoardWriteConflict';
import { acceptSavedLaneRevisions, advancePlacedLanes, applyPendingTestRank, applySavedMountTiming, keepNewerSavedItems, savedBoardRows, savedFields } from './planningBoardWriteProjection';
import { PLANNING_BOARD_SILENT_REFRESH_TIMEOUT_MS, advanceWaiting, canAwaitRead, cancelDependents, cancelWrites, checkedItem, checkTargets, continuesMove, createState, currentPlacementRows, dependsOnFailure, expectDueReset, guardsLane, laneKey, needsRead, overlap, pieceSavedRevision, prepareItemReads, readRefreshedBoard, refreshDependency, refuseWrite, requireViewedLanes, sameBoardView, savedDueScope, viewedLaneGuard, waitForPlanningBoardRead, waitingBars, watchedWrites } from './planningBoardWriteRecovery';
import { usePlanningBoardAutoReread } from './usePlanningBoardAutoReread';
import { sharePlanningBoardItems } from './usePlanningBoardQueryData';

import type { Confirmed } from './offline/planningBoardOutbox';
import type { OrderRefusal, RefreshedPlanningBoard, WaitingBar } from './planningBoardWriteRecovery';
import type { GrindingPlanningBoardDueScopeResponse, GrindingPlanningBoardOverridesResponse, PlanningBoardOperationRequest, GrindingPlanningBoardBar, GrindingPlanningBoardTestBar, GrindingPlanningBoardItem, GrindingPlanningBoardLaneRevisions, GrindingPlanningBoardCategory, SessakuPiecesMutationResponse, AlternateRows } from '@raspi-system/shared-types';

/** `displayRank` only places a returned bar while its save waits; it is never remembered or sent as a rank. */
export type PlanningBoardDisplayItem = GrindingPlanningBoardItem & { pendingSpecialDue?: 'today' | 'overnight' | null; displayRank?: number };
export type PlanningBoardWriteDisplay = { testRanks?: Map<string, number>; testBars?: GrindingPlanningBoardTestBar[]; items: PlanningBoardDisplayItem[]; order: string[]; alternatePartKeys?: string[]; alternateRows?: AlternateRows; uncheckedFseibans: string[] };
type MountTiming = { itemId: string; expectedCountingStartedAt: string; countingStartedAt: string };
export type PlanningBoardWriteResult = Partial<GrindingPlanningBoardOverridesResponse> & {
  completeLaneItems?: true; mountTiming?: MountTiming; nextTestBarSequence?: number;
  pieceSet?: SessakuPiecesMutationResponse; dueItems?: GrindingPlanningBoardDueScopeResponse['items']; awaitItemRefresh?: boolean; dueBoard?: RefreshedPlanningBoard; testBar?: GrindingPlanningBoardTestBar;
  order?: string[]; uncheckedFseibans?: string[];
  alternatePartKeys?: string[]; alternateRows?: AlternateRows;
};
export type PlanningBoardWriteContext = {
  placementBoard?: RefreshedPlanningBoard; checked?: ReadonlyMap<string, GrindingPlanningBoardBar>;
  item: (original: GrindingPlanningBoardItem) => GrindingPlanningBoardItem;
  sourceRevision: string; expectedUncheckedFseibans?: string[];
  order: string[]; laneRevisions?: (resources: readonly (string | null)[]) => GrindingPlanningBoardLaneRevisions;
  /** Spread into a save request: the lane category and revisions, or nothing when the board has no lane revisions. */
  laneGuard: (category: GrindingPlanningBoardCategory | undefined, resources: readonly (string | null)[]) => { laneCategory?: GrindingPlanningBoardCategory; laneRevisions?: GrindingPlanningBoardLaneRevisions };
};
export type PlanningBoardWrite = {
  localRequest?: PlanningBoardOperationRequest & RestoreDisplay;
  label: string; successLabel?: string;
  /** Skip the board read for load-neutral orders or fully projected moves. */
  skipBoardRefresh?: boolean; affectsLoad?: boolean;
  /** Direct manipulation already shows its result: no saving/saved notice. Failures are still reported. */
  quiet?: boolean; exclusive?: boolean;
  waiting?: WaitingBar[]; onRefused?: (reason: OrderRefusal) => void;
  reportFailure?: (error: unknown) => void;
  recoverAfterFailure?: (error: unknown) => boolean;
  refreshAfterFailure?: (error: unknown) => boolean;
  testBarMountTiming?: MountTiming;
  itemIds: readonly string[]; seibans: readonly string[];
  wholeSeiban?: boolean;
  order?: boolean; guardOrder?: boolean;
  laneBaseline?: GrindingPlanningBoardLaneRevisions; targets?: readonly GrindingPlanningBoardBar[];
  laneResources?: readonly (string | null)[];
  /** The test bars and process orders the operator saw, for comparing lanes after a placement. */
  viewedProcesses?: import('./sortGrindingPlanningBoardItems').ProcessOrders & { testBars?: GrindingPlanningBoardTestBar[] };
  itemWrite?: { target: GrindingPlanningBoardItem; own?: ReadonlyMap<string, Pick<import('./planningBoardWriteProjection').ConfirmedPlanningBoardItem, 'item' | 'proven'>>; read?: true | GrindingPlanningBoardItem[]; id: string; part: string; wait: boolean; rowCompletion?: boolean; pieceParent?: string };
  refreshLanes?: boolean; refreshPart?: boolean;
  apply: (display: PlanningBoardWriteDisplay) => PlanningBoardWriteDisplay;
  save: (context: PlanningBoardWriteContext) => Promise<PlanningBoardWriteResult>;
  onSaved?: (result: PlanningBoardWriteResult, sentLanes: ReadonlyMap<string, string>) => void | false;
  onFailed?: (error: unknown) => void;
  onDiscarded?: () => void;
};
const NO_ITEM_IDS: ReadonlySet<string> = new Set();
export type QueuedWrite = PlanningBoardWrite & { checked?: Map<string, GrindingPlanningBoardBar>; invalidTarget?: boolean; viewedRevision: string; viewedChecks: string[]; viewedOrder: string[] };
type Options = {
  localBase?: Confirmed; dueSource?: 'excel' | 'scaw';
  scope: string;
  items: GrindingPlanningBoardItem[]; order: string[]; uncheckedFseibans?: string[];
  alternatePartKeys?: string[]; alternateRows?: AlternateRows;
  sourceRevision: string; snapshotId?: string; laneRevisions?: GrindingPlanningBoardLaneRevisions;
  /** savedSourceRevision: the board revision after this batch's own saves; load may be kept only if the refetch returns it. */
  refresh: (affectsLoad?: boolean, savedSourceRevision?: string) => Promise<unknown>;
  invalidateBoard?: () => void; refreshLoad?: () => Promise<unknown>;
  /** Reads the board without cutting short one already running. Without it a blocked queue waits for a person or the next poll. */
  reread?: () => Promise<unknown>; onReread?: () => void;
  onStart: (label: string) => void; onSuccess: (label: string) => void;
  onError: (error: unknown) => void;
};

const staleWrite = () => new PieceOperationBlockedError(planningBoardStaleWriteMessage, true);

const viewedRefresh = (current: ReturnType<typeof createState>, viewed: Options) =>
  current.refreshed && sameBoardView(current.refreshed.viewed, viewed) ? current.refreshed.board : undefined;

function useQueueState(options: Options) {
  const { gate, localOperationEnabled, outbox } = usePlanningBoardOffline();
  const localWriter = useRef(outbox); localWriter.current = outbox;
  const latest = useRef(options); latest.current = options;
  const state = useRef(createState(options));
  const mounted = useRef(true);
  const [revision, render] = useState(0);
  const changed = useCallback(() => { if (mounted.current) render((value) => value + 1); }, []);
  const discard = (current: typeof state.current, error: Error) => {
    current.recovery?.abort.abort();
    for (const write of current.writes.slice(current.saving ? 1 : 0).reverse()) write.onFailed?.(error);
    if (current.saving) current.writes[0]?.onDiscarded?.();
    current.writes = [];
  };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; discard(state.current, new Error('Board unmounted')); };
  }, []);
  useLayoutEffect(() => {
    const current = state.current;
    if (current.scope === latest.current.scope) return;
    state.current = createState(latest.current);
    const error = new PieceOperationBlockedError(planningBoardSwitchedWriteMessage, true);
    if (current.recovery && current.writes.length) latest.current.onError(error);
    discard(current, current.recovery ? new PieceOperationBlockedError(error.message) : error);
    changed();
  // State is reconstructed only when the owning board scope changes.
  }, [options.scope, changed]);

  const acceptBoard = useCallback((current: typeof state.current, board: RefreshedPlanningBoard, due = false) => {
    checkTargets(current, board, due);
    advancePlacedLanes(current.placements, current.writes, current.requiredLanes, board);
    for (const { itemWrite } of current.writes) if (itemWrite?.read === true) itemWrite.read = board.items;
    current.placements = [];
    current.refreshed = { board, viewed: latest.current };
    current.confirmed = keepNewerSavedItems(board.items, current.confirmed);
    current.confirmedOrder = null;
    current.pieceSets.clear(); current.mountTimings.clear(); current.laneRevisions.clear(); current.unreadSaves.clear();
    current.sourceRevision = board.sourceRevision; current.savedRevision = undefined; current.staleRevisions.clear();
    current.blocked = false; current.blockedAt = null; current.awaitingItems.clear(); current.requiredLanes.clear(); current.refreshDependencies = [];
    changed();
  }, [changed]);

  const recover = useCallback((current: typeof state.current, affectsLoad?: boolean, read = () => latest.current.refresh(affectsLoad), blocking = true, silent = false) => {
    // A person's reread replaces a silent one, so it always starts a new read.
    if (current.recovery?.silent && !silent) current.recovery.abort.abort();
    else if (current.recovery) {
      if (blocking && !current.recovery.blocking) { current.recovery.blocking = true; changed(); }
      return current.recovery.done;
    }
    const generation = gate.generation(); const abort = new AbortController();
    const isCurrent = () => mounted.current && state.current === current && latest.current.scope === current.scope && generation === gate.generation();
    const done = (async () => {
      try {
        const result = await waitForPlanningBoardRead(read, abort.signal, silent ? PLANNING_BOARD_SILENT_REFRESH_TIMEOUT_MS : undefined);
        if (!isCurrent() || abort.signal.aborted) return false;
        const board = readRefreshedBoard(result, current.requiredLanes);
        if (isOlderPlanningBoardRevision(board.sourceRevision, current.sourceRevision)) throw staleWrite();
        acceptBoard(current, board);
        if (silent) { void latest.current.refreshLoad?.().catch(() => undefined); latest.current.onReread?.(); }
        return true;
      } catch {
        if (isCurrent() && !abort.signal.aborted) {
          // A poll that arrived during this read still unblocks, so the first failure's baseline stays.
          if (!current.blocked) current.blockedAt = { items: latest.current.items, sourceRevision: latest.current.sourceRevision };
          current.blocked = true;
        }
        return false;
      } finally {
        if (current.recovery?.abort === abort) current.recovery = undefined;
        if (isCurrent()) changed();
      }
    })();
    current.recovery = { abort, done, blocking: blocking && !silent, silent };
    changed();
    return done;
  }, [acceptBoard, changed, gate]);

  return { state, latest, mounted, revision, changed, acceptBoard, recover, gate, localOperationEnabled, localWriter };
}

function useQueueDisplay(options: Options, { state, revision, changed }: ReturnType<typeof useQueueState>) {
  const refreshed = state.current.refreshed;
  const read = state.current.scope === options.scope ? viewedRefresh(state.current, options) : undefined;
  useEffect(() => {
    const current = state.current;
    if (current.refreshed && !read) current.refreshed = undefined;
    if (current.running || current.recovery || read || isOlderPlanningBoardRevision(options.sourceRevision, current.sourceRevision)) return;
    let dirty = false;
    for (const [parent, saved] of current.pieceSets) {
      if (options.items.some((item) => (item.parentItemId ?? item.itemId) === parent &&
        (item.pieceSetVersion ?? -1) >= saved.pieceSetVersion)) {
        current.pieceSets.delete(parent); dirty = true;
      }
    }
    if (current.blocked && current.blockedAt &&
      (current.blockedAt.sourceRevision !== options.sourceRevision || current.blockedAt.items !== options.items) &&
      [...current.requiredLanes].every((lane) => options.laneRevisions?.[lane])) {
      current.confirmed.clear(); current.confirmedOrder = null; current.pieceSets.clear(); current.placements = [];
      current.mountTimings.clear(); current.laneRevisions.clear(); current.awaitingItems.clear();
      current.sourceRevision = options.sourceRevision; current.savedRevision = undefined; current.staleRevisions.clear();
      current.blocked = false; current.blockedAt = null; current.requiredLanes.clear(); current.refreshDependencies = []; dirty = true;
    }
    for (const [seiban, baseline] of current.awaitingItems) {
      const present = options.items.filter((item) => item.fseiban === seiban);
      // Shared refetches keep an unchanged array, so a new source revision also counts as a new read.
      if ((options.items !== baseline.items || options.sourceRevision !== baseline.sourceRevision) && (present.length > 0
        ? present.some((item) => !baseline.stale.get(item.itemId)?.has(item.itemRevision) &&
          !baseline.items.some((old) => old.itemId === item.itemId && old.itemRevision === item.itemRevision))
        : options.sourceRevision !== baseline.sourceRevision)) {
        current.awaitingItems.delete(seiban); dirty = true;
      }
    }
    if (current.confirmed.size) for (const item of options.items) {
      const saved = current.confirmed.get(item.itemId);
      if (saved && saved.fullFor !== item && (item.itemRevision === saved.item.itemRevision || !saved.stale.has(item.itemRevision))) {
        current.confirmed.delete(item.itemId); current.unreadSaves.delete(item.itemId); dirty = true;
      }
    }
    for (const [id, timing] of current.mountTimings) {
      if (id.startsWith('test:')) continue;
      const counting = options.items.find((item) => item.itemId === id)?.countingStartedAt;
      if (!counting || !timing.superseded.has(counting)) { current.mountTimings.delete(id); dirty = true; }
    }
    for (const [resource, saved] of current.laneRevisions) {
      const viewed = options.laneRevisions?.[resource];
      if (viewed && viewed !== saved.revision && !saved.superseded.has(viewed)) current.laneRevisions.delete(resource);
    }
    const savedOrder = current.confirmedOrder;
    if (savedOrder && (savedOrder.sourceRevision === options.sourceRevision || !savedOrder.stale.has(options.sourceRevision))) {
      current.confirmedOrder = null; dirty = true;
    }
    if (!current.confirmedOrder && !current.staleRevisions.has(options.sourceRevision)) {
      current.sourceRevision = options.sourceRevision; current.savedRevision = undefined; current.staleRevisions.clear();
    }
    if (dirty) changed();
  }, [options.scope, options.items, options.order, options.sourceRevision, options.laneRevisions, read, revision, changed, state]);

  const previousDisplay = useRef<{ scope: string; items: PlanningBoardDisplayItem[] } | undefined>(undefined);
  const display = useMemo<PlanningBoardWriteDisplay>(() => {
    const current = state.current;
    if (current.scope !== options.scope) return { items: options.items, order: options.order, alternatePartKeys: options.alternatePartKeys, alternateRows: options.alternateRows, uncheckedFseibans: options.uncheckedFseibans ?? [] };
    let result: PlanningBoardWriteDisplay = {
      items: savedBoardRows(read?.items ?? options.items, current),
      order: current.confirmedOrder?.order ?? read?.registeredFseibans ?? options.order,
      alternatePartKeys: current.confirmedOrder?.alternatePartKeys ?? (read ? read.alternatePartKeys : options.alternatePartKeys), alternateRows: current.confirmedOrder?.alternateRows ?? (read ? read.alternateRows : options.alternateRows),
      uncheckedFseibans: current.confirmedOrder?.uncheckedFseibans ?? read?.uncheckedFseibans ?? read?.excelNonMachineFseibans ?? options.uncheckedFseibans ?? []
    };
    for (const write of current.writes) result = write.apply(result);
    const previous = previousDisplay.current;
    return previous?.scope === options.scope ? { ...result, items: sharePlanningBoardItems(previous.items, result.items) } : result;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.scope, options.items, options.order, options.uncheckedFseibans, options.alternatePartKeys, options.alternateRows, read, revision]);
  useLayoutEffect(() => { previousDisplay.current = { scope: options.scope, items: display.items }; }, [options.scope, display.items]);

  const testBarTiming = useMemo(() => ({ read: read && refreshed, ...testProjection(state, changed, options.scope, display.testRanks) }),
    // Pending writes change with the queue revision.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [options.scope, read, refreshed, revision, changed, display.testRanks, state]);
  return { ...display, testBarTiming };
}

function testProjection(state: ReturnType<typeof useQueueState>['state'], changed: () => void, scope: string, ranks?: Map<string, number>) {
  return {
    project: (bars: GrindingPlanningBoardTestBar[]) => {
      const current = state.current;
      if (current.scope !== scope) return bars;
      const pending = current.writes.flatMap((write) => write.testBarMountTiming ?? []);
      const projected = bars.map((bar) => {
        let item = applySavedMountTiming(applyPendingTestRank(bar, ranks?.get(bar.itemId)), current.mountTimings.get(bar.itemId));
        for (const timing of pending) {
          if (item.itemId === timing.itemId && item.countingStartedAt === timing.expectedCountingStartedAt) {
            item = { ...item, countingStartedAt: timing.countingStartedAt };
          }
        }
        return item;
      });
      return projected.some((bar, index) => bar !== bars[index]) ? projected : bars;
    },
    reconcile: (bars: GrindingPlanningBoardTestBar[]) => {
      const current = state.current;
      if (current.scope !== scope || current.running || current.recovery) return;
      let dirty = false;
      for (const [id, timing] of current.mountTimings) {
        if (!id.startsWith('test:')) continue;
        const counting = bars.find((bar) => bar.itemId === id)?.countingStartedAt;
        if (!counting || !timing.superseded.has(counting)) dirty = current.mountTimings.delete(id) || dirty;
      }
      if (dirty) changed();
    }
  };
}

/** A single board writer keeps accepted display intents above acknowledged server state. */
export function usePlanningBoardWriteQueue(options: Options) {
  const queue = useQueueState(options);
  const { state, latest, mounted, revision, changed, acceptBoard, recover, gate, localOperationEnabled, localWriter } = queue;
  const display = useQueueDisplay(options, queue);
  useEffect(() => gate.subscribeReadOnly(() => {
    const current = state.current;
    for (const write of current.writes) write.onDiscarded?.();
    current.writes = [];
    current.recovery?.abort.abort();
    state.current = createState(latest.current);
    // No read followed these saves: the last read board still shows them unsaved.
    for (const id of current.unreadSaves) { const saved = current.confirmed.get(id); if (saved) state.current.confirmed.set(id, saved); }
    changed();
  }), [gate, changed, state, latest]);

  const viewedLaneRevisions = useCallback(() => {
    const current = state.current;
    const baseline = (viewedRefresh(current, latest.current) ?? latest.current).laneRevisions;
    return baseline && Object.fromEntries(Object.entries(baseline).map(([lane, hash]) => {
      const saved = current.laneRevisions.get(lane);
      return [lane, saved?.superseded.has(hash) ? saved.revision : hash];
    }));
  }, [state, latest]);

  const enqueue = useCallback((write: PlanningBoardWrite): boolean => {
    const local = localOperationEnabled === true && write.localRequest;
    if (local ? !gate.attemptLocal() : !gate.attempt()) return refuseWrite(write, 'reported');
    const generation = gate.generation();
    const current = state.current;
    if (current.scope !== latest.current.scope || current.blocked || current.recovery?.blocking) return refuseWrite(write, 'blocked');
    const drag = !local && write.localRequest?.operationType === 'placements' && !write.localRequest.payload.restore && write.order ? write.localRequest : undefined;
    if (!drag && !write.itemWrite && (local || !canAwaitRead(write)) && (current.writes.some(pending => (write.exclusive || pending.exclusive) && overlap(pending, write)) ||
      write.seibans.some(id => current.awaitingItems.has(id)))) return refuseWrite(write, 'busy');
    const fresh = viewedRefresh(current, latest.current);
    const laneBaseline = write.laneBaseline ?? viewedLaneRevisions();
    const waiting = drag && (current.running || current.awaitingItems.size)
      ? waitingBars(drag, savedBoardRows(fresh?.items ?? latest.current.items, current)) : undefined;
    if (waiting) for (const { due } of current.awaitingItems.values()) expectDueReset(waiting, due);
    const queued = { ...write, waiting, viewedRevision: fresh?.sourceRevision ?? latest.current.sourceRevision,
      viewedChecks: fresh?.uncheckedFseibans ?? fresh?.excelNonMachineFseibans ?? latest.current.uncheckedFseibans ?? [],
      viewedOrder: fresh?.registeredFseibans ?? latest.current.order, laneBaseline };
    if (!drag && needsRead(current, queued)) {
      if (!local && write.itemWrite) write.itemWrite.read = true;
      else if (local || !canAwaitRead(write)) {
        const error = new PieceOperationBlockedError(planningBoardReflectingWriteMessage, true);
        (write.reportFailure ?? latest.current.onError)(error); write.onFailed?.(error);
        return refuseWrite(write, 'reported');
      }
    }
    if (local) {
      return enqueueLocalPlanningBoardWrite({
        outbox: localWriter.current, base: latest.current.localBase, local, dueSource: latest.current.dueSource,
        laneResources: write.laneResources, laneBaseline, laneKey, itemIds: local.operationType === 'due-scope' ? [...write.itemIds, ...latest.current.items.filter(i => write.seibans.includes(i.fseiban)).map(i => i.itemId)] : write.itemIds, staleError: () => new PieceOperationBlockedError(planningBoardUnreadWriteMessage, true), refuse: reason => refuseWrite(write, reason),
        isCurrent: () => mounted.current && current === state.current,
        onSaved: () => write.onSaved?.({}, new Map()), onFailed: write.onFailed,
        onError: write.reportFailure ?? latest.current.onError
      });
    }
    current.writes.push(queued);
    // A guarded successor can use the placement read already in flight.
    if (current.recovery && !current.writes.some(w => w.itemWrite?.read === true || (w.waiting || canAwaitRead(w)) && needsRead(current, w)) &&
        (!current.placements.length || write.localRequest?.operationType === 'placements' || ![...current.requiredLanes].some(key => guardsLane(queued, key)))) current.recovery.abort.abort();
    changed();
    if (current.running) return true;
    current.running = true;
    if (!write.quiet) latest.current.onStart(write.label);
    const run = async () => {
      let failed = false;
      let needsRefresh = false, needsLoadRefresh = false, affectsLoad = false;
      let lastLabel = write.quiet ? null : write.label;
      const rowProofs = new Map(current.confirmed);
      const isCurrent = () => mounted.current && current === state.current && current.scope === latest.current.scope && generation === gate.generation();
      const requireLanes = (keys: Iterable<string>) =>
        requireViewedLanes(current.requiredLanes, keys, (viewedRefresh(current, latest.current) ?? latest.current).laneRevisions);
      const cancel = (matches: (pending: QueuedWrite) => boolean, error: unknown, reported?: boolean) => cancelWrites(current, matches, error, undefined, reported);
      try {
        while (isCurrent()) {
          if (current.recovery) {
            await current.recovery.done;
            needsRefresh = needsLoadRefresh = false;
            continue;
          }
          if (!current.writes.length) {
            if (current.blocked || !(current.refreshDependencies.length || current.requiredLanes.size)) break;
            await recover(current, affectsLoad, undefined, false);
            needsRefresh = needsLoadRefresh = false;
            continue;
          }
          const index = current.writes.findIndex((pending, index) =>
            (pending.waiting || !pending.seibans.some((id) => current.awaitingItems.has(id))) &&
            !current.writes.slice(0, index).some((prior) => overlap(prior, pending, true)));
          const head = current.writes[index];
          const waitForRows = head?.itemWrite?.read === true || head && (head.waiting || canAwaitRead(head)) && needsRead(current, head);
          if (!head || waitForRows || (head.localRequest?.operationType !== 'placements' && [...current.requiredLanes].some(key => guardsLane(head, key)))) {
            const success = !current.blocked && await recover(current, affectsLoad, undefined, !waitForRows);
            if (!isCurrent()) return;
            needsRefresh = needsLoadRefresh = false;
            if (!success) {
              failed = true;
              const error = new PieceOperationBlockedError(planningBoardUnreadWriteMessage, true);
              cancel(() => true, error);
              latest.current.onError(error);
            }
            continue;
          }
          const [next] = current.writes.splice(index, 1);
          current.writes.unshift(next);
          if (!next.quiet) lastLabel = next.successLabel ?? next.label;
          affectsLoad ||= next.affectsLoad !== false;
          const viewedRevision = current.confirmedOrder?.sourceRevision ?? next.viewedRevision;
          const viewed = next.guardOrder ? parsePlanningBoardRevision(viewedRevision) : undefined;
          const ownSave = viewed && current.savedRevision === current.sourceRevision ? parsePlanningBoardRevision(current.sourceRevision) : undefined;
          const advance = ownSave && viewed && ownSave.boardVersion > viewed.boardVersion ? ownSave : undefined;
          const requestRevision = !next.guardOrder ? current.sourceRevision : advance
            ? JSON.stringify({ ...viewed, boardVersion: advance.boardVersion }) : viewedRevision;
          const requestItems = current.refreshed?.board.items ?? latest.current.items;
          const readRevision = current.refreshed?.board.sourceRevision ?? latest.current.sourceRevision;
          const sentLanes = new Map<string, string>(), sentItems = new Map<string, GrindingPlanningBoardItem>();
          const writtenIds = new Set(next.itemIds);
          try {
            const rows = next.waiting && savedBoardRows(requestItems, current);
            const placed = rows && currentPlacementRows(next, rows);
            if (next.invalidTarget || (rows && !placed && current.refreshed)) {
              const error = staleWrite();
              failed = true; cancel(w => w === next || !!w.invalidTarget || !!continuesMove(w, next), error); latest.current.onError(error); changed(); continue;
            }
            if (rows && !placed) throw staleWrite();
            const laneRevisions = viewedLaneGuard(next.laneBaseline, sentLanes);
            current.saving = true;
            const result = await gate.run(() => next.save({
              placementBoard: rows && { ...current.refreshed?.board, items: rows, sourceRevision: readRevision },
              sourceRevision: requestRevision, checked: next.checked,
              order: current.confirmedOrder?.order ?? next.viewedOrder,
              expectedUncheckedFseibans: advance ? current.confirmedOrder?.uncheckedFseibans ?? next.viewedChecks : undefined,
              item: (original) => {
                const checked = next.checked?.get(original.itemId) ?? next.targets?.find(target => target.itemId === original.itemId);
                const item = placed?.get(original.itemId) ?? checkedItem(next.itemWrite, checked && checked.kind !== 'test' ? checked : original, rowProofs, staleWrite);
                if (writtenIds.has(item.itemId)) sentItems.set(item.itemId, item);
                return item;
              },
              laneRevisions,
              laneGuard: (category, resources) => laneRevisions ? { laneCategory: category, laneRevisions: laneRevisions(resources) } : {},
            }));
            if (!isCurrent()) return;
            current.saving = false; current.writes.shift();
            if (next.localRequest?.operationType === 'placements' && !sentLanes.size && result.items) {
              requireLanes((next.laneResources ?? []).map(laneKey));
              // The first placement can follow an acknowledged legacy order before the next GET.
              if (current.requiredLanes.size) current.placements.push({ op: next.localRequest, order: next.viewedOrder, write: next, result,
                items: current.placements.length || !current.confirmed.size ? requestItems : requestItems.map(i => current.confirmed.get(i.itemId)?.item ?? i) });
            }
            const unproven = acceptSavedLaneRevisions(current.laneRevisions, watchedWrites(current), result, sentLanes);
            if (next.refreshLanes || next.refreshPart || unproven.size) {
              const { lanes, dependsOnRead } = refreshDependency(next, result, requestItems, unproven, current.confirmed);
              const error = new PieceOperationBlockedError(planningBoardReflectingWriteMessage, true);
              const cancelled = cancel(pending => !pending.waiting && !pending.itemWrite && !canAwaitRead(pending) && dependsOnRead(pending), error);
              requireLanes(lanes);
              if (current.requiredLanes.size || next.refreshPart || cancelled || current.writes.some(w => (w.waiting || canAwaitRead(w)) && dependsOnRead(w))) current.refreshDependencies.push(dependsOnRead);
              if (cancelled) { failed = true; latest.current.onError(error); }
            }
            if (result.mountTiming) {
              const timing = result.mountTiming;
              const previous = current.mountTimings.get(timing.itemId);
              current.mountTimings.set(timing.itemId, { countingStartedAt: timing.countingStartedAt,
                superseded: new Set([...(previous?.countingStartedAt === timing.expectedCountingStartedAt ? previous.superseded : []), timing.expectedCountingStartedAt]) });
            }
            savedDueScope(current, next, result, requestItems, readRevision);
            if (result.pieceSet && Number.isSafeInteger(result.pieceSet.pieceSetVersion)) {
              const saved = result.pieceSet;
              current.pieceSets.set(saved.parentItemId, saved);
              for (const id of new Set([...next.itemIds, ...(saved.affectedItemIds ?? [])])) {
                current.confirmed.delete(id);
                rowProofs.delete(id);
                current.mountTimings.delete(id);
              }
            }
            const savedRevision = result.sourceRevision ?? pieceSavedRevision(result.pieceSet, current.sourceRevision) ?? current.sourceRevision;
            if (savedRevision !== current.sourceRevision) {
              current.staleRevisions.add(requestRevision);
              current.staleRevisions.add(current.sourceRevision);
              current.staleRevisions.delete(savedRevision);
              current.sourceRevision = savedRevision;
              current.savedRevision = result.sourceRevision !== requestRevision ? savedRevision : undefined;
            }
            const moveIds = result.completeLaneItems && new Set(result.items?.map(item => item.itemId));
            const fullMove = moveIds && next.skipBoardRefresh && !result.testBars && result.sourceRevision === requestRevision &&
              sentLanes.size === 2 && !unproven.size && latest.current.refreshLoad && next.itemIds.every(id => moveIds.has(id));
            const latestById = new Map(latest.current.items.map((item) => [item.itemId, item]));
            const requestById = requestItems === latest.current.items ? latestById : new Map(requestItems.map((item) => [item.itemId, item]));
            for (const item of result.items ?? []) {
              const previous = rowProofs.get(item.itemId);
              const base = latestById.get(item.itemId);
              const stale = new Set(previous?.stale);
              if (previous) stale.add(previous.item.itemRevision);
              const requestItem = requestById.get(item.itemId);
              if (requestItem) stale.add(requestItem.itemRevision);
              const sent = sentItems.get(item.itemId);
              const priorRevision = next.localRequest?.operationType === 'overrides' || next.localRequest?.operationType === 'placements' ? result.previousItemRevisions?.[item.itemId] : undefined;
              const proven = new Set(previous?.item.itemRevision === (sent?.itemRevision ?? priorRevision) ? previous?.proven : []);
              if (priorRevision) proven.add(priorRevision);
              if (sent && item.version > sent.version) proven.add(sent.itemRevision);
              // A later rank-only response must keep the move's minutes and arrival until a new board arrives.
              const fullFor = fullMove ? requestItem : previous?.fullFor, prior = previous?.fullFor ? previous.item : base;
              const acknowledged = { item: fullMove || !prior ? item : savedFields(prior, item), fullFor, stale, proven };
              current.confirmed.set(item.itemId, acknowledged);
              if (sent || priorRevision) {
                rowProofs.set(item.itemId, acknowledged);
                advanceWaiting(current.writes, acknowledged.item, proven, sent);
              }
            }
            prepareItemReads(current, next, result, rowProofs);
            if (result.dueBoard && watchedWrites(current).some(w => w.targets) && !isOlderPlanningBoardRevision(result.dueBoard.sourceRevision, current.sourceRevision))
              acceptBoard(current, result.dueBoard, true);
            else if ((result.awaitItemRefresh || result.dueBoard) && watchedWrites(current).some(w => w.targets)) current.refreshDependencies.push(w => !!w.targets);
            if (result.order || result.uncheckedFseibans) {
              const stale = new Set([...current.staleRevisions, ...(current.confirmedOrder?.stale ?? [])]);
              stale.add(requestRevision);
              if (current.confirmedOrder) stale.add(current.confirmedOrder.sourceRevision);
              current.confirmedOrder = {
                alternatePartKeys: result.alternatePartKeys ?? current.confirmedOrder?.alternatePartKeys ??
                  (current.refreshed ? current.refreshed.board.alternatePartKeys : latest.current.alternatePartKeys), alternateRows: result.alternateRows ?? current.confirmedOrder?.alternateRows  ?? (current.refreshed ? current.refreshed.board.alternateRows : latest.current.alternateRows),
                order: result.order ?? current.confirmedOrder?.order ?? next.viewedOrder,
                uncheckedFseibans: result.uncheckedFseibans ?? current.confirmedOrder?.uncheckedFseibans ?? latest.current.uncheckedFseibans ?? [],
                sourceRevision: current.sourceRevision, stale };
            }
            // Orders with a test-bar overlay and moves without both complete lanes still need a read.
            if (fullMove || (next.skipBoardRefresh && next.affectsLoad === false && !result.testBars)) {
              if (fullMove) needsLoadRefresh = true;
              for (const item of result.items ?? []) current.unreadSaves.add(item.itemId);
              latest.current.invalidateBoard?.();
            } else needsRefresh = true;
            if (next.onSaved?.(result, sentLanes) === false) failed = true;
            changed();
          } catch (error) {
            if (!isCurrent()) return;
            current.saving = false;
            failed = true;
            const conflict = isPlanningBoardWriteConflict(error);
            cancelDependents(current, next, conflict, error);
            (next.reportFailure ?? latest.current.onError)(error);
            changed();
            if (next.recoverAfterFailure && !next.recoverAfterFailure(error) && !current.writes.some(w => dependsOnFailure(w, next))) {
              needsRefresh ||= next.refreshAfterFailure?.(error) ?? false;
              continue;
            }
            requireLanes([...sentLanes.keys(), ...(next.laneResources ?? []).map(laneKey)]);
            needsRefresh = needsLoadRefresh = false;
            if (!await recover(current, affectsLoad)) {
              if (!isCurrent()) return;
              // Only lane-guarded, unrelated operations can still be checked safely.
              cancel((pending) => pending.waiting ? !!dependsOnFailure(pending, next) : !conflict || !pending.laneResources?.length || !pending.laneBaseline, error, false);
            }
          }
        }
        if (!isCurrent()) return;
        if (needsRefresh && !current.blocked) void latest.current.refresh(affectsLoad, current.sourceRevision).catch(() => undefined);
        else if (needsLoadRefresh && !current.blocked) void latest.current.refreshLoad?.().catch(() => undefined);
        if (isCurrent() && !failed && !current.blocked && lastLabel !== null) latest.current.onSuccess(lastLabel);
      } finally {
        current.running = false;
        if (current === state.current && generation === gate.generation()) changed();
      }
    };
    void run();
    return true;
  }, [acceptBoard, changed, gate, recover, viewedLaneRevisions, localOperationEnabled, localWriter, mounted, state, latest]);

  const runItemWrite = useCallback(<T,>(item: GrindingPlanningBoardItem, save: (context: PlanningBoardWriteContext) => Promise<T>,
    options?: {
      pieceSet?: (saved: T) => SessakuPiecesMutationResponse;
      recover?: (error: unknown) => boolean;
      refreshOnFailure?: (error: unknown) => boolean;
      affectsLoad?: boolean; refreshLanes?: boolean; refreshPart?: boolean;
      wait?: boolean; rowCompletion?: boolean; pieceCompletion?: boolean;
    }): Promise<T> => {
    const parent = item.parentItemId ?? item.itemId, itemIds = new Set([parent, item.itemId]);
    for (const candidate of latest.current.items) if (candidate.parentItemId === parent) itemIds.add(candidate.itemId);
    for (const candidate of state.current.pieceSets.get(parent)?.pieces ?? []) itemIds.add(candidate.itemId);
    return new Promise<T>((resolve, reject) => {
      let saved: T;
      const accepted = enqueue({
        label: '', quiet: true, exclusive: true, itemIds: [...itemIds], seibans: [item.fseiban], affectsLoad: options?.affectsLoad,
        itemWrite: { target: item, id: item.itemId, part: item.fhincd?.trim() ?? '', wait: options?.wait ?? false, rowCompletion: options?.rowCompletion, pieceParent: options?.pieceCompletion ? parent : undefined },
        laneResources: [planningBoardItemResource(item)], refreshLanes: options?.refreshLanes, refreshPart: options?.refreshPart,
        apply: (display) => display,
        save: async (context) => {
          context.item(item);
          saved = await save(context);
          return { pieceSet: options?.pieceSet?.(saved) };
        },
        reportFailure: () => {},
        recoverAfterFailure: options?.recover ?? isPlanningBoardWriteConflict,
        refreshAfterFailure: options?.refreshOnFailure,
        onSaved: () => resolve(saved),
        onFailed: reject,
        onDiscarded: () => reject(new PieceOperationBlockedError('保存中…'))
      });
      if (!accepted) reject(new PieceOperationBlockedError('保存中…'));
    });
  }, [enqueue, state, latest]);
  const hasPendingItem = useCallback((item: GrindingPlanningBoardItem) => {
    const parent = item.parentItemId ?? item.itemId;
    return state.current.writes.some((write) => !(item.kind === 'piece' && write.itemWrite?.pieceParent === parent) &&
      (write.itemIds.includes(item.itemId) || write.itemIds.includes(parent) ||
      (write.wholeSeiban && write.seibans.includes(item.fseiban))));
  }, [state]);
  const exclusiveItemIds = useMemo(() => {
    const ids = state.current.writes.flatMap((write) => !write.exclusive ? [] :
      write.itemWrite && write.affectsLoad === false ? [write.itemWrite.id] : write.itemIds);
    return ids.length ? new Set(ids) : NO_ITEM_IDS;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, state]);
  const acceptRefreshedState = useCallback((read?: () => Promise<unknown>) => {
    const current = state.current;
    if (current.running || current.scope !== latest.current.scope) return false;
    if (read) return recover(current, undefined, read);
    if (current.blocked || current.recovery) return false;
    const viewed = latest.current;
    acceptBoard(current, { items: viewed.items, registeredFseibans: viewed.order, alternatePartKeys: viewed.alternatePartKeys, alternateRows: viewed.alternateRows, uncheckedFseibans: viewed.uncheckedFseibans,
      sourceRevision: viewed.sourceRevision, laneRevisions: viewed.laneRevisions });
    return true;
  }, [acceptBoard, recover, state, latest]);
  const recoverConflict = useCallback(async (resources: readonly string[] = []) => {
    const current = state.current;
    requireViewedLanes(current.requiredLanes, resources.map(laneKey), (viewedRefresh(current, latest.current) ?? latest.current).laneRevisions);
    await recover(current);
  }, [recover, state, latest]);
  const rereadSilently = useCallback(() => {
    const current = state.current;
    if (latest.current.reread && current.blocked && !current.running) return recover(current, undefined, latest.current.reread, false, true);
  }, [recover, state, latest]);
  usePlanningBoardAutoReread(Boolean(options.reread) && state.current.blocked, rereadSilently);
  const hasPendingSeiban = useCallback((fseiban: string, wholeOnly = false) => state.current.awaitingItems.has(fseiban) || state.current.writes.some((write) =>
    (!wholeOnly || write.wholeSeiban) && write.seibans.includes(fseiban)), [state]);
  const pendingDueKey = useMemo(() => {
    const ids = new Set([...state.current.awaitingItems.keys(), ...state.current.writes.flatMap(write => write.seibans)]);
    return JSON.stringify([...ids].filter(id => hasPendingSeiban(id, true)).sort());
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, state, hasPendingSeiban]);
  const pendingDue = useMemo(() => new Set<string>(JSON.parse(pendingDueKey)), [pendingDueKey]);
  const pendingForShelf = (ids: ReadonlySet<string>) => {
    const { writes, recovery, refreshDependencies, running } = state.current;
    if (recovery || refreshDependencies.length || (running && !writes.length)) return 'wait';
    if (!writes.length) return;
    return writes.every(({ order, exclusive, wholeSeiban, refreshLanes, refreshPart, itemWrite, localRequest: op, itemIds }) =>
      order && !exclusive && !wholeSeiban && !refreshLanes && !refreshPart && !itemWrite && (op?.operationType === 'placements'
        ? op.payload.placements.every(group => group.items.every(item => !ids.has(item.itemId)))
        : (op?.operationType === 'resource-order' || op?.operationType === 'resource-order/bulk') && itemIds.every(id => !ids.has(id)))) ? 'order' : 'wait';
  };
  return { ...display, pendingForShelf, pendingDue, editor: state.current.editor, viewedLaneRevisions, enqueue, runItemWrite, hasPendingItem, exclusiveItemIds,
    pending: state.current.running || Boolean(state.current.recovery && !state.current.recovery.silent),
    blocked: state.current.blocked || Boolean(state.current.recovery?.blocking), hasPendingSeiban, acceptRefreshedState, recoverConflict };
}
