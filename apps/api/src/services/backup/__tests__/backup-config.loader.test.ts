import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { BackupConfigSchema } from '../backup-config';
import { BackupConfigLoader } from '../backup-config.loader';
import { getRecommendedBackupTargetCatalog } from '../backup-recommended-targets.catalog';

const tmpDir = () => path.join(os.tmpdir(), `backup-config-loader-test-${Date.now()}-${Math.random().toString(16).slice(2)}`);

describe('BackupConfigLoader.save legacy keys cleanup', () => {
  let workDir: string;
  let configPath: string;

  afterEach(async () => {
    delete process.env.BACKUP_CONFIG_PATH;
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  });

  it('should prune legacy Dropbox keys when options.dropbox has values (prefer new structure)', async () => {
    workDir = tmpDir();
    configPath = path.join(workDir, 'backup.json');
    await fs.mkdir(workDir, { recursive: true });
    // テスト実行コマンドでBACKUP_CONFIG_PATHが設定されている場合があるため、ここで確実に上書きする
    process.env.BACKUP_CONFIG_PATH = configPath;
    BackupConfigLoader.setConfigPath(configPath);

    await BackupConfigLoader.save({
      storage: {
        provider: 'dropbox',
        options: {
          basePath: '/unit-test',
          dropbox: {
            accessToken: 'NEW_DROPBOX_ACCESS',
            refreshToken: 'NEW_DROPBOX_REFRESH',
            appKey: 'NEW_APP_KEY',
            appSecret: 'NEW_APP_SECRET'
          },
          // legacy (conflicting)
          accessToken: 'OLD_DROPBOX_ACCESS',
          refreshToken: 'OLD_DROPBOX_REFRESH',
          appKey: 'OLD_APP_KEY',
          appSecret: 'OLD_APP_SECRET'
        }
      },
      targets: [
        { kind: 'file', source: '/tmp/source.txt', schedule: '0 4 * * *', enabled: true }
      ]
    });

    const saved = JSON.parse(await fs.readFile(configPath, 'utf-8'));
    expect(saved.storage.options.dropbox.accessToken).toBe('NEW_DROPBOX_ACCESS');
    expect(saved.storage.options.dropbox.refreshToken).toBe('NEW_DROPBOX_REFRESH');

    // legacy keys removed
    expect(saved.storage.options.accessToken).toBeUndefined();
    expect(saved.storage.options.refreshToken).toBeUndefined();
    expect(saved.storage.options.appKey).toBeUndefined();
    expect(saved.storage.options.appSecret).toBeUndefined();
  });

  it('should not prune legacy Dropbox accessToken when options.dropbox.accessToken is missing', async () => {
    workDir = tmpDir();
    configPath = path.join(workDir, 'backup.json');
    await fs.mkdir(workDir, { recursive: true });
    process.env.BACKUP_CONFIG_PATH = configPath;
    BackupConfigLoader.setConfigPath(configPath);

    await BackupConfigLoader.save({
      storage: {
        provider: 'dropbox',
        options: {
          dropbox: {
            // accessToken intentionally missing
            appKey: 'NEW_APP_KEY'
          },
          // legacy should be kept as a backward-compat safety net
          accessToken: 'OLD_DROPBOX_ACCESS',
          appKey: 'OLD_APP_KEY'
        }
      },
      targets: [
        { kind: 'file', source: '/tmp/source.txt', schedule: '0 4 * * *', enabled: true }
      ]
    });

    const saved = JSON.parse(await fs.readFile(configPath, 'utf-8'));
    expect(saved.storage.options.dropbox.appKey).toBe('NEW_APP_KEY');

    // accessToken stays because new structure lacks it
    expect(saved.storage.options.accessToken).toBe('OLD_DROPBOX_ACCESS');
    // appKey legacy is removed because new structure has appKey
    expect(saved.storage.options.appKey).toBeUndefined();
  });

  it('should prune legacy Gmail keys when options.gmail has values, without touching dropbox legacy accessToken', async () => {
    workDir = tmpDir();
    configPath = path.join(workDir, 'backup.json');
    await fs.mkdir(workDir, { recursive: true });
    process.env.BACKUP_CONFIG_PATH = configPath;
    BackupConfigLoader.setConfigPath(configPath);

    await BackupConfigLoader.save({
      storage: {
        provider: 'gmail',
        options: {
          gmail: {
            clientId: 'NEW_GMAIL_CLIENT_ID',
            clientSecret: 'NEW_GMAIL_CLIENT_SECRET',
            redirectUri: 'http://localhost/callback',
            accessToken: 'NEW_GMAIL_ACCESS',
            refreshToken: 'NEW_GMAIL_REFRESH',
            subjectPattern: '[CSV Import] employees',
            fromEmail: 'noreply@example.com'
          },
          // legacy gmail keys
          clientId: 'OLD_GMAIL_CLIENT_ID',
          clientSecret: 'OLD_GMAIL_CLIENT_SECRET',
          redirectUri: 'http://old/callback',
          subjectPattern: 'old-subject',
          fromEmail: 'old@example.com',
          gmailAccessToken: 'OLD_GMAIL_ACCESS',
          gmailRefreshToken: 'OLD_GMAIL_REFRESH',
          // dropbox legacy key (must not be touched by gmail cleanup alone)
          accessToken: 'LEGACY_DROPBOX_ACCESS_SHOULD_REMAIN'
        }
      },
      targets: [
        { kind: 'file', source: '/tmp/source.txt', schedule: '0 4 * * *', enabled: true }
      ]
    });

    const saved = JSON.parse(await fs.readFile(configPath, 'utf-8'));
    expect(saved.storage.options.gmail.clientId).toBe('NEW_GMAIL_CLIENT_ID');
    expect(saved.storage.options.gmail.accessToken).toBe('NEW_GMAIL_ACCESS');

    // legacy gmail keys removed
    expect(saved.storage.options.clientId).toBeUndefined();
    expect(saved.storage.options.clientSecret).toBeUndefined();
    expect(saved.storage.options.redirectUri).toBeUndefined();
    expect(saved.storage.options.subjectPattern).toBeUndefined();
    expect(saved.storage.options.fromEmail).toBeUndefined();
    expect(saved.storage.options.gmailAccessToken).toBeUndefined();
    expect(saved.storage.options.gmailRefreshToken).toBeUndefined();

    // legacy dropbox key remains (gmail cleanup should not remove it)
    expect(saved.storage.options.accessToken).toBe('LEGACY_DROPBOX_ACCESS_SHOULD_REMAIN');
  });
});

