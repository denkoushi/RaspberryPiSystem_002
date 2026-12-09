import { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '../../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as dashboardId } from '../../constants.js';
import { buildMaxProductNoWinnerCondition } from '../max-product-no-sql.js';
import { buildMaxProductNoRankedRowsSql } from '../max-product-no-winner-materialization.js';
import {
  buildMaxProductNoCountedRowCondition,
  buildMaxProductNoLogicalKeyMatchAndSql,
  buildMaxProductNoWinnerSelectionOrderBySql,
} from '../max-product-no-winner-spec.js';

class Rollback extends Error {}

type Tx = Prisma.TransactionClient;

async function inRolledBackTransaction(work: (tx: Tx) => Promise<void>): Promise<void> {
  let caught: unknown;
  await prisma
    .$transaction(
      async (tx) => {
        // The shared test database may hold rows of this dashboard from other tests.
        await tx.csvDashboardRow.deleteMany({ where: { csvDashboardId: dashboardId } });
        await work(tx);
        throw new Rollback();
      },
      { timeout: 60000 }
    )
    .catch((error: unknown) => {
      caught = error;
    });
  if (!(caught instanceof Rollback)) throw caught;
}

/** 書き換え前の条件(行ごとに先頭の1行を引く)。新しい条件と同じ集合になることを確かめる基準。 */
const legacyCorrelatedWinnerCondition = (rowAlias: string): Prisma.Sql =>
  Prisma.raw(`
    ${buildMaxProductNoCountedRowCondition(rowAlias)}
    AND "${rowAlias}"."id" = (
      SELECT "r2"."id"
      FROM "CsvDashboardRow" AS "r2"
      WHERE "r2"."csvDashboardId" = "${rowAlias}"."csvDashboardId"
        AND ${buildMaxProductNoCountedRowCondition('r2')}
        AND ${buildMaxProductNoLogicalKeyMatchAndSql('r2', rowAlias)}
      ORDER BY
        ${buildMaxProductNoWinnerSelectionOrderBySql('r2')}
      LIMIT 1
    )
  `);

const key = { FSEIBAN: 'BA1SC381', FHINCD: 'MD005279290', FSIGENCD: '200', FKOJUN: '10' };
const t = (minute: number) => new Date(Date.UTC(2026, 11, 1, 0, minute));

async function createRow(
  tx: Tx,
  id: string,
  rowData: Record<string, unknown>,
  createdAt: Date,
  supersededAt: Date | null = null
): Promise<void> {
  await tx.csvDashboardRow.create({
    data: {
      id,
      csvDashboardId: dashboardId,
      rowData: rowData as Prisma.InputJsonValue,
      occurredAt: createdAt,
      createdAt,
      dataHash: null,
      supersededAt,
    },
  });
}

async function selectIds(tx: Tx, condition: Prisma.Sql): Promise<string[]> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "r"."id" FROM "CsvDashboardRow" AS "r"
    WHERE "r"."csvDashboardId" = ${dashboardId} AND ${condition}
  `;
  return rows.map((row) => row.id).sort();
}

async function selectRankedWinnerIds(tx: Tx): Promise<string[]> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    WITH "ranked" AS (${buildMaxProductNoRankedRowsSql({ csvDashboardId: dashboardId })})
    SELECT "id" FROM "ranked" WHERE "rn" = 1
  `;
  return rows.map((row) => row.id).sort();
}

describe('見える行の条件(実 DB): 同じキーの行が重なっても、書き換え前・順位付きと同じ行を選ぶ', () => {
  beforeAll(async () => {
    await prisma.csvDashboard.upsert({
      where: { id: dashboardId },
      create: { id: dashboardId, name: 'winner-condition', columnDefinitions: [], templateConfig: {} },
      update: {},
    });
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('重なりが無ければ、印の無い全行が見える', async () => {
    await inRolledBackTransaction(async (tx) => {
      await createRow(tx, 'solo-a', { ...key, ProductNo: '0004146538' }, t(1));
      await createRow(tx, 'solo-b', { ...key, ProductNo: '0004146555' }, t(2));
      await createRow(tx, 'solo-marked', { ...key, ProductNo: '0004146560' }, t(3), t(10));

      const expected = ['solo-a', 'solo-b'];
      expect(await selectIds(tx, buildMaxProductNoWinnerCondition('r'))).toEqual(expected);
      expect(await selectIds(tx, legacyCorrelatedWinnerCondition('r'))).toEqual(expected);
      expect(await selectRankedWinnerIds(tx)).toEqual(expected);
    });
  });

  it('重なりがあれば、ProductNo の数値 → 作成日時 → id の順で先頭の1行だけが見える', async () => {
    await inRolledBackTransaction(async (tx) => {
      // 数値として読める ProductNo が、前後に空白のある同じ番号(数値扱いされない)より優先される。作成日時は古くてもよい。
      await createRow(tx, 'pn-numeric', { ...key, ProductNo: '0004146555' }, t(1));
      await createRow(tx, 'pn-spaced', { ...key, ProductNo: ' 0004146555 ' }, t(5));
      // 同じ番号なら作成日時の新しい方。
      await createRow(tx, 'created-old', { ...key, FKOJUN: '20', ProductNo: '0004146600' }, t(1));
      await createRow(tx, 'created-new', { ...key, FKOJUN: '20', ProductNo: '0004146600' }, t(2));
      // 作成日時も同じなら id の大きい方。
      await createRow(tx, 'tie-a', { ...key, FKOJUN: '30', ProductNo: '0004146700' }, t(3));
      await createRow(tx, 'tie-b', { ...key, FKOJUN: '30', ProductNo: '0004146700' }, t(3));
      // 数値でない番号どうしは作成日時で決まる。
      await createRow(tx, 'text-old', { ...key, FKOJUN: '40', ProductNo: 'ABC' }, t(1));
      await createRow(tx, 'text-new', { ...key, FKOJUN: '40', ProductNo: 'ABC' }, t(4));
      // 列が無い行と空文字の行は同じキー。
      await createRow(tx, 'missing-col', { FSEIBAN: key.FSEIBAN, FHINCD: key.FHINCD, FSIGENCD: key.FSIGENCD, ProductNo: '0004146800' }, t(1));
      await createRow(tx, 'empty-col', { ...key, FKOJUN: '', ProductNo: '0004146800' }, t(2));
      // 先頭になるはずの行に印が付いていれば、残りの中の先頭が見える。
      await createRow(tx, 'marked-best', { ...key, FKOJUN: '50', ProductNo: '0004146900' }, t(9), t(10));
      await createRow(tx, 'unmarked-rest', { ...key, FKOJUN: '50', ProductNo: '0004146900' }, t(1));

      const expected = ['created-new', 'empty-col', 'pn-numeric', 'text-new', 'tie-b', 'unmarked-rest'].sort();
      expect(await selectIds(tx, buildMaxProductNoWinnerCondition('r'))).toEqual(expected);
      expect(await selectIds(tx, legacyCorrelatedWinnerCondition('r'))).toEqual(expected);
      expect(await selectRankedWinnerIds(tx)).toEqual(expected);
    });
  });
});
