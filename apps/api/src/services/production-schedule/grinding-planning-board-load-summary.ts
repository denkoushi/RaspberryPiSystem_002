import type { PlanningBoardPlant } from './grinding-planning-board/shared.js';
import { buildScheduleRowPresenceCondition } from './schedule-row-presence.service.js';
import { addMinutes, addMissingStandardHoursLoad, buildGrindingPlanningBoardLoadSummary } from './grinding-planning-board-load-items.js';
export { addMissingStandardHoursLoad, buildGrindingPlanningBoardLoadSummary } from './grinding-planning-board-load-items.js';
import { readMissingStandardHoursBoardRows, type MissingStandardHoursBoardRow } from './missing-standard-hours-process.js';
import { OP_BAR_LOAD_JOINS_SQL, resolveOpBarMinutes, type OpBarSummaryFields, type LoadSummaryAggregateRow, resolveOpBarLoadAggregates } from './grinding-planning-board-op-bar-load.js';
import { getGrindingPlanningBoardResourceMinutes } from './grinding-planning-board-resource-minutes.service.js';
import { resolveRequiredMinutes } from './grinding-planning-board-required-minutes.js';
import { SESSAKU_PIECE_INCLUDE_SETUP_SQL, SESSAKU_PIECE_LOAD_JOINS_SQL } from './sessaku-pieces/piece-load.sql.js';
import { Prisma } from '@prisma/client';
import { uniqueNonEmpty } from '@raspi-system/shared-types';
import type {
  GrindingPlanningBoardResourceMinutesResponse,
  GrindingPlanningBoardCategory,
  GrindingPlanningBoardLoad,
  GrindingPlanningBoardLoadResponse,
  GrindingPlanningBoardScheduleSource
} from '@raspi-system/shared-types';

import { logger } from '../../lib/logger.js';
import { PACK_BASE_SQL, cachedItemsSql, loadBaseGeneration, purgeLoadBases, storeLoadBase, type LoadBase } from './grinding-planning-board-load-base-cache.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from './constants.js';
import { PRODUCTION_SCHEDULE_ROW_KEY_COLUMNS } from './row-resolver/constants.js';
import type { GrindingPlanningBoardPerformance } from './grinding-planning-board-performance.js';
import { buildGrindingPlanningBoardRowItemId } from './grinding-planning-board-projection.js';
import { normalizeProductionScheduleResourceCd } from './policies/resource-category-policy.service.js';
import { chunk } from '../../lib/chunk.js';
import { addPlanningTestBarLoad } from './grinding-planning-board-load-test-bars.js';
import { readWithoutJit, type JitControlledClient, type JitControlledQueryClient } from './grinding-planning-board-load-without-jit.js';

/**
 * A piece's denominator for splitting its row's minutes, as the board does: the row's order quantity, or for a
 * linked later-process piece set (by set or by piece) without one, the set's quantity.
 */
const PIECE_TOTAL_QUANTITY_SQL = Prisma.sql`CASE WHEN pc."id" IS NULL THEN NULL ELSE COALESCE("supplement"."plannedQuantity",
          CASE WHEN ps."sourcePieceSetId" IS NOT NULL OR pc."sourcePieceId" IS NOT NULL THEN ps."plannedQuantity" END) END AS "pieceTotalQuantity"`;

export type GrindingPlanningBoardLoadSummaryRow = {
  /** Stable logical item id. Duplicate rows with this id are counted once. */
  itemId: string;
  /** Source row id. */
  sourceRowId: string;
  kind: 'row' | 'piece';
  originalResourceCd: string | null;
  effectiveResourceCd: string | null;
  /** Source required minutes. */
  requiredMinutes: number | null;
  requiredMinutesKnown: boolean;
  isCompleted: boolean;
};

export type GrindingPlanningBoardLoadSummary = GrindingPlanningBoardLoadResponse;

export type GrindingPlanningBoardLoadSummaryDbClient = JitControlledClient;

export type ReadGrindingPlanningBoardLoadSummaryParams = {
  resourceMinutes?: GrindingPlanningBoardResourceMinutesResponse;
  missingStandardHoursRows?: readonly MissingStandardHoursBoardRow[];
  excludedFseibans?: readonly string[];
  client: GrindingPlanningBoardLoadSummaryDbClient;
  dashboardId?: string;
  rowPresenceCutoff?: Date | null;
  /** Canonical winner ids, used by the isolated fallback path and tests. */
  winnerRowIds?: readonly string[];
  /** Existing leaderboard materialization predicate. Avoids re-reading ids in 900-row chunks. */
  leaderboardMaterializedBaseWhere?: Prisma.Sql;
  siteKey: string;
  category: GrindingPlanningBoardCategory;
  isResourceInCategory: (resourceCd: string, category: GrindingPlanningBoardCategory) => boolean;
  isResourceInPlant?: (resourceCd: string) => boolean;
  cache?: {
    plant?: PlanningBoardPlant;
    scheduleSource?: GrindingPlanningBoardScheduleSource;
    generationToken: string;
    owner?: GrindingPlanningBoardLoadSummaryDbClient;
    performance: GrindingPlanningBoardPerformance;
  };
};

