import type { Prisma } from '@prisma/client';

import { chunk } from '../../lib/chunk.js';
import { prisma } from '../../lib/prisma.js';

const ROWS_PER_STATEMENT = 200;
// 今までの1回の createMany には打ち切りが無かったので、正常な取り込みを落とさない長さにする。
const CREATE_TX_TIMEOUT_MS = 600_000;
const CREATE_TX_MAX_WAIT_MS = 15_000;

/** 全部の行を1つの取引で足す。分けて送り、間にほかの返事を返せるようにする。 */
export async function createCsvDashboardRows(rows: readonly Prisma.CsvDashboardRowCreateManyInput[]): Promise<void> {
  if (rows.length === 0) return;
  // 1回の createMany では全部の行が同じ日時になり、createdAt は同順位の決め手(buildDedupWinnerOrder など)に使う。
  // 分けると Prisma の now() が塊ごとにずれるので、同じ値を明示して渡す。
  const now = new Date();
  await prisma.$transaction(
    async (tx) => {
      for (const part of chunk(rows, ROWS_PER_STATEMENT)) {
        await tx.csvDashboardRow.createMany({
          data: part.map((row) => ({ ...row, createdAt: now, updatedAt: now })),
        });
      }
    },
    { timeout: CREATE_TX_TIMEOUT_MS, maxWait: CREATE_TX_MAX_WAIT_MS }
  );
}
