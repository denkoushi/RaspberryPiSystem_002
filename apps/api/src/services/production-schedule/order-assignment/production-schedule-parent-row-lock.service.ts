import type { Prisma } from '@prisma/client';

const LOCK_SLOTS = 1024;

export async function acquireProductionScheduleParentRowLockInTransaction(
  tx: Prisma.TransactionClient,
  parentCsvDashboardRowId: string
): Promise<void> {
  await acquireProductionScheduleParentRowLocksInTransaction(tx, [parentCsvDashboardRowId]);
}

/** Lock all rows at once in slot order. Later calls may only repeat held slots. */
export async function acquireProductionScheduleParentRowLocksInTransaction(
  tx: Prisma.TransactionClient,
  parentCsvDashboardRowIds: string[]
): Promise<void> {
  if (!parentCsvDashboardRowIds.length) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('production-schedule-parent-row'), slot)
    FROM (SELECT DISTINCT (hashtextextended(id, 0) & ${LOCK_SLOTS - 1})::int AS slot
      FROM unnest(${parentCsvDashboardRowIds}::text[]) AS id ORDER BY slot) AS row_locks`;
}
