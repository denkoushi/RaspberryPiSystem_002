import { uniqueNonEmpty } from '@raspi-system/shared-types';
import { resolveSessakuPieceItemKeys, sessakuPieceIdFromItemId, type SessakuPieceLogicalKey } from '../sessaku-pieces/piece-key.js';
import { BOARD_DUE_JOINS_SQL, BOARD_MANUAL_UPDATED_AT_SQL } from '../d-schedule-minutes/board-due.sql.js';
import { buildScheduleRowPresenceCondition } from '../schedule-row-presence.service.js';
import { Prisma, type PrismaClient, type ProductionScheduleGrindingPlanningBoardOverride } from '@prisma/client';
import type { GrindingPlanningBoardCategory } from '@raspi-system/shared-types';
import { chunkLeaderboardRowIdsForHydrate } from '../leaderboard/leaderboard-display-row-scope.js';
import { getResourceCategoryPolicy, normalizeProductionScheduleResourceCd, type ResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { readResourcePlantCodes } from '../resource-master.service.js';
import { RETIRED_PLANNING_BOARD_RESOURCE_CDS } from './retired-resources.js';
import { buildPartKey, isGrindingPlanningBoardRowCompleted } from '../grinding-planning-board-projection.js';
import type { GrindingPlanningBoardProjectionRanks } from '../grinding-planning-board-projection-input.types.js';
import { buildMaxProductNoLogicalKeyPartitionExprs, buildMaxProductNoRankedRowsSql, buildMaxProductNoWinnerCondition } from '../row-resolver/index.js';
import { planningPlantScope, type PlanningBoardPlant, STRING_TRIM_CHARACTERS, decodeRowItemId, isCategoryResource, type DbClient, type RankRow, type RowDetail, type WinnerRow } from './shared.js';

export async function readWinnerRowsByIds(client: DbClient, rowIds: readonly string[]): Promise<WinnerRow[]> {
  const ids = [...new Set(rowIds)];
  if (ids.length === 0) return [];
  // Small id sets: per-row winner lookup (same rule as the materialized winner set).
  return client.$queryRaw<WinnerRow[]>(Prisma.sql`
    SELECT "CsvDashboardRow"."id", "CsvDashboardRow"."rowData", "CsvDashboardRow"."updatedAt"
    FROM "CsvDashboardRow"
    WHERE "CsvDashboardRow"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND "CsvDashboardRow"."id"::text = ANY(${ids}::text[])
      AND ${buildMaxProductNoWinnerCondition('CsvDashboardRow')}
  `);
}

/**
 * Winners among rows matching `fseibanFilter`, ranked only inside that subset.
 * Filters must keep or drop whole winner partitions so ROW_NUMBER inside each
 * kept partition stays unchanged.
 */
async function readWinnerRowsByFseibanFilter(client: DbClient, fseibanFilter: Prisma.Sql, progressOnly = false, presenceCutoff?: Date | null): Promise<WinnerRow[]> {
  const rowData = progressOnly ? Prisma.sql`jsonb_build_object('FSEIBAN', "rowData"->>'FSEIBAN', 'ProductNo', "rowData"->>'ProductNo',
    'FHINCD', "rowData"->>'FHINCD', 'FSIGENCD', "rowData"->>'FSIGENCD')` : Prisma.sql`"rowData"`;
  return client.$queryRaw<WinnerRow[]>(Prisma.sql`
    WITH "ranked" AS (${buildMaxProductNoRankedRowsSql({ csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, withRowData: true, filter: fseibanFilter })})
    SELECT "CsvDashboardRow"."id", ${rowData} AS "rowData", "updatedAt"
    FROM "ranked" AS "CsvDashboardRow"
    WHERE "rn" = 1 AND ${buildScheduleRowPresenceCondition(presenceCutoff ?? null)}
  `);
}

/**
 * Seibans that `readMachiningCompletionBySeiban` is certain to judge 'unfinished': at least one winner row in a machining
 * category, not a machine row, with neither completion and no pieces. Pieces decide their own completion, and a seiban
 * without such a row can still be unfinished, so every seiban not returned here needs the full judgment.
 */
export async function readFseibansWithOpenRow(client: PrismaClient, fseibans: readonly string[], policy: ResourceCategoryPolicy): Promise<Set<string>> {
  const values = uniqueNonEmpty(fseibans);
  if (values.length === 0) return new Set();
  // Match valueAsString().trim().toUpperCase() of the full judgment.
  const text = (column: Prisma.Sql) => Prisma.sql`UPPER(BTRIM(COALESCE(r."rowData"->>${column}, ''), ${STRING_TRIM_CHARACTERS}))`;
  const resource = text(Prisma.sql`'FSIGENCD'`);
  const rows = await client.$transaction(async (tx) => {
    await disableJit(tx);
    return tx.$queryRaw<Array<{ fseiban: string }>>(Prisma.sql`
      WITH ranked AS (${buildMaxProductNoRankedRowsSql({ csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, withRowData: true,
        filter: Prisma.sql`"r"."rowData"->>'FSEIBAN' = ANY(${values}::text[])` })})
      SELECT DISTINCT r."rowData"->>'FSEIBAN' AS fseiban FROM ranked r
      WHERE r."rn" = 1 AND ${resource} <> ''
        AND (${resource} = ANY(${policy.grindingResourceCds}::text[]) OR ${resource} <> ALL(${policy.cuttingExcludedResourceCds}::text[]))
        AND ${text(Prisma.sql`'FHINCD'`)} !~ '^(MH|SH)'
        AND NOT EXISTS (SELECT 1 FROM "ProductionScheduleProgress" p WHERE p."csvDashboardRowId" = r."id" AND p."isCompleted")
        AND NOT EXISTS (SELECT 1 FROM "ProductionScheduleExternalCompletion" x WHERE x."csvDashboardRowId" = r."id" AND x."isExternallyCompleted")
        AND NOT EXISTS (SELECT 1 FROM "ProductionScheduleSessakuPieceSet" s JOIN "ProductionScheduleSessakuPiece" pc ON pc."pieceSetId" = s."id"
          WHERE s."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
            AND s."fseiban" = COALESCE(r."rowData"->>'FSEIBAN', '') AND s."fhincd" = COALESCE(r."rowData"->>'FHINCD', '')
            AND s."fsigencd" = COALESCE(r."rowData"->>'FSIGENCD', '') AND s."fkojun" = COALESCE(r."rowData"->>'FKOJUN', '')
            AND s."productNo" = COALESCE(r."rowData"->>'ProductNo', ''))
    `);
  }, { timeout: 60_000 });
  return new Set(rows.map((row) => row.fseiban));
}

export type SessakuLaneSourceScope = {
  presenceCutoff?: Date | null;
  resourceCds: readonly string[];
  inboundKeys: readonly SessakuPieceLogicalKey[];
};

export async function readWinnerRowsByFseibans(client: DbClient, fseibans: readonly string[], laneScope?: SessakuLaneSourceScope): Promise<WinnerRow[]> {
  const values = uniqueNonEmpty(fseibans);
  if (values.length === 0) return [];
  let scope = Prisma.sql`TRUE`;
  if (laneScope) {
    const { inboundKeys } = laneScope;
    let inbound = Prisma.sql`FALSE`;
    if (inboundKeys.length) inbound = Prisma.sql`
      (${Prisma.raw(buildMaxProductNoLogicalKeyPartitionExprs('r'))}) IN (
        SELECT fseiban, fhincd, fsigencd, fkojun, BTRIM("productNo")
        FROM jsonb_to_recordset(${JSON.stringify(inboundKeys)}::jsonb)
          AS keys(fseiban text, fhincd text, fsigencd text, fkojun text, "productNo" text)
      )`;
    // Each predicate depends only on logical-key columns, so it keeps entire winner partitions.
    // Match String.trim() in the projection, including tabs and Unicode whitespace.
    scope = Prisma.sql`(UPPER(BTRIM("r"."rowData"->>'FSIGENCD', ${STRING_TRIM_CHARACTERS})) = ANY(${[...laneScope.resourceCds]}::text[])
      OR ${inbound})`;
  }
  const filter = Prisma.sql`"r"."rowData"->>'FSEIBAN' = ANY(${values}::text[]) AND ${scope}`;
  if (!laneScope?.inboundKeys.length) return readWinnerRowsByFseibanFilter(client, filter, false, laneScope?.presenceCutoff);
  // A lane read with inbound keys can push the plan cost past jit_above_cost. PostgreSQL 18 JIT then
  // compiles for minutes without checking interrupts (statement_timeout and pg_terminate_backend
  // do not stop it), so turn JIT off for this transaction only. SET LOCAL needs the same connection
  // inside a transaction; a root client gets its own short transaction.
  const read = async (tx: Prisma.TransactionClient) => {
    await disableJit(tx);
    return readWinnerRowsByFseibanFilter(tx, filter, false, laneScope.presenceCutoff);
  };
  return isRootClient(client) ? client.$transaction(read) : read(client);
}

const isRootClient = (client: DbClient): client is PrismaClient => '$connect' in client && '$transaction' in client;

/** Holds until the transaction ends, so it also covers the later long lookups of a lane save. A root client has no transaction to set. */
export async function disableJit(client: DbClient) {
  if (!isRootClient(client)) await client.$executeRaw`SET LOCAL jit = off`;
}

export async function readLaneCandidateKeys(client: DbClient, siteKey: string, resources: readonly string[], referenceIds: readonly string[]) {
  const inbound = !resources.length ? [] : await client.$queryRaw<Array<{ itemKey: string }>>(Prisma.sql`
    SELECT "itemKey" FROM "ProductionScheduleGrindingPlanningBoardOverride"
    WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND "siteKey" = ${siteKey}
      AND UPPER(BTRIM("overrideResourceCd", ${STRING_TRIM_CHARACTERS})) = ANY(${[...resources]}::text[])
  `);
  // IDs containing strings PostgreSQL cannot store are stale references, just like missing IDs.
  const isDatabaseText = (value: string) => !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value);
  const ids = [...new Set([...referenceIds.filter(isDatabaseText), ...inbound.map(({ itemKey }) => itemKey)])];
  const pieces = await resolveSessakuPieceItemKeys(client, ids.filter((id) => sessakuPieceIdFromItemId(id)), { allowMissing: true });
  const keys = [...pieces.values()];
  for (const id of ids) {
    const encoded = decodeRowItemId(id);
    if (!encoded) continue;
    const parts = JSON.parse(encoded) as string[];
    const [fseiban, fhincd, fsigencd, fkojun, productNo] = parts;
    if (productNo !== undefined && parts.every(isDatabaseText)) keys.push({ fseiban, fhincd, fsigencd, fkojun, productNo });
  }
  return keys;
}

