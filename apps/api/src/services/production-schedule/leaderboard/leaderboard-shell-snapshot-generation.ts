import { Prisma } from '@prisma/client';

import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { fetchFkojunstStatusMailGenerationRevision } from '../fkojunst-status-mail-generation-revision.js';

type SnapshotMainAndAuxGenerationRow = {
  rowsRevision: bigint | null;
  excelDueUpdatedAt?: Date | null;
  excelDueCount?: bigint;
  orderAssignmentUpdatedAt: Date | null;
  globalRowRankUpdatedAt: Date | null;
  rowNoteCount: bigint;
  rowNoteUpdatedAt: Date | null;
  progressCount: bigint;
  progressUpdatedAt: Date | null;
  externalCompletionCount: bigint;
  externalCompletionUpdatedAt: Date | null;
  fkstUpdatedAt: Date | null;
  fkmailCount: bigint;
  fkmailUpdatedAt: Date | null;
  orderSupplementCount: bigint;
  orderSupplementUpdatedAt: Date | null;
  seibanDueDateUpdatedAt: Date | null;
  seibanProcessingDueDateUpdatedAt: Date | null;
  resourceCategoryUpdatedAt: Date | null;
  resourceCodeMappingUpdatedAt: Date | null;
};

function normalizeDate(value: Date | null | undefined): string {
  return value instanceof Date ? value.toISOString() : '';
}

export type ReadLeaderboardShellSnapshotGenerationTokenOptions = {
  client?: Prisma.TransactionClient;
  /** materialize が直前に読んだ raw mail revision。指定時は同じ revision を token に使う。 */
  fkojunstStatusMailRowsRevision?: string;
};

export type LeaderboardShellSnapshotGenerationTokenDetails = {
  generationToken: string;
  fkojunstStatusMailRowsRevision: string;
};

async function readMainAndAuxGenerationRow(client: Prisma.TransactionClient = prisma): Promise<SnapshotMainAndAuxGenerationRow[]> {
  return client.$queryRaw<SnapshotMainAndAuxGenerationRow[]>(Prisma.sql`
    SELECT
      (SELECT MAX("updatedAt") FROM "ProductionScheduleDScheduleMinutes"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "excelDueUpdatedAt",
      (SELECT COUNT(*)::bigint FROM "ProductionScheduleDScheduleMinutes"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "excelDueCount",
      (SELECT "revision"
       FROM "CsvDashboardRawRevision"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "rowsRevision",
      (SELECT MAX("updatedAt")
       FROM "ProductionScheduleOrderAssignment"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "orderAssignmentUpdatedAt",
      (SELECT MAX("updatedAt")
       FROM "ProductionScheduleGlobalRowRank"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "globalRowRankUpdatedAt",
      (SELECT COUNT(*)::bigint
       FROM "ProductionScheduleRowNote"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "rowNoteCount",
      (SELECT MAX("updatedAt")
       FROM "ProductionScheduleRowNote"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "rowNoteUpdatedAt",
      (SELECT COUNT(*)::bigint
       FROM "ProductionScheduleProgress"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "progressCount",
      (SELECT MAX("updatedAt")
       FROM "ProductionScheduleProgress"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "progressUpdatedAt",
      (SELECT COUNT(*)::bigint
       FROM "ProductionScheduleExternalCompletion"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "externalCompletionCount",
      (SELECT MAX("updatedAt")
       FROM "ProductionScheduleExternalCompletion"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "externalCompletionUpdatedAt",
      (SELECT MAX("updatedAt")
       FROM "ProductionScheduleFkojunstStatus"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "fkstUpdatedAt",
      (SELECT COUNT(*)::bigint
       FROM "ProductionScheduleFkojunstMailStatus"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "fkmailCount",
      (SELECT MAX("updatedAt")
       FROM "ProductionScheduleFkojunstMailStatus"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "fkmailUpdatedAt",
      (SELECT COUNT(*)::bigint
       FROM "ProductionScheduleOrderSupplement"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "orderSupplementCount",
      (SELECT MAX("updatedAt")
       FROM "ProductionScheduleOrderSupplement"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "orderSupplementUpdatedAt",
      (SELECT MAX("updatedAt")
       FROM "ProductionScheduleSeibanDueDate"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "seibanDueDateUpdatedAt",
      (SELECT MAX("updatedAt")
       FROM "ProductionScheduleSeibanProcessingDueDate"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "seibanProcessingDueDateUpdatedAt",
      (SELECT MAX("updatedAt")
       FROM "ProductionScheduleResourceCategoryConfig"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "resourceCategoryUpdatedAt",
      (SELECT MAX("updatedAt")
       FROM "ProductionScheduleResourceCodeMapping"
       WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "resourceCodeMappingUpdatedAt"
  `);
}

