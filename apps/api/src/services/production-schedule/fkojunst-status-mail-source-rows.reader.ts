import type { Prisma, PrismaClient } from '@prisma/client';
import { Prisma as PrismaNamespace } from '@prisma/client';

import { PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID } from './constants.js';

/**
 * {@link dedupeFkojunstMailRowsByLatest} の tie-break（同一 FUPDTEDT は先勝ち）を固定する読込順。
 * Prisma orderBy 形と raw SQL 断片は同一 spec から導出し、片方だけ更新される drift を防ぐ。
 */
const FKOJUNST_STATUS_MAIL_SOURCE_ROW_ORDER_SPEC = [
  {
    prisma: { sourceIngestRun: { completedAt: 'asc' as const } },
    sql: 'ir."completedAt" ASC'
  },
  {
    prisma: { sourceIngestRunStartedAt: 'asc' as const },
    sql: 'r."sourceIngestRunStartedAt" ASC'
  },
  {
    prisma: { sourceRowOrdinal: 'asc' as const },
    sql: 'r."sourceRowOrdinal" ASC'
  },
  {
    prisma: { createdAt: 'asc' as const },
    sql: 'r."createdAt" ASC'
  },
  {
    prisma: { id: 'asc' as const },
    sql: 'r."id" ASC'
  }
] as const;

export const FKOJUNST_STATUS_MAIL_SOURCE_ROW_ORDER_BY = FKOJUNST_STATUS_MAIL_SOURCE_ROW_ORDER_SPEC.map(
  (entry) => entry.prisma
) satisfies Prisma.CsvDashboardRowOrderByWithRelationInput[];

/** raw SQL reader が使う ORDER BY 断片（順序付き）。テストで tie-break 順を固定する。 */
export const FKOJUNST_STATUS_MAIL_SOURCE_ROW_SQL_ORDER_BY = FKOJUNST_STATUS_MAIL_SOURCE_ROW_ORDER_SPEC.map(
  (entry) => entry.sql
);

export type FkojunstStatusMailSourceRow = {
  id: string;
  rowData: unknown;
  createdAt: Date;
  updatedAt?: Date | null;
  sourceRowOrdinal?: number | null;
  sourceIngestRunStartedAt?: Date | null;
  sourceIngestRunCompletedAt?: Date | null;
};

type CsvDashboardRowClient = Pick<PrismaClient, '$queryRaw'>;

// Use a literal dashboard ID so PostgreSQL can use the partial FSEZONO index in a generic plan.
const MAIL_DASHBOARD_PREDICATE = PrismaNamespace.raw(
  `r."csvDashboardId" = '${PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID}'`
);
const VISIBLE_MAIL_ROWS = PrismaNamespace.sql`
    FROM "CsvDashboardRow" r
    LEFT JOIN "CsvDashboardIngestRun" ir ON ir."id" = r."sourceIngestRunId"
    WHERE ${MAIL_DASHBOARD_PREDICATE}
      AND (
        r."sourceIngestRunId" IS NULL
        OR (ir."status" = 'COMPLETED'::"ImportStatus" AND ir."completedAt" IS NOT NULL)
      )
`;

export async function hasVisibleFkojunstStatusMailSourceRows(client: CsvDashboardRowClient): Promise<boolean> {
  const [result] = await client.$queryRaw<Array<{ present: boolean }>>(PrismaNamespace.sql`
    SELECT EXISTS (SELECT 1 ${VISIBLE_MAIL_ROWS}) AS "present"
  `);
  return result.present;
}

type FkojunstStatusMailProjectedRow = {
  id: string;
  FKOJUN: string | null;
  FKOTEICD: string | null;
  FSEZONO: string | null;
  FKOJUNST: string | null;
  FUPDTEDT: string | null;
  createdAt: Date;
  updatedAt: Date | null;
  sourceRowOrdinal: number | null;
  sourceIngestRunStartedAt: Date | null;
  sourceIngestRunCompletedAt: Date | null;
};

