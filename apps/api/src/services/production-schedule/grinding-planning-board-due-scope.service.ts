import { boardTarget } from '@raspi-system/shared-types';
import { recordChanges } from './grinding-planning-board/target-changes.js';
import { acquireSessakuPieceLogicalLocks, encodeSessakuPieceKey, readSessakuPieceSets, sessakuPieceItemIds, sessakuPieceKeyFromRow, type SessakuPieceSet } from './sessaku-pieces/piece-key.js';
import { createHash, randomUUID } from 'node:crypto';

import { BoardRevisionError } from './grinding-planning-board/board-revision-error.js';
import { readPlanningLanes, readPlanningTestBars } from './grinding-planning-board/test-bars.js';
import { projectCurrentItems } from './grinding-planning-board/write.js';
import { savedPlanningLaneRevisions, planningBarResource } from './grinding-planning-board/lane-revisions.js';
import { getResourceCategoryPolicy } from './policies/resource-category-policy.service.js';
import { boardTransaction, type BoardOperation } from './grinding-planning-board/board-transaction.js';
import { type Prisma, type ProductionScheduleGrindingPlanningBoardDueScope, type ProductionScheduleGrindingPlanningBoardOverride } from '@prisma/client';
import type {
  GrindingPlanningBoardDueScope,
  GrindingPlanningBoardDueScopeRequest, GrindingPlanningBoardDueScopeResponse,
  GrindingPlanningBoardDueScopeSnapshot
} from '@raspi-system/shared-types';

import { ApiError } from '../../lib/errors.js';
import { rethrowWriteConflict } from '../../lib/serialization-failure.js';
import { prisma } from '../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from './constants.js';
import { isUnassignedProductionSeiban } from './row-resolver/constants.js';
import { type DueManagementSeibanDetail } from './due-management-query.service.js';
import { getDueManagementSeibanDetailWithScope } from './due-management-location-scope-adapter.service.js';
import { presentDueManagementSeibanDetail, type PartEffectiveDueDate, type PresentedDueManagementSeibanDetail } from './due-management-detail-presentation.service.js';
import { isValidDueDateText, listSeibanRowIdsForWriteback } from './due-date-writeback.service.js';
import { readLeaderboardShellSnapshotGenerationToken } from './leaderboard/leaderboard-shell-snapshot-generation.js';
import { resolveBoardDueDate, type BoardDueSource } from './d-schedule-minutes/resolve-board-due-date.js';
import { normalizeGrindingPlanningBoardResourceCd, buildGrindingPlanningBoardRowItemId, isGrindingPlanningBoardDueOverrideActive, resolveGrindingPlanningBoardParentDueDate } from './grinding-planning-board-projection.js';
import { ensurePlanningBoardState, lockState } from './grinding-planning-board/state.js';
import { resolvePieceOverrideBase } from './grinding-planning-board/piece-override-base.js';
import { resolvePlanningBoardDueRequest } from './grinding-planning-board/shared.js';
import { acquireProductionScheduleParentRowLockInTransaction } from './order-assignment/production-schedule-parent-row-lock.service.js';

type DbClient = Prisma.TransactionClient | typeof prisma;
type RowData = Record<string, unknown>;
type TargetRow = { id: string; rowData: Prisma.JsonValue; updatedAt: Date | null };
type ScopeRow = ProductionScheduleGrindingPlanningBoardDueScope;
type OriginalProcessingRow = { processingType: string; dueDate: Date; updatedAt: Date };
type TargetMetadata = { rowId: string; dueDate: Date | null; processingType: string | null; noteUpdatedAt: Date | null; plannedEndDate: Date | null; supplementUpdatedAt: Date | null; completed: boolean; progressUpdatedAt: Date | null; externalCompleted: boolean; externalUpdatedAt: Date | null };
type ExcelDue = { partsCompleteDate: Date | null; excelChangedAt: Date | null };

async function readExcelDue(client: DbClient, fseiban: string): Promise<ExcelDue | null> {
  return client.productionScheduleDScheduleMinutes.findUnique({
    where: { csvDashboardId_fseiban: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban } },
    select: { partsCompleteDate: true, excelChangedAt: true }
  });
}

function activeDueOverride(override: ProductionScheduleGrindingPlanningBoardOverride | undefined, excelDue: ExcelDue | null, dueSource: BoardDueSource) {
  return isGrindingPlanningBoardDueOverrideActive({ excelDueDate: excelDue?.partsCompleteDate, excelChangedAt: excelDue?.excelChangedAt, dueSource, overrideDueDateSetAt: override?.overrideDueDateSetAt }) ? override : undefined;
}

type TargetBaseDue = { dueDate: Date | null; plannedEndDate: Date | null };
type ProcessingMapping = { fhincd: string; processingType: string; updatedAt: Date | null };

function asRowData(value: unknown): RowData {
  return value != null && typeof value === 'object' && !Array.isArray(value) ? value as RowData : {};
}

function rowValue(data: RowData, key: string): string {
  const value = data[key];
  return value == null ? '' : String(value);
}

function dateText(value: Date | null | undefined): string | null {
  return value == null ? null : value.toISOString().slice(0, 10);
}

function dateValue(value: string): Date | null {
  return value.length === 0 ? null : new Date(`${value}T00:00:00.000Z`);
}

function scopeKey(scope: GrindingPlanningBoardDueScope): string {
  return scope.kind === 'seiban' ? 'seiban' : `processing:${scope.processingType.trim()}`;
}

