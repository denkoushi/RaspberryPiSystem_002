import { readMissingStandardHoursBoardRows } from '../missing-standard-hours-process.js';
import { Prisma } from '@prisma/client';

import { logger } from '../../../lib/logger.js';
import { isSerializationFailure } from '../../../lib/serialization-failure.js';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { projectGrindingPlanningBoard } from '../grinding-planning-board-projection.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { readSessakuPieceSets } from '../sessaku-pieces/piece-key.js';
import { asRowData, isCategoryResource, valueAsString } from './shared.js';
import { readRowDetails, readWinnerRowsByFseibans } from './source.js';
import { lockState, stateOrder } from './state.js';
import { saveSeibanOrderInTransaction } from './write.js';

/** Called after schedule ingest and completion sync, never from a board read. */
export async function pruneCompletedGrindingPlanningBoardSeibans(): Promise<void> {
  const boards = await prisma.productionScheduleGrindingPlanningBoardState.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID }, select: { siteKey: true, seibanOrder: true }
  });
  for (const board of boards) {
    try {
      await pruneBoard(board.siteKey, stateOrder(board));
    } catch (error) {
      // One failing site must not stop the other boards from being pruned.
      logger.error({ err: error, siteKey: board.siteKey }, '[pruneCompletedGrindingPlanningBoardSeibans] site prune failed');
    }
  }
}

type MachiningCompletion = 'unfinished' | 'completed' | 'no-machining';

export async function readMachiningCompletionBySeiban(siteKey: string, order: readonly string[]): Promise<Map<string, MachiningCompletion>> {
  const completion = new Map<string, MachiningCompletion>(order.map((fseiban) => [fseiban, 'no-machining']));
  if (order.length === 0) return completion;
  const policy = await getResourceCategoryPolicy({ siteKey });
  // Heavy reads stay outside the locking transaction, like the order write path.
  const rows = await readWinnerRowsByFseibans(prisma, order);
  const details = await readRowDetails(prisma, rows.map((row) => row.id));
  const pieceSets = await readSessakuPieceSets(prisma, rows);
  // Match the board's process-part population; machine rows cannot prove completion.
  const isMachineRow = (rowData: unknown) => /^(MH|SH)/.test(valueAsString(asRowData(rowData), 'FHINCD').trim().toUpperCase());
  const parts = rows.filter((row) => !isMachineRow(row.rowData));
  const { allItems } = projectGrindingPlanningBoard({
    missingStandardHoursRows: (await readMissingStandardHoursBoardRows(prisma)).filter((row) =>
      completion.has(valueAsString(asRowData(row.rowData), 'FSEIBAN')) && !isMachineRow(row.rowData)),
    rows: parts, details, pieceSets, includePieces: true, ranks: { rows: new Map() }, overrides: new Map(),
    category: 'all', allocation: 'original', seibanOrder: order,
    isResourceInCategory: (resourceCd, category) => isCategoryResource(resourceCd, category, policy)
  });
  for (const row of parts) {
    const data = asRowData(row.rowData);
    if (isCategoryResource(valueAsString(data, 'FSIGENCD'), 'all', policy) && !details.has(row.id)) {
      completion.set(valueAsString(data, 'FSEIBAN'), 'unfinished');
    }
  }
  for (const item of allItems) {
    if (completion.get(item.fseiban) !== 'unfinished') {
      completion.set(item.fseiban, item.isCompleted ? 'completed' : 'unfinished');
    }
  }
  return completion;
}

async function findCompletedSeibans(siteKey: string, order: string[]): Promise<Set<string>> {
  const completion = await readMachiningCompletionBySeiban(siteKey, order);
  return new Set([...completion].filter(([, status]) => status === 'completed').map(([fseiban]) => fseiban));
}

async function pruneBoard(siteKey: string, snapshotOrder: string[]): Promise<void> {
  const completed = await findCompletedSeibans(siteKey, snapshotOrder);
  if (completed.size === 0) return;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await prisma.$transaction(async (client) => {
        const state = await lockState(client, siteKey);
        const order = stateOrder(state);
        // Seibans added after the snapshot were not judged, so they are never in `completed`.
        if (!order.some((fseiban) => completed.has(fseiban))) return;
        await saveSeibanOrderInTransaction(client, state, order.filter((fseiban) => !completed.has(fseiban)));
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
      return;
    } catch (error) {
      if (!isSerializationFailure(error) || attempt === 1) throw error;
    }
  }
}
