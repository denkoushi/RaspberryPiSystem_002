import { createContext } from 'react';

import { resolveGrindingPlanningBoardResource, sortGrindingPlanningBoardItems, sortMixedPlanningBoardLane } from './sortGrindingPlanningBoardItems';

import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

/** Undefined until every bar of the board is read. */
export const PlanningBoardDisplayRanksContext = createContext<ReadonlyMap<string, number> | undefined>(undefined);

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
    const sorted = sortGrindingPlanningBoardItems(items, order, 'resource', 'alternate', board);
    const lane = tests.length ? sortMixedPlanningBoardLane([...sorted, ...tests]) : sorted;
    let shown = 0;
    for (const bar of lane) if (bar.alternateRank != null) result.set(bar.itemId, ++shown);
  }
  return result;
}
