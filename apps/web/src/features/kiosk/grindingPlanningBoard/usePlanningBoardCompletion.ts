import { planningBoardChunkKey } from '@raspi-system/shared-types';
import { useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useSetKioskProductionScheduleRowCompletion } from '../../../api/hooks';
import { reportSessakuPieceError } from '../errorTelemetry';

import { useLatestCallback } from './gantt/useLatestCallback';
import { planningBoardCanMount } from './gantt/usePlanningBoardMountDoubleTap';
import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { PlanningBoardOutboxPreconditionError } from './offline/planningBoardOutbox';
import { RECENT_COMPLETIONS } from './offline/usePlanningBoardOutbox';
import { planningBoardItemCategory } from './planningBoardPageModel';
import { PieceOperationBlockedError } from './planningBoardPieceOps';
import { ensurePlanningBoardGroups, grouped, inItemOrder, planningBoardSeibanRows, replacePlanningBoardRows, reuseGroup, sameRows, useGroupPass, useSeibanGroups, useStableIds, useStableRows, type SeibanGroups } from './planningBoardSeibanGroups';
import { planningBoardWriteErrorMessage } from './planningBoardWriteConflict';
import { planningBoardChainCompletedKey, planningBoardShelfCompletedKey } from './usePlanningBoardChainItems';
import { usePlanningBoardQueryData } from './usePlanningBoardQueryData';

