import type { GrindingPlanningBoardArrivalRequest, GrindingPlanningBoardArrivalResponse, GrindingPlanningBoardFirstProcessArrivalRequest, GrindingPlanningBoardFirstProcessArrivalResponse, GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { isSerializationFailure } from '../../../lib/serialization-failure.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { acquireProductionScheduleParentRowLockInTransaction } from '../order-assignment/production-schedule-parent-row-lock.service.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { enrichRowsWithProcessArrival } from '../process-arrival.service.js';
import { acquireSessakuPieceLogicalLocks } from '../sessaku-pieces/piece-key.js';
import { assertItemRevision, planningBoardArrivalDate } from './shared.js';
import { ensurePlanningBoardState, lockState } from './state.js';
import { readLivePieceKeys, resolveCurrentProjectionInTransaction } from './write.js';
import { discoverSourceRows } from './write-source.js';

function rethrowArrivalConflict(error: unknown): never {
  if (isSerializationFailure(error)) {
    throw new ApiError(409, '同時更新がありました。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD');
  }
  throw error;
}

function siblingPieceKeys(items: Iterable<GrindingPlanningBoardItem>, item: GrindingPlanningBoardItem) {
  return [...items].filter((candidate) => candidate.parentItemId === item.parentItemId && candidate.itemId !== item.itemId)
    .map((candidate) => candidate.itemId);
}

export async function updateGrindingPlanningBoardArrival(params: GrindingPlanningBoardArrivalRequest & {
  siteKey: string; recorded: boolean;
}): Promise<GrindingPlanningBoardArrivalResponse> {
  const sourceRowIds = await discoverSourceRows([params.itemId]);
  await ensurePlanningBoardState(params.siteKey);
  const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey });
  const pieceKeys = await readLivePieceKeys(prisma, [...sourceRowIds.values()]);
  return prisma.$transaction(async (client) => {
    const sourceRowId = sourceRowIds.get(params.itemId)!;
    await acquireSessakuPieceLogicalLocks(client, pieceKeys);
    if (pieceKeys.length) await lockState(client, params.siteKey);
    await acquireProductionScheduleParentRowLockInTransaction(client, sourceRowId);
    const current = await resolveCurrentProjectionInTransaction({ dueSource: params.dueSource, client, siteKey: params.siteKey,
      sourceRowIds: [sourceRowId], itemIds: [params.itemId], policy, allowPieceParent: true });
    const item = current.byItemId.get(params.itemId)!;
    assertItemRevision(params.itemRevision, item, params.overrideVersion);
    if (item.isCompleted) throw new ApiError(409, '完了済みの工程は変更できません', undefined, 'COMPLETED_ITEM');
    let arrivalDate: string | null = null;
    const key = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: params.siteKey,
      itemKey: item.itemId };
    if (params.recorded) {
      const existing = await client.productionScheduleGrindingPlanningBoardArrival.findFirst({
        where: key, orderBy: { arrivalDate: 'desc' }, select: { arrivalDate: true }
      });
      arrivalDate = existing?.arrivalDate.toISOString().slice(0, 10) ?? planningBoardArrivalDate();
      if (!existing) {
        const datedKey = { ...key, arrivalDate: new Date(`${arrivalDate}T00:00:00.000Z`) };
        await client.productionScheduleGrindingPlanningBoardArrival.upsert({
          where: { csvDashboardId_siteKey_arrivalDate_itemKey: datedKey }, create: datedKey, update: {}
        });
      }
    } else {
      const arrivals = client.productionScheduleGrindingPlanningBoardArrival;
      await arrivals.deleteMany({ where: key });
      if (item.parentItemId) {
        const parentKey = { ...key, itemKey: item.parentItemId };
        const parent = await arrivals.findFirst({ where: parentKey, orderBy: { arrivalDate: 'desc' }, select: { arrivalDate: true } });
        if (parent) {
          const siblings = siblingPieceKeys(current.byItemId.values(), item);
          // The board shows the latest of the parent's and the piece's own dates, so an older own date must not resurface.
          const data = siblings.map((itemKey) => ({ ...key, itemKey, arrivalDate: parent.arrivalDate }));
          if (data.length) await arrivals.createMany({ data, skipDuplicates: true });
          await arrivals.deleteMany({ where: parentKey });
        }
      }
    }
    return { itemId: params.itemId, manualArrivalDate: arrivalDate };
  }, { timeout: 30000, maxWait: 15000 }).catch(rethrowArrivalConflict);
}

