import { orderChanges, recordChanges } from './target-changes.js';
import { advanceVersion } from './seiban-write.js';
import { changedOrderRows, changedOverrideValues, writeRankOverrides, type NextOverride } from './override-batch-write.js';
import { activePlanningItem, resourceSeibanOrder, assertLaneRevisions, planningBarResource, savedPlanningLaneRevisions } from './lane-revisions.js';
import { savedItemsWithLaterBars } from './saved-items.js';
import { departurePositions, restoreLanes, readOverrideLanes, type CheckedLanes } from './override-lanes.js';
import { boardTarget, planningBoardRankBand, savedPlanningBoardAlternateRank } from '@raspi-system/shared-types';
import { assertOrderIds, expandResourceOrder } from './resource-order-items.js';
import { discoverSourceRows, readOrderPieceKeys } from './write-source.js';
import { assertWritablePlanningItemIds } from '../missing-standard-hours-process.js';
import { clearedTestBarMount, hasPlanningTestBars, mixedPlanningLane, readPlanningLaneResource, readPlanningLanes, readPlanningTestBars, reorderPlanningTestBarLane } from './test-bars.js';
import { resolvePieceOverrideBase } from './piece-override-base.js';
import { mergeScheduleSourceOrder, readScheduleSourceExcludedFseibans } from './schedule-source.js';
import { getGrindingPlanningBoardResourceMinutes } from '../grinding-planning-board-resource-minutes.service.js';
import { lockSessakuPieceParts, encodeSessakuPieceKey, sessakuPieceKeyFromRow, sessakuPieceIdFromItemId, sessakuPieceItemIds, readSessakuPieceSets, type SessakuPieceLogicalKey } from '../sessaku-pieces/piece-key.js';
import { Prisma, type ProductionScheduleGrindingPlanningBoardOverride } from '@prisma/client';
import type { GrindingPlanningBoardBar, GrindingPlanningBoardCategory, GrindingPlanningBoardItem, GrindingPlanningBoardTestBar, GrindingPlanningBoardOverridesResponse, GrindingPlanningBoardRankRequest, GrindingPlanningBoardRankResponse, GrindingPlanningBoardOverridesRequest, GrindingPlanningBoardLaneRevisions, GrindingPlanningBoardResourceOrderRequest, GrindingPlanningBoardResourceMoveBody, GrindingPlanningBoardResourceOrderBulkBody, GrindingPlanningBoardResourceOrderResponse, GrindingPlanningBoardResourceCapacityResponse } from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { boardTransaction, type BoardOperation } from './board-transaction.js';
import { rethrowWriteConflict } from '../../../lib/serialization-failure.js';
import { prisma } from '../../../lib/prisma.js';
import { getResourceCategoryPolicy, isProductionScheduleGrindingResourceCd, normalizeProductionScheduleResourceCd } from '../policies/resource-category-policy.service.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { projectGrindingPlanningBoard, buildGrindingPlanningBoardRowItemId, isGrindingPlanningBoardRowCompleted, sortGrindingPlanningBoardProjectionItems } from '../grinding-planning-board-projection.js';
import type { GrindingPlanningBoardProgressRow } from '../grinding-planning-board-projection-input.types.js';
import { buildWorkCalendarModeMap, listLoadBalancingWorkCalendarsResolved } from '../load-balancing/load-balancing-settings.service.js';
import { DEFAULT_WORK_CALENDAR_MODE, type WorkCalendarMode } from '../load-balancing/work-calendar-policy.js';
import { isGrindingPlanningBoardSpecialDueKind, resolveGrindingPlanningBoardSpecialDueExpiresAt } from '../grinding-planning-board-special-due.js';
import { assertItemRevision, MAX_ALTERNATE_RANK, asRowData, isCategoryResource, resourceOrderLaneCd, resolvePlanningBoardDueRequest, type AppliedOverrides, type CurrentProjection, type OverrideRequest, type PersistedSpecialDue, type PlanningState, type WinnerRow, valueAsString, ymd } from './shared.js';
import { lockPlanningSourceRows } from './source-row-lock.js';
import { assertExpectedMount, writePlanningBoardMounts } from './mount-write.js';
import { readResourcePlantCodes } from '../resource-master.service.js';
import { readOverrides, readRanks, readRowCompletionFlags, readRowDetails, readWinnerRowsByIds } from './source.js';
import { keepsRetiredResource, writableResourceCds } from './retired-resources.js';
import { assertBoardRevision, boardRevision, ensurePlanningBoardState, getOrCreateState, lockState, readState, stateOrder } from './state.js';

export async function readLivePieceKeys(client: Prisma.TransactionClient, rowIds: readonly string[]): Promise<SessakuPieceLogicalKey[]> {
  const rows = await readWinnerRowsByIds(client, rowIds);
  const sets = await readSessakuPieceSets(client, rows);
  return [...sets.values()].filter((set) => set.pieces.length);
}

