import { useQuery } from '@tanstack/react-query';
import { createContext, useCallback, useEffect, useMemo, useState } from 'react';

import { getKioskGrindingPlanningBoardSnapshot } from '../../../api/domains/production-schedule/grinding-planning-board';
import { LEADER_BOARD_SCHEDULE_REFETCH_MS } from '../leaderOrderBoard/performance/leaderBoardRefetchPolicy';

import { planningBoardCompletedQueryParams, planningBoardShelfCompletedKey } from './usePlanningBoardChainItems';

import type { KioskGrindingPlanningBoardQuery } from '../../../api/domains/production-schedule/grinding-planning-board';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

export type PlanningBoardShelfCompletion = {
  items: readonly GrindingPlanningBoardItem[];
  onToggle: (item: GrindingPlanningBoardItem) => void;
  /** Completes unfinished items one after another, without placing them on the gantt. */
  onComplete?: (items: readonly GrindingPlanningBoardItem[]) => Promise<void>;
  pendingIds: ReadonlySet<string>;
  disabled: boolean;
  refresh: () => void;
  beacons?: { ids: ReadonlySet<string>; promoted?: readonly string[]; dismiss: (id: string) => void; dismissAll: () => void };
};

// The API rejects a longer list; past it, ask for every seiban instead.
const MAX_FSEIBANS_QUERY_LENGTH = 4000;
const NO_ITEMS: readonly GrindingPlanningBoardItem[] = [];
const NO_SEIBANS: string[] = [];
const NO_IDS: ReadonlySet<string> = new Set();
const MOUNT_HISTORY_LIMIT = 512;
type MountHistory = Map<string, { seiban: string; blinking: boolean }>;

function readMountHistory(key: string): MountHistory {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(key) ?? 'null');
    if (Array.isArray(saved)) {
      return new Map(saved.slice(-MOUNT_HISTORY_LIMIT).filter(entry => Array.isArray(entry)
        && typeof entry[0] === 'string' && typeof entry[1]?.seiban === 'string'
        && typeof entry[1]?.blinking === 'boolean'));
    }
  } catch { /* Device storage is optional. */ }
  return new Map();
}

function observeMounts(history: MountHistory, displayed: readonly GrindingPlanningBoardItem[], completed: readonly GrindingPlanningBoardItem[]): MountHistory {
  const next = new Map(history);
  let changed = false;
  for (const item of displayed) {
    if (item.isCompleted) continue;
    const previous = next.get(item.itemId);
    if (item.mountedResourceCd) {
      if (previous?.seiban === item.fseiban && previous.blinking === false) continue;
      next.delete(item.itemId);
      next.set(item.itemId, { seiban: item.fseiban, blinking: false });
      changed = true;
    } else if (next.delete(item.itemId)) changed = true;
  }
  for (const item of completed) {
    const previous = next.get(item.itemId);
    if (!previous || previous.blinking) continue;
    next.delete(item.itemId);
    next.set(item.itemId, { seiban: item.fseiban, blinking: true });
    changed = true;
  }
  return changed ? new Map([...next].slice(-MOUNT_HISTORY_LIMIT)) : history;
}

function readPromoted(key: string): string[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(key) ?? 'null');
    if (Array.isArray(saved)) return saved.filter((id): id is string => typeof id === 'string').slice(0, MOUNT_HISTORY_LIMIT);
  } catch { /* Device storage is optional. */ }
  return [];
}

/** Items that ever blinked, newest blink first: the shelf keeps them forward after the blink is dismissed. */
function promoteBlinking(promoted: readonly string[], previous: MountHistory, history: MountHistory): readonly string[] {
  const known = new Set(promoted);
  const fresh = [...history].filter(([id, entry]) => entry.blinking && (!known.has(id) || !previous.get(id)?.blinking))
    .map(([id]) => id).reverse();
  if (!fresh.length) return promoted;
  const moved = new Set(fresh);
  return [...fresh, ...promoted.filter(id => !moved.has(id))].slice(0, MOUNT_HISTORY_LIMIT);
}

export const PlanningBoardShelfCompletionContext = createContext<PlanningBoardShelfCompletion>({
  items: NO_ITEMS, onToggle: () => undefined, pendingIds: NO_IDS, disabled: true, refresh: () => undefined
});

/** The shown seibans, held while the list is still loading so that a half-loaded list never starts its own request. */
function useReadySeibans(scope: string, items: readonly GrindingPlanningBoardItem[], history: MountHistory, ready: boolean): string[] {
  const [held, setHeld] = useState<{ scope: string; seibans: string[] }>({ scope, seibans: [] });
  // Keep fetching the last mounted item even after its entire column leaves the incomplete response.
  const shown = useMemo(() => [...new Set([
    ...items.map(item => item.fseiban), ...[...history.values()].map(entry => entry.seiban)
  ])].sort(), [items, history]);
  if (ready && (held.scope !== scope || held.seibans.join() !== shown.join())) setHeld({ scope, seibans: shown });
  return held.scope === scope ? held.seibans : NO_SEIBANS;
}