type LoadSummarySourceRow = OpBarSummaryFields & {
  includeSetup?: boolean;
  pieceId?: string | null; pieceQuantity?: number | null; quantityWarning?: string | null;
  /** Denominator for splitting the row's minutes over a piece; the board's piece total. */
  pieceTotalQuantity?: number | null;
  id: string;
  fseiban: string | null;
  fhinCd: string | null;
  productNo: string | null;
  resourceCd: string | null;
  resourceSwapCd: string | null;
  processOrder: string | null;
  requiredMinutesRaw: string | null;
  requiredMinutes: number | null;
  isCompleted: boolean;
  plannedQuantity: number | null;
};

type LoadSummaryOverrideRow = {
  itemKey: string;
  overrideResourceCd: string | null;
};

type LoadSummaryOverrideBinding = {
  itemKind: 'row';
  fseiban: string | null;
  productNo: string | null;
  fhincd: string | null;
  resourceCd: string | null;
  processOrder: string | null;
  overrideResourceCd: string | null;
};

const SOURCE_ROW_CHUNK_SIZE = 900;
const MAX_LOAD_SUMMARY_CACHE_ENTRIES = 128;
// The generation token sees insert/update/delete on every table the aggregate
// reads, provided runtime writers advance updatedAt (Prisma does; raw SQL must).
// Migrations may skip it, but they ship with a restart that drops this cache.
// The fixed age is only a backstop against a writer that breaks that rule.
const LOAD_SUMMARY_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
type AggregateCacheEntry = {
  siteKey: string;
  dashboardId: string;
  generationToken: string;
  promise: Promise<LoadSummaryAggregateRow[]>;
  completedAtMs?: number;
};
const aggregateCaches = new WeakMap<GrindingPlanningBoardLoadSummaryDbClient, {
  bases: Map<string, LoadBase>;
  completed: Map<string, AggregateCacheEntry>;
  inFlight: Map<string, AggregateCacheEntry>;
}>();

function decodeAggregateOverride(row: LoadSummaryOverrideRow): LoadSummaryOverrideBinding | null {
  if (!row.itemKey.startsWith('row:')) return null;
  try {
    const values: unknown = JSON.parse(Buffer.from(row.itemKey.slice(4), 'base64url').toString('utf8'));
    if (!Array.isArray(values) || values.some((value) => typeof value !== 'string')
      || values.length !== PRODUCTION_SCHEDULE_ROW_KEY_COLUMNS.length) return null;
    const canonicalItemKey = buildGrindingPlanningBoardRowItemId({
      FSEIBAN: values[0],
      FHINCD: values[1],
      FSIGENCD: values[2],
      FKOJUN: values[3],
      ProductNo: values[4]
    });
    if (canonicalItemKey !== row.itemKey) return null;
    return {
      itemKind: 'row',
      fseiban: values[0],
      productNo: values[4],
      fhincd: values[1],
      resourceCd: values[2],
      processOrder: values[3],
      overrideResourceCd: row.overrideResourceCd
    };
  } catch {
    return null;
  }
}

function buildSourceRowData(row: LoadSummarySourceRow): Record<string, string> {
  return {
    // Preserve JSON ->> text exactly for the canonical logical key.
    FSEIBAN: row.fseiban ?? '',
    FHINCD: row.fhinCd ?? '',
    ProductNo: row.productNo ?? '',
    FSIGENCD: row.resourceCd ?? '',
    FKOJUN: row.processOrder ?? '',
    FSIGENSHOYORYO: row.requiredMinutesRaw ?? ''
  };
}

function resolveOverrideResource(
  overrideByItemKey: ReadonlyMap<string, string | null>,
  itemKey: string,
  originalResourceCd: string
): string {
  const override = overrideByItemKey.get(itemKey);
  return (override == null ? null : normalizeProductionScheduleResourceCd(override)) ?? originalResourceCd;
}