export async function resolveCurrentProjectionInTransaction(params: { dueSource?: 'excel' | 'scaw'; allowPieceParent?: boolean; placementOnly?: boolean; client: Prisma.TransactionClient; siteKey: string; sourceRowIds: readonly string[]; itemIds: readonly string[]; policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>>; includeAllOverrides?: boolean; includePieceOverrides?: boolean; resourceCapacity?: GrindingPlanningBoardResourceCapacityResponse; preloaded?: { rows: WinnerRow[]; state: PlanningState; overrides: Map<string, ProductionScheduleGrindingPlanningBoardOverride>; pieceSets?: Awaited<ReturnType<typeof readSessakuPieceSets>>; progressScope?: readonly WinnerRow[] } }): Promise<CurrentProjection> {
  assertWritablePlanningItemIds([...params.itemIds, ...params.sourceRowIds]);
  const state = params.preloaded?.state ?? await readState(params.client, params.siteKey);
  const rows = params.preloaded?.rows ?? await readWinnerRowsByIds(params.client, params.sourceRowIds);
  const pieceSets = params.preloaded?.pieceSets ?? await readSessakuPieceSets(params.client, rows);
  const resourceMinutes = await getGrindingPlanningBoardResourceMinutes({ siteKey: params.siteKey }, params.client);
  if (!params.allowPieceParent) for (const row of rows) {
    if (params.itemIds.includes(buildGrindingPlanningBoardRowItemId(asRowData(row.rowData)))
      && pieceSets.get(encodeSessakuPieceKey(sessakuPieceKeyFromRow(row.rowData)))?.pieces.length) {
      throw new ApiError(409, '片を指定して再読み込みしてください', undefined, 'PIECES_REQUIRE_PIECE_TARGET');
    }
  }
  const details = await readRowDetails(params.client, rows.map((row) => row.id));
  const ranks = params.placementOnly ? { rows: new Map() } : await readRanks(params.client, rows.map((row) => row.id), params.siteKey);
  const parentItemIds = rows.map((row) => buildGrindingPlanningBoardRowItemId(asRowData(row.rowData)));
  // A later bar's revision also covers its piece's own override, and saving a leading bar changes the later bars' revisions.
  const requestedPieceIds = new Set(params.itemIds.map(sessakuPieceIdFromItemId));
  const pieceItemIds = [...pieceSets.values()].flatMap((set) => set.pieces.filter((piece) => params.includePieceOverrides || requestedPieceIds.has(piece.id)).flatMap(sessakuPieceItemIds));
  const overrides = params.preloaded?.overrides ?? await readOverrides(
    params.client,
    params.siteKey,
    params.includeAllOverrides ? undefined : [...new Set([...params.itemIds, ...pieceItemIds, ...parentItemIds])]
  );
  const { codes, sendai: sendaiResourceCds } = params.placementOnly
    ? { codes: new Set<string>(), sendai: new Set<string>() } : await readResourcePlantCodes(params.client);
  const masterResourceCds = writableResourceCds(codes);
  const progressScope = params.preloaded?.progressScope ?? [];
  const completionFlags = progressScope.length ? await readRowCompletionFlags(params.client, progressScope.map((row) => row.id)) : undefined;
  const progressRows: GrindingPlanningBoardProgressRow[] = (progressScope.length ? [...rows, ...progressScope] : rows).flatMap((row) => {
    const detail = details.get(row.id);
    const isCompleted = detail ? isGrindingPlanningBoardRowCompleted(detail) : completionFlags?.get(row.id);
    if (isCompleted == null) return [];
    const data = asRowData(row.rowData);
    const fhincd = valueAsString(data, 'FHINCD').trim().toUpperCase();
    const resourceCd = normalizeProductionScheduleResourceCd(valueAsString(data, 'FSIGENCD'));
    if (fhincd.startsWith('MH') || fhincd.startsWith('SH') || (resourceCd != null && params.policy.cuttingExcludedResourceCds.includes(resourceCd))) return [];
    return [{ rowId: row.id, fseiban: valueAsString(data, 'FSEIBAN'), productNo: valueAsString(data, 'ProductNo'), fhincd: valueAsString(data, 'FHINCD'), isCompleted }];
  });
  const common = { placementOnly: params.placementOnly, dueSource: params.dueSource, resourceMinutes, resourceCapacity: params.resourceCapacity, rows, details, ranks, overrides, pieceSets, includePieces: !params.allowPieceParent || params.itemIds.some((id) => sessakuPieceIdFromItemId(id) != null), progressRows, seibanOrder: stateOrder(state), seibanOrderForResource: resourceSeibanOrder(state, params.policy), isResourceInCategory: (resourceCd: string, category: GrindingPlanningBoardCategory) => isCategoryResource(resourceCd, category, params.policy) };
  const grinding = projectGrindingPlanningBoard({ ...common, category: 'grinding' });
  const cutting = projectGrindingPlanningBoard({ ...common, category: 'cutting' });
  const byItemId = new Map<string, GrindingPlanningBoardItem>();
  for (const item of [...grinding.allItems, ...cutting.allItems]) byItemId.set(item.itemId, item);
  for (const itemId of params.itemIds) {
    const item = byItemId.get(itemId);
    if (!item) throw new ApiError(409, '対象アイテムが消滅または工程区分が変わりました。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
    if (!params.sourceRowIds.includes(item.sourceRowId)) throw new ApiError(409, 'CSVの勝者行が更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
  }
  return { dueSource: params.dueSource, resourceMinutes, state, byItemId, overrides, rows, details, ranks, pieceSets, progressRows, policy: params.policy, masterResourceCds, sendaiResourceCds };
}

export async function writeOverrideIfChanged(client: Prisma.TransactionClient, siteKey: string, itemId: string, current: ProductionScheduleGrindingPlanningBoardOverride | undefined, next: NextOverride, inherited?: ProductionScheduleGrindingPlanningBoardOverride): Promise<ProductionScheduleGrindingPlanningBoardOverride | undefined> {
  const values = changedOverrideValues(itemId, current, next, inherited);
  if (!values) return current;
  return client.productionScheduleGrindingPlanningBoardOverride.upsert({
    where: { csvDashboardId_siteKey_itemKey: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, itemKey: itemId } },
    create: { ...values, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, itemKey: itemId },
    update: { ...values, version: { increment: 1 } }
  });
}

async function readSpecialDueCalendarModes(siteKey: string, requests: readonly OverrideRequest[]): Promise<ReadonlyMap<string, WorkCalendarMode>> {
  if (!requests.some((request) => request.specialDue === 'overnight')) return new Map();
  const settings = await listLoadBalancingWorkCalendarsResolved(siteKey);
  return buildWorkCalendarModeMap(settings.items);
}

function savedLaneRevisions(lane: CheckedLanes | undefined, overrides: ReadonlyMap<string, ProductionScheduleGrindingPlanningBoardOverride>, testBars = lane?.testBars) {
  if (!lane) return undefined;
  const projected = projectCurrentItems(lane.current, new Map([...lane.current.overrides, ...overrides]), true);
  return savedPlanningLaneRevisions(lane.current, projected.values(), testBars ?? [], lane.resources, lane.category);
}

/** A move must stay within the plant of the original machine (codes already normalized). */
function assertSamePlant(current: Pick<CurrentProjection, 'sendaiResourceCds'>, originalCd: string, candidateCd: string): void {
  if (current.sendaiResourceCds.has(originalCd) !== current.sendaiResourceCds.has(candidateCd)) {
    throw new ApiError(400, '同じ工場の資源CDを指定してください', undefined, 'RESOURCE_PLANT_MISMATCH');
  }
}

async function applyOverridesInTransaction(params: { strictLanes?: boolean; anchors?: boolean; entryOrder?: true; lockedCurrent?: CurrentProjection; dueSource?: 'excel' | 'scaw'; pieceKeys: readonly SessakuPieceLogicalKey[]; client: Prisma.TransactionClient; siteKey: string; sourceRevision: string; laneCategory?: GrindingPlanningBoardCategory; laneRevisions?: GrindingPlanningBoardLaneRevisions; testRanks?: readonly OverrideRequest[]; requests: readonly OverrideRequest[]; sourceRowIds: ReadonlyMap<string, string>; policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>>; workCalendarModeByResource: ReadonlyMap<string, WorkCalendarMode> }): Promise<AppliedOverrides & { lanes?: CheckedLanes }> {
  const rowsToLock = Array.from(new Set(params.sourceRowIds.values())).sort();
  const itemIds = params.requests.map((request) => request.itemId);
  let lanes: CheckedLanes | undefined;
  if (!params.lockedCurrent) {
    await lockSessakuPieceParts(params.client, params.pieceKeys);
    // Serialize every override read/write with lane rewrites, including piece-free rows.
    const state = await lockState(params.client, params.siteKey);
    if (params.laneRevisions || params.anchors) lanes = await readOverrideLanes(params, state, rowsToLock);
    if (!lanes) await lockPlanningSourceRows(params.client, rowsToLock);
  }
  const current = params.lockedCurrent ?? await resolveCurrentProjectionInTransaction({ dueSource: params.dueSource, client: params.client, siteKey: params.siteKey, sourceRowIds: rowsToLock, itemIds, policy: params.policy });
  // Position edits also check the neighbours, whose item revisions may be unchanged.
  const legacyOrderCheck = params.entryOrder || params.requests.some((request) => ('restorePosition' in request && request.restorePosition !== undefined) || request.entered !== undefined || request.alternateRank !== undefined);
  const desired: Array<{ request: OverrideRequest; currentOverride: ProductionScheduleGrindingPlanningBoardOverride | undefined; inherited?: ProductionScheduleGrindingPlanningBoardOverride; next: { overrideResourceCd: string | null; overrideDueDate: Date | null; dueDateCleared: boolean | null; alternateRank: number | null; orderPinned?: boolean; entered?: boolean; overrideDueDateSetAt?: Date | null } & PersistedSpecialDue }> = [];
  const clearedMounts: Array<{ sourceRowId: string; itemKey: string; resourceCd: string }> = [];
  for (const request of params.requests) {
    const item = current.byItemId.get(request.itemId);
    if (!item) throw new ApiError(409, '対象アイテムが消滅しています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
    if (item.isCompleted) throw new ApiError(409, '完了済みの工程は変更できません', undefined, 'COMPLETED_ITEM');
    if (item.sourceRowId !== params.sourceRowIds.get(request.itemId)) throw new ApiError(409, 'CSVの勝者行が更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
    assertItemRevision(request.itemRevision, item, request.overrideVersion);
    if (params.entryOrder && !isCategoryResource(item.originalResourceCd, 'cutting', params.policy)) {
      throw new ApiError(400, '切削の工程を指定してください', undefined, 'INVALID_ENTERED_ITEM');
    }
    const currentOverride = current.overrides.get(request.itemId);
    const placement = resolvePieceOverrideBase(current.overrides, request.itemId, item.parentItemId);
    let nextOverrideResource = placement?.overrideResourceCd ?? null;
    let nextOverrideDueSetAt = placement?.overrideDueDateSetAt ?? null, dueChanged = false;
    let nextOverrideDue = placement?.overrideDueDate ?? null;
    let nextDueDateCleared = placement?.dueDateCleared ?? null;
    let nextSpecialDueKind = placement?.specialDueKind ?? null;
    let nextSpecialDueExpiresAt = placement?.specialDueExpiresAt ?? null;
    if (request.resourceCd !== undefined) {
      if (request.resourceCd == null) nextOverrideResource = null;
      else {
        const candidate = normalizeProductionScheduleResourceCd(request.resourceCd);
        const sourceCategory: GrindingPlanningBoardCategory = isProductionScheduleGrindingResourceCd(item.originalResourceCd ?? '', params.policy) ? 'grinding' : 'cutting';
        const original = normalizeProductionScheduleResourceCd(item.originalResourceCd ?? '');
        if (!current.masterResourceCds.has(candidate) && !keepsRetiredResource(candidate, original, item.effectiveResourceCd)) throw new ApiError(400, '資源マスタに存在しない資源CDです', undefined, 'UNKNOWN_RESOURCE');
        if (!isCategoryResource(candidate, sourceCategory, params.policy)) throw new ApiError(400, '同じ工程区分の資源CDを指定してください', undefined, 'RESOURCE_CATEGORY_MISMATCH');
        assertSamePlant(current, original, candidate);
        // Applying the original resource to an already-original item is a true
        // no-op. Preserve an existing override when it already represents the
        // effective value; explicit null remains the restore operation.
        if (candidate === item.effectiveResourceCd) {
          nextOverrideResource = placement?.overrideResourceCd ?? null;
        } else {
          nextOverrideResource = candidate === item.originalResourceCd ? null : candidate;
        }
      }
    }
    if (request.due !== undefined) {
      const due = resolvePlanningBoardDueRequest({ request: request.due, currentEffectiveDueDate: item.effectiveDueDate, originalDueDate: item.originalDueDate });
      if (due !== undefined) {
        nextOverrideDueSetAt = new Date();
        nextOverrideDue = due;
        nextDueDateCleared = false;
        dueChanged = (due != null ? ymd(due) : item.originalDueDate) !== item.effectiveDueDate;
      }
    }
    if (request.specialDue !== undefined) {
      if (request.specialDue == null) {
        nextSpecialDueKind = null;
        nextSpecialDueExpiresAt = null;
      } else {
        if (!isGrindingPlanningBoardSpecialDueKind(request.specialDue)) throw new ApiError(400, '特別納期種別が不正です', undefined, 'INVALID_SPECIAL_DUE');
        const effectiveResourceCd = nextOverrideResource ?? item.originalResourceCd;
        nextSpecialDueKind = request.specialDue;
        nextSpecialDueExpiresAt = resolveGrindingPlanningBoardSpecialDueExpiresAt({
          kind: request.specialDue,
          workCalendarMode: params.workCalendarModeByResource.get(
            effectiveResourceCd == null ? '' : normalizeProductionScheduleResourceCd(effectiveResourceCd)
          ) ?? DEFAULT_WORK_CALENDAR_MODE
        });
      }
    }
    const resourceChanged = request.resourceCd !== undefined && (nextOverrideResource ?? item.originalResourceCd) !== item.effectiveResourceCd;
    if (request.mountedResourceCd !== undefined &&
        (!isCategoryResource(item.originalResourceCd, 'cutting', params.policy) ||
          request.mountedResourceCd !== null && (resourceChanged || request.entered === false || request.mountedResourceCd !== item.effectiveResourceCd))) {
      throw new ApiError(400, '取り付ける切削の加工機を指定してください', undefined, 'INVALID_MOUNT_RESOURCE');
    }
    if (request.mountedPalletNo != null && typeof request.mountedResourceCd !== 'string') throw new ApiError(400, 'パレット番号は取り付けと一緒に指定してください', undefined, 'INVALID_MOUNT_PALLET');
    await assertExpectedMount(params.client, item, request.expectedMountedResourceCd);
    if (item.effectiveResourceCd && (resourceChanged || request.entered === false || request.mountedResourceCd === null)) {
      clearedMounts.push({ sourceRowId: item.sourceRowId, itemKey: item.itemId, resourceCd: item.effectiveResourceCd });
    }
    desired.push({ request, currentOverride, inherited: currentOverride ? undefined : placement, next: { overrideDueDateSetAt: nextOverrideDueSetAt, orderPinned: request.orderPinned ?? placement?.orderPinned, entered: request.entered, overrideResourceCd: nextOverrideResource, overrideDueDate: nextOverrideDue, dueDateCleared: nextDueDateCleared, alternateRank: savedPlanningBoardAlternateRank({ requested: request.alternateRank, resourceChanged, dueChanged, entered: item.entered, current: placement?.alternateRank ?? null }), specialDueKind: nextSpecialDueKind, specialDueExpiresAt: nextSpecialDueExpiresAt } });
  }
  if (!params.laneRevisions && legacyOrderCheck) assertBoardRevision(params.sourceRevision, current.state);
  if (lanes && (params.strictLanes || legacyOrderCheck)) assertLaneRevisions(params.laneRevisions, lanes.current, lanes.testBars, lanes.resources, lanes.category);
  const changes: string[] = [];
  for (const { request, next } of desired) {
    const id = request.itemId, old = current.byItemId.get(id)!;
    if (request.resourceCd !== undefined && (next.overrideResourceCd ?? old.originalResourceCd) !== old.effectiveResourceCd) changes.push(boardTarget('resourceCd', id));
    if (request.due && (next.overrideDueDate ? ymd(next.overrideDueDate) : old.originalDueDate) !== old.effectiveDueDate) {
      changes.push(boardTarget('due', id));
    }
    if (request.specialDue !== undefined && (old.specialDue?.kind ?? null) !== request.specialDue) changes.push(boardTarget('specialDue', id));
    if (request.orderPinned !== undefined && !!old.orderPinned !== request.orderPinned) changes.push(boardTarget('pin', id));
    if (request.entered !== undefined && !!old.entered !== request.entered) changes.push(boardTarget('entered', id));
    if (!params.entryOrder && request.alternateRank !== undefined && old.alternateRank !== next.alternateRank) changes.push(boardTarget('order', id));
  }
  await recordChanges(params.client, params.siteKey, 'overrides', changes);
  const overrides = new Map(current.overrides);
  for (const update of desired) {
    const saved = await writeOverrideIfChanged(params.client, params.siteKey, update.request.itemId, update.currentOverride, update.next, update.inherited);
    if (saved) overrides.set(update.request.itemId, saved);
  }
  await writePlanningBoardMounts(params.client, current, params.siteKey, params.requests, clearedMounts);
  return { state: current.state, current, overrides, lanes };
}

export function projectCurrentItems(current: CurrentProjection, overrides: ReadonlyMap<string, ProductionScheduleGrindingPlanningBoardOverride>, placementOnly = false): Map<string, GrindingPlanningBoardItem> {
  const common = {
    placementOnly, dueSource: current.dueSource, resourceMinutes: current.resourceMinutes,
    rows: current.rows,
    pieceSets: current.pieceSets,
    includePieces: true,
    details: current.details,
    ranks: current.ranks,
    overrides,
    progressRows: current.progressRows,
    seibanOrder: stateOrder(current.state),
    seibanOrderForResource: resourceSeibanOrder(current.state, current.policy),
    isResourceInCategory: (resourceCd: string, category: GrindingPlanningBoardCategory) => isCategoryResource(resourceCd, category, current.policy)
  };
  const byItemId = new Map<string, GrindingPlanningBoardItem>();
  for (const category of ['grinding', 'cutting'] as const) {
    for (const item of projectGrindingPlanningBoard({ ...common, category }).allItems) byItemId.set(item.itemId, item);
  }
  return byItemId;
}

export async function updateGrindingPlanningBoardPins(params: { dueSource?: 'excel' | 'scaw'; siteKey: string; sourceRevision: string; items: Pick<OverrideRequest, 'itemId' | 'itemRevision' | 'overrideVersion'>[]; pinned: boolean }, op?: BoardOperation): Promise<GrindingPlanningBoardOverridesResponse> {
  return updateGrindingPlanningBoardOverrides({ ...params, items: params.items.map((item) => ({ ...item, orderPinned: params.pinned })) }, op);
}

export async function updateGrindingPlanningBoardOverrides(params: GrindingPlanningBoardOverridesRequest & { siteKey: string }, op?: BoardOperation): Promise<GrindingPlanningBoardOverridesResponse> {
  const itemIds = params.items.map((item) => item.itemId);
  if (new Set(itemIds).size !== itemIds.length) throw new ApiError(400, '対象アイテムが重複しています', undefined, 'DUPLICATE_ITEM');
  if (!params.entryOrder && params.items.some((request) => request.entered !== undefined || request.alternateRank !== undefined)) {
    throw new ApiError(400, '入れた分の順番を指定してください', undefined, 'INVALID_ENTERED_ORDER');
  }
  const requests = params.entryOrder ? params.items.filter((request) => !request.itemId.startsWith('test:')) : params.items;
  const testRanks = params.entryOrder ? params.items.filter((request) => request.itemId.startsWith('test:')) : [];
  const sourceRowIds = await discoverSourceRows(requests.map((request) => request.itemId));
  await ensurePlanningBoardState(params.siteKey);
  const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey });
  const workCalendarModeByResource = await readSpecialDueCalendarModes(params.siteKey, params.items);
  const pieceKeys = await readLivePieceKeys(prisma, [...sourceRowIds.values()]);
  try {
    // Parent-row advisory/row locks and target item revisions provide the
    // write-conflict guarantee here. ReadCommitted avoids a PostgreSQL SSI
    // predicate lock on the small override table turning independent items
    // into a false serialization conflict. RepeatableRead would also freeze the
    // snapshot before lockState waits, so a lane check could pass on stale overrides.
    const result = await boardTransaction(op, async (client) => {
      const applied = await applyOverridesInTransaction({ strictLanes: op?.operationType === 'overrides', anchors: params.reorderSource !== undefined || requests.some(r => r.restorePosition), dueSource: params.dueSource, pieceKeys, client, siteKey: params.siteKey, sourceRevision: params.sourceRevision, laneRevisions: params.laneRevisions, laneCategory: params.laneCategory, testRanks, entryOrder: params.entryOrder, requests, sourceRowIds, policy, workCalendarModeByResource });
      let previousTests = applied.lanes?.testBars;
      if (testRanks.length) {
        const { testBars, nameUsedAt } = await readPlanningTestBars(client, params.siteKey), tests = new Map(testBars.map((item) => [item.itemId, item]));
        previousTests = testBars;
        for (const request of testRanks) {
          const bar = tests.get(request.itemId);
          if (!bar || bar.isCompleted || bar.itemRevision !== request.itemRevision || bar.version !== request.overrideVersion) {
            throw new ApiError(409, 'テスト加工が更新されています。再読み込みしてください', undefined, 'STALE_TEST_BAR');
          }
          const resourceCd = request.resourceCd === undefined ? bar.resourceCd : normalizeProductionScheduleResourceCd(request.resourceCd ?? '');
          if (request.alternateRank == null || request.entered !== undefined || request.due !== undefined || request.specialDue !== undefined || request.mountedResourceCd !== undefined || request.mountedPalletNo !== undefined ||
              !isCategoryResource(bar.resourceCd, 'cutting', policy) ||
              request.resourceCd !== undefined && (!resourceCd || !applied.current.masterResourceCds.has(resourceCd) || !isCategoryResource(resourceCd, 'cutting', policy))) {
            throw new ApiError(400, 'テスト加工の順番を指定してください', undefined, 'INVALID_TEST_BAR_RANK');
          }
          assertSamePlant(applied.current, normalizeProductionScheduleResourceCd(bar.resourceCd), resourceCd);
          if (resourceCd !== bar.resourceCd) await recordChanges(client, params.siteKey, 'overrides', [boardTarget('resourceCd', bar.itemId)]);
          if (request.alternateRank !== bar.alternateRank || resourceCd !== bar.resourceCd) await client.productionScheduleGrindingPlanningBoardTestBar.update({
            where: { id: bar.itemId.slice(5) }, data: { alternateRank: request.alternateRank, resourceCd, version: { increment: 1 }, updatedAt: nameUsedAt.get(bar.itemId.slice(5)), ...(resourceCd !== bar.resourceCd ? clearedTestBarMount : {}) }
          });
        }
      }
      if (params.entryOrder) {
        // The request may hold only the bars whose numbers change, so compare the order of the whole lane.
        const lane = applied.lanes?.current ?? applied.current;
        const items = [...lane.byItemId.values()], tests = previousTests ?? [];
        const requested = new Map(params.items.map(i => [i.itemId, i]));
        const rankOf = (bar: GrindingPlanningBoardBar) => {
          const rank = requested.get(bar.itemId)?.alternateRank;
          return rank === undefined ? bar.alternateRank : rank;
        };
        const nextItems = items.map(i => ({ ...i, alternateRank: rankOf(i), entered: requested.get(i.itemId)?.entered ?? i.entered,
          effectiveResourceCd: requested.get(i.itemId)?.resourceCd ?? planningBarResource(i) }));
        const nextTests = tests.map(i => ({ ...i, alternateRank: rankOf(i) ?? i.alternateRank, resourceCd: requested.get(i.itemId)?.resourceCd ?? i.resourceCd }));
        // An entry that needs no new number arrives with only `entered`.
        const sent = new Set(params.items.filter(i => i.alternateRank !== null && (i.alternateRank ?? i.entered) !== undefined).map(i => i.itemId));
        const ranked = [...nextItems, ...nextTests].filter(i => sent.has(i.itemId));
        for (const cd of new Set(ranked.map(planningBarResource))) {
          const order = (rows: readonly GrindingPlanningBoardItem[], bars: readonly GrindingPlanningBoardTestBar[]) =>
            mixedPlanningLane(rows, bars, resourceSeibanOrder(lane.state, policy)(cd), cd).filter(i => requested.get(i.itemId)?.alternateRank !== null);
          await recordChanges(client, params.siteKey, 'entryOrder', orderChanges(order(items, tests), order(nextItems, nextTests).map(i => i.itemId), params.movedIds));
        }
      }
      let projectedItems = projectCurrentItems(applied.current, applied.overrides);
      const moved = requests.filter(r => r.resourceCd !== undefined &&
        planningBarResource(applied.current.byItemId.get(r.itemId)!) !== planningBarResource(projectedItems.get(r.itemId)!));
      const departures = new Set(moved.filter(r => !r.restorePosition).map(r => r.itemId));
      const restoring = new Map(moved.flatMap(r => r.restorePosition ? [[r.itemId, r.restorePosition] as const] : []));
      const lanes = applied.lanes;
      const hidden = params.reorderSource && params.reorderSource !== 'both'
        ? new Set(await readScheduleSourceExcludedFseibans(params.reorderSource, undefined, client)) : undefined;
      const restorePositions = lanes && departures.size ? departurePositions(lanes.current, lanes.testBars, departures, hidden) : undefined;
      let restoredTests;
      const previousItemRevisions: Record<string, string> = {};
      let savedIds = requests.map(r => r.itemId);
      if (lanes && restoring.size) {
        const full = { ...lanes.current, overrides: new Map([...lanes.current.overrides, ...applied.overrides]) };
        full.byItemId = projectCurrentItems(full, full.overrides);
        restoredTests = await restoreLanes(client, params.siteKey, full, restoring);
        applied.overrides = full.overrides;
        projectedItems = projectCurrentItems(full, full.overrides);
        const ids = new Set(savedIds);
        for (const item of projectedItems.values()) {
          const prior = lanes.current.byItemId.get(item.itemId);
          if (prior && prior.itemRevision !== item.itemRevision && !ids.has(item.itemId)) {
            ids.add(item.itemId);
            previousItemRevisions[item.itemId] = prior.itemRevision;
          }
        }
        savedIds = [...ids];
      }
      const mountRequests = new Map(requests.filter((request) => request.mountedResourceCd !== undefined)
        .map((request) => [request.itemId, request]));
      const items = savedItemsWithLaterBars(projectedItems, savedIds).map((item) =>
        mountRequests.has(item.itemId) ? { ...item, mountedResourceCd: mountRequests.get(item.itemId)!.mountedResourceCd, mountedPalletNo: mountRequests.get(item.itemId)!.mountedPalletNo ?? null } : item);
      const state = params.entryOrder ? await advanceVersion(client, applied.state) : applied.state;
      const testBars = testRanks.length ? (await readPlanningTestBars(client, params.siteKey)).testBars : restoredTests;
      const laneRevisions = params.laneRevisions && savedLaneRevisions(applied.lanes, applied.overrides, testBars);
      const previousLaneRevisions = params.laneRevisions && applied.lanes && !params.entryOrder ? savedPlanningLaneRevisions(applied.lanes.current,
        applied.lanes.current.byItemId.values(), applied.lanes.testBars, applied.lanes.resources, params.laneCategory) : undefined;
      return { sourceRevision: boardRevision(state), items, restorePositions, ...(restoring.size ? { previousItemRevisions } : {}), laneRevisions, previousLaneRevisions, ...(testBars ? { testBars } : {}) };
    });
    return result;
  } catch (error) {
    rethrowWriteConflict(error, 'STALE_PLANNING_BOARD', undefined, { uniqueViolation: true });
  }
}

export async function updateGrindingPlanningBoardRank(params: GrindingPlanningBoardRankRequest & { siteKey: string }, op?: BoardOperation): Promise<GrindingPlanningBoardRankResponse> {
  if (params.alternateRank != null && (!Number.isSafeInteger(params.alternateRank) || params.alternateRank < 1 || params.alternateRank > MAX_ALTERNATE_RANK)) throw new ApiError(400, `個別順位は1以上${MAX_ALTERNATE_RANK}以下で指定してください`, undefined, 'INVALID_ALTERNATE_RANK');
  const sourceRowIds = await discoverSourceRows([params.itemId]);
  await ensurePlanningBoardState(params.siteKey);
  const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey });
  const workCalendarModeByResource = new Map<string, WorkCalendarMode>();
  const pieceKeys = await readLivePieceKeys(prisma, [...sourceRowIds.values()]);
  try {
    return await boardTransaction(op, async (client) => {
      const result = await applyOverridesInTransaction({ ...params, pieceKeys, client, requests: [params], sourceRowIds, policy, workCalendarModeByResource });
      const [item, ...laterItems] = savedItemsWithLaterBars(projectCurrentItems(result.current, result.overrides), [params.itemId]);
      return {
        sourceRevision: boardRevision(result.state),
        laneRevisions: savedLaneRevisions(result.lanes, result.overrides),
        itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version, alternateRank: item.alternateRank,
        ...(laterItems.length ? { laterItems } : {})
      };
    });
  } catch (error) {
    rethrowWriteConflict(error, 'STALE_PLANNING_BOARD', undefined, { uniqueViolation: true });
  }
}

