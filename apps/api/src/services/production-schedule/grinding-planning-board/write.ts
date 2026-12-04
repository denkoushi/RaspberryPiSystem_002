import { GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT, planningBoardRankBand } from '@raspi-system/shared-types';
import { discoverSourceRows } from './write-source.js';
import { assertWritablePlanningItemIds } from '../missing-standard-hours-process.js';
import { clearedTestBarMount, hasPlanningTestBars, readPlanningTestBars, reorderPlanningTestBarLane } from './test-bars.js';
import { resolvePieceOverrideBase } from './piece-override-base.js';
import { mergeScheduleSourceOrder, readScheduleSourceExcludedFseibans } from './schedule-source.js';
import { getGrindingPlanningBoardResourceMinutes } from '../grinding-planning-board-resource-minutes.service.js';
import { acquireSessakuPieceLogicalLocks, encodeSessakuPieceKey, sessakuPieceKeyFromRow, sessakuPieceIdFromItemId, sessakuPieceItemIds, readSessakuPieceSets, type SessakuPieceLogicalKey } from '../sessaku-pieces/piece-key.js';
import { Prisma, type ProductionScheduleGrindingPlanningBoardOverride } from '@prisma/client';
import type { GrindingPlanningBoardSeibanChecksRequest, GrindingPlanningBoardSeibanChecksResponse, GrindingPlanningBoardCategory, GrindingPlanningBoardItem, GrindingPlanningBoardOverridesResponse, GrindingPlanningBoardRankResponse, GrindingPlanningBoardResourceOrderRequest, GrindingPlanningBoardResourceMoveRequest, GrindingPlanningBoardResourceOrderBulkRequest, GrindingPlanningBoardResourceOrderResponse, GrindingPlanningBoardResourceCapacityResponse } from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { getResourceCategoryPolicy, isProductionScheduleGrindingResourceCd, normalizeProductionScheduleResourceCd } from '../policies/resource-category-policy.service.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { acquireProductionScheduleParentRowLockInTransaction } from '../order-assignment/production-schedule-parent-row-lock.service.js';
import { projectGrindingPlanningBoard, buildGrindingPlanningBoardRowItemId, isGrindingPlanningBoardRowCompleted, sortGrindingPlanningBoardProjectionItems } from '../grinding-planning-board-projection.js';
import type { GrindingPlanningBoardProgressRow } from '../grinding-planning-board-projection-input.types.js';
import { buildWorkCalendarModeMap, listLoadBalancingWorkCalendarsResolved } from '../load-balancing/load-balancing-settings.service.js';
import { DEFAULT_WORK_CALENDAR_MODE, type WorkCalendarMode } from '../load-balancing/work-calendar-policy.js';
import { isGrindingPlanningBoardSpecialDueKind, resolveGrindingPlanningBoardSpecialDueExpiresAt } from '../grinding-planning-board-special-due.js';
import { assertItemRevision, MAX_ALTERNATE_RANK, asRowData, isCategoryResource, normalizeUniqueFseibans, resourceOrderLaneCd, resolvePlanningBoardDueRequest, type AppliedOverrides, type CurrentProjection, type OverrideRequest, type PersistedSpecialDue, type PlanningState, type WinnerRow, valueAsString, ymd } from './shared.js';
import { lockPlanningSourceRows } from './source-row-lock.js';
import { writePlanningBoardMounts } from './mount-write.js';
import { readMasterResourceCds, readOverrides, readRanks, readRowCompletionFlags, readRowDetails, readWinnerRowsByFseibans, readWinnerRowsByIds } from './source.js';
import { assertBoardRevision, boardRevision, ensurePlanningBoardState, getOrCreateState, lockState, readState, readStateUncheckedFseibans, stateUncheckedFseibans, stateOrder } from './state.js';

export async function readLivePieceKeys(client: Prisma.TransactionClient, rowIds: readonly string[]): Promise<SessakuPieceLogicalKey[]> {
  const rows = await readWinnerRowsByIds(client, rowIds);
  const sets = await readSessakuPieceSets(client, rows);
  return [...sets.values()].filter((set) => set.pieces.length);
}