function toSummaryRow(
  row: LoadSummarySourceRow,
  overrideByItemKey: ReadonlyMap<string, string | null>,
  settings: GrindingPlanningBoardResourceMinutesResponse,
  originalResourceCd: string
): GrindingPlanningBoardLoadSummaryRow {
  const rowData = buildSourceRowData(row);
  const parentItemId = buildGrindingPlanningBoardRowItemId(rowData);
  if (row.pieceId) {
    const itemId = row.opBarSourceResourceCd && row.opBarFromOpNo != null
      ? `pieceops:${row.pieceId}:${row.opBarFromOpNo}` : `piece:${row.pieceId}`;
    const effectiveResourceCd = resolveOverrideResource(overrideByItemKey, overrideByItemKey.has(itemId) ? itemId : parentItemId, originalResourceCd);
    if (row.opBarSourceResourceCd) {
      const resolved = resolveOpBarMinutes(row, row.pieceQuantity ?? null, row.fhinCd ?? '', settings);
      return { itemId, sourceRowId: row.id, kind: 'piece', originalResourceCd, effectiveResourceCd,
        requiredMinutes: resolved.requiredMinutes, requiredMinutesKnown: resolved.requiredMinutes != null,
        isCompleted: row.isCompleted || resolved.isCompleted };
    }
    const total = row.pieceTotalQuantity ?? null;
    const minutes = total != null && total > 0 && row.quantityWarning !== 'INVALID_PLANNED_QUANTITY' && row.requiredMinutes != null && row.requiredMinutes > 0
      ? row.requiredMinutes * (row.pieceQuantity ?? 0) / total : null; return { itemId, sourceRowId: row.id, kind: 'piece', originalResourceCd,
      effectiveResourceCd,
      ...resolveRequiredMinutes({ originalMinutes: minutes, originalKnown: minutes != null,
        quantity: row.pieceQuantity ?? null, includeSetup: row.includeSetup, effectiveResourceCd, fhincd: row.fhinCd ?? '' }, settings), isCompleted: row.isCompleted };
  }
  const effectiveResourceCd = resolveOverrideResource(overrideByItemKey, parentItemId, originalResourceCd);
  return {
    itemId: parentItemId,
    sourceRowId: row.id,
    kind: 'row',
    originalResourceCd,
    effectiveResourceCd,
    ...resolveRequiredMinutes({ originalMinutes: row.requiredMinutes, originalKnown: row.requiredMinutes != null,
      quantity: row.plannedQuantity, effectiveResourceCd, fhincd: row.fhinCd ?? '' }, settings),
    isCompleted: row.isCompleted
  };
}

