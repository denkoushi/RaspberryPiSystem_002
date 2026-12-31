import Fastify, { type FastifyError, type FastifyRequest, type FastifyReply } from 'fastify';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  list: vi.fn(), findFirst: vi.fn(), download: vi.fn(), restore: vi.fn(), createTarget: vi.fn(),
  load: vi.fn(), save: vi.fn(), refresh: vi.fn(), localRead: vi.fn(),
  createHistory: vi.fn(), completeHistory: vi.fn(), failHistory: vi.fn(), preBackup: vi.fn()
}));
vi.mock('dotenv', () => ({ config: vi.fn() }));

vi.mock('../../../lib/auth.js', () => ({ authorizeRoles: () => async () => {} }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: { backupHistory: { findFirst: mocks.findFirst } } }));
vi.mock('../../../services/backup/backup-config.loader.js', () => ({
  BackupConfigLoader: { load: mocks.load, save: mocks.save }
}));
vi.mock('../../../services/backup/dropbox-oauth.service.js', () => ({
  DropboxOAuthService: class { refreshAccessToken = mocks.refresh; }
}));
vi.mock('../../../services/backup/storage/dropbox-storage.provider.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../services/backup/storage/dropbox-storage.provider.js')>();
  return {
    ...actual,
    DropboxStorageProvider: class extends actual.DropboxStorageProvider {
      override list = mocks.list;
      override download = mocks.download;
    }
  };
});
vi.mock('../../../services/backup/storage/local-storage.provider.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../services/backup/storage/local-storage.provider.js')>(),
  LocalStorageProvider: class { list = mocks.localRead; download = mocks.localRead; }
}));
vi.mock('../../../services/backup/backup-target-factory.js', () => ({
  BackupTargetFactory: { createFromConfig: mocks.createTarget }
}));
vi.mock('../../../services/backup/backup-history.service.js', () => ({
  BackupHistoryService: class {
    createHistory = mocks.createHistory;
    completeHistory = mocks.completeHistory;
    failHistory = mocks.failHistory;
    getHistoryById = async () => ({});
  }
}));
vi.mock('../../../services/backup/pre-restore-backup.service.js', () => ({ runPreRestoreBackup: mocks.preBackup }));

import { initializeCsvImporters } from '../../../services/imports/index.js';
import { registerBackupRestoreRoutes } from '../restore.js';
import { registerBackupRestoreDropboxRoutes } from '../restore-dropbox.js';
import { DropboxFileNotFoundError } from '../../../services/backup/storage/dropbox-storage.provider.js';
import { encryptBackup } from '../../../services/backup/storage/backup-encryption.js';
import { ApiError } from '../../../lib/errors.js';

const key = Buffer.alloc(32, 7);
const data = Buffer.from('trusted database dump');
const hash = createHash('sha256').update(data).digest('hex');
const emptyCsvCases = [
  ['items', ''],
  ['items', 'itemCode,name\r\n\r\n'],
  ['employees', ''],
  ['employees', 'employeeCode,lastName,firstName\n']
] as const;