export async function resolveCurrentProjectionInTransaction(params: { dueSource?: 'excel' | 'scaw'; allowPieceParent?: boolean; client: Prisma.TransactionClient; siteKey: string; sourceRowIds: readonly string[]; itemIds: readonly string[]; policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>>; includeAllOverrides?: boolean; resourceCapacity?: GrindingPlanningBoardResourceCapacityResponse; preloaded?: { rows: WinnerRow[]; state: PlanningState; overrides: Map<string, ProductionScheduleGrindingPlanningBoardOverride>; pieceSets?: Awaited<ReturnType<typeof readSessakuPieceSets>>; progressScope?: readonly WinnerRow[] } }): Promise<CurrentProjection> {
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
  const ranks = await readRanks(params.client, rows.map((row) => row.id), params.siteKey);
  const parentItemIds = rows.map((row) => buildGrindingPlanningBoardRowItemId(asRowData(row.rowData)));
  // A later bar's revision also covers its piece's own override, and saving a leading bar changes the later bars' revisions.
  const requestedPieceIds = new Set(params.itemIds.map(sessakuPieceIdFromItemId));
  const pieceItemIds = [...pieceSets.values()].flatMap((set) => set.pieces.filter((piece) => requestedPieceIds.has(piece.id)).flatMap(sessakuPieceItemIds));
  const overrides = params.preloaded?.overrides ?? await readOverrides(
    params.client,
    params.siteKey,
    params.includeAllOverrides ? undefined : [...new Set([...params.itemIds, ...pieceItemIds, ...parentItemIds])]
  );
  const masterResourceCds = await readMasterResourceCds(params.client);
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
  const common = { dueSource: params.dueSource, resourceMinutes, resourceCapacity: params.resourceCapacity, rows, details, ranks, overrides, pieceSets, includePieces: !params.allowPieceParent || params.itemIds.some((id) => sessakuPieceIdFromItemId(id) != null), progressRows, seibanOrder: stateOrder(state), isResourceInCategory: (resourceCd: string, category: GrindingPlanningBoardCategory) => isCategoryResource(resourceCd, category, params.policy) };
  const grinding = projectGrindingPlanningBoard({ ...common, category: 'grinding' });
  const cutting = projectGrindingPlanningBoard({ ...common, category: 'cutting' });
  const byItemId = new Map<string, GrindingPlanningBoardItem>();
  for (const item of [...grinding.allItems, ...cutting.allItems]) byItemId.set(item.itemId, item);
  for (const itemId of params.itemIds) {
    const item = byItemId.get(itemId);
    if (!item) throw new ApiError(409, '対象アイテムが消滅または工程区分が変わりました。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
    if (!params.sourceRowIds.includes(item.sourceRowId)) throw new ApiError(409, 'CSVの勝者行が更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
  }
  return { dueSource: params.dueSource, resourceMinutes, state, byItemId, overrides, rows, details, ranks, pieceSets, progressRows, policy: params.policy, masterResourceCds };
}

function sameDate(a: Date | null | undefined, b: Date | null | undefined): boolean { return ymd(a) === ymd(b); }

function sameTimestamp(a: Date | null | undefined, b: Date | null | undefined): boolean { return (a?.getTime() ?? null) === (b?.getTime() ?? null); }

export async function writeOverrideIfChanged(client: Prisma.TransactionClient, siteKey: string, itemId: string, current: ProductionScheduleGrindingPlanningBoardOverride | undefined, next: { overrideResourceCd: string | null; overrideDueDate: Date | null; dueDateCleared: boolean | null; alternateRank: number | null; orderPinned?: boolean; entered?: boolean; overrideDueDateSetAt?: Date | null } & PersistedSpecialDue, inherited?: ProductionScheduleGrindingPlanningBoardOverride): Promise<ProductionScheduleGrindingPlanningBoardOverride | undefined> {
  assertWritablePlanningItemIds([itemId]);
  const orderPinned = next.orderPinned ?? current?.orderPinned ?? false;
  const entered = next.entered ?? current?.entered ?? false;
  const overrideDueDateSetAt = next.overrideDueDateSetAt === undefined ? current?.overrideDueDateSetAt ?? null : next.overrideDueDateSetAt;
  // Without an own row the board shows the inherited one, so that is what a save must differ from.
  const base = current ?? inherited;
  const changed = !sameTimestamp(base?.overrideDueDateSetAt, overrideDueDateSetAt) || (base == null
    ? entered || orderPinned || next.overrideResourceCd != null || next.overrideDueDate != null || next.dueDateCleared != null || next.alternateRank != null || next.specialDueKind != null || next.specialDueExpiresAt != null
    : (current?.entered ?? false) !== entered || (base.orderPinned ?? false) !== orderPinned || base.overrideResourceCd !== next.overrideResourceCd || !sameDate(base.overrideDueDate, next.overrideDueDate) || (base.dueDateCleared ?? null) !== next.dueDateCleared || base.alternateRank !== next.alternateRank || (base.specialDueKind ?? null) !== next.specialDueKind || !sameTimestamp(base.specialDueExpiresAt, next.specialDueExpiresAt));
  if (!changed) return current;
  return client.productionScheduleGrindingPlanningBoardOverride.upsert({
    where: { csvDashboardId_siteKey_itemKey: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, itemKey: itemId } },
    create: { overrideDueDateSetAt, orderPinned, entered, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, itemKey: itemId, overrideResourceCd: next.overrideResourceCd, overrideDueDate: next.overrideDueDate, dueDateCleared: next.dueDateCleared, alternateRank: next.alternateRank, specialDueKind: next.specialDueKind, specialDueExpiresAt: next.specialDueExpiresAt },
    update: { overrideDueDateSetAt, orderPinned, entered, overrideResourceCd: next.overrideResourceCd, overrideDueDate: next.overrideDueDate, dueDateCleared: next.dueDateCleared, alternateRank: next.alternateRank, specialDueKind: next.specialDueKind, specialDueExpiresAt: next.specialDueExpiresAt, version: { increment: 1 } }
  });
}

async function readSpecialDueCalendarModes(siteKey: string, requests: readonly OverrideRequest[]): Promise<ReadonlyMap<string, WorkCalendarMode>> {
  if (!requests.some((request) => request.specialDue === 'overnight')) return new Map();
  const settings = await listLoadBalancingWorkCalendarsResolved(siteKey);
  return buildWorkCalendarModeMap(settings.items);
}

async function applyOverridesInTransaction(params: { entryOrder?: true; lockedCurrent?: CurrentProjection; dueSource?: 'excel' | 'scaw'; pieceKeys: readonly SessakuPieceLogicalKey[]; client: Prisma.TransactionClient; siteKey: string; sourceRevision: string; requests: readonly OverrideRequest[]; sourceRowIds: ReadonlyMap<string, string>; policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>>; workCalendarModeByResource: ReadonlyMap<string, WorkCalendarMode> }): Promise<AppliedOverrides> {
  const rowsToLock = Array.from(new Set(params.sourceRowIds.values())).sort();
  if (!params.lockedCurrent) {
    await acquireSessakuPieceLogicalLocks(params.client, params.pieceKeys);
    // Serialize every override read/write with lane rewrites, including piece-free rows.
    await lockState(params.client, params.siteKey);
    for (const sourceRowId of rowsToLock) {
      await acquireProductionScheduleParentRowLockInTransaction(params.client, sourceRowId);
      const locked = await params.client.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "CsvDashboardRow" WHERE "id" = ${sourceRowId} AND "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} FOR UPDATE`;
      if (!locked[0]) throw new ApiError(409, '元行が消滅しています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
    }
  }
  const current = params.lockedCurrent ?? await resolveCurrentProjectionInTransaction({ dueSource: params.dueSource, client: params.client, siteKey: params.siteKey, sourceRowIds: rowsToLock, itemIds: params.requests.map((request) => request.itemId), policy: params.policy });
  // Non-position edits are guarded only by itemRevision/overrideVersion; rank edits also need the board revision (unchanged neighbours keep their revision).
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
        if (!current.masterResourceCds.has(candidate)) throw new ApiError(400, '資源マスタに存在しない資源CDです', undefined, 'UNKNOWN_RESOURCE');
        if (!isCategoryResource(candidate, sourceCategory, params.policy)) throw new ApiError(400, '同じ工程区分の資源CDを指定してください', undefined, 'RESOURCE_CATEGORY_MISMATCH');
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
    if (item.effectiveResourceCd && (resourceChanged || request.entered === false || request.mountedResourceCd === null)) {
      clearedMounts.push({ sourceRowId: item.sourceRowId, itemKey: item.itemId, resourceCd: item.effectiveResourceCd });
    }
    desired.push({ request, currentOverride, inherited: currentOverride ? undefined : placement, next: { overrideDueDateSetAt: nextOverrideDueSetAt, orderPinned: request.orderPinned ?? placement?.orderPinned, entered: request.entered, overrideResourceCd: nextOverrideResource, overrideDueDate: nextOverrideDue, dueDateCleared: nextDueDateCleared, alternateRank: request.alternateRank !== undefined ? request.alternateRank : resourceChanged || dueChanged && !item.entered ? null : placement?.alternateRank ?? null, specialDueKind: nextSpecialDueKind, specialDueExpiresAt: nextSpecialDueExpiresAt } });
  }
  if (params.requests.some((request) => request.entered !== undefined || request.alternateRank !== undefined)) assertBoardRevision(params.sourceRevision, current.state);
  const overrides = new Map(current.overrides);
  for (const update of desired) {
    const saved = await writeOverrideIfChanged(params.client, params.siteKey, update.request.itemId, update.currentOverride, update.next, update.inherited);
    if (saved) overrides.set(update.request.itemId, saved);
  }
  await writePlanningBoardMounts(params.client, current, params.siteKey, params.requests, clearedMounts);
  return { state: current.state, current, overrides };
}

/** The saved bars plus the later bars of each saved leading bar, whose revisions the save also changed. */
function savedItemsWithLaterBars(projected: ReadonlyMap<string, GrindingPlanningBoardItem>, savedItemIds: readonly string[]): GrindingPlanningBoardItem[] {
  const requested = new Set(savedItemIds);
  const later = [...projected.values()].filter((item) => item.pieceId && !requested.has(item.itemId) && requested.has(`piece:${item.pieceId}`));
  return [...savedItemIds.map((itemId) => {
    const item = projected.get(itemId);
    if (!item) throw new ApiError(409, '対象アイテムが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
    return item;
  }), ...later];
}

export function projectCurrentItems(current: CurrentProjection, overrides: ReadonlyMap<string, ProductionScheduleGrindingPlanningBoardOverride>): Map<string, GrindingPlanningBoardItem> {
  const common = {
    dueSource: current.dueSource, resourceMinutes: current.resourceMinutes,
    rows: current.rows,
    pieceSets: current.pieceSets,
    includePieces: true,
    details: current.details,
    ranks: current.ranks,
    overrides,
    progressRows: current.progressRows,
    seibanOrder: stateOrder(current.state),
    isResourceInCategory: (resourceCd: string, category: GrindingPlanningBoardCategory) => isCategoryResource(resourceCd, category, current.policy)
  };
  const byItemId = new Map<string, GrindingPlanningBoardItem>();
  for (const category of ['grinding', 'cutting'] as const) {
    for (const item of projectGrindingPlanningBoard({ ...common, category }).allItems) byItemId.set(item.itemId, item);
  }
  return byItemId;
}

export async function updateGrindingPlanningBoardPins(params: { dueSource?: 'excel' | 'scaw'; siteKey: string; sourceRevision: string; items: Pick<OverrideRequest, 'itemId' | 'itemRevision' | 'overrideVersion'>[]; pinned: boolean }): Promise<GrindingPlanningBoardOverridesResponse> {
  return updateGrindingPlanningBoardOverrides({ ...params, items: params.items.map((item) => ({ ...item, orderPinned: params.pinned })) });
}

export async function updateGrindingPlanningBoardOverrides(params: { entryOrder?: true; dueSource?: 'excel' | 'scaw'; siteKey: string; sourceRevision: string; items: OverrideRequest[] }): Promise<GrindingPlanningBoardOverridesResponse> {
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
    // into a false serialization conflict.
    const result = await prisma.$transaction(async (client) => {
      const applied = await applyOverridesInTransaction({ dueSource: params.dueSource, pieceKeys, client, siteKey: params.siteKey, sourceRevision: params.sourceRevision, entryOrder: params.entryOrder, requests, sourceRowIds, policy, workCalendarModeByResource });
      if (params.entryOrder) assertBoardRevision(params.sourceRevision, applied.state);
      if (testRanks.length) {
        const { testBars, nameUsedAt } = await readPlanningTestBars(client, params.siteKey), tests = new Map(testBars.map((item) => [item.itemId, item]));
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
          if (request.alternateRank !== bar.alternateRank || resourceCd !== bar.resourceCd) await client.productionScheduleGrindingPlanningBoardTestBar.update({
            where: { id: bar.itemId.slice(5) }, data: { alternateRank: request.alternateRank, resourceCd, version: { increment: 1 }, updatedAt: nameUsedAt.get(bar.itemId.slice(5)), ...(resourceCd !== bar.resourceCd ? clearedTestBarMount : {}) }
          });
        }
      }
      const projectedItems = projectCurrentItems(applied.current, applied.overrides);
      const mountRequests = new Map(requests.filter((request) => request.mountedResourceCd !== undefined)
        .map((request) => [request.itemId, request]));
      const items = savedItemsWithLaterBars(projectedItems, requests.map((request) => request.itemId)).map((item) =>
        mountRequests.has(item.itemId) ? { ...item, mountedResourceCd: mountRequests.get(item.itemId)!.mountedResourceCd, mountedPalletNo: mountRequests.get(item.itemId)!.mountedPalletNo ?? null } : item);
      const state = params.entryOrder
        ? await client.productionScheduleGrindingPlanningBoardState.update({ where: { id: applied.state.id }, data: { version: { increment: 1 } } })
        : applied.state;
      return { state, items, testBars: testRanks.length ? (await readPlanningTestBars(client, params.siteKey)).testBars : undefined };
    }, { isolationLevel: pieceKeys.length || requests.some((request) =>
      request.mountedResourceCd !== undefined || request.resourceCd !== undefined || request.entered === false)
      ? Prisma.TransactionIsolationLevel.ReadCommitted : Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000, maxWait: 15000 });
    return {
      sourceRevision: boardRevision(result.state),
      items: result.items, ...(result.testBars ? { testBars: result.testBars } : {})
    };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2034' || error.code === 'P2002')) throw new ApiError(409, '同時更新がありました。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD');
    throw error;
  }
}

