import { planningBoardItemCategory } from '../planningBoardPageModel';
import { planningBoardItemGroups, planningBoardRow, replacePlanningBoardRows } from '../planningBoardSeibanGroups';

import type { GrindingPlanningBoardItem as Item, GrindingPlanningBoardResponse as Board, PlanningBoardOperation } from '@raspi-system/shared-types';

const groupKey = (i: Item) => JSON.stringify([i.fseiban.trim(), i.processOrder.trim()]);

/** Recomputes waitingForPair after an offline arrival or completion change, like the server's pair rule. */
export function refreshPairWaiting<T extends Item>(items: T[], changedItemId: string, categories: Board['resourceCategories']): T[] {
  const groups = planningBoardItemGroups(items);
  if (!groups && !items.some(i => i.pairPartCode !== undefined)) return items;
  const changed = groups ? planningBoardRow(groups, changedItemId) as T | undefined : items.find(i => i.itemId === changedItemId);
  if (!changed) return items;
  const changedKey = groupKey(changed);
  const changedCode = changed.fhincd.trim();
  // Group keys keep the spaces around a seiban, and a blank seiban has one group per row.
  const seiban = changed.fseiban.trim();
  const scope = groups && seiban
    ? [...groups.values()].filter(rows => rows[0]!.fseiban.trim() === seiban).flat() as T[] : items;
  // Like the server, leave out cutting rows and status-mail rows without standard hours.
  const group = scope.filter(i => groupKey(i) === changedKey && !i.standardHoursMissing && planningBoardItemCategory(categories, i) !== 'cutting');
  const review = new Set(group.filter(i => i.pairPartCode !== undefined && (i === changed || i.pairPartCode === changedCode)));
  if (!review.size) return items;
  const changes = new Map<T, T>();
  for (const i of review) {
    const others = group.filter(o => o.fhincd.trim() === i.pairPartCode);
    if (!others.length) continue;
    const waitingForPair = i.arrived !== false && !others.every(o => o.isCompleted) && !others.some(o => o.arrived !== false);
    if (i.waitingForPair !== waitingForPair) changes.set(i, { ...i, waitingForPair });
  }
  return replacePlanningBoardRows(items, changes);
}

const PAIR_OPERATIONS = new Set(['arrival', 'first-process-arrival', 'completion']);

export function refreshPairWaitingAfter<T extends Item>(op: PlanningBoardOperation, items: T[], categories: Board['resourceCategories']): T[] {
  return PAIR_OPERATIONS.has(op.operationType) ? refreshPairWaiting(items, (op.payload as { itemId: string }).itemId, categories) : items;
}
