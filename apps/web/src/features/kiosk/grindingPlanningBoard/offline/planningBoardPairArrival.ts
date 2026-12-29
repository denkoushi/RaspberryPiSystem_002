import { planningBoardItemCategory } from '../planningBoardPageModel';

import type { GrindingPlanningBoardItem as Item, GrindingPlanningBoardResponse as Board, PlanningBoardOperation } from '@raspi-system/shared-types';

const groupKey = (i: Item) => JSON.stringify([i.fseiban.trim(), i.processOrder.trim()]);

/** Recomputes waitingForPair after an offline arrival or completion change, like the server's pair rule. */
export function refreshPairWaiting<T extends Item>(items: T[], changedItemId: string, categories: Board['resourceCategories']): T[] {
  if (!items.some(i => i.pairPartCode !== undefined)) return items;
  const changed = items.find(i => i.itemId === changedItemId);
  if (!changed) return items;
  const changedKey = groupKey(changed);
  const changedCode = changed.fhincd.trim();
  // Like the server, leave out cutting rows and status-mail rows without standard hours.
  const group = items.filter(i => groupKey(i) === changedKey && !i.standardHoursMissing && planningBoardItemCategory(categories, i) !== 'cutting');
  const review = new Set(group.filter(i => i.pairPartCode !== undefined && (i === changed || i.pairPartCode === changedCode)));
  if (!review.size) return items;
  let touched = false;
  const next = items.map(i => {
    if (!review.has(i)) return i;
    const others = group.filter(o => o.fhincd.trim() === i.pairPartCode);
    if (!others.length) return i;
    const waitingForPair = i.arrived !== false && !others.every(o => o.isCompleted) && !others.some(o => o.arrived !== false);
    if (i.waitingForPair === waitingForPair) return i;
    touched = true;
    return { ...i, waitingForPair };
  });
  return touched ? next : items;
}

const PAIR_OPERATIONS = new Set(['arrival', 'first-process-arrival', 'completion']);

export function refreshPairWaitingAfter<T extends Item>(op: PlanningBoardOperation, items: T[], categories: Board['resourceCategories']): T[] {
  return PAIR_OPERATIONS.has(op.operationType) ? refreshPairWaiting(items, (op.payload as { itemId: string }).itemId, categories) : items;
}
