import type { Prisma } from '@prisma/client';

import { ApiError } from '../../../lib/errors.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { acquireProductionScheduleParentRowLocksInTransaction } from '../order-assignment/production-schedule-parent-row-lock.service.js';

/** Prelock source rows in a consistent order before a batch can clear mounts or release order slots. */
export function prelockPlanningSourceWrites(client: Pick<Prisma.TransactionClient, '$executeRaw'>, rowIds: string[]) {
  return client.$executeRaw`
    SELECT "id" FROM "CsvDashboardRow"
    WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND "id" = ANY(${rowIds}::text[])
    ORDER BY "id" FOR NO KEY UPDATE
  `;
}

/** Lock parent rows in sorted order (advisory, then FOR UPDATE); 409 when any row has vanished. */
export async function lockPlanningSourceRows(client: Prisma.TransactionClient, sortedRowIds: readonly string[], allowMissing = false): Promise<void> {
  if (!sortedRowIds.length) return;
  const ids = [...sortedRowIds];
  await acquireProductionScheduleParentRowLocksInTransaction(client, ids);
  const locked = await client.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "CsvDashboardRow" WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND "id" = ANY(${ids}::text[]) ORDER BY "id" FOR UPDATE`;
  const lockedIds = new Set(locked.map((row) => row.id));
  if (!allowMissing && ids.some((id) => !lockedIds.has(id))) throw new ApiError(409, '元行が消滅しています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
}

// The timing pass can update mounted rows without the State lock and flush at
// commit. Acquire these rows before the flush gate if the save can write them.
export async function lockPlanningMountRows(client: Prisma.TransactionClient, rowIds: readonly string[], itemIds: readonly string[]) {
  if (!rowIds.length) return;
  await client.$queryRaw`
    SELECT "itemKey" FROM "ProductionScheduleGrindingPlanningBoardMount"
    WHERE "sourceRowId" = ANY(${[...rowIds]}::text[]) AND "itemKey" = ANY(${[...itemIds]}::text[])
    ORDER BY "sourceRowId", "itemKey" FOR NO KEY UPDATE
  `;
}

export async function lockPlanningTestBarRows(client: Prisma.TransactionClient, siteKey: string, resources: readonly (string | null)[], ids: readonly string[] = []) {
  await client.$queryRaw`
    SELECT "id" FROM "ProductionScheduleGrindingPlanningBoardTestBar"
    WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND "siteKey" = ${siteKey}
    AND ("resourceCd" = ANY(${resources.filter((cd): cd is string => cd !== null)}::text[]) OR "id" = ANY(${[...ids]}::text[]))
    ORDER BY "id" FOR NO KEY UPDATE
  `;
}