function leaderboardGenerationParts(params: {
  row: SnapshotMainAndAuxGenerationRow | undefined;
  fkojunstStatusMailRowsRevision: string;
}) {
  const { row, fkojunstStatusMailRowsRevision } = params;
  if (row?.rowsRevision == null) {
    throw new Error(
      `[ProductionScheduleGenerationRevision] raw revision row is missing for dashboard ${PRODUCTION_SCHEDULE_DASHBOARD_ID}`
    );
  }
  return {
    payloadVersion: 2,
    rowsRevision: String(row.rowsRevision),
    ...(row.excelDueUpdatedAt || row.excelDueCount ? {
      excelDueUpdatedAt: normalizeDate(row.excelDueUpdatedAt),
      excelDueCount: String(row.excelDueCount ?? 0n)
    } : {}),
    fkojunstStatusMailRowsRevision,
    orderAssignmentUpdatedAt: normalizeDate(row?.orderAssignmentUpdatedAt),
    globalRowRankUpdatedAt: normalizeDate(row?.globalRowRankUpdatedAt),
    rowNoteCount: String(row?.rowNoteCount ?? 0n),
    rowNoteUpdatedAt: normalizeDate(row?.rowNoteUpdatedAt),
    progressCount: String(row?.progressCount ?? 0n),
    progressUpdatedAt: normalizeDate(row?.progressUpdatedAt),
    externalCompletionCount: String(row?.externalCompletionCount ?? 0n),
    externalCompletionUpdatedAt: normalizeDate(row?.externalCompletionUpdatedAt),
    fkstUpdatedAt: normalizeDate(row?.fkstUpdatedAt),
    fkmailCount: String(row?.fkmailCount ?? 0n),
    fkmailUpdatedAt: normalizeDate(row?.fkmailUpdatedAt),
    orderSupplementCount: String(row?.orderSupplementCount ?? 0n),
    orderSupplementUpdatedAt: normalizeDate(row?.orderSupplementUpdatedAt),
    seibanDueDateUpdatedAt: normalizeDate(row?.seibanDueDateUpdatedAt),
    seibanProcessingDueDateUpdatedAt: normalizeDate(row?.seibanProcessingDueDateUpdatedAt),
    resourceCategoryUpdatedAt: normalizeDate(row?.resourceCategoryUpdatedAt),
    resourceCodeMappingUpdatedAt: normalizeDate(row?.resourceCodeMappingUpdatedAt)
  };
}

export type LeaderboardGenerationParts = ReturnType<typeof leaderboardGenerationParts>;

/**
 * shell/continue 用世代トークン。集約 board 等では同一 HTTP リクエスト内 1 回読んで渡す。
 */
export async function resolveLeaderboardShellSnapshotGenerationToken(
  cachedGenerationToken?: string
): Promise<string> {
  if (cachedGenerationToken != null && cachedGenerationToken.length > 0) {
    return cachedGenerationToken;
  }
  return readLeaderboardShellSnapshotGenerationToken();
}

/**
 * shell/continue の整合を壊しうる更新を軽量トークン化する。
 * continue ではこの世代だけを再読込し、全件再計算なしで snapshot 失効を判定する。
 */
export async function readLeaderboardShellSnapshotGenerationToken(
  options?: ReadLeaderboardShellSnapshotGenerationTokenOptions
): Promise<string> {
  const details = await readLeaderboardShellSnapshotGenerationTokenDetails(options);
  return details.generationToken;
}

export async function readLeaderboardShellSnapshotGenerationTokenDetails(
  options?: ReadLeaderboardShellSnapshotGenerationTokenOptions
): Promise<LeaderboardShellSnapshotGenerationTokenDetails> {
  const explicitMailRevision = options?.fkojunstStatusMailRowsRevision?.trim();
  const [mainRows, fkojunstStatusMailRowsRevision] = await Promise.all([
    readMainAndAuxGenerationRow(options?.client),
    explicitMailRevision != null && explicitMailRevision.length > 0
      ? Promise.resolve(explicitMailRevision)
      : fetchFkojunstStatusMailGenerationRevision(options?.client ?? prisma)
  ]);
  const row = mainRows[0];

  return {
    generationToken: JSON.stringify(leaderboardGenerationParts({
      row,
      fkojunstStatusMailRowsRevision
    })),
    fkojunstStatusMailRowsRevision
  };
}

/**
 * 製番 planning board 用の世代 token（shell と同じ永続 raw mail revision を使う）。
 */
export async function readGrindingPlanningBoardSnapshotGenerationTokenDetails(client: Prisma.TransactionClient = prisma): Promise<LeaderboardShellSnapshotGenerationTokenDetails> {
  const [mainRows, fkojunstStatusMailGenerationRevision] = await Promise.all([
    readMainAndAuxGenerationRow(client),
    fetchFkojunstStatusMailGenerationRevision(client)
  ]);
  const row = mainRows[0];
  return {
    generationToken: JSON.stringify(leaderboardGenerationParts({
      row,
      fkojunstStatusMailRowsRevision: fkojunstStatusMailGenerationRevision
    })),
    fkojunstStatusMailRowsRevision: fkojunstStatusMailGenerationRevision
  };
}

export async function readGrindingPlanningBoardSnapshotGenerationToken(client: Prisma.TransactionClient = prisma): Promise<string> {
  return (await readGrindingPlanningBoardSnapshotGenerationTokenDetails(client)).generationToken;
}
