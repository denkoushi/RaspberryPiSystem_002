import { ItemStatus, EmployeeStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';

export type MetricsClientStatusSnapshot = {
  clientId: string;
  hostname: string;
  cpuUsage: number;
  memoryUsage: number;
  diskUsage: number;
  temperature: number | null;
  lastSeen: Date;
};

export type MetricsDbAggregates = {
  dbConnections: bigint;
  activeLoans: number;
  employeeCount: number;
  itemCount: number;
  clientStatuses: MetricsClientStatusSnapshot[];
};

/** 集約対象にする端末の最終通信からの経過上限（24 時間） */
export const ACTIVE_CLIENT_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Prisma 複数クエリのメモリキャッシュ（高頻度 scrape 向け） */
let aggregatesCache: { computedAt: number; data: MetricsDbAggregates } | null = null;

export async function resolveMetricsDbAggregates(
  ttlMs: number
): Promise<MetricsDbAggregates> {
  const now = Date.now();
  if (ttlMs > 0 && aggregatesCache && now - aggregatesCache.computedAt < ttlMs) {
    return aggregatesCache.data;
  }

  const [dbConnections, activeLoans, employeeCount, itemCount, clientStatuses] = await Promise.all([
    prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*) as count FROM pg_stat_activity WHERE datname = 'borrow_return'
    `,
    prisma.loan.count({
      where: { returnedAt: null }
    }),
    prisma.employee.count({
      where: { status: EmployeeStatus.ACTIVE }
    }),
    prisma.item.count({
      where: {
        status: {
          in: [ItemStatus.AVAILABLE, ItemStatus.IN_USE]
        }
      }
    }),
    prisma.clientStatus.findMany({
      where: { lastSeen: { gte: new Date(now - ACTIVE_CLIENT_WINDOW_MS) } },
      select: {
        clientId: true,
        hostname: true,
        cpuUsage: true,
        memoryUsage: true,
        diskUsage: true,
        temperature: true,
        lastSeen: true
      }
    })
  ]);

  const data: MetricsDbAggregates = {
    dbConnections: dbConnections[0]?.count ?? 0n,
    activeLoans,
    employeeCount,
    itemCount,
    clientStatuses
  };

  if (ttlMs > 0) {
    aggregatesCache = { computedAt: now, data };
  }

  return data;
}
