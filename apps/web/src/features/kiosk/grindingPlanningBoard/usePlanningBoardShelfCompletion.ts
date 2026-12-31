import { GRINDING_PLANNING_BOARD_BLINK_DISMISS_ITEM_LIMIT } from '@raspi-system/shared-types';
import { focusManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { dismissKioskGrindingPlanningBoardMountBlinks, getKioskGrindingPlanningBoardSnapshot } from '../../../api/domains/production-schedule/grinding-planning-board';
import { productionScheduleQueryKeys } from '../../../api/queryKeys/productionSchedule';
import { LEADER_BOARD_SCHEDULE_REFETCH_MS } from '../leaderOrderBoard/performance/leaderBoardRefetchPolicy';

import { useLatestCallback } from './gantt/useLatestCallback';
import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { dragDeferredInterval } from './offline/planningBoardOfflineQueries';
import { planningBoardRefreshSlot } from './offline/planningBoardRefreshPhase';
import { useSeibanGroups, useStableRows } from './planningBoardSeibanGroups';
import { planningBoardCompletedQueryParams, planningBoardShelfCompletedKey } from './usePlanningBoardChainItems';
import { internPlanningBoard, sharePlanningBoard } from './usePlanningBoardQueryData';

import type { KioskGrindingPlanningBoardQuery } from '../../../api/domains/production-schedule/grinding-planning-board';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

export type PlanningBoardShelfCompletion = {
  items: readonly GrindingPlanningBoardItem[];
  onToggle: (item: GrindingPlanningBoardItem) => void;
  /** Completes unfinished items without placing them on the gantt. */
  onComplete?: (items: readonly GrindingPlanningBoardItem[]) => Promise<void>;
  pendingIds: ReadonlySet<string>;
  disabled: boolean;
  refresh: () => void;
  beacons?: { ids: ReadonlySet<string>; promoted?: readonly string[]; dismiss: (id: string) => void; dismissAll: () => void };
};

const MAX_FSEIBANS_QUERY_LENGTH = 4000;
const PROMOTED_LIMIT = 512;
const NO_ITEMS: readonly GrindingPlanningBoardItem[] = [];
const NO_SEIBANS: string[] = [];
const NO_IDS: ReadonlySet<string> = new Set();

function readPromoted(key: string): readonly string[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(key) ?? 'null');
    if (Array.isArray(saved)) return saved.filter((id): id is string => typeof id === 'string').slice(0, PROMOTED_LIMIT);
  } catch { /* Device storage is optional. */ }
  return [];
}

export const PlanningBoardShelfCompletionContext = createContext<PlanningBoardShelfCompletion>({
  items: NO_ITEMS, onToggle: () => undefined, pendingIds: NO_IDS, disabled: true, refresh: () => undefined
});

/** Hold the previous selection while the board is still loading. */
function useReadySeibans(scope: string, items: readonly GrindingPlanningBoardItem[], ready: boolean) {
  const [held, setHeld] = useState<{ scope: string; seibans: string[] }>();
  const groups = useSeibanGroups(items);
  // A named group's key is its seiban; a row without one is a group of its own.
  const shown = useMemo(() => [...groups].flatMap(([key, rows]) => rows[0]!.fseiban ? [key] : []).sort(), [groups]);
  if (ready && (held?.scope !== scope || held.seibans.join() !== shown.join())) setHeld({ scope, seibans: shown });
  return held?.scope === scope ? held.seibans : undefined;
}

async function readShelfCompleted(params: KioskGrindingPlanningBoardQuery, seibans: string[]) {
  if (params.category !== 'cutting') {
    return getKioskGrindingPlanningBoardSnapshot(planningBoardCompletedQueryParams(params,
      seibans.join().length > MAX_FSEIBANS_QUERY_LENGTH ? [] : seibans));
  }
  const batches: string[][] = [[]];
  let batch = batches[0]!;
  let length = 0;
  for (const seiban of seibans) {
    if (length + seiban.length > MAX_FSEIBANS_QUERY_LENGTH) {
      batch = [];
      batches.push(batch);
      length = 0;
    }
    batch.push(seiban);
    length += seiban.length + 1;
  }
  const [first, ...rest] = await Promise.all([
    getKioskGrindingPlanningBoardSnapshot({ ...planningBoardCompletedQueryParams(params, batches[0]!), includeMountedSeibans: true }),
    ...batches.slice(1).map(fseibans => getKioskGrindingPlanningBoardSnapshot(planningBoardCompletedQueryParams(params, fseibans)))
  ]);
  if (!rest.length) return first;
  const items = new Map(rest.flatMap(page => page.items).map(item => [item.itemId, item]));
  for (const item of first.items) items.set(item.itemId, item);
  const seibanOrder = [...new Set([first, ...rest].flatMap(page => page.seibanOrder))];
  return { ...first, items: [...items.values()], seibanOrder };
}

function blinkEvent(item: GrindingPlanningBoardItem) {
  return JSON.stringify([item.sourceRowId, item.itemId, item.completionBlinkCreatedAt ?? item.completedAt ?? null]);
}

