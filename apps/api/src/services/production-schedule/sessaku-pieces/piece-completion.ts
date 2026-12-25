import type { PieceSyncWinner } from './piece-sync-filter.js';
import type { Prisma } from '@prisma/client';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { dueManagementLearningEventRepository } from '../due-management-learning-event.repository.js';
import { releaseOrderAssignmentAtLocation } from '../order-assignment/order-assignment-release.repository.js';
import { findSessakuPieceWinner, isGrindingPieceKey, readSessakuPieceSet, type SessakuPieceSet, type SessakuPieceLogicalKey } from './piece-key.js';

export function aggregateSessakuPieceCompletion(pieces: readonly { isCompleted: boolean; quantity: number }[], externalCompleted: boolean, plannedQuantity: number | null = null): boolean {
  if (!pieces.length) return false;
  if (externalCompleted) return true;
  // Publication may restore a winner before its missing unfinished pieces are recreated.
  if (plannedQuantity != null && Number.isSafeInteger(plannedQuantity) && plannedQuantity <= 2_147_483_647 && pieces.reduce((total, piece) => total + piece.quantity, 0) < plannedQuantity) return false;
  return pieces.every((piece) => piece.isCompleted);
}

export function pieceProgressPlan(set: SessakuPieceSet, external: boolean, previous: boolean | undefined, plannedQuantity: number | null) {
  if (!set.pieces.length && set.sourcePieceSetId && previous) return { isCompleted: true, write: false };
  const isCompleted = aggregateSessakuPieceCompletion(set.pieces, external, plannedQuantity ?? set.plannedQuantity);
  // No record already means incomplete.
  return { isCompleted, write: (previous ?? false) !== isCompleted };
}

/** Caller holds the logical lock. All piece-derived Progress writes go through this function. */
export async function reconcileSessakuPieceProgress(tx: Prisma.TransactionClient, key: SessakuPieceLogicalKey, options: { winner?: PieceSyncWinner; emptyIsIncomplete?: boolean; source?: {
  set: Awaited<ReturnType<typeof readSessakuPieceSet>>; rowId: string; externallyCompleted: boolean;
  previousCompleted: boolean | null; plannedQuantity: number | null;
} } = {}) {
  // Split/merge already read these facts under the same logical and parent-row locks.
  const set = options.source ? options.source.set : await readSessakuPieceSet(tx, key);
  if (set && !set.pieces.length && isGrindingPieceKey(key)) return null;
  const winner = options.source ? { id: options.source.rowId } : options.winner ?? await findSessakuPieceWinner(tx, key);
  if (!set || !winner || (!set.pieces.length && !options.emptyIsIncomplete)) return null;
  const [external, previous, supplement] = options.source ? [
    { isExternallyCompleted: options.source.externallyCompleted },
    options.source.previousCompleted === null ? null : { isCompleted: options.source.previousCompleted },
    { plannedQuantity: options.source.plannedQuantity }
  ] as const : await Promise.all([
    options.winner ? { isExternallyCompleted: options.winner.external } : tx.productionScheduleExternalCompletion.findUnique({ where: { csvDashboardRowId: winner.id } }),
    tx.productionScheduleProgress.findUnique({ where: { csvDashboardRowId: winner.id } }),
    options.winner ?? tx.productionScheduleOrderSupplement.findUnique({ where: { csvDashboardRowId: winner.id }, select: { plannedQuantity: true } })
  ]);
  const { isCompleted, write } = pieceProgressPlan(set, external?.isExternallyCompleted === true, previous?.isCompleted, supplement?.plannedQuantity ?? null);
  if (write) {
    // Release the order slots before changing Progress and clearing the mount.
    const assignments = isCompleted
      ? await tx.productionScheduleOrderAssignment.findMany({ where: { csvDashboardRowId: winner.id }, orderBy: { location: 'asc' } })
      : [];
    for (const assignment of assignments) {
      await releaseOrderAssignmentAtLocation(tx, { csvDashboardRowId: winner.id, location: assignment.location });
    }
    await tx.productionScheduleProgress.upsert({
      where: { csvDashboardRowId: winner.id },
      create: { csvDashboardRowId: winner.id, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, isCompleted },
      update: { isCompleted }
    });
    if (isCompleted) {
      await dueManagementLearningEventRepository.saveOutcomeEvent({
        locationKey: assignments[0]?.location ?? 'shared', eventType: 'manual_complete_set',
        csvDashboardRowId: winner.id, fseiban: key.fseiban, isCompleted: true, occurredAt: new Date(),
        metadata: { from: 'sessaku_piece_completion' }
      }, tx);
    }
  }
  return { sourceRowId: winner.id, parentIsCompleted: isCompleted };
}
