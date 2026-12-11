import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { decryptBackupIfEncrypted } from '../storage/backup-encryption.js';
import { LocalStorageProvider } from '../storage/local-storage.provider';

describe('LocalStorageProvider path containment', () => {
  let rootDir: string;
  let baseDir: string;
  let provider: LocalStorageProvider;

  beforeEach(async () => {
    vi.stubEnv('BACKUP_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'));
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'local-storage-provider-'));
    baseDir = path.join(rootDir, 'backups');
    await fs.mkdir(baseDir, { recursive: true });
    provider = new LocalStorageProvider({ baseDir });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it('keeps nested and leading-slash paths inside the base directory', async () => {
    await provider.upload(Buffer.from('a'), 'database/2026/a.dump');
    await provider.upload(Buffer.from('b'), '/csv/b.csv');

    expect(decryptBackupIfEncrypted(Buffer.alloc(32, 7), await provider.download('database/2026/a.dump')).toString()).toBe('a');
    expect(decryptBackupIfEncrypted(Buffer.alloc(32, 7), await provider.download('/csv/b.csv')).toString()).toBe('b');
    const listed = (await provider.list('')).map((entry) => entry.path).sort();
    expect(listed).toEqual(['csv/b.csv', 'database/2026/a.dump']);
  });

  it('rejects paths that leave the base directory', async () => {
    const outside = path.join(rootDir, 'outside.txt');
    await fs.writeFile(outside, 'keep');

    await expect(provider.download('../outside.txt')).rejects.toThrow('Invalid backup path');
    await expect(provider.upload(Buffer.from('x'), '../outside.txt')).rejects.toThrow('Invalid backup path');
    await expect(provider.uploadFromFile(outside, 'a/../../outside.txt')).rejects.toThrow('Invalid backup path');
    await expect(provider.delete('../outside.txt')).rejects.toThrow('Invalid backup path');
    await expect(provider.list('..')).rejects.toThrow('Invalid backup path');

    expect(await fs.readFile(outside, 'utf8')).toBe('keep');
  });

  it('rejects a sibling directory that shares the base name prefix', async () => {
    await fs.mkdir(`${baseDir}-other`, { recursive: true });
    await expect(provider.upload(Buffer.from('x'), '../backups-other/x')).rejects.toThrow('Invalid backup path');
  });
  it('does not leave a partial file in the listing when a large-file upload fails midway', async () => {
    await provider.upload(Buffer.from('ok'), 'database/2026-12-01/ok.sql.gz');

    await expect(
      provider.uploadFromFile(path.join(rootDir, 'missing-dump.sql.gz'), 'database/2026-12-02/broken.sql.gz')
    ).rejects.toThrow();

    const listed = (await provider.list('')).map((entry) => entry.path);
    expect(listed).toEqual(['database/2026-12-01/ok.sql.gz']);
    expect(await fs.readdir(path.join(baseDir, 'database/2026-12-02')).catch(() => [])).toEqual([]);
  });

  it('does not list leftover partial files from an interrupted write', async () => {
    await fs.mkdir(path.join(baseDir, 'database/2026-12-03'), { recursive: true });
    await fs.writeFile(path.join(baseDir, 'database/2026-12-03/a.sql.gz.partial-123-abc'), 'half');

    expect(await provider.list('')).toEqual([]);
  });
});
