import { splitSupplementUpdates } from './order-supplement-sync.updates.js';
import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { growActiveFullSelfInspectionSessions } from '../part-measurement/self-inspection/full-count-growth.js';
import {
  dedupeSupplementRows,
  loadSupplementSourceRows,
  loadExistingSupplementsByKey,
  resolveSupplementWinners,
  buildReplacementCreateInputs,
  collectExpiredUnmatchedSupplementSourceRowIds,
  deleteExpiredUnmatchedSupplementSourceRows,
  runOrderSupplementReplacementTransaction,
} from './order-supplement-sync.pipeline.js';

/** @public API stable for callers / logs */
export type ProductionScheduleOrderSupplementSyncResult = import('./order-supplement-sync.pipeline.js').OrderSupplementSyncResult;

/**
 * Syncs `ProductionScheduleOrderSupplement` from the order-supplement CsvDashboard rows
 * onto the main production schedule dashboard (winner rows only).
 */
export class ProductionScheduleOrderSupplementSyncService {
  async syncFromSupplementDashboard(): Promise<ProductionScheduleOrderSupplementSyncResult> {
    const { scanned, normalizedRows } = await loadSupplementSourceRows(prisma);
    const dedupedRows = dedupeSupplementRows(normalizedRows);
    const { winnerIdByKey, fallbackMatches } = await resolveSupplementWinners(prisma, normalizedRows);
    const expiredUnmatchedSourceRowIds = collectExpiredUnmatchedSupplementSourceRowIds({
      normalizedRows,
      winnerIdByKey,
      now: new Date(),
    });
    const existingByKey = await loadExistingSupplementsByKey(prisma);
    const now = new Date();
    const plan = buildReplacementCreateInputs(
      dedupedRows,
      winnerIdByKey,
      existingByKey,
      now,
      fallbackMatches
    );

    const { updateInputs, lastSeenOnly, withoutSets } = await splitSupplementUpdates(
      prisma, plan.updateInputs, existingByKey, plan.pieceQuantityByRowId, now, plan.createInputs
    );
    const result = await runOrderSupplementReplacementTransaction(prisma, {
      scanned,
      normalized: dedupedRows.length,
      ...plan,
      withoutSets,
      updateInputs,
      lastSeenOnly,
    });
    // 指示数が増えた全数の検査へ、補助表の更新直後に数を反映する。
    const fullInspectionsGrown = await growActiveFullSelfInspectionSessions(prisma);

    let sourceRowsPruned = 0;
    try {
      sourceRowsPruned = await deleteExpiredUnmatchedSupplementSourceRows(
        prisma,
        expiredUnmatchedSourceRowIds
      );
    } catch (error) {
      logger.warn(
        { err: error, candidateCount: expiredUnmatchedSourceRowIds.length },
        '[ProductionScheduleOrderSupplementSyncService] Order supplement source retention cleanup failed'
      );
    }

    logger.info(
      { ...result, sourceRowsPruned, fullInspectionsGrown, fullUpdates: updateInputs.length, lastSeenOnly: lastSeenOnly.count },
      '[ProductionScheduleOrderSupplementSyncService] Order supplement sync completed'
    );
    return result;
  }
}
