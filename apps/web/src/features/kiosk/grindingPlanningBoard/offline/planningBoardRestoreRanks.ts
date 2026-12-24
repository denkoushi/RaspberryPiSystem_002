import type { OutboxData, Result } from './planningBoardOutbox';

export type MovedPositions = NonNullable<Result['restorePositions']>;

export function rewriteRestorePositions(data: OutboxData) {
  const referenced = new Set<string>();
  for (const undo of data.operations) {
    if (undo.operationType !== 'overrides' || !undo.restoresMove) continue;
    referenced.add(undo.restoresMove);
    if (undo.state !== 'pending' || undo.firstSentAt != null) continue;

    const positions = data.movedPositions?.[undo.restoresMove];
    for (const patch of undo.payload.items) {
      if (patch.resourceCd !== undefined) patch.restorePosition = positions?.[patch.itemId];
    }
  }
  if (data.movedPositions) {
    for (const key of Object.keys(data.movedPositions).slice(0, -200)) {
      if (!referenced.has(key)) delete data.movedPositions[key];
    }
  }
}
