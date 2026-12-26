import { itemDecorator, type ProjectionCache } from './grinding-planning-board/projection-cache.js';
import type {
  GrindingPlanningBoardRowData,
  GrindingPlanningBoardProjectionRow,
  GrindingPlanningBoardProjectionRowDetail,
  GrindingPlanningBoardProjectionOverride,
  GrindingPlanningBoardProgressRow,
  GrindingPlanningBoardProjectionInput
} from './grinding-planning-board-projection-input.types.js';
import { asRowData, buildMissingStandardHoursProjectionInput } from './grinding-planning-board-missing-standard-hours-projection.js';
import { isPlanningBoardUnitSplitEnabled, compareNullableIsoDate, planningBoardRankBand } from '@raspi-system/shared-types';
import { indexRequiredMinutesByResource, resolveRequiredMinutes } from './grinding-planning-board-required-minutes.js';
import { compareProcessOrder } from './process-order.js';
import { isGrindingPlanningBoardDueOverrideActive, resolveBoardDueDate, type BoardDueSource } from './d-schedule-minutes/resolve-board-due-date.js';
export { isGrindingPlanningBoardDueOverrideActive };
import { createHash } from 'node:crypto';

import type {
  GrindingPlanningBoardCategory,
  GrindingPlanningBoardItem,
  GrindingPlanningBoardLoad,
  GrindingPlanningBoardSpecialDue,
  GrindingPlanningBoardView
} from '@raspi-system/shared-types';

import { PRODUCTION_SCHEDULE_ROW_KEY_COLUMNS } from './row-resolver/constants.js';

export type GrindingPlanningBoardProgress = {
  completed: number;
  total: number;
};

export type GrindingPlanningBoardProgressProjection = {
  byPart: ReadonlyMap<string, GrindingPlanningBoardProgress>;
  bySeiban: ReadonlyMap<string, GrindingPlanningBoardProgress>;
};

export type GrindingPlanningBoardProjectionResult = {
  /** Items after selected製番 filtering, before the caller's completion filter. */
  items: GrindingPlanningBoardItem[];
  /** All category items. Use this collection for unselected製番 load aggregation. */
  allItems: GrindingPlanningBoardItem[];
  progress: GrindingPlanningBoardProgressProjection;
};

function rowValue(data: GrindingPlanningBoardRowData, key: string): string {
  const value = asRowData(data)[key];
  return value == null ? '' : String(value);
}

function ymd(value: Date | null | undefined): string | null {
  return value == null ? null : value.toISOString().slice(0, 10);
}

export function resolveGrindingPlanningBoardParentDueDate(params: {
  originalParentDueDate: Date | null;
  plannedEndDate: Date | null;
  override?: Pick<GrindingPlanningBoardProjectionOverride, 'overrideDueDate' | 'dueDateCleared' | 'overrideDueDateSetAt'>;
  excelDueDate?: Date | null;
  excelChangedAt?: Date | null;
  dueSource?: BoardDueSource;
}): string | null {
  if (!isGrindingPlanningBoardDueOverrideActive({ ...params, overrideDueDateSetAt: params.override?.overrideDueDateSetAt })) return ymd(params.originalParentDueDate);
  if (params.override?.overrideDueDate != null) return ymd(params.override.overrideDueDate);
  if (params.override?.dueDateCleared === true) return ymd(params.plannedEndDate);
  return ymd(params.originalParentDueDate);
}