function normalizeScope(scope: GrindingPlanningBoardDueScope): GrindingPlanningBoardDueScope {
  if (scope.kind === 'seiban') return scope;
  const processingType = scope.processingType.trim();
  if (!processingType) throw new ApiError(400, '表面処理は必須です', undefined, 'INVALID_PROCESSING_TYPE');
  return { kind: 'processing', processingType };
}

async function readTargetRows(client: DbClient, fseiban: string): Promise<TargetRow[]> {
  const rowIds = await listSeibanRowIdsForWriteback({ client, fseiban });
  if (rowIds.length === 0) return [];
  return client.csvDashboardRow.findMany({
    where: { id: { in: rowIds } },
    select: { id: true, rowData: true, updatedAt: true },
    orderBy: { id: 'asc' }
  });
}

async function readScopeRows(client: DbClient, siteKey: string, fseiban: string): Promise<ScopeRow[]> {
  return client.productionScheduleGrindingPlanningBoardDueScope.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, fseiban },
    orderBy: { scopeKey: 'asc' }
  });
}

async function readTargetOverrideRows(client: DbClient, siteKey: string, rows: readonly TargetRow[], sets: ReadonlyMap<string, SessakuPieceSet>): Promise<ProductionScheduleGrindingPlanningBoardOverride[]> {
  const itemKeys = rows.flatMap((row) => [buildGrindingPlanningBoardRowItemId(asRowData(row.rowData)), ...(sets.get(encodeSessakuPieceKey(sessakuPieceKeyFromRow(row.rowData)))?.pieces ?? []).flatMap(sessakuPieceItemIds)]);
  if (itemKeys.length === 0) return [];
  return client.productionScheduleGrindingPlanningBoardOverride.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, itemKey: { in: itemKeys } },
    orderBy: { itemKey: 'asc' }
  });
}

function buildScopeRevision(params: {
  sourceGenerationToken: string;
  excelDue: ExcelDue | null;
  pieceSets: ReadonlyMap<string, SessakuPieceSet>;
  scopes: readonly ScopeRow[];
  overrides: readonly ProductionScheduleGrindingPlanningBoardOverride[];
  rows: readonly TargetRow[];
  originalProcessing: readonly OriginalProcessingRow[];
  originalSeiban: { dueDate: Date | null; updatedAt: Date } | null;
  processingMappings: readonly ProcessingMapping[];
  metadata: readonly TargetMetadata[];
}): string {
  const payload = {
    excelDue: params.excelDue,
    pieceSets: [...params.pieceSets.values()].map((set) => ({ id: set.id, version: set.version })),
    sourceGenerationToken: params.sourceGenerationToken,
    scopes: params.scopes.map((row) => ({ scopeKey: row.scopeKey, version: row.version, dueDate: dateText(row.dueDate) })),
    overrides: params.overrides
      .filter((row) => row.overrideDueDate != null || row.overrideDueDateSetAt != null || row.dueDateCleared || Boolean(row.overrideResourceCd) || Boolean(row.specialDueKind) || row.specialDueExpiresAt != null || row.entered)
      .map((row) => ({
        itemKey: row.itemKey,
        overrideDueDate: dateText(row.overrideDueDate),
        overrideDueDateSetAt: row.overrideDueDateSetAt?.toISOString() ?? '',
        dueDateCleared: row.dueDateCleared,
        overrideResourceCd: row.overrideResourceCd ?? '',
        specialDueKind: row.specialDueKind ?? '',
        specialDueExpiresAt: row.specialDueExpiresAt?.toISOString() ?? '',
        entered: row.entered
      })),
    rows: params.rows.map((row) => ({ id: row.id, updatedAt: row.updatedAt?.toISOString() ?? '', data: row.rowData })),
    metadata: params.metadata.map((row) => ({ ...row, noteUpdatedAt: row.noteUpdatedAt?.toISOString() ?? '', supplementUpdatedAt: row.supplementUpdatedAt?.toISOString() ?? '', progressUpdatedAt: row.progressUpdatedAt?.toISOString() ?? '', externalUpdatedAt: row.externalUpdatedAt?.toISOString() ?? '', dueDate: dateText(row.dueDate), plannedEndDate: dateText(row.plannedEndDate) })),
    originalProcessing: [...params.originalProcessing].sort((a, b) => a.processingType.localeCompare(b.processingType)).map((row) => ({ processingType: row.processingType, dueDate: dateText(row.dueDate), updatedAt: row.updatedAt.toISOString() })),
    originalSeiban: params.originalSeiban == null ? null : { dueDate: dateText(params.originalSeiban.dueDate), updatedAt: params.originalSeiban.updatedAt.toISOString() },
    processingMappings: [...params.processingMappings].sort((a, b) => a.fhincd.localeCompare(b.fhincd)).map((row) => ({ fhincd: row.fhincd, processingType: row.processingType, updatedAt: row.updatedAt?.toISOString() ?? '' }))
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function readSnapshotParts(params: { client: DbClient; siteKey: string; fseiban: string; sourceGenerationToken?: string }) {
  const sourceGenerationToken = params.sourceGenerationToken ?? await readLeaderboardShellSnapshotGenerationToken({ client: params.client });
  const [excelDue, scopes, rows, originalProcessing, originalSeiban] = await Promise.all([
    readExcelDue(params.client, params.fseiban),
    readScopeRows(params.client, params.siteKey, params.fseiban),
    readTargetRows(params.client, params.fseiban),
    params.client.productionScheduleSeibanProcessingDueDate.findMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: params.fseiban }, select: { processingType: true, dueDate: true, updatedAt: true } }),
    params.client.productionScheduleSeibanDueDate.findUnique({ where: { csvDashboardId_fseiban: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: params.fseiban } }, select: { dueDate: true, updatedAt: true } })
  ]);
  const [notes, supplements, progress, external, processingMappings] = await Promise.all([
    params.client.productionScheduleRowNote.findMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, csvDashboardRowId: { in: rows.map((row) => row.id) } }, select: { csvDashboardRowId: true, dueDate: true, processingType: true, updatedAt: true } }),
    params.client.productionScheduleOrderSupplement.findMany({ where: { csvDashboardRowId: { in: rows.map((row) => row.id) } }, select: { csvDashboardRowId: true, plannedEndDate: true, updatedAt: true } }),
    params.client.productionScheduleProgress.findMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, csvDashboardRowId: { in: rows.map((row) => row.id) } }, select: { csvDashboardRowId: true, isCompleted: true, updatedAt: true } }),
    params.client.productionScheduleExternalCompletion.findMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, csvDashboardRowId: { in: rows.map((row) => row.id) } }, select: { csvDashboardRowId: true, isExternallyCompleted: true, updatedAt: true } }),
    params.client.productionSchedulePartProcessingType.findMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fhincd: { in: rows.map((row) => rowValue(asRowData(row.rowData), 'FHINCD')) } }, select: { fhincd: true, processingType: true, updatedAt: true } })
  ]);
  const noteMap = new Map(notes.map((row) => [row.csvDashboardRowId, row]));
  const supplementMap = new Map(supplements.map((row) => [row.csvDashboardRowId, row]));
  const progressMap = new Map(progress.map((row) => [row.csvDashboardRowId, row]));
  const externalMap = new Map(external.map((row) => [row.csvDashboardRowId, row]));
  const metadata = rows.map((row) => ({
    rowId: row.id,
    dueDate: noteMap.get(row.id)?.dueDate ?? null,
    processingType: noteMap.get(row.id)?.processingType ?? null,
    noteUpdatedAt: noteMap.get(row.id)?.updatedAt ?? null,
    plannedEndDate: supplementMap.get(row.id)?.plannedEndDate ?? null,
    supplementUpdatedAt: supplementMap.get(row.id)?.updatedAt ?? null,
    completed: progressMap.get(row.id)?.isCompleted ?? false,
    progressUpdatedAt: progressMap.get(row.id)?.updatedAt ?? null,
    externalCompleted: externalMap.get(row.id)?.isExternallyCompleted ?? false,
    externalUpdatedAt: externalMap.get(row.id)?.updatedAt ?? null
  }));
  const pieceSets = await readSessakuPieceSets(params.client, rows);
  const overrides = await readTargetOverrideRows(params.client, params.siteKey, rows, pieceSets);
  return {
    excelDue,
    sourceGenerationToken,
    scopeRevision: buildScopeRevision({ excelDue, pieceSets, sourceGenerationToken, scopes, overrides, rows, originalProcessing, originalSeiban, processingMappings, metadata }),
    scopes,
    overrides,
    rows,
    pieceSets,
    noteMap,
    supplementMap,
    processingMappings,
    baseDueByRowId: new Map(metadata.map((row) => [row.rowId, { dueDate: row.dueDate, plannedEndDate: row.plannedEndDate }])),
    originalProcessing: new Map(originalProcessing.map((row) => [row.processingType, row.dueDate] as const)),
    originalProcessingRows: new Map(originalProcessing.map((row) => [row.processingType, row] as const)),
    originalSeiban
  };
}

