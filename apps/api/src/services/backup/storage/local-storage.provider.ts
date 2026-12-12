import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { encryptBackup, encryptBackupFile, requireBackupEncryptionKey } from './backup-encryption.js';
import type { FileInfo, LargeFileUploadProvider, StorageProvider } from './storage-provider.interface';

export const getDefaultBaseDir = (): string => {
  if (process.env.BACKUP_STORAGE_DIR) return process.env.BACKUP_STORAGE_DIR;
  if (process.env.NODE_ENV === 'test') return '/tmp/test-backups';
  return '/opt/backups';
};

async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
}

// 書きかけのファイル名に付ける印。途中で止まって残った分は一覧に出さない。
const PARTIAL_MARKER = '.partial-';

// 一時ファイルに書き切ってから正式な名前へ移す。途中で失敗したら一時ファイルを消す。
// 欠けたファイルが一覧と世代数に入り、正常な古い控えが先に消されるのを防ぐ。
async function writeAtomically(fullPath: string, write: (tmpPath: string) => Promise<void>): Promise<void> {
  const tmpPath = `${fullPath}${PARTIAL_MARKER}${process.pid}-${randomUUID()}`;
  try {
    await write(tmpPath);
    await fs.rename(tmpPath, fullPath);
  } catch (error) {
    await fs.rm(tmpPath, { force: true });
    throw error;
  }
}

export class LocalStorageProvider implements StorageProvider, LargeFileUploadProvider {
  private readonly baseDir: string;

  constructor(options?: { baseDir?: string }) {
    this.baseDir = options?.baseDir || getDefaultBaseDir();
  }

  // 保存先ディレクトリの外を指すパスは拒否する
  private resolveWithinBase(targetPath: string): string {
    const base = path.resolve(this.baseDir);
    const fullPath = path.resolve(base, `.${path.sep}${targetPath}`);
    if (targetPath.includes('\0') || (fullPath !== base && !fullPath.startsWith(base + path.sep))) {
      throw new Error('Invalid backup path');
    }
    return fullPath;
  }

  async upload(file: Buffer, targetPath: string): Promise<void> {
    const fullPath = this.resolveWithinBase(targetPath);
    const key = requireBackupEncryptionKey();
    const dir = path.dirname(fullPath);
    await ensureDir(dir);
    await fs.chmod(fullPath, 0o600).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    await writeAtomically(fullPath, (tmpPath) => fs.writeFile(tmpPath, encryptBackup(key, file), { mode: 0o600 }));
  }

  async uploadFromFile(filePath: string, targetPath: string): Promise<void> {
    const fullPath = this.resolveWithinBase(targetPath);
    const key = requireBackupEncryptionKey();
    const dir = path.dirname(fullPath);
    await ensureDir(dir);
    await fs.chmod(fullPath, 0o600).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    await writeAtomically(fullPath, (tmpPath) => encryptBackupFile(key, filePath, tmpPath));
  }

  async download(targetPath: string): Promise<Buffer> {
    const fullPath = this.resolveWithinBase(targetPath);
    return fs.readFile(fullPath);
  }

  async delete(targetPath: string): Promise<void> {
    const fullPath = this.resolveWithinBase(targetPath);
    await fs.rm(fullPath, { force: true });
    
    // ファイル削除後、親ディレクトリが空なら削除を試みる
    const parentDir = path.dirname(fullPath);
    if (parentDir !== path.resolve(this.baseDir) && parentDir.startsWith(path.resolve(this.baseDir) + path.sep)) {
      try {
        const entries = await fs.readdir(parentDir);
        if (entries.length === 0) {
          await fs.rmdir(parentDir);
        }
      } catch {
        // ディレクトリ削除失敗は無視（権限問題など）
      }
    }
  }

  async list(targetPath: string): Promise<FileInfo[]> {
    const fullPath = this.resolveWithinBase(targetPath);
    const results: FileInfo[] = [];

    const walk = async (base: string, rel: string) => {
      const entries = await fs.readdir(base, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const abs = path.join(base, entry.name);
        const relPath = path.join(rel, entry.name);
        if (entry.isDirectory()) {
          await walk(abs, relPath);
        } else if (entry.isFile() && !entry.name.includes(PARTIAL_MARKER)) {
          const stat = await fs.stat(abs);
          const filePath = path.join(targetPath, relPath);
          results.push({
            path: filePath,
            sizeBytes: stat.size,
            modifiedAt: stat.mtime
          });
        }
      }
    };

    await walk(fullPath, '.');
    return results;
  }
}