export async function readWinnerProgressRows(client: DbClient, fseibans: readonly string[], keys: readonly SessakuPieceLogicalKey[]) {
  if (!keys.length) return [];
  // JS trim preserves the equivalence of ProductNo values in each winner partition.
  const parts = [...new Set(keys.map(({ fseiban, productNo, fhincd }) => buildPartKey(fseiban, productNo, fhincd)))].map((key) => key.split('\0'));
  return readWinnerRowsByFseibanFilter(client, Prisma.sql`
    "r"."rowData"->>'FSEIBAN' = ANY(${[...fseibans]}::text[])
    AND (BTRIM(COALESCE("r"."rowData"->>'FSEIBAN', ''), ${STRING_TRIM_CHARACTERS}), BTRIM(COALESCE("r"."rowData"->>'FHINCD', ''), ${STRING_TRIM_CHARACTERS}),
      BTRIM(COALESCE("r"."rowData"->>'ProductNo', ''), ${STRING_TRIM_CHARACTERS}))
    IN (SELECT * FROM unnest(${parts.map(([fseiban]) => fseiban)}::text[], ${parts.map(([, fhincd]) => fhincd)}::text[],
      ${parts.map(([, , productNo]) => productNo)}::text[]))
  `, true);
}

/** Matches the logical-key identity (`COALESCE(raw, '')`) exactly, unlike the trimmed FSEIBAN lookup. */
export async function readWinnerRowsByLogicalKeyFseibans(client: DbClient, fseibans: readonly string[]): Promise<WinnerRow[]> {
  const values = [...new Set(fseibans)];
  if (values.length === 0) return [];
  return readWinnerRowsByFseibanFilter(client, Prisma.sql`COALESCE("r"."rowData"->>'FSEIBAN', '') = ANY(${values}::text[])`);
}

