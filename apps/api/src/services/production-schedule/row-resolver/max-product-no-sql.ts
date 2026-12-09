import { Prisma } from '@prisma/client';

import {
  buildMaxProductNoCountedRowCondition,
  buildMaxProductNoLogicalKeyMatchAndSql,
  buildMaxProductNoWinnerPrecedesSql,
  quoteSqlIdentifierOrThrow,
} from './max-product-no-winner-spec.js';

/**
 * 「見える行」の条件。キー(4列 + ProductNo)ごとに1行 = 印(supersededAt)の無い全行。
 * 名前は旧仕様(ProductNo 最大だけ残す)の名残で、公開名は変えない。
 *
 * 同じキーの数える行が複数あるとき(取り込み直後で重複の片付け前など)は、winner 順で先頭の1行だけを残す。
 * `buildMaxProductNoRankedRowsSql` の rn = 1 と同じ集合になる。
 * 「より前に来る同じキーの行が無い」(NOT EXISTS)で書くのは、行ごとに先頭の1行を引く書き方
 * (`id = (SELECT ... LIMIT 1)`)だと計画が行ごとの索引引きに固定され、全行を見る問い合わせで遅いため(KB-459)。
 * NOT EXISTS なら、行が少ないときは行ごとの索引引き、多いときはハッシュでまとめて突き合わせる計画を選べる。
 */
export const buildMaxProductNoWinnerCondition = (rowAlias: string): Prisma.Sql => {
  const rowAliasQuoted = quoteSqlIdentifierOrThrow(rowAlias);
  const logicalKeyConditions = buildMaxProductNoLogicalKeyMatchAndSql('r2', rowAlias);

  // 全体を括弧で包む。`NOT ${...}` と前に置かれても、条件全体の否定になるように。
  return Prisma.raw(`(
    ${buildMaxProductNoCountedRowCondition(rowAlias)}
    AND NOT EXISTS (
      SELECT 1
      FROM "CsvDashboardRow" AS "r2"
      WHERE "r2"."csvDashboardId" = ${rowAliasQuoted}."csvDashboardId"
        AND ${buildMaxProductNoCountedRowCondition('r2')}
        AND ${logicalKeyConditions}
        AND ${buildMaxProductNoWinnerPrecedesSql('r2', rowAlias)}
    )
  )`);
};