export function usePlanningBoardShelfCompletion(params: KioskGrindingPlanningBoardQuery, displayItems: readonly GrindingPlanningBoardItem[],
  hiddenCompletedItems: readonly GrindingPlanningBoardItem[],
  toggleCompletion: (item: GrindingPlanningBoardItem, intent: 'complete' | 'incomplete') => Promise<void>,
  pendingIds: ReadonlySet<string>, disabled: boolean, displayReady: boolean): PlanningBoardShelfCompletion {
  const enabled = params.completionFilter === 'incomplete';
  const scope = JSON.stringify(planningBoardCompletedQueryParams(params, []));
  const storageKey = `kiosk.planning-board.mount-history:${params.category}`;
  const promotedKey = `kiosk.planning-board.shelf-promoted:${params.category}`;
  const load = () => ({ key: storageKey, history: readMountHistory(storageKey), promoted: readPromoted(promotedKey) as readonly string[] });
  const [stored, setStored] = useState(load);
  if (stored.key !== storageKey) setStored(load());
  const { history, promoted } = stored;
  const seibans = useReadySeibans(scope, displayItems, history, displayReady && enabled);
  const queryParams = planningBoardCompletedQueryParams(params, seibans.join().length > MAX_FSEIBANS_QUERY_LENGTH ? [] : seibans);
  const query = useQuery({
    queryKey: [...planningBoardShelfCompletedKey, scope, seibans],
    queryFn: () => getKioskGrindingPlanningBoardSnapshot(queryParams),
    // No seiban would ask the server for every one of them.
    enabled: enabled && seibans.length > 0, refetchInterval: LEADER_BOARD_SCHEDULE_REFETCH_MS,
    placeholderData: (previous, previousQuery) => previousQuery?.queryKey[planningBoardShelfCompletedKey.length] === scope ? previous : undefined
  });
  const queried = query.data?.items;
  const items = useMemo(() => {
    const merged = new Map<string, GrindingPlanningBoardItem>();
    for (const source of [displayItems, hiddenCompletedItems, enabled ? queried ?? NO_ITEMS : NO_ITEMS]) {
      for (const item of source) {
        const previous = merged.get(item.itemId);
        if (!previous) merged.set(item.itemId, item);
        else if (previous.isCompleted && item.isCompleted && !previous.completedAt && item.completedAt) {
          merged.set(item.itemId, { ...previous, completedAt: item.completedAt });
        }
      }
    }
    return [...merged.values()].filter(item => item.isCompleted);
  }, [displayItems, hiddenCompletedItems, queried, enabled]);
  useEffect(() => {
    if (!displayReady) return;
    setStored(current => {
      const next = observeMounts(current.history, displayItems, items);
      const promotedNext = promoteBlinking(current.promoted, current.history, next);
      return next === current.history && promotedNext === current.promoted ? current : { ...current, history: next, promoted: promotedNext };
    });
  }, [displayItems, displayReady, items, storageKey]);
  useEffect(() => {
    try { window.localStorage.setItem(storageKey, JSON.stringify([...history])); }
    catch { /* Keep tracking in memory when storage is unavailable. */ }
  }, [history, storageKey]);
  useEffect(() => {
    try { window.localStorage.setItem(promotedKey, JSON.stringify(promoted)); }
    catch { /* Keep the order in memory when storage is unavailable. */ }
  }, [promoted, promotedKey]);
  const ids = useMemo(() => new Set([...history].filter(([, entry]) => entry.blinking).map(([id]) => id)), [history]);
  const dismiss = useCallback((id: string) => {
    setStored(current => {
      if (!current.history.get(id)?.blinking) return current;
      const next = new Map(current.history);
      next.delete(id);
      return { ...current, history: next };
    });
  }, []);
  const dismissAll = useCallback(() => {
    setStored(current => {
      const next = new Map([...current.history].filter(([, entry]) => !entry.blinking));
      return next.size === current.history.size ? current : { ...current, history: next };
    });
  }, []);
  const onToggle = useCallback((item: GrindingPlanningBoardItem) => { void toggleCompletion(item, 'incomplete'); }, [toggleCompletion]);
  const onComplete = useCallback(async (targets: readonly GrindingPlanningBoardItem[]) => {
    for (const item of targets) await toggleCompletion(item, 'complete');
  }, [toggleCompletion]);
  const { refetch } = query;
  const refresh = useCallback(() => { if (enabled && seibans.length) void refetch(); }, [enabled, seibans, refetch]);
  const beacons = useMemo(() => ({ ids, promoted, dismiss, dismissAll }), [ids, promoted, dismiss, dismissAll]);
  return useMemo(() => ({ items, onToggle, onComplete, pendingIds, disabled, refresh, beacons }),
    [items, onToggle, onComplete, pendingIds, disabled, refresh, beacons]);
}
