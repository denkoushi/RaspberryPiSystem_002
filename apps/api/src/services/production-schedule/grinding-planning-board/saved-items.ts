import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

import { ApiError } from '../../../lib/errors.js';

/** The saved bars plus the later bars of each saved leading bar, whose revisions the save also changed. */
export function savedItemsWithLaterBars(projected: ReadonlyMap<string, GrindingPlanningBoardItem>, savedItemIds: readonly string[]): GrindingPlanningBoardItem[] {
  const requested = new Set(savedItemIds);
  const later = [...projected.values()].filter((item) => item.pieceId && !requested.has(item.itemId) && requested.has(`piece:${item.pieceId}`));
  return [...savedItemIds.map((itemId) => {
    const item = projected.get(itemId);
    if (!item) throw new ApiError(409, '対象アイテムが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
    return item;
  }), ...later];
}

export function resourceOrderReplyItems(items: GrindingPlanningBoardItem[], before?: ReadonlyMap<string, GrindingPlanningBoardItem>) {
  if (!before) return items;
  return items.filter(item => {
    const prior = before.get(item.itemId);
    return !prior || prior.itemRevision !== item.itemRevision || prior.version !== item.version ||
      prior.alternateRank !== item.alternateRank || prior.orderPinned !== item.orderPinned;
  });
}

export function changedSavedItems(before: ReadonlyMap<string, GrindingPlanningBoardItem>,
  after: ReadonlyMap<string, GrindingPlanningBoardItem>, requested: readonly string[]) {
  const ids = new Set(requested);
  const previousItemRevisions: Record<string, string> = {};
  for (const item of after.values()) {
    const prior = before.get(item.itemId);
    if (prior && prior.itemRevision !== item.itemRevision && !ids.has(item.itemId)) {
      ids.add(item.itemId);
      previousItemRevisions[item.itemId] = prior.itemRevision;
    }
  }
  return { savedIds: [...ids], previousItemRevisions };
}