function parseRequiredMinutes(data: GrindingPlanningBoardRowData): number | null {
  const raw = rowValue(data, 'FSIGENSHOYORYO').trim();
  if (!/^-?\d+(\.\d+)?$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export function isGrindingPlanningBoardRowCompleted(detail: { productionScheduleProgress?: { isCompleted: boolean } | null; productionScheduleExternalCompletion?: { isExternallyCompleted: boolean } | null }): boolean {
  return Boolean(
    detail.productionScheduleProgress?.isCompleted ||
      detail.productionScheduleExternalCompletion?.isExternallyCompleted
  );
}

export function normalizeGrindingPlanningBoardResourceCd(value: string | null | undefined): string | null {
  const normalized = value?.trim().toUpperCase() ?? '';
  return normalized.length > 0 ? normalized : null;
}

function isInCategory(
  resourceCd: string | null,
  category: GrindingPlanningBoardCategory,
  predicate: GrindingPlanningBoardProjectionInput['isResourceInCategory']
): boolean {
  return resourceCd != null && (predicate?.(resourceCd, category) ?? true);
}

/** 行の識別(4列 + ProductNo、全製番)。COALESCE(raw, '') と SQL のテキスト化に合わせる。 */
export function buildGrindingPlanningBoardLogicalKey(rowData: GrindingPlanningBoardRowData): string {
  return JSON.stringify(PRODUCTION_SCHEDULE_ROW_KEY_COLUMNS.map((column) => rowValue(rowData, column)));
}

export function buildGrindingPlanningBoardRowItemId(rowData: GrindingPlanningBoardRowData): string {
  return buildGrindingPlanningBoardRowItemIdFromKey(buildGrindingPlanningBoardLogicalKey(rowData));
}

export function buildGrindingPlanningBoardRowItemIdFromKey(scheduleRowKey: string): string {
  return `row:${Buffer.from(scheduleRowKey, 'utf8').toString('base64url')}`;
}

export function buildPartKey(fseiban: string, productNo: string, fhincd: string): string {
  return [fseiban.trim(), fhincd.trim(), productNo.trim()].join('\0');
}

function buildProgressProjection(
  rows: readonly GrindingPlanningBoardProgressRow[]
): GrindingPlanningBoardProgressProjection {
  const byPart = new Map<string, GrindingPlanningBoardProgress>();
  const seenRows = new Set<string>();
  for (const row of rows) {
    if (seenRows.has(row.rowId)) continue;
    seenRows.add(row.rowId);
    const partKey = buildPartKey(row.fseiban, row.productNo, row.fhincd);
    const current = byPart.get(partKey) ?? { completed: 0, total: 0 };
    current.total += 1;
    if (row.isCompleted) current.completed += 1;
    byPart.set(partKey, current);
  }

  const bySeiban = new Map<string, GrindingPlanningBoardProgress>();
  for (const [partKey, progress] of byPart) {
    const fseiban = partKey.split('\0', 1)[0] ?? '';
    const current = bySeiban.get(fseiban) ?? { completed: 0, total: 0 };
    current.completed += progress.completed;
    current.total += progress.total;
    bySeiban.set(fseiban, current);
  }

  return { byPart, bySeiban };
}

function progressForItem(
  item: { fseiban: string; productNo: string; fhincd: string; isCompleted: boolean },
  progress: GrindingPlanningBoardProgressProjection
): GrindingPlanningBoardProgress {
  return (
    progress.byPart.get(buildPartKey(item.fseiban, item.productNo, item.fhincd)) ?? {
      completed: item.isCompleted ? 1 : 0,
      total: 1
    }
  );
}

function createItemRevision(input: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

function compareNullableRank(a: number | null, b: number | null): number {
  return (a ?? Number.MAX_SAFE_INTEGER) - (b ?? Number.MAX_SAFE_INTEGER);
}


function compareText(a: string, b: string): number {
  return a.localeCompare(b, 'ja');
}

function specialDueForOverride(override: GrindingPlanningBoardProjectionOverride | undefined): GrindingPlanningBoardSpecialDue | null {
  if (override?.specialDueKind !== 'today' && override?.specialDueKind !== 'overnight') return null;
  if (!(override.specialDueExpiresAt instanceof Date) || Number.isNaN(override.specialDueExpiresAt.getTime())) return null;
  return { kind: override.specialDueKind, expiresAt: override.specialDueExpiresAt.toISOString() };
}

function compareResourceProcessOrder(a: string, b: string): number {
  const left = Number(a);
  const right = Number(b);
  if (Number.isFinite(left) && Number.isFinite(right) && left !== right) return left - right;
  return a.localeCompare(b, 'ja');
}

function compareItemPosition(left: GrindingPlanningBoardItem, right: GrindingPlanningBoardItem, locale?: string): number {
  const leftParent = left.kind === 'piece' ? left.parentItemId : undefined;
  const rightParent = right.kind === 'piece' ? right.parentItemId : undefined;
  return (leftParent ?? left.itemId).localeCompare(rightParent ?? right.itemId, locale) ||
    (leftParent && leftParent === rightParent ? (left.piecePosition ?? Number.MAX_SAFE_INTEGER) - (right.piecePosition ?? Number.MAX_SAFE_INTEGER) ||
      (left.opRange?.fromOpNo ?? 0) - (right.opRange?.fromOpNo ?? 0) : 0) ||
    left.itemId.localeCompare(right.itemId, locale);
}

export function sortGrindingPlanningBoardProjectionItems(
  items: readonly GrindingPlanningBoardItem[],
  seibanOrder: readonly string[],
  view: GrindingPlanningBoardView = 'seiban',
  allocation: 'original' | 'alternate' = 'alternate',
  seibanOrderForResource?: GrindingPlanningBoardProjectionInput['seibanOrderForResource']
): GrindingPlanningBoardItem[] {
  // Lanes of the same process share one order and one index.
  const indexes = new Map<readonly string[], Map<string, number>>();
  const indexFor = (order: readonly string[]) => {
    let index = indexes.get(order);
    if (!index) {
      index = new Map(order.map((fseiban, i) => [fseiban, i]));
      indexes.set(order, index);
    }
    return index;
  };
  return [...items].sort((left, right) => {
    const leftResource = allocation === 'original' ? left.originalResourceCd : left.effectiveResourceCd;
    const rightResource = allocation === 'original' ? right.originalResourceCd : right.effectiveResourceCd;
    if (view === 'resource') {
      const resource = (leftResource ?? '').localeCompare(rightResource ?? '');
      if (resource !== 0) return resource;
    }
    if (view === 'resource' && allocation === 'alternate') {
      const leftBand = planningBoardRankBand(left, true), rightBand = planningBoardRankBand(right, true);
      const band = compareNullableIsoDate(leftBand, rightBand);
      if (band !== 0) return band;
      const rank = compareNullableRank(left.alternateRank, right.alternateRank);
      if (rank !== 0) return rank;
    }
    const orderMap = indexFor(view === 'resource' && seibanOrderForResource ? seibanOrderForResource(leftResource) : seibanOrder);
    const seiban =
      (orderMap.get(left.fseiban) ?? Number.MAX_SAFE_INTEGER) -
      (orderMap.get(right.fseiban) ?? Number.MAX_SAFE_INTEGER);
    if (seiban !== 0) return seiban;
    const leftDue = allocation === 'original' ? left.originalDueDate : (left.effectiveDueDate ?? left.originalDueDate);
    const rightDue = allocation === 'original' ? right.originalDueDate : (right.effectiveDueDate ?? right.originalDueDate);
    const due = (leftDue ?? '9999-12-31').localeCompare(rightDue ?? '9999-12-31');
    if (due !== 0) return due;
    const rank = compareNullableRank(
      allocation === 'original' ? left.originalRank : left.alternateRank,
      allocation === 'original' ? right.originalRank : right.alternateRank
    );
    if (rank !== 0) return rank;
    if (view === 'resource' && allocation === 'alternate') {
      return (
        compareText(left.fseiban, right.fseiban) ||
        compareText(left.productNo, right.productNo) ||
        compareResourceProcessOrder(left.processOrder, right.processOrder) ||
        compareText(left.fhincd, right.fhincd) ||
        compareItemPosition(left, right, 'ja')
      );
    }
    const process = compareProcessOrder(left.processOrder, right.processOrder);
    if (process !== 0) return process;
    return compareItemPosition(left, right);
  });
}

function addMinutes(entry: GrindingPlanningBoardLoad, field: 'originalRequiredMinutes' | 'alternateRequiredMinutes', minutes: number | null): void {
  if (minutes == null) return;
  entry[field] = (entry[field] ?? 0) + minutes;
}

function buildLoad(items: readonly GrindingPlanningBoardItem[]): {
  load: GrindingPlanningBoardLoad[];
  unknownRequiredMinutesCount: number;
} {
  const byResource = new Map<string, GrindingPlanningBoardLoad>();
  let unknownRequiredMinutesCount = 0;

  const ensure = (resourceCd: string): GrindingPlanningBoardLoad => {
    const existing = byResource.get(resourceCd);
    if (existing) return existing;
    const created: GrindingPlanningBoardLoad = {
      resourceCd,
      originalItemCount: 0,
      alternateItemCount: 0,
      originalRequiredMinutes: null,
      alternateRequiredMinutes: null,
      unfinishedItemCount: 0,
      requiredMinutes: null,
      unknownItemCount: 0,
      originalUnknownItemCount: 0,
      alternateUnknownItemCount: 0
    };
    byResource.set(resourceCd, created);
    return created;
  };

  const orderedItems = [...items].sort((left, right) => left.sourceRowId < right.sourceRowId ? -1 : left.sourceRowId > right.sourceRowId ? 1
    : (left.pieceId ?? '') < (right.pieceId ?? '') ? -1 : (left.pieceId ?? '') > (right.pieceId ?? '') ? 1 : 0);
  for (const item of orderedItems) {
    if (item.isCompleted) continue;
    const originalResource = item.originalResourceCd;
    const alternateResource = item.effectiveResourceCd;
    if (originalResource == null && alternateResource == null) continue;

    const unknown = !item.requiredMinutesKnown || item.requiredMinutes == null;
    if (unknown) unknownRequiredMinutesCount += 1;

    if (originalResource != null) {
      const originalEntry = ensure(originalResource);
      originalEntry.originalItemCount += 1;
      addMinutes(originalEntry, 'originalRequiredMinutes', item.requiredMinutes);
      if (unknown) originalEntry.originalUnknownItemCount += 1;
    }

    if (alternateResource != null) {
      const alternateEntry = ensure(alternateResource);
      alternateEntry.alternateItemCount += 1;
      alternateEntry.unfinishedItemCount += 1;
      addMinutes(alternateEntry, 'alternateRequiredMinutes', item.requiredMinutes);
      if (unknown) {
        alternateEntry.alternateUnknownItemCount += 1;
        alternateEntry.unknownItemCount += 1;
      }
    }
  }

  for (const entry of byResource.values()) {
    if (entry.originalItemCount === 0 && entry.originalUnknownItemCount === 0) {
      entry.originalRequiredMinutes = 0;
    }
    if (entry.alternateItemCount === 0 && entry.alternateUnknownItemCount === 0) {
      entry.alternateRequiredMinutes = 0;
    }
    entry.requiredMinutes = entry.alternateRequiredMinutes;
  }
  return {
    load: [...byResource.values()].sort((left, right) => left.resourceCd.localeCompare(right.resourceCd)),
    unknownRequiredMinutesCount
  };
}

function buildProgressRowsFromSource(
  rows: readonly GrindingPlanningBoardProjectionRow[],
  details: ReadonlyMap<string, GrindingPlanningBoardProjectionRowDetail>
): GrindingPlanningBoardProgressRow[] {
  return rows.flatMap((row) => {
    const detail = details.get(row.id);
    if (!detail) return [];
    return [
      {
        rowId: row.id,
        fseiban: rowValue(row.rowData, 'FSEIBAN'),
        productNo: rowValue(row.rowData, 'ProductNo'),
        fhincd: rowValue(row.rowData, 'FHINCD'),
        isCompleted: isGrindingPlanningBoardRowCompleted(detail)
      }
    ];
  });
}

function rowKeys(rowData: GrindingPlanningBoardRowData) {
  const scheduleRowKey = buildGrindingPlanningBoardLogicalKey(rowData);
  return { scheduleRowKey, itemId: buildGrindingPlanningBoardRowItemIdFromKey(scheduleRowKey) };
}

// The boards of every site share the row objects, so they also share these strings.
const keysByRow = new WeakMap<GrindingPlanningBoardProjectionRow, ReturnType<typeof rowKeys>>();

function sharedRowKeys(row: GrindingPlanningBoardProjectionRow) {
  let keys = keysByRow.get(row);
  if (!keys) keysByRow.set(row, keys = rowKeys(row.rowData));
  return keys;
}

function buildItems(
  params: GrindingPlanningBoardProjectionInput,
  progress: GrindingPlanningBoardProgressProjection,
  expand?: ReturnType<typeof expandSessakuPieces>,
  cache?: ReturnType<ProjectionCache['prepare']>, moveMinutes?: ReturnType<typeof indexRequiredMinutesByResource>
): GrindingPlanningBoardItem[] {
  const items: GrindingPlanningBoardItem[] = [];
  const predicate = params.isResourceInCategory;
  for (const row of params.rows) {
    const data = asRowData(row.rowData);
    const fseiban = rowValue(data, 'FSEIBAN');
    const detail = params.details.get(row.id);
    if (!detail) continue;
    const originalResourceCd = normalizeGrindingPlanningBoardResourceCd(rowValue(data, 'FSIGENCD'));
    if (!isInCategory(originalResourceCd, params.category, predicate)) continue;

    const previous = cache?.get(row);
    const { scheduleRowKey, itemId } = cache ? sharedRowKeys(row) : rowKeys(data);
    const rankRow = params.ranks.rows.get(row.id);
    const rowCompleted = isGrindingPlanningBoardRowCompleted(detail);
    const itemProgress = progressForItem({ fseiban, productNo: rowValue(data, 'ProductNo'),
      fhincd: rowValue(data, 'FHINCD'), isCompleted: rowCompleted }, progress);
    const pieceSet = params.pieceSets?.get(scheduleRowKey);
    const machineName = params.machineNameBySeiban?.get(fseiban) ?? null;
    const inputs = (bars: readonly GrindingPlanningBoardItem[]) => {
      const own: unknown[] = [detail, pieceSet, rankRow?.resourceCd, rankRow?.orderNumber,
        itemProgress.completed, itemProgress.total, machineName, params.overrides.get(bars[0]!.parentItemId ?? bars[0]!.itemId)];
      return own.concat(bars.map(bar => params.overrides.get(bar.itemId)));
    };
    if (previous && inputs(previous.items).every((value, i) => value === previous.inputs[i])) {
      for (const item of previous.items) items.push(item);
      continue;
    }
    const sourceMinutes = parseRequiredMinutes(data);
    const sourceQuantity = detail.orderSupplements[0]?.plannedQuantity ?? null;
    const completionSource = detail.productionScheduleExternalCompletion?.isExternallyCompleted
      ? 'import' : detail.productionScheduleProgress?.isCompleted ? 'manual' : null;
    const override = params.overrides.get(itemId);
    const effectiveResourceCd = normalizeGrindingPlanningBoardResourceCd(override?.overrideResourceCd ?? originalResourceCd);

    const displayFields = { plannedQuantity: sourceQuantity, machineRequiredMinutes: sourceMinutes ?? undefined };
    const resolvedMinutes = resolveRequiredMinutes({ originalMinutes: sourceMinutes, originalKnown: sourceMinutes != null,
      quantity: sourceQuantity, effectiveResourceCd, fhincd: rowValue(data, 'FHINCD') }, params.resourceMinutes);
    const parentDue = resolveBoardDueDate({
      source: params.dueSource ?? 'excel', itemOverride: null,
      manualDueDate: ymd(detail.rowNotes[0]?.dueDate), manualUpdatedAt: detail.manualUpdatedAt ?? null,
      excelDueDate: ymd(detail.excelDueDate), excelChangedAt: detail.excelChangedAt ?? null,
      scawPlannedEndDate: ymd(detail.orderSupplements[0]?.plannedEndDate)
    });
    const originalParentDueDate = parentDue ? new Date(`${parentDue}T00:00:00.000Z`) : null;
    const originalDueDate = ymd(originalParentDueDate);
    const effectiveDueDate = resolveGrindingPlanningBoardParentDueDate({
      originalParentDueDate,
      excelDueDate: detail.excelDueDate, excelChangedAt: detail.excelChangedAt, dueSource: params.dueSource,
      plannedEndDate: detail.orderSupplements[0]?.plannedEndDate ?? null,
      override
    });
    const originalRank =
      rankRow != null && normalizeGrindingPlanningBoardResourceCd(rankRow.resourceCd) === originalResourceCd
        ? rankRow.orderNumber
        : null;
    const revisionInput = params.placementOnly ? {} : {
      ...(pieceSet ? { pieceSetVersion: pieceSet.version, quantityWarning: pieceSet.pieces.length ? pieceSet.quantityWarning : null } : {}),
      rowId: row.id,
      rowUpdatedAt: row.updatedAt?.toISOString() ?? null,
      detailUpdatedAt: detail.updatedAt?.toISOString() ?? null,
      logicalKey: scheduleRowKey,
      originalResourceCd,
      originalDueDate,
      sourceMinutes,
      rowCompleted,
      completionSource,
      sourceQuantity,
      overrideVersion: override?.version ?? 0,
      overrideResourceCd: override?.overrideResourceCd ?? null,
      overrideDueDate: ymd(override?.overrideDueDate),
      overrideDueDateSetAt: override?.overrideDueDateSetAt?.toISOString() ?? null,
      dueDateCleared: override?.dueDateCleared ?? null,
      effectiveDueDate,
      alternateRank: override?.alternateRank ?? null,
      orderPinned: override?.orderPinned ?? false,
      entered: override?.entered ?? false,
      specialDueKind: override?.specialDueKind ?? null,
      specialDueExpiresAt: override?.specialDueExpiresAt?.toISOString() ?? null,
      originalRank
    };
    const parent: GrindingPlanningBoardItem = {
      itemId,
      kind: 'row',
      ...(pieceSet ? { isLaterProcess: Boolean(pieceSet.sourcePieceSetId), pieceSetVersion: pieceSet.version, quantityWarning: (pieceSet.pieces.length ? pieceSet.quantityWarning : null) as GrindingPlanningBoardItem['quantityWarning'] } : {}),
      itemRevision: params.placementOnly ? '' : createItemRevision(revisionInput),
      version: override?.version ?? 0,
      sourceRowId: row.id,
      fseiban,
      fhincd: rowValue(data, 'FHINCD'),
      fhinmei: rowValue(data, 'FHINMEI') || null,
      machineName,
      productNo: rowValue(data, 'ProductNo'),
      processOrder: rowValue(data, 'FKOJUN'),
      originalResourceCd,
      effectiveResourceCd,
      originalDueDate,
      effectiveDueDate,
      originalRank,
      alternateRank: override?.alternateRank ?? null,
      orderPinned: override?.orderPinned ?? false,
      entered: override?.entered ?? false,
      specialDue: specialDueForOverride(override),
      plannedQuantity: displayFields.plannedQuantity ?? null,
      ...resolvedMinutes,
      isCompleted: rowCompleted,
      lslhSurface: false,
      completionSource,
      progress: {
        completed: itemProgress.completed,
        total: itemProgress.total,
        quantityKnown: false
      }
    };
    const bars = expand ? expand(parent, pieceSet) : [parent];
    if (bars[0] === parent && moveMinutes) {
      const ownRequiredMinutesByResource = moveMinutes(parent.fhincd, parent.plannedQuantity);
      if (ownRequiredMinutesByResource) parent.ownRequiredMinutesByResource = ownRequiredMinutesByResource;
    }
    // slice() drops the spare capacity that flatMap leaves behind.
    cache?.set(row, { inputs: inputs(bars), items: bars.slice() });
    for (const item of bars) items.push(item);
  }
  return items;
}

function expandSessakuPieces(
  params: GrindingPlanningBoardProjectionInput,
  moveMinutes?: ReturnType<typeof indexRequiredMinutesByResource>
) {
  const minutesByPart = new Map(params.resourceMinutes?.values.map((value) => [JSON.stringify([value.resourceCd, value.fhincd]), value]));
  return (parent: GrindingPlanningBoardItem, set?: import('./sessaku-pieces/piece-key.js').SessakuPieceSet) => {
    if (!set?.pieces.length) return [parent];
    const external = params.details.get(parent.sourceRowId)?.productionScheduleExternalCompletion?.isExternallyCompleted === true;
    const firstPosition = Math.min(...set.pieces.map((piece) => piece.position));
    return set.pieces.flatMap((piece): GrindingPlanningBoardItem[] => {
      const itemId = `piece:${piece.id}`;
      const inherited = params.overrides.get(parent.itemId);
      const own = params.overrides.get(itemId);
      const override = own ?? inherited;
      const total = parent.plannedQuantity ?? (set.sourcePieceSetId || piece.sourcePieceId ? set.plannedQuantity : null);
      const minutes = total != null && total > 0 && set.quantityWarning !== 'INVALID_PLANNED_QUANTITY' && parent.originalRequiredMinutes != null && parent.originalRequiredMinutes > 0
        ? parent.originalRequiredMinutes * piece.quantity / total : null;
      const includeSetup = piece.position === firstPosition;
      const resolvedMinutes = resolveRequiredMinutes({ originalMinutes: minutes, originalKnown: minutes != null,
        quantity: piece.quantity, includeSetup, effectiveResourceCd: normalizeGrindingPlanningBoardResourceCd(override?.overrideResourceCd ?? parent.originalResourceCd),
        fhincd: parent.fhincd }, params.resourceMinutes);
      const effectiveResourceCd = normalizeGrindingPlanningBoardResourceCd(override?.overrideResourceCd ?? parent.originalResourceCd);
      const partMinutes = minutesByPart.get(JSON.stringify([effectiveResourceCd, parent.fhincd.trim()]));
      const ops = partMinutes?.ops ?? [];
      const opNos = new Set(ops.map((op) => op.opNo));
      const unitFields = isPlanningBoardUnitSplitEnabled(effectiveResourceCd, params.resourceCapacity?.unitSplitEnabledByResource) ? {
        unitRequiredMinutes: resolvedMinutes.requiredMinutesSource === 'own' && partMinutes
          ? partMinutes.perUnitMinutes * piece.quantity : resolvedMinutes.originalRequiredMinutes,
        setupMinutes: includeSetup && resolvedMinutes.requiredMinutesSource === 'own' ? partMinutes?.setupMinutes ?? 0 : 0,
        ops,
        completedOpNos: (piece.opCompletions ?? []).map((completion) => completion.opNo).filter((opNo) => opNos.has(opNo)).sort((a, b) => a - b)
      } : {};
      const isCompleted = external || piece.isCompleted;
      const effectiveDueDate = resolveGrindingPlanningBoardParentDueDate({
        originalParentDueDate: parent.originalDueDate ? new Date(`${parent.originalDueDate}T00:00:00.000Z`) : null,
        excelDueDate: params.details.get(parent.sourceRowId)?.excelDueDate,
        excelChangedAt: params.details.get(parent.sourceRowId)?.excelChangedAt, dueSource: params.dueSource,
        plannedEndDate: params.details.get(parent.sourceRowId)?.orderSupplements[0]?.plannedEndDate ?? null,
        override
      });
      const base: GrindingPlanningBoardItem = {
        ...parent, itemId, kind: 'piece', parentItemId: parent.itemId, pieceId: piece.id,
        ...(piece.sourcePieceId ? { sourcePieceId: piece.sourcePieceId,
          sourceItemId: piece.sourcePiece?.opSplits?.length ? `pieceops:${piece.sourcePieceId}:${Math.max(...piece.sourcePiece.opSplits.map((split) => split.fromOpNo))}` : `piece:${piece.sourcePieceId}` } : {}),
        piecePosition: piece.position, pieceSetVersion: set.version, quantity: piece.quantity,
        parentPlannedQuantity: total, plannedQuantity: piece.quantity,
        quantityWarning: set.quantityWarning as GrindingPlanningBoardItem['quantityWarning'],
        manualIsCompleted: piece.isCompleted, isCompleted,
        completionSource: external ? 'import' : piece.isCompleted ? 'manual' : null,
        effectiveResourceCd: normalizeGrindingPlanningBoardResourceCd(override?.overrideResourceCd ?? parent.originalResourceCd),
        effectiveDueDate, alternateRank: override?.alternateRank ?? null,
        orderPinned: override?.orderPinned ?? false,
        entered: own?.entered ?? false, specialDue: specialDueForOverride(override),
        version: own?.version ?? 0, ...resolvedMinutes, ...unitFields,
        itemRevision: params.placementOnly ? '' : createItemRevision({ parentRevision: parent.itemRevision, pieceId: piece.id, position: piece.position,
          pieceSetVersion: set.version, quantity: piece.quantity, manualIsCompleted: piece.isCompleted,
          quantityWarning: set.quantityWarning, external, inherited, own, effectiveDueDate })
      };
      const splits = [...(piece.opSplits ?? [])].sort((a, b) => a.fromOpNo - b.fromOpNo);
      if (!splits.length) {
        const ownRequiredMinutesByResource = moveMinutes?.(base.fhincd, piece.quantity, includeSetup);
        return [ownRequiredMinutesByResource ? { ...base, ownRequiredMinutesByResource } : base];
      }
      const sourceResources = [splits[0].leadingSourceResourceCd ?? splits[0].sourceResourceCd, ...splits.map((split) => split.sourceResourceCd)];
      const sourceDefinitions = sourceResources.map((resource) => minutesByPart.get(JSON.stringify([resource, parent.fhincd.trim()])));
      const definedNos = sourceDefinitions.flatMap((definition) => definition?.ops?.map((op) => op.opNo) ?? []);
      const firstOp = Math.min(...definedNos, splits[0].fromOpNo - 1);
      const lastOp = Math.max(...definedNos, splits[splits.length - 1].fromOpNo);
      return [firstOp, ...splits.map((split) => split.fromOpNo)].map((fromOpNo, index) => {
        const rangeId = index === 0 ? itemId : `pieceops:${piece.id}:${fromOpNo}`;
        const rangeOwn = params.overrides.get(rangeId);
        const rangeOverride = rangeOwn ?? inherited;
        const opRange = { fromOpNo, toOpNo: splits[index]?.fromOpNo != null ? splits[index].fromOpNo - 1 : lastOp };
        const rangeOps = (sourceDefinitions[index]?.ops ?? [])
          .filter((op) => op.opNo >= opRange.fromOpNo && op.opNo <= opRange.toOpNo);
        const unitRequiredMinutes = rangeOps.length ? rangeOps.reduce((sum, op) => sum + op.minutes, 0) * piece.quantity : null;
        const setupMinutes = includeSetup ? rangeOps.reduce((sum, op) => sum + (op.setupMinutes ?? 0), 0) : 0;
        const completedOpNos = (piece.opCompletions ?? []).map((op) => op.opNo)
          .filter((opNo) => rangeOps.some((op) => op.opNo === opNo)).sort((a, b) => a - b);
        const rangeEffectiveDueDate = resolveGrindingPlanningBoardParentDueDate({
          originalParentDueDate: parent.originalDueDate ? new Date(`${parent.originalDueDate}T00:00:00.000Z`) : null,
          excelDueDate: params.details.get(parent.sourceRowId)?.excelDueDate,
          excelChangedAt: params.details.get(parent.sourceRowId)?.excelChangedAt, dueSource: params.dueSource,
          plannedEndDate: params.details.get(parent.sourceRowId)?.orderSupplements[0]?.plannedEndDate ?? null, override: rangeOverride
        });
        return { ...base, itemId: rangeId, opRange, opSplitSourceResourceCd: sourceResources[0], ops: rangeOps, completedOpNos, unitRequiredMinutes, setupMinutes,
          requiredMinutes: unitRequiredMinutes === null ? null : unitRequiredMinutes + setupMinutes,
          ownRequiredMinutes: unitRequiredMinutes === null ? null : unitRequiredMinutes + setupMinutes,
          originalRequiredMinutes: null, requiredMinutesKnown: unitRequiredMinutes !== null, requiredMinutesSource: 'own',
          isCompleted: isCompleted || (rangeOps.length > 0 && rangeOps.every((op) => completedOpNos.includes(op.opNo))),
          effectiveResourceCd: normalizeGrindingPlanningBoardResourceCd(rangeOverride?.overrideResourceCd ?? parent.originalResourceCd),
          effectiveDueDate: rangeEffectiveDueDate,
          alternateRank: rangeOverride?.alternateRank ?? null, orderPinned: rangeOverride?.orderPinned ?? false, entered: rangeOwn?.entered ?? false,
          specialDue: specialDueForOverride(rangeOverride), version: rangeOwn?.version ?? 0,
          itemRevision: params.placementOnly ? '' : createItemRevision({ baseRevision: base.itemRevision, opRange, splits,
            rangeOwn, inherited, rangeOps, completedOpNos, effectiveDueDate: rangeEffectiveDueDate })
        };
      });
    });
  };
}

export const projectMissingStandardHoursItems = (params: GrindingPlanningBoardProjectionInput): GrindingPlanningBoardItem[] =>
  buildItems(buildMissingStandardHoursProjectionInput(params), buildProgressProjection([])).map((item) => ({ ...item, itemId: item.sourceRowId, standardHoursMissing: true }));

const withSource = itemDecorator();

function projectionProgress(params: GrindingPlanningBoardProjectionInput) {
  return buildProgressProjection(params.placementOnly ? [] : params.progressRows ?? buildProgressRowsFromSource(params.rows, params.details));
}

export function projectGrindingPlanningBoardLoad(params: GrindingPlanningBoardProjectionInput) {
  if (params.placementOnly) return { load: [], unknownRequiredMinutesCount: 0 };
  const pieces = buildItems(params, projectionProgress(params), expandSessakuPieces(params));
  return buildLoad([...pieces, ...projectMissingStandardHoursItems(params)]);
}

export function projectGrindingPlanningBoard(
  params: GrindingPlanningBoardProjectionInput
): GrindingPlanningBoardProjectionResult {
  const progress = projectionProgress(params);
  const moveMinutes = params.includeMovePreviewMinutes && params.resourceMinutes
    ? indexRequiredMinutesByResource(params.resourceMinutes) : undefined;
  const allItems = buildItems(params, progress, params.includePieces ? expandSessakuPieces(params, moveMinutes) : undefined,
    params.cache?.prepare(params), moveMinutes);
  if (params.includePieces) {
    const lastItemByPiece = new Map<string, string>();
    for (const item of allItems) if (item.pieceId) lastItemByPiece.set(item.pieceId, item.itemId);
    for (const [index, item] of allItems.entries()) {
      if (!item.sourcePieceId) continue;
      const sourceItemId = lastItemByPiece.get(item.sourcePieceId);
      if (sourceItemId && sourceItemId !== item.sourceItemId) allItems[index] = withSource(item, { sourceItemId });
    }
  }
  for (const item of projectMissingStandardHoursItems(params)) allItems.push(item);
  const sortedAllItems = sortGrindingPlanningBoardProjectionItems(
    params.isItemActive ? allItems.filter(params.isItemActive) : allItems,
    params.seibanOrder,
    params.view,
    params.allocation,
    params.seibanOrderForResource
  );
  const items = params.selectedFseibans
    ? sortedAllItems.filter((item) => params.selectedFseibans?.has(item.fseiban))
    : sortedAllItems;
  return {
    items,
    allItems: sortedAllItems,
    progress
  };
}