describe('BackupConfigLoader.checkHealth recommended targets', () => {
  let workDir: string;
  let configPath: string;

  afterEach(async () => {
    delete process.env.BACKUP_CONFIG_PATH;
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  });

  it('emits coverage_gap warnings when recommended targets are missing', async () => {
    workDir = tmpDir();
    configPath = path.join(workDir, 'backup.json');
    await fs.mkdir(workDir, { recursive: true });
    process.env.BACKUP_CONFIG_PATH = configPath;
    BackupConfigLoader.setConfigPath(configPath);

    await fs.writeFile(
      configPath,
      JSON.stringify({
        storage: {
          provider: 'dropbox',
          options: {
            basePath: '/unit-test',
            dropbox: {
              appKey: 'KEY',
              appSecret: 'SEC',
            },
          },
        },
        targets: [{ kind: 'file', source: '/tmp/x', enabled: true }],
      }),
      'utf-8'
    );

    const health = await BackupConfigLoader.checkHealth();
    const gaps = health.issues.filter((i) => i.type === 'coverage_gap');
    expect(gaps.length).toBeGreaterThan(0);
    expect(health.status === 'warning' || health.status === 'error').toBe(true);
    expect(gaps[0]?.details?.recommendationId).toBeDefined();
    expect(gaps[0]?.details?.suggestedTarget).toBeDefined();
  });

  it('does not emit coverage_gap when all recommended targets exist', async () => {
    workDir = tmpDir();
    configPath = path.join(workDir, 'backup.json');
    await fs.mkdir(workDir, { recursive: true });
    process.env.BACKUP_CONFIG_PATH = configPath;
    BackupConfigLoader.setConfigPath(configPath);

    const targets = getRecommendedBackupTargetCatalog().map((c) => c.target);
    await fs.writeFile(
      configPath,
      JSON.stringify({
        storage: {
          provider: 'dropbox',
          options: {
            basePath: '/unit-test',
            dropbox: {
              appKey: 'KEY',
              appSecret: 'SEC',
            },
          },
        },
        targets,
      }),
      'utf-8'
    );

    const health = await BackupConfigLoader.checkHealth();
    expect(health.issues.filter((i) => i.type === 'coverage_gap')).toHaveLength(0);
  });
});

