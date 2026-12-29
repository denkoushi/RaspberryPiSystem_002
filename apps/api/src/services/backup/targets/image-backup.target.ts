import { promises as fs } from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import os from 'os';
import type { BackupTarget } from '../backup-target.interface.js';
import type { BackupTargetInfo, RestoreOptions, RestoreResult } from '../backup-types.js';
import { logger } from '../../../lib/logger.js';
import { getString } from '../../../lib/type-guards.js';
import { getFileStorageRoot } from '../../file-storage/file-storage-config.js';
import { getFileStorageRuntime } from '../../file-storage/file-storage-runtime.js';

const execFileAsync = promisify(execFile);

/**
 * 画像バックアップターゲット
 * 
 * PhotoStorageの写真ディレクトリ全体をtarアーカイブとしてバックアップします。
 */
export class ImageBackupTarget implements BackupTarget {
  info: BackupTargetInfo;
  private readonly photosDir: string;
  private readonly thumbnailsDir: string;

  constructor(metadata?: Record<string, unknown>) {
    const baseDir = getFileStorageRoot();
    this.photosDir = path.join(baseDir, 'photos');
    this.thumbnailsDir = path.join(baseDir, 'thumbnails');
    
    const metadataLabel = metadata ? getString(metadata, 'label') : undefined;
    this.info = {
      type: 'image',
      source: 'photo-storage',
      metadata: {
        ...metadata,
        label: metadataLabel || `images-${new Date().toISOString()}`,
        photosDir: this.photosDir,
        thumbnailsDir: this.thumbnailsDir
      }
    };
  }

  async createBackup(): Promise<Buffer> {
    // 一時ディレクトリを作成
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'image-backup-'));
    
    try {
      // 起動時に必ず作られるフォルダなので、無い場合も含めてコピーの失敗はそのまま投げる
      await fs.cp(this.photosDir, path.join(tmpDir, 'photos'), { recursive: true });
      await fs.cp(this.thumbnailsDir, path.join(tmpDir, 'thumbnails'), { recursive: true });

      // tarアーカイブを作成
      const archivePath = path.join(tmpDir, 'images.tar.gz');
      await execFileAsync('tar', ['-czf', archivePath, '-C', tmpDir, 'photos', 'thumbnails']);

      // アーカイブを読み込んでBufferとして返す
      const archiveBuffer = await fs.readFile(archivePath);

      // 一時ファイルを削除
      await fs.rm(tmpDir, { recursive: true, force: true });

      return archiveBuffer;
    } catch (error) {
      // エラー時も一時ファイルを削除
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  /**
   * バックアップの写真を1枚ずつ戻す。バックアップの後に増えた写真はそのまま残す。
   * 通常の保存と同じ部品で書くので、整合性カタログも合い、途中で失敗してもやり直せる。
   */
  async restore(backupData: Buffer, options?: RestoreOptions): Promise<RestoreResult> {
    void options;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'image-restore-'));

    try {
      const archivePath = path.join(tmpDir, 'images.tar.gz');
      await fs.writeFile(archivePath, backupData, { mode: 0o600 });
      await execFileAsync('tar', ['-xzf', archivePath, '-C', tmpDir]);

      const keys: string[] = [];
      for (const namespace of ['photos', 'thumbnails']) {
        const entries = await fs.readdir(path.join(tmpDir, namespace), { recursive: true, withFileTypes: true });
        for (const entry of entries) {
          // 点で始まるファイルは、保存の途中の一時ファイル
          if (entry.isDirectory() || entry.name.startsWith('.')) continue;
          if (!entry.isFile()) throw new Error(`Unexpected entry in image backup: ${entry.name}`);
          keys.push(path.relative(tmpDir, path.join(entry.parentPath, entry.name)));
        }
      }
      if (keys.length === 0) throw new Error('Image backup contains no photos');

      const { store } = getFileStorageRuntime();
      let restoredCount = 0;
      for (const key of keys) {
        const data = await fs.readFile(path.join(tmpDir, key));
        const current = await store.read(key, { verifyIntegrity: true }).catch(() => null);
        if (current?.equals(data)) continue;
        await store.write({ key, data, mode: 'replace', integrity: true });
        restoredCount += 1;
      }

      logger?.info({ fileCount: keys.length, restoredCount }, '[ImageBackupTarget] Image restore completed');
      return { backupId: 'photo-storage', success: true, timestamp: new Date() };
    } catch (error) {
      logger?.error({ err: error }, '[ImageBackupTarget] Image restore failed');
      throw error;
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