export function usePlanningBoardShelfCompletion(params: KioskGrindingPlanningBoardQuery, displayItems: readonly GrindingPlanningBoardItem[],
  hiddenCompletedItems: readonly GrindingPlanningBoardItem[],
  toggleCompletion: (item: GrindingPlanningBoardItem, intent: 'complete' | 'incomplete') => Promise<void>,
  pendingIds: ReadonlySet<string>, disabled: boolean, displayReady: boolean): PlanningBoardShelfCompletion {
  const client = useQueryClient();
  const { gate, frozen, localOperationEnabled, enabled: offlineEnabled, refreshRead } = usePlanningBoardOffline();
  const enabled = params.completionFilter === 'incomplete';
  const cutting = params.category === 'cutting';
  const scope = JSON.stringify(planningBoardCompletedQueryParams(params, []));
  const promotedKey = `kiosk.planning-board.shelf-promoted:${params.category}`;
  const [stored, setStored] = useState(() => ({ key: promotedKey, promoted: readPromoted(promotedKey) }));
  if (stored.key !== promotedKey) setStored({ key: promotedKey, promoted: readPromoted(promotedKey) });
  const { promoted } = stored;
  const readySeibans = useReadySeibans(scope, displayItems, displayReady && enabled);
  const seibans = readySeibans ?? NO_SEIBANS;
  const canRead = enabled && readySeibans !== undefined && (cutting || seibans.length > 0) && (!cutting || !frozen);
  const { query, refresh } = useShelfQuery(params, scope, seibans, canRead);
  const queried = query.data?.items;
  // The placeholder answered for the seibans shown before, so it can miss a new one.
  const unanswered = enabled && (queried === undefined || query.isPlaceholderData);
  const last = useRef<{ scope: string; items: readonly GrindingPlanningBoardItem[] } | undefined>(undefined);
  // An unfinished row matters only when a later source has the same id.
  const picked = useMemo(() => {
    const shelved = enabled ? queried ?? NO_ITEMS : NO_ITEMS;
    const held = unanswered && last.current?.scope === scope ? last.current.items : NO_ITEMS;
    const laterIds = new Set<string>();
    for (const source of [hiddenCompletedItems, shelved, held]) for (const item of source) laterIds.add(item.itemId);
    return displayItems.filter(item => item.isCompleted || laterIds.has(item.itemId));
  }, [displayItems, hiddenCompletedItems, queried, enabled, unanswered, scope]);
  const candidates = useStableRows(picked);
  const merged = useMemo(() => {
    const shelved = enabled ? queried ?? NO_ITEMS : NO_ITEMS;
    const held = unanswered && last.current?.scope === scope ? last.current.items : NO_ITEMS;
    const merged = new Map<string, GrindingPlanningBoardItem>();
    for (const source of [candidates, hiddenCompletedItems, shelved]) {
      for (const item of source) {
        const previous = merged.get(item.itemId);
        if (!previous) merged.set(item.itemId, item);
        else if (previous.isCompleted && item.isCompleted) {
          const fromShelf = cutting && source === queried;
          if (fromShelf && previous.sourceRowId !== item.sourceRowId) {
            merged.set(item.itemId, item);
            continue;
          }
          const completedAt = fromShelf && item.completedAt !== undefined ? item.completedAt : previous.completedAt ?? item.completedAt;
          const completionBlinking = fromShelf ? item.completionBlinking : previous.completionBlinking;
          const completionBlinkCreatedAt = fromShelf ? item.completionBlinkCreatedAt : previous.completionBlinkCreatedAt;
          if (completedAt !== previous.completedAt || completionBlinking !== previous.completionBlinking || completionBlinkCreatedAt !== previous.completionBlinkCreatedAt) {
            merged.set(item.itemId, { ...previous, completedAt, completionBlinking, completionBlinkCreatedAt });
          }
        }
      }
    }
    // A board refresh can drop a completed row before the shelf read for these seibans arrives.
    for (const item of held) if (!merged.has(item.itemId)) merged.set(item.itemId, item);
    return [...merged.values()].filter(item => item.isCompleted);
  }, [candidates, hiddenCompletedItems, queried, enabled, unanswered, scope, cutting]);
  const items = useStableRows(merged);
  // After a scope change the board still shows the old rows until it is ready.
  useLayoutEffect(() => { if (displayReady) last.current = { scope, items }; }, [scope, items, displayReady]);
  const blinking = useMemo(() => cutting ? items.filter(item => item.completionBlinking) : NO_ITEMS, [items, cutting]);
  const previousBlinks = useRef<ReadonlySet<string>>(NO_IDS);
  useEffect(() => {
    if (!displayReady) return;
    const fresh = blinking.filter(item => !previousBlinks.current.has(blinkEvent(item))).map(item => item.itemId).reverse();
    previousBlinks.current = new Set(blinking.map(blinkEvent));
    if (fresh.length) {
      const moved = new Set(fresh);
      setStored(current => ({ ...current, promoted: [...fresh, ...current.promoted.filter(id => !moved.has(id))].slice(0, PROMOTED_LIMIT) }));
    }
  }, [blinking, displayReady]);
  useEffect(() => {
    try { window.localStorage.setItem(promotedKey, JSON.stringify(promoted)); }
    catch { /* Keep the order in memory when storage is unavailable. */ }
  }, [promoted, promotedKey]);

  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(NO_IDS);
  const blinkEvents = useMemo(() => new Set(blinking.map(blinkEvent)), [blinking]);
  useEffect(() => {
    if (!cutting || !displayReady || query.isPlaceholderData || (enabled && !query.isSuccess)) return;
    setDismissed(current => {
      const next = new Set([...current].filter(event => blinkEvents.has(event)));
      return next.size === current.size ? current : next;
    });
  }, [blinkEvents, cutting, displayReady, enabled, query.isPlaceholderData, query.isSuccess]);
  const visibleBlinks = useMemo(() => blinking.filter(item => !dismissed.has(blinkEvent(item))), [blinking, dismissed]);
  const ids = useMemo(() => new Set(visibleBlinks.map(item => item.itemId)), [visibleBlinks]);
  const dismiss = useLatestCallback((id?: string) => {
    const selected = id === undefined ? visibleBlinks : visibleBlinks.filter(item => item.itemId === id);
    if (!selected.length || !gate.attemptLocal()) return;
    setDismissed(current => new Set([...current, ...selected.map(blinkEvent)]));
    void (async () => {
      for (let offset = 0; offset < selected.length; offset += GRINDING_PLANNING_BOARD_BLINK_DISMISS_ITEM_LIMIT) {
        const batch = selected.slice(offset, offset + GRINDING_PLANNING_BOARD_BLINK_DISMISS_ITEM_LIMIT);
        try {
          await gate.run(() => dismissKioskGrindingPlanningBoardMountBlinks(batch.map(({ itemId, sourceRowId, completionBlinkCreatedAt }) => ({
            itemId, sourceRowId,
            ...(completionBlinkCreatedAt === undefined ? {} : { expectedCreatedAt: completionBlinkCreatedAt })
          }))));
        } catch {
          const failed = new Set(batch.map(blinkEvent));
          setDismissed(current => new Set([...current].filter(event => !failed.has(event))));
        }
      }
      void client.invalidateQueries({ queryKey: planningBoardShelfCompletedKey });
      if (!enabled) {
        if (offlineEnabled) void refreshRead('board').catch(() => undefined);
        else void client.invalidateQueries({
          queryKey: productionScheduleQueryKeys.grindingPlanningBoard({ ...params, view: 'resource', includePieces: true })
        });
      }
    })();
  });
  const onToggle = useLatestCallback((item: GrindingPlanningBoardItem) => { void toggleCompletion(item, 'incomplete'); });
  const complete = useLatestCallback((item: GrindingPlanningBoardItem) => toggleCompletion(item, 'complete'));
  const completing = useRef(new Map<string, { ids: Set<string>; done: Promise<void> }>());
  const onComplete = useLatestCallback(async (targets: readonly GrindingPlanningBoardItem[]) => {
    if (!localOperationEnabled) {
      await Promise.all(targets.map(complete));
      return;
    }
    for (const item of targets) {
      // Pieces of one parent save one at a time; a second request waits instead of being dropped.
      const key = item.parentItemId ?? item.itemId;
      const previous = completing.current.get(key);
      if (previous?.ids.has(item.itemId)) { await previous.done; continue; }
      const run = () => complete(item);
      const entry = { ids: new Set([...(previous?.ids ?? []), item.itemId]), done: previous ? previous.done.then(run, run) : run() };
      completing.current.set(key, entry);
      try { await entry.done; }
      finally { if (completing.current.get(key) === entry) completing.current.delete(key); }
    }
  });
  const dismissAll = useLatestCallback(() => dismiss());
  const beacons = useMemo(() => ({ ids, promoted, dismiss, dismissAll }), [ids, promoted, dismiss, dismissAll]);
  return useMemo(() => ({ items, onToggle, onComplete, pendingIds, disabled, refresh, beacons }),
    [items, onToggle, onComplete, pendingIds, disabled, refresh, beacons]);
}

function useShelfQuery(params: KioskGrindingPlanningBoardQuery, scope: string, seibans: string[], canRead: boolean) {
  const query = useQuery({
    queryKey: [...planningBoardShelfCompletedKey, scope, seibans],
    queryFn: async () => internPlanningBoard(await readShelfCompleted(params, seibans)),
    structuralSharing: sharePlanningBoard,
    enabled: canRead,
    placeholderData: (previous, previousQuery) => previousQuery?.queryKey[planningBoardShelfCompletedKey.length] === scope ? previous : undefined
  });
  const { refetch } = query;
  useEffect(() => {
    if (!canRead) return;
    return dragDeferredInterval(() => {
      if (focusManager.isFocused()) void refetch({ cancelRefetch: false });
    }, LEADER_BOARD_SCHEDULE_REFETCH_MS, false, { phaseSlot: planningBoardRefreshSlot('shelf') });
  }, [canRead, refetch]);
  const refresh = useCallback(() => { if (canRead) void refetch(); }, [canRead, refetch]);
  return { query, refresh };
}
