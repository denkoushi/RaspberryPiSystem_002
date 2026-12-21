export const PLANNING_BOARD_OPERATION_HEADER = 'x-planning-board-operation-id';
export const PLANNING_BOARD_OPERATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export type PlanningBoardConflictKind = 'version_conflict' | 'business_error' | 'operation_id_reused' | 'unknown';
export type PlanningBoardConflictOrigin = 'other_terminal' | 'unknown';
export type PlanningBoardConflictDetails = {
  kind: PlanningBoardConflictKind;
  origin: PlanningBoardConflictOrigin;
  lastUpdatedAt?: string;
  lastOperationType?: string;
};

const stale = new Set([
  'STALE_PLANNING_BOARD', 'STALE_PLANNING_BOARD_ITEM', 'STALE_PLANNING_BOARD_LANE',
  'STALE_PLANNING_BOARD_ORDER', 'STALE_TEST_BAR', 'STALE_PLANNING_DUE_SCOPE', 'STALE_PLANNING_PAIRS', 'STALE_PLANNING_BOARD_MOUNT', 'STALE_PLANNING_BOARD_COMPLETION', 'SOURCE_ITEM_MISSING'
]);
const business = new Set([
  'INVALID_MOUNT_RESOURCE', 'INVALID_MOUNT_PALLET', 'UNKNOWN_RESOURCE', 'RESOURCE_PLANT_MISMATCH',
  'INVALID_ENTERED_ORDER', 'INVALID_ENTERED_ITEM', 'RESOURCE_ORDER_LIMIT_EXCEEDED', 'NOT_FIRST_PROCESS', 'EXTERNALLY_COMPLETED_ITEM', 'PLANNING_BOARD_MOUNT_MINUTES_UNKNOWN', 'UNKNOWN_SEIBAN',
  'COMPLETED_ITEM', 'RESOURCE_ORDER_PANE_MISMATCH', 'SPECIAL_DUE_ORDER_BAND_MISMATCH',
  'RESOURCE_CATEGORY_MISMATCH', 'PIECES_REQUIRE_PIECE_TARGET', 'RESOURCE_MOVE_TEST_BARS_UNSUPPORTED'
]);

export function classifyPlanningBoardConflict(code?: string): PlanningBoardConflictKind {
  if (code === 'OPERATION_ID_REUSED') return 'operation_id_reused';
  if (code && stale.has(code)) return 'version_conflict';
  if (code && business.has(code)) return 'business_error';
  return 'unknown';
}
