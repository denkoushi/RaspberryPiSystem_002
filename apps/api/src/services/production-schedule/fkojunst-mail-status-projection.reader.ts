import type { Prisma } from '@prisma/client';

import { forEachWithPause } from '../../lib/for-each-with-pause.js';

const READ_SIZE = 20_000;

/**
 * 今の工程状態の行を、日程の行 id ごとに読む。約9万行を一度に受け取ると、その間 API が止まるので分けて読む。
 * 書くのは共通ロックの中だけなので、呼び出し側がそのロックを持っていれば、分けて読んでも混ざらない。
 */
export async function readCurrentMailStatuses(
  tx: Prisma.TransactionClient, mailSource: { csvDashboardId: string; sourceCsvDashboardId: string }
) {
  const read = (after: string) => tx.productionScheduleFkojunstMailStatus.findMany({
    where: { ...mailSource, csvDashboardRowId: { gt: after } },
    select: {
      csvDashboardRowId: true, fsezono: true, fkojun: true, fkoteicd: true,
      statusCode: true, sourceUpdatedAt: true, hasUnparseableDate: true,
    },
    orderBy: { csvDashboardRowId: 'asc' },
    take: READ_SIZE,
  });
  const current = new Map<string, Awaited<ReturnType<typeof read>>[number]>();
  for (let after = ''; ;) {
    const rows = await read(after);
    await forEachWithPause(rows, (row) => { current.set(row.csvDashboardRowId, row); });
    if (rows.length < READ_SIZE) return current;
    after = rows[rows.length - 1].csvDashboardRowId;
  }
}
