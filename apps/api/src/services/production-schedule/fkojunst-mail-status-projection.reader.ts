import type { Prisma } from '@prisma/client';

import { forEachWithPause } from '../../lib/for-each-with-pause.js';

const READ_SIZE = 20_000;

/**
 * 今の工程状態の行を、日程の行 id ごとに読む。約9万行を一度に受け取ると、その間 API が止まるので分けて読む。
 * 足す・書き換えるのは共通ロックの中だけ(呼び出し側が持つ)。日程の行の削除に連れて消えることはあるが、
 * 呼び出し側は1行ずつ見比べるだけなので、読む時点が分かれても結果は一度に読むときと変わらない。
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
