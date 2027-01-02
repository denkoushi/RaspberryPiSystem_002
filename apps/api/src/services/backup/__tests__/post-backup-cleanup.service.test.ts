import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  createFromTargetMock,
  listBackupsMock,
  deleteBackupMock,
  markHistoryAsDeletedByPathMock,
  markExcessHistoryAsDeletedMock,
  listBackupPathOwnersMock,
} = vi.hoisted(() => ({
  createFromTargetMock: vi.fn(),
  listBackupsMock: vi.fn(),
  deleteBackupMock: vi.fn(),
  markHistoryAsDeletedByPathMock: vi.fn(),
  markExcessHistoryAsDeletedMock: vi.fn(),
  listBackupPathOwnersMock: vi.fn(),
}));

vi.mock('../storage-provider-factory.js', () => ({
  StorageProviderFactory: {
    createFromTarget: createFromTargetMock,
  },
}));

vi.mock('../backup.service.js', () => ({
  BackupService: vi.fn().mockImplementation(function () {
    return {
      listBackups: listBackupsMock,
      deleteBackup: deleteBackupMock,
    };
  }),
}));

vi.mock('../backup-history.service.js', () => ({
  BackupHistoryService: vi.fn().mockImplementation(function () {
    return {
      markHistoryAsDeletedByPath: markHistoryAsDeletedByPathMock,
      markExcessHistoryAsDeleted: markExcessHistoryAsDeletedMock,
      listBackupPathOwners: listBackupPathOwnersMock,
    };
  }),
}));

import { cleanupBackupsAfterManualExecution } from '../post-backup-cleanup.service.js';

