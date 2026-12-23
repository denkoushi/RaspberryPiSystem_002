import { GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT, grindingPlanningBoardItemRevisionTag } from '@raspi-system/shared-types';

import type {
  GrindingPlanningBoardResourceMoveBody, GrindingPlanningBoardResourceMoveRequest,
  GrindingPlanningBoardResourceOrderBulkBody, GrindingPlanningBoardResourceOrderBulkRequest
} from '@raspi-system/shared-types';

export function resourceOrderBody(request: GrindingPlanningBoardResourceOrderBulkRequest | GrindingPlanningBoardResourceMoveRequest):
  GrindingPlanningBoardResourceOrderBulkBody | GrindingPlanningBoardResourceMoveBody {
  const { items, laneCategory, laneRevisions, ...rest } = request;
  if (items.length <= GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT || !laneRevisions || !laneCategory) return request;

  const itemIds = items.map(item => item.itemId);
  const moved = new Set('move' in rest ? [rest.move.itemId] : rest.movedIds);
  // A full hint selects every changed index. Omitting it would select a longest-subsequence diff instead.
  const all = 'resourceCd' in rest && moved.size === itemIds.length && itemIds.every(id => moved.has(id));
  const itemChecks = items.filter(item => item.orderPinned !== undefined || (!all && moved.has(item.itemId)));
  const itemRevisionTags = items.map(item => grindingPlanningBoardItemRevisionTag(item.itemRevision));
  const compact = { itemIds, itemRevisionTags, itemChecks, laneCategory, laneRevisions };
  return all ? { ...rest, ...compact, movedIds: 'all' as const } : { ...rest, ...compact };
}