function buildProjectedFkojunstStatusMailRowData(row: FkojunstStatusMailProjectedRow): Record<string, string> {
  return {
    FKOJUN: row.FKOJUN ?? '',
    FKOTEICD: row.FKOTEICD ?? '',
    FSEZONO: row.FSEZONO ?? '',
    FKOJUNST: row.FKOJUNST ?? '',
    FUPDTEDT: row.FUPDTEDT ?? ''
  };
}

// ECMAScript String.trim() の WhiteSpace + LineTerminator（PostgreSQL btrim の既定は空白のみ）。
export const FKOJUNST_MAIL_PRUNE_TRIM_CHARACTERS = '\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';

function mailSourceQuery(options?: { where?: Prisma.Sql; groupByProduct?: boolean }) {
  return PrismaNamespace.sql`
    SELECT
      r."id",
      r."rowData"->>'FKOJUN' AS "FKOJUN",
      r."rowData"->>'FKOTEICD' AS "FKOTEICD",
      r."rowData"->>'FSEZONO' AS "FSEZONO",
      r."rowData"->>'FKOJUNST' AS "FKOJUNST",
      r."rowData"->>'FUPDTEDT' AS "FUPDTEDT",
      r."createdAt",
      r."updatedAt",
      r."sourceRowOrdinal",
      r."sourceIngestRunStartedAt",
      ir."completedAt" AS "sourceIngestRunCompletedAt"
    ${VISIBLE_MAIL_ROWS}
      ${options?.where ? PrismaNamespace.sql`AND (${options.where})` : PrismaNamespace.empty}
    ORDER BY ${options?.groupByProduct ? PrismaNamespace.sql`${mailProductGroup} COLLATE "C",` : PrismaNamespace.empty}
      ${PrismaNamespace.join(FKOJUNST_STATUS_MAIL_SOURCE_ROW_SQL_ORDER_BY.map((part) => PrismaNamespace.raw(part)), ', ')}
  `;
}

function sourceRows(rows: FkojunstStatusMailProjectedRow[]): FkojunstStatusMailSourceRow[] {
  return rows.map((row) => ({
    id: row.id,
    rowData: buildProjectedFkojunstStatusMailRowData(row),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    sourceRowOrdinal: row.sourceRowOrdinal,
    sourceIngestRunStartedAt: row.sourceIngestRunStartedAt,
    sourceIngestRunCompletedAt: row.sourceIngestRunCompletedAt
  }));
}

export async function fetchFkojunstStatusMailSourceRowsOrdered(
  client: CsvDashboardRowClient,
  options?: { where: Prisma.Sql }
): Promise<FkojunstStatusMailSourceRow[]> {
  return sourceRows(await client.$queryRaw<FkojunstStatusMailProjectedRow[]>(mailSourceQuery(options)));
}

// タブ連結キーが衝突する場合も同じグループにする（旧行整理と同じ末尾部分）。
const mailProductGroup = PrismaNamespace.sql`reverse(split_part(reverse(
  btrim(r."rowData"->>'FSEZONO', ${FKOJUNST_MAIL_PRUNE_TRIM_CHARACTERS})
), chr(9), 1))`;

export async function* readFkojunstMailBatches(tx: Prisma.TransactionClient, products?: string[]) {
  // 共通ロック中に読むので、既存の索引(csvDashboardId, BTRIM(FSEZONO))で足りない分だけを引く。
  const where = products ? PrismaNamespace.sql`BTRIM(r."rowData"->>'FSEZONO') = ANY(${products}::text[])` : undefined;
  await tx.$executeRaw`DECLARE mail_rows NO SCROLL CURSOR FOR ${mailSourceQuery({ where, groupByProduct: true })}`;
  for (;;) {
    const batch = await tx.$queryRaw<FkojunstStatusMailProjectedRow[]>`FETCH FORWARD 4000 FROM mail_rows`;
    if (!batch.length) break;
    yield sourceRows(batch);
  }
  await tx.$executeRaw`CLOSE mail_rows`;
}
