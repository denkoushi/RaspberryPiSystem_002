import { Prisma } from '@prisma/client';

import type { prisma as prismaSingleton } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { buildMaxProductNoWinnerCondition } from './max-product-no-sql.js';
import {
  buildMaxProductNoCountedRowCondition,
  buildMaxProductNoLogicalKeyPartitionExprs,
  buildMaxProductNoWinnerSelectionOrderBySql,
  quoteSqlIdentifierOrThrow,
} from './max-product-no-winner-spec.js';

export type PrismaClientLike = Pick<typeof prismaSingleton, '$queryRaw'>;

/**
 * 行キーごとに winner 順の番号("rn")を振った、数える行の一覧(rn = 1 が一覧に出る行)。
 * 表示用の winner 集合と、保存用の照合(grinding-planning-board/source.ts)がこれを共有する。
 * 行の別名は `"r"` に固定。`filter` は `"r"` の行キーの列だけで決まる条件にすること。区画を丸ごと残すか外せば、
 * 残った区画の番号は変わらない(行キー以外の列で絞ると、表示と保存で版がずれる)。
 */
export function buildMaxProductNoRankedRowsSql(params: {
  csvDashboardId: string;
  withRowData?: boolean;
  filter?: Prisma.Sql;
}): Prisma.Sql {
  return Prisma.sql`
    SELECT "r"."id",${params.withRowData ? Prisma.sql` "r"."rowData", "r"."updatedAt", "r"."dataHash",` : Prisma.empty}
      ROW_NUMBER() OVER (
        PARTITION BY ${Prisma.raw(buildMaxProductNoLogicalKeyPartitionExprs('r'))}
        ORDER BY ${Prisma.raw(buildMaxProductNoWinnerSelectionOrderBySql('r'))}
      ) AS "rn"
    FROM "CsvDashboardRow" AS "r"
    WHERE "r"."csvDashboardId" = ${params.csvDashboardId}
      AND ${Prisma.raw(buildMaxProductNoCountedRowCondition('r'))}
      ${params.filter ? Prisma.sql`AND (${params.filter})` : Prisma.empty}
  `;
}

/**
 * 単一 CSV ダッシュボードについて、`buildMaxProductNoWinnerCondition` と同値の winner 行 id を一覧取得する。
 *（相関サブクエリより先にウィンドウ集約へ畳んで DB 評価回数を減らす）
 */
export async function fetchMaxProductNoWinnerRowIdsForDashboard(params: {
  prisma: PrismaClientLike;
  csvDashboardId: string;
}): Promise<string[]> {
  const rows = await params.prisma.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`
      WITH ranked AS (${buildMaxProductNoRankedRowsSql({ csvDashboardId: params.csvDashboardId })})
      SELECT "id"::text FROM ranked WHERE "rn" = 1
    `
  );

  return rows.map((r) => r.id);
}

/**
 * 「外側別名の id が materialized winner 集合に含まれる」membership WHERE 断片。
 * PostgreSQL prepared statement の bind 上限を避けるため、ID 一覧は単一 `text[]` bind で渡す。
 * `winnerRowIds` が空のときは常に偽（相関 winner が存在しないダッシュボードと同義）。
 */
export function buildMaterializedMaxProductNoWinnerInCondition(
  rowAlias: string,
  winnerRowIds: readonly string[],
  options?: { useCCollation?: boolean }
): Prisma.Sql {
  if (winnerRowIds.length === 0) {
    return Prisma.sql`FALSE`;
  }
  const q = quoteSqlIdentifierOrThrow(rowAlias);
  if (options?.useCCollation) {
    return Prisma.sql`${Prisma.raw(`${q}."id"`)} COLLATE "C" = ANY(${[...winnerRowIds]}::text[])`;
  }
  return Prisma.sql`${Prisma.raw(`${q}."id"`)}::text = ANY(${[...winnerRowIds]}::text[])`;
}

/**
 * leaderboard-shell / leaderboard responseProfile で共通利用するベース WHERE。
 * （`CsvDashboardRow` に限定した dashboard + winner membership）
 */
export function buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners(
  csvDashboardId: string,
  winnerRowIds: readonly string[],
  options?: { useCCollation?: boolean }
): Prisma.Sql {
  return Prisma.sql`
    "CsvDashboardRow"."csvDashboardId" = ${csvDashboardId}
    AND ${buildMaterializedMaxProductNoWinnerInCondition('CsvDashboardRow', winnerRowIds, options)}
  `;
}

/**
 * 資源などの絞り込みを先に効かせたい hot path 用の winner WHERE。
 * 対象行ごとに winner index を引くため、候補資源が小さい単一 slot shell で使う。
 */
export function buildProductionScheduleDashboardBaseWhereWithCorrelatedMaxProductNoWinner(
  csvDashboardId: string
): Prisma.Sql {
  return Prisma.sql`
    "CsvDashboardRow"."csvDashboardId" = ${csvDashboardId}
    AND ${buildMaxProductNoWinnerCondition('CsvDashboardRow')}
  `;
}

/**
 * 順位ボード（shell / hydrate / responseProfile=leaderboard）が共有する WINNER 済み baseWhere を 1 query で確定する。
 */
export async function buildProductionScheduleLeaderboardMaterializedBaseWhere(
  prisma: PrismaClientLike
): Promise<Prisma.Sql> {
  return (await buildProductionScheduleLeaderboardMaterializedWinners(prisma)).baseWhere;
}

export type LeaderboardMaterializedWinners = {
  baseWhere: Prisma.Sql;
  winnerRowIds: ReadonlySet<string>;
};

/** Keep membership and SQL from the very same winner query. */
export async function buildProductionScheduleLeaderboardMaterializedWinners(
  prisma: PrismaClientLike
): Promise<LeaderboardMaterializedWinners> {
  const winnerRowIds = await fetchMaxProductNoWinnerRowIdsForDashboard({
    prisma,
    csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
  });
  return {
    baseWhere: buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners(
      PRODUCTION_SCHEDULE_DASHBOARD_ID,
      winnerRowIds
    ),
    winnerRowIds: new Set(winnerRowIds)
  };
}

/**
 * 同一 HTTP リクエスト内で winner materialization を複数箇所から参照するための薄い境界。
 * `precomputed` がある場合は再クエリせずそれを返す。
 */
export async function resolveLeaderboardMaterializedBaseWhere(
  prisma: PrismaClientLike,
  precomputed?: Prisma.Sql
): Promise<Prisma.Sql> {
  if (precomputed !== undefined) {
    return precomputed;
  }
  return buildProductionScheduleLeaderboardMaterializedBaseWhere(prisma);
}