describe('BackupConfigLoader fallback marker', () => {
  let workDir: string;
  let configPath: string;

  afterEach(async () => {
    delete process.env.BACKUP_CONFIG_PATH;
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  });

  async function loadFrom(content?: string): Promise<boolean> {
    workDir = tmpDir();
    configPath = path.join(workDir, 'backup.json');
    await fs.mkdir(workDir, { recursive: true });
    if (content !== undefined) {
      await fs.writeFile(configPath, content, 'utf-8');
    }
    process.env.BACKUP_CONFIG_PATH = configPath;
    BackupConfigLoader.setConfigPath(configPath);
    const config = await BackupConfigLoader.load();
    return BackupConfigLoader.isFallbackConfig(config);
  }

  it('marks a missing backup.json fallback', async () => {
    await expect(loadFrom()).resolves.toBe(true);
  });

  it('marks a malformed JSON fallback', async () => {
    await expect(loadFrom('{')).resolves.toBe(true);
  });

  it('marks a schema-invalid fallback', async () => {
    await expect(loadFrom(JSON.stringify({ storage: {}, targets: 'invalid' }))).resolves.toBe(true);
  });

  it('marks a backup.json read failure fallback', async () => {
    workDir = tmpDir();
    configPath = path.join(workDir, 'backup.json');
    await fs.mkdir(configPath, { recursive: true });
    process.env.BACKUP_CONFIG_PATH = configPath;
    BackupConfigLoader.setConfigPath(configPath);

    const config = await BackupConfigLoader.load();

    expect(BackupConfigLoader.isFallbackConfig(config)).toBe(true);
  });

  it('does not mark a valid backup.json as fallback', async () => {
    const valid = {
      storage: { provider: 'local', options: { basePath: '/tmp/test-backups' } },
      targets: [{ kind: 'file', source: '/tmp/source.txt', enabled: true }],
    };
    await expect(loadFrom(JSON.stringify(valid))).resolves.toBe(false);
  });
});

describe('BackupConfigLoader.save の保存条件', () => {
  const save = BackupConfigLoader.save;
  const config = (count: number, gmail = false) => BackupConfigSchema.parse({
    storage: { provider: 'local', options: gmail ? { gmail: { clientId: 'test-id' } } : {} },
    targets: Array.from({ length: count }, (_, i) => ({
      kind: 'file', source: `/tmp/file-${i}`, schedule: '0 4 * * *', enabled: true
    }))
  });
  let current: string;

  beforeEach(() => {
    vi.stubEnv('BACKUP_CONFIG_PATH', '/app/config/test-backup.json');
    let pending: string;
    vi.spyOn(fs, 'readFile').mockImplementation(async () => current);
    vi.spyOn(fs, 'mkdir').mockResolvedValue(undefined);
    vi.spyOn(fs, 'writeFile').mockImplementation(async (_, data) => {
      pending = String(data);
    });
    vi.spyOn(fs, 'chmod').mockResolvedValue(undefined);
    vi.spyOn(fs, 'rename').mockImplementation(async () => {
      current = pending;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    BackupConfigLoader.setConfigPath(process.env.BACKUP_CONFIG_PATH || '/app/config/backup.json');
  });

  it('対象が11件から3件に減る保存を拒否し、ファイルを変えない', async () => {
    const original = JSON.stringify(config(11));
    current = original;
    await expect(save(config(3))).rejects.toMatchObject({
      name: 'ApiError', statusCode: 409, message: expect.stringContaining('バックアップ対象')
    });
    await expect(save(config(3), { allowGmailRemoval: true })).rejects.toMatchObject({ statusCode: 409 });
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(current).toBe(original);
  });

  it('GmailのclientIdが消える保存を拒否する', async () => {
    current = JSON.stringify(config(3, true));
    await expect(save(config(3))).rejects.toMatchObject({
      name: 'ApiError', statusCode: 409, message: expect.stringContaining('Gmail')
    });
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it('allowGmailRemovalでGmail設定を削除できる', async () => {
    current = JSON.stringify(config(3, true));
    await save(config(3), { allowGmailRemoval: true });
    expect(JSON.parse(current).storage.options.gmail).toBeUndefined();
  });

  it('壊れたファイルに正しい設定を保存できる', async () => {
    current = '{';
    await save(config(3));
    expect(JSON.parse(current).targets).toHaveLength(3);
  });

  it('/app/config/以外では対象の減少とGmail設定の削除を許可する', async () => {
    vi.stubEnv('BACKUP_CONFIG_PATH', '/tmp/backup.json');
    current = JSON.stringify(config(11, true));
    await save(config(3));
    expect(JSON.parse(current).targets).toHaveLength(3);
    expect(JSON.parse(current).storage.options.gmail).toBeUndefined();
  });
});