type RowDetailChild<T> = T & { csvDashboardRowId: string };

function groupByRowId<T>(rows: ReadonlyArray<RowDetailChild<T>>): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const { csvDashboardRowId, ...value } of rows) {
    const list = grouped.get(csvDashboardRowId);
    if (list) list.push(value as T);
    else grouped.set(csvDashboardRowId, [value as T]);
  }
  return grouped;
}

/**
 * One array-bound query per table instead of 900-id chunks (each chunk re-read the wide
 * CsvDashboardRow heap twice; 14k rows took 3.3-4.2s on Pi5, this shape ~1s with identical output).
 */
export async function readRowDetails(client: DbClient, rowIds: readonly string[]): Promise<Map<string, RowDetail>> {
  const ids = [...new Set(rowIds)];
  if (ids.length === 0) return new Map();
  const [rows, notes, supplements, progress, externalCompletions] = await Promise.all([
    client.$queryRaw<Array<{ id: string; updatedAt: Date; manualUpdatedAt: Date | null; excelDueDate: Date | null; excelChangedAt: Date | null }>>`
      SELECT "CsvDashboardRow"."id", "CsvDashboardRow"."updatedAt", ${BOARD_MANUAL_UPDATED_AT_SQL} AS "manualUpdatedAt",
        "excel_due"."partsCompleteDate" AS "excelDueDate", "excel_due"."excelChangedAt" AS "excelChangedAt"
      FROM "CsvDashboardRow"
      LEFT JOIN "ProductionScheduleRowNote" AS "n" ON "n"."csvDashboardRowId" = "CsvDashboardRow"."id"
        AND "n"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      ${BOARD_DUE_JOINS_SQL}
      WHERE "CsvDashboardRow"."id" = ANY(${ids}::text[])
        AND "CsvDashboardRow"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    `,
    client.$queryRaw<Array<RowDetailChild<{ dueDate: Date | null }>>>`
      SELECT "csvDashboardRowId", "dueDate" FROM "ProductionScheduleRowNote"
      WHERE "csvDashboardRowId" = ANY(${ids}::text[]) AND "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      ORDER BY "updatedAt" DESC
    `,
    client.$queryRaw<Array<RowDetailChild<{ plannedQuantity: number | null; plannedEndDate: Date | null }>>>`
      SELECT "csvDashboardRowId", "plannedQuantity", "plannedEndDate" FROM "ProductionScheduleOrderSupplement"
      WHERE "csvDashboardRowId" = ANY(${ids}::text[]) AND "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    `,
    client.$queryRaw<Array<RowDetailChild<{ isCompleted: boolean; updatedAt: Date }>>>`
      SELECT "csvDashboardRowId", "isCompleted", "updatedAt" FROM "ProductionScheduleProgress"
      WHERE "csvDashboardRowId" = ANY(${ids}::text[])
    `,
    client.$queryRaw<Array<RowDetailChild<{ isExternallyCompleted: boolean; updatedAt: Date }>>>`
      SELECT "csvDashboardRowId", "isExternallyCompleted", "updatedAt" FROM "ProductionScheduleExternalCompletion"
      WHERE "csvDashboardRowId" = ANY(${ids}::text[])
    `
  ]);
  const notesByRow = groupByRowId(notes);
  const supplementsByRow = groupByRowId(supplements);
  const progressByRow = groupByRowId(progress);
  const externalByRow = groupByRowId(externalCompletions);
  const details = new Map<string, RowDetail>();
  for (const row of rows) {
    details.set(row.id, {
      ...row,
      rowNotes: notesByRow.get(row.id)?.slice(0, 1) ?? [],
      orderSupplements: supplementsByRow.get(row.id) ?? [],
      productionScheduleProgress: progressByRow.get(row.id)?.[0] ?? null,
      productionScheduleExternalCompletion: externalByRow.get(row.id)?.[0] ?? null
    } as RowDetail);
  }
  return details;
}