function cloneDetail(detail: DueManagementSeibanDetail): DueManagementSeibanDetail {
  return {
    ...detail,
    parts: detail.parts.map((part) => ({
      ...part,
      processes: part.processes.map((process) => ({ ...process }))
    }))
  };
}

function toDateTextDetail(detail: PresentedDueManagementSeibanDetail) {
  return {
    ...detail,
    dueDate: typeof detail.dueDate === 'string' ? detail.dueDate : dateText(detail.dueDate as unknown as Date | null),
    processingTypeDueDates: detail.processingTypeDueDates.map((entry) => ({
      ...entry,
      dueDate: dateText(entry.dueDate)
    })),
    parts: detail.parts.map((part) => ({
      ...part,
      plannedStartDate: typeof part.plannedStartDate === 'string' ? part.plannedStartDate : dateText(part.plannedStartDate as unknown as Date | null),
      plannedEndDate: typeof part.plannedEndDate === 'string' ? part.plannedEndDate : dateText(part.plannedEndDate as unknown as Date | null),
      effectiveDueDate: dateText(part.effectiveDueDate)
    }))
  };
}

type ScopeDueInputs = {
  dueSource: BoardDueSource;
  excelDue: ExcelDue | null;
  scopes: readonly ScopeRow[];
  originalSeiban: { dueDate: Date | null; updatedAt: Date } | null;
  originalProcessingRows: ReadonlyMap<string, OriginalProcessingRow>;
};

// A saved scope date wins over Excel only when saved after the last Excel date change, like the override it writes on the bar.
function scopeRowActive(row: ScopeRow, input: ScopeDueInputs): boolean {
  return isGrindingPlanningBoardDueOverrideActive({ excelDueDate: input.excelDue?.partsCompleteDate, excelChangedAt: input.excelDue?.excelChangedAt, dueSource: input.dueSource, overrideDueDateSetAt: row.updatedAt });
}

