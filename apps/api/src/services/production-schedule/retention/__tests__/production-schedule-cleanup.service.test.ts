import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../constants.js';
import { requestProductionSchedulePartNameLookupRebuild } from '../../production-schedule-part-name-lookup-rebuild.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../../lib/prisma.js';
import { ProductionScheduleCleanupService } from '../production-schedule-cleanup.service.js';

vi.mock('../../production-schedule-part-name-lookup-rebuild.js', () => ({ requestProductionSchedulePartNameLookupRebuild: vi.fn() }));

vi.mock('../../../../lib/prisma.js', () => ({
  prisma: {
    $executeRaw: vi.fn(),
    csvDashboardRow: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    productionScheduleRowSeen: { findMany: vi.fn().mockResolvedValue([]) },
  },
}));

describe('production-schedule-cleanup.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('filterIncomingRowsByOneYear: basisDateが1年前threshold未満なら除外する', () => {
    const svc = new ProductionScheduleCleanupService();
    const nowUtc = new Date('2026-02-19T00:00:00.000Z');

    const recent = { data: { updatedAt: '2026/2/18 12:00' }, occurredAt: new Date('2026-02-18T00:00:00.000Z') };
    const old = { data: { updatedAt: '2025/2/18 08:00' }, occurredAt: new Date('2025-02-18T00:00:00.000Z') };

    const { kept, droppedCount, thresholdUtc } = svc.filterIncomingRowsByOneYear({
      rows: [recent, old],
      nowUtc,
    });

    expect(thresholdUtc.toISOString()).toBe('2025-02-19T00:00:00.000Z');
    expect(droppedCount).toBe(1);
    expect(kept).toEqual([recent]);
  });

  it('deleteExpiredRowsOneYear: occurredAtで候補を絞り、basisDateで最終判定して削除する', async () => {
    const svc = new ProductionScheduleCleanupService();
    const nowUtc = new Date('2026-02-19T00:00:00.000Z');

    // thresholdUtc = 2025-02-19T00:00:00Z
    // candidate1: occurredAtは古いがupdatedAtが新しい -> keep
    // candidate2: occurredAtもupdatedAtも古い -> delete
    // candidate3: 日付は古いが、最後に生産日程に載った日時が新しい -> keep
    vi.mocked(prisma.csvDashboardRow.findMany)
      .mockResolvedValueOnce([
        { id: 'a', occurredAt: new Date('2024-01-01T00:00:00.000Z'), rowData: { updatedAt: '2026/2/18 12:00' } },
        { id: 'b', occurredAt: new Date('2024-01-01T00:00:00.000Z'), rowData: { updatedAt: '2025/2/18 08:00' }, dataHash: 'hash-b' },
        { id: 'c', occurredAt: new Date('2025-01-20T00:00:00.000Z'), rowData: {}, dataHash: 'hash-c' },
      ] as never)
      .mockResolvedValueOnce([] as never);
    vi.mocked(prisma.productionScheduleRowSeen.findMany).mockResolvedValueOnce([{ dataHash: 'hash-c' }] as never);

    vi.mocked(prisma.csvDashboardRow.deleteMany).mockResolvedValue({ count: 1 } as never);

    const result = await svc.deleteExpiredRowsOneYear({
      csvDashboardId: 'dash',
      nowUtc,
      batchSize: 10,
    });

    expect(prisma.csvDashboardRow.findMany).toHaveBeenCalled();
    expect(prisma.csvDashboardRow.deleteMany).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prisma.csvDashboardRow.deleteMany).mock.calls[0]?.[0]).toEqual({
      where: { id: { in: ['b'] } },
    });
    // 期限切れの行だけを、1年前以降に載っていたかで照らす。
    expect(vi.mocked(prisma.productionScheduleRowSeen.findMany).mock.calls[0]?.[0]?.where).toEqual({
      dataHash: { in: ['hash-b', 'hash-c'] },
      lastSeenAt: { gte: new Date('2025-02-19T00:00:00.000Z') },
    });
    expect(result.deletedCount).toBe(1);
    expect(result.thresholdUtc.toISOString()).toBe('2025-02-19T00:00:00.000Z');
  });

  it('deleteExpiredRowsOneYear: occurredAt index の範囲を (occurredAt, id) のキーセットで進める', async () => {
    const svc = new ProductionScheduleCleanupService();
    const nowUtc = new Date('2026-02-19T00:00:00.000Z');
    const lastOccurredAt = new Date('2024-01-02T00:00:00.000Z');

    // 前のテストで使われずに残った mockResolvedValueOnce を捨てる
    vi.mocked(prisma.csvDashboardRow.findMany).mockReset();
    vi.mocked(prisma.csvDashboardRow.findMany)
      .mockResolvedValueOnce([
        // batchSize の下限 50 件ちょうど返し、次のバッチへ進ませる（どれも updatedAt が新しく残す行）
        ...Array.from({ length: 49 }, (_, i) => ({
          id: `z${String(i).padStart(2, '0')}`,
          occurredAt: new Date('2024-01-01T00:00:00.000Z'),
          rowData: { updatedAt: '2026/2/18 12:00' },
        })),
        { id: 'a', occurredAt: lastOccurredAt, rowData: { updatedAt: '2026/2/18 12:00' } },
      ] as never)
      .mockResolvedValueOnce([] as never);

    await svc.deleteExpiredRowsOneYear({ csvDashboardId: 'dash', nowUtc, batchSize: 50 });

    const calls = vi.mocked(prisma.csvDashboardRow.findMany).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]?.[0]).toMatchObject({
      where: { csvDashboardId: 'dash', occurredAt: { lt: new Date('2025-02-19T00:00:00.000Z') } },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    });
    expect(calls[0]?.[0]?.where).not.toHaveProperty('OR');
    expect(calls[1]?.[0]?.where).toEqual({
      csvDashboardId: 'dash',
      occurredAt: { lt: new Date('2025-02-19T00:00:00.000Z'), gte: lastOccurredAt },
      OR: [{ occurredAt: { gt: lastOccurredAt } }, { occurredAt: lastOccurredAt, id: { gt: 'a' } }],
    });
    expect(prisma.csvDashboardRow.deleteMany).not.toHaveBeenCalled();
  });

  it('deleteDuplicateLosersGlobal: $executeRawの結果を合算し、0で停止する', async () => {
    const svc = new ProductionScheduleCleanupService();
    vi.mocked(prisma.$executeRaw).mockResolvedValueOnce(3 as never).mockResolvedValueOnce(0 as never);

    const result = await svc.deleteDuplicateLosersGlobal({ csvDashboardId: 'dash', deleteBatchSize: 1000 });

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
    expect(result.deletedCount).toBe(3);
    const sql = vi.mocked(prisma.$executeRaw).mock.calls[0]?.[0] as { sql: string };
    expect(sql.sql).toContain("BTRIM(COALESCE(\"r\".\"rowData\"->>'ProductNo', ''))");
    expect(sql.sql).not.toContain("'********'");
  });

  it('keeps separate cleanup keys for unassigned orders', async () => {
    const base = { FSEIBAN: '********', FHINCD: 'P', FSIGENCD: '500', FKOJUN: '230' };
    const rows = [{ data: { ...base, ProductNo: '0003729969' } },
      { data: { ...base, ProductNo: '0004104427' } }];
    const logicalKeys = ProductionScheduleCleanupService.extractLogicalKeysFromRows({ rows });
    expect(logicalKeys).toHaveLength(2);

    vi.mocked(prisma.$executeRaw).mockResolvedValue(0 as never);
    await new ProductionScheduleCleanupService().deleteDuplicateLosersForKeys({
      csvDashboardId: 'dash', logicalKeys,
    });
    const sql = vi.mocked(prisma.$executeRaw).mock.calls[0]?.[0] as { sql: string };
    expect(sql.sql).toContain('k."ProductNo"');
    expect(sql.sql).not.toContain("'********'");
  });

  it('deleteDuplicateLosersForKeys: keysが空なら何もしない', async () => {
    const svc = new ProductionScheduleCleanupService();
    const result = await svc.deleteDuplicateLosersForKeys({ csvDashboardId: 'dash', logicalKeys: [] });

    expect(result).toEqual({ deletedCount: 0 });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('part name rebuild after production cleanup', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(prisma.productionScheduleRowSeen.findMany).mockResolvedValue([]);
  });

  it.each([0, 1])('expiration rebuilds only after actual deletions: %s', async (count) => {
    vi.mocked(prisma.csvDashboardRow.findMany).mockResolvedValueOnce([
      { id: 'old', occurredAt: new Date('2020-01-01'), rowData: {} },
    ] as never);
    vi.mocked(prisma.csvDashboardRow.deleteMany).mockResolvedValue({ count });
    await new ProductionScheduleCleanupService().deleteExpiredRowsOneYear({ csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID });
    expect(requestProductionSchedulePartNameLookupRebuild).toHaveBeenCalledTimes(count);
  });

  it.each([0, 1])('global dedup rebuilds only after actual deletions: %s', async (count) => {
    vi.mocked(prisma.$executeRaw).mockResolvedValueOnce(count).mockResolvedValue(0);
    await new ProductionScheduleCleanupService().deleteDuplicateLosersGlobal({ csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID });
    expect(requestProductionSchedulePartNameLookupRebuild).toHaveBeenCalledTimes(count);
  });
});
