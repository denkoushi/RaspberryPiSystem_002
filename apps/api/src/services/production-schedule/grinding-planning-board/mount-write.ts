import type { Prisma } from '@prisma/client';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { STRING_TRIM_CHARACTERS, type CurrentProjection, type OverrideRequest } from './shared.js';

/** Seibans of mounts whose completion blink nobody has dismissed yet. */
export async function readUndismissedMountSeibans(): Promise<Array<{ fseiban: string }>> {
  return prisma.$queryRaw<Array<{ fseiban: string }>>`
    SELECT DISTINCT BTRIM(r."rowData"->>'FSEIBAN', ${STRING_TRIM_CHARACTERS}) AS "fseiban"
    FROM "ProductionScheduleGrindingPlanningBoardMount" m
    JOIN "CsvDashboardRow" r ON r."id" = m."sourceRowId"
    WHERE r."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND m."blinkDismissedAt" IS NULL
  `;
}

export async function dismissPlanningBoardMountBlinks(items: readonly Pick<GrindingPlanningBoardItem, 'itemId' | 'sourceRowId'>[]) {
  const now = new Date();
  // Mounts are shared across sites; siteKey on the mount belongs to its timing controls.
  return prisma.productionScheduleGrindingPlanningBoardMount.updateMany({
    where: {
      sourceRow: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID },
      OR: items.map(({ itemId, sourceRowId }) => ({ itemKey: itemId, sourceRowId })),
      AND: [{ OR: [{ blinkDismissedAt: null }, { blinkDismissedAt: { lt: now } }] }]
    },
    data: { blinkDismissedAt: now }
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
    const values = { pieceId: item.pieceId ?? null, resourceCd, palletNo: request.mountedPalletNo ?? null, opNos: item.opRange ? (item.ops ?? []).map((op) => op.opNo) : [],
      // A new mount watches for its next completion again on every terminal.
      blinkDismissedAt: null };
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