// Whether a scope row is still in effect for writes: written dues are shared by every terminal, so this uses the Excel rule.
// A scope made inactive by an Excel change counts as removed (a later seiban due applies to its rows too).
function scopeRowInEffect(row: ScopeRow, excelDue: ExcelDue | null): boolean {
  return isGrindingPlanningBoardDueOverrideActive({ excelDueDate: excelDue?.partsCompleteDate, excelChangedAt: excelDue?.excelChangedAt, dueSource: 'excel', overrideDueDateSetAt: row.updatedAt });
}

// The bar's due without any planning override: Excel, unless the original (manual) due was entered after the Excel change.
function boardBaseDue(manual: { dueDate: Date | null; updatedAt: Date } | null | undefined, input: ScopeDueInputs): Date | null {
  const text = resolveBoardDueDate({ source: input.dueSource, itemOverride: null, manualDueDate: dateText(manual?.dueDate), manualUpdatedAt: manual?.dueDate != null ? manual.updatedAt : null, excelDueDate: dateText(input.excelDue?.partsCompleteDate), excelChangedAt: input.excelDue?.excelChangedAt ?? null, scawPlannedEndDate: null });
  return text ? dateValue(text) : null;
}

// The seiban and processing dues the board shows. Shared by the detail view (buildAlternateDetail) and the
// past-date check (currentScopeDueDate) so both read the same value as the bar.
function resolveScopeDues(input: ScopeDueInputs): { activeSeibanDue: Date | null; seibanDue: Date | null; processingDue: (processingType: string) => Date | null } {
  const seibanRow = input.scopes.find((row) => row.scopeKind === 'seiban');
  const activeSeibanDue = seibanRow?.dueDate != null && scopeRowActive(seibanRow, input) ? seibanRow.dueDate : null;
  const seibanBase = boardBaseDue(input.originalSeiban, input);
  const seibanDue = activeSeibanDue ?? seibanBase;
  const processingDue = (processingType: string): Date | null => {
    const planning = input.scopes.find((row) => row.scopeKind === 'processing' && (row.processingType ?? '') === processingType);
    const originalRow = input.originalProcessingRows.get(processingType);
    const processingBase = originalRow ? boardBaseDue(originalRow, input) : null;
    if (planning?.dueDate != null) {
      // A processing scope made inactive by Excel counts as removed: a seiban due saved after that Excel change was written over its rows.
      if (!scopeRowInEffect(planning, input.excelDue) && seibanRow?.dueDate != null && scopeRowInEffect(seibanRow, input.excelDue)) return seibanDue;
      // Otherwise it still keeps the seiban due off its rows; while inactive, they show their base.
      return scopeRowActive(planning, input) ? planning.dueDate : processingBase ?? seibanBase;
    }
    // A cleared processing scope follows the seiban due.
    if (planning !== undefined) return seibanDue;
    return originalRow ? processingBase : seibanDue;
  };
  return { activeSeibanDue, seibanDue, processingDue };
}

function buildAlternateDetail(params: { dueSource: BoardDueSource; excelDue: ExcelDue | null; pieceSets: ReadonlyMap<string, SessakuPieceSet>; original: DueManagementSeibanDetail; scopes: readonly ScopeRow[]; originalSeiban: ScopeDueInputs['originalSeiban']; originalProcessingRows: ReadonlyMap<string, OriginalProcessingRow>; rows: readonly TargetRow[]; baseDueByRowId: ReadonlyMap<string, TargetBaseDue>; overrides: readonly ProductionScheduleGrindingPlanningBoardOverride[] }): PresentedDueManagementSeibanDetail {
  const original = cloneDetail(params.original);
  const rowById = new Map(params.rows.map((row) => [row.id, row]));
  const overrideByItemKey = new Map(params.overrides.map((row) => [row.itemKey, row]));
  const processing = new Map(params.scopes.filter((scope) => scope.scopeKind === 'processing').map((scope) => [scope.processingType ?? '', scope]));
  const { seibanDue, processingDue } = resolveScopeDues(params);
  const processingTypes = new Set([
    ...original.parts.map((part) => part.processingType ?? ''),
    ...processing.keys()
  ]);
  const processingDueDateMap = new Map<string, Date>();
  for (const processingType of [...processingTypes].filter(Boolean)) {
    const effective = processingDue(processingType);
    if (effective != null) processingDueDateMap.set(processingType, effective);
  }

  const partEffectiveDueDateMap = new Map<string, PartEffectiveDueDate>();
  for (const part of original.parts) {
    const processOverrides = part.processes.flatMap((process) => {
      const sourceRow = rowById.get(process.rowId);
      if (!sourceRow) return [undefined];
      const parent = overrideByItemKey.get(buildGrindingPlanningBoardRowItemId(asRowData(sourceRow.rowData)));
      const pieces = params.pieceSets.get(encodeSessakuPieceKey(sessakuPieceKeyFromRow(sourceRow.rowData)))?.pieces ?? [];
      return pieces.length ? pieces.flatMap((piece) => sessakuPieceItemIds(piece).map((itemId) => overrideByItemKey.get(itemId) ?? parent)) : [parent];
    }).map((override) => activeDueOverride(override, params.excelDue, params.dueSource));
    const itemDates = processOverrides.map((override) => override?.overrideDueDate).filter((value): value is Date => value != null);
    // A part is an aggregate of several process rows. Apply an item override
    // only when it is unambiguous across the aggregate; otherwise let the
    // shared processing/source rule represent the part instead of picking the
    // first process arbitrarily.
    if (itemDates.length === processOverrides.length && itemDates.length > 0 && itemDates.every((value) => value.getTime() === itemDates[0]!.getTime())) {
      partEffectiveDueDateMap.set(part.fhincd, { dueDate: itemDates[0]!, source: 'manual' });
      continue;
    }
    const planning = part.processingType == null ? undefined : processing.get(part.processingType);
    if (planning?.dueDate == null && planning !== undefined && processOverrides.length >= part.processes.length) {
      if (processOverrides.every((override) => override?.dueDateCleared === true)) {
        partEffectiveDueDateMap.set(part.fhincd, {
          dueDate: part.plannedEndDate,
          source: part.plannedEndDate == null ? null : 'csv'
        });
        continue;
      }
      if (processOverrides.every((override) => override?.dueDateCleared === false)) {
        const baseDates = part.processes.map((process) => {
          const base = params.baseDueByRowId.get(process.rowId);
          if (base?.dueDate != null) return { dueDate: base.dueDate, source: 'manual' as const };
          if (base?.plannedEndDate != null) return { dueDate: base.plannedEndDate, source: 'csv' as const };
          return { dueDate: null, source: null };
        });
        const first = baseDates[0];
        if (first && baseDates.every((value) => value.source === first.source && value.dueDate?.getTime() === first.dueDate?.getTime())) {
          partEffectiveDueDateMap.set(part.fhincd, first);
        }
      }
    }
  }
  const rawAlternate: DueManagementSeibanDetail = {
    ...cloneDetail(params.original),
    dueDate: seibanDue
  };
  return presentDueManagementSeibanDetail({
    detail: rawAlternate,
    processingDueDateMap,
    partEffectiveDueDateMap
  });
}

