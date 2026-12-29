import { GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE, PLANNING_BOARD_MAX_DUE_OFFSET_DAYS, uniqueNonEmpty } from '@raspi-system/shared-types';
import { z } from 'zod';
import type { SessakuPieceSet } from '../sessaku-pieces/piece-key.js';
import { Prisma, type ProductionScheduleGrindingPlanningBoardOverride } from '@prisma/client';
import type { AlternateRows, GrindingPlanningBoardFirstProcessState, GrindingPlanningBoardProcess, GrindingPlanningBoardScheduleSource, GrindingPlanningBoardResourceMinutesResponse, GrindingPlanningBoardCategory, GrindingPlanningBoardDueRequest, GrindingPlanningBoardItem, GrindingPlanningBoardLoad, GrindingPlanningBoardResponse, GrindingPlanningBoardSpecialDueKind, GrindingPlanningBoardView } from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { BoardRevisionError } from './board-revision-error.js';
import { prisma } from '../../../lib/prisma.js';
import { getResourceCategoryPolicy, isProductionScheduleCuttingResourceCd, isProductionScheduleGrindingResourceCd, normalizeProductionScheduleResourceCd } from '../policies/resource-category-policy.service.js';
import { productionSchedulePlantSchema, type ProductionSchedulePlant } from '../plant.js';
import { PRODUCTION_SCHEDULE_LOGICAL_KEY_COLUMNS, PRODUCTION_SCHEDULE_ROW_KEY_COLUMNS } from '../row-resolver/constants.js';
import { buildGrindingPlanningBoardLogicalKey as buildProjectionLogicalKey, buildGrindingPlanningBoardRowItemId } from '../grinding-planning-board-projection.js';
import type { GrindingPlanningBoardProjectionRanks, GrindingPlanningBoardProgressRow, GrindingPlanningBoardProjectionRow, GrindingPlanningBoardProjectionRowDetail } from '../grinding-planning-board-projection-input.types.js';


// SQL BTRIM characters matching ECMAScript String.trim(), used by board keys/definitions.
export const STRING_TRIM_CHARACTERS = '\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
/** Trimmed, upper-cased FHINCD of machine rows. Valid both as a RegExp and as a PostgreSQL regex. */
export const MACHINE_PART_PATTERN = '^(MH|SH)';

const partField = z.string().trim().max(100).refine(value => !value.includes('\0'));
const alternatePart = z.tuple([partField.min(1), partField.min(1), partField, partField.min(1).max(20)]);
const partKey = z.string().max(2000).refine(key => {
  try {
    const parsed = alternatePart.safeParse(JSON.parse(key));
    return parsed.success && JSON.stringify(parsed.data) === key;
  } catch { return false; }
});
const seibanName = z.string().min(1).max(100);
export const alternateChangeSchema = z.object({
  keys: z.array(partKey).min(1).max(2000),
  checked: z.boolean(),
  rows: z.record(seibanName, z.array(partKey).max(2000)).optional()
});
export const alternateMoveSchema = z.object({ key: partKey, host: seibanName, keys: alternateChangeSchema.shape.keys })
  .refine(({ key, keys }) => keys.includes(key) && new Set(keys).size === keys.length);
export const alternateOrderSchema = z.object({ movedIds: alternateChangeSchema.shape.keys.optional(), keys: alternateChangeSchema.shape.keys, expectedKeys: alternateChangeSchema.shape.keys.optional() });
export type AlternateChange = z.infer<typeof alternateChangeSchema>;

export const DEFAULT_PAGE_SIZE = 160;
export const MAX_PAGE_SIZE = GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE;
export { MAX_ALTERNATE_RANK } from '@raspi-system/shared-types';
export const planningBoardPlantSchema = productionSchedulePlantSchema;
export type PlanningBoardPlant = ProductionSchedulePlant;

// マスタ未登録の行も従来どおり三島で扱う。列の候補と異なり、マスタへの登録は行の表示条件にしない。
export function planningPlantScope(sendai: ReadonlySet<string>, plant: PlanningBoardPlant = 'mishima') {
  const isSendai = plant === 'sendai';
  const includes = (cd: string) => sendai.has(normalizeProductionScheduleResourceCd(cd)) === isSendai;
  const where = (resource = Prisma.sql`"CsvDashboardRow"."rowData"->>'FSIGENCD'`) => Prisma.sql`
    AND (UPPER(BTRIM(COALESCE(${resource}, ''), ${STRING_TRIM_CHARACTERS})) = ANY(${[...sendai]}::text[])) = ${isSendai}`;
  return { plant, includes, where };
}

export type ReusablePlanningPayload = {
  snapshot: string;
  siteKey: string;
  generationToken: string;
  orderedRowIds: readonly string[];
  payload: PlanningSnapshotPayload;
  expiresAtMs: number;
  lastUsedAtMs: number;
  request: {
    plant: PlanningBoardPlant;
    scheduleSource?: GrindingPlanningBoardScheduleSource;
    dueSource?: 'excel' | 'scaw';
    category: GrindingPlanningBoardCategory;
    view: GrindingPlanningBoardView;
    requestedFseibans?: string[];
    includeMountedSeibans?: boolean;
    completionFilter: 'all' | 'complete' | 'incomplete';
    includeLoad: boolean;
    includePieces?: boolean;
  };
};

