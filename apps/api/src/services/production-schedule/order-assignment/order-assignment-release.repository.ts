import type { PrismaClient } from '@prisma/client';

import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { buildProductionScheduleEffectiveCompletedSql } from '../production-schedule-effective-completion.sql.js';
import { buildFkojunstProductionScheduleListVisibleScalarSql } from '../policies/fkojunst-production-schedule-list-visibility.policy.js';
import { acquireUnifiedOrderSlotLocksInTransaction } from './production-schedule-unified-order-slot.service.js';

const MANUAL_ORDER_SLOT_MIN = 1;
const MANUAL_ORDER_SLOT_MAX = 10;

export type StaleOrderAssignmentCandidate = {
  csvDashboardRowId: string;
  location: string;
  resourceCd: string;
  orderNumber: number;
};

export type OrderAssignmentReleaseTarget = {
  csvDashboardRowId: string;
  location: string;
};

export type PrismaOrderAssignmentExecutor = Pick<PrismaClient, '$executeRaw' | '$queryRaw'> & {
  productionScheduleOrderAssignment: Pick<
    PrismaClient['productionScheduleOrderAssignment'],
    'findUnique' | 'findMany' | 'delete' | 'updateMany'
  >;
  $transaction?: PrismaClient['$transaction'];
};

export async function findStaleOrderAssignmentCandidates(
  executor: Pick<PrismaClient, '$queryRaw'>
): Promise<StaleOrderAssignmentCandidate[]> {
  return executor.$queryRaw<StaleOrderAssignmentCandidate[]>`
    SELECT
      "a"."csvDashboardRowId" AS "csvDashboardRowId",
      "a"."location" AS "location",
      "a"."resourceCd" AS "resourceCd",
      "a"."orderNumber" AS "orderNumber"
    FROM "ProductionScheduleOrderAssignment" AS "a"
    INNER JOIN "CsvDashboardRow" AS "cdr"
      ON "cdr"."id" = "a"."csvDashboardRowId"
      AND "cdr"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    LEFT JOIN "ProductionScheduleProgress" AS "p"
      ON "p"."csvDashboardRowId" = "cdr"."id"
      AND "p"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    LEFT JOIN "ProductionScheduleExternalCompletion" AS "ext"
      ON "ext"."csvDashboardRowId" = "cdr"."id"
      AND "ext"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    LEFT JOIN "ProductionScheduleFkojunstMailStatus" AS "fkmail"
      ON "fkmail"."csvDashboardRowId" = "cdr"."id"
      AND "fkmail"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    WHERE "a"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      -- 「見えない行」の枝(NOT winner)は、winner 条件に印(supersededAt)の判定が入ってから
      -- 括弧が無いため (NOT 印なし) AND (先頭の1行) と解釈され、常に偽だった。winner 条件を
      -- 括弧で包んだときに動きが変わらないよう、その枝を外している。解除の対象を広げるかは別に決める。
      AND (
        ${buildProductionScheduleEffectiveCompletedSql()}
        OR NOT ${buildFkojunstProductionScheduleListVisibleScalarSql()}
      )
    ORDER BY "a"."location" ASC, "a"."resourceCd" ASC, "a"."orderNumber" DESC
  `;
}

function releaseShiftSlots({ location, resourceCd }: { location: string; resourceCd: string }) {
  return Array.from(
    { length: MANUAL_ORDER_SLOT_MAX - MANUAL_ORDER_SLOT_MIN + 1 },
    (_, index) => ({ locationKey: location, resourceCd, orderNumber: MANUAL_ORDER_SLOT_MIN + index })
  );
}

/** Reserve potential release slots before a piece write can clear a mount. */
export async function prelockOrderAssignmentReleaseSlots(
  tx: Pick<PrismaClient, '$executeRaw' | 'productionScheduleOrderAssignment'>,
  rowIds: string[]
): Promise<void> {
  const assignments = await tx.productionScheduleOrderAssignment.findMany({
    where: { csvDashboardRowId: { in: rowIds } },
    select: { location: true, resourceCd: true },
    distinct: ['location', 'resourceCd']
  });
  await acquireUnifiedOrderSlotLocksInTransaction(tx, assignments.flatMap(releaseShiftSlots));
}

