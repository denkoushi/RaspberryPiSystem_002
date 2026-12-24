import { Prisma } from '@prisma/client';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID, PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID } from '../constants.js';

// The only definition of the row inputs outside the leaderboard token and presence. The board generation and the
// moved-lane response both build on it, so a new input cannot reach one and miss the other.
export const rowInputColumns = Prisma.sql`
  (SELECT COUNT(*)::int FROM "ProductionSchedulePartProcessingType" WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "partProcessingTypeCount",
  (SELECT MAX("updatedAt") FROM "ProductionSchedulePartProcessingType" WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "partProcessingTypeUpdatedAt",
  (SELECT COUNT(*)::int FROM "ProductionScheduleFkojunstMailStatus" WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "fkmailCount",
  -- An operator's edit committed after a newer one moves neither the row count nor MAX(updatedAt), so hash these small
  -- tables whole (about 20ms together in production, 2026-12).
  JSONB_BUILD_ARRAY(
    (SELECT SUM(hashtextextended(ROW(t.*)::text, 0)) FROM "ProductionScheduleProgress" t
      WHERE t."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND t."isCompleted"),
    (SELECT SUM(hashtextextended(ROW(t.*)::text, 0)) FROM "ProductionScheduleRowNote" t
      WHERE t."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}),
    (SELECT SUM(hashtextextended(ROW(t.*)::text, 0)) FROM "ProductionScheduleSeibanDueDate" t
      WHERE t."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}),
    (SELECT SUM(hashtextextended(ROW(t.*)::text, 0)) FROM "ProductionScheduleSeibanProcessingDueDate" t
      WHERE t."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID})
  )::text AS "rowEditFingerprint"`;

export type RowInputColumns = {
  partProcessingTypeCount: number; partProcessingTypeUpdatedAt: Date | null;
  fkmailCount: number; rowEditFingerprint: string;
};

/** Completes the columns above, read by the caller's own query, with the two master tables. */
export async function completeRowInputGeneration(columns: Promise<RowInputColumns[]>, client: Prisma.TransactionClient = prisma) {
  const [[row], resources, machineNames] = await Promise.all([
    columns,
    client.productionScheduleResourceMaster.aggregate({ _count: { _all: true }, _max: { updatedAt: true } }),
    client.productionScheduleSeibanMachineNameSupplement.aggregate({
      where: { sourceCsvDashboardId: PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID },
      _count: { _all: true }, _max: { updatedAt: true }
    })
  ]);
  return {
    partProcessingTypeCount: row?.partProcessingTypeCount ?? 0,
    partProcessingTypeUpdatedAt: row?.partProcessingTypeUpdatedAt?.toISOString() ?? '',
    fkmailCount: row?.fkmailCount ?? 0,
    rowEditFingerprint: row?.rowEditFingerprint ?? '',
    resourceCount: resources._count._all,
    resourceUpdatedAt: resources._max.updatedAt?.toISOString() ?? '',
    machineNameCount: machineNames._count._all,
    machineNameUpdatedAt: machineNames._max.updatedAt?.toISOString() ?? ''
  };
}

export const readRowInputGeneration = () =>
  completeRowInputGeneration(prisma.$queryRaw<RowInputColumns[]>(Prisma.sql`SELECT ${rowInputColumns}`));
