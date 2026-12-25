import type { Prisma } from '@prisma/client';

import { acquireProductionScheduleParentRowLocksInTransaction } from '../order-assignment/production-schedule-parent-row-lock.service.js';
import { lockSessakuPieceParts, type SessakuPieceLogicalKey } from '../sessaku-pieces/piece-key.js';
import { prelockPlanningSourceWrites } from './source-row-lock.js';
import { lockState } from './state.js';

/** Locks for saving or undoing an arrival, in the board's lock order. `sourceRowIds` must be sorted. */
export async function lockArrivalSources(client: Prisma.TransactionClient, siteKey: string, pieceKeys: SessakuPieceLogicalKey[], sourceRowIds: string[]): Promise<void> {
  await lockSessakuPieceParts(client, pieceKeys);
  if (pieceKeys.length) await lockState(client, siteKey);
  await acquireProductionScheduleParentRowLocksInTransaction(client, sourceRowIds);
  // Without pieces no board lock keeps lane saves out, so lock the rows too. With pieces that would invert the
  // import's order (rows, then parts).
  if (!pieceKeys.length) await prelockPlanningSourceWrites(client, sourceRowIds);
}
