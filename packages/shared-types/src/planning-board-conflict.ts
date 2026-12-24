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
  'STALE_PLANNING_BOARD_SETTINGS', 'STALE_SESSAKU_PIECES', 'OPERATION_SET_CHANGED', 'RESOURCE_MINUTES_CHANGED',
  'STALE_PLANNING_BOARD', 'STALE_PLANNING_BOARD_ITEM', 'STALE_PLANNING_BOARD_LANE',
  'STALE_PLANNING_BOARD_ORDER', 'STALE_TEST_BAR', 'STALE_PLANNING_DUE_SCOPE', 'STALE_PLANNING_PAIRS', 'STALE_PLANNING_BOARD_MOUNT', 'STALE_PLANNING_BOARD_COMPLETION', 'SOURCE_ITEM_MISSING'
]);
const business = new Set([
  'SAME_MODEL_MINUTES_CONFLICT', 'COMPLETED_PIECE', 'INVALID_ITEM_ID', 'INVALID_PIECE_OP_BOUNDARY', 'LATER_PROCESS_PIECE_COMPLETED',
  'LATER_PROCESS_PIECE_LOCKED', 'OPERATION_MINUTES_MISMATCH', 'OPERATION_NUMBER_LIMIT', 'OPERATION_SETUP_MISMATCH',
  'OPERATION_SPLIT_IN_USE', 'PIECE_NOT_UNIT', 'PIECE_OPERATION_COMPLETED', 'PIECE_OPERATION_NOT_CONFIGURED',
  'PIECE_OP_SPLITS_EXIST', 'PIECE_QUANTITY_CONFLICT', 'PIECE_REFERENCED', 'SESSAKU_PIECES_CREATE_DISABLED', 'UNSUPPORTED_PIECE_PARENT',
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

export const BOARD_OPERATED_AT = 'x-planning-board-operated-at';
export type BoardTargetTimes = { siteKey: string; serverTime: number; times: Record<string, number>;
  /** Targets whose last change came from the asking device. */
  own?: string[] };
export type BoardField = 'order' | 'resourceCd' | 'mountedResourceCd' | 'due' | 'specialDue' | 'entered' | 'pin'
  | 'completion' | 'arrival' | 'first-process-arrival' | 'mount-timing' | 'checks' | 'alternate'
  | 'pair' | 'test-bar' | 'piece' | 'minutes' | 'due-scope' | 'capacity' | 'minutes-source' | 'same-model';
export const boardTarget = (field: BoardField, id: string, group?: string) => JSON.stringify([field, group, id]);

export function testBarFields(bar: import('./common/production-schedule-grinding-planning-board.js').GrindingPlanningBoardTestBar) {
  return { name: bar.partName ?? null, minutes: bar.minutes, completion: bar.isCompleted,
    mount: [bar.mountedResourceCd ?? null, bar.mountedPalletNo ?? null], deleted: !!bar.deletedAt };
}

// IDs are unique. The longest increasing subsequence of old positions is an LCS.
// New members count as insertions. The caller handles deletions separately.
export function movedBoardIds(before: string[], after: string[], hint?: string[]) {
  const positions = new Map(before.map((id, i) => [id, i]));
  if (hint?.length) {
    const selected = new Set(hint);
    const others = (id: string) => !selected.has(id);
    if (JSON.stringify(before.filter(others)) === JSON.stringify(after.filter(others))) {
      return after.filter((id, i) => selected.has(id) && positions.get(id) !== i);
    }
  }
  const tails: number[] = [], ends: number[] = [], previous: number[] = [];
  after.forEach((id, i) => {
    const pos = positions.get(id);
    if (pos == null) return;
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < pos) lo = mid + 1;
      else hi = mid;
    }
    previous[i] = ends[lo - 1];
    tails[lo] = pos;
    ends[lo] = i;
  });
  const moved = new Set(after);
  for (let i = ends[ends.length - 1]; i != null; i = previous[i]) moved.delete(after[i]);
  return [...moved];
}

export type BoardRequestId = string | { operationId: string; operatedAt?: number };
export function boardHeaders(id: BoardRequestId) {
  const { operationId, operatedAt } = typeof id === 'string' ? { operationId: id, operatedAt: undefined } : id;
  return { headers: { [PLANNING_BOARD_OPERATION_HEADER]: operationId, ...(operatedAt ? { [BOARD_OPERATED_AT]: String(operatedAt) } : {}) } };
}
