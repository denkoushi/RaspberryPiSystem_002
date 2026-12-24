import { Prisma } from '@prisma/client';
import { buildGrindingPlanningBoardRowItemId } from '../grinding-planning-board-projection.js';
import { OP_BAR_LOAD_JOINS_SQL, type LoadSummaryAggregateRow } from '../grinding-planning-board-op-bar-load.js';
import { readWithoutJit, type JitControlledClient } from '../grinding-planning-board-load-without-jit.js';
import { STRING_TRIM_CHARACTERS } from './shared.js';
import { buildScheduleRowPresenceCondition } from '../schedule-row-presence.service.js';
import { SESSAKU_PIECE_INCLUDE_SETUP_SQL, SESSAKU_PIECE_LOAD_JOINS_SQL } from '../sessaku-pieces/piece-load.sql.js';

type Text = string | null;
type Num = number | null;
type Child = [Text, Num, Num, boolean, Num, Num, Text, number[] | null];
type Parent = {
  fseiban: Text; productNo: Text; fhincd: Text; processOrder: Text; originalResourceCd: Text;
  resourceSwapCd: Text; plantCode: string; normalized: Text; seiban: string; children: Child[];
};
type Group = {
  original: Text; swap: Text; effective: Text; originalNormalized: Text; normalized: Text; plantCode: string; part: Text;
  quantity: Num; minutes: Num; setup: boolean; from: Num; to: Num; resource: Text; completed: number[] | null;
};
type Counts = Map<Group, number>;
type Item = { seiban: string; group: Group; childKey: Text };
export type LoadSource = {
  groups: Map<string, Group>;
  totals: Counts;
  bySeiban: Map<string, Counts>;
  byParent: Map<string, Item[]>;
  byChild: Map<string, Item>;
};

// The seiban of a load row, in SQL and in JS: only ASCII spaces are trimmed, as the expression index does.
export const loadSeibanSql = (fseiban: Prisma.Sql) => Prisma.sql`BTRIM(${fseiban})`;
export const trimLoadSeiban = (fseiban: string) => fseiban.replace(/^ +| +$/g, '');

function add(counts: Counts, group: Group, delta: number) {
  counts.set(group, (counts.get(group) ?? 0) + delta);
}

/**
 * A piece's denominator for splitting its row's minutes, as the board does: the row's order quantity, or for a
 * linked later-process piece set (by set or by piece) without one, the set's quantity.
 */
export const PIECE_TOTAL_QUANTITY_SQL = Prisma.sql`CASE WHEN pc."id" IS NULL THEN NULL ELSE COALESCE("supplement"."plannedQuantity",
          CASE WHEN ps."sourcePieceSetId" IS NOT NULL OR pc."sourcePieceId" IS NOT NULL THEN ps."plannedQuantity" END) END AS "pieceTotalQuantity"`;

export function loadItemsSql(params: { dashboardId: string; rowPresenceCutoff?: Date | null; leaderboardMaterializedBaseWhere: Prisma.Sql }) {
  // DISTINCT ON keeps the first sourceRowId per item (no ROW_NUMBER() underestimate). C keys keep the
  // groups (deterministic collation equality is byte equality); SUM needs no ORDER BY (GROUP BY key)
  // for equal inputs, but the full query orders SUM to avoid parallel partial sums.
  return Prisma.sql`
    WITH "baseRows" AS (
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
    )
  `;
}

export type LoadReplacement = { source: LoadSource; seibans: Set<string> };

