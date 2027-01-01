import { createContext, useMemo } from 'react';

import { resolveGrindingPlanningBoardResource, sortGrindingPlanningBoardItems, sortMixedPlanningBoardLane } from './sortGrindingPlanningBoardItems';

import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

/** Undefined until every bar of the board is read. */
export const PlanningBoardDisplayRanksContext = createContext<ReadonlyMap<string, number> | undefined>(undefined);

export function usePlanningBoardDisplayRanks(hidden: boolean, items: readonly GrindingPlanningBoardItem[], tests: readonly GrindingPlanningBoardTestBar[],
  order: readonly string[], board: Parameters<typeof sortGrindingPlanningBoardItems>[4]) {
  return useMemo(() => hidden ? undefined : planningBoardDisplayRanks([...items, ...tests], order, board), [hidden, items, tests, order, board]);
}

export function planningBoardDisplayRanks(bars: Iterable<GrindingPlanningBoardBar>, order: readonly string[] = [],
  board?: Parameters<typeof sortGrindingPlanningBoardItems>[4]): ReadonlyMap<string, number> {
  const lanes = new Map<string | null, { items: GrindingPlanningBoardItem[]; tests: GrindingPlanningBoardTestBar[] }>();
  for (const bar of bars) {
    if (bar.isCompleted || (bar.kind === 'test' && bar.deletedAt)) continue;
    const resource = resolveGrindingPlanningBoardResource(bar, 'alternate');
    if (!lanes.has(resource)) lanes.set(resource, { items: [], tests: [] });
    const lane = lanes.get(resource)!;
    if (bar.kind === 'test') lane.tests.push(bar); else lane.items.push(bar);
  }
  const result = new Map<string, number>();
  for (const { items, tests } of lanes.values()) {
    for (const [index, bar] of planningBoardRankedLane(items, tests, order, board).ranked.entries()) result.set(bar.itemId, index + 1);
  }
  return result;
}

/** One machine's unfinished bars in table order; the table numbers those holding a rank 1, 2, 3... Bars without standard hours cannot be ordered, so they have no number. */
export function planningBoardRankedLane(items: readonly GrindingPlanningBoardItem[], tests: readonly GrindingPlanningBoardTestBar[],
  order: readonly string[], board?: Parameters<typeof sortGrindingPlanningBoardItems>[4]) {
  const sorted = sortGrindingPlanningBoardItems(items, order, 'resource', 'alternate', board);
  const lane: GrindingPlanningBoardBar[] = tests.length ? sortMixedPlanningBoardLane([...sorted, ...tests]) : sorted;
  return { lane, ranked: lane.filter(bar => bar.alternateRank != null && (bar.kind === 'test' || !bar.standardHoursMissing)) };
}
