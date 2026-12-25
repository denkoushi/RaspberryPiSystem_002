import { boardTarget } from '@raspi-system/shared-types';
import { recordChanges } from './target-changes.js';
import { BoardRevisionError } from './board-revision-error.js';
import { boardTransaction, type BoardOperation } from './board-transaction.js';
import type { GrindingPlanningBoardArrivalRequest, GrindingPlanningBoardArrivalResponse, GrindingPlanningBoardFirstProcessArrivalRequest, GrindingPlanningBoardFirstProcessArrivalResponse, GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { rethrowWriteConflict } from '../../../lib/serialization-failure.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { acquireProductionScheduleParentRowLockInTransaction } from '../order-assignment/production-schedule-parent-row-lock.service.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { enrichRowsWithProcessArrival } from '../process-arrival.service.js';
import { acquireSessakuPieceLogicalLocks } from '../sessaku-pieces/piece-key.js';
import { assertItemRevision, planningBoardArrivalDate, resolveFirstProcessState } from './shared.js';
import { prelockPlanningSourceWrites } from './source-row-lock.js';
import { ensurePlanningBoardState, lockState } from './state.js';
import { readLivePieceKeys, resolveCurrentProjectionInTransaction } from './write.js';
import { discoverSourceRows } from './write-source.js';

function siblingPieceKeys(items: Iterable<GrindingPlanningBoardItem>, item: GrindingPlanningBoardItem) {
  return [...items].filter((candidate) => candidate.parentItemId === item.parentItemId && candidate.itemId !== item.itemId)
    .map((candidate) => candidate.itemId);
}

export async function updateGrindingPlanningBoardArrival(params: GrindingPlanningBoardArrivalRequest & {
  siteKey: string; recorded: boolean;
}, op?: BoardOperation): Promise<GrindingPlanningBoardArrivalResponse> {
  const sourceRowIds = await discoverSourceRows([params.itemId]);
  await ensurePlanningBoardState(params.siteKey);
  const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey });
  const pieceKeys = await readLivePieceKeys(prisma, [...sourceRowIds.values()]);
  return boardTransaction(op, async (client) => {
    const sourceRowId = sourceRowIds.get(params.itemId)!;
    await acquireSessakuPieceLogicalLocks(client, pieceKeys);
    if (pieceKeys.length) await lockState(client, params.siteKey);
    await acquireProductionScheduleParentRowLockInTransaction(client, sourceRowId);
    if (!pieceKeys.length) await prelockPlanningSourceWrites(client, [sourceRowId]);
    const current = await resolveCurrentProjectionInTransaction({ dueSource: params.dueSource, client, siteKey: params.siteKey,
      sourceRowIds: [sourceRowId], itemIds: [params.itemId], policy, allowPieceParent: true });
    const item = current.byItemId.get(params.itemId)!;
    assertItemRevision(params.itemRevision, item, params.overrideVersion);
    if (item.isCompleted) throw new ApiError(409, '完了済みの工程は変更できません', undefined, 'COMPLETED_ITEM');
    let arrivalDate: string | null = null;
    const key = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: params.siteKey,
      itemKey: item.itemId };
    {
      const current = await client.productionScheduleGrindingPlanningBoardArrival.findFirst({
        where: { ...key, itemKey: { in: item.parentItemId ? [item.itemId, item.parentItemId] : [item.itemId] } },
        orderBy: { arrivalDate: 'desc' }, select: { arrivalDate: true }
      });
      const date = current?.arrivalDate.toISOString().slice(0, 10) ?? null;
      if (params.expectedManualArrivalDate !== undefined && date !== params.expectedManualArrivalDate) {
        throw new BoardRevisionError('到着状態が更新されています', 'STALE_PLANNING_BOARD', 'arrival:' + item.itemId, JSON.stringify(date));
      }
      if (Boolean(date) !== params.recorded) await recordChanges(client, params.siteKey, 'arrival', [boardTarget('arrival', item.itemId)]);
      if (params.expectedManualArrivalDate !== undefined && params.recorded && date) return { itemId: item.itemId, manualArrivalDate: date };
    }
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
  }).catch((error: unknown) => rethrowWriteConflict(error, 'STALE_PLANNING_BOARD'));
}

export async function updateGrindingPlanningBoardFirstProcessArrival(params: GrindingPlanningBoardFirstProcessArrivalRequest & {
  siteKey: string;
}, op?: BoardOperation): Promise<GrindingPlanningBoardFirstProcessArrivalResponse> {
  const sourceRowIds = await discoverSourceRows([params.itemId]);
  await ensurePlanningBoardState(params.siteKey);
  const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey });
  const pieceKeys = await readLivePieceKeys(prisma, [...sourceRowIds.values()]);
  return boardTransaction(op, async (client) => {
    const sourceRowId = sourceRowIds.get(params.itemId)!;
    await acquireSessakuPieceLogicalLocks(client, pieceKeys);
    if (pieceKeys.length) await lockState(client, params.siteKey);
    await acquireProductionScheduleParentRowLockInTransaction(client, sourceRowId);
    if (!pieceKeys.length) await prelockPlanningSourceWrites(client, [sourceRowId]);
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
    {
      const manual = await client.productionScheduleGrindingPlanningBoardFirstProcessArrival.findFirst({
        where: { ...key, itemKey: { in: item.parentItemId ? [item.itemId, item.parentItemId] : [item.itemId] } },
        orderBy: { recordedAt: 'desc' }, select: { state: true, recordedAt: true }
      });
      const product = item.productNo.trim();
      const [latestPlaced, latestVerified] = manual?.state === 'excluded' && product ? await Promise.all([
        client.orderPlacementBranchState.findFirst({ where: { slipKind: 'manufacturing_order',
          manufacturingOrderBarcodeRaw: product }, orderBy: { updatedAt: 'desc' }, select: { updatedAt: true } }),
        client.mobileSlipVerifyRecord.findFirst({ where: { outcome: 'match', transferOrderBarcodeRaw: product },
          orderBy: { verifiedAt: 'desc' }, select: { verifiedAt: true } })
      ]) : [null, null];
      const state = resolveFirstProcessState(manual, latestPlaced?.updatedAt, latestVerified?.verifiedAt);
      if (state !== params.state) await recordChanges(client, params.siteKey, 'first-process-arrival', [boardTarget('first-process-arrival', item.itemId)]);
      if (params.expectedFirstProcessState !== undefined && state !== params.expectedFirstProcessState) {
        throw new BoardRevisionError('初工程到着状態が更新されています', 'STALE_PLANNING_BOARD', 'first-process-arrival:' + item.itemId, JSON.stringify(state));
      }
    }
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
  }).catch((error: unknown) => rethrowWriteConflict(error, 'STALE_PLANNING_BOARD'));
}
