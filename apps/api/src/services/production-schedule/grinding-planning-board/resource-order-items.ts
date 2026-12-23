import { GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ID_LIMIT, GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT,
  type GrindingPlanningBoardBar, type GrindingPlanningBoardCompactOrder, type GrindingPlanningBoardResourceOrderBulkRequest } from '@raspi-system/shared-types';

import { ApiError } from '../../../lib/errors.js';
import { revisionMap, type BoardOperation } from './board-transaction.js';
import { laneRevisionVisibility } from './lane-revisions.js';
import type { CurrentProjection } from './shared.js';

export function assertOrderIds(ids: string[], compact: boolean) {
  const limit = compact ? GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ID_LIMIT : GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT;
  if (!ids.length || ids.length > limit || new Set(ids).size !== ids.length) {
    throw new ApiError(400, `1〜${limit}件の重複しないアイテムを指定してください`, undefined, 'INVALID_RESOURCE_ORDER_ITEMS');
  }
}

/** Use locked references only for bars covered by the already verified lane revision. */
export function expandResourceOrder(order: GrindingPlanningBoardCompactOrder, current: CurrentProjection,
  byId: ReadonlyMap<string, GrindingPlanningBoardBar>, op?: BoardOperation) {
  const covered = laneRevisionVisibility(current, order.laneCategory);
  const checks = new Map(order.itemChecks.map(item => [item.itemId, item]));
  const items: GrindingPlanningBoardResourceOrderBulkRequest['items'] = order.itemIds.map(itemId => {
    const item = byId.get(itemId);
    if (!item || !covered(item)) {
      throw new ApiError(409, '対象アイテムが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
    }
    return checks.get(itemId) ?? { itemId, itemRevision: item.itemRevision, overrideVersion: item.version };
  });
  if (op) Object.assign(op.expected, revisionMap({ items }, true));
  return { items, covered };
}
