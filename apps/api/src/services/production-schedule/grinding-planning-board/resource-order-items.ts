import { GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ID_LIMIT, GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT,
  grindingPlanningBoardItemRevisionTag as revisionTag,
  type GrindingPlanningBoardBar, type GrindingPlanningBoardCompactOrder, type GrindingPlanningBoardResourceOrderBulkRequest } from '@raspi-system/shared-types';

import { ApiError } from '../../../lib/errors.js';
import { BoardRevisionError } from './board-revision-error.js';
import { revisionMap, type BoardOperation } from './board-transaction.js';
import { laneRevisionVisibility } from './lane-revisions.js';
import type { CurrentProjection } from './shared.js';

export function assertOrderIds(ids: string[], compact: boolean) {
  const limit = compact ? GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ID_LIMIT : GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT;
  if (!ids.length || ids.length > limit || new Set(ids).size !== ids.length) {
    throw new ApiError(400, `1〜${limit}件の重複しないアイテムを指定してください`, undefined, 'INVALID_RESOURCE_ORDER_ITEMS');
  }
}

/** Lane revisions omit pins and dates, so every bar must also match the revision tag that the board displayed. */
export function expandResourceOrder(order: GrindingPlanningBoardCompactOrder, current: CurrentProjection,
  byId: ReadonlyMap<string, GrindingPlanningBoardBar>, op?: BoardOperation) {
  const covered = laneRevisionVisibility(current, order.laneCategory);
  const checks = new Map(order.itemChecks.map(item => [item.itemId, item]));
  const items: GrindingPlanningBoardResourceOrderBulkRequest['items'] = order.itemIds.map((itemId, index) => {
    const item = byId.get(itemId);
    if (!item || !covered(item)) {
      throw new ApiError(409, '対象アイテムが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
    }
    if (revisionTag(item.itemRevision) !== order.itemRevisionTags[index]) {
      throw new BoardRevisionError('対象アイテムが更新されています。再読み込みしてください', 'STALE_PLANNING_BOARD_ITEM', 'item:' + itemId, item.itemRevision);
    }
    return checks.get(itemId) ?? { itemId, itemRevision: item.itemRevision, overrideVersion: item.version };
  });
  if (op) Object.assign(op.expected, revisionMap({ items }, true));
  return { items, covered };
}