describe.each(['/backup/restore', '/backup/restore/from-dropbox'])('%s restore validation', (url) => {
  let app: ReturnType<typeof Fastify>;
  beforeEach(async () => {
    vi.resetAllMocks();
    vi.stubEnv('BACKUP_ENCRYPTION_KEY', key.toString('base64'));
    mocks.createHistory.mockResolvedValue('history');
    mocks.restore.mockResolvedValue({ success: true, timestamp: new Date() });
    const { BackupTargetFactory } = await vi.importActual<typeof import('../../../services/backup/backup-target-factory.js')>(
      '../../../services/backup/backup-target-factory.js'
    );
    mocks.createTarget.mockImplementation((config, kind, source) => kind === 'csv'
      ? BackupTargetFactory.createFromConfig(config, kind, source)
      : { restore: mocks.restore });
    mocks.load.mockResolvedValue({ storage: { provider: 'dropbox', options: { accessToken: 'test' } }, targets: [] });
    app = Fastify();
    app.setErrorHandler((error: FastifyError, _request: FastifyRequest, reply: FastifyReply) => {
      const status = error instanceof ApiError ? error.statusCode : 500;
      reply.status(status).send({ message: error.message });
    });
    await registerBackupRestoreRoutes(app);
    await registerBackupRestoreDropboxRoutes(app);
  });
  afterEach(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  const restore = (extra = {}) => app.inject({
    method: 'POST', url,
    payload: {
      backupPath: 'database/snapshot/db.sql.gz', preBackup: false,
      storage: { provider: 'dropbox', options: { accessToken: 'test' } }, ...extra
    }
  });

  it.each(['db.sql.gz', 'db.sql', 'db'])('uses the same database name for preview, pre-backup and restore of %s', async filename => {
    const backupPath = 'database/snapshot/' + filename;
    mocks.download.mockResolvedValue(encryptBackup(key, data));
    mocks.list.mockResolvedValue([{ path: backupPath + '.sql.gz' }, { path: backupPath }]);
    const preview = await app.inject({
      method: 'POST', url: '/backup/restore/dry-run', payload: { backupPath, storage: { provider: 'dropbox' } }
    });
    expect(preview.json()).toMatchObject({ exists: true, targetSource: 'db' });
    expect((await restore({ backupPath, preBackup: true })).statusCode).toBe(200);
    expect(mocks.download).toHaveBeenCalledExactlyOnceWith(backupPath);
    expect(mocks.preBackup).toHaveBeenCalledWith(expect.objectContaining({ targetSource: 'db' }));
    expect(mocks.createTarget).toHaveBeenCalledWith(expect.anything(), 'database', 'db');
  });

  it('rejects a database backup without a database name before selecting a target', async () => {
    expect((await restore({ backupPath: 'database/snapshot/.sql.gz' })).statusCode).toBe(400);
    expect(mocks.createTarget).not.toHaveBeenCalled();
    expect(mocks.restore).not.toHaveBeenCalled();
  });

  it('records completion in the restored database after the original history disappears', async () => {
    mocks.createHistory.mockResolvedValueOnce('before').mockResolvedValueOnce('after');
    mocks.download.mockResolvedValue(encryptBackup(key, data));
    const response = await restore();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ success: true, historyId: 'after' });
    expect(mocks.createHistory.mock.invocationCallOrder[1]).toBeGreaterThan(mocks.restore.mock.invocationCallOrder[0]);
    expect(mocks.createHistory).toHaveBeenLastCalledWith(expect.objectContaining({
      completedSummary: expect.objectContaining({ targetSource: 'db', path: 'database/snapshot/db.sql.gz' })
    }));
    expect(mocks.completeHistory).not.toHaveBeenCalled();
    expect(mocks.failHistory).not.toHaveBeenCalled();
  });

  it('distinguishes a history write failure from a failed database restore', async () => {
    mocks.download.mockResolvedValue(encryptBackup(key, data));
    mocks.createHistory.mockResolvedValueOnce('before').mockRejectedValueOnce(new Error('history unavailable'));
    const response = await restore();
    expect(response.statusCode).toBe(500);
    expect(response.json().message).toContain('データベースの復元は完了');
    expect(mocks.restore).toHaveBeenCalledOnce();
    expect(mocks.failHistory).not.toHaveBeenCalled();
  });

  it('passes authenticated plaintext to the database target, ignoring a caller hash', async () => {
    mocks.download.mockResolvedValue(encryptBackup(key, data));
    const response = await restore({ expectedHash: 'wrong' });
    expect(response.statusCode).toBe(200);
    expect(mocks.restore).toHaveBeenCalledWith(data, expect.any(Object));
    expect(mocks.findFirst).not.toHaveBeenCalled();
    expect(mocks.failHistory).not.toHaveBeenCalled();
  });

  it.each(['missing', 'tampered'])('rejects %s encryption before database restore and records FAILED', async (scenario) => {
    const encrypted = encryptBackup(key, data);
    if (scenario === 'missing') vi.stubEnv('BACKUP_ENCRYPTION_KEY', '');
    else encrypted[21] ^= 0xff;
    mocks.download.mockResolvedValue(encrypted);
    const response = await restore();
    expect(response.statusCode).toBe(400);
    expect(response.json().message).toBe('このバックアップは復元できません');
    expect(mocks.restore).not.toHaveBeenCalled();
    expect(mocks.failHistory).toHaveBeenCalledWith('history', 'このバックアップは復元できません');
  });

  it('records a failed database restore with the SQL error instead of completing history', async () => {
    mocks.download.mockResolvedValue(encryptBackup(key, data));
    const message = 'Database restore failed: ERROR: cannot drop table because other objects depend on it';
    mocks.restore.mockRejectedValue(new ApiError(500, message));
    const response = await restore();
    expect(response.statusCode).toBe(500);
    expect(response.json().message).toBe(message);
    expect(mocks.createHistory).toHaveBeenCalledOnce();
    expect(mocks.failHistory).toHaveBeenCalledWith('history', message);
    expect(mocks.completeHistory).not.toHaveBeenCalled();
  });

  it('keeps the original restore error when recording the failure also fails', async () => {
    mocks.download.mockResolvedValue(encryptBackup(key, data));
    mocks.restore.mockRejectedValue(new ApiError(500, 'restore failed'));
    mocks.failHistory.mockRejectedValue(new Error('history unavailable'));
    expect((await restore()).json().message).toBe('restore failed');
  });

  it('accepts legacy plaintext based on the current database before restore begins', async () => {
    mocks.download.mockResolvedValue(data);
    mocks.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'match' });
    mocks.restore.mockImplementation(async () => {
      expect(mocks.findFirst).toHaveBeenCalledTimes(2);
      return { success: true, timestamp: new Date() };
    });
    const response = await restore({ expectedHash: 'wrong' });
    expect(response.statusCode).toBe(200);
    expect(mocks.restore).toHaveBeenCalledWith(data, expect.any(Object));
  });

  it('passes the CSV source without its extension to the restore target', async () => {
    mocks.createTarget.mockReturnValueOnce({ restore: mocks.restore });
    mocks.download.mockResolvedValue(encryptBackup(key, data));
    const response = await restore({ backupPath: 'csv/snapshot/employees.csv' });
    expect(response.statusCode).toBe(200);
    expect(mocks.createTarget).toHaveBeenCalledWith(expect.anything(), 'csv', 'employees');
  });

  it.each(emptyCsvCases)('records FAILED for %s CSV with no data rows (%j)', async (type, csv) => {
    initializeCsvImporters();
    mocks.download.mockResolvedValue(encryptBackup(key, Buffer.from(csv)));
    // Dropboxの任意の整合性検証を外しても、CSV自体の検査で拒否する。
    const response = await restore({ backupPath: `csv/snapshot/${type}.csv`, verifyIntegrity: false });
    expect(response.statusCode).toBe(400);
    expect(response.json().message).toContain('データ行がありません');
    expect(mocks.failHistory).toHaveBeenCalledWith('history', response.json().message);
    expect(mocks.completeHistory).not.toHaveBeenCalled();
  });

  if (url === '/backup/restore') {
    it.each(emptyCsvCases)('rejects a dry-run of %s CSV with no data rows (%j)', async (type, csv) => {
      initializeCsvImporters();
      const backupPath = `csv/snapshot/${type}.csv`;
      mocks.list.mockResolvedValue([{ path: backupPath }]);
      mocks.download.mockResolvedValue(encryptBackup(key, Buffer.from(csv)));
      const response = await app.inject({
        method: 'POST', url: '/backup/restore/dry-run', payload: { backupPath, storage: { provider: 'dropbox' } },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().message).toContain('データ行がありません');
      expect(mocks.createHistory).not.toHaveBeenCalled();
    });

    it('rejects an unsupported CSV source during dry-run before downloading it', async () => {
      const backupPath = 'csv/snapshot/unknown.csv';
      mocks.list.mockResolvedValue([{ path: '/backups/' + backupPath }]);
      const response = await app.inject({
        method: 'POST', url: '/backup/restore/dry-run', payload: { backupPath, storage: { provider: 'dropbox' } },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().message).toContain('Invalid CSV source: unknown');
      expect(mocks.download).not.toHaveBeenCalled();
      expect(mocks.createHistory).not.toHaveBeenCalled();
    });

    it('checks untrimmed item codes during dry-run', async () => {
      initializeCsvImporters();
      const backupPath = 'csv/snapshot/items.csv';
      mocks.list.mockResolvedValue([{ path: '/backups/' + backupPath }]);
      mocks.download.mockResolvedValue(encryptBackup(key, Buffer.from('itemCode,name\nTO0001 ,工具\n')));
      const response = await app.inject({
        method: 'POST', url: '/backup/restore/dry-run', payload: { backupPath, storage: { provider: 'dropbox' } },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().message).toContain('管理番号');
      expect(mocks.createHistory).not.toHaveBeenCalled();
    });

    it('checks the stored employee CSV without running a restore or recording a write', async () => {
      initializeCsvImporters();
      const backupPath = 'csv/snapshot/employees.csv';
      mocks.list.mockResolvedValue([{ path: '/backups/' + backupPath }]);
      const legacy = Buffer.from('employeeCode,displayName,nfcTagUid,department,contact,status\n0001,試験一,,,,ACTIVE\n');
      mocks.download.mockResolvedValue(encryptBackup(key, legacy));
      const response = await app.inject({
        method: 'POST', url: '/backup/restore/dry-run', payload: { backupPath, storage: { provider: 'dropbox' } },
      });
      expect(response.statusCode).toBe(400);
      expect(mocks.download).toHaveBeenCalledWith('/backups/' + backupPath);
      expect(response.json().message).toMatch(/lastName.*firstName/);
      expect(mocks.restore).not.toHaveBeenCalled();
      expect(mocks.createHistory).not.toHaveBeenCalled();
    });

    it('records completion only after writing the verified file', async () => {
      const base = await fs.mkdtemp(path.join(os.tmpdir(), 'restore-file-'));
      vi.stubEnv('BACKUP_STORAGE_DIR', base);
      mocks.createTarget.mockReturnValue({});
      mocks.download.mockResolvedValue(encryptBackup(key, data));
      const output = path.join(base, 'restored', 'settings.json');
      mocks.completeHistory.mockImplementation(async () => {
        expect(await fs.readFile(output)).toEqual(data);
      });
      try {
        const response = await restore({ backupPath: 'file/snapshot/settings.json', destination: 'settings.json' });
        expect(response.statusCode).toBe(200);
        expect(mocks.completeHistory).toHaveBeenCalledOnce();
      } finally {
        await fs.rm(base, { recursive: true });
      }
    });

    it('rejects a file without a destination instead of recording a restore with no output', async () => {
      mocks.createTarget.mockReturnValue({});
      mocks.download.mockResolvedValue(encryptBackup(key, data));
      const response = await restore({ backupPath: 'file/snapshot/settings.json', preBackup: true });
      expect(response.statusCode).toBe(400);
      expect(mocks.createHistory).not.toHaveBeenCalled();
      expect(mocks.download).not.toHaveBeenCalled();
      expect(mocks.preBackup).not.toHaveBeenCalled();
      expect(mocks.completeHistory).not.toHaveBeenCalled();
    });
  }

  it('stops before writing when the pre-restore backup fails', async () => {
    mocks.download.mockResolvedValue(encryptBackup(key, data));
    mocks.preBackup.mockRejectedValue(new ApiError(500, 'pre-backup failed'));
    const response = await restore({ preBackup: true });
    expect(response.statusCode).toBe(500);
    expect(mocks.restore).not.toHaveBeenCalled();
    expect(mocks.completeHistory).not.toHaveBeenCalled();
    expect(mocks.failHistory).toHaveBeenCalledWith('history', 'pre-backup failed');
  });

  if (url.endsWith('from-dropbox')) {
    it.each([false, true])('previews the same Dropbox database as restore (original exists: %s)', async originalExists => {
      const backupPath = 'database/snapshot/db';
      const compressed = backupPath + '.sql.gz';
      const requested = '/backups/' + backupPath;
      mocks.load.mockResolvedValue({ storage: { provider: 'dropbox', options: { accessToken: 'test', basePath: '/backups' } } });
      const modifiedAt = new Date('2026-12-01T00:00:00Z');
      mocks.list.mockResolvedValue([
        { path: '/backups/' + compressed, sizeBytes: 42, modifiedAt },
        ...(originalExists ? [{ path: '/backups/' + backupPath, sizeBytes: 100, modifiedAt }] : [])
      ]);
      const preview = await app.inject({
        method: 'POST', url: '/backup/restore/dry-run', payload: { backupPath: requested, storage: { provider: 'dropbox' } }
      });
      expect(preview.json()).toMatchObject({
        backupPath: requested, normalizedBackupPath: originalExists ? backupPath : compressed,
        exists: true, targetSource: 'db', sizeBytes: originalExists ? 100 : 42, modifiedAt: modifiedAt.toISOString()
      });
      expect(mocks.download).not.toHaveBeenCalled();
      expect(mocks.createHistory).not.toHaveBeenCalled();
      if (!originalExists) mocks.download.mockRejectedValueOnce(new DropboxFileNotFoundError('missing'));
      mocks.download.mockResolvedValue(encryptBackup(key, data));
      expect((await restore({ backupPath: requested })).statusCode).toBe(200);
      expect(mocks.download).toHaveBeenLastCalledWith(originalExists ? backupPath : compressed);
    });

    it.each([
      ['db.sql.gz', '/Backups/database/snapshot/db.sql.gz'],
      ['db', '/BACKUPS/Database/Snapshot/DB.SQL.GZ'],
      ['db', 'Database/Snapshot/DB']
    ])('matches Dropbox casing for %s listed as %s', async (filename, listedPath) => {
      const backupPath = 'database/snapshot/' + filename;
      mocks.list.mockResolvedValue([
        { path: '/Backups/database/old/' + backupPath, sizeBytes: 1 },
        { path: listedPath, sizeBytes: 42 }
      ]);
      const preview = await app.inject({
        method: 'POST', url: '/backup/restore/dry-run', payload: { backupPath, storage: { provider: 'dropbox' } }
      });
      expect(preview.json()).toMatchObject({ exists: true, sizeBytes: 42, targetSource: 'db' });
    });

    it('ignores matching suffixes in nested folders under the Dropbox database directory', async () => {
      vi.stubEnv('DROPBOX_BASE_PATH', '/site/backups');
      const backupPath = 'database/snapshot/db';
      const nested = '/site/backups/database/old/' + backupPath;
      mocks.list.mockResolvedValue([{ path: nested, sizeBytes: 1 }, { path: nested + '.sql.gz', sizeBytes: 2 }]);
      const preview = () => app.inject({
        method: 'POST', url: '/backup/restore/dry-run', payload: { backupPath, storage: { provider: 'dropbox' } }
      });
      expect((await preview()).json()).toMatchObject({ exists: false, sizeBytes: null });
      mocks.list.mockResolvedValue([{ path: nested, sizeBytes: 1 }, { path: '/site/backups/' + backupPath + '.sql.gz', sizeBytes: 42 }]);
      expect((await preview()).json()).toMatchObject({ exists: true, sizeBytes: 42 });
    });

    it.each([
      ['database/snapshot/db', { provider: 'local' }],
      ['database/snapshot/db', { provider: 'dropbox', options: { accessToken: 'test' } }],
      ['database/snapshot/db.sql', { provider: 'dropbox' }],
      ['database/snapshot/db.sql.gz', { provider: 'dropbox' }],
      ['csv/snapshot/items', { provider: 'dropbox' }]
    ] as const)('does not infer a compressed backup for %s with %j', async (backupPath, storage) => {
      const list = storage.provider === 'local' ? mocks.localRead : mocks.list;
      list.mockResolvedValue([{ path: backupPath + '.sql.gz' }]);
      const preview = await app.inject({
        method: 'POST', url: '/backup/restore/dry-run', payload: { backupPath, storage }
      });
      expect(preview.json()).toMatchObject({ exists: false, sizeBytes: null });
    });

    it('only tries the compressed name when the specified extensionless backup is missing', async () => {
      const backupPath = 'database/snapshot/db';
      mocks.download.mockRejectedValueOnce(new DropboxFileNotFoundError('missing'))
        .mockResolvedValueOnce(encryptBackup(key, data));
      expect((await restore({ backupPath })).statusCode).toBe(200);
      expect(mocks.download.mock.calls).toEqual([[backupPath], [backupPath + '.sql.gz']]);
      expect(mocks.createHistory).toHaveBeenLastCalledWith(expect.objectContaining({
        completedSummary: expect.objectContaining({ path: backupPath + '.sql.gz' })
      }));
    });

    it.each(['network unavailable', 'Error: path/not_found/...'])('does not switch backups based on error text: %s', async message => {
      mocks.download.mockRejectedValueOnce(new Error(message)).mockResolvedValue(encryptBackup(key, data));
      expect((await restore({ backupPath: 'database/snapshot/db' })).statusCode).toBe(500);
      expect(mocks.download).toHaveBeenCalledExactlyOnceWith('database/snapshot/db');
      expect(mocks.restore).not.toHaveBeenCalled();
    });

    const backupPath = 'csv/snapshot/items.csv';
    const dryRun = () => app.inject({
      method: 'POST', url: '/backup/restore/dry-run',
      payload: { backupPath, targetKind: 'csv', storage: { provider: 'dropbox' } }
    });
    const refreshOptions = { refreshToken: 'refresh', appKey: 'key', appSecret: 'secret' };

    it.each([
      ['nested token', { dropbox: { accessToken: 'nested' } }],
      ['legacy token', { accessToken: 'legacy' }],
      ['refresh only', { dropbox: refreshOptions }]
    ] as const)('uses configured Dropbox for both dry-run and restore with %s', async (scenario, options) => {
      initializeCsvImporters();
      mocks.load.mockResolvedValue({ storage: { provider: 'dropbox', options }, targets: [] });
      mocks.refresh.mockResolvedValue({ accessToken: 'renewed' });
      mocks.list.mockResolvedValue([{ path: backupPath }]);
      const csv = Buffer.from('itemCode,name\nTO0001,工具\n');
      mocks.download.mockResolvedValue(encryptBackup(key, csv));
      const preview = await dryRun();
      expect(preview.statusCode).toBe(200);
      expect(preview.json().exists).toBe(true);
      expect(mocks.createHistory).not.toHaveBeenCalled();
      mocks.createTarget.mockReturnValueOnce({ restore: mocks.restore });
      const response = await app.inject({ method: 'POST', url, payload: { backupPath, targetKind: 'csv' } });
      expect(response.statusCode).toBe(200);
      expect(mocks.download).toHaveBeenCalledTimes(2);
      expect(mocks.restore).toHaveBeenCalledWith(csv, { overwrite: true });
      expect(mocks.completeHistory).toHaveBeenCalledOnce();
      expect(mocks.localRead).not.toHaveBeenCalled();
      if (scenario === 'refresh only') {
        expect(mocks.refresh).toHaveBeenCalledWith('refresh');
        expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
          storage: { provider: 'dropbox', options: { dropbox: { ...refreshOptions, accessToken: 'renewed' } } }
        }));
      }
    });

    it.each([
      ['unconfigured', { provider: 'local' }],
      ['missing credentials', { provider: 'dropbox', options: {} }],
      ['refresh failure', { provider: 'dropbox', options: { dropbox: refreshOptions } }]
    ] as const)('rejects both Dropbox routes before reading or writing when %s', async (_scenario, storage) => {
      mocks.load.mockResolvedValue({ storage, targets: [] });
      mocks.refresh.mockRejectedValue(new Error('refresh failed'));
      expect((await dryRun()).statusCode).toBe(400);
      expect((await app.inject({ method: 'POST', url, payload: { backupPath } })).statusCode).toBe(400);
      expect(mocks.list).not.toHaveBeenCalled();
      expect(mocks.download).not.toHaveBeenCalled();
      expect(mocks.localRead).not.toHaveBeenCalled();
      expect(mocks.createHistory).not.toHaveBeenCalled();
      expect(mocks.restore).not.toHaveBeenCalled();
    });

    it('saves a generic restore exclusively inside a private temporary directory', async () => {
      mocks.createTarget.mockReturnValue({});
      mocks.download.mockResolvedValue(encryptBackup(key, data));
      const mkdtemp = vi.spyOn(fs, 'mkdtemp');
      const writeFile = vi.spyOn(fs, 'writeFile');
      try {
        const response = await restore({ targetKind: 'image' });
        expect(response.statusCode).toBe(200);
        const directory = await mkdtemp.mock.results[0].value;
        const tempPath = path.join(directory, 'restored.backup');
        expect(mkdtemp).toHaveBeenCalledWith(path.join(os.tmpdir(), 'restored-'));
        expect(writeFile).toHaveBeenCalledWith(tempPath, data, { flag: 'wx', mode: 0o600 });
        expect(await fs.readFile(tempPath)).toEqual(data);
        expect((await fs.stat(directory)).mode & 0o777).toBe(0o700);
        expect((await fs.stat(tempPath)).mode & 0o777).toBe(0o600);
        expect(mocks.completeHistory).toHaveBeenCalledWith('history', expect.objectContaining({
          targetKind: 'image', sizeBytes: data.length, path: 'database/snapshot/db.sql.gz'
        }));
        expect(response.json()).toEqual({
          success: true, message: 'Backup restored successfully',
          backupPath: 'database/snapshot/db.sql.gz', originalPath: 'database/snapshot/db.sql.gz',
          timestamp: expect.any(String), historyId: 'history'
        });
        expect(mocks.restore).not.toHaveBeenCalled();
        expect(mocks.failHistory).not.toHaveBeenCalled();
      } finally {
        const directory = await mkdtemp.mock.results[0]?.value;
        vi.restoreAllMocks();
        if (directory) await fs.rm(directory, { recursive: true, force: true });
      }
    });

    it('ignores a caller-supplied size', async () => {
      mocks.download.mockResolvedValue(encryptBackup(key, data));
      const response = await restore({ expectedSize: 999 });
      expect(response.statusCode).toBe(200);
      expect(mocks.restore).toHaveBeenCalledWith(data, expect.any(Object));
    });
  }

  it('takes the pre-restore backup only after the backup is accepted', async () => {
    mocks.download.mockResolvedValue(encryptBackup(key, data));
    mocks.preBackup.mockImplementation(async () => {
      expect(mocks.download).toHaveBeenCalled();
      expect(mocks.restore).not.toHaveBeenCalled();
    });
    const response = await restore({ preBackup: true });
    expect(response.statusCode).toBe(200);
    expect(mocks.preBackup).toHaveBeenCalledTimes(1);
    expect(mocks.restore).toHaveBeenCalledWith(data, expect.any(Object));
  });

  it('does not take a pre-restore backup when the backup is rejected', async () => {
    mocks.download.mockResolvedValue(data);
    mocks.findFirst.mockResolvedValue(null);
    const response = await restore({ preBackup: true });
    expect(response.statusCode).toBe(400);
    expect(mocks.preBackup).not.toHaveBeenCalled();
    expect(mocks.restore).not.toHaveBeenCalled();
  });

  it.each(['unrecorded', 'encrypted-history'])('rejects %s plaintext even with a matching caller hash', async (scenario) => {
    mocks.download.mockResolvedValue(data);
    mocks.findFirst.mockResolvedValue(scenario === 'unrecorded' ? null : { id: 'encrypted' });
    const response = await restore({ expectedHash: hash, verifyIntegrity: false });
    expect(response.statusCode).toBe(400);
    expect(mocks.restore).not.toHaveBeenCalled();
    expect(mocks.failHistory).toHaveBeenCalled();
  });
});