export type DbClient = Prisma.TransactionClient | typeof prisma;
export type MountCompletionGuard = (tx: Prisma.TransactionClient, sourceRowId: string) => Promise<void>;
type RowData = Record<string, unknown>;
export type WinnerRow = GrindingPlanningBoardProjectionRow;
export type RowDetail = GrindingPlanningBoardProjectionRowDetail;
export type RankRow = {
  csvDashboardRowId: string;
  resourceCd: string;
  orderNumber: number;
  updatedAt: Date;
  siteKey: string;
  location: string;
};
export type PlanningProcessState = {
  legacyUnchecked?: boolean;
  seibanOrder: string[];
  uncheckedFseibans: string[];
  alternatePartKeys: string[];
  alternateRows?: AlternateRows;
};
export type PlanningState = PlanningProcessState & {
  siteKey: string;
  processStates: Record<GrindingPlanningBoardProcess, PlanningProcessState>;
  id: string;
  version: number;
  updatedAt?: Date | null;
};
export type PlanningSnapshotGenerationDetails = {
  generationToken: string;
  leaderboardGenerationToken: string;
  boardVersion: number;
  boardUpdatedAt: string;
};
export type CurrentProjection = {
  dueSource?: 'excel' | 'scaw';
  resourceMinutes: GrindingPlanningBoardResourceMinutesResponse;
  state: PlanningState;
  byItemId: Map<string, GrindingPlanningBoardItem>;
  overrides: Map<string, ProductionScheduleGrindingPlanningBoardOverride>;
  rows: WinnerRow[];
  details: Map<string, RowDetail>;
  ranks: GrindingPlanningBoardProjectionRanks;
  pieceSets?: Map<string, SessakuPieceSet>;
  progressRows: GrindingPlanningBoardProgressRow[];
  policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>>;
  masterResourceCds: Set<string>;
  sendaiResourceCds: Set<string>;
};

export function asRowData(value: unknown): RowData {
  return value != null && typeof value === 'object' && !Array.isArray(value) ? value as RowData : {};
}

export function valueAsString(data: RowData, key: string): string {
  const value = data[key];
  return value == null ? '' : String(value);
}

export function buildGrindingPlanningBoardLogicalKey(rowData: RowData): string {
  return buildProjectionLogicalKey(rowData);
}

export function buildGrindingPlanningBoardItemId(rowData: RowData): string {
  return buildGrindingPlanningBoardRowItemId(rowData);
}

export function decodeRowItemId(itemId: string): string | null {
  if (!itemId.startsWith('row:')) return null;
  try {
    const parsed = JSON.parse(Buffer.from(itemId.slice(4), 'base64url').toString('utf8'));
    // 5要素(4列 + ProductNo、全製番)。保存済みの古い4要素も読めるが、どの注文かは決められない。
    if (!Array.isArray(parsed) || !parsed.every((part) => typeof part === 'string') || !(
      parsed.length === PRODUCTION_SCHEDULE_ROW_KEY_COLUMNS.length
      || parsed.length === PRODUCTION_SCHEDULE_LOGICAL_KEY_COLUMNS.length
    )) return null;
    return JSON.stringify(parsed);
  } catch {
    return null;
  }
}

export function ymd(value: Date | null | undefined): string | null {
  return value == null ? null : value.toISOString().slice(0, 10);
}

