import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { ImageBackupTarget } from '../targets/image-backup.target';
import { BackupService } from '../backup.service';
import { MockStorageProvider } from '../storage/mock-storage.provider';
import { promises as fs } from 'fs';
import path from 'path';
import os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { getFileStorageRuntime } from '../../file-storage/file-storage-runtime';

const tar = promisify(execFile);

describe('ImageBackupTarget', () => {
  let storageProvider: MockStorageProvider;
  let backupService: BackupService;
  let testStorageDir: string;

  let photos: string;
  let thumbs: string;

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(testStorageDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  beforeEach(async () => {
    vi.stubEnv('BACKUP_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'));
    storageProvider = new MockStorageProvider();
    backupService = new BackupService(storageProvider);
    
    // テスト用のストレージディレクトリを作成
    testStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'test-photo-storage-'));
    vi.stubEnv('FILE_STORAGE_ROOT', testStorageDir);
    photos = path.join(testStorageDir, 'photos');
    thumbs = path.join(testStorageDir, 'thumbnails');
    
    await fs.mkdir(photos, { recursive: true });
    await fs.mkdir(thumbs, { recursive: true });
    
    // テスト用の画像ファイルを作成
    await fs.writeFile(path.join(photos, 'test.jpg'), Buffer.from('fake-image-data'));
    await fs.writeFile(path.join(thumbs, 'test_thumb.jpg'), Buffer.from('fake-thumbnail-data'));
  });

  it('should backup images directory', async () => {
    const target = new ImageBackupTarget({ label: 'test-images' });
    const result = await backupService.backup(target, { label: 'test-images' });

    expect(result.success).toBe(true);
    expect(result.path).toBeDefined();
    expect(result.sizeBytes).toBeGreaterThan(0);

    // バックアップされたtar.gzを取得して検証
    const backupData = await storageProvider.download(result.path!);
    
    // tar.gzファイルのマジックナンバーを確認（gzip: 1f 8b）
    expect(backupData[0]).toBe(0x1f);
    expect(backupData[1]).toBe(0x8b);
  });

  it('should handle empty directories', async () => {
    // 空のディレクトリでテスト
    const emptyDir = path.join(os.tmpdir(), `test-empty-storage-${Date.now()}`);
    vi.stubEnv('FILE_STORAGE_ROOT', emptyDir);
    
    try {
      const photosDir = path.join(emptyDir, 'photos');
      const thumbnailsDir = path.join(emptyDir, 'thumbnails');
      await fs.mkdir(photosDir, { recursive: true });
      await fs.mkdir(thumbnailsDir, { recursive: true });

      const target = new ImageBackupTarget({ label: 'test-empty-images' });
      const result = await backupService.backup(target, { label: 'test-empty-images' });

      expect(result.success).toBe(true);
      expect(result.path).toBeDefined();
    } finally {
      await fs.rm(emptyDir, { recursive: true, force: true });
    }
  });

  const store = () => getFileStorageRuntime().store;
  const read = async (key: string) => (await store().read(key, { verifyIntegrity: true })).toString();

  async function savePhotos() {
    await fs.rm(testStorageDir, { recursive: true, force: true });
    for (const key of ['photos/2026/12/a.jpg', 'photos/2026/12/b.jpg', 'thumbnails/2026/12/a_thumb.jpg']) {
      await store().write({ key, data: Buffer.from(key), mode: 'create', integrity: true });
    }
    // 台帳に無いファイルの読み出しを断る、本番と同じ状態にする
    const { catalog } = getFileStorageRuntime();
    await catalog.writeState({ ...(await catalog.readState()), status: 'complete' });
  }

  it('消えた写真と壊れた写真を読める状態に戻し、後から増えた写真は残す', async () => {
    await savePhotos();
    const target = new ImageBackupTarget();
    const archive = await target.createBackup();
    await store().delete('photos/2026/12/a.jpg', { integrity: true });
    await store().delete('thumbnails/2026/12/a_thumb.jpg', { integrity: true });
    await fs.writeFile(path.join(photos, '2026/12/b.jpg'), 'broken');
    await store().write({ key: 'photos/2026/12/new.jpg', data: Buffer.from('new'), mode: 'create', integrity: true });
    const ino = (await fs.stat(photos)).ino;

    expect((await target.restore(archive)).success).toBe(true);

    for (const key of ['photos/2026/12/a.jpg', 'photos/2026/12/b.jpg', 'thumbnails/2026/12/a_thumb.jpg']) {
      expect(await read(key)).toBe(key);
    }
    expect(await read('photos/2026/12/new.jpg')).toBe('new');
    // 本番ではマウント点なので、フォルダ自体は作り直さない
    expect((await fs.stat(photos)).ino).toBe(ino);
  });

  it('書き込みに失敗した復元は投げる', async () => {
    await savePhotos();
    const target = new ImageBackupTarget();
    const archive = await target.createBackup();
    await store().delete('photos/2026/12/a.jpg', { integrity: true });
    const failure = new Error('disk error');
    vi.spyOn(store(), 'write').mockRejectedValue(failure);
    await expect(target.restore(archive)).rejects.toBe(failure);
  });

  it.each([
    ['thumbnailsが無い', ['photos']],
    ['写真が1枚も無い', ['photos', 'thumbnails']],
  ])('%sバックアップからの復元は、今の写真を変えずに断る', async (_, folders) => {
    await savePhotos();
    const source = path.join(testStorageDir, 'source');
    for (const folder of folders) await fs.mkdir(path.join(source, folder), { recursive: true });
    const archive = path.join(testStorageDir, 'bad.tar.gz');
    await tar('tar', ['-czf', archive, '-C', source, ...folders]);
    await expect(new ImageBackupTarget().restore(await fs.readFile(archive))).rejects.toThrow();
    expect(await read('photos/2026/12/a.jpg')).toBe('photos/2026/12/a.jpg');
  });

  it('コピーに失敗したバックアップと、写真フォルダが無いバックアップは失敗になる', async () => {
    vi.spyOn(fs, 'cp').mockRejectedValueOnce(new Error('copy failed'));
    expect((await backupService.backup(new ImageBackupTarget())).success).toBe(false);
    await fs.rm(photos, { recursive: true });
    expect((await backupService.backup(new ImageBackupTarget())).success).toBe(false);
  });
});