export async function updateGrindingPlanningBoardFirstProcessArrival(params: GrindingPlanningBoardFirstProcessArrivalRequest & {
  siteKey: string;
}): Promise<GrindingPlanningBoardFirstProcessArrivalResponse> {
  const sourceRowIds = await discoverSourceRows([params.itemId]);
  await ensurePlanningBoardState(params.siteKey);
  const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey });
  const pieceKeys = await readLivePieceKeys(prisma, [...sourceRowIds.values()]);
  return prisma.$transaction(async (client) => {
    const sourceRowId = sourceRowIds.get(params.itemId)!;
    await acquireSessakuPieceLogicalLocks(client, pieceKeys);
    if (pieceKeys.length) await lockState(client, params.siteKey);
    await acquireProductionScheduleParentRowLockInTransaction(client, sourceRowId);
    const current = await resolveCurrentProjectionInTransaction({ dueSource: params.dueSource, client, siteKey: params.siteKey,
      sourceRowIds: [sourceRowId], itemIds: [params.itemId], policy, allowPieceParent: true });
    const item = current.byItemId.get(params.itemId)!;
    assertItemRevision(params.itemRevision, item, params.overrideVersion);
    if (item.isCompleted) throw new ApiError(409, '完了済みの工程は変更できません', undefined, 'COMPLETED_ITEM');
    const [arrival] = await enrichRowsWithProcessArrival([{
      id: item.itemId, sourceRowId: item.sourceRowId,
      rowData: { FSEIBAN: item.fseiban, FHINCD: item.fhincd, ProductNo: item.productNo, FKOJUN: item.processOrder }
    }], { siteKey: params.siteKey, locationKey: params.siteKey, includeFirstProcess: true, placedProductNos: new Set(), client, policy });
    if (!arrival?.isFirstProcess) throw new ApiError(409, '最初の工程ではありません', undefined, 'NOT_FIRST_PROCESS');
    const key = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: params.siteKey,
      itemKey: item.itemId };
    if (params.state !== null) {
      const data = { state: params.state, recordedAt: new Date() };
      await client.productionScheduleGrindingPlanningBoardFirstProcessArrival.upsert({
        where: { csvDashboardId_siteKey_itemKey: key }, create: { ...key, ...data }, update: data
      });
    } else {
      const arrivals = client.productionScheduleGrindingPlanningBoardFirstProcessArrival;
      await arrivals.deleteMany({ where: key });
      if (item.parentItemId) {
        const parentKey = { ...key, itemKey: item.parentItemId };
        const parent = await arrivals.findUnique({
          where: { csvDashboardId_siteKey_itemKey: parentKey }, select: { state: true, recordedAt: true }
        });
        if (parent) {
          const siblings = siblingPieceKeys(current.byItemId.values(), item);
          const data = siblings.map((itemKey) => ({ ...key, itemKey, ...parent }));
          if (data.length) {
            await arrivals.createMany({ data, skipDuplicates: true });
            // The board shows the newer of the parent's and the piece's own record, so an older own record must not resurface.
            await arrivals.updateMany({
              where: { ...key, itemKey: { in: siblings }, recordedAt: { lt: parent.recordedAt } }, data: parent
            });
          }
          await arrivals.deleteMany({ where: parentKey });
        }
      }
    }
    return { itemId: params.itemId, firstProcessState: params.state };
  }, { timeout: 30000, maxWait: 15000 }).catch(rethrowArrivalConflict);
}
