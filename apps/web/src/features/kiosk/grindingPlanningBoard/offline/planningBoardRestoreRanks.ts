import { restoreGroups } from '../planningBoardPlacements';

import type { OutboxData, Result } from './planningBoardOutbox';

export type MovedPositions = NonNullable<Result['restorePositions']>;

export function rewriteRestorePositions(data: OutboxData) {
  const referenced = new Set<string>();
  for (const undo of data.operations) {
    if ((undo.operationType !== 'overrides' && undo.operationType !== 'placements') || !undo.restoresMove) continue;
    referenced.add(undo.restoresMove);
    if (undo.state !== 'pending' || undo.firstSentAt != null) continue;

    const positions = data.movedPositions?.[undo.restoresMove];
    if (undo.operationType === 'placements') {
      if (!undo.rebuildCount) undo.payload.placements = restoreGroups(undo.payload.placements, positions);
      continue;
    }
    for (const patch of undo.payload.items) {
      // A move whose answer was lost has no server position; the neighbours this device saw stand in for it.
      if (patch.resourceCd !== undefined) patch.restorePosition = positions?.[patch.itemId] ?? patch.restorePosition;
    }
  }
  if (data.movedPositions) {
    for (const key of Object.keys(data.movedPositions).slice(0, -200)) {
      if (!referenced.has(key)) delete data.movedPositions[key];
    }
  }
}
