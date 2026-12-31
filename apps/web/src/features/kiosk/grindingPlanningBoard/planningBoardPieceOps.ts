import { regroup } from './planningBoardSeibanGroups';
import { comparePlanningBoardOpStart } from './sortGrindingPlanningBoardItems';

import type { GrindingPlanningBoardItem, SessakuPieceOpMergeRequest, SessakuPieceOpSplitRequest, SessakuPiecesMutationResponse } from '@raspi-system/shared-types';

export class PieceOperationBlockedError extends Error {
  constructor(message: string, readonly failure = false) { super(message); }
}

// A save reply leaves out what only the board read fills in, so those values stay from the row read before.
function mergeReadFields<T extends GrindingPlanningBoardItem>(saved: T, readFields?: GrindingPlanningBoardItem, sameItem?: GrindingPlanningBoardItem): T {
  const known: Partial<GrindingPlanningBoardItem> = {
    machineName: saved.machineName || readFields?.machineName,
    arrived: saved.arrived ?? readFields?.arrived,
    waitingForPair: saved.waitingForPair ?? readFields?.waitingForPair,
    pairPartCode: saved.pairPartCode ?? readFields?.pairPartCode,
    isFirstProcess: saved.isFirstProcess ?? readFields?.isFirstProcess,
    firstProcessState: saved.firstProcessState ?? readFields?.firstProcessState,
    manualArrivalDate: saved.manualArrivalDate ?? readFields?.manualArrivalDate,
    arrivedWithoutManual: saved.arrivedWithoutManual ?? readFields?.arrivedWithoutManual,
    materialArrivalStatus: saved.materialArrivalStatus ?? readFields?.materialArrivalStatus,
    materialArrivalBasis: saved.materialArrivalBasis ?? readFields?.materialArrivalBasis,
    placement: saved.placement ?? readFields?.placement,
    lslhSurface: readFields?.lslhSurface ?? saved.lslhSurface,
    afterLslhSurface: saved.afterLslhSurface ?? readFields?.afterLslhSurface,
    sendOutDestinationName: saved.sendOutDestinationName ?? readFields?.sendOutDestinationName,
    completedAt: saved.completedAt ?? (saved.isCompleted ? sameItem?.completedAt : undefined),
    // Mounts are stored against the exact item ID and disappear on completion, a resource change or leaving the board.
    // A mount the reply does carry, including null, wins over the one read before.
    ...(!saved.isCompleted && sameItem?.mountedResourceCd && sameItem.mountedResourceCd === saved.effectiveResourceCd
      && (saved.mountedResourceCd === undefined || saved.mountedResourceCd === sameItem.mountedResourceCd)
      && !(saved.entered === false && sameItem.entered) ? {
      mountedResourceCd: saved.mountedResourceCd ?? sameItem.mountedResourceCd,
      mountedPalletNo: saved.mountedPalletNo === undefined ? sameItem.mountedPalletNo : saved.mountedPalletNo,
      countingStartedAt: saved.countingStartedAt === undefined ? sameItem.countingStartedAt : saved.countingStartedAt
    } : {})
  };
  const row = { ...saved };
  // The board response leaves out what it does not know. An undefined field would make the same row look changed.
  for (const key of Object.keys(known) as (keyof typeof known)[]) if (known[key] !== undefined) Object.assign(row, { [key]: known[key] });
  return row;
}

export function keepReadFields<T extends GrindingPlanningBoardItem>(saved: T, read: GrindingPlanningBoardItem): T {
  const row = mergeReadFields(saved, read, read);
  // Minutes per destination follow the quantity, so the read ones hold only while it is unchanged.
  if (row.ownRequiredMinutesByResource === undefined && read.ownRequiredMinutesByResource !== undefined &&
      row.quantity === read.quantity && row.plannedQuantity === read.plannedQuantity) row.ownRequiredMinutesByResource = read.ownRequiredMinutesByResource;
  return row;
}

// Show the returned pieces in place of the parent's old bars. Every pass over the board compares rows by position,
// so a returned piece keeps its row, and a new one joins right after the piece before it in the reply.
export function withPieceOpResult<T extends GrindingPlanningBoardItem>(items: T[], result: SessakuPiecesMutationResponse) {
  const { parentItemId, pieceSetVersion } = result;
  const pieces = result.pieces.length || !result.parentItem ? result.pieces : [result.parentItem];
  if (!pieces.length) return items;
  const previous = new Map(items.filter((item) => item.itemId === parentItemId || item.parentItemId === parentItemId).map((item) => [item.itemId, item]));
  // Rows by the piece on the board they follow. Those before the first one take the place of the parent's first bar.
  const saved = new Map<string | undefined, T[]>([[undefined, []]]);
  let place = saved.get(undefined)!;
  for (const piece of pieces) {
    const sameItem = previous.get(piece.itemId);
    const readFields = sameItem ?? previous.get(parentItemId) ?? (piece.itemId === parentItemId ? previous.values().next().value : undefined);
    const row = mergeReadFields({ ...piece, pieceSetVersion } as T, readFields, sameItem);
    if (sameItem) saved.set(piece.itemId, place = []);
    place.push(row);
  }
  const rows: T[] = [], removed: T[] = [], added: T[] = [];
  let first = true;
  const placeRows = (itemId?: string) => { for (const row of saved.get(itemId) ?? []) { rows.push(row); added.push(row); } };
  for (const item of items) {
    if (!previous.has(item.itemId)) { rows.push(item); continue; }
    removed.push(item);
    if (first) placeRows();
    first = false;
    placeRows(item.itemId);
  }
  if (first) placeRows();
  regroup(items, rows, removed, added);
  return rows;
}

export async function runPieceOpMutation(params: {
  item: GrindingPlanningBoardItem; fromOpNo?: number; previousItems: readonly GrindingPlanningBoardItem[];
  opSplit: (payload: SessakuPieceOpSplitRequest) => Promise<SessakuPiecesMutationResponse>;
  opMerge: (payload: SessakuPieceOpMergeRequest) => Promise<SessakuPiecesMutationResponse>;
}) {
  const { item, fromOpNo, previousItems } = params;
  const payload = { itemId: item.itemId, expectedPieceSetVersion: item.pieceSetVersion!, itemRevision: item.itemRevision };
  const response = await (fromOpNo == null ? params.opMerge(payload) : params.opSplit({ ...payload, fromOpNo }));
  const intervals = previousItems.filter((candidate) => candidate.pieceId === item.pieceId).sort(comparePlanningBoardOpStart);
  const previous = intervals[intervals.findIndex((candidate) => candidate.itemId === item.itemId) - 1];
  return {
    response: { ...response, parentItemId: item.parentItemId! },
    affectedItemIds: response.affectedItemIds ?? [],
    target: { itemId: fromOpNo == null ? previous?.itemId ?? `piece:${item.pieceId}` : `pieceops:${item.pieceId}:${fromOpNo}`, parentItemId: item.parentItemId! }
  };
}
