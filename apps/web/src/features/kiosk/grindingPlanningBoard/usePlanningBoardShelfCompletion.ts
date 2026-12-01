import { useQuery } from '@tanstack/react-query';
import { createContext, useCallback, useMemo } from 'react';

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

const NO_ITEMS: readonly GrindingPlanningBoardItem[] = [];
const NO_IDS: ReadonlySet<string> = new Set();

export const PlanningBoardShelfCompletionContext = createContext<PlanningBoardShelfCompletion>({
  items: NO_ITEMS, onToggle: () => undefined, pendingIds: NO_IDS, disabled: true, refresh: () => undefined
});

export function usePlanningBoardShelfCompletion(params: KioskGrindingPlanningBoardQuery, displayItems: readonly GrindingPlanningBoardItem[],
  hiddenCompletedItems: readonly GrindingPlanningBoardItem[],
  toggleCompletion: (item: GrindingPlanningBoardItem, intent: 'complete' | 'incomplete') => Promise<void>,
  pendingIds: ReadonlySet<string>, disabled: boolean): PlanningBoardShelfCompletion {
  const enabled = params.completionFilter === 'incomplete';
  const queryParams = planningBoardCompletedQueryParams(params, []);
  const query = useQuery({
    queryKey: [...planningBoardShelfCompletedKey, queryParams],
    queryFn: () => getKioskGrindingPlanningBoardSnapshot(queryParams),
    enabled, refetchInterval: LEADER_BOARD_SCHEDULE_REFETCH_MS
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
  const refresh = useCallback(() => { if (enabled) void refetch(); }, [enabled, refetch]);
  return useMemo(() => ({ items, onToggle, pendingIds, disabled, refresh }), [items, onToggle, pendingIds, disabled, refresh]);
}