export async function readLoadSource(client: JitControlledClient, items: Prisma.Sql, replacement?: LoadReplacement): Promise<LoadSource> {
  // Only the short variable fields cross the wire per child. Keep float8's round-trip representation.
  const parents = await readWithoutJit(client, tx => tx.$queryRaw<Parent[]>(Prisma.sql`
    ${items}
    SELECT "fseiban", "productNo", "fhincd", "processOrder", "originalResourceCd", "resourceSwapCd",
      COALESCE(${loadSeibanSql(Prisma.sql`"fseiban"`)}, '') AS seiban, UPPER(BTRIM("originalResourceCd")) AS normalized,
      UPPER(BTRIM(COALESCE("originalResourceCd", ''), ${STRING_TRIM_CHARACTERS})) AS "plantCode",
      json_agg(json_build_array("pieceId", "quantity", "requiredMinutes", "includeSetup",
        "opBarFromOpNo", "opBarToOpNo", "opBarSourceResourceCd", "completedOpNos")) AS children
    FROM "deduplicatedItems"
    GROUP BY "fseiban", "productNo", "fhincd", "processOrder", "originalResourceCd", "resourceSwapCd"
  `));
  return buildLoadSource(parents, replacement);
}

export function buildLoadSource(parents: Parent[], replacement?: LoadReplacement): LoadSource {
  const previous = replacement?.source;
  const totals = new Map(previous?.totals);
  const bySeiban = new Map(previous?.bySeiban);
  const byParent = new Map(previous?.byParent);
  const byChild = new Map(previous?.byChild);
  const groups = new Map(previous?.groups);
  if (replacement) {
    const { seibans } = replacement;
    for (const seiban of seibans) {
      for (const [group, count] of bySeiban.get(seiban) ?? []) add(totals, group, -count);
      bySeiban.delete(seiban);
    }
    for (const [key, items] of byParent) {
      if (!items.some(item => seibans.has(item.seiban))) continue;
      const kept = items.filter(item => !seibans.has(item.seiban));
      if (kept.length) byParent.set(key, kept);
      else byParent.delete(key);
    }
    for (const [key, item] of byChild) {
      if (seibans.has(item.seiban)) byChild.delete(key);
    }
  }
  for (const p of parents) {
    const parent = buildGrindingPlanningBoardRowItemId({ FSEIBAN: p.fseiban ?? '', ProductNo: p.productNo ?? '',
      FHINCD: p.fhincd ?? '', FKOJUN: p.processOrder ?? '', FSIGENCD: p.originalResourceCd ?? '' });
    let children = byParent.get(parent) ?? [];
    if (children === previous?.byParent.get(parent)) children = children.slice();
    byParent.set(parent, children);
    const counts = bySeiban.get(p.seiban) ?? new Map<Group, number>();
    bySeiban.set(p.seiban, counts);
    const prefix = JSON.stringify([p.originalResourceCd, p.resourceSwapCd, p.fhincd]);
    for (const [id, quantity, minutes, setup, from, to, resource, completed] of p.children) {
      const key = prefix + JSON.stringify([quantity, minutes, setup, from, to, resource, completed]);
      let group = groups.get(key);
      if (!group) {
        group = { original: p.originalResourceCd, swap: p.resourceSwapCd, effective: p.originalResourceCd,
          originalNormalized: p.normalized, normalized: p.normalized, plantCode: p.plantCode, part: p.fhincd, quantity, minutes, setup, from, to, resource, completed };
        groups.set(key, group);
      }
      const childKey = id == null ? null : from == null ? `piece:${id}` : `pieceops:${id}:${from}`;
      const item = { seiban: p.seiban, group, childKey };
      children.push(item);
      if (childKey) byChild.set(childKey, item);
      add(counts, group, 1);
      add(totals, group, 1);
    }
  }
  if (replacement) {
    for (const [key, group] of groups) {
      if (totals.get(group) === 0) {
        totals.delete(group);
        groups.delete(key);
      }
    }
  }
  return { groups, totals, bySeiban, byParent, byChild };
}

// Same order as the full GROUP BY result. Unicode scalar order is UTF-8 byte order.
function compare(a: Text | Num | boolean | number[], b: Text | Num | boolean | number[]): number {
  if (a === b) return 0;
  if (a == null || b == null) return a == null ? 1 : -1;
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (a[i] !== b[i]) return a[i]! - b[i]!;
    }
    return a.length - b.length;
  }
  if (typeof a === 'string' && typeof b === 'string' && /[\ud800-\udbff]/.test(a + b)) {
    return Buffer.compare(Buffer.from(a), Buffer.from(b));
  }
  return a < b ? -1 : 1;
}

