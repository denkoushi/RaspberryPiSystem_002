import { useQuery } from '@tanstack/react-query';
import { createContext, useCallback, useMemo, useState } from 'react';

import { getKioskGrindingPlanningBoardSnapshot } from '../../../api/domains/production-schedule/grinding-planning-board';
import { LEADER_BOARD_SCHEDULE_REFETCH_MS } from '../leaderOrderBoard/performance/leaderBoardRefetchPolicy';

import { planningBoardCompletedQueryParams, planningBoardShelfCompletedKey } from './usePlanningBoardChainItems';

import type { KioskGrindingPlanningBoardQuery } from '../../../api/domains/production-schedule/grinding-planning-board';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

export type PlanningBoardShelfCompletion = {
  items: readonly GrindingPlanningBoardItem[];
  onToggle: (item: GrindingPlanningBoardItem) => void;
  pendingIds: ReadonlySet<string>;
  disabled: boolean;
  refresh: () => void;
};

// The API rejects a longer list; past it, ask for every seiban instead.
const MAX_FSEIBANS_QUERY_LENGTH = 4000;
const NO_ITEMS: readonly GrindingPlanningBoardItem[] = [];
const NO_SEIBANS: string[] = [];
const NO_IDS: ReadonlySet<string> = new Set();

export const PlanningBoardShelfCompletionContext = createContext<PlanningBoardShelfCompletion>({
  items: NO_ITEMS, onToggle: () => undefined, pendingIds: NO_IDS, disabled: true, refresh: () => undefined
});

/** The shown seibans, held while the list is still loading so that a half-loaded list never starts its own request. */
function useReadySeibans(scope: string, items: readonly GrindingPlanningBoardItem[], ready: boolean): string[] {
  const [held, setHeld] = useState<{ scope: string; seibans: string[] }>({ scope, seibans: [] });
  const shown = useMemo(() => [...new Set(items.map(item => item.fseiban))].sort(), [items]);
  if (ready && (held.scope !== scope || held.seibans.join() !== shown.join())) setHeld({ scope, seibans: shown });
  return held.scope === scope ? held.seibans : NO_SEIBANS;
}

export function usePlanningBoardShelfCompletion(params: KioskGrindingPlanningBoardQuery, displayItems: readonly GrindingPlanningBoardItem[],
  hiddenCompletedItems: readonly GrindingPlanningBoardItem[],
  toggleCompletion: (item: GrindingPlanningBoardItem, intent: 'complete' | 'incomplete') => Promise<void>,
  pendingIds: ReadonlySet<string>, disabled: boolean, displayReady: boolean): PlanningBoardShelfCompletion {
  const enabled = params.completionFilter === 'incomplete';
  const scope = JSON.stringify(planningBoardCompletedQueryParams(params, []));
  const seibans = useReadySeibans(scope, displayItems, displayReady && enabled);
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
      for (const item of source) if (!merged.has(item.itemId)) merged.set(item.itemId, item);
    }
    return [...merged.values()].filter(item => item.isCompleted);
  }, [displayItems, hiddenCompletedItems, queried, enabled]);
  const onToggle = useCallback((item: GrindingPlanningBoardItem) => { void toggleCompletion(item, 'incomplete'); }, [toggleCompletion]);
  const { refetch } = query;
  const refresh = useCallback(() => { if (enabled && seibans.length) void refetch(); }, [enabled, seibans, refetch]);
  return useMemo(() => ({ items, onToggle, pendingIds, disabled, refresh }), [items, onToggle, pendingIds, disabled, refresh]);
}
