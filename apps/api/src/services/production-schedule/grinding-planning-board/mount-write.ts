import type { Prisma, ProductionScheduleGrindingPlanningBoardMount } from '@prisma/client';
import { planningBoardMountMinutes, unitSetupMinutesByResource, type GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import { getGrindingPlanningBoardResourceCapacity } from '../grinding-planning-board-resource-capacity.service.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { isCategoryResource, type CurrentProjection, type OverrideRequest, type PlanningState } from './shared.js';
import { readLaneCandidateKeys, readOverrides, readWinnerRowsByFseibans } from './source.js';
import { readStateUncheckedFseibans, stateOrder } from './state.js';
import { mixedPlanningLane, readPlanningTestBars } from './test-bars.js';
import { resolveCurrentProjectionInTransaction } from './write.js';

export async function readHeads(tx: Prisma.TransactionClient, siteKey: string, state: PlanningState, resources: Iterable<string>) {
  const resourceCds = [...resources];
  const overrides = await readOverrides(tx, siteKey);
  // Every bar of the machine's lane, entered or not, in the order the gantt shows.
  const inboundKeys = [];
  for (const resource of resourceCds) inboundKeys.push(...await readLaneCandidateKeys(tx, siteKey, resource, []));
  const heads = new Map<string, { item: GrindingPlanningBoardItem; minutes: number | null }>();
  if (!resourceCds.length) return heads;
  // Hidden seibans are not on the gantt, so they never hold a mounted bar back.
  const hidden = new Set(await readStateUncheckedFseibans(state, tx));
  const order = stateOrder(state).filter((fseiban) => !hidden.has(fseiban));
  const [rows, { testBars }, policy, resourceCapacity] = await Promise.all([
    readWinnerRowsByFseibans(tx, order, { resourceCds, inboundKeys }),
    readPlanningTestBars(tx, siteKey),
    getResourceCategoryPolicy({ siteKey }, tx),
    getGrindingPlanningBoardResourceCapacity({ siteKey }, tx)
  ]);
  const { byItemId, resourceMinutes } = await resolveCurrentProjectionInTransaction({
    client: tx, siteKey, sourceRowIds: [], itemIds: [], policy, resourceCapacity,
    preloaded: { rows, state, overrides }
  });
  const items = [...byItemId.values()].filter((item) => isCategoryResource(item.originalResourceCd, 'cutting', policy));
  const setup = unitSetupMinutesByResource(resourceMinutes);
  for (const resource of resourceCds) {
    const [item] = mixedPlanningLane(items, testBars, order, resource);
    if (!item || item.kind === 'test') continue;
    heads.set(resource, { item, minutes: planningBoardMountMinutes(item, setup.get(resource)) });
  }
  return heads;
}

export function isMountedItem(item: GrindingPlanningBoardItem | undefined, mount: Pick<ProductionScheduleGrindingPlanningBoardMount, 'itemKey' | 'sourceRowId' | 'resourceCd'>): boolean {
  return item?.itemId === mount.itemKey && item.sourceRowId === mount.sourceRowId && item.effectiveResourceCd === mount.resourceCd;
}

/** Clears mounts on the machine this site moved away from (other sites may mount the same item elsewhere), then saves the requested mounts (one row per board item). */
export async function writePlanningBoardMounts(client: Prisma.TransactionClient, current: CurrentProjection,
  siteKey: string, requests: readonly OverrideRequest[], cleared: ReadonlyArray<{ sourceRowId: string; itemKey: string; resourceCd: string }>): Promise<void> {
  if (cleared.length) await client.productionScheduleGrindingPlanningBoardMount.deleteMany({ where: { OR: [...cleared] } });
  let heads: Awaited<ReturnType<typeof readHeads>> | undefined;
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
    heads ??= await readHeads(client, siteKey, current.state, new Set(requests.flatMap(({ mountedResourceCd }) =>
      mountedResourceCd == null ? [] : [mountedResourceCd])));
    const mountedAt = new Date();
    const atHead = isMountedItem(heads.get(resourceCd)?.item, { ...key, resourceCd });
    const timing = { siteKey, mountedAt, countingStartedAt: atHead ? mountedAt : null };
    await client.productionScheduleGrindingPlanningBoardMount.upsert({
      where: { sourceRowId_itemKey: key }, create: { ...key, ...values, ...timing }, update: { ...values, ...timing }
    });
  }
}
