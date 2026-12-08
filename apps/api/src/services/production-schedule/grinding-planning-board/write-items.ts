import type { Prisma, ProductionScheduleGrindingPlanningBoardOverride } from '@prisma/client';
import type { GrindingPlanningBoardCategory, GrindingPlanningBoardItem, GrindingPlanningBoardResourceCapacityResponse } from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { projectGrindingPlanningBoard, buildGrindingPlanningBoardRowItemId, isGrindingPlanningBoardRowCompleted } from '../grinding-planning-board-projection.js';
import type { GrindingPlanningBoardProgressRow } from '../grinding-planning-board-projection-input.types.js';
import { getGrindingPlanningBoardResourceMinutes } from '../grinding-planning-board-resource-minutes.service.js';
import { assertWritablePlanningItemIds } from '../missing-standard-hours-process.js';
import { normalizeProductionScheduleResourceCd, type getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { encodeSessakuPieceKey, sessakuPieceKeyFromRow, sessakuPieceIdFromItemId, sessakuPieceItemIds, readSessakuPieceSets } from '../sessaku-pieces/piece-key.js';
import { asRowData, isCategoryResource, type CurrentProjection, type PersistedSpecialDue, type PlanningState, type WinnerRow, valueAsString, ymd } from './shared.js';
import { readMasterResourceCds, readOverrides, readRanks, readRowCompletionFlags, readRowDetails, readWinnerRowsByIds } from './source.js';
import { readState, stateOrder } from './state.js';

export async function resolveCurrentProjectionInTransaction(params: { dueSource?: 'excel' | 'scaw'; allowPieceParent?: boolean; allowMissingItems?: boolean; placementOnly?: boolean; client: Prisma.TransactionClient; siteKey: string; sourceRowIds: readonly string[]; itemIds: readonly string[]; policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>>; includeAllOverrides?: boolean; resourceCapacity?: GrindingPlanningBoardResourceCapacityResponse; preloaded?: { rows: WinnerRow[]; state: PlanningState; overrides: Map<string, ProductionScheduleGrindingPlanningBoardOverride>; pieceSets?: Awaited<ReturnType<typeof readSessakuPieceSets>>; progressScope?: readonly WinnerRow[] } }): Promise<CurrentProjection> {
  assertWritablePlanningItemIds([...params.itemIds, ...params.sourceRowIds]);
  const state = params.preloaded?.state ?? await readState(params.client, params.siteKey);
  const rows = params.preloaded?.rows ?? await readWinnerRowsByIds(params.client, params.sourceRowIds);
  const pieceSets = params.preloaded?.pieceSets ?? await readSessakuPieceSets(params.client, rows);
  const resourceMinutes = await getGrindingPlanningBoardResourceMinutes({ siteKey: params.siteKey }, params.client);
  if (!params.allowPieceParent && !params.allowMissingItems) for (const row of rows) {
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
  const pieceItemIds = [...pieceSets.values()].flatMap((set) => set.pieces.filter((piece) => requestedPieceIds.has(piece.id)).flatMap(sessakuPieceItemIds));
  const overrides = params.preloaded?.overrides ?? await readOverrides(
    params.client,
    params.siteKey,
    params.includeAllOverrides ? undefined : [...new Set([...params.itemIds, ...pieceItemIds, ...parentItemIds])]
  );
  const masterResourceCds = params.placementOnly ? new Set<string>() : await readMasterResourceCds(params.client);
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
  const common = { placementOnly: params.placementOnly, dueSource: params.dueSource, resourceMinutes, resourceCapacity: params.resourceCapacity, rows, details, ranks, overrides, pieceSets, includePieces: !params.allowPieceParent || params.itemIds.some((id) => sessakuPieceIdFromItemId(id) != null), progressRows, seibanOrder: stateOrder(state), isResourceInCategory: (resourceCd: string, category: GrindingPlanningBoardCategory) => isCategoryResource(resourceCd, category, params.policy) };
  const grinding = projectGrindingPlanningBoard({ ...common, category: 'grinding' });
  const cutting = projectGrindingPlanningBoard({ ...common, category: 'cutting' });
  const byItemId = new Map<string, GrindingPlanningBoardItem>();
  for (const item of [...grinding.allItems, ...cutting.allItems]) byItemId.set(item.itemId, item);
  for (const itemId of params.allowMissingItems ? [] : params.itemIds) {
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
    isResourceInCategory: (resourceCd: string, category: GrindingPlanningBoardCategory) => isCategoryResource(resourceCd, category, current.policy)
  };
  const byItemId = new Map<string, GrindingPlanningBoardItem>();
  for (const category of ['grinding', 'cutting'] as const) {
    for (const item of projectGrindingPlanningBoard({ ...common, category }).allItems) byItemId.set(item.itemId, item);
  }
  return byItemId;
}
