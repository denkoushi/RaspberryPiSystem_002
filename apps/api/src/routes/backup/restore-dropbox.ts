import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { recordRestoreFailure, resolveRestoreSource, validateBackupForRestore } from '../../services/backup/backup-restore-validation.js';
import { BackupOperationType } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { authorizeRoles } from '../../lib/auth.js';
import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { BackupConfigLoader } from '../../services/backup/backup-config.loader.js';
import { BackupHistoryService } from '../../services/backup/backup-history.service.js';
import { BackupTargetFactory } from '../../services/backup/backup-target-factory.js';
import type { BackupKind } from '../../services/backup/backup-types.js';
import { StorageProviderFactory } from '../../services/backup/storage-provider-factory.js';
import { runPreRestoreBackup } from '../../services/backup/pre-restore-backup.service.js';

const RESTORE_RATE_LIMIT = { max: 10, timeWindow: '1 minute' };

const restoreFromDropboxRequestSchema = z.object({
  backupPath: z.string().min(1, 'バックアップパスは必須です'),
  targetKind: z.enum(['database', 'csv', 'image']).optional(), // リストア対象の種類
  verifyIntegrity: z.boolean().optional().default(true), // 整合性検証を実行するか
  preBackup: z.boolean().optional(), // リストア前の事前バックアップ
  expectedSize: z.number().optional(), // 期待されるファイルサイズ
  expectedHash: z.string().optional(), // 旧クライアント互換のため受理するが判定には使用しない
});

