import type { Prisma, ProductionScheduleGrindingPlanningBoardMount } from '@prisma/client';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { STRING_TRIM_CHARACTERS, type CurrentProjection, type OverrideRequest } from './shared.js';

export function attachPlanningBoardMounts(items: readonly GrindingPlanningBoardItem[], siteKey: string,
  mounts: readonly Pick<ProductionScheduleGrindingPlanningBoardMount, 'itemKey' | 'sourceRowId' | 'resourceCd' | 'palletNo' | 'siteKey' | 'countingStartedAt'>[]
): void {
  const byItem = new Map(mounts.map((mount) => [`${mount.sourceRowId}:${mount.itemKey}`, mount]));
  for (const item of items) {
    const mount = byItem.get(`${item.sourceRowId}:${item.itemId}`);
    if (mount && !item.isCompleted && mount.resourceCd === item.effectiveResourceCd) {
      item.mountedResourceCd = mount.resourceCd;
      if (mount.siteKey === siteKey) item.countingStartedAt = mount.countingStartedAt?.toISOString() ?? null;
      if (mount.palletNo != null) item.mountedPalletNo = mount.palletNo;
    }
  }
}

export async function attachPlanningBoardCompletionBlinks(client: Prisma.TransactionClient, items: readonly GrindingPlanningBoardItem[]): Promise<void> {
  const completed = items.filter((item) => item.isCompleted);
  if (!completed.length) return;
  const keys = completed.map(({ sourceRowId, itemId }) => ({ sourceRowId, itemKey: itemId }));
  const blinks = await client.$queryRaw<Array<{ sourceRowId: string; itemKey: string }>>`
    SELECT b."sourceRowId", b."itemKey"
    FROM "ProductionScheduleGrindingPlanningBoardCompletionBlink" b
    WHERE b."dismissedAt" IS NULL AND (b."sourceRowId", b."itemKey") IN (
      SELECT "sourceRowId", "itemKey"
      FROM jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) AS keys("sourceRowId" text, "itemKey" text)
    )
  `;
  const blinkingItems = new Set(blinks.map(({ sourceRowId, itemKey }) => `${sourceRowId}:${itemKey}`));
  for (const item of completed) {
    if (blinkingItems.has(`${item.sourceRowId}:${item.itemId}`)) item.completionBlinking = true;
  }
}

/** Seibans whose completion blink is still active. */
export async function readUndismissedMountSeibans(): Promise<Array<{ fseiban: string }>> {
  return prisma.$queryRaw<Array<{ fseiban: string }>>`
    SELECT DISTINCT BTRIM(r."rowData"->>'FSEIBAN', ${STRING_TRIM_CHARACTERS}) AS "fseiban"
    FROM "ProductionScheduleGrindingPlanningBoardCompletionBlink" b
    JOIN "CsvDashboardRow" r ON r."id" = b."sourceRowId"
    WHERE r."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND b."dismissedAt" IS NULL
  `;
}

export async function dismissPlanningBoardMountBlinks(items: readonly Pick<GrindingPlanningBoardItem, 'itemId' | 'sourceRowId'>[]) {
  return prisma.productionScheduleGrindingPlanningBoardCompletionBlink.updateMany({
    where: {
      sourceRow: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID },
      dismissedAt: null,
      OR: items.map(({ itemId, sourceRowId }) => ({ itemKey: itemId, sourceRowId }))
    },
    data: { dismissedAt: new Date() }
  });
}

/** Clears mounts on the machine this site moved away from (other sites may mount the same item elsewhere), then saves the requested mounts (one row per board item). */
export async function writePlanningBoardMounts(client: Prisma.TransactionClient, current: CurrentProjection,
  siteKey: string, requests: readonly OverrideRequest[], cleared: ReadonlyArray<{ sourceRowId: string; itemKey: string; resourceCd: string }>): Promise<void> {
  if (cleared.length) await client.productionScheduleGrindingPlanningBoardMount.deleteMany({ where: { OR: [...cleared] } });
  for (const request of requests) {
    const resourceCd = request.mountedResourceCd;
    if (resourceCd == null) continue;
    const item = current.byItemId.get(request.itemId)!;
    const key = { sourceRowId: item.sourceRowId, itemKey: item.itemId };
    const values = { pieceId: item.pieceId ?? null, resourceCd, palletNo: request.mountedPalletNo ?? null, opNos: item.opRange ? (item.ops ?? []).map((op) => op.opNo) : [] };
    // A repeated mount on the same machine keeps its timing; only a new mount restarts it.
    const saved = await client.productionScheduleGrindingPlanningBoardMount.updateMany({ where: { ...key, resourceCd },
      data: request.mountedPalletNo !== undefined ? values : { ...values, palletNo: null } });
    if (saved.count) continue;
    const timing = { siteKey, mountedAt: new Date(), countingStartedAt: null };
    await client.productionScheduleGrindingPlanningBoardMount.upsert({
      where: { sourceRowId_itemKey: key }, create: { ...key, ...values, ...timing }, update: { ...values, ...timing }
    });
  }
}