export async function updateGrindingPlanningBoardRank(params: { dueSource?: 'excel' | 'scaw'; siteKey: string; sourceRevision: string; itemId: string; itemRevision: string; overrideVersion?: number; alternateRank: number | null }): Promise<GrindingPlanningBoardRankResponse> {
  if (params.alternateRank != null && (!Number.isSafeInteger(params.alternateRank) || params.alternateRank < 1 || params.alternateRank > MAX_ALTERNATE_RANK)) throw new ApiError(400, '個別順位は1以上2147483647以下で指定してください', undefined, 'INVALID_ALTERNATE_RANK');
  const sourceRowIds = await discoverSourceRows([params.itemId]);
  await ensurePlanningBoardState(params.siteKey);
  const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey });
  const workCalendarModeByResource = new Map<string, WorkCalendarMode>();
  const pieceKeys = await readLivePieceKeys(prisma, [...sourceRowIds.values()]);
  try {
    const result = await prisma.$transaction((client) => applyOverridesInTransaction({ dueSource: params.dueSource, pieceKeys, client, siteKey: params.siteKey, sourceRevision: params.sourceRevision, requests: [{ itemId: params.itemId, itemRevision: params.itemRevision, overrideVersion: params.overrideVersion, alternateRank: params.alternateRank }], sourceRowIds, policy, workCalendarModeByResource }), { isolationLevel: pieceKeys.length ? Prisma.TransactionIsolationLevel.ReadCommitted : Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000, maxWait: 15000 });
    const [item, ...laterItems] = savedItemsWithLaterBars(projectCurrentItems(result.current, result.overrides), [params.itemId]);
    return {
      sourceRevision: boardRevision(result.state),
      itemId: item.itemId,
      itemRevision: item.itemRevision,
      overrideVersion: item.version,
      alternateRank: item.alternateRank,
      ...(laterItems.length ? { laterItems } : {})
    };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2034' || error.code === 'P2002')) throw new ApiError(409, '同時更新がありました。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD');
    throw error;
  }
}