export async function registerBackupRestoreDropboxRoutes(
  app: FastifyInstance
): Promise<void> {
  const mustBeAdmin = authorizeRoles('ADMIN');

  // Dropboxからバックアップをリストア
  app.post('/backup/restore/from-dropbox', {
    preHandler: [mustBeAdmin],
    config: { rateLimit: RESTORE_RATE_LIMIT },
    schema: {
      body: {
        type: 'object',
        properties: {
          backupPath: { type: 'string' },
          targetKind: { type: 'string', enum: ['database', 'csv', 'image'] },
          verifyIntegrity: { type: 'boolean' },
          preBackup: { type: 'boolean' },
          expectedSize: { type: 'number' },
          expectedHash: { type: 'string' },
        },
        required: ['backupPath'],
      },
    },
  }, async (request, reply) => {
    const body = restoreFromDropboxRequestSchema.parse(request.body ?? {});

    // 設定ファイルからDropboxの認証情報を読み込む
    const config = await BackupConfigLoader.load();
    if (config.storage.provider !== 'dropbox') {
      throw new ApiError(400, 'Dropbox storage provider is not configured');
    }

    // ストレージプロバイダーを作成（Factoryパターンを使用）
    const protocol = Array.isArray(request.headers['x-forwarded-proto'])
      ? request.headers['x-forwarded-proto'][0]
      : (request.headers['x-forwarded-proto'] || request.protocol || 'http');
    const host = Array.isArray(request.headers.host)
      ? request.headers.host[0]
      : (request.headers.host || 'localhost:8080');

    // トークン更新コールバック
    const onTokenUpdate = async (newToken: string) => {
      const latest = await BackupConfigLoader.load();
      latest.storage.options ??= {};
      latest.storage.options.dropbox = { ...latest.storage.options.dropbox, accessToken: newToken };
      await BackupConfigLoader.save(latest);
    };

    // 認証不足・更新失敗時にローカルへ切り替わっても、別の保存先から復元しない。
    const { provider, storageProvider: dropboxProvider } =
      await StorageProviderFactory.createFromConfig(config, protocol, host, onTokenUpdate, true);
    if (provider !== 'dropbox') throw new ApiError(400, 'Dropboxの接続設定を確認してください');

    const historyService = new BackupHistoryService();

    // バックアップパスからtargetKindとtargetSourceを推測
    // basePathが含まれている場合は削除（例: /backups/csv/... -> csv/...）
    const basePath = config.storage.options?.basePath as string | undefined;
    let normalizedBackupPath = body.backupPath;
    if (basePath && normalizedBackupPath.startsWith(basePath)) {
      normalizedBackupPath = normalizedBackupPath.slice(basePath.length);
      // 先頭のスラッシュを削除
      if (normalizedBackupPath.startsWith('/')) {
        normalizedBackupPath = normalizedBackupPath.slice(1);
      }
    }

    const backupPathParts = normalizedBackupPath.split('/');
    const targetKind = body.targetKind || backupPathParts[0] || 'file';
    const filename = backupPathParts[backupPathParts.length - 1] || normalizedBackupPath;
    const targetSource = resolveRestoreSource(targetKind, filename);

    logger?.info({ targetKind, targetSource, backupPathParts }, '[BackupRoute] Extracted targetKind and targetSource');

    let actualBackupPath = normalizedBackupPath;

    // リストア履歴を作成（NOTE: databaseリストアはDB自体を上書きするため、後段で履歴が消える可能性がある）
    logger?.info(
      { targetKind, targetSource, normalizedBackupPath, actualBackupPath },
      '[BackupRoute] Creating restore history (from-dropbox)'
    );
    const preHistoryId = await historyService.createHistory({
      operationType: BackupOperationType.RESTORE,
      targetKind,
      targetSource,
      backupPath: normalizedBackupPath,
      storageProvider: 'dropbox',
    });
    logger?.info({ historyId: preHistoryId }, '[BackupRoute] Restore history created (from-dropbox)');

    // Debug: 作成直後に存在確認（P2025の切り分け用）
    try {
      await historyService.getHistoryById(preHistoryId);
      logger?.info({ historyId: preHistoryId }, '[BackupRoute] Restore history exists (from-dropbox)');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger?.error({ historyId: preHistoryId, err: msg }, '[BackupRoute] Restore history NOT FOUND right after create (from-dropbox)');
    }

    // 復元に成功して開始時の履歴が置き換わった場合だけ、履歴記録の失敗を区別する。
    let databaseRestored = false;

    try {
      // ドライランで選んだファイルを優先し、拡張子なしの旧パスが無いときだけ新形式を試す。
      let backupData: Buffer;
      try {
        backupData = await dropboxProvider.download(actualBackupPath);
      } catch (error) {
        if (targetKind !== 'database' || targetSource !== filename ||
            !(error instanceof Error) || !error.message.includes('Error: path/not_found/')) throw error;
        actualBackupPath = normalizedBackupPath + '.sql.gz';
        backupData = await dropboxProvider.download(actualBackupPath);
      }

      backupData = await validateBackupForRestore(backupData, { backupPath: actualBackupPath });

      // 復元してよいと確かめた後で、事前バックアップを取る
      const preBackup = body.preBackup ?? (targetKind === 'database');
      if (preBackup) {
        await runPreRestoreBackup({
          config,
          targetKind: targetKind as BackupKind,
          targetSource,
          protocol,
          host,
        });
      }

      // 整合性検証
      if (body.verifyIntegrity) {
        const { BackupVerifier } = await import('../../services/backup/backup-verifier.js');
        const verification = BackupVerifier.verify(
          backupData
        );

        if (!verification.valid) {
          logger?.error(
            { errors: verification.errors, backupPath: actualBackupPath, originalPath: body.backupPath },
            '[BackupRoute] Backup integrity verification failed'
          );
          throw new ApiError(400, 'このバックアップは復元できません');
        }

        logger?.info(
          { fileSize: verification.fileSize, hash: verification.hash, backupPath: actualBackupPath },
          '[BackupRoute] Backup integrity verified'
        );
      }

      // バックアップターゲットを作成（Factoryパターンを使用）
      const target = BackupTargetFactory.createFromConfig(config, targetKind as BackupKind, targetSource);

      // ターゲットがrestoreメソッドを実装している場合はそれを使用
      if (target.restore) {
        logger?.info({ targetKind, targetSource, backupPath: actualBackupPath, originalPath: body.backupPath }, '[BackupRoute] Restoring using target restore method');
        const result = await target.restore(backupData, {
          overwrite: true,
        });

        // DB全体の復元後は開始時の行が消えるので、完了した履歴を一度に書き込む。
        databaseRestored = targetKind === 'database';
        const summary = {
          targetKind,
          targetSource,
          sizeBytes: backupData.length,
          hash: body.verifyIntegrity ? (await import('../../services/backup/backup-verifier.js')).BackupVerifier.calculateHash(backupData) : undefined,
          path: actualBackupPath,
        };
        let historyId = preHistoryId;
        if (databaseRestored) {
          historyId = await historyService.createHistory({
            operationType: BackupOperationType.RESTORE,
            targetKind, targetSource, storageProvider: 'dropbox', completedSummary: summary,
          });
        } else {
          await historyService.completeHistory(preHistoryId, summary);
        }

        return reply.status(200).send({ success: result.success, timestamp: result.timestamp, historyId });
      } else {
        // restoreメソッドが実装されていない場合は汎用的なリストア（ファイルとして保存）
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'restored-'));
        const tempPath = path.join(tempDir, 'restored.backup');
        await fs.writeFile(tempPath, backupData, { flag: 'wx', mode: 0o600 });

        logger?.info({ backupPath: actualBackupPath, originalPath: body.backupPath, tempPath }, '[BackupRoute] Backup restored to temporary file');

        // リストア履歴を完了として更新
        await historyService.completeHistory(preHistoryId, {
          targetKind,
          targetSource,
          sizeBytes: backupData.length,
          hash: body.verifyIntegrity ? (await import('../../services/backup/backup-verifier.js')).BackupVerifier.calculateHash(backupData) : undefined,
          path: actualBackupPath,
        });
      }

      return reply.status(200).send({
        success: true,
        message: 'Backup restored successfully',
        backupPath: actualBackupPath,
        originalPath: body.backupPath,
        timestamp: new Date(),
        historyId: preHistoryId,
      });
    } catch (error) {
      logger?.error(
        { err: error, backupPath: actualBackupPath, originalPath: body.backupPath, normalizedBackupPath },
        '[BackupRoute] Failed to restore backup from Dropbox'
      );

      await recordRestoreFailure(historyService, preHistoryId, error, databaseRestored);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';

      if (error instanceof ApiError) {
        throw error;
      }

      // ファイルが見つからない場合のエラーメッセージを改善
      if (errorMessage.includes('not found') || errorMessage.includes('Backup file not found')) {
        throw new ApiError(
          404,
          `Backup file not found: ${body.backupPath}. Please check the backup path and ensure the file exists in Dropbox.`
        );
      }

      throw new ApiError(
        500,
        `Failed to restore backup: ${errorMessage}`
      );
    }
  });
}