describe('cleanupBackupsAfterManualExecution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createFromTargetMock.mockResolvedValue({
      provider: 'dropbox',
      storageProvider: {
        upload: vi.fn(),
        download: vi.fn(),
        delete: vi.fn(),
        list: vi.fn(),
      },
    });
    markHistoryAsDeletedByPathMock.mockResolvedValue(1);
    markExcessHistoryAsDeletedMock.mockResolvedValue(1);
    listBackupPathOwnersMock.mockResolvedValue([]);
  });

  it('returns immediately when targetConfig is missing', async () => {
    await cleanupBackupsAfterManualExecution({
      config: { storage: { provider: 'local', options: {} }, retention: { maxBackups: 3 } } as any,
      targetKind: 'csv',
      targetSource: 'employees',
      protocol: 'https:',
      host: 'example.local',
      resolvedProviders: [{ provider: 'local' } as any],
      results: [{ provider: 'local', success: true }],
      onTokenUpdate: vi.fn(),
    });

    expect(createFromTargetMock).not.toHaveBeenCalled();
    expect(listBackupsMock).not.toHaveBeenCalled();
  });

  it('deletes old backups for matching database source and marks histories', async () => {
    listBackupsMock.mockResolvedValue([
      { path: 'database/2024-01-01/borrow_return.sql.gz', modifiedAt: new Date('2024-01-01T00:00:00Z') },
      { path: 'database/2024-02-01/borrow_return.sql', modifiedAt: new Date('2024-02-01T00:00:00Z') },
      { path: 'database/2024-03-01/other_db.sql.gz', modifiedAt: new Date('2024-03-01T00:00:00Z') },
    ]);

    await cleanupBackupsAfterManualExecution({
      config: { storage: { provider: 'local', options: {} }, retention: { maxBackups: 1 } } as any,
      targetConfig: {
        kind: 'database',
        source: 'postgres://localhost/borrow_return',
        retention: { maxBackups: 1 },
      } as any,
      targetKind: 'database',
      targetSource: 'postgres://localhost/borrow_return',
      protocol: 'https:',
      host: 'example.local',
      resolvedProviders: [{ provider: 'dropbox' } as any, { provider: 'local' } as any],
      results: [
        { provider: 'dropbox', success: true, path: 'database/2024-02-01/borrow_return.sql' },
        { provider: 'local', success: false, error: 'failed' },
      ],
      onTokenUpdate: vi.fn(),
    });

    expect(createFromTargetMock).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        kind: 'database',
        storage: expect.objectContaining({
          provider: expect.objectContaining({ provider: 'dropbox' }),
        }),
      }),
      'https:',
      'example.local',
      expect.any(Function)
    );
    expect(listBackupsMock).toHaveBeenCalledWith({ prefix: 'database' });
    expect(deleteBackupMock).toHaveBeenCalledTimes(1);
    expect(deleteBackupMock).toHaveBeenCalledWith('database/2024-01-01/borrow_return.sql.gz');
    expect(markHistoryAsDeletedByPathMock).toHaveBeenCalledWith('database/2024-01-01/borrow_return.sql.gz');
    expect(markExcessHistoryAsDeletedMock).toHaveBeenCalledWith({
      targetKind: 'database',
      targetSource: 'postgres://localhost/borrow_return',
      maxCount: 1,
    });
  });

  it.each([
    {
      targetKind: 'directory' as const,
      targetSource: '/app/storage/pdfs',
      matchingPath: '/backups/directory/2026-07-01T00-00-00-000Z/pdfs',
      latestPath: '/backups/directory/2026-07-02T00-00-00-000Z/pdfs',
      unrelatedPath: '/backups/directory/2026-07-01T00-00-00-000Z/other-directory',
    },
    {
      targetKind: 'file' as const,
      targetSource: '/app/config/backup.json',
      matchingPath: '/backups/file/2026-07-01T00-00-00-000Z/backup.json',
      latestPath: '/backups/file/2026-07-02T00-00-00-000Z/backup.json',
      unrelatedPath: '/backups/file/2026-07-01T00-00-00-000Z/other.json',
    },
  ])('deletes old $targetKind backups when target source is an absolute path', async ({
    targetKind,
    targetSource,
    matchingPath,
    latestPath,
    unrelatedPath,
  }) => {
    listBackupsMock.mockResolvedValue([
      { path: matchingPath, modifiedAt: new Date('2026-07-01T00:00:00Z') },
      { path: latestPath, modifiedAt: new Date('2026-07-02T00:00:00Z') },
      { path: unrelatedPath, modifiedAt: new Date('2026-07-01T00:00:00Z') },
    ]);

    await cleanupBackupsAfterManualExecution({
      config: { storage: { provider: 'dropbox', options: {} }, targets: [] } as any,
      targetConfig: {
        kind: targetKind,
        source: targetSource,
        retention: { maxBackups: 1 },
      } as any,
      targetKind,
      targetSource,
      protocol: 'https:',
      host: 'example.local',
      resolvedProviders: ['dropbox'],
      results: [{ provider: 'dropbox', success: true, path: latestPath }],
      onTokenUpdate: vi.fn(),
    });

    expect(listBackupsMock).toHaveBeenCalledWith({ prefix: targetKind });
    expect(deleteBackupMock).toHaveBeenCalledTimes(1);
    expect(deleteBackupMock).toHaveBeenCalledWith(matchingPath);
    expect(deleteBackupMock).not.toHaveBeenCalledWith(unrelatedPath);
  });

  it('matches csv backups with .csv suffix', async () => {
    listBackupsMock.mockResolvedValue([
      { path: '/backups/csv/2026-01-01/employees.csv', modifiedAt: new Date('2026-01-01T00:00:00Z') },
      { path: '/backups/csv/2026-01-02/employees.csv', modifiedAt: new Date('2026-01-02T00:00:00Z') },
    ]);

    await cleanupBackupsAfterManualExecution({
      config: { storage: { provider: 'dropbox', options: {} }, targets: [] } as any,
      targetConfig: { kind: 'csv', source: 'employees', retention: { maxBackups: 1 } } as any,
      targetKind: 'csv',
      targetSource: 'employees',
      protocol: 'https:',
      host: 'example.local',
      resolvedProviders: ['dropbox'],
      results: [{ provider: 'dropbox', success: true, path: '/backups/csv/2026-01-02/employees.csv' }],
      onTokenUpdate: vi.fn(),
    });

    expect(deleteBackupMock).toHaveBeenCalledTimes(1);
    expect(deleteBackupMock).toHaveBeenCalledWith('/backups/csv/2026-01-01/employees.csv');
  });

  describe('targets whose files have the same name', () => {
    const first = '/app/a/settings.json';
    const second = '/app/b/settings.json';
    const stored = (day: number) => `/backups/file/2026-07-0${day}T00-00-00-000Z/settings.json`;
    const owner = (source: string, day: number) => ({
      targetSource: source,
      backupPath: `file/2026-07-0${day}T00-00-00-000Z/settings.json`,
    });
    const run = async (targets: string[], days: number[]) => {
      listBackupsMock.mockResolvedValue(
        days.map((day) => ({ path: stored(day), modifiedAt: new Date(`2026-07-0${day}T00:00:00Z`) }))
      );
      await cleanupBackupsAfterManualExecution({
        config: {
          storage: { provider: 'dropbox', options: {} },
          targets: targets.map((source) => ({ kind: 'file', source })),
        } as any,
        targetConfig: { kind: 'file', source: first, retention: { maxBackups: 1 } } as any,
        targetKind: 'file',
        targetSource: first,
        protocol: 'https:',
        host: 'example.local',
        resolvedProviders: ['dropbox'],
        results: [{ provider: 'dropbox', success: true }],
        onTokenUpdate: vi.fn(),
      });
      return deleteBackupMock.mock.calls.map(([path]) => path);
    };

    it('deletes only the backups recorded for this target', async () => {
      listBackupPathOwnersMock.mockResolvedValue([owner(first, 1), owner(second, 2), owner(first, 3)]);
      expect(await run([first, second], [1, 2, 3])).toEqual([stored(1)]);
    });

    it('keeps backups without a record while another target has the same name', async () => {
      listBackupPathOwnersMock.mockResolvedValue([owner(first, 3), owner(first, 4)]);
      expect(await run([first, second], [1, 3, 4])).toEqual([stored(3)]);
    });

    it('keeps backups without a record when a removed target had the same name', async () => {
      listBackupPathOwnersMock.mockResolvedValue([owner(second, 2), owner(first, 3)]);
      expect(await run([first], [1, 2, 3])).toEqual([]);
    });

    it('deletes backups without a record when no other target has the same name', async () => {
      expect(await run([first], [1, 2])).toEqual([stored(1)]);
    });

    it('deletes nothing when the records cannot be read', async () => {
      listBackupPathOwnersMock.mockRejectedValue(new Error('db down'));
      expect(await run([first], [1, 2])).toEqual([]);
    });
  });
});