function order(a: Group, b: Group) {
  return compare(a.swap, b.swap) || compare(a.original, b.original) || compare(a.effective, b.effective)
    || compare(a.part, b.part) || compare(a.quantity, b.quantity) || compare(a.minutes, b.minutes)
    || compare(a.setup, b.setup) || compare(a.from, b.from) || compare(a.to, b.to)
    || compare(a.resource, b.resource) || compare(a.completed, b.completed);
}

export async function loadAggregates(source: LoadSource, client: JitControlledClient, dashboard: string,
  site: string, excluded: Set<string>, inPlant: (code: string) => boolean) {
  const scope = Prisma.sql`FROM "ProductionScheduleGrindingPlanningBoardOverride"
    WHERE "csvDashboardId" = ${dashboard} AND "siteKey" = ${site}`;
  type Assignment = { itemKey: string; cd: string; normalized: string };
  const overrides = await client.$queryRaw<Assignment[]>(Prisma.sql`
    SELECT "itemKey", "overrideResourceCd" AS cd, UPPER(BTRIM("overrideResourceCd")) AS normalized
    ${scope} AND "overrideResourceCd" IS NOT NULL`);
  const assignments = new Map<Item, Assignment>();
  const keys: string[] = [];
  for (const row of overrides) {
    for (const item of source.byParent.get(row.itemKey) ?? []) {
      assignments.set(item, row);
      if (item.childKey) keys.push(item.childKey);
    }
  }
  if (keys.length) {
    const cleared = await client.$queryRaw<{ itemKey: string }[]>(Prisma.sql`
      SELECT "itemKey" ${scope} AND "itemKey" = ANY(${keys}::text[]) AND "overrideResourceCd" IS NULL`);
    for (const row of cleared) assignments.delete(source.byChild.get(row.itemKey)!);
  }
  for (const row of overrides) {
    const item = source.byChild.get(row.itemKey);
    if (item) assignments.set(item, row);
  }
  const counts = new Map(source.totals);
  for (const seiban of excluded) {
    for (const [group, count] of source.bySeiban.get(seiban) ?? []) add(counts, group, -count);
  }
  const moved = new Map<Group, Map<string, Group>>();
  for (const [item, row] of assignments) {
    const g = item.group;
    if (excluded.has(item.seiban) || row.cd === g.original) continue;
    const destinations = moved.get(g) ?? new Map<string, Group>();
    moved.set(g, destinations);
    const target = destinations.get(row.cd) ?? { ...g, effective: row.cd, normalized: row.normalized };
    destinations.set(row.cd, target);
    add(counts, g, -1);
    add(counts, target, 1);
  }
  const rows: LoadSummaryAggregateRow[] = [];
  for (const g of [...counts.keys()].filter(g => counts.get(g)! > 0 && inPlant(g.plantCode)).sort(order)) {
    const count = counts.get(g)!;
    let sum = g.minutes;
    if (sum != null) for (let i = 1; i < count; i++) sum += g.minutes!;
    rows.push({ originalResourceCd: g.swap ?? g.original,
      effectiveResourceCd: g.normalized === g.originalNormalized ? g.swap ?? g.effective : g.effective,
      minutesResourceCd: g.effective, fhincd: g.part, quantity: g.quantity, includeSetup: g.setup,
      opBarFromOpNo: g.from, opBarToOpNo: g.to, opBarSourceResourceCd: g.resource, completedOpNos: g.completed ?? undefined,
      itemCount: BigInt(count), unknownItemCount: sum == null ? BigInt(count) : 0n, requiredMinutesSum: sum });
  }
  return rows;
}