export async function readRowCompletionFlags(client: DbClient, rowIds: readonly string[]) {
  const flags = new Map<string, boolean>();
  for (const chunk of chunkLeaderboardRowIdsForHydrate(rowIds)) {
    const rows = await client.csvDashboardRow.findMany({
      where: { id: { in: chunk }, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID },
      select: { id: true, productionScheduleProgress: { select: { isCompleted: true } },
        productionScheduleExternalCompletion: { select: { isExternallyCompleted: true } } }
    });
    for (const row of rows) flags.set(row.id, isGrindingPlanningBoardRowCompleted(row));
  }
  return flags;
}

export async function readRanks(client: DbClient, rowIds: readonly string[], siteKey: string, records?: readonly RankRow[]): Promise<GrindingPlanningBoardProjectionRanks> {
  const rows: RankRow[] = records?.filter((row) => row.siteKey === siteKey || row.location === siteKey) ?? [];
  for (const chunk of records ? [] : chunkLeaderboardRowIdsForHydrate([...new Set(rowIds)])) {
    rows.push(...await client.productionScheduleOrderAssignment.findMany({
      where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, csvDashboardRowId: { in: chunk }, OR: [{ siteKey }, { location: siteKey }] },
      select: { csvDashboardRowId: true, resourceCd: true, orderNumber: true, updatedAt: true, siteKey: true, location: true }, orderBy: { updatedAt: 'desc' }
    }));
  }
  const preferred = (candidate: { location: string; updatedAt: Date }, current: { location: string; updatedAt: Date }) => {
    const candidateRank = candidate.location === siteKey ? 0 : 1;
    const currentRank = current.location === siteKey ? 0 : 1;
    return candidateRank !== currentRank ? candidateRank < currentRank : candidate.updatedAt.getTime() > current.updatedAt.getTime();
  };
  const rowMap = new Map<string, RankRow>();
  for (const row of rows) { const current = rowMap.get(row.csvDashboardRowId); if (!current || preferred(row, current)) rowMap.set(row.csvDashboardRowId, row); }
  return { rows: rowMap };
}