async function shiftHigherOrderSlotsAfterRelease(
  executor: PrismaOrderAssignmentExecutor,
  params: {
    location: string;
    resourceCd: string;
    releasedOrderNumber: number;
  }
): Promise<number> {
  const scope = {
    csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
    location: params.location,
    resourceCd: params.resourceCd
  };

  const higherSlots = await executor.productionScheduleOrderAssignment.findMany({
    where: { ...scope, orderNumber: { gt: params.releasedOrderNumber } },
    select: { orderNumber: true },
    orderBy: { orderNumber: 'asc' }
  });

  // PostgreSQL は行ごとに一意性を検査する。小さい番号から移し、次の移動先を先に空ける。
  let shiftCount = 0;
  for (const { orderNumber } of higherSlots) {
    const result = await executor.productionScheduleOrderAssignment.updateMany({
      where: { ...scope, orderNumber },
      data: { orderNumber: { decrement: 1 } }
    });
    shiftCount += result.count;
  }
  return shiftCount;
}

export async function releaseOrderAssignmentAtLocation(
  executor: PrismaOrderAssignmentExecutor,
  target: OrderAssignmentReleaseTarget
) {
  // Prisma 7 transaction clients also expose $transaction (nested savepoints).
  // Call the operation directly inside the transaction instead of recursing.
  if (executor.$transaction) {
    return executor.$transaction((tx) =>
      releaseOrderAssignmentInTransaction(tx as PrismaOrderAssignmentExecutor, target)
    );
  }
  return releaseOrderAssignmentInTransaction(executor, target);
}

async function releaseOrderAssignmentInTransaction(
  executor: PrismaOrderAssignmentExecutor,
  target: OrderAssignmentReleaseTarget
): Promise<{
  released: boolean;
  resourceCd: string | null;
  orderNumber: number | null;
  shiftCount: number;
}> {
  const currentAssignment = await executor.productionScheduleOrderAssignment.findUnique({
    where: {
      csvDashboardRowId_location: {
        csvDashboardRowId: target.csvDashboardRowId,
        location: target.location
      }
    },
    select: { resourceCd: true }
  });

  if (!currentAssignment) {
    return { released: false, resourceCd: null, orderNumber: null, shiftCount: 0 };
  }

  await acquireUnifiedOrderSlotLocksInTransaction(executor, releaseShiftSlots({
    location: target.location,
    resourceCd: currentAssignment.resourceCd
  }));

  // ロック待ちの間に別の完了で順位が変わるため、実際に削除した番号から詰める。
  const released = await executor.productionScheduleOrderAssignment.delete({
    where: {
      resourceCd: currentAssignment.resourceCd,
      csvDashboardRowId_location: {
        csvDashboardRowId: target.csvDashboardRowId,
        location: target.location
      }
    },
    select: { orderNumber: true }
  });

  const shiftCount = await shiftHigherOrderSlotsAfterRelease(executor, {
    location: target.location,
    resourceCd: currentAssignment.resourceCd,
    releasedOrderNumber: released.orderNumber
  });

  return {
    released: true,
    resourceCd: currentAssignment.resourceCd,
    orderNumber: released.orderNumber,
    shiftCount
  };
}

export type OrderAssignmentReconciliationResult = {
  scanned: number;
  released: number;
};

export function groupStaleCandidatesForRelease(
  candidates: readonly StaleOrderAssignmentCandidate[]
): StaleOrderAssignmentCandidate[] {
  const seen = new Set<string>();
  const ordered: StaleOrderAssignmentCandidate[] = [];

  for (const candidate of candidates) {
    const key = `${candidate.location}\t${candidate.resourceCd}\t${candidate.csvDashboardRowId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ordered.push(candidate);
  }

  return ordered.sort((left, right) => {
    const locationCmp = left.location.localeCompare(right.location, 'ja');
    if (locationCmp !== 0) return locationCmp;
    const resourceCmp = left.resourceCd.localeCompare(right.resourceCd, 'ja');
    if (resourceCmp !== 0) return resourceCmp;
    return right.orderNumber - left.orderNumber;
  });
}
