import type { Prisma } from '@prisma/client';
import type { CurrentProjection, OverrideRequest } from './shared.js';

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