export const OVERRIDE_KEY_PREFIXES = ['row:', 'piece:', 'pieceops:'];

export async function readOverrides(client: DbClient, siteKey: string, itemKeys?: readonly string[]): Promise<Map<string, ProductionScheduleGrindingPlanningBoardOverride>> {
  const rows = await client.productionScheduleGrindingPlanningBoardOverride.findMany({
    where: {
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
      siteKey,
      itemKey: itemKeys == null ? undefined : { in: [...new Set(itemKeys)] },
      ...(itemKeys == null ? { OR: OVERRIDE_KEY_PREFIXES.map(startsWith => ({ itemKey: { startsWith } })) } : {})
    }
  });
  return new Map(rows.map((row) => [row.itemKey, row]));
}

export async function readMasterResourceCds(client: DbClient): Promise<Set<string>> {
  const rows = await client.productionScheduleResourceMaster.findMany({ select: { resourceCd: true } });
  return new Set(rows.map((row) => normalizeProductionScheduleResourceCd(row.resourceCd)).filter(Boolean));
}

export async function readPlanningResourceCandidates(client: DbClient, plant?: PlanningBoardPlant) {
  const { codes, sendai } = await readResourcePlantCodes(client);
  const scope = planningPlantScope(sendai, plant);
  const candidates = [...codes].filter((cd) => scope.includes(cd) && !RETIRED_PLANNING_BOARD_RESOURCE_CDS.has(cd));
  const resources = (category: GrindingPlanningBoardCategory, policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>>) =>
    candidates.filter((cd) => isCategoryResource(cd, category, policy)).sort((a, b) => a.localeCompare(b));
  return { ...scope, resources };
}
