import { comparePlanningBoardOpStart } from './sortGrindingPlanningBoardItems';

import type { GrindingPlanningBoardItem, SessakuPieceOpMergeRequest, SessakuPieceOpSplitRequest, SessakuPiecesMutationResponse } from '@raspi-system/shared-types';

export class PieceOperationBlockedError extends Error {
  constructor(message: string, readonly failure = false) { super(message); }
}

// Show the returned pieces in place of the parent's old bars.
export function withPieceOpResult<T extends GrindingPlanningBoardItem>(items: T[], result: SessakuPiecesMutationResponse) {
  const { parentItemId, pieceSetVersion } = result;
  const pieces = result.pieces.length || !result.parentItem ? result.pieces : [result.parentItem];
  if (!pieces.length) return items;
  const previous = new Map(items.filter((item) => item.itemId === parentItemId || item.parentItemId === parentItemId).map((item) => [item.itemId, item]));
  return [...items.filter((item) => !previous.has(item.itemId)), ...pieces.map((piece) => {
    const sameItem = previous.get(piece.itemId);
    const readFields = sameItem ?? previous.get(parentItemId) ?? (piece.itemId === parentItemId ? previous.values().next().value : undefined);
    return { ...piece, pieceSetVersion,
      arrived: piece.arrived ?? readFields?.arrived,
      waitingForPair: piece.waitingForPair ?? readFields?.waitingForPair,
      isFirstProcess: piece.isFirstProcess ?? readFields?.isFirstProcess,
      firstProcessState: piece.firstProcessState ?? readFields?.firstProcessState,
      manualArrivalDate: piece.manualArrivalDate ?? readFields?.manualArrivalDate,
      arrivedWithoutManual: piece.arrivedWithoutManual ?? readFields?.arrivedWithoutManual,
      materialArrivalStatus: piece.materialArrivalStatus ?? readFields?.materialArrivalStatus,
      materialArrivalBasis: piece.materialArrivalBasis ?? readFields?.materialArrivalBasis,
      placement: piece.placement ?? readFields?.placement,
      lslhSurface: readFields?.lslhSurface ?? piece.lslhSurface,
      afterLslhSurface: piece.afterLslhSurface ?? readFields?.afterLslhSurface,
      sendOutDestinationName: piece.sendOutDestinationName ?? readFields?.sendOutDestinationName,
      completedAt: piece.completedAt ?? (piece.isCompleted ? sameItem?.completedAt : undefined),
      // Mounts are stored against the exact item ID and disappear on completion or a resource change.
      ...(!piece.isCompleted && sameItem?.mountedResourceCd && sameItem.mountedResourceCd === piece.effectiveResourceCd ? {
        mountedResourceCd: piece.mountedResourceCd ?? sameItem.mountedResourceCd,
        mountedPalletNo: piece.mountedPalletNo ?? sameItem.mountedPalletNo,
        countingStartedAt: piece.countingStartedAt ?? sameItem.countingStartedAt
      } : {})
    };
  })];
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
