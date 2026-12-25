import { compareNullableIsoDate, laneHasEnteredPiece, planningBoardRankBand } from '@raspi-system/shared-types';

import { planningBoardItemResource } from './planningBoardItemResource';

import type { PlanningBoardAllocation } from './types';
import type { GrindingPlanningBoardCategory, GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardResponse, GrindingPlanningBoardTestBar, GrindingPlanningBoardView } from '@raspi-system/shared-types';


export function sortPlanningBoardResources(
  resources: readonly string[], category?: GrindingPlanningBoardCategory,
  resourceCategories?: GrindingPlanningBoardResponse['resourceCategories']
): string[] {
  if (category !== 'all' || !resourceCategories) return [...resources];
  const rank = (cd: string) => resourceCategories[cd] === 'grinding' ? 0 : resourceCategories[cd] === 'cutting' ? 1 : 2;
  return [...resources].sort((a, b) => rank(a) - rank(b));
}

const UNKNOWN_ORDER = Number.MAX_SAFE_INTEGER;

function compareText(left: string, right: string): number {
  return left.localeCompare(right, 'ja');
}

type PiecePositionFields = Pick<GrindingPlanningBoardItem, 'piecePosition' | 'opRange'>;

export const comparePlanningBoardPieceSlot = (left: PiecePositionFields, right: PiecePositionFields): number =>
  (left.piecePosition ?? UNKNOWN_ORDER) - (right.piecePosition ?? UNKNOWN_ORDER);

export const comparePlanningBoardOpStart = (left: PiecePositionFields, right: PiecePositionFields): number =>
  (left.opRange?.fromOpNo ?? 0) - (right.opRange?.fromOpNo ?? 0);

export function comparePlanningBoardItemPosition(left: GrindingPlanningBoardItem, right: GrindingPlanningBoardItem): number {
  const leftParent = left.kind === 'piece' ? left.parentItemId : undefined;
  const rightParent = right.kind === 'piece' ? right.parentItemId : undefined;
  return compareText(leftParent ?? left.itemId, rightParent ?? right.itemId) ||
    (leftParent && leftParent === rightParent ? comparePlanningBoardPieceSlot(left, right) || comparePlanningBoardOpStart(left, right) : 0) ||
    compareText(left.itemId, right.itemId);
}

export function compareProcessOrder(left: string, right: string): number {
  const leftNumber = Number(left);
  const rightNumber = Number(right);
  if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber) && leftNumber !== rightNumber) {
    return leftNumber - rightNumber;
  }
  return compareText(left, right);
}

export function resolveGrindingPlanningBoardResource(
  item: GrindingPlanningBoardBar,
  allocation: PlanningBoardAllocation
): string | null {
  if (item.kind === 'test') return item.resourceCd;
  return allocation === 'alternate' ? planningBoardItemResource(item) : item.originalResourceCd;
}

export function resolveGrindingPlanningBoardDueDate(
  item: GrindingPlanningBoardBar,
  allocation: PlanningBoardAllocation
): string | null {
  if (item.kind === 'test') return null;
  return allocation === 'alternate' ? (item.effectiveDueDate ?? item.originalDueDate) : item.originalDueDate;
}

/** For ordering: an item without a due date sorts after every dated item. */
export function resolveGrindingPlanningBoardSortDueDate(item: GrindingPlanningBoardBar, allocation: PlanningBoardAllocation): string {
  return resolveGrindingPlanningBoardDueDate(item, allocation) ?? '9999-12-31';
}

/** Position of the item's machine among the shown ones, -1 when it is on none of them. */
export function planningBoardMachineIndex(item: GrindingPlanningBoardBar, resources: readonly string[]): number {
  const resource = resolveGrindingPlanningBoardResource(item, 'alternate');
  return resource === null ? -1 : resources.indexOf(resource);
}

export function planningBoardPartFields(item: GrindingPlanningBoardItem) {
  return [item.fseiban.trim(), item.fhincd.trim(), item.productNo.trim()];
}

export function comparePlanningBoardDueThenProduct(left: GrindingPlanningBoardItem, right: GrindingPlanningBoardItem): number {
  return resolveGrindingPlanningBoardSortDueDate(left, 'alternate').localeCompare(resolveGrindingPlanningBoardSortDueDate(right, 'alternate')) ||
    (left.productNo ?? '').localeCompare(right.productNo ?? '');
}

export function resolveGrindingPlanningBoardRank(
  item: GrindingPlanningBoardItem,
  allocation: PlanningBoardAllocation
): number | null {
  return allocation === 'alternate' ? item.alternateRank : item.originalRank;
}

export function comparePlanningBoardBarOrder(left: GrindingPlanningBoardBar, right: GrindingPlanningBoardBar, enteredFirst = false): number {
  return compareNullableIsoDate(planningBoardRankBand(left, enteredFirst), planningBoardRankBand(right, enteredFirst)) ||
    (left.alternateRank ?? Infinity) - (right.alternateRank ?? Infinity);
}

export function sortMixedPlanningBoardLane(lane: GrindingPlanningBoardBar[]) {
  const enteredFirst = laneHasEnteredPiece(lane);
  return lane.sort((left, right) => comparePlanningBoardBarOrder(left, right, enteredFirst));
}