function dateFromYmd(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

function isYmd(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = dateFromYmd(value);
  return !Number.isNaN(date.getTime()) && ymd(date) === value;
}

function todayJstYmd(): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function resolvePlanningBoardDueRequest(params: {
  request: GrindingPlanningBoardDueRequest;
  currentEffectiveDueDate: string | null;
  originalDueDate: string | null;
}): Date | null | undefined {
  if (params.request.kind === 'restore') return null;
  if (params.request.kind === 'date') {
    if (!isYmd(params.request.date)) throw new ApiError(400, '納期はYYYY-MM-DDで指定してください', undefined, 'INVALID_DUE_DATE');
    if (params.request.date === params.currentEffectiveDueDate) return undefined;
    if ((params.currentEffectiveDueDate == null || params.request.date < params.currentEffectiveDueDate)
      && params.request.date < todayJstYmd()) {
      throw new ApiError(400, '過去の日付は指定できません', undefined, 'PAST_DUE_DATE');
    }
    return dateFromYmd(params.request.date);
  }
  if (!Number.isSafeInteger(params.request.days) || params.request.days <= 0 || params.request.days > PLANNING_BOARD_MAX_DUE_OFFSET_DAYS) {
    throw new ApiError(400, `延期日数は1以上${PLANNING_BOARD_MAX_DUE_OFFSET_DAYS}以下の整数で指定してください`, undefined, 'INVALID_DUE_OFFSET');
  }
  const base = dateFromYmd(params.currentEffectiveDueDate ?? params.originalDueDate ?? todayJstYmd());
  base.setUTCDate(base.getUTCDate() + params.request.days);
  if (Number.isNaN(base.getTime())) {
    throw new ApiError(400, `延期日数は1以上${PLANNING_BOARD_MAX_DUE_OFFSET_DAYS}以下の整数で指定してください`, undefined, 'INVALID_DUE_OFFSET');
  }
  return base;
}

export function normalizeUniqueFseibans(values: readonly string[]): string[] {
  return uniqueNonEmpty(values);
}

export function uniqueFseibans(values: readonly string[]): string[] {
  return normalizeUniqueFseibans(values);
}

export function isCategoryResource(resourceCd: string | null, category: GrindingPlanningBoardCategory, policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>>): boolean {
  if (!resourceCd) return false;
  return (category !== 'cutting' && isProductionScheduleGrindingResourceCd(resourceCd, policy)) ||
    (category !== 'grinding' && isProductionScheduleCuttingResourceCd(resourceCd, policy));
}

/** `decodeRowItemId` guarantees a JSON array of strings. */
export function logicalKeyFseiban(logicalKey: string): string {
  return (JSON.parse(logicalKey) as string[])[0];
}

export function dateValue(value: unknown): Date | null {
  if (value == null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const text = String(value).trim();
  if (text.length === 0) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(text)
    ? `${text}T00:00:00.000Z`
    : /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i.test(text)
      ? text
      : `${text}Z`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export type PlanningSource = {
  plantRegisteredFseibans?: string[];
  baseWhere: Prisma.Sql;
  generationToken: string;
  rows: WinnerRow[];
  incompleteLanes?: Set<string>;
  details: Map<string, RowDetail>;
  pieceSets?: Map<string, SessakuPieceSet>;
  progressRows: GrindingPlanningBoardProgressRow[];
};

export type PlanningSnapshotPayload = {
  plantRegisteredFseibans?: string[];
  testBars?: GrindingPlanningBoardResponse['testBars'];
  laneRevisions?: GrindingPlanningBoardResponse['laneRevisions'];
  nextTestBarSequence?: number;
  items: GrindingPlanningBoardItem[];
  pairPieces?: GrindingPlanningBoardItem[];
  load: GrindingPlanningBoardLoad[];
  unknownRequiredMinutesCount: number;
  seibanProgress: Record<string, { completed: number; total: number }>;
  machineNames?: GrindingPlanningBoardResponse['machineNames'];
  resources: string[];
  resourceCategories?: GrindingPlanningBoardResponse['resourceCategories'];
};

export function progressMapToRecord(progress: ReadonlyMap<string, { completed: number; total: number }>): Record<string, { completed: number; total: number }> { return Object.fromEntries(progress.entries()); }

export type PersistedSpecialDue = {
  specialDueKind: string | null;
  specialDueExpiresAt: Date | null;
};

export type OverrideRequest = { orderPinned?: boolean; entered?: boolean; itemId: string; itemRevision: string; overrideVersion?: number; resourceCd?: string | null; mountedResourceCd?: string | null; mountedPalletNo?: number | null; expectedMountedResourceCd?: string | null; due?: GrindingPlanningBoardDueRequest; specialDue?: GrindingPlanningBoardSpecialDueKind | null; alternateRank?: number | null };

export type AppliedOverrides = {
  state: PlanningState;
  current: CurrentProjection;
  overrides: Map<string, ProductionScheduleGrindingPlanningBoardOverride>;
};

export function planningBoardArrivalDate(now = new Date()): string {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Shared between board reads and optimistic-lock checks so first-process arrival expectations always match the viewed state. */
export function resolveFirstProcessState(
  manual: { state: string; recordedAt: Date } | null | undefined,
  latestPlacedAt: Date | null | undefined,
  latestVerifiedAt: Date | null | undefined
): GrindingPlanningBoardFirstProcessState | null {
  if (!manual) return null;
  if (manual.state === 'arrived') return 'arrived';
  if (manual.state !== 'excluded') return null;
  const recordedMs = manual.recordedAt.getTime();
  const newerPlacement = (latestPlacedAt != null && latestPlacedAt.getTime() > recordedMs) ||
    (latestVerifiedAt != null && latestVerifiedAt.getTime() > recordedMs);
  return newerPlacement ? null : 'excluded';
}

export const grindingPlanningBoardDueSourceSchema = z.enum(['excel', 'scaw']).default('excel');

export function assertItemRevision(expected: string, item: GrindingPlanningBoardItem, expectedVersion?: number): void {
  if (expected !== item.itemRevision || (expectedVersion != null && expectedVersion !== item.version)) throw new BoardRevisionError('対象アイテムが更新されています。再読み込みしてください', 'STALE_PLANNING_BOARD_ITEM', 'item:' + item.itemId, item.itemRevision);
}

/** The resource-order lane named in a request: `未設定` is the lane without a resource. */
export function resourceOrderLaneCd(resourceCd: string): string | null {
  return resourceCd === '未設定' ? null : normalizeProductionScheduleResourceCd(resourceCd);
}
