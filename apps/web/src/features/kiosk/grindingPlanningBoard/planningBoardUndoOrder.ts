import { isVisibleByArrival } from '../isVisibleByArrival';

import { mergeVisibleResourceOrder } from './mergeVisibleResourceOrder';
import { restoreDisplayRanks } from './planningBoardPageModel';

import type { laneAlternation } from './gantt/planningBoardAlternateOrder';
import type { ResourceOrderHistory, RestoreRun } from './planningBoardPageModel';
import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardOverrideItemRequest } from '@raspi-system/shared-types';

/** The order one lane gets from an undo. With `runs`, returning the bars alone already gives it, so the order needs no save of its own. */
export function planningBoardUndoOrder({ resourceCd, ids, items, previous, arrivalFilterEnabled, alternate, positionLater, laneBars }: {
  resourceCd: string;
  /** The lane before the undone operation. */
  ids: readonly string[];
  /** Current items, with the returned ones already back on their machine. */
  items: readonly GrindingPlanningBoardItem[];
  previous: ResourceOrderHistory;
  arrivalFilterEnabled: boolean;
  alternate: ReturnType<typeof laneAlternation>;
  /** The outbox fills the server's positions in when the move is acknowledged. */
  positionLater: boolean;
  laneBars: (items: readonly GrindingPlanningBoardItem[]) => GrindingPlanningBoardBar[];
}): { itemIds: string[]; runs?: RestoreRun[] } {
  const restores = new Map(previous.restoreResources?.map(restore => [restore.itemId, restore] as const));
  const shownLane = (source: readonly GrindingPlanningBoardItem[]) => {
    const lane = laneBars(source);
    return alternate?.(lane, resourceCd) ?? lane;
  };
  // A returned bar has no rank yet. Left in the lane, alternation would pull it forward from the end and shift the bars it passes.
  const ordered = shownLane(items.filter(item => !restores.has(item.itemId)));
  const visibleIds = new Set([...ordered, ...items.filter(item => restores.has(item.itemId))]
    .filter(item => item.kind === 'test' || isVisibleByArrival(item, arrivalFilterEnabled)).map(item => item.itemId));
  const remaining = ordered.map(item => item.itemId);
  const merge = (lane: string[]) => arrivalFilterEnabled ? mergeVisibleResourceOrder(lane, ids.filter(id => visibleIds.has(id))) : [...ids];
  if (!restores.size) return { itemIds: merge(remaining) };

  const present = new Set(remaining);
  // Each returned bar goes before the next bar of its old order that is still here, as the server places it.
  const returning = new Map<string | null, string[]>();
  let next: string | null = null, neighbour: string | null = null, sameNeighbour = true;
  for (let i = ids.length - 1; i >= 0; i--) {
    const id = ids[i]!;
    if (restores.has(id)) {
      returning.set(next, [id, ...returning.get(next) ?? []]);
      if (neighbour !== next) sameNeighbour = false;
    } else {
      neighbour = id;
      if (present.has(id)) next = id;
    }
  }
  const target = [...remaining.flatMap(id => [...returning.get(id) ?? [], id]), ...returning.get(null) ?? []];
  if (previous.orders.some(order => order.pin) || ordered.some(item => item.kind === 'test') ||
    ids.some(id => id.startsWith('test:'))) return { itemIds: merge(target) };

  // Undo a balance sort only while the other bars still match the order we applied.
  const expected = (previous.appliedOrders?.[resourceCd] ?? ids).filter(id => !restores.has(id));
  const unchanged = expected.length === remaining.length && expected.every((id, i) => id === remaining[i]);
  const itemIds = !arrivalFilterEnabled || unchanged ? [...ids] : alternate ? merge(target) : target;
  const positioned = !previous.sourceLimited && sameNeighbour &&
    (positionLater || [...returning.values()].flat().every(id => restores.get(id)?.restorePosition));
  if (!positioned || itemIds.length !== target.length || itemIds.some((id, i) => id !== target[i])) return { itemIds };
  const runs = [...returning].map(([before, itemIds]) => ({ resourceCd, itemIds, before,
    after: (before === null ? remaining.at(-1) : remaining[remaining.indexOf(before) - 1]) ?? null }));
  if (runs.length) {
    const ranks = restoreDisplayRanks(items, runs);
    const displayed = shownLane(items.map(item => ranks.has(item.itemId) ? { ...item, displayRank: ranks.get(item.itemId)! } : item));
    if (displayed.length !== target.length || displayed.some((item, i) => item.itemId !== target[i])) return { itemIds };
  }
  return { itemIds, runs };
}

/** Sends the neighbours this device saw; the server's own position replaces them once the move is acknowledged. */
export function fillSeenPositions(requests: ReadonlyMap<string, GrindingPlanningBoardOverrideItemRequest>, runs: readonly RestoreRun[]) {
  for (const { itemIds, after, before } of runs) itemIds.forEach((id, sequence) => {
    requests.get(id)!.restorePosition ??= { after, before, sequence };
  });
}
