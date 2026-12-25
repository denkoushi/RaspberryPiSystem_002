import { Prisma } from '@prisma/client';

import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import {
  getResourceCategoryPolicy,
  isProductionScheduleExcludedCuttingResourceCd
} from '../policies/resource-category-policy.service.js';
import { getResourceNameMapByResourceCds } from '../resource-master.service.js';
import { resolveProgressOverviewResourceNames } from '../progress-overview-query.service.js';
import { buildProductionScheduleEffectiveCompletedSql } from '../production-schedule-effective-completion.sql.js';
import { buildLeaderboardPartFooterChipLookupKey } from './leaderboard-part-footer-chip-key.js';
import {
  collectLeaderboardFooterPartKeysFromRows,
  resolveLeaderboardFooterPreferredRowIds
} from './leaderboard-footer-part-key-collector.js';

export type LeaderboardPartFooterProcessItem = {
  rowId: string;
  resourceCd: string;
  resourceNames?: string[];
  isCompleted: boolean;
};

type FooterSqlRow = {
  rowId: string;
  fseiban: string;
  productNo: string;
  fhincd: string;
  fhinmei: string;
  fsigencd: string;
  fkojun: string;
  isCompleted: boolean;
};

export const parseProcessOrder = (value: string): number | null => {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * 順位ボード一覧行に含まれる部品キーについて、progress-overview と同契約の工程チップ配列を返す。
 * 呼び出し側は `responseProfile=leaderboard` のときのみ利用する。
 *
 * `preferredDisplayRowIds` に「装飾リクエストの全 rowId（表示スコープ）」を渡すと、
 * 重複 CsvDashboardRow が存在する場合でも DISTINCT ON winner が一覧表示と整合する（KB-375 / KB-376）。
 */
export async function buildLeaderboardFooterChipsByPartKeyForScheduleRows(params: {
  rows: ReadonlyArray<{
    id: string;
    seibanJoinKey: string | null | undefined;
    rowData: unknown;
  }>;
  locationKey: string;
  siteKey?: string;
  /** 画面表示中の一意 rowId 境界（省略時は `rows` の id から導出） */
  preferredDisplayRowIds?: readonly string[];
}): Promise<Record<string, LeaderboardPartFooterProcessItem[]> | undefined> {
  const { rows, locationKey, siteKey, preferredDisplayRowIds } = params;

  const preferredFooterRowIds = resolveLeaderboardFooterPreferredRowIds({ rows, preferredDisplayRowIds });
  const preferDisplayedRowSql =
    preferredFooterRowIds.length > 0
      ? Prisma.sql`(CASE
        WHEN "matchedRows"."id" IN (${Prisma.join(preferredFooterRowIds.map((id) => Prisma.sql`${id}`))}) THEN 1
        ELSE 0
      END) DESC,`
      : Prisma.empty;

  const { uniquePartKeysInOrder: uniquePartKeysInDisplayOrder, tripleByPartKey } =
    collectLeaderboardFooterPartKeysFromRows(rows);

  if (tripleByPartKey.size === 0) {
    return undefined;
  }

  const resourceCategoryPolicy = await getResourceCategoryPolicy({
    siteKey,
    deviceScopeKey: locationKey
  });

  const targets = uniquePartKeysInDisplayOrder.map((key) => {
    const t = tripleByPartKey.get(key);
    if (!t) {
      throw new Error('[leaderboard-footer] internal: part key missing in triple map');
    }
    return t;
  });

  const sqlRows = await readFooterProcessRows(prisma, targets, preferDisplayedRowSql);

  const resourceNameMap = await getResourceNameMapByResourceCds(sqlRows.map((r) => r.fsigencd));

  const processesByPartKey = new Map<
    string,
    Array<{ processOrder: number | null; rowId: string; resourceCd: string; resourceNames?: string[]; isCompleted: boolean }>
  >();

  for (const row of sqlRows) {
    const fseiban = row.fseiban.trim();
    const productNo = row.productNo.trim();
    const fhincd = row.fhincd.trim();
    if (!fseiban.length || !fhincd.length) continue;

    const partKey = buildLeaderboardPartFooterChipLookupKey({
      seibanJoinKey: fseiban,
      productNo,
      fhincd
    });
    if (!tripleByPartKey.has(partKey)) {
      continue;
    }

    const resourceCd = row.fsigencd.trim();
    if (!resourceCd.length) continue;
    if (isProductionScheduleExcludedCuttingResourceCd(resourceCd, resourceCategoryPolicy)) {
      continue;
    }

    const list = processesByPartKey.get(partKey) ?? [];
    list.push({
      rowId: row.rowId,
      resourceCd,
      resourceNames: resolveProgressOverviewResourceNames(resourceCd, resourceNameMap),
      processOrder: parseProcessOrder(row.fkojun),
      isCompleted: row.isCompleted
    });
    processesByPartKey.set(partKey, list);
  }

  const out: Record<string, LeaderboardPartFooterProcessItem[]> = {};
  for (const lookupKey of uniquePartKeysInDisplayOrder) {
    const procs = (processesByPartKey.get(lookupKey) ?? []).slice().sort((a, b) => {
      const ao = a.processOrder ?? Number.MAX_SAFE_INTEGER;
      const bo = b.processOrder ?? Number.MAX_SAFE_INTEGER;
      if (ao !== bo) return ao - bo;
      return a.rowId.localeCompare(b.rowId);
    });
    out[lookupKey] = procs.map(({ rowId, resourceCd, resourceNames, isCompleted }) =>
      resourceNames && resourceNames.length > 0
        ? { rowId, resourceCd, resourceNames, isCompleted }
        : { rowId, resourceCd, isCompleted }
    );
  }

  return out;
}

export function readFooterProcessRows(
  client: Prisma.TransactionClient,
  targets: ReadonlyArray<{ seibanJoinKey: string; productNo: string; fhincd: string }>,
  preferDisplayedRowSql = Prisma.empty
) {
  return client.$queryRaw<FooterSqlRow[]>(Prisma.sql`
    WITH "targetKeys" ("seibanJoinKey", "productNo", "fhincd") AS (
      VALUES ${Prisma.join(targets.map((t) => Prisma.sql`(${t.seibanJoinKey}, ${t.productNo}, ${t.fhincd})`), ',')}
    ),
    "matchedRows" AS (
      SELECT "CsvDashboardRow".*
      FROM "CsvDashboardRow"
      INNER JOIN "targetKeys"
        ON BTRIM("CsvDashboardRow"."rowData"->>'FSEIBAN') = "targetKeys"."seibanJoinKey"
        AND "targetKeys"."seibanJoinKey" <> ''
        AND COALESCE(NULLIF(BTRIM("CsvDashboardRow"."rowData"->>'ProductNo'), ''), '') = "targetKeys"."productNo"
        AND BTRIM("CsvDashboardRow"."rowData"->>'FHINCD') = "targetKeys"."fhincd"
        AND "targetKeys"."fhincd" <> ''
      WHERE "CsvDashboardRow"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
        AND "CsvDashboardRow"."supersededAt" IS NULL
    ),
    "winnerRows" AS (
      SELECT DISTINCT ON (
        COALESCE("matchedRows"."rowData"->>'FSEIBAN', ''),
        COALESCE(NULLIF(BTRIM("matchedRows"."rowData"->>'ProductNo'), ''), ''),
        COALESCE("matchedRows"."rowData"->>'FHINCD', ''),
        COALESCE("matchedRows"."rowData"->>'FSIGENCD', ''),
        COALESCE("matchedRows"."rowData"->>'FKOJUN', '')
      )
        "matchedRows".*
      FROM "matchedRows"
      ORDER BY
        COALESCE("matchedRows"."rowData"->>'FSEIBAN', '') ASC,
        COALESCE(NULLIF(BTRIM("matchedRows"."rowData"->>'ProductNo'), ''), '') ASC,
        COALESCE("matchedRows"."rowData"->>'FHINCD', '') ASC,
        COALESCE("matchedRows"."rowData"->>'FSIGENCD', '') ASC,
        COALESCE("matchedRows"."rowData"->>'FKOJUN', '') ASC,
        ${preferDisplayedRowSql}
        (CASE
          WHEN ("matchedRows"."rowData"->>'ProductNo') ~ '^[0-9]+$' THEN (("matchedRows"."rowData"->>'ProductNo'))::bigint
          ELSE -1
        END) DESC,
        "matchedRows"."createdAt" DESC,
        "matchedRows"."id" DESC
    )
    SELECT
      "winnerRows"."id" AS "rowId",
      ("winnerRows"."rowData"->>'FSEIBAN') AS "fseiban",
      COALESCE(("winnerRows"."rowData"->>'ProductNo'), '') AS "productNo",
      COALESCE(("winnerRows"."rowData"->>'FHINCD'), '') AS "fhincd",
      COALESCE(("winnerRows"."rowData"->>'FHINMEI'), '') AS "fhinmei",
      COALESCE(("winnerRows"."rowData"->>'FSIGENCD'), '') AS "fsigencd",
      COALESCE(("winnerRows"."rowData"->>'FKOJUN'), '') AS "fkojun",
      ${buildProductionScheduleEffectiveCompletedSql()} AS "isCompleted"
    FROM "winnerRows"
    LEFT JOIN "ProductionScheduleProgress" AS "p"
      ON "p"."csvDashboardRowId" = "winnerRows"."id"
      AND "p"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    LEFT JOIN "ProductionScheduleExternalCompletion" AS "ext"
      ON "ext"."csvDashboardRowId" = "winnerRows"."id"
      AND "ext"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    ORDER BY
      ("winnerRows"."rowData"->>'FSEIBAN') ASC,
      ("winnerRows"."rowData"->>'FHINCD') ASC,
      (CASE
        WHEN ("winnerRows"."rowData"->>'FKOJUN') ~ '^\\d+$' THEN (("winnerRows"."rowData"->>'FKOJUN'))::int
        ELSE NULL
      END) ASC
  `);
}
