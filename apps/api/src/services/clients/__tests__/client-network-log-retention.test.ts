import { beforeEach, describe, expect, it, vi } from 'vitest';

import { logger } from '../../../lib/logger.js';
import { prisma } from '../../../lib/prisma.js';
import { NETWORK_LOG_BATCH_SIZE, NETWORK_LOG_MAX_BATCHES, pruneClientNetworkLogs } from '../client-network-log-retention.js';

vi.mock('../../../lib/prisma.js', () => ({ prisma: { productionScheduleSessakuPieceAuditLog: { findMany: vi.fn(), deleteMany: vi.fn() }, clientLog: { findMany: vi.fn(), deleteMany: vi.fn() } } }));
const now = new Date('2026-10-09T00:00:00Z');
const cutoff = new Date('2026-09-09T00:00:00Z');
const categoryPredicate = { OR: [
  { context: { path: ['category'], equals: 'network_health' } },
  { context: { path: ['category'], equals: 'kiosk_net_stats' } },
  { context: { path: ['category'], equals: 'sessaku-pieces' } }
] };

describe('network ClientLog retention', () => {
  beforeEach(() => { vi.resetAllMocks(); vi.mocked(prisma.productionScheduleSessakuPieceAuditLog.findMany).mockResolvedValue([]); });

  it('selects and deletes only old target categories, repeating the predicate on deletion', async () => {
    const rows = [
      { id: 'old-network', createdAt: new Date('2026-09-08'), context: { category: 'network_health' } },
      { id: 'old-kiosk-net', createdAt: new Date('2026-09-08'), context: { category: 'kiosk_net_stats' } },
      { id: 'boundary', createdAt: cutoff, context: { category: 'network_health' } },
      { id: 'new-network', createdAt: now, context: { category: 'network_health' } },
      { id: 'old-ui', createdAt: new Date('2020-01-01'), context: { category: 'kiosk_ui_error' } },
      { id: 'old-storage', createdAt: new Date('2020-01-01'), context: { category: 'storage_health' } },
      { id: 'old-legacy', createdAt: new Date('2020-01-01'), context: null }
    ];
    const predicate = (row: typeof rows[number]) => row.createdAt < cutoff && ['network_health', 'kiosk_net_stats', 'sessaku-pieces'].includes(row.context?.category ?? '');
    vi.mocked(prisma.clientLog.findMany).mockImplementation(async (args) => {
      if (!('OR' in ((args as { where: object }).where))) return [] as never; // 365日削除の呼び出しは別テストで見る
      expect(args).toEqual({ where: { createdAt: { lt: cutoff }, ...categoryPredicate }, select: { id: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: NETWORK_LOG_BATCH_SIZE });
      return rows.filter(predicate).map(({ id }) => ({ id })) as never;
    });
    vi.mocked(prisma.clientLog.deleteMany).mockImplementation(async (args) => {
      expect(args).toEqual({ where: { createdAt: { lt: cutoff }, ...categoryPredicate, id: { in: ['old-network', 'old-kiosk-net'] } } });
      const selected = rows.filter(predicate);
      for (const row of selected) rows.splice(rows.indexOf(row), 1);
      return { count: selected.length };
    });
    expect(await pruneClientNetworkLogs(now)).toBe(2);
    expect(rows.map((row) => row.id)).toEqual(['boundary', 'new-network', 'old-ui', 'old-storage', 'old-legacy']);
  });

  it('deletes audit rows older than 30 days while preserving boundary and newer rows', async () => {
    vi.mocked(prisma.clientLog.findMany).mockResolvedValue([]);
    const rows = [
      { id: 'old-audit', createdAt: new Date(cutoff.getTime() - 1) },
      { id: 'boundary-audit', createdAt: cutoff },
      { id: 'recent-audit', createdAt: now }
    ];
    vi.mocked(prisma.productionScheduleSessakuPieceAuditLog.findMany).mockImplementation(async (args) => {
      expect(args).toEqual({ where: { createdAt: { lt: cutoff } }, select: { id: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: NETWORK_LOG_BATCH_SIZE });
      return rows.filter((row) => row.createdAt < cutoff).map(({ id }) => ({ id })) as never;
    });
    vi.mocked(prisma.productionScheduleSessakuPieceAuditLog.deleteMany).mockImplementation(async (args) => {
      expect(args).toEqual({ where: { createdAt: { lt: cutoff }, id: { in: ['old-audit'] } } });
      rows.splice(0, 1);
      return { count: 1 };
    });
    expect(await pruneClientNetworkLogs(now)).toBe(1);
    expect(rows.map((row) => row.id)).toEqual(['boundary-audit', 'recent-audit']);
  });

  it('does not delete when nothing matches', async () => {
    vi.mocked(prisma.clientLog.findMany).mockResolvedValue([]);
    expect(await pruneClientNetworkLogs(now)).toBe(0);
    expect(prisma.clientLog.deleteMany).not.toHaveBeenCalled();
  });

  it('bounds full batches and total work', async () => {
    vi.mocked(prisma.clientLog.findMany).mockResolvedValue(Array.from({ length: NETWORK_LOG_BATCH_SIZE }, (_, i) => ({ id: String(i) })) as never);
    vi.mocked(prisma.clientLog.deleteMany).mockResolvedValue({ count: NETWORK_LOG_BATCH_SIZE });
    expect(await pruneClientNetworkLogs(now)).toBe(NETWORK_LOG_BATCH_SIZE * NETWORK_LOG_MAX_BATCHES * 2);
    expect(prisma.clientLog.findMany).toHaveBeenCalledTimes(NETWORK_LOG_MAX_BATCHES * 2);
    expect(prisma.clientLog.deleteMany).toHaveBeenCalledTimes(NETWORK_LOG_MAX_BATCHES * 2);
  });

  it('stops after a short batch and propagates DB failure to the scheduler', async () => {
    vi.mocked(prisma.clientLog.findMany).mockRejectedValue(new Error('DB unavailable'));
    await expect(pruneClientNetworkLogs(now)).rejects.toThrow('DB unavailable');
    expect(prisma.clientLog.deleteMany).not.toHaveBeenCalled();
  });

  it('also deletes any ClientLog older than 365 days and sums the counts', async () => {
    const generalCutoff = new Date(now.getTime() - 365 * 86400000);
    vi.mocked(prisma.clientLog.findMany).mockImplementation(async (args) => {
      const lt = (args as { where: { createdAt: { lt: Date } } }).where.createdAt.lt;
      return (lt.getTime() === generalCutoff.getTime() ? [{ id: 'ancient' }] : []) as never;
    });
    vi.mocked(prisma.clientLog.deleteMany).mockResolvedValue({ count: 1 });
    expect(await pruneClientNetworkLogs(now)).toBe(1);
    expect(prisma.clientLog.deleteMany).toHaveBeenCalledWith({ where: { createdAt: { lt: generalCutoff }, id: { in: ['ancient'] } } });
  });

  it('warns when the batch limit is reached with a full last batch', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.mocked(prisma.clientLog.findMany).mockResolvedValue(Array.from({ length: NETWORK_LOG_BATCH_SIZE }, (_, i) => ({ id: String(i) })) as never);
    vi.mocked(prisma.clientLog.deleteMany).mockResolvedValue({ count: NETWORK_LOG_BATCH_SIZE });
    await pruneClientNetworkLogs(now);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'client_log_retention_batch_limit' }), expect.any(String));
    warn.mockRestore();
  });

  it('does not warn when the last batch is short', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.mocked(prisma.clientLog.findMany).mockResolvedValue([{ id: 'a' }] as never);
    vi.mocked(prisma.clientLog.deleteMany).mockResolvedValue({ count: 1 });
    await pruneClientNetworkLogs(now);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
