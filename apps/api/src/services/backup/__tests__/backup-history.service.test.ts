import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BackupHistoryService } from '../backup-history.service.js';

const { createMock, updateManyMock } = vi.hoisted(() => ({
  createMock: vi.fn(), updateManyMock: vi.fn()
}));

vi.mock('../../../lib/prisma.js', () => ({
  prisma: { backupHistory: { create: createMock, updateMany: updateManyMock } }
}));

it('creates a completed database restore in one write without an intermediate processing row', async () => {
  const completedSummary = { path: 'database/snapshot/db.sql.gz', sizeBytes: 123, hash: 'hash' };
  createMock.mockResolvedValue({ id: 'after' });
  await expect(new BackupHistoryService().createHistory({
    operationType: 'RESTORE', targetKind: 'database', targetSource: 'db', completedSummary
  })).resolves.toBe('after');
  expect(createMock).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({
    status: 'COMPLETED', completedAt: expect.any(Date), summary: completedSummary,
    backupPath: completedSummary.path, sizeBytes: 123, hash: 'hash'
  }) });
});

describe('BackupHistoryService.markHistoryAsDeletedByPath', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateManyMock.mockResolvedValue({ count: 1 });
  });

  it.each([
    {
      backupPath: '/backups/csv/2026-08-22T20-10-00-000Z/employees.csv',
      candidates: ['/backups/csv/2026-08-22T20-10-00-000Z/employees.csv', 'csv/2026-08-22T20-10-00-000Z/employees.csv']
    },
    {
      backupPath: 'csv/2026-08-22T20-10-00-000Z/employees.csv',
      candidates: ['csv/2026-08-22T20-10-00-000Z/employees.csv']
    },
    {
      backupPath: '/backups/weekly/database/2026-08-22T20-10-00-000Z-weekly/borrow_return.sql.gz',
      candidates: ['/backups/weekly/database/2026-08-22T20-10-00-000Z-weekly/borrow_return.sql.gz', 'database/2026-08-22T20-10-00-000Z-weekly/borrow_return.sql.gz']
    },
    {
      backupPath: 'database/2026-08-22T20-10-00-000Z-weekly/borrow_return.sql.gz',
      candidates: ['database/2026-08-22T20-10-00-000Z-weekly/borrow_return.sql.gz']
    }
  ])('matches candidates for $backupPath', async ({ backupPath, candidates }) => {
    const result = await new BackupHistoryService().markHistoryAsDeletedByPath(backupPath);

    expect(updateManyMock).toHaveBeenCalledTimes(1);
    expect(updateManyMock).toHaveBeenCalledWith({
      where: { backupPath: { in: candidates }, fileStatus: 'EXISTS' },
      data: { fileStatus: 'DELETED' }
    });
    expect(result).toBe(1);
  });
});