export async function updateGrindingPlanningBoardResourceOrder(params: {
  siteKey: string;
} & GrindingPlanningBoardResourceOrderRequest, op?: BoardOperation): Promise<GrindingPlanningBoardResourceOrderResponse> {
  assertWritablePlanningItemIds([params.itemId, params.targetItemId]);
  if (params.itemId.startsWith('test:') || params.targetItemId.startsWith('test:')) return op ? reorderPlanningTestBarLane(params, op) : reorderPlanningTestBarLane(params);
  if (params.itemId === params.targetItemId) {
    throw new ApiError(400, '同じアイテムの前後には移動できません', undefined, 'INVALID_RESOURCE_ORDER_TARGET');
  }
  const plannedState = await getOrCreateState(params.siteKey, prisma);
  const pieceKeys = await prisma.productionScheduleSessakuPieceSet.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: { in: stateOrder(plannedState) }, pieces: { some: {} } }
  });
  const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey });
  const excluded = new Set(await readScheduleSourceExcludedFseibans(params.scheduleSource));
  try {
    const result = await boardTransaction(op, async (client) => {
      await lockSessakuPieceParts(client, pieceKeys);
      const lockedState = await lockState(client, params.siteKey);
      if (!params.laneRevisions) assertBoardRevision(params.sourceRevision, lockedState);
      const resource = await readPlanningLaneResource(client, params.siteKey, params.itemId);
      if (resource == null) throw new ApiError(409, '対象アイテムが消滅しています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
      if (await hasPlanningTestBars(params.siteKey, resource, client)) return null;
      const current = await readPlanningLanes(client, params.siteKey, lockedState, policy, params.dueSource, [resource], [params.itemId, params.targetItemId], { category: params.laneCategory });
      const source = current.byItemId.get(params.itemId);
      const target = current.byItemId.get(params.targetItemId);
      if (!source || !target) throw new ApiError(409, '対象アイテムが消滅しています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
      assertItemRevision(params.itemRevision, source, params.overrideVersion);
      assertItemRevision(params.targetItemRevision, target, params.targetOverrideVersion);
      if (source.isCompleted || target.isCompleted) throw new ApiError(409, '完了済みの工程は並べ替えできません', undefined, 'COMPLETED_ITEM');
      const sourceCategory: GrindingPlanningBoardCategory = isCategoryResource(source.originalResourceCd, 'grinding', policy)
        ? 'grinding'
        : 'cutting';
      if (!isCategoryResource(source.originalResourceCd, sourceCategory, policy) || !isCategoryResource(target.originalResourceCd, sourceCategory, policy)) {
        throw new ApiError(409, '工程区分が異なるため並べ替えできません', undefined, 'RESOURCE_CATEGORY_MISMATCH');
      }
      const sourceResource = planningBarResource(source);
      const targetResource = planningBarResource(target);
      if (!sourceResource || sourceResource !== targetResource) {
        throw new ApiError(409, '同じ資源CDの中でのみ並べ替えできます', undefined, 'RESOURCE_ORDER_PANE_MISMATCH');
      }
      const sourceSpecialDueBand = planningBoardRankBand(source, true);
      const targetSpecialDueBand = planningBoardRankBand(target, true);
      if (sourceSpecialDueBand !== targetSpecialDueBand) {
        throw new ApiError(409, '特別納期の優先帯をまたいで並べ替えできません', undefined, 'SPECIAL_DUE_ORDER_BAND_MISMATCH');
      }
      const pane = [...current.byItemId.values()].filter((item) =>
        isCategoryResource(item.originalResourceCd, sourceCategory, policy) &&
        planningBarResource(item) === sourceResource
      );
      const { testBars } = params.laneRevisions ? await readPlanningTestBars(client, params.siteKey, [resource]) : { testBars: [] };
      assertLaneRevisions(params.laneRevisions, current, testBars, [resource], params.laneCategory);
      const ordered = sortGrindingPlanningBoardProjectionItems(
        pane,
        resourceSeibanOrder(current.state, policy)(resource),
        'resource',
        'alternate'
      );
      if (excluded.has(source.fseiban) || excluded.has(target.fseiban)) throw new ApiError(409, '表示対象が更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
      const originalOrder = ordered.map((item) => item.itemId);
      const visibleOrder = ordered.filter((item) => !excluded.has(item.fseiban));
      const sourceIndex = visibleOrder.findIndex((item) => item.itemId === source.itemId);
      const targetIndex = visibleOrder.findIndex((item) => item.itemId === target.itemId);
      if (sourceIndex < 0 || targetIndex < 0) throw new ApiError(409, '対象アイテムが表示中の資源CDにありません', undefined, 'STALE_PLANNING_BOARD_ITEM');
      const [moved] = visibleOrder.splice(sourceIndex, 1);
      const insertionIndex = visibleOrder.findIndex((item) => item.itemId === target.itemId) + (params.placement === 'after' ? 1 : 0);
      visibleOrder.splice(insertionIndex, 0, moved);
      const byId = new Map(ordered.map((item) => [item.itemId, item]));
      ordered.splice(0, ordered.length, ...mergeScheduleSourceOrder(originalOrder, visibleOrder.map((item) => item.itemId)).map((id) => byId.get(id)!));

      const orderChanged = ordered.some((item, index) => item.itemId !== originalOrder[index]);
      if (!orderChanged) {
        return { sourceRevision: boardRevision(lockedState), laneRevisions: params.laneRevisions && savedPlanningLaneRevisions(current, current.byItemId.values(), testBars, [resource], params.laneCategory), items: ordered.filter((item) => !excluded.has(item.fseiban)) };
      }

      await recordChanges(client, params.siteKey, 'resource-order', [boardTarget('order', source.itemId)]);
      const bandItems = ordered.filter((item) => planningBoardRankBand(item, true) === sourceSpecialDueBand);
      if (bandItems.length > MAX_ALTERNATE_RANK) throw new ApiError(400, '資源CD内のアイテム数が上限を超えています', undefined, 'RESOURCE_ORDER_LIMIT_EXCEEDED');
      const changed = changedOrderRows(params.siteKey, current.overrides, bandItems, [source.itemId]);
      const overrides = await writeRankOverrides(client, current.overrides, changed);
      const projectedItems = projectCurrentItems(current, overrides);
      return { sourceRevision: boardRevision(lockedState),
        laneRevisions: params.laneRevisions && savedPlanningLaneRevisions(current, projectedItems.values(), testBars, [resource], params.laneCategory),
        items: savedItemsWithLaterBars(projectedItems, ordered.filter((item) => !excluded.has(item.fseiban)).map((item) => item.itemId)) };
    });
    // Release the board locks before entering the mixed-lane transaction.
    if (result === null) return op ? reorderPlanningTestBarLane(params, op) : reorderPlanningTestBarLane(params);
    return result;
  } catch (error) {
    rethrowWriteConflict(error, 'STALE_PLANNING_BOARD', undefined, { uniqueViolation: true });
  }
}

export async function updateGrindingPlanningBoardResourceOrderBulk(params: {
  siteKey: string;
} & GrindingPlanningBoardResourceOrderBulkBody, op?: BoardOperation): Promise<GrindingPlanningBoardResourceOrderResponse> {
  return (await saveGrindingPlanningBoardResourceOrderBulk(params, undefined, op)).result;
}

type ResourceOrderSave = {
  result: GrindingPlanningBoardResourceOrderResponse;
  prepareLane?: () => { saved: CurrentProjection; resource: string; rows: GrindingPlanningBoardItem[] };
};

export async function saveGrindingPlanningBoardResourceMove(params: { siteKey: string } & GrindingPlanningBoardResourceMoveBody, op?: BoardOperation): Promise<ResourceOrderSave> {
  const member = ('items' in params ? params.items : params.itemChecks).find((item) => item.itemId === params.move.itemId);
  if (!member || ('itemIds' in params && !params.itemIds.includes(params.move.itemId)) || member.itemRevision !== params.move.itemRevision || member.overrideVersion !== params.move.overrideVersion) {
    throw new ApiError(400, '移動するアイテムを同じリビジョンで並び順に含めてください', undefined, 'INVALID_RESOURCE_ORDER_ITEMS');
  }
  return saveGrindingPlanningBoardResourceOrderBulk({ ...params, resourceCd: params.move.resourceCd }, params.move, op);
}

async function saveGrindingPlanningBoardResourceOrderBulk(params: { siteKey: string } & GrindingPlanningBoardResourceOrderBulkBody,
  move?: GrindingPlanningBoardResourceMoveBody['move'], op?: BoardOperation): Promise<ResourceOrderSave> {
  const itemIds = 'items' in params ? params.items.map(item => item.itemId) : params.itemIds;
  assertWritablePlanningItemIds(itemIds);
  const resource = resourceOrderLaneCd(params.resourceCd);
  const includesTests = itemIds.some(id => id.startsWith('test:'));
  if (!move && (includesTests || await hasPlanningTestBars(params.siteKey, resource))) {
    return { result: await (op ? reorderPlanningTestBarLane(params, op) : reorderPlanningTestBarLane(params)) };
  }
  assertOrderIds(itemIds, 'itemIds' in params);
  const hasSourceFilter = params.scheduleSource && params.scheduleSource !== 'both';
  const readsPane = !!(params.laneRevisions || hasSourceFilter);
  const legacyRows = readsPane ? undefined : await discoverSourceRows(itemIds);
  const requestedKeys = readsPane ? await readOrderPieceKeys(itemIds).catch(error => {
    if ('itemIds' in params && error instanceof ApiError && error.code === 'INVALID_ITEM_ID') {
      throw new ApiError(409, '対象アイテムが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
    }
    throw error;
  }) : undefined;
  await ensurePlanningBoardState(params.siteKey);
  const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey });
  const moveKey = move && requestedKeys?.get(move.itemId);
  const pieceKeys = hasSourceFilter
    ? [...(moveKey ? [moveKey] : []), ...await prisma.productionScheduleSessakuPieceSet.findMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: { in: stateOrder(await getOrCreateState(params.siteKey, prisma)) }, pieces: { some: {} } } })]
    : requestedKeys ? [...requestedKeys.values()] : await readLivePieceKeys(prisma, [...legacyRows!.values()]);
  const excluded = new Set(await readScheduleSourceExcludedFseibans(params.scheduleSource));
  let prepareLane: ResourceOrderSave['prepareLane'];
  try {
    const result = await boardTransaction(op, async (client) => {
      await lockSessakuPieceParts(client, pieceKeys);
      const state = await lockState(client, params.siteKey);
      if (!params.laneRevisions) assertBoardRevision(params.sourceRevision, state);
      const hasTests = await hasPlanningTestBars(params.siteKey, resource, client);
      if (!move && hasTests) return null;
      if (move && (hasTests || includesTests)) {
        throw new ApiError(409, 'テスト加工のある資源CDへの移動は個別に保存してください', undefined, 'RESOURCE_MOVE_TEST_BARS_UNSUPPORTED');
      }
      let rankedItemIds = itemIds;
      // Older screens send neither a guard nor a filter, and have no use for an anchor.
      const readsOrigin = move && readsPane;
      const origin = readsOrigin ? await readPlanningLaneResource(client, params.siteKey, move.itemId) : null;
      const resources = [...new Set([resource, ...(readsOrigin ? [origin] : [])])];
      const fullPane = readsPane
        ? await readPlanningLanes(client, params.siteKey, state, policy, params.dueSource, resources.filter((cd): cd is string => cd != null), itemIds, { category: params.laneCategory })
        : undefined;
      const sourceRows = legacyRows ?? new Map<string, string>();
      const { testBars } = readsOrigin || params.laneRevisions ? await readPlanningTestBars(client, params.siteKey, resources.filter((cd): cd is string => cd != null)) : { testBars: [] };
      if (readsOrigin) {
        const moved = fullPane?.byItemId.get(move.itemId);
        if (!moved || planningBarResource(moved) !== origin) throw new ApiError(409, '対象アイテムが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
      }
      // A bar whose source row is gone fails as that bar; any other missing bar fails in the checks below.
      const missing = fullPane ? itemIds.filter(id => !fullPane.byItemId.has(id)) : [];
      if (missing.length) await discoverSourceRows(missing, client);
      if (fullPane) assertLaneRevisions(params.laneRevisions, fullPane, testBars, resources, params.laneCategory);
      const { items, covered } = 'items' in params ? { items: params.items, covered: undefined }
        : expandResourceOrder(params, fullPane!, fullPane!.byItemId, op);
      if (fullPane && hasSourceFilter) {
        const first = fullPane.byItemId.get(itemIds[0]!);
        if (!first) throw new ApiError(409, '対象アイテムが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
        const category = isCategoryResource(first.originalResourceCd, 'grinding', policy) ? 'grinding' : 'cutting';
        const paneItems = [...fullPane.byItemId.values()].filter(item => !covered || covered(item)).map((item) => move?.itemId === item.itemId ? { ...item, effectiveResourceCd: resource,
          alternateRank: item.effectiveResourceCd === resource ? item.alternateRank : null } : item);
        const pane = sortGrindingPlanningBoardProjectionItems(paneItems.filter((item) =>
          isCategoryResource(item.originalResourceCd, category, policy) && planningBarResource(item) === resource), resourceSeibanOrder(state, policy)(resource), 'resource', 'alternate');
        const requested = new Set(itemIds);
        if (pane.filter((item) => requested.has(item.itemId)).length !== itemIds.length) throw new ApiError(409, '同じ資源CDの中でのみ並べ替えできます', undefined, 'RESOURCE_ORDER_PANE_MISMATCH');
        const arrived = move ? (planningBarResource(fullPane.byItemId.get(move.itemId)!) === resource ? [] : [move.itemId]) : params.arrivedIds;
        rankedItemIds = mergeScheduleSourceOrder(pane.map(item => item.itemId), itemIds, arrived,
          id => planningBoardRankBand(fullPane.byItemId.get(id)!, true));
      }
      if (fullPane) for (const id of itemIds) {
        const item = fullPane.byItemId.get(id);
        if (!item) throw new ApiError(409, '対象アイテムが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
        sourceRows.set(id, item.sourceRowId);
      }
      const rowsToLock = fullPane ? [] : [...new Set(sourceRows.values())].sort();
      if (!fullPane) await lockPlanningSourceRows(client, rowsToLock);
      let current = fullPane ?? await resolveCurrentProjectionInTransaction({ dueSource: params.dueSource, client, siteKey: params.siteKey, sourceRowIds: rowsToLock, itemIds, policy });
      const restorePositions = readsOrigin && origin !== resource ? departurePositions(current, testBars, new Set([move.itemId])) : undefined;
      const priorItems = current.byItemId;
      if (move) {
        const applied = await applyOverridesInTransaction({ lockedCurrent: current, dueSource: params.dueSource, pieceKeys, client,
          siteKey: params.siteKey, sourceRevision: params.sourceRevision, requests: [move], sourceRowIds: sourceRows, policy, workCalendarModeByResource: new Map() });
        current = { ...current, overrides: applied.overrides, byItemId: projectCurrentItems(current, applied.overrides) };
      }
      const registered = new Set(stateOrder(state));
      for (const request of items) {
        const item = current.byItemId.get(request.itemId);
        if (!item || !registered.has(item.fseiban) || excluded.has(item.fseiban) || item.sourceRowId !== sourceRows.get(item.itemId)) {
          throw new ApiError(409, '対象アイテムが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
        }
        // The move was checked before changing its resource/version; neighbours still use their original revisions.
        if (request.itemId !== move?.itemId) assertItemRevision(request.itemRevision, item, request.overrideVersion);
        if (item.isCompleted) throw new ApiError(409, '完了済みの工程は並べ替えできません', undefined, 'COMPLETED_ITEM');
        if (planningBarResource(item) !== resource) {
          throw new ApiError(409, '同じ資源CDの中でのみ並べ替えできます', undefined, 'RESOURCE_ORDER_PANE_MISMATCH');
        }
      }
      const before = sortGrindingPlanningBoardProjectionItems(itemIds.map(id => priorItems.get(id)!).filter(i => planningBarResource(i) === resource),
        resourceSeibanOrder(state, policy)(resource), 'resource', 'alternate');
      const pins = new Map(items.map(({ itemId, orderPinned }: { itemId: string; orderPinned?: boolean }) => [itemId, orderPinned]));
      await recordChanges(client, params.siteKey, 'resource-order/bulk', orderChanges(before, itemIds, move ? [move.itemId] : params.movedIds === 'all' ? itemIds : params.movedIds, pins));
      const ranked = new Set(rankedItemIds);
      const wholeLane = fullPane !== undefined && ![...current.byItemId.values()].some(item => !ranked.has(item.itemId) && !item.isCompleted &&
        item.alternateRank != null && planningBarResource(item) === resource && registered.has(item.fseiban));
      // A lane sort names every bar as moved. Keep as many of its ranks as possible instead.
      const moved = move ? [move.itemId] : params.movedIds === 'all' ? [] : params.movedIds ?? [];
      const changed = changedOrderRows(params.siteKey, current.overrides, rankedItemIds.map(id => current.byItemId.get(id)!), moved, pins, wholeLane);
      const overrides = await writeRankOverrides(client, current.overrides, changed);
      const projected = projectCurrentItems(current, overrides);
      const result = { restorePositions, sourceRevision: boardRevision(state),
        laneRevisions: params.laneRevisions && savedPlanningLaneRevisions(current, projected.values(), testBars, resources, params.laneCategory),
        items: savedItemsWithLaterBars(projected, itemIds) };
      if (!move || !params.laneRevisions || resource == null || testBars.length) return result;
      prepareLane = () => {
        const ids = new Set(itemIds);
        const active = !params.laneCategory || params.laneCategory === 'all' ? activePlanningItem(state, policy) : undefined;
        for (const item of projected.values()) {
          if (resources.includes(planningBarResource(item)) && !excluded.has(item.fseiban) && (!active || active(item))) ids.add(item.itemId);
        }
        const rows = savedItemsWithLaterBars(projected, [...ids]);
        return { saved: { ...current, overrides }, resource, rows };
      };
      return result;
    });
    if (result) return { result, prepareLane };
  } catch (error) {
    rethrowWriteConflict(error, 'STALE_PLANNING_BOARD', undefined, { uniqueViolation: true });
  }
  return { result: await (op ? reorderPlanningTestBarLane(params, op) : reorderPlanningTestBarLane(params)) };
}

export { saveSeibanOrderInTransaction, updateGrindingPlanningBoardSeibanChecks, updateGrindingPlanningBoardSeibanOrder } from './seiban-write.js';
