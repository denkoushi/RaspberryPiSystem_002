import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';

import { getKioskGrindingPlanningBoardSnapshot } from '../../../api/domains/production-schedule/grinding-planning-board';
import { productionScheduleQueryKeys } from '../../../api/queryKeys/productionSchedule';

import { ensurePlanningBoardGroups, planningBoardSeibanRows, useStableRows } from './planningBoardSeibanGroups';
import { internPlanningBoard, sharePlanningBoard } from './usePlanningBoardQueryData';

import type { KioskGrindingPlanningBoardQuery } from '../../../api/domains/production-schedule/grinding-planning-board';
import type { GrindingPlanningBoardItem, GrindingPlanningBoardResponse } from '@raspi-system/shared-types';
import type { QueryClient } from '@tanstack/react-query';

export const planningBoardChainCompletedKey = [...productionScheduleQueryKeys.grindingPlanningBoardAll, 'chain-completed'] as const;

// Outside grindingPlanningBoardAll: saving an order or due date must not reload the whole completed list.
export const planningBoardShelfCompletedKey = ['kiosk-grinding-planning-board-shelf-completed'] as const;

const NO_ITEMS: readonly GrindingPlanningBoardItem[] = [];

export function planningBoardCompletedQueryParams(params: KioskGrindingPlanningBoardQuery, fseibans: string[]): KioskGrindingPlanningBoardQuery {
  return { plant: params.plant, scheduleSource: params.scheduleSource, category: params.category, view: 'resource', dueSource: params.dueSource,
    fseibans, completionFilter: 'complete', includePieces: true };
}

/** The shelf's newest valid answer that asked for this seiban, cut down to it. */
function shelfCompletedFor(client: QueryClient, params: KioskGrindingPlanningBoardQuery, fseiban: string | null) {
  if (fseiban === null) return undefined;
  const scope = JSON.stringify(planningBoardCompletedQueryParams(params, []));
  let newest: { data: GrindingPlanningBoardResponse; updatedAt: number } | undefined;
  for (const [key, data] of client.getQueriesData<GrindingPlanningBoardResponse>({ queryKey: [...planningBoardShelfCompletedKey, scope] })) {
    const seibans = key[planningBoardShelfCompletedKey.length + 1];
    const state = client.getQueryState(key);
    if (!data || !state || state.isInvalidated || !Array.isArray(seibans) || !seibans.includes(fseiban)) continue;
    if (!newest || state.dataUpdatedAt > newest.updatedAt) newest = { data, updatedAt: state.dataUpdatedAt };
  }
  return newest && { ...newest, data: { ...newest.data, items: newest.data.items.filter(item => item.fseiban === fseiban) } };
}

export function usePlanningBoardChainItems(params: KioskGrindingPlanningBoardQuery, fseiban: string | null,
  items: readonly GrindingPlanningBoardItem[] | undefined) {
  const client = useQueryClient();
  const enabled = fseiban !== null && params.completionFilter === 'incomplete';
  const queryParams = planningBoardCompletedQueryParams(params, fseiban === null ? [] : [fseiban]);
  const chainKey = [...planningBoardChainCompletedKey, queryParams];
  const query = useQuery({
    queryKey: chainKey,
    queryFn: async () => internPlanningBoard(await getKioskGrindingPlanningBoardSnapshot(queryParams)),
    structuralSharing: sharePlanningBoard,
    enabled,
    // Show what the shelf already loaded at once; the request still runs, so the strip stays as fresh as before.
    // After a failed request, keep waiting for a retry instead of settling on the shelf's copy.
    initialData: () => client.getQueryState(chainKey)?.status === 'error' ? undefined : shelfCompletedFor(client, params, fseiban)?.data,
    initialDataUpdatedAt: () => shelfCompletedFor(client, params, fseiban)?.updatedAt
  });
  // The refetch keeps an unchanged list as the same array, so the strip is not drawn twice.
  const completedItems = query.data?.items;
  const rows = (items ?? NO_ITEMS) as GrindingPlanningBoardItem[];
  const merged = useMemo(() => {
    if (!enabled || !completedItems?.length) return rows;
    const rowsOf = planningBoardSeibanRows(ensurePlanningBoardGroups(rows));
    const added = new Map<string, GrindingPlanningBoardItem>();
    for (const item of completedItems) {
      if (!added.has(item.itemId) && !rowsOf(item.fseiban).some(row => row.itemId === item.itemId)) added.set(item.itemId, item);
    }
    return added.size ? [...rows, ...added.values()] : rows;
  }, [rows, enabled, completedItems]);
  return useStableRows(merged);
}

export function usePlanningBoardPageChainItems(params: KioskGrindingPlanningBoardQuery, items: readonly GrindingPlanningBoardItem[] | undefined) {
  const [fseiban, onChainPartChange] = useState<string | null>(null);
  const chainItems = usePlanningBoardChainItems(params, fseiban, items);
  return { chainItems, onChainPartChange };
}