function buildGrindingPlanningBoardLoadSummaryFromAggregates(
  aggregateRows: readonly LoadSummaryAggregateRow[],
  params: Pick<ReadGrindingPlanningBoardLoadSummaryParams, 'category' | 'isResourceInCategory' | 'isResourceInPlant'>
): GrindingPlanningBoardLoadSummary {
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

  for (const aggregate of aggregateRows) {
    const originalResource = aggregate.originalResourceCd == null
      ? null
      : normalizeProductionScheduleResourceCd(aggregate.originalResourceCd);
    if (originalResource == null || !params.isResourceInCategory(originalResource, params.category)) continue;

    const originalLoadResource = originalResource.trim() || null;
    const effectiveResource = aggregate.effectiveResourceCd == null
      ? null
      : normalizeProductionScheduleResourceCd(aggregate.effectiveResourceCd);
    const effectiveLoadResource = effectiveResource?.trim() || null;
    if (effectiveLoadResource && params.isResourceInPlant?.(effectiveLoadResource) === false) continue;
    if (originalLoadResource == null && effectiveLoadResource == null) continue;

    const itemCount = Number(aggregate.itemCount);
    const unknownItemCount = Number(aggregate.unknownItemCount);
    unknownRequiredMinutesCount += unknownItemCount;

    if (originalLoadResource != null) {
      const originalEntry = ensure(originalLoadResource);
      originalEntry.originalItemCount += itemCount;
      addMinutes(originalEntry, 'originalRequiredMinutes', aggregate.requiredMinutesSum);
      originalEntry.originalUnknownItemCount += unknownItemCount;
    }

    if (effectiveLoadResource != null) {
      const alternateEntry = ensure(effectiveLoadResource);
      alternateEntry.alternateItemCount += itemCount;
      alternateEntry.unfinishedItemCount += itemCount;
      addMinutes(alternateEntry, 'alternateRequiredMinutes', aggregate.requiredMinutesSum);
      alternateEntry.alternateUnknownItemCount += unknownItemCount;
      alternateEntry.unknownItemCount += unknownItemCount;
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

async function readAggregatedLoadSummary(params: {
  base?: string[];
  captureBase?: (columns: string[]) => void;
  client: JitControlledQueryClient;
  rowPresenceCutoff?: Date | null;
  dashboardId: string;
  leaderboardMaterializedBaseWhere: Prisma.Sql;
  overrideRows: readonly LoadSummaryOverrideRow[];
  siteKey: string;
  resourceMinutes: GrindingPlanningBoardResourceMinutesResponse;
}): Promise<LoadSummaryAggregateRow[]> {
  const overrideBindings = params.overrideRows.flatMap((row) => {
    const binding = decodeAggregateOverride(row);
    return binding == null ? [] : [binding];
  });

  // DISTINCT ON keeps the first sourceRowId per item (no ROW_NUMBER() underestimate). C keys keep the
  // groups (deterministic collation equality is byte equality); SUM needs no ORDER BY (GROUP BY key).
  const items = params.base ? cachedItemsSql(params.base) : Prisma.sql`
    "baseRows" AS (
      SELECT
        "CsvDashboardRow"."id",
        "CsvDashboardRow"."rowData"->>'FSEIBAN' AS "fseiban",
        "CsvDashboardRow"."rowData"->>'ProductNo' AS "productNo",
        "CsvDashboardRow"."rowData"->>'FHINCD' AS "fhincd",
        "CsvDashboardRow"."rowData"->>'FSIGENCD' AS "resourceCd",
        "ext"."loadResourceCdFromFkojunstResourceSwap" AS "resourceSwapCd",
        "CsvDashboardRow"."rowData"->>'FKOJUN' AS "processOrder",
        CASE
          WHEN ("CsvDashboardRow"."rowData"->>'FSIGENSHOYORYO') ~ '^\\s*-?\\d+(\\.\\d+)?\\s*$'
            AND (("CsvDashboardRow"."rowData"->>'FSIGENSHOYORYO'))::numeric >= 0
          THEN (("CsvDashboardRow"."rowData"->>'FSIGENSHOYORYO'))::double precision
          ELSE NULL
        END AS "requiredMinutes",
        ${SESSAKU_PIECE_INCLUDE_SETUP_SQL},
        op_bars.*,
        "supplement"."plannedQuantity", pc."id" AS "pieceId", pc."quantity" AS "pieceQuantity", ps."quantityWarning",
        ${PIECE_TOTAL_QUANTITY_SQL}
      FROM "CsvDashboardRow"
      LEFT JOIN "ProductionScheduleProgress" AS "p"
        ON "p"."csvDashboardRowId" = "CsvDashboardRow"."id"
        AND "p"."csvDashboardId" = ${params.dashboardId}
      LEFT JOIN "ProductionScheduleExternalCompletion" AS "ext"
        ON "ext"."csvDashboardRowId" = "CsvDashboardRow"."id"
        AND "ext"."csvDashboardId" = ${params.dashboardId}
      LEFT JOIN "ProductionScheduleOrderSupplement" AS "supplement"
        ON "supplement"."csvDashboardRowId" = "CsvDashboardRow"."id"
        AND "supplement"."csvDashboardId" = ${params.dashboardId}
        AND "supplement"."productNo" = BTRIM(COALESCE("CsvDashboardRow"."rowData"->>'ProductNo', ''))
      ${SESSAKU_PIECE_LOAD_JOINS_SQL}
      ${OP_BAR_LOAD_JOINS_SQL}
      WHERE ${params.leaderboardMaterializedBaseWhere}
        AND ${buildScheduleRowPresenceCondition(params.rowPresenceCutoff ?? null)}
        AND NOT (COALESCE("ext"."isExternallyCompleted", FALSE)
          OR CASE WHEN pc."id" IS NULL THEN COALESCE("p"."isCompleted", FALSE) ELSE pc."isCompleted" END)
    ),
    "items" AS (
      SELECT
        b."id" AS "sourceRowId", b."pieceId", b."includeSetup",
        b."opBarFromOpNo", b."opBarToOpNo", b."opBarSourceResourceCd", b."completedOpNos", b."fseiban",
        b."productNo",
        b."fhincd",
        b."processOrder",
        b."resourceCd" AS "originalResourceCd",
        b."resourceSwapCd",
        CASE WHEN b."pieceId" IS NULL THEN b."plannedQuantity" ELSE b."pieceQuantity" END AS "quantity",
        'row'::text AS "itemKind",
        CASE WHEN b."pieceId" IS NULL THEN b."requiredMinutes"
          WHEN b."requiredMinutes" > 0 AND b."pieceTotalQuantity" > 0 AND COALESCE(b."quantityWarning", '') <> 'INVALID_PLANNED_QUANTITY'
          THEN b."requiredMinutes" * b."pieceQuantity" / b."pieceTotalQuantity" ELSE NULL END AS "requiredMinutes"
      FROM "baseRows" AS b
    ),
    "deduplicatedItems" AS (
      SELECT DISTINCT ON (
        (COALESCE("items"."fseiban", '') COLLATE "C"),
        (COALESCE("items"."productNo", '') COLLATE "C"),
        (COALESCE("items"."fhincd", '') COLLATE "C"),
        (COALESCE("items"."processOrder", '') COLLATE "C"),
        (COALESCE("items"."originalResourceCd", '') COLLATE "C"),
        ("items"."pieceId" COLLATE "C"),
        "items"."opBarFromOpNo"
      ) "items".*
      FROM "items"
      ORDER BY (COALESCE("items"."fseiban", '') COLLATE "C"),
        (COALESCE("items"."productNo", '') COLLATE "C"),
        (COALESCE("items"."fhincd", '') COLLATE "C"),
        (COALESCE("items"."processOrder", '') COLLATE "C"),
        (COALESCE("items"."originalResourceCd", '') COLLATE "C"),
        ("items"."pieceId" COLLATE "C"),
        "items"."opBarFromOpNo",
        "items"."sourceRowId"
    )`;
  const pack = params.base ? undefined : params.captureBase;
  // Match the production GroupAggregate sort even if unnest leads to a hash plan.
  // The JS reducer adds floating-point group totals in the returned order.
  const groupKeys = Prisma.sql`"effectiveItems"."resourceSwapCd", "effectiveItems"."originalResourceCd",
    "effectiveItems"."effectiveResourceCd", "fhincd", "quantity", "requiredMinutes", "includeSetup",
    "opBarFromOpNo", "opBarToOpNo", "opBarSourceResourceCd", "completedOpNos"`;
  const aggregateRows = await params.client.$queryRaw<(LoadSummaryAggregateRow & { packedBase?: string })[]>(Prisma.sql`
    WITH ${items},
    "overrides" AS MATERIALIZED (
      SELECT *
      FROM jsonb_to_recordset(${JSON.stringify(overrideBindings)}::jsonb) AS "overrideRows"(
        "itemKind" text,
        "fseiban" text,
        "productNo" text,
        "fhincd" text,
        "resourceCd" text,
        "processOrder" text,
        "overrideResourceCd" text
      )
    ),
    "effectiveItems" AS (
      SELECT
        "deduplicatedItems"."pieceId",
        "deduplicatedItems"."opBarFromOpNo", "deduplicatedItems"."opBarToOpNo",
        "deduplicatedItems"."opBarSourceResourceCd", "deduplicatedItems"."completedOpNos",
        "deduplicatedItems"."originalResourceCd",
        "deduplicatedItems"."resourceSwapCd",
        CASE
          WHEN "pieceOverrides"."itemKey" IS NOT NULL THEN COALESCE("pieceOverrides"."overrideResourceCd", "deduplicatedItems"."originalResourceCd")
          WHEN "rowOverrides"."overrideResourceCd" IS NULL
          THEN "deduplicatedItems"."originalResourceCd"
          ELSE "rowOverrides"."overrideResourceCd"
        END AS "effectiveResourceCd",
        "deduplicatedItems"."requiredMinutes",
        "deduplicatedItems"."fhincd", "deduplicatedItems"."quantity", "deduplicatedItems"."includeSetup"
      FROM "deduplicatedItems"
      LEFT JOIN "ProductionScheduleGrindingPlanningBoardOverride" "pieceOverrides"
        ON "pieceOverrides"."csvDashboardId" = ${params.dashboardId} AND "pieceOverrides"."siteKey" = ${params.siteKey}
          AND "pieceOverrides"."itemKey" = CASE WHEN "deduplicatedItems"."opBarFromOpNo" IS NULL
            THEN 'piece:' || "deduplicatedItems"."pieceId"
            ELSE 'pieceops:' || "deduplicatedItems"."pieceId" || ':' || "deduplicatedItems"."opBarFromOpNo"::text END
      -- No itemKind filter on overrides: decodeAggregateOverride only returns 'row', so it is always true.
      -- Keeping it made the planner estimate ~1 row and pick a Nested Loop (>60s with the D-company exclusion).
      LEFT JOIN "overrides" AS "rowOverrides"
        ON "deduplicatedItems"."itemKind" = 'row'
          AND "rowOverrides"."fseiban" = COALESCE("deduplicatedItems"."fseiban", '')
          AND "rowOverrides"."productNo" = COALESCE("deduplicatedItems"."productNo", '')
          AND "rowOverrides"."fhincd" = COALESCE("deduplicatedItems"."fhincd", '')
          AND "rowOverrides"."resourceCd" = COALESCE("deduplicatedItems"."originalResourceCd", '')
          AND "rowOverrides"."processOrder" = COALESCE("deduplicatedItems"."processOrder", '')
    )
    (SELECT
      COALESCE("resourceSwapCd", "originalResourceCd") AS "originalResourceCd",
      -- A board override is the planner's explicit choice and wins over the load-only swap.
      CASE WHEN UPPER(BTRIM("effectiveResourceCd")) IS DISTINCT FROM UPPER(BTRIM("originalResourceCd")) THEN "effectiveResourceCd"
        ELSE COALESCE("resourceSwapCd", "effectiveResourceCd") END AS "effectiveResourceCd",
      "effectiveResourceCd" AS "minutesResourceCd",
      "fhincd", "quantity", "includeSetup",
      "opBarFromOpNo", "opBarToOpNo", "opBarSourceResourceCd", "completedOpNos",
      COUNT(*)::bigint AS "itemCount",
      COUNT(*) FILTER (WHERE "requiredMinutes" IS NULL)::bigint AS "unknownItemCount",
      SUM("requiredMinutes")::double precision AS "requiredMinutesSum"
      ${pack ? Prisma.sql`, NULL::text AS "packedBase"` : Prisma.empty}
    FROM "effectiveItems"
    GROUP BY ${groupKeys}
    ${params.base || pack ? Prisma.sql`ORDER BY ${groupKeys}` : Prisma.empty})
    ${pack ? PACK_BASE_SQL : Prisma.empty}
  `);
  if (pack) {
    const index = aggregateRows.findIndex(row => row.packedBase != null);
    if (index >= 0) pack(JSON.parse(aggregateRows.splice(index, 1)[0]!.packedBase!));
  }
  return resolveOpBarLoadAggregates(aggregateRows, params.resourceMinutes);
}

async function readMaterializedLoadAggregates(
  params: ReadGrindingPlanningBoardLoadSummaryParams & { leaderboardMaterializedBaseWhere: Prisma.Sql },
  dashboardId: string, cacheOnly: boolean
): Promise<LoadSummaryAggregateRow[] | undefined> {
  const compute = async (base?: LoadBase, captureBase?: (columns: string[]) => void) => {
    const overrideRows = await params.client.$queryRaw<LoadSummaryOverrideRow[]>(Prisma.sql`
      SELECT "itemKey", "overrideResourceCd"
      FROM "ProductionScheduleGrindingPlanningBoardOverride"
      WHERE "csvDashboardId" = ${dashboardId}
        AND "siteKey" = ${params.siteKey}
    `);
    return readWithoutJit(params.client, async (client) => {
      const aggregate = (columns?: string[]) => readAggregatedLoadSummary({
        base: columns, captureBase, rowPresenceCutoff: params.rowPresenceCutoff,
        client, dashboardId, siteKey: params.siteKey, overrideRows, resourceMinutes: params.resourceMinutes!,
        leaderboardMaterializedBaseWhere: params.leaderboardMaterializedBaseWhere
      });
      if (!base?.columns) return aggregate();
      await client.$executeRaw`SAVEPOINT load_base`;
      try {
        return await aggregate(base.columns);
      } catch (error) {
        await client.$executeRaw`ROLLBACK TO SAVEPOINT load_base`;
        logger.warn({ err: error, siteKey: params.siteKey }, 'Cached load base failed; recomputing the full aggregate');
        if (bases.get(scope) === base) bases.delete(scope);
      } finally {
        await client.$executeRaw`RELEASE SAVEPOINT load_base`;
      }
      return aggregate();
    });
  };
  const context = params.cache;
  if (!context) return cacheOnly ? undefined : compute();
  let caches = aggregateCaches.get(context.owner ?? params.client);
  if (!caches) {
    caches = { bases: new Map(), completed: new Map(), inFlight: new Map() };
    aggregateCaches.set(context.owner ?? params.client, caches);
  }
  const { bases, completed, inFlight } = caches;
  // Only completed entries are purged here: a late request of an older
  // generation must not evict the newer generation's in-flight aggregate.
  const now = Date.now();
  for (const [key, entry] of completed) {
    const expired = entry.completedAtMs != null && now - entry.completedAtMs > LOAD_SUMMARY_CACHE_TTL_MS;
    if (expired || (entry.siteKey === params.siteKey && entry.dashboardId === dashboardId && entry.generationToken !== context.generationToken)) {
      completed.delete(key);
    }
  }
  // The base predicate is dashboard + canonical winner membership. Membership
  // order is immaterial; normalize it so the resolver's row order cannot miss.
  const scope = JSON.stringify({
    siteKey: params.siteKey, dashboardId,
    plant: context.plant ?? 'mishima',
    scheduleSource: context.scheduleSource ?? 'both',
    baseWhere: {
      strings: params.leaderboardMaterializedBaseWhere.strings,
      values: params.leaderboardMaterializedBaseWhere.values.map((value) => Array.isArray(value) ? [...value].sort() : value)
    }
  });
  const key = JSON.stringify(context.generationToken) + scope;
  const existing = completed.get(key);
  if (existing) return context.performance.measure('loadSummaryCacheHit', () => existing.promise);
  if (cacheOnly) return;
  const running = inFlight.get(key);
  if (running) return context.performance.measure('loadSummaryCacheHit', () => running.promise).catch(() => compute());
  const generation = loadBaseGeneration(context.generationToken);
  purgeLoadBases(bases, { now, ttlMs: LOAD_SUMMARY_CACHE_TTL_MS, siteKey: params.siteKey, dashboardId, generation });
  const base = bases.get(scope);
  let captured: string[] | undefined;
  const entry: AggregateCacheEntry = {
    siteKey: params.siteKey, dashboardId, generationToken: context.generationToken,
    promise: context.performance.measure('loadSummaryCompute', async () => {
      const rows = await compute(base, base || generation === undefined ? undefined : columns => { captured = columns; });
      if (captured && generation !== undefined) storeLoadBase(bases, scope, { siteKey: params.siteKey, dashboardId, generation, columns: captured, completedAtMs: Date.now() });
      return rows;
    })
  };
  inFlight.set(key, entry);
  try {
    const rows = await entry.promise;
    if (inFlight.get(key) === entry) {
      // Reassigning machines must not renew the fixed lifetime of the source data.
      entry.completedAtMs = base?.completedAtMs ?? Date.now();
      completed.set(key, entry);
      if (completed.size > MAX_LOAD_SUMMARY_CACHE_ENTRIES) completed.delete(completed.keys().next().value!);
    }
    return rows;
  } finally {
    if (inFlight.get(key) === entry) inFlight.delete(key);
  }
}

/**
 * Reads only the columns needed to build the load summary. Winner selection is
 * owned by the caller; callers should pass the canonical materialization
 * predicate, or canonical winner ids for the isolated fallback path.
 * No full rowData, note, rank, or machine metadata is selected.
 */
async function readBaseGrindingPlanningBoardLoadSummary(
  params: ReadGrindingPlanningBoardLoadSummaryParams, cacheOnly: boolean
): Promise<GrindingPlanningBoardLoadSummary | undefined> {
  if (cacheOnly && !params.leaderboardMaterializedBaseWhere) return;
  const winnerRowIds = uniqueNonEmpty(params.winnerRowIds ?? []).sort();
  if (params.leaderboardMaterializedBaseWhere === undefined && winnerRowIds.length === 0) {
    return addPlanningTestBarLoad({ load: [], unknownRequiredMinutesCount: 0 }, params);
  }
  const dashboardId = params.dashboardId ?? PRODUCTION_SCHEDULE_DASHBOARD_ID;
  const resourceMinutes = params.resourceMinutes ?? await getGrindingPlanningBoardResourceMinutes({ siteKey: params.siteKey });
  if (params.leaderboardMaterializedBaseWhere !== undefined) {
    const rows = await readMaterializedLoadAggregates({ ...params, resourceMinutes, leaderboardMaterializedBaseWhere: params.leaderboardMaterializedBaseWhere }, dashboardId, cacheOnly);
    if (!rows) return;
    return addPlanningTestBarLoad(buildGrindingPlanningBoardLoadSummaryFromAggregates(rows, params), params);
  }
  const rows: LoadSummarySourceRow[] = [];
  const readSourceRows = async (where: Prisma.Sql) => {
    rows.push(...await params.client.$queryRaw<LoadSummarySourceRow[]>(Prisma.sql`
      SELECT
        "CsvDashboardRow"."id",
        "CsvDashboardRow"."rowData"->>'FSEIBAN' AS "fseiban",
        "CsvDashboardRow"."rowData"->>'FHINCD' AS "fhinCd",
        "CsvDashboardRow"."rowData"->>'ProductNo' AS "productNo",
        "CsvDashboardRow"."rowData"->>'FSIGENCD' AS "resourceCd",
        "ext"."loadResourceCdFromFkojunstResourceSwap" AS "resourceSwapCd",
        "CsvDashboardRow"."rowData"->>'FKOJUN' AS "processOrder",
        "CsvDashboardRow"."rowData"->>'FSIGENSHOYORYO' AS "requiredMinutesRaw",
        CASE
          WHEN ("CsvDashboardRow"."rowData"->>'FSIGENSHOYORYO') ~ '^\\s*-?\\d+(\\.\\d+)?\\s*$'
            AND (("CsvDashboardRow"."rowData"->>'FSIGENSHOYORYO'))::numeric >= 0
          THEN (("CsvDashboardRow"."rowData"->>'FSIGENSHOYORYO'))::double precision
          ELSE NULL
        END AS "requiredMinutes",
        (CASE WHEN pc."id" IS NULL THEN COALESCE("p"."isCompleted", FALSE) ELSE pc."isCompleted" END OR COALESCE("ext"."isExternallyCompleted", FALSE)) AS "isCompleted",
        ${SESSAKU_PIECE_INCLUDE_SETUP_SQL},
        op_bars.*,
        pc."id" AS "pieceId", pc."quantity" AS "pieceQuantity", ps."quantityWarning",
        "supplement"."plannedQuantity" AS "plannedQuantity",
        ${PIECE_TOTAL_QUANTITY_SQL}
      FROM "CsvDashboardRow"
      LEFT JOIN "ProductionScheduleProgress" AS "p"
        ON "p"."csvDashboardRowId" = "CsvDashboardRow"."id"
        AND "p"."csvDashboardId" = ${dashboardId}
      LEFT JOIN "ProductionScheduleExternalCompletion" AS "ext"
        ON "ext"."csvDashboardRowId" = "CsvDashboardRow"."id"
        AND "ext"."csvDashboardId" = ${dashboardId}
      LEFT JOIN "ProductionScheduleOrderSupplement" AS "supplement"
        ON "supplement"."csvDashboardRowId" = "CsvDashboardRow"."id"
        AND "supplement"."csvDashboardId" = ${dashboardId}
        AND "supplement"."productNo" = BTRIM(COALESCE("CsvDashboardRow"."rowData"->>'ProductNo', ''))
      ${SESSAKU_PIECE_LOAD_JOINS_SQL}
      ${OP_BAR_LOAD_JOINS_SQL}
      WHERE ${where}
        AND ${buildScheduleRowPresenceCondition(params.rowPresenceCutoff ?? null)}
        AND NOT (COALESCE("ext"."isExternallyCompleted", FALSE)
          OR CASE WHEN pc."id" IS NULL THEN COALESCE("p"."isCompleted", FALSE) ELSE pc."isCompleted" END)
      ORDER BY "CsvDashboardRow"."id", pc."id"
    `));
  };

  for (const ids of chunk(winnerRowIds, SOURCE_ROW_CHUNK_SIZE)) {
    const idParts = ids.map((id) => Prisma.sql`${id}`);
    await readSourceRows(Prisma.sql`
      "CsvDashboardRow"."csvDashboardId" = ${dashboardId}
      AND "CsvDashboardRow"."id"::text = ANY(ARRAY[${Prisma.join(idParts)}]::text[])
    `);
  }

  const overrideRows = await params.client.$queryRaw<LoadSummaryOverrideRow[]>(Prisma.sql`
    SELECT "itemKey", "overrideResourceCd"
    FROM "ProductionScheduleGrindingPlanningBoardOverride"
    WHERE "csvDashboardId" = ${dashboardId}
      AND "siteKey" = ${params.siteKey}
  `);
  const overrideByItemKey = new Map(overrideRows.map((row) => [row.itemKey, row.overrideResourceCd]));
  const summaryRows = rows.flatMap((row) => {
    const originalResourceCd = row.resourceCd == null ? null : normalizeProductionScheduleResourceCd(row.resourceCd);
    const loadResourceCd = row.resourceSwapCd ?? originalResourceCd;
    if (originalResourceCd == null || loadResourceCd == null || !params.isResourceInCategory(loadResourceCd, params.category)) return [];
    const item = toSummaryRow(row, overrideByItemKey, resourceMinutes, originalResourceCd);
    // A board override wins over the load-only swap, as in the SQL aggregate.
    const effectiveResourceCd = item.effectiveResourceCd !== originalResourceCd ? item.effectiveResourceCd : loadResourceCd;
    if (effectiveResourceCd && params.isResourceInPlant?.(effectiveResourceCd) === false) return [];
    return [{ ...item, originalResourceCd: loadResourceCd, effectiveResourceCd }];
  });
  return addPlanningTestBarLoad(buildGrindingPlanningBoardLoadSummary(summaryRows), params);
}

export function readGrindingPlanningBoardLoadSummary(params: ReadGrindingPlanningBoardLoadSummaryParams, cacheOnly: boolean): Promise<GrindingPlanningBoardLoadSummary | undefined>;
export function readGrindingPlanningBoardLoadSummary(params: ReadGrindingPlanningBoardLoadSummaryParams): Promise<GrindingPlanningBoardLoadSummary>;
export async function readGrindingPlanningBoardLoadSummary(params: ReadGrindingPlanningBoardLoadSummaryParams, cacheOnly = false) {
  const base = readBaseGrindingPlanningBoardLoadSummary(params, cacheOnly);
  if (cacheOnly && !(await base)) return;
  const [summary, missing] = await Promise.all([
    base,
    params.missingStandardHoursRows ?? readMissingStandardHoursBoardRows(params.client)
  ]);
  return addMissingStandardHoursLoad(summary!, missing, params);
}