export async function getGrindingPlanningBoardDueScope(params: { siteKey: string; deviceScopeKey?: string; fseiban: string; dueSource?: BoardDueSource }): Promise<GrindingPlanningBoardDueScopeSnapshot & { scope: GrindingPlanningBoardDueScope }> {
  const fseiban = params.fseiban.trim();
  if (!fseiban) throw new ApiError(400, '製番は必須です', undefined, 'INVALID_SEIBAN');
  if (isUnassignedProductionSeiban(fseiban)) throw new ApiError(400, '仮製番の納期一括編集は製造 order を区別できません', undefined, 'UNASSIGNED_SEIBAN_DUE_SCOPE_UNSUPPORTED');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const before = await readSnapshotParts({ client: prisma, siteKey: params.siteKey, fseiban });
    const original = await getDueManagementSeibanDetailWithScope({ locationScope: { siteKey: params.siteKey, deviceScopeKey: params.deviceScopeKey }, fseiban });
    const after = await readSnapshotParts({ client: prisma, siteKey: params.siteKey, fseiban });
    if (before.sourceGenerationToken !== after.sourceGenerationToken || before.scopeRevision !== after.scopeRevision) {
      if (attempt === 0) continue;
      throw new ApiError(409, '表示中に対象データが更新されました。再読み込みしてください', undefined, 'STALE_PLANNING_DUE_SCOPE');
    }
    const originalPresented = presentDueManagementSeibanDetail({ detail: original, processingDueDateMap: after.originalProcessing });
    const alternate = buildAlternateDetail({ dueSource: params.dueSource ?? 'excel', excelDue: after.excelDue, pieceSets: after.pieceSets, original, scopes: after.scopes, originalSeiban: after.originalSeiban, originalProcessingRows: after.originalProcessingRows, rows: after.rows, baseDueByRowId: after.baseDueByRowId, overrides: after.overrides });
    const base = resolveScopeDues({ ...after, dueSource: params.dueSource ?? 'excel', scopes: [] });
    const protectedProcessingTypes = alternate.processingTypeDueDates.filter(({ processingType }) => {
      const planning = after.scopes.find(row => row.scopeKind === 'processing' && row.processingType === processingType);
      return planning ? planning.dueDate != null && scopeRowInEffect(planning, after.excelDue) : after.originalProcessing.has(processingType);
    }).map(row => row.processingType);
    return {
      protectedProcessingTypes,
      cleared: { dueDate: dateText(base.seibanDue), processingTypeDueDates: alternate.processingTypeDueDates.map(({ processingType }) =>
        ({ processingType, dueDate: dateText(base.processingDue(processingType)) })) },
      original: toDateTextDetail(originalPresented),
      alternate: toDateTextDetail(alternate),
      sourceGenerationToken: after.sourceGenerationToken,
      scopeRevision: after.scopeRevision,
      scope: { kind: 'seiban' }
    };
  }
  throw new ApiError(409, '表示中に対象データが更新されました。再読み込みしてください', undefined, 'STALE_PLANNING_DUE_SCOPE');
}

// The date the scope currently shows (same rule as buildAlternateDetail and the bar).
function currentScopeDueDate(before: Omit<ScopeDueInputs, 'dueSource'>, dueSource: BoardDueSource, scope: GrindingPlanningBoardDueScope): Date | null {
  const dues = resolveScopeDues({ ...before, dueSource });
  return scope.kind === 'seiban' ? dues.seibanDue : dues.processingDue(scope.processingType.trim());
}

type TargetWrite = { itemKey: string; parentKey: string; nextDueDate?: Date | null; dueDateCleared?: boolean | null; resetRank: boolean; dueOverrideActive: boolean; nextDueOverrideActive: boolean; dueSetAt: Date | null };

/** Same rule as BOARD_MANUAL_UPDATED_AT_SQL: the update time of the seiban/processing due that produced the row-note due. */
function boardManualUpdatedAt(noteDue: Date | null | undefined, processingDue: OriginalProcessingRow | undefined, seibanDue: { dueDate: Date | null; updatedAt: Date } | null): Date | null {
  if (noteDue == null) return null;
  if (processingDue != null && processingDue.dueDate.getTime() === noteDue.getTime()) return processingDue.updatedAt;
  return seibanDue?.dueDate != null && seibanDue.dueDate.getTime() === noteDue.getTime() ? seibanDue.updatedAt : null;
}

