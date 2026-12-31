import type { Prisma } from '@prisma/client';

import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../production-schedule/constants.js';
import { isUnassignedProductionSeiban } from '../../production-schedule/row-resolver/constants.js';
import { resolveProductionSchedulePlannedQuantity } from '../../production-schedule/self-inspection-schedule-eligibility.js';

/**
 * 自主検査の指示数を決める。始まっている検査は保存済みの値を使い、
 * まだ無い検査だけ日程の補助データから読む。補助データに無ければ null。
 */
export async function resolveSelfInspectionSessionPlannedQuantity(
  tx: Prisma.TransactionClient,
  input: {
    existingSession: { plannedQuantity: number } | null;
    scheduleRowId: string;
    fseiban: string;
    productNo: string;
  }
): Promise<number | null> {
  if (input.existingSession) return input.existingSession.plannedQuantity;
  const supplement = await tx.productionScheduleOrderSupplement.findFirst({
    where: {
      csvDashboardRowId: input.scheduleRowId,
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
      ...(isUnassignedProductionSeiban(input.fseiban) ? { productNo: input.productNo } : {})
    },
    select: { plannedQuantity: true }
  });
  return resolveProductionSchedulePlannedQuantity(supplement?.plannedQuantity ?? null);
}
