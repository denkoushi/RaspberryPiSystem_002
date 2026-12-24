import { project, sameScope, scopeKey } from './planningBoardProjection';

import type { OutboxData } from './planningBoardOutbox';
import type { GrindingPlanningBoardResponse as Board, PlanningBoardOperation as Operation } from '@raspi-system/shared-types';

export type MovedRanks = Record<string, Pick<Board['items'][number], 'effectiveResourceCd' | 'originalResourceCd' | 'alternateRank'>>;

function ranksBeforeMove(op: Operation, board: Board): MovedRanks {
  const ids = new Set(op.operationType === 'resource-move' ? [op.payload.move.itemId]
    : op.operationType === 'overrides' ? op.payload.items.filter(i => i.resourceCd !== undefined).map(i => i.itemId) : []);
  return Object.fromEntries(board.items.filter(i => ids.has(i.itemId)).map(
    ({ itemId, effectiveResourceCd, originalResourceCd, alternateRank }) =>
      [itemId, { effectiveResourceCd, originalResourceCd, alternateRank }]
  ));
}

export function rememberMovedRanks(data: OutboxData, op: Operation, base: Board) {
  if ('moveKey' in op && op.moveKey) {
    (data.movedRanks ??= {})[op.moveKey] = ranksBeforeMove(op, base);
  }
}

/**
 * While an order edit is unsent, the screen numbers only the visible bars, so an undo may carry that number.
 * Replace it with the rank the bar really had when it left, or drop it when that rank is unknown.
 */
export function rewriteRestoreRanks(data: OutboxData) {
  const referenced = new Set<string>();
  for (const undo of data.operations) {
    if (undo.operationType !== 'overrides' || !undo.restoresMove) continue;
    referenced.add(undo.restoresMove);
    if (undo.state !== 'pending' || undo.firstSentAt != null) continue;

    const move = data.operations.find(op => 'moveKey' in op && op.moveKey === undo.restoresMove);
    let ranks = data.movedRanks?.[undo.restoresMove];
    if (move) {
      const board = data.bases[scopeKey(move)];
      const earlier = data.operations.filter(op => op.sequence < move.sequence && sameScope(op, move));
      ranks = board ? ranksBeforeMove(move, project({ ...move, board }, earlier)) : undefined;
    }
    for (const patch of undo.payload.items) {
      if (patch.resourceCd === undefined) continue;
      const row = ranks?.[patch.itemId];
      if (row?.alternateRank != null &&
          (row.effectiveResourceCd ?? row.originalResourceCd) === (patch.resourceCd ?? row.originalResourceCd)) {
        patch.restoreRank = row.alternateRank;
      } else {
        delete patch.restoreRank;
      }
    }
  }
  if (data.movedRanks) {
    for (const key of Object.keys(data.movedRanks).slice(0, -200)) {
      if (!referenced.has(key)) delete data.movedRanks[key];
    }
  }
}