function buildWriteTargets(params: { dueSource: BoardDueSource; before: Awaited<ReturnType<typeof readSnapshotParts>>; scope: GrindingPlanningBoardDueScope; dueDate: Date | null; scopesAfter: readonly ScopeRow[] }): TargetWrite[] {
  const { rows, excelDue, pieceSets, overrides, noteMap, supplementMap, processingMappings, originalProcessing, originalProcessingRows, originalSeiban } = params.before;
  const originalSeibanDue = originalSeiban?.dueDate ?? null;
  const overrideMap = new Map(overrides.map((row) => [row.itemKey, row]));
  const processingMap = new Map(processingMappings.map((row) => [row.fhincd, row.processingType]));
  const planningProcessing = new Map(params.scopesAfter.filter((scope) => scope.scopeKind === 'processing').map((scope) => [scope.processingType ?? '', scope]));
  const planningSeiban = params.scopesAfter.find((scope) => scope.scopeKind === 'seiban');
  const processingClearFallsBackToCsv = params.scope.kind === 'processing' && params.dueDate == null && planningSeiban?.dueDate == null && originalSeibanDue == null;
  let matchedProcessing = false;
  const targetDueForRow = (row: TargetRow): Date | null | undefined => {
    const data = asRowData(row.rowData);
    const processingType = processingMap.get(rowValue(data, 'FHINCD')) ?? noteMap.get(row.id)?.processingType ?? null;
    if (params.scope.kind === 'processing' && processingType !== params.scope.processingType) return undefined;
    if (params.scope.kind === 'processing') matchedProcessing = true;
    if (params.scope.kind === 'seiban') {
      const planning = processingType ? planningProcessing.get(processingType) : undefined;
      // A seiban set is protected by an active planning processing due. An
      // explicit processing tombstone means that protection was released and
      // the next seiban value should apply. When no planning processing row
      // exists, the original processing due remains protected.
      if (params.dueDate == null) {
        // Clearing removes the planning parent override. The effective date
        // then comes from the original row projection.
        return null;
      }
      if (processingType && planning?.dueDate != null && scopeRowInEffect(planning, excelDue)) {
        return undefined;
      }
      if (processingType && planning === undefined && originalProcessing.has(processingType)) return undefined;
    }
    if (params.scope.kind === 'processing') {
      return params.dueDate ?? planningSeiban?.dueDate ?? originalSeibanDue ?? noteMap.get(row.id)?.dueDate ?? supplementMap.get(row.id)?.plannedEndDate ?? null;
    }
    return params.dueDate ?? noteMap.get(row.id)?.dueDate ?? supplementMap.get(row.id)?.plannedEndDate ?? originalSeibanDue ?? null;
  };
  const writes: TargetWrite[] = [];
  // A new date is stamped now. Clearing a processing due falls back to the seiban due (the planning one, else the
  // original one) and keeps that due's set time, so the bar shows it while it is newer than Excel, like the detail.
  // Any other clear returns the card to its base.
  const dueSetAt = params.dueDate != null ? new Date()
    : params.scope.kind !== 'processing' ? null
    : planningSeiban?.dueDate != null ? planningSeiban.updatedAt
    : originalSeibanDue != null ? originalSeiban!.updatedAt
    : null;
  for (const row of rows) {
    const nextParentDate = targetDueForRow(row);
    if (nextParentDate === undefined) continue;
    const parentKey = buildGrindingPlanningBoardRowItemId(asRowData(row.rowData));
    const keys = [parentKey, ...(pieceSets.get(encodeSessakuPieceKey(sessakuPieceKeyFromRow(row.rowData)))?.pieces ?? []).flatMap(sessakuPieceItemIds)];
    for (const key of keys) {
    const placement = resolvePieceOverrideBase(overrideMap, key, parentKey);
    const note = noteMap.get(row.id);
    const rowProcessingType = processingMap.get(rowValue(asRowData(row.rowData), 'FHINCD')) ?? note?.processingType ?? null;
    const manualUpdatedAt = boardManualUpdatedAt(note?.dueDate, rowProcessingType == null ? undefined : originalProcessingRows.get(rowProcessingType), originalSeiban);
    const baseText = resolveBoardDueDate({ source: params.dueSource, itemOverride: null, manualDueDate: dateText(note?.dueDate), manualUpdatedAt, excelDueDate: dateText(excelDue?.partsCompleteDate), excelChangedAt: excelDue?.excelChangedAt ?? null, scawPlannedEndDate: dateText(supplementMap.get(row.id)?.plannedEndDate) });
    const base = baseText ? dateValue(baseText) : null;
    // Whether to stamp the timestamp is judged by the Excel rule on every terminal: SCAW treats every override as active,
    // and skipping the stamp there would leave the override inactive for terminals that show the Excel date.
    const active = activeDueOverride(placement, excelDue, 'excel');
    const nextDueDate = processingClearFallsBackToCsv ? null : nextParentDate;
    const dueDateCleared = processingClearFallsBackToCsv ? true : params.scope.kind === 'processing' || params.scope.kind === 'seiban' ? false : placement?.dueDateCleared ?? null;
    // Compare the dates the board shows before and after, with the same rule as the bar,
    // so a write that leaves an inactive (timestamp-less) override keeps showing the Excel date.
    const shown = (override: Parameters<typeof resolveGrindingPlanningBoardParentDueDate>[0]['override']) => resolveGrindingPlanningBoardParentDueDate({
      originalParentDueDate: base, plannedEndDate: supplementMap.get(row.id)?.plannedEndDate ?? null, override,
      excelDueDate: excelDue?.partsCompleteDate, excelChangedAt: excelDue?.excelChangedAt, dueSource: params.dueSource
    });
    const changed = shown(placement) !== shown({ overrideDueDate: nextDueDate, dueDateCleared, overrideDueDateSetAt: dueSetAt });
    const nextActive = isGrindingPlanningBoardDueOverrideActive({ excelDueDate: excelDue?.partsCompleteDate, excelChangedAt: excelDue?.excelChangedAt, dueSource: 'excel', overrideDueDateSetAt: dueSetAt });
    writes.push({ dueSetAt, dueOverrideActive: active !== undefined, nextDueOverrideActive: nextActive, itemKey: key, parentKey, nextDueDate, dueDateCleared, resetRank: changed });
    }
  }
  if (params.scope.kind === 'processing' && !matchedProcessing) {
    throw new ApiError(404, '指定された製番内に対象の表面処理が見つかりません', undefined, 'PROCESSING_TYPE_NOT_FOUND');
  }
  return writes;
}