import type { PlanningBoardMountActions } from './gantt/planningBoardGanttViewTypes';
import type { CompletionOverlay, FeedbackKind } from './planningBoardPageModel';
import type { PlanningBoardStatus } from './types';
import type { usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';
import type { KioskGrindingPlanningBoardProgressiveResult } from '../../../api/hooks/production-schedule/grinding-planning-board';
import type { GrindingPlanningBoardCategory, GrindingPlanningBoardItem, GrindingPlanningBoardOverridesRequest, GrindingPlanningBoardResponse, GrindingPlanningBoardScheduleSource, SessakuPieceCompletionRequest, SessakuPiecesMutationResponse } from '@raspi-system/shared-types';
import type { RefObject } from 'react';

type Options = {
  localBase?: import('./offline/planningBoardOutbox').Confirmed;
  data: KioskGrindingPlanningBoardProgressiveResult['data'];
  boardQuery: Pick<KioskGrindingPlanningBoardProgressiveResult, 'isPlaceholderData'> & Partial<Pick<KioskGrindingPlanningBoardProgressiveResult, 'scopeReady'>>;
  category: GrindingPlanningBoardCategory;
  plant?: CompletionOverlay['plant'];
  scheduleSource?: GrindingPlanningBoardScheduleSource;
  interactionLocked: boolean;
  bulkReady: boolean;
  writePending: boolean;
  queuedItems: readonly GrindingPlanningBoardItem[];
  applyArrival: (item: GrindingPlanningBoardItem) => GrindingPlanningBoardItem;
  /** The rows applyArrival can change. */
  arrivalOverlayIds: ReadonlySet<string>;
  status: PlanningBoardStatus;
  runItemWrite: ReturnType<typeof usePlanningBoardWriteQueue>['runItemWrite'];
  hasPendingItem: ReturnType<typeof usePlanningBoardWriteQueue>['hasPendingItem'];
  exclusiveItemIds: ReadonlySet<string>;
  currentItemsRef: RefObject<GrindingPlanningBoardItem[]>;
  completePiece: (payload: SessakuPieceCompletionRequest & { pieceId: string }) => Promise<SessakuPiecesMutationResponse>;
  completePieceOp?: (payload: SessakuPieceCompletionRequest & { pieceId: string; opNo: number }) => Promise<SessakuPiecesMutationResponse>;
  saveMount?: (payload: GrindingPlanningBoardOverridesRequest) => Promise<unknown>;
  notify: (message: string, kind: FeedbackKind) => void;
  onCompleted: (item: GrindingPlanningBoardItem, opNo?: number) => void;
  onIncomplete: () => void;
};

const sameVersion = (a: GrindingPlanningBoardItem, b: GrindingPlanningBoardItem) => a.itemRevision === b.itemRevision && a.version === b.version && a.pieceSetVersion === b.pieceSetVersion;

type Item = GrindingPlanningBoardItem;

/** Drops the overlays the board has caught up with, looking only at the seibans of the overlaid rows. */
export function settledCompletionOverlay(current: ReadonlyMap<string, CompletionOverlay>, data: Pick<GrindingPlanningBoardResponse, 'items' | 'siteKey' | 'snapshotId'>,
  pendingPieceParents: ReadonlyMap<string, number>, completionPendingItemIds: ReadonlySet<string>): ReadonlyMap<string, CompletionOverlay> {
  if (!current.size) return current;
  const next = new Map(current);
  const rowsOf = planningBoardSeibanRows(ensurePlanningBoardGroups(data.items));
  // A GET acknowledges or replaces a whole parent's piece set. Never retain
  // revisions once that set is current, even if only the parent CSV changed.
  let pieceParents: Map<string, { overlay: CompletionOverlay; ids: Set<string> }> | undefined;
  for (const [id, overlay] of current) {
    if (overlay.item.kind !== 'piece' || !overlay.item.parentItemId || overlay.siteKey !== data.siteKey) continue;
    const parentId = overlay.item.parentItemId;
    const group = (pieceParents ??= new Map()).get(parentId);
    if (group) { group.overlay = overlay; group.ids.add(id); }
    else pieceParents.set(parentId, { overlay, ids: new Set([id]) });
  }
  // Each overlaid seiban is read once, however many of its parents have overlays.
  type Pieces = Map<string, { version: number; ids: Set<string> }>;
  const piecesBySeiban = new Map<string, Pieces>();
  const piecesOf = (fseiban: string) => {
    let byParent = piecesBySeiban.get(fseiban);
    if (byParent) return byParent;
    piecesBySeiban.set(fseiban, byParent = new Map());
    for (const item of rowsOf(fseiban)) {
      if (item.kind !== 'piece' || !item.parentItemId) continue;
      const group = byParent.get(item.parentItemId);
      if (group) { group.version = Math.max(group.version, item.pieceSetVersion ?? 0); group.ids.add(item.itemId); }
      else byParent.set(item.parentItemId, { version: item.pieceSetVersion ?? 0, ids: new Set([item.itemId]) });
    }
    return byParent;
  };
  for (const [parentId, { overlay, ids }] of pieceParents ?? []) {
    if (pendingPieceParents.has(parentId)) continue;
    const pieces = piecesOf(overlay.item.fseiban.trim()).get(parentId);
    const replaced = pieces != null && pieces.version >= (overlay.item.pieceSetVersion ?? 0);
    const disappeared = overlay.snapshotId !== data.snapshotId &&
      (!pieces || [...ids].some((id) => !pieces.ids.has(id)));
    if (replaced || disappeared) for (const id of ids) next.delete(id);
  }
  for (const [id, overlay] of next) {
    if (overlay.siteKey !== data.siteKey || overlay.snapshotId === data.snapshotId || completionPendingItemIds.has(id)) continue;
    const item = rowsOf(overlay.item.fseiban).find((row) => row.itemId === id && row.kind !== 'piece');
    if (!item) continue;
    if (item.completionSource === 'import' || (item.isCompleted === overlay.isCompleted &&
      (item.completionSource ?? null) === overlay.completionSource)) next.delete(id);
    // One disagreeing refresh after the save may have started before it; a second one is the truth
    // (e.g. another kiosk changed the row again).
    else if (overlay.saved && overlay.staleSnapshotId && overlay.staleSnapshotId !== data.snapshotId) next.delete(id);
    else if (overlay.saved && !overlay.staleSnapshotId) next.set(id, { ...overlay, staleSnapshotId: data.snapshotId });
  }
  return next.size === current.size && [...next].every(([key, value]) => current.get(key) === value) ? current : next;
}

type MountOverlay = ReadonlyMap<string, { resourceCd: string | null; palletNo?: number | null; siteKey: string; itemRevision: string }>;
type RowsInput = {
  queuedItems: readonly Item[]; completionOverlay: ReadonlyMap<string, CompletionOverlay>; mountOverlay: MountOverlay;
  applyArrival: (item: Item) => Item; arrivalOverlayIds: ReadonlySet<string>; siteKey: string | undefined; seibanOrder: readonly string[] | undefined;
  category: GrindingPlanningBoardCategory; plant: CompletionOverlay['plant']; scheduleSource: GrindingPlanningBoardScheduleSource;
  status: PlanningBoardStatus; isPlaceholderData: boolean; scopeReady: boolean | undefined;
};

// Built for a group only when an overlaid row is looked up, and kept while the group is the same array.
const rowsById = new WeakMap<readonly Item[], ReadonlyMap<string, Item>>();

function findRows(groups: SeibanGroups, ids: ReadonlySet<string>) {
  const found = new Map<string, Item>();
  if (ids.size) for (const rows of groups.values()) {
    let index = rowsById.get(rows);
    if (!index) rowsById.set(rows, index = new Map(rows.map(row => [row.itemId, row])));
    for (const id of ids) {
      const row = index.get(id);
      if (row) found.set(id, row);
    }
  }
  return found;
}

/** The rows to show. Only overlaid rows are looked at one by one; untouched seibans keep their group. */
export function useCompletionRows({ queuedItems, completionOverlay, mountOverlay, applyArrival, arrivalOverlayIds, siteKey, seibanOrder, category, plant,
  scheduleSource, status, isPlaceholderData, scopeReady }: RowsInput) {
  const queuedGroups = useSeibanGroups(queuedItems);
  const visible = (item: Item) => isPlaceholderData || status === 'all' ||
    (status === 'incomplete' && item.quantityWarning) || item.isCompleted === (status === 'complete');
  const answers = useGroupPass(queuedGroups, [status, isPlaceholderData], rows => {
    const shown = rows.filter(visible);
    return { shown: shown.length === rows.length ? rows : shown, unshown: shown.length === rows.length ? [] : rows.filter(row => !visible(row)) };
  });
  // An overlaid row keeps its identity while the overlays do not change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const applied = useMemo(() => new WeakMap<Item, Item>(), [completionOverlay, mountOverlay, applyArrival, siteKey]);
  const last = useRef<{ displayItems: Item[]; groups: SeibanGroups }>(undefined);
  const result = useMemo(() => {
    const apply = (item: Item): Item => {
      const mount = mountOverlay.get(item.itemId);
      if (mount?.siteKey === siteKey && mount?.itemRevision === item.itemRevision && !item.isCompleted) {
        item = { ...item, mountedResourceCd: mount.resourceCd, mountedPalletNo: mount.resourceCd ? mount.palletNo ?? null : null };
      }
      const overlay = completionOverlay.get(item.itemId);
      if (!overlay || overlay.siteKey !== siteKey) return item;
      const savedPiece = item.kind === 'piece' && overlay.saved;
      if (savedPiece && (item.pieceSetVersion ?? 0) >= (overlay.item.pieceSetVersion ?? 0)) {
        return overlay.clearMount && item.pieceSetVersion === overlay.item.pieceSetVersion && item.mountedResourceCd
          ? { ...item, mountedResourceCd: null, mountedPalletNo: null, countingStartedAt: null } : item;
      }
      if (item.completionSource === 'import' && !(savedPiece && (item.pieceSetVersion ?? 0) < (overlay.item.pieceSetVersion ?? 0))) return item;
      return { ...item, ...(overlay.clearMount ? { mountedResourceCd: null } : {}), ...(item.kind === 'piece' && overlay.item.ops?.length ? { completedOpNos: overlay.item.completedOpNos } : {}), ...(savedPiece ? { itemRevision: overlay.item.itemRevision, pieceSetVersion: overlay.item.pieceSetVersion } : {}), isCompleted: overlay.isCompleted, completionSource: overlay.completionSource };
    };
    const rowFor = (source: Item) => {
      let row = applied.get(source);
      if (!row) applied.set(source, row = apply(applyArrival(source)));
      return row;
    };
    const overlaid = findRows(queuedGroups, new Set([...completionOverlay.keys(), ...mountOverlay.keys(), ...arrivalOverlayIds]));
    const changes = new Map<Item, Item>();
    const unshown = new Set<Item>();
    for (const group of answers.values()) for (const row of group.unshown) unshown.add(row);
    for (const source of overlaid.values()) {
      const row = rowFor(source);
      if (row === source) continue;
      changes.set(source, row);
      unshown.delete(source);
      if (!visible(row)) unshown.add(row);
    }
    // Keep the row available for instant undo even after the filtered GET omits it.
    // While switching scheduleSource, require an exact source match until the new scope settles to avoid leaking out-of-scope rows.
    const extras: Item[] = [], hiddenExtras: Item[] = [];
    for (const [itemId, overlay] of completionOverlay) {
      if (overlay.plant !== plant) continue;
      const matchesSource = scheduleSource === 'both' || (isPlaceholderData || scopeReady === false
        ? overlay.scheduleSource === scheduleSource
        : seibanOrder?.includes(overlay.item.fseiban));
      if (overlay.item.kind === 'piece' || overlaid.has(itemId) || overlay.siteKey !== siteKey ||
        (category !== 'all' && overlay.category !== category) || !matchesSource) continue;
      const row = rowFor(overlay.item);
      if (visible(row)) extras.push(row);
      else if (row.isCompleted) hiddenExtras.push(row);
    }
    const replaced = replacePlanningBoardRows(queuedItems as Item[], changes);
    let displayItems = unshown.size ? replaced.filter(row => !unshown.has(row)) : replaced;
    if (extras.length) displayItems = displayItems.concat(extras);
    const hidden = [...unshown].filter(row => row.isCompleted);
    const hiddenCompletedItems = hidden.length ? inItemOrder(replaced, hidden).concat(hiddenExtras) : hiddenExtras;
    let groups = queuedGroups;
    if (displayItems !== queuedItems) {
      const touched = new Set([...changes.keys(), ...extras].map(planningBoardChunkKey));
      const next = new Map<string, readonly Item[]>();
      for (const [key, { shown }] of answers) if (shown.length) next.set(key, shown);
      for (const key of touched) {
        const rows = (queuedGroups.get(key) ?? []).map(row => changes.get(row) ?? row).filter(visible);
        rows.push(...extras.filter(row => planningBoardChunkKey(row) === key));
        if (rows.length) next.set(key, reuseGroup(last.current?.groups.get(key), rows));
        else next.delete(key);
      }
      groups = next;
      if (last.current && sameRows(last.current.displayItems, displayItems)) ({ displayItems, groups } = last.current);
      else grouped.set(displayItems, { parts: [groups] });
    }
    return { displayItems, groups, hiddenCompletedItems };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queuedItems, queuedGroups, answers, applied, arrivalOverlayIds, seibanOrder, category, plant, scheduleSource, status, isPlaceholderData, scopeReady]);
  useLayoutEffect(() => { last.current = result; }, [result]);
  return { displayItems: result.displayItems, hiddenCompletedItems: useStableRows(result.hiddenCompletedItems), queuedGroups };
}

type BlockedInput = {
  queuedGroups: SeibanGroups; writePending: boolean; bulkReady: boolean; exclusiveItemIds: ReadonlySet<string>;
  completionPendingParentIds: ReadonlySet<string>; completionPendingItemIds: ReadonlySet<string>; mountPendingIds: ReadonlySet<string>;
  localOperationEnabled: boolean; hasPendingItem: (item: Item) => boolean;
};

export function useBlockedCompletionIds({ queuedGroups, writePending, bulkReady, exclusiveItemIds, completionPendingParentIds,
  completionPendingItemIds, mountPendingIds, localOperationEnabled, hasPendingItem }: BlockedInput) {
  const pieces = useGroupPass(queuedGroups, [], rows => {
    const all: Item[] = [], incomplete: Item[] = [], parents = new Map<string, Item[]>();
    for (const item of rows) {
      if (item.kind !== 'piece') continue;
      all.push(item);
      if (!item.pieceId || item.pieceSetVersion == null || !item.parentItemId) incomplete.push(item);
      else if (parents.has(item.parentItemId)) parents.get(item.parentItemId)!.push(item);
      else parents.set(item.parentItemId, [item]);
    }
    return { all, incomplete, parents };
  });
  const ids = useMemo(() => {
    const groups = [...pieces.values()].filter(group => group.all.length);
    if (!groups.length && !mountPendingIds.size && !exclusiveItemIds.size) return { disabledCompletionItemIds: completionPendingItemIds, completionBlockedItemIds: completionPendingItemIds };
    const disabledIds = new Set([...completionPendingItemIds, ...mountPendingIds, ...exclusiveItemIds]);
    // A sibling's completion still being saved does not block completing this piece; the write queue orders them.
    const queueableIds = new Set<string>();
    for (const group of groups) {
      for (const item of writePending || !bulkReady ? group.all : group.incomplete) disabledIds.add(item.itemId);
      if (writePending || !bulkReady) continue;
      for (const parentId of completionPendingParentIds) for (const item of group.parents.get(parentId) ?? []) {
        disabledIds.add(item.itemId);
        if (!localOperationEnabled && !completionPendingItemIds.has(item.itemId) && !mountPendingIds.has(item.itemId) && !hasPendingItem(item)) queueableIds.add(item.itemId);
      }
    }
    return { disabledCompletionItemIds: disabledIds, completionBlockedItemIds: queueableIds.size ? new Set([...disabledIds].filter((id) => !queueableIds.has(id))) : disabledIds };
  }, [pieces, writePending, exclusiveItemIds, bulkReady, completionPendingParentIds, completionPendingItemIds, mountPendingIds, localOperationEnabled, hasPendingItem]);
  // A change in a row that is not a piece gives equal sets; new ones would draw every bar again.
  return { disabledCompletionItemIds: useStableIds(ids.disabledCompletionItemIds), completionBlockedItemIds: useStableIds(ids.completionBlockedItemIds) };
}

export function usePlanningBoardCompletion({ data, boardQuery, category, plant, scheduleSource = 'both', queuedItems, applyArrival, arrivalOverlayIds, status, interactionLocked, bulkReady, writePending,
  localBase, runItemWrite, hasPendingItem, exclusiveItemIds, currentItemsRef, completePiece, completePieceOp, saveMount, notify, onCompleted, onIncomplete }: Options) {
  const { gate, localOperationEnabled, outbox, snapshot, enabled } = usePlanningBoardOffline();
  const latestDataRef = useRef(data);
  useLayoutEffect(() => { latestDataRef.current = data; }, [data]);
  useLayoutEffect(() => { if (enabled && snapshot.recoveredUntil !== null) { setCompletionOverlay(new Map()); setCompletionPendingParentIds(new Set()); setCompletionPendingItemIds(new Set()); } }, [enabled, snapshot.recoveredUntil]);
  const queryClient = useQueryClient();
  const refreshCompleted = useLatestCallback((item: GrindingPlanningBoardItem, action: 'add' | 'remove' | 'refresh', refetchShelf = true) => {
    // An answer already on its way was built before this save and would replace the row, so read again then.
    const refetch = refetchShelf || queryClient.isFetching({ queryKey: planningBoardShelfCompletedKey }) > 0;
    if (action !== 'refresh') {
      queryClient.setQueriesData<GrindingPlanningBoardResponse>({ queryKey: planningBoardShelfCompletedKey }, old => {
        const itemCategory = planningBoardItemCategory(old?.resourceCategories, item);
        if (!old?.seibanOrder?.includes(item.fseiban) || (itemCategory && ['grinding', 'cutting'].includes(old.category) && old.category !== itemCategory)) return old;
        const items = old.items.filter(candidate => candidate.itemId !== item.itemId);
        if (action === 'add') items.push({ ...item, isCompleted: true, completionSource: 'manual' });
        return { ...old, items };
      });
    }
    // Invalidation leaves a first read running, because it has no data yet. Stop it before asking again.
    const first = [planningBoardShelfCompletedKey, planningBoardChainCompletedKey].flatMap(queryKey =>
      queryClient.getQueryCache().findAll({ queryKey, fetchStatus: 'fetching', predicate: query => query.state.data === undefined }));
    if (first.length) {
      const filters = { predicate: (query: typeof first[number]) => first.includes(query) };
      void queryClient.cancelQueries(filters).then(() => queryClient.refetchQueries({ ...filters, type: 'active' }));
    }
    void queryClient.invalidateQueries({ queryKey: planningBoardShelfCompletedKey, ...(!refetch && { refetchType: 'none' as const }) });
    void queryClient.invalidateQueries({ queryKey: planningBoardChainCompletedKey });
  });
  const subscribeCompletion = outbox?.subscribeCompletion;
  useLayoutEffect(() => {
    // The reply holds the row, and completions come in quick succession: leave the whole list to its periodic read.
    if (localOperationEnabled) return subscribeCompletion?.((item, intent) =>
      refreshCompleted(item, intent === 'incomplete' ? 'remove' : item.isCompleted ? 'add' : 'refresh', false));
  }, [localOperationEnabled, subscribeCompletion, refreshCompleted]);
  const { mutateAsync: setCompletionAsync } = useSetKioskProductionScheduleRowCompletion();
  const [completionOverlay, setCompletionOverlay] = useState<ReadonlyMap<string, CompletionOverlay>>(new Map());
  const completionOverlayRef = useRef(completionOverlay);
  completionOverlayRef.current = completionOverlay;
  const writePendingRef = useRef(writePending);
  writePendingRef.current = writePending;
  const bulkReadyRef = useRef(bulkReady);
  bulkReadyRef.current = bulkReady;
  const completionPendingRef = useRef(new Set<string>());
  const pendingPieceParentsRef = useRef(new Map<string, number>());
  const undoRef = useRef<{ before: GrindingPlanningBoardItem; operationId: string }[]>([]);
  const [completionPendingParentIds, setCompletionPendingParentIds] = useState<ReadonlySet<string>>(new Set());
  const [completionPendingItemIds, setCompletionPendingItemIds] = useState<ReadonlySet<string>>(new Set());
  const mountPending = useRef(new Set<string>());
  const [mountPendingIds, setMountPendingIds] = useState<ReadonlySet<string>>(new Set());
  const [mountOverlay, setMountOverlay] = useState<ReadonlyMap<string, {
    resourceCd: string | null; palletNo?: number | null; siteKey: string; itemRevision: string; savedAt?: string;
  }>>(new Map());
  useEffect(() => {
    if (!data || boardQuery.isPlaceholderData) return;
    setMountOverlay((current) => {
      const next = new Map(current);
      for (const [id, mount] of current) {
        if (mount.siteKey !== data.siteKey || mount.savedAt !== undefined && mount.savedAt !== data.snapshotId) next.delete(id);
      }
      return next.size === current.size ? current : next;
    });
  }, [data, boardQuery.isPlaceholderData]);
  const saveMountState = useLatestCallback(async (item: GrindingPlanningBoardItem, resourceCd: string, decide: (mountedResourceCd: string | null | undefined) => { mountedResourceCd: string | null; palletNo?: number } | null) => {
    if (!gate.attemptLocal()) return;
    const data = latestDataRef.current;
    const current = currentItemsRef.current.find((candidate) => candidate.itemId === item.itemId);
    if (!saveMount || !data || !current || !planningBoardCanMount(category, data.resourceCategories, current) || current.effectiveResourceCd !== resourceCd ||
      current.isCompleted || current.standardHoursMissing || interactionLocked || !bulkReadyRef.current || writePendingRef.current ||
      completionPendingRef.current.has(item.itemId) || mountPending.current.has(item.itemId)) return;

    const generation = gate.generation();
    const next = decide(current.mountedResourceCd);
    if (!next) return;
    const { mountedResourceCd, palletNo } = next;
    const previousMount = mountOverlay.get(item.itemId);
    mountPending.current.add(item.itemId);
    setMountPendingIds(new Set(mountPending.current));
    let saved = false;
    try {
      if (localOperationEnabled) {
        if (!outbox || !localBase || !data.laneRevisions?.[resourceCd]) return;
        await outbox.enqueue({ ...localBase, targetIds: [item.itemId], operationType: 'overrides', payload: {
          sourceRevision: data.sourceRevision, dueSource: localBase.dueSource as 'excel' | 'scaw', laneCategory: category,
          laneRevisions: { [resourceCd]: data.laneRevisions[resourceCd] },
          items: [{ itemId: item.itemId, itemRevision: current.itemRevision, overrideVersion: current.version,
            expectedMountedResourceCd: current.mountedResourceCd ?? null, mountedResourceCd, mountedPalletNo: palletNo ?? null }]
        } });
        return;
      }
      const pending = { resourceCd: mountedResourceCd, palletNo: palletNo ?? null, siteKey: data.siteKey, itemRevision: current.itemRevision };
      setMountOverlay((previous) => new Map(previous).set(item.itemId, pending));
      const optimistic = await runItemWrite(current, async ({ sourceRevision, item: latestItem }) => {
        const target = latestItem(current);
        if (target.isCompleted || target.effectiveResourceCd !== resourceCd) throw new Error('Mount target changed');
        const overlay = { ...pending, itemRevision: target.itemRevision };
        setMountOverlay((previous) => new Map(previous).set(item.itemId, overlay));
        await saveMount({ sourceRevision, items: [{ itemId: target.itemId, itemRevision: target.itemRevision, overrideVersion: target.version, mountedResourceCd,
          expectedMountedResourceCd: current.mountedResourceCd ?? null,
          ...(palletNo !== undefined ? { mountedPalletNo: palletNo } : {}) }] });
        return overlay;
      }, { affectsLoad: false, wait: true });
      if (generation !== gate.generation()) return;
      saved = true;
      setMountOverlay((previous) => new Map(previous).set(item.itemId, { ...optimistic, savedAt: latestDataRef.current?.snapshotId ?? data.snapshotId }));
    } catch (error) {
      if (generation !== gate.generation()) return;
      if (!(error instanceof PieceOperationBlockedError) || error.failure) {
        notify(planningBoardWriteErrorMessage(error, '取り付け状態を保存できませんでした。時間をおいて再試行してください。'), 'error');
      }
    } finally {
      mountPending.current.delete(item.itemId);
      setMountPendingIds(new Set(mountPending.current));
      setMountOverlay((previous) => {
        const next = new Map(previous);
        if (generation !== gate.generation()) next.delete(item.itemId);
        else if (!saved && previousMount && previousMount.savedAt === latestDataRef.current?.snapshotId) next.set(item.itemId, previousMount);
        else if (!saved) next.delete(item.itemId);
        return next;
      });
    }
  });
  const toggleMount = useLatestCallback((item: GrindingPlanningBoardItem, resourceCd: string) =>
    saveMountState(item, resourceCd, (mounted) => ({ mountedResourceCd: mounted === resourceCd ? null : resourceCd })));
  const setMountPallet = useLatestCallback((item: GrindingPlanningBoardItem, resourceCd: string, palletNo: number) =>
    saveMountState(item, resourceCd, (mounted) => mounted === resourceCd ? { mountedResourceCd: resourceCd, palletNo } : null));
  const mountActions = useMemo<PlanningBoardMountActions>(() => ({ toggle: toggleMount, setPallet: setMountPallet }), [toggleMount, setMountPallet]);
  useEffect(() => {
    if (!data || boardQuery.isPlaceholderData) return;
    setCompletionOverlay((current) => settledCompletionOverlay(current, data, pendingPieceParentsRef.current, completionPendingItemIds));
  }, [data, boardQuery.isPlaceholderData, completionPendingItemIds]);
  const toggleCompletion = useLatestCallback(async (item: GrindingPlanningBoardItem, intent: 'complete' | 'incomplete', opNo?: number) => {
    if (!gate.attemptLocal()) return;
    const data = latestDataRef.current;
    const generation = gate.generation();
    const localUndo = localOperationEnabled && intent === 'incomplete';
    const currentItem = localUndo ? item : currentItemsRef.current.find((candidate) => candidate.itemId === item.itemId) ?? item;
    if (opNo != null && (currentItem.kind !== 'piece' || !completePieceOp || !currentItem.ops?.some((op) => op.opNo === opNo))) return;
    const parentId = currentItem.kind === 'piece' ? currentItem.parentItemId : undefined;
    if (currentItem.kind !== 'piece' && writePendingRef.current && !completionPendingRef.current.has(item.itemId) && !mountPending.current.has(item.itemId))
      return notify('完了状態を保存できませんでした。時間をおいて再試行してください。', 'error');
    if (currentItem.standardHoursMissing || interactionLocked || writePendingRef.current || (localOperationEnabled && hasPendingItem(currentItem)) || (currentItem.kind === 'piece' && (!bulkReadyRef.current ||
      !currentItem.pieceId || currentItem.pieceSetVersion == null || !parentId)) || !data || currentItem.completionSource === 'import' ||
      completionPendingRef.current.has(item.itemId) || mountPending.current.has(item.itemId) || (localOperationEnabled && parentId && pendingPieceParentsRef.current.has(parentId))) return;
    const previousOverlay = completionOverlayRef.current.get(item.itemId);
    if (parentId) {
      const count = pendingPieceParentsRef.current.get(parentId) ?? 0;
      pendingPieceParentsRef.current.set(parentId, count + 1);
      if (!count) setCompletionPendingParentIds(new Set(pendingPieceParentsRef.current.keys()));
    }
    completionPendingRef.current.add(item.itemId);
    setCompletionPendingItemIds(new Set(completionPendingRef.current));
    const showPending = (currentItem: GrindingPlanningBoardItem) => {
      let completedOpNos = currentItem.completedOpNos;
      if (currentItem.ops?.length) {
        if (opNo == null) completedOpNos = intent === 'complete' ? currentItem.ops.map((op) => op.opNo) : [];
        else completedOpNos = intent === 'complete' ? [...new Set([...(completedOpNos ?? []), opNo])]
          : (completedOpNos ?? []).filter((value) => value !== opNo);
      }
      const optimisticCompleted = opNo == null ? intent === 'complete' : currentItem.ops!.every((op) => completedOpNos!.includes(op.opNo));
      setCompletionOverlay((current) => new Map(current).set(item.itemId, {
        isCompleted: optimisticCompleted, completionSource: optimisticCompleted ? 'manual' : null,
        clearMount: optimisticCompleted || currentItem.isCompleted || previousOverlay?.clearMount,
        item: { ...currentItem, ...(currentItem.ops?.length ? { completedOpNos } : {}) }, siteKey: data.siteKey,
        category: planningBoardItemCategory(data.resourceCategories, item) ?? category,
        plant, scheduleSource, snapshotId: data.snapshotId
      }));
    };
    // A completion cancelled in the queue was never sent, so it is not reported as an error.
    let sent = localOperationEnabled;
    try {
      if (localOperationEnabled) {
        if (!outbox || !localBase) return;
        const base = { ...localBase, targetIds: [item.itemId] };
        const undo = localUndo ? undoRef.current.find(entry => entry.before.itemId === item.itemId && sameVersion(entry.before, item)) : undefined;
        let target = currentItem;
        if (undo) {
          const saved = outbox.savedCompletion(item, undo.operationId);
          const pending = !saved && outbox.operations.find(op => (op.originalOperationId ?? op.operationId) === undo.operationId);
          if (saved) target = saved;
          else if (pending && pending.operationType === 'completion') {
            target = { ...item, itemRevision: pending.payload.itemRevision, version: pending.payload.overrideVersion };
          } else if (pending && (pending.operationType === 'piece/completion' || pending.operationType === 'piece/op-completion')) {
            target = { ...item, itemRevision: pending.payload.itemRevision, pieceSetVersion: pending.payload.expectedPieceSetVersion };
          }
        } else if (localUndo) target = outbox.savedCompletion(item) ?? item;
        const dueSource = localBase.dueSource as 'excel' | 'scaw';
        let operationId: string;
        if (currentItem.kind === 'piece') {
          const payload = { omitLaneRevisions: true, parentItemId: parentId!, fhincd: currentItem.fhincd, pieceId: currentItem.pieceId!,
            intent, itemId: item.itemId, itemRevision: target.itemRevision, expectedPieceSetVersion: target.pieceSetVersion!, dueSource };
          operationId = await outbox.enqueue(opNo == null ? { ...base, operationType: 'piece/completion', payload }
            : { ...base, operationType: 'piece/op-completion', payload: { ...payload, opNo } });
        } else {
          operationId = await outbox.enqueue({ ...base, operationType: 'completion', payload: {
            omitLaneRevisions: true, rowId: currentItem.sourceRowId, itemId: item.itemId, itemRevision: target.itemRevision,
            overrideVersion: target.version, expectedCompleted: undo ? true : currentItem.isCompleted, intent, dueSource
          } });
        }
        undoRef.current = undoRef.current.filter(entry => entry.before.itemId !== item.itemId);
        if (intent === 'complete') {
          undoRef.current.unshift({ before: currentItem, operationId });
          if (undoRef.current.length > RECENT_COMPLETIONS) undoRef.current.pop();
          if (currentItem.kind === 'piece') onCompleted(currentItem, opNo);
          else onCompleted({ ...currentItem, isCompleted: true, mountedResourceCd: null });
        } else onIncomplete();
        return;
      }
      // Earlier saves may take seconds; show the result before this write reaches the front of the queue.
      showPending(currentItem);
      let savedItem = currentItem;
      if (currentItem.kind === 'piece' && currentItem.pieceId && currentItem.pieceSetVersion != null) {
        const response = await runItemWrite(currentItem, ({ item: latestItem }) => {
          sent = true;
          const target = latestItem(currentItem);
          if (opNo != null && !target.ops?.some((op) => op.opNo === opNo)) throw new Error('Completion target changed');
          showPending(target);
          const payload = { pieceId: target.pieceId!, intent, laneCategory: category,
            ...(target.itemId.startsWith('pieceops:') ? { itemId: target.itemId } : {}),
            expectedPieceSetVersion: target.pieceSetVersion!, itemRevision: target.itemRevision };
          return opNo != null && completePieceOp ? completePieceOp({ ...payload, opNo }) : completePiece(payload);
        }, {
          pieceCompletion: true, refreshLanes: true, wait: true,
          pieceSet: (saved) => ({ ...saved, parentItemId: parentId! }),
          refreshOnFailure: (error) => isAxiosError(error) && error.response?.status === 403
        });
        if (generation !== gate.generation()) return;
        savedItem = response.pieces.find((candidate) => candidate.itemId === item.itemId) ?? currentItem;
        const savedPieces = new Map(response.pieces.map((piece) => [piece.itemId, piece]));
        currentItemsRef.current = currentItemsRef.current.map((candidate) => savedPieces.get(candidate.itemId) ?? candidate);
        const pending = new Set(completionPendingRef.current);
        setCompletionOverlay((current) => {
          const next = new Map(current);
          for (const piece of response.pieces) {
            if (piece.itemId !== item.itemId && pending.has(piece.itemId)) continue;
            next.set(piece.itemId, {
              item: piece, isCompleted: piece.isCompleted, completionSource: piece.completionSource,
              clearMount: piece.isCompleted || (piece.itemId === currentItem.itemId && (currentItem.isCompleted || previousOverlay?.clearMount)),
              siteKey: data.siteKey, category: planningBoardItemCategory(data.resourceCategories, piece) ?? category,
              plant, scheduleSource, snapshotId: data.snapshotId, saved: true
            });
          }
          return next;
        });
      } else await runItemWrite(currentItem, ({ item: latestItem }) => {
        const target = latestItem(currentItem);
        showPending(target);
        return setCompletionAsync({ rowId: target.sourceRowId, intent, laneCategory: category });
      }, { recover: () => false, refreshLanes: true, wait: true, rowCompletion: true });
      if (generation !== gate.generation()) return;
      setCompletionOverlay((current) => {
        const overlay = current.get(item.itemId);
        return overlay ? new Map(current).set(item.itemId, { ...overlay, item: savedItem, saved: true }) : current;
      });
      refreshCompleted(savedItem, intent === 'complete' && (item.kind === 'piece' ? savedItem.isCompleted : opNo == null) ? 'add' : 'refresh');
      if (opNo == null ? intent === 'complete' : savedItem.isCompleted) onCompleted(savedItem, opNo);
      else if (intent === 'incomplete') onIncomplete();
    } catch (error) {
      if (generation !== gate.generation()) return;
      if (error instanceof PlanningBoardOutboxPreconditionError) {
        notify(error.message, 'error');
        return;
      }
      if (sent && currentItem.kind === 'piece' && !(error instanceof PieceOperationBlockedError)) reportSessakuPieceError(intent === 'complete' ? 'complete' : 'uncomplete', currentItem, error);
      setCompletionOverlay((current) => {
        const next = new Map(current);
        if (opNo != null && previousOverlay) next.set(item.itemId, previousOverlay);
        else next.delete(item.itemId);
        return next;
      });
      if (!(error instanceof PieceOperationBlockedError) || error.failure) {
        notify(planningBoardWriteErrorMessage(error, '完了状態を保存できませんでした。時間をおいて再試行してください。'), 'error');
      }
    } finally {
      completionPendingRef.current.delete(item.itemId);
      const active = generation === gate.generation();
      if (parentId) {
        const remaining = pendingPieceParentsRef.current.get(parentId)! - 1;
        if (remaining) pendingPieceParentsRef.current.set(parentId, remaining);
        else {
          pendingPieceParentsRef.current.delete(parentId);
          if (active) setCompletionPendingParentIds(new Set(pendingPieceParentsRef.current.keys()));
        }
      }
      if (active) setCompletionPendingItemIds(new Set(completionPendingRef.current));
    }
  });
  const clearPieceCompletion = useLatestCallback((parentItemId: string) => {
    setCompletionOverlay((current) => new Map([...current].filter(([, overlay]) =>
      overlay.item.itemId !== parentItemId && (overlay.item.kind !== 'piece' || overlay.item.parentItemId !== parentItemId))));
  });
  const seibanOrder = usePlanningBoardQueryData(scheduleSource === 'both' ? undefined : data?.seibanOrder);
  const { displayItems, hiddenCompletedItems, queuedGroups } = useCompletionRows({ queuedItems, completionOverlay, mountOverlay, applyArrival, arrivalOverlayIds,
    siteKey: data?.siteKey, seibanOrder, category, plant, scheduleSource, status, isPlaceholderData: boardQuery.isPlaceholderData, scopeReady: boardQuery.scopeReady });
  const { disabledCompletionItemIds, completionBlockedItemIds } = useBlockedCompletionIds({ queuedGroups, writePending, bulkReady, exclusiveItemIds,
    completionPendingParentIds, completionPendingItemIds, mountPendingIds, localOperationEnabled, hasPendingItem });
  return { displayItems, hiddenCompletedItems, completionBlockedItemIds, completionOverlay, completionPendingRef, completionPendingParentIds, completionPendingItemIds: disabledCompletionItemIds, toggleCompletion, mountActions, clearPieceCompletion };
}