export async function updateGrindingPlanningBoardResourceOrder(params: {
  siteKey: string;
} & GrindingPlanningBoardResourceOrderRequest): Promise<GrindingPlanningBoardResourceOrderResponse> {
  assertWritablePlanningItemIds([params.itemId, params.targetItemId]);
  if (params.itemId.startsWith('test:') || params.targetItemId.startsWith('test:')) return reorderPlanningTestBarLane(params);
  if (params.itemId === params.targetItemId) {
    throw new ApiError(400, '同じアイテムの前後には移動できません', undefined, 'INVALID_RESOURCE_ORDER_TARGET');
  }
  const plannedState = await getOrCreateState(params.siteKey, [], prisma);
  const pieceKeys = await prisma.productionScheduleSessakuPieceSet.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: { in: stateOrder(plannedState) }, pieces: { some: {} } }
  });
  const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey });
  const excluded = new Set(await readScheduleSourceExcludedFseibans(params.scheduleSource));
  try {
    const result = await prisma.$transaction(async (client) => {
      await acquireSessakuPieceLogicalLocks(client, pieceKeys);
      const lockedState = await lockState(client, params.siteKey);
      assertBoardRevision(params.sourceRevision, lockedState);
      const registeredFseibans = new Set(stateOrder(lockedState));
      const winnerRows = await readWinnerRowsByFseibans(client, [...registeredFseibans]);
      const registeredRows = winnerRows.filter((row) => registeredFseibans.has(valueAsString(asRowData(row.rowData), 'FSEIBAN')));
      const allOverrides = await readOverrides(client, params.siteKey);
      // Select the resource's parents before hydrating details or calculating progress.
      const parentByItem = new Map(registeredRows.map((row) => [buildGrindingPlanningBoardRowItemId(asRowData(row.rowData)), row]));
      const sets = await readSessakuPieceSets(client, registeredRows);
      for (const row of registeredRows) for (const piece of sets.get(encodeSessakuPieceKey(sessakuPieceKeyFromRow(row.rowData)))?.pieces ?? []) { for (const itemId of sessakuPieceItemIds(piece)) parentByItem.set(itemId, row); }
      const sourceParent = parentByItem.get(params.itemId);
      const targetParent = parentByItem.get(params.targetItemId);
      if (!sourceParent || !targetParent) throw new ApiError(409, '対象アイテムが消滅しています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
      const originalResource = normalizeProductionScheduleResourceCd(valueAsString(asRowData(sourceParent.rowData), 'FSIGENCD'));
      const resource = allOverrides.get(params.itemId)?.overrideResourceCd ?? originalResource;
      if (await hasPlanningTestBars(params.siteKey, resource, client)) return null;
      const category: GrindingPlanningBoardCategory = isCategoryResource(originalResource, 'grinding', policy) ? 'grinding' : 'cutting';
      const candidateIds = new Set([sourceParent.id, targetParent.id]);
      for (const [itemId, row] of parentByItem) {
        const original = normalizeProductionScheduleResourceCd(valueAsString(asRowData(row.rowData), 'FSIGENCD'));
        if (isCategoryResource(original, category, policy) && (allOverrides.get(itemId)?.overrideResourceCd ?? original) === resource) candidateIds.add(row.id);
      }
      const candidateRows = registeredRows.filter((row) => candidateIds.has(row.id));
      const registeredRowIds = candidateRows.map((row) => row.id).sort();
      const beforeLock = await resolveCurrentProjectionInTransaction({ dueSource: params.dueSource,
        client,
        siteKey: params.siteKey,
        sourceRowIds: registeredRowIds,
        itemIds: [params.itemId, params.targetItemId],
        policy,
        includeAllOverrides: true,
        preloaded: { rows: candidateRows, state: lockedState, overrides: allOverrides }
      });
      const sourceBeforeLock = beforeLock.byItemId.get(params.itemId);
      const targetBeforeLock = beforeLock.byItemId.get(params.targetItemId);
      if (!sourceBeforeLock || !targetBeforeLock) throw new ApiError(409, '対象アイテムが消滅しています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
      const sourceCategoryBeforeLock: GrindingPlanningBoardCategory = isCategoryResource(sourceBeforeLock.originalResourceCd, 'grinding', policy)
        ? 'grinding'
        : 'cutting';
      const sourceResourceBeforeLock = sourceBeforeLock.effectiveResourceCd ?? sourceBeforeLock.originalResourceCd;
      const targetResourceBeforeLock = targetBeforeLock.effectiveResourceCd ?? targetBeforeLock.originalResourceCd;
      const paneRowIds = [...new Set([...beforeLock.byItemId.values()]
        .filter((item) =>
          isCategoryResource(item.originalResourceCd, sourceCategoryBeforeLock, policy) &&
          sourceResourceBeforeLock != null &&
          (item.effectiveResourceCd ?? item.originalResourceCd) === sourceResourceBeforeLock
        )
        .map((item) => item.sourceRowId))].sort();
      if (targetResourceBeforeLock !== sourceResourceBeforeLock || paneRowIds.length === 0) {
        throw new ApiError(409, '同じ資源CDの中でのみ並べ替えできます', undefined, 'RESOURCE_ORDER_PANE_MISMATCH');
      }
      for (const sourceRowId of paneRowIds) {
        await acquireProductionScheduleParentRowLockInTransaction(client, sourceRowId);
        const locked = await client.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "CsvDashboardRow" WHERE "id" = ${sourceRowId} AND "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} FOR UPDATE`;
        if (!locked[0]) throw new ApiError(409, '元行が消滅しています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
      }
      // Overrides were read under the site state lock, shared by all override writers.
      // Logical locks protect pieces; the parent locks above serialize parent writes.
      const current = beforeLock;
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
      const sourceResource = source.effectiveResourceCd ?? source.originalResourceCd;
      const targetResource = target.effectiveResourceCd ?? target.originalResourceCd;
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
        (item.effectiveResourceCd ?? item.originalResourceCd) === sourceResource
      );
      const ordered = sortGrindingPlanningBoardProjectionItems(
        pane,
        stateOrder(current.state),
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
        return { state: lockedState, items: ordered.filter((item) => !excluded.has(item.fseiban)) };
      }

      const overrides = new Map(current.overrides);
      const bandItems = ordered.filter((item) => planningBoardRankBand(item, true) === sourceSpecialDueBand);
      for (const [index, item] of bandItems.entries()) {
        if (index + 1 > MAX_ALTERNATE_RANK) throw new ApiError(400, '資源CD内のアイテム数が上限を超えています', undefined, 'RESOURCE_ORDER_LIMIT_EXCEEDED');
        const currentOverride = current.overrides.get(item.itemId);
        const placement = resolvePieceOverrideBase(current.overrides, item.itemId, item.parentItemId);
        const saved = await writeOverrideIfChanged(client, params.siteKey, item.itemId, currentOverride, {
          overrideResourceCd: placement?.overrideResourceCd ?? null, overrideDueDate: placement?.overrideDueDate ?? null,
          dueDateCleared: placement?.dueDateCleared ?? null, alternateRank: index + 1,
          specialDueKind: placement?.specialDueKind ?? null, specialDueExpiresAt: placement?.specialDueExpiresAt ?? null,
          overrideDueDateSetAt: placement?.overrideDueDateSetAt, orderPinned: placement?.orderPinned
        });
        if (saved) overrides.set(item.itemId, saved);
      }
      const projectedItems = projectCurrentItems(current, overrides);
      return { state: lockedState, items: savedItemsWithLaterBars(projectedItems, ordered.filter((item) => !excluded.has(item.fseiban)).map((item) => item.itemId)) };
    }, { isolationLevel: pieceKeys.length ? Prisma.TransactionIsolationLevel.ReadCommitted : Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000, maxWait: 15000 });
    // Release the board locks before entering the mixed-lane transaction.
    if (result === null) return reorderPlanningTestBarLane(params);
    return { sourceRevision: boardRevision(result.state), items: result.items };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2034' || error.code === 'P2002')) throw new ApiError(409, '同時更新がありました。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD');
    throw error;
  }
}

export async function updateGrindingPlanningBoardResourceOrderBulk(params: {
  siteKey: string;
} & GrindingPlanningBoardResourceOrderBulkRequest): Promise<GrindingPlanningBoardResourceOrderResponse> {
  return saveGrindingPlanningBoardResourceOrderBulk(params);
}

export async function updateGrindingPlanningBoardResourceMove(params: { siteKey: string } & GrindingPlanningBoardResourceMoveRequest): Promise<GrindingPlanningBoardResourceOrderResponse> {
  const member = params.items.find((item) => item.itemId === params.move.itemId);
  if (!member || member.itemRevision !== params.move.itemRevision || member.overrideVersion !== params.move.overrideVersion) {
    throw new ApiError(400, '移動するアイテムを同じリビジョンで並び順に含めてください', undefined, 'INVALID_RESOURCE_ORDER_ITEMS');
  }
  return saveGrindingPlanningBoardResourceOrderBulk({ ...params, resourceCd: params.move.resourceCd }, params.move);
}

async function saveGrindingPlanningBoardResourceOrderBulk(params: { siteKey: string } & GrindingPlanningBoardResourceOrderBulkRequest,
  move?: GrindingPlanningBoardResourceMoveRequest['move']): Promise<GrindingPlanningBoardResourceOrderResponse> {
  assertWritablePlanningItemIds(params.items.map((item) => item.itemId));
  if (!move && (params.items.some((item) => item.itemId.startsWith('test:')) || await hasPlanningTestBars(params.siteKey, resourceOrderLaneCd(params.resourceCd)))) return reorderPlanningTestBarLane(params);
  const itemIds = params.items.map((item) => item.itemId);
  if (itemIds.length < 1 || itemIds.length > GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT || new Set(itemIds).size !== itemIds.length) {
    throw new ApiError(400, `1〜${GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT}件の重複しないアイテムを指定してください`, undefined, 'INVALID_RESOURCE_ORDER_ITEMS');
  }
  const sourceRows = await discoverSourceRows(itemIds);
  await ensurePlanningBoardState(params.siteKey);
  const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey });
  const movePieceKeys = move && params.scheduleSource && params.scheduleSource !== 'both'
    ? await readLivePieceKeys(prisma, [sourceRows.get(move.itemId)!]) : [];
  const pieceKeys = params.scheduleSource && params.scheduleSource !== 'both'
    ? [...movePieceKeys, ...await prisma.productionScheduleSessakuPieceSet.findMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: { in: stateOrder(await getOrCreateState(params.siteKey, [], prisma)) }, pieces: { some: {} } } })]
    : await readLivePieceKeys(prisma, [...sourceRows.values()]);
  const resource = resourceOrderLaneCd(params.resourceCd);
  const excluded = new Set(await readScheduleSourceExcludedFseibans(params.scheduleSource));
  try {
    const result = await prisma.$transaction(async (client) => {
      await acquireSessakuPieceLogicalLocks(client, pieceKeys);
      const state = await lockState(client, params.siteKey);
      assertBoardRevision(params.sourceRevision, state);
      if (move && (params.items.some((item) => item.itemId.startsWith('test:')) || await hasPlanningTestBars(params.siteKey, resource, client))) {
        throw new ApiError(409, 'テスト加工のある資源CDへの移動は個別に保存してください', undefined, 'RESOURCE_MOVE_TEST_BARS_UNSUPPORTED');
      }
      let fullPane: CurrentProjection | undefined; let rankedItemIds = itemIds;
      if (params.scheduleSource && params.scheduleSource !== 'both') {
        const rows = await readWinnerRowsByFseibans(client, stateOrder(state));
        fullPane = await resolveCurrentProjectionInTransaction({ dueSource: params.dueSource, client, siteKey: params.siteKey, sourceRowIds: rows.map((row) => row.id), itemIds, policy, preloaded: { rows, state, overrides: await readOverrides(client, params.siteKey) } });
        const first = fullPane.byItemId.get(itemIds[0]!);
        if (!first) throw new ApiError(409, '対象アイテムが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
        const category = isCategoryResource(first.originalResourceCd, 'grinding', policy) ? 'grinding' : 'cutting';
        const paneItems = [...fullPane.byItemId.values()].map((item) => move?.itemId === item.itemId ? { ...item, effectiveResourceCd: resource,
          alternateRank: item.effectiveResourceCd === resource ? item.alternateRank : null } : item);
        const pane = sortGrindingPlanningBoardProjectionItems(paneItems.filter((item) =>
          isCategoryResource(item.originalResourceCd, category, policy) && (item.effectiveResourceCd ?? item.originalResourceCd) === resource), stateOrder(state), 'resource', 'alternate');
        const requested = new Set(itemIds); rankedItemIds = mergeScheduleSourceOrder(pane.map((item) => item.itemId), itemIds);
        if (pane.filter((item) => requested.has(item.itemId)).length !== itemIds.length) throw new ApiError(409, '同じ資源CDの中でのみ並べ替えできます', undefined, 'RESOURCE_ORDER_PANE_MISMATCH');
      }
      const rowsToLock = [...new Set(fullPane ? rankedItemIds.map((id) => fullPane!.byItemId.get(id)!.sourceRowId) : sourceRows.values())].sort();
      await lockPlanningSourceRows(client, rowsToLock);
      let current = fullPane ?? await resolveCurrentProjectionInTransaction({ dueSource: params.dueSource, client, siteKey: params.siteKey, sourceRowIds: rowsToLock, itemIds, policy });
      if (move) {
        const applied = await applyOverridesInTransaction({ lockedCurrent: current, dueSource: params.dueSource, pieceKeys, client,
          siteKey: params.siteKey, sourceRevision: params.sourceRevision, requests: [move], sourceRowIds: sourceRows, policy, workCalendarModeByResource: new Map() });
        current = { ...current, overrides: applied.overrides, byItemId: projectCurrentItems(current, applied.overrides) };
      }
      const registered = new Set(stateOrder(state));
      for (const request of params.items) {
        const item = current.byItemId.get(request.itemId)!;
        if (!registered.has(item.fseiban) || excluded.has(item.fseiban) || item.sourceRowId !== sourceRows.get(item.itemId)) {
          throw new ApiError(409, '対象アイテムが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
        }
        // The move was checked before changing its resource/version; neighbours still use their original revisions.
        if (request.itemId !== move?.itemId) assertItemRevision(request.itemRevision, item, request.overrideVersion);
        if (item.isCompleted) throw new ApiError(409, '完了済みの工程は並べ替えできません', undefined, 'COMPLETED_ITEM');
        if ((item.effectiveResourceCd ?? item.originalResourceCd) !== resource) {
          throw new ApiError(409, '同じ資源CDの中でのみ並べ替えできます', undefined, 'RESOURCE_ORDER_PANE_MISMATCH');
        }
      }
      const overrides = new Map(current.overrides);
      for (const [index, itemId] of rankedItemIds.entries()) {
        const previous = current.overrides.get(itemId);
        const placement = resolvePieceOverrideBase(current.overrides, itemId, current.byItemId.get(itemId)?.parentItemId);
        const saved = await writeOverrideIfChanged(client, params.siteKey, itemId, previous, {
          overrideResourceCd: placement?.overrideResourceCd ?? null, overrideDueDate: placement?.overrideDueDate ?? null,
          dueDateCleared: placement?.dueDateCleared ?? null, alternateRank: index + 1,
          specialDueKind: placement?.specialDueKind ?? null, specialDueExpiresAt: placement?.specialDueExpiresAt ?? null,
          overrideDueDateSetAt: placement?.overrideDueDateSetAt, orderPinned: placement?.orderPinned
        });
        if (saved) overrides.set(itemId, saved);
      }
      const projected = projectCurrentItems(current, overrides);
      return { sourceRevision: boardRevision(state), items: savedItemsWithLaterBars(projected, itemIds) };
    }, { isolationLevel: pieceKeys.length || move ? Prisma.TransactionIsolationLevel.ReadCommitted : Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000, maxWait: 15000 });
    return result;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2034' || error.code === 'P2002')) throw new ApiError(409, '同時更新がありました。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD');
    throw error;
  }
}

export async function saveSeibanOrderInTransaction(
  client: Prisma.TransactionClient, current: PlanningState, nextOrder: string[],
  newUncheckedFseibans: readonly string[] = [], recheckedFseibans?: ReadonlySet<string>
): Promise<PlanningState> {
  const currentOrder = stateOrder(current);
  const orderChanged = JSON.stringify(currentOrder) !== JSON.stringify(nextOrder);
  if (!orderChanged) {
    if (!recheckedFseibans?.size) return current;
    const candidates = current.uncheckedFseibans == null ? currentOrder : stateUncheckedFseibans(current);
    if (!candidates.some((fseiban) => recheckedFseibans.has(fseiban))) return current;
  }
  const previousOrder = new Set(currentOrder);
  const unchecked = new Set([
    ...(await readStateUncheckedFseibans(current, client)).filter((fseiban) => !recheckedFseibans?.has(fseiban)),
    ...newUncheckedFseibans.filter((fseiban) => !previousOrder.has(fseiban))
  ]);
  return client.productionScheduleGrindingPlanningBoardState.update({ where: { id: current.id }, data: {
    seibanOrder: nextOrder, uncheckedFseibans: nextOrder.filter((fseiban) => unchecked.has(fseiban)), version: { increment: 1 }
  } });
}

export async function updateGrindingPlanningBoardSeibanChecks(params: GrindingPlanningBoardSeibanChecksRequest & { siteKey: string }): Promise<GrindingPlanningBoardSeibanChecksResponse> {
  await ensurePlanningBoardState(params.siteKey);
  try {
    const state = await prisma.$transaction(async (client) => {
      const current = await lockState(client, params.siteKey);
      assertBoardRevision(params.sourceRevision, current);
      const requested = new Set(normalizeUniqueFseibans(params.uncheckedFseibans));
      const uncheckedFseibans = stateOrder(current).filter((fseiban) => requested.has(fseiban));
      if (current.uncheckedFseibans != null && JSON.stringify(stateUncheckedFseibans(current)) === JSON.stringify(uncheckedFseibans)) return current;
      return client.productionScheduleGrindingPlanningBoardState.update({ where: { id: current.id }, data: { uncheckedFseibans, version: { increment: 1 } } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return { sourceRevision: boardRevision(state), uncheckedFseibans: stateUncheckedFseibans(state) };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2034' || error.code === 'P2002')) throw new ApiError(409, '同時更新がありました。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ORDER');
    throw error;
  }
}

export async function updateGrindingPlanningBoardSeibanOrder(params: {
  siteKey: string; sourceRevision: string; fseibans: string[];
  newUncheckedFseibans?: readonly string[]; recheckedFseibans?: ReadonlySet<string>;
}, saveImportProgress?: (client: Prisma.TransactionClient) => Promise<void>): Promise<{ sourceRevision: string; seibanOrder: string[]; uncheckedFseibans: string[] }> {
  const normalizedOrder = normalizeUniqueFseibans(params.fseibans);
  const nextOrder = normalizedOrder;
  const rows = await readWinnerRowsByFseibans(prisma, nextOrder);
  const known = new Set(rows.map((row) => valueAsString(asRowData(row.rowData), 'FSEIBAN')).filter(Boolean));
  const existingState = await getOrCreateState(params.siteKey, Array.from(known), prisma);
  const existingOrder = new Set(stateOrder(existingState));
  if (nextOrder.some((value) => !known.has(value) && !existingOrder.has(value))) throw new ApiError(400, '存在しない製番は登録できません', undefined, 'UNKNOWN_SEIBAN');
  try {
    const state = await prisma.$transaction(async (client) => {
      const current = await lockState(client, params.siteKey);
      assertBoardRevision(params.sourceRevision, current);
      const saved = await saveSeibanOrderInTransaction(client, current, nextOrder, params.newUncheckedFseibans, params.recheckedFseibans);
      // Commit the recheck and its retry checkpoint together.
      await saveImportProgress?.(client);
      return saved;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return { sourceRevision: boardRevision(state), seibanOrder: stateOrder(state), uncheckedFseibans: await readStateUncheckedFseibans(state, prisma) };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2034' || error.code === 'P2002')) throw new ApiError(409, '同時更新がありました。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ORDER');
    throw error;
  }
}
