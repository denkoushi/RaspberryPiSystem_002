import type { GrindingPlanningBoardResourceMoveRequest, GrindingPlanningBoardResourceMoveResponse } from '@raspi-system/shared-types';
import { logger } from '../../../lib/logger.js';
import { prisma } from '../../../lib/prisma.js';
import type { BoardOperation } from './board-transaction.js';
import { readMovedLaneItems } from './read.js';
import { saveGrindingPlanningBoardResourceMove } from './write.js';

export async function updateGrindingPlanningBoardResourceMove(params: { siteKey: string } & GrindingPlanningBoardResourceMoveRequest, op?: BoardOperation): Promise<GrindingPlanningBoardResourceMoveResponse> {
  const { result, prepareLane } = await saveGrindingPlanningBoardResourceMove(params, op);
  // The ledger stores only the basic acknowledgement. Never re-project a replay against a later board.
  if (!prepareLane || op?.replayed) return result;
  try {
    const { saved, resource, rows } = prepareLane();
    const items = await readMovedLaneItems(prisma, params.siteKey, params.laneCategory ?? 'all', saved, resource, rows);
    return items ? { ...result, items, completeLaneItems: true } : result;
  } catch (err) {
    logger.warn({ err, siteKey: params.siteKey }, 'Planning board resource move display read failed after commit');
    return result;
  }
}