export function compareGrindingPlanningBoardItems(
  left: GrindingPlanningBoardItem,
  right: GrindingPlanningBoardItem,
  seibanOrder: ReadonlyMap<string, number>,
  allocation: PlanningBoardAllocation,
  view: GrindingPlanningBoardView = 'seiban',
  rightOrder = seibanOrder
): number {
  if (view === 'resource' && allocation === 'alternate') {
    const band = compareNullableIsoDate(planningBoardRankBand(left, true), planningBoardRankBand(right, true));
    if (band !== 0) return band;
    const leftRank = resolveGrindingPlanningBoardRank(left, allocation) ?? UNKNOWN_ORDER;
    const rightRank = resolveGrindingPlanningBoardRank(right, allocation) ?? UNKNOWN_ORDER;
    if (leftRank !== rightRank) return leftRank - rightRank;
  }

  const leftSeibanOrder = seibanOrder.get(left.fseiban) ?? UNKNOWN_ORDER;
  const rightSeibanOrder = rightOrder.get(right.fseiban) ?? UNKNOWN_ORDER;
  if (leftSeibanOrder !== rightSeibanOrder) return leftSeibanOrder - rightSeibanOrder;

  // Keep unregistered serials from interleaving by date or rank.
  if (leftSeibanOrder === UNKNOWN_ORDER) {
    const seibanComparison = compareText(left.fseiban, right.fseiban);
    if (seibanComparison !== 0) return seibanComparison;
  }

  const dueComparison = compareNullableIsoDate(
    resolveGrindingPlanningBoardDueDate(left, allocation),
    resolveGrindingPlanningBoardDueDate(right, allocation)
  );
  if (dueComparison !== 0) return dueComparison;

  const leftRank = resolveGrindingPlanningBoardRank(left, allocation) ?? UNKNOWN_ORDER;
  const rightRank = resolveGrindingPlanningBoardRank(right, allocation) ?? UNKNOWN_ORDER;
  if (leftRank !== rightRank) return leftRank - rightRank;

  return (
    compareText(left.fseiban, right.fseiban) ||
    compareText(left.productNo, right.productNo) ||
    compareProcessOrder(left.processOrder, right.processOrder) ||
    compareText(left.fhincd, right.fhincd) ||
    comparePlanningBoardItemPosition(left, right)
  );
}

type ProcessOrders = Partial<Pick<GrindingPlanningBoardResponse, 'category' | 'resourceCategories' | 'processStates'>>;

export function planningBoardResourceState(board: ProcessOrders | undefined, resource: string) {
  const process = board?.category === 'all' ? board.resourceCategories?.[resource] : undefined;
  return process && board?.processStates?.[process];
}

export function activePlanningBoardItem(board: ProcessOrders & {
  allocation: PlanningBoardAllocation; activeFseibans?: ReadonlySet<string>;
}) {
  const fallback = (item: GrindingPlanningBoardItem) => board.activeFseibans?.has(item.fseiban) ?? true;
  if (board.category !== 'all' || !board.processStates) return fallback;
  const checked = new Map(Object.values(board.processStates).map(state => {
    const active = new Set(state.registeredFseibans);
    for (const value of state.uncheckedFseibans) active.delete(value);
    return [state, active] as const;
  }));
  return (item: GrindingPlanningBoardItem) => {
    const resource = resolveGrindingPlanningBoardResource(item, board.allocation);
    const state = resource && planningBoardResourceState(board, resource);
    return state ? checked.get(state)!.has(item.fseiban) : fallback(item);
  };
}

export function sortGrindingPlanningBoardItems(
  items: readonly GrindingPlanningBoardItem[],
  seibanOrder: readonly string[],
  view: GrindingPlanningBoardView,
  allocation: PlanningBoardAllocation,
  board?: ProcessOrders
): GrindingPlanningBoardItem[] {
  const ranks = (order: readonly string[]) => new Map(order.map((fseiban, index) => [fseiban, index] as const));
  const merged = ranks(seibanOrder);
  if (view !== 'resource' || (allocation !== 'alternate' && board?.category !== 'all')) {
    return items.slice().sort((left, right) => compareGrindingPlanningBoardItems(left, right, merged, allocation, view));
  }
  const byOrder = new Map<readonly string[], Map<string, number>>();
  const itemRanks = (item: GrindingPlanningBoardItem) => {
    if (board?.category !== 'all' || !board.processStates) return merged;
    const resource = resolveGrindingPlanningBoardResource(item, allocation) ?? '未設定';
    const order = planningBoardResourceState(board, resource)?.registeredFseibans;
    if (!order) return merged;
    if (!byOrder.has(order)) byOrder.set(order, ranks(order));
    return byOrder.get(order)!;
  };
  // Resolve process-specific orders and the leading resource keys once per item.
  const keyed = items.map(item => ({
    item, order: itemRanks(item),
    band: allocation === 'alternate' ? planningBoardRankBand(item, true) : null,
    rank: allocation === 'alternate' ? item.alternateRank ?? UNKNOWN_ORDER : 0
  }));
  return keyed.sort((a, b) => compareNullableIsoDate(a.band, b.band) || a.rank - b.rank ||
    compareGrindingPlanningBoardItems(a.item, b.item, a.order, allocation, 'seiban', b.order)
  ).map(entry => entry.item);
}

/** The unfinished bars of one machine in the order its lane shows them. */
export function planningBoardLaneBars(
  resourceCd: string,
  items: readonly GrindingPlanningBoardItem[],
  testBars: readonly GrindingPlanningBoardTestBar[] | undefined,
  seibanOrder: readonly string[],
  board?: ProcessOrders,
  allocation: PlanningBoardAllocation = 'alternate'
): GrindingPlanningBoardBar[] {
  const normal = sortGrindingPlanningBoardItems(items.filter(item => !item.isCompleted && !item.standardHoursMissing &&
    (resolveGrindingPlanningBoardResource(item, allocation) ?? '未設定') === resourceCd), seibanOrder, 'resource', allocation, board);
  const tests = testBars?.filter(bar => !bar.isCompleted && !bar.deletedAt && bar.resourceCd === resourceCd);
  return tests?.length ? sortMixedPlanningBoardLane([...normal, ...tests]) : normal;
}