async function writeTargetOverride(client: Prisma.TransactionClient, siteKey: string, target: TargetWrite, overrides: ReadonlyMap<string, ProductionScheduleGrindingPlanningBoardOverride>): Promise<void> {
  const current = overrides.get(target.itemKey);
  const placement = resolvePieceOverrideBase(overrides, target.itemKey, target.parentKey);
  const nextDueDate = target.nextDueDate === undefined ? placement?.overrideDueDate ?? null : target.nextDueDate;
  const nextDueDateCleared = target.dueDateCleared === undefined ? placement?.dueDateCleared ?? null : target.dueDateCleared;
  const overrideDueDateSetAt = target.dueSetAt;
  // Clearing the timestamp is a change too: it is what returns the card to the Excel date. So is a timestamp that
  // turns the override active (a new date) or inactive (a cleared processing due falling back to a seiban due older than Excel).
  const changed = (overrideDueDateSetAt == null && placement?.overrideDueDateSetAt != null)
    || target.dueOverrideActive !== target.nextDueOverrideActive || (target.nextDueDate !== undefined && (placement?.overrideDueDate?.getTime() !== nextDueDate?.getTime())) || (placement?.dueDateCleared ?? null) !== nextDueDateCleared;
  const nextRank = target.resetRank && !current?.entered ? null : placement?.alternateRank ?? null;
  if (!changed && nextRank === (placement?.alternateRank ?? null)) return;
  await client.productionScheduleGrindingPlanningBoardOverride.upsert({
    where: { csvDashboardId_siteKey_itemKey: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, itemKey: target.itemKey } },
    create: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, itemKey: target.itemKey, overrideDueDateSetAt, overrideDueDate: nextDueDate, dueDateCleared: nextDueDateCleared, overrideResourceCd: placement?.overrideResourceCd ?? null, alternateRank: nextRank, specialDueKind: placement?.specialDueKind ?? null, specialDueExpiresAt: placement?.specialDueExpiresAt ?? null, orderPinned: placement?.orderPinned },
    update: { overrideDueDateSetAt, overrideDueDate: nextDueDate, dueDateCleared: nextDueDateCleared, alternateRank: nextRank, specialDueKind: current?.specialDueKind ?? null, specialDueExpiresAt: current?.specialDueExpiresAt ?? null, version: { increment: 1 } }
  });
}

