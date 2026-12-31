import { createHash } from 'crypto';
import { BackupOperationType, BackupStatus } from '@prisma/client';
import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { decryptBackupIfEncrypted, isEncryptedBackup, loadBackupEncryptionKey } from './storage/backup-encryption.js';
import { stripDatabaseBackupExtension } from './backup-source-match.js';
import type { BackupHistoryService, BackupSummary } from './backup-history.service.js';

export function restoreReplacesHistory(targetKind: string): boolean {
  return targetKind === 'database';
}

export async function recordRestoreSuccess(
  history: BackupHistoryService,
  historyId: string,
  storageProvider: string,
  summary: BackupSummary & { targetKind: string; targetSource: string; path: string }
): Promise<string> {
  // DB全体の復元後は開始時の行が消えるので、完了した履歴を一度に書き込む。
  if (restoreReplacesHistory(summary.targetKind)) {
    return history.createHistory({
      operationType: BackupOperationType.RESTORE,
      targetKind: summary.targetKind,
      targetSource: summary.targetSource,
      storageProvider,
      completedSummary: summary
    });
  }
  await history.completeHistory(historyId, summary);
  return historyId;
}

export async function recordRestoreFailure(
  history: BackupHistoryService, historyId: string, error: unknown, databaseRestored: boolean
): Promise<void> {
  if (databaseRestored) {
    logger?.error({ err: error }, '[BackupRoute] Failed to record database restore');
    throw new ApiError(500, 'データベースの復元は完了しましたが、履歴の記録に失敗しました。');
  }
  // SQL失敗時は復元全体がロールバックされ、開始時の履歴が残る。
  try {
    await history.failHistory(historyId, error instanceof Error ? error.message : 'Unknown error');
  } catch (err) {
    logger?.error({ err }, '[BackupRoute] Failed to record restore failure');
  }
}

export function resolveRestoreSource(kind: string, filename: string): string {
  if (kind === 'database') {
    const name = stripDatabaseBackupExtension(filename);
    if (!name.trim()) throw new ApiError(400, '復元対象のデータベース名がありません');
    return name;
  }
  return kind === 'csv' ? filename.replace(/\.csv$/, '') : filename;
}

/** 必ず復元開始前のDBで照合する。呼び出し側の照合値は使用しない。 */
export async function validateBackupForRestore(
  raw: Buffer,
  context: { backupPath?: string } = {}
): Promise<Buffer> {
  let reason: string;
  if (isEncryptedBackup(raw)) {
    let key: Buffer | undefined;
    try {
      key = loadBackupEncryptionKey();
    } catch {
      key = undefined;
    }
    if (!key) {
      reason = 'encryption key is not configured';
    } else {
      try {
        return decryptBackupIfEncrypted(key, raw);
      } catch {
        reason = 'encrypted backup could not be authenticated';
      }
    }
  } else {
    const where = { operationType: BackupOperationType.BACKUP, status: BackupStatus.COMPLETED };
    const encrypted = await prisma.backupHistory.findFirst({
      where: { ...where, summary: { path: ['encrypted'], equals: true } },
      select: { id: true }
    });
    if (encrypted) {
      reason = 'plaintext backup after encrypted backup history';
    } else {
      const hash = createHash('sha256').update(raw).digest('hex');
      const match = await prisma.backupHistory.findFirst({ where: { ...where, hash }, select: { id: true } });
      if (match) return raw;
      reason = 'plaintext backup has no matching completed backup history';
    }
  }
  logger?.warn({ reason, backupPath: context.backupPath }, '[BackupRestore] Backup rejected');
  throw new ApiError(400, 'このバックアップは復元できません');
}