export async function updateGrindingPlanningBoardDueScope(params: { siteKey: string; fseiban: string; request: GrindingPlanningBoardDueScopeRequest }, op?: BoardOperation): Promise<GrindingPlanningBoardDueScopeResponse> {
  const fseiban = params.fseiban.trim();
  if (!fseiban) throw new ApiError(400, '製番は必須です', undefined, 'INVALID_SEIBAN');
  if (isUnassignedProductionSeiban(fseiban)) throw new ApiError(400, '仮製番の納期一括編集は製造 order を区別できません', undefined, 'UNASSIGNED_SEIBAN_DUE_SCOPE_UNSUPPORTED');
  const scope = normalizeScope(params.request.scope);
  if (!isValidDueDateText(params.request.dueDate)) throw new ApiError(400, '納期日はYYYY-MM-DD形式で入力してください', undefined, 'INVALID_DUE_DATE');
  const dueDate = dateValue(params.request.dueDate.trim());
  await ensurePlanningBoardState(params.siteKey);
  const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey });
  try {
    return await boardTransaction(op, async (client) => {
      const rowsToLock = await readTargetRows(client, fseiban);
      const lockedKeys = new Map(rowsToLock.map((row) => [row.id, sessakuPieceKeyFromRow(row.rowData)]));
      await acquireSessakuPieceLogicalLocks(client, [...lockedKeys.values()], { onlyPartsWithSets: true });
      const state = await lockState(client, params.siteKey);
      const targetKey = 'due-scope:' + fseiban;
      if (op) op.expected[targetKey] = params.request.scopeRevision;
      for (const row of rowsToLock) await acquireProductionScheduleParentRowLockInTransaction(client, row.id);
      const before = await readSnapshotParts({ client, siteKey: params.siteKey, fseiban, sourceGenerationToken: await readLeaderboardShellSnapshotGenerationToken({ client }) });
      // Use the same revision-checked inputs for every override under READ COMMITTED.
      if (before.sourceGenerationToken !== params.request.sourceGenerationToken || before.scopeRevision !== params.request.scopeRevision
        || before.rows.some((row) => {
          const locked = lockedKeys.get(row.id);
          return !locked || encodeSessakuPieceKey(locked) !== encodeSessakuPieceKey(sessakuPieceKeyFromRow(row.rowData));
        })) throw new BoardRevisionError('表示時点の納期設定が更新されています。再読み込みしてください', 'STALE_PLANNING_DUE_SCOPE', targetKey, before.scopeRevision);
      const key = scopeKey(scope);
      const scopesAfter = before.scopes
        .filter((row) => !(scope.kind === 'seiban' && dueDate == null && row.scopeKind === 'processing'))
        .map((row) => ({ ...row }));
      const existing = scopesAfter.find((row) => row.scopeKey === key);
      // Same past-date rule as the per-item due on the board: keep or postpone a past date, but never move it further into the past.
      if (dueDate != null) {
        resolvePlanningBoardDueRequest({ request: { kind: 'date', date: params.request.dueDate.trim() }, currentEffectiveDueDate: dateText(currentScopeDueDate(before, params.request.dueSource ?? 'excel', scope)), originalDueDate: null });
      }
      if (existing) existing.dueDate = dueDate;
      else scopesAfter.push({ id: '', csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: params.siteKey, fseiban, scopeKey: key, scopeKind: scope.kind, processingType: scope.kind === 'processing' ? scope.processingType : null, dueDate, version: 1, createdAt: new Date(0), updatedAt: new Date(0) });
      const targets = buildWriteTargets({ dueSource: params.request.dueSource ?? 'excel', before, scope, dueDate, scopesAfter });
      const ids = new Set(targets.map(t => t.itemKey));
      const resources = [...new Set([...before.rows.map(row => sessakuPieceKeyFromRow(row.rowData).fsigencd),
        ...before.overrides.map(row => row.overrideResourceCd)].map(cd => normalizeGrindingPlanningBoardResourceCd(cd)).filter((cd): cd is string => !!cd))];
      const current = ids.size ? await readPlanningLanes(client, params.siteKey, state,
        policy, params.request.dueSource, resources, [...ids],
        { includeProgress: true, lockRows: false }) : undefined;
      const currentMap = new Map(before.overrides.map((row) => [row.itemKey, row]));
      await client.productionScheduleGrindingPlanningBoardDueScope.upsert({
        where: { csvDashboardId_siteKey_fseiban_scopeKey: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: params.siteKey, fseiban, scopeKey: key } },
        create: { id: randomUUID(), csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: params.siteKey, fseiban, scopeKey: key, scopeKind: scope.kind, processingType: scope.kind === 'processing' ? scope.processingType : null, dueDate },
        update: { dueDate, scopeKind: scope.kind, processingType: scope.kind === 'processing' ? scope.processingType : null, version: { increment: 1 } }
      });
      if (scope.kind === 'seiban' && dueDate == null) {
        await client.productionScheduleGrindingPlanningBoardDueScope.deleteMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: params.siteKey, fseiban, scopeKind: 'processing' } });
      }
      for (const target of targets) await writeTargetOverride(client, params.siteKey, target, currentMap);
      const after = await readSnapshotParts({ client, siteKey: params.siteKey, fseiban });
      if (after.sourceGenerationToken !== before.sourceGenerationToken) throw new BoardRevisionError('日程が更新されています', 'STALE_PLANNING_DUE_SCOPE', targetKey, after.scopeRevision);
      if (op) op.resultRevisions = { [targetKey]: after.scopeRevision };
      const response: GrindingPlanningBoardDueScopeResponse = { success: true, sourceGenerationToken: after.sourceGenerationToken,
        scopeRevision: after.scopeRevision, items: [] };
      if (current) {
        const overrides = new Map(current.overrides);
        for (const row of after.overrides) overrides.set(row.itemKey, row);
        const projected = projectCurrentItems(current, overrides);
        for (const id of ids) {
          const item = projected.get(id);
          const old = current.byItemId.get(id);
          if (!item || !old) continue;
          response.items.push({ ...item, overrideVersion: item.version, previousItemRevision: old.itemRevision, previousOverrideVersion: old.version });
          if (op) op.expected['item:' + id] = old.itemRevision;
        }
        const lanes = [...new Set(response.items.map(planningBarResource))];
        const { testBars } = await readPlanningTestBars(client, params.siteKey, resources);
        const revisions = (items: typeof projected) => savedPlanningLaneRevisions(current, items.values(), testBars, lanes, params.request.laneCategory);
        response.previousLaneRevisions = revisions(current.byItemId);
        response.laneRevisions = revisions(projected);
      }
      const changed = response.items.filter(i => current?.byItemId.get(i.itemId)?.effectiveDueDate !== i.effectiveDueDate)
        .map(i => boardTarget('due', i.itemId));
      const dates = (rows: typeof before.scopes) => new Map(rows.map(row => [row.scopeKey, dateText(row.dueDate)]));
      const prior = dates(before.scopes), saved = dates(after.scopes);
      for (const key of new Set([...prior.keys(), ...saved.keys()])) {
        if (prior.get(key) !== saved.get(key)) changed.push(boardTarget('due-scope', key, fseiban));
      }
      await recordChanges(client, params.siteKey, 'due-scope', changed);
      return response;
    });
  } catch (error) {
    return rethrowWriteConflict(error, 'STALE_PLANNING_DUE_SCOPE', undefined, { uniqueViolation: true });
  }
}
