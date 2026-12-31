import { recordRestoreFailure, recordRestoreSuccess, resolveRestoreSource, restoreReplacesHistory, validateBackupForRestore } from '../../services/backup/backup-restore-validation.js';
import { BackupOperationType } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { ApiError } from '../../lib/errors.js';
import { CsvBackupTarget } from '../../services/backup/targets/csv-backup.target.js';
import { parseCsvImportRows } from '../../services/imports/csv-import-process.service.js';
import { authorizeRoles } from '../../lib/auth.js';
import { dropboxRestoreFallbackPath } from '../../services/backup/backup-source-match.js';
import { BackupService } from '../../services/backup/backup.service.js';
import { LocalStorageProvider } from '../../services/backup/storage/local-storage.provider.js';
import { BackupConfigLoader } from '../../services/backup/backup-config.loader.js';
import { BackupTargetFactory } from '../../services/backup/backup-target-factory.js';
import { StorageProviderFactory } from '../../services/backup/storage-provider-factory.js';
import type { BackupKind } from '../../services/backup/backup-types.js';
import { BackupHistoryService } from '../../services/backup/backup-history.service.js';
import { logger } from '../../lib/logger.js';
import { runPreRestoreBackup } from '../../services/backup/pre-restore-backup.service.js';
import { resolveRestoreDestination, writeRestoredFile } from '../../services/backup/restore-destination.js';

const RESTORE_RATE_LIMIT = { max: 10, timeWindow: '1 minute' };

const restoreRequestSchema = z.object({
  backupPath: z.string(),
  destination: z.string().optional(),
  storage: z.object({
    provider: z.enum(['local', 'dropbox']),
    options: z.record(z.string(), z.unknown()).optional(),
  }).optional(),
  preBackup: z.boolean().optional(),
});

export async function registerBackupRestoreRoutes(app: FastifyInstance): Promise<void> {
  const mustBeAdmin = authorizeRoles('ADMIN');

  // バックアップの復元
  app.post('/backup/restore', {
    preHandler: [mustBeAdmin],
    config: { rateLimit: RESTORE_RATE_LIMIT },
    schema: {
      body: {
        type: 'object',
        properties: {
          backupPath: { type: 'string' },
          destination: { type: 'string' },
          storage: {
            type: 'object',
            properties: {
              provider: { type: 'string', enum: ['local', 'dropbox'] },
              options: { type: 'object' },
            },
          },
        },
        required: ['backupPath'],
      },
    },
  }, async (request, reply) => {
    const body = restoreRequestSchema.parse(request.body ?? {});
    const destination = body.destination ? resolveRestoreDestination(body.destination) : undefined;

    // バックアップパスからtargetKindとtargetSourceを推測
    const backupPathParts = body.backupPath.split('/');
    const targetKind = backupPathParts[0] || 'file'; // パスの最初の部分が種類（database, csv, file等）
    const filename = backupPathParts[backupPathParts.length - 1] || body.backupPath;
    const targetSource = resolveRestoreSource(targetKind, filename);

    const config = await BackupConfigLoader.load();
    const target = BackupTargetFactory.createFromConfig(config, targetKind as BackupKind, targetSource);
    if (!target.restore && !destination) throw new ApiError(400, 'ファイルの復元先を指定してください');

    // ストレージプロバイダーを作成（Factoryパターンを使用）
    const protocol = request.headers['x-forwarded-proto'] || request.protocol || 'http';
    const host = request.headers.host || 'localhost:8080';
    const storageProvider = body.storage
      ? StorageProviderFactory.create({
        provider: body.storage.provider,
        accessToken: body.storage.options?.accessToken as string | undefined,
        basePath: body.storage.options?.basePath as string | undefined,
        refreshToken: body.storage.options?.refreshToken as string | undefined,
        appKey: body.storage.options?.appKey as string | undefined,
        appSecret: body.storage.options?.appSecret as string | undefined,
        redirectUri: `${protocol}://${host}/api/backup/oauth/callback`,
      })
      : new LocalStorageProvider();

    const historyService = new BackupHistoryService();

    // リストア履歴を作成
    const historyParams = {
      operationType: BackupOperationType.RESTORE,
      targetKind,
      targetSource,
      backupPath: body.backupPath,
      storageProvider: body.storage?.provider || 'local',
    };
    const historyId = await historyService.createHistory(historyParams);
    let databaseRestored = false;

    try {
      // バックアップデータをダウンロードし、復元してよいものかを先に確かめる(事前バックアップより前)
      const backupData = await validateBackupForRestore(await storageProvider.download(body.backupPath), {
        backupPath: body.backupPath,
      });

      const preBackup = body.preBackup ?? (targetKind === 'database');
      if (preBackup) {
        await runPreRestoreBackup({
          config,
          targetKind: targetKind as BackupKind,
          targetSource,
          protocol: Array.isArray(request.headers['x-forwarded-proto'])
            ? request.headers['x-forwarded-proto'][0]
            : (request.headers['x-forwarded-proto'] || request.protocol || 'http'),
          host: Array.isArray(request.headers.host)
            ? request.headers.host[0]
            : (request.headers.host || 'localhost:8080'),
        });
      }

      // ターゲットがrestoreメソッドを実装している場合はそれを使用
      if (target.restore) {
        logger?.info({ targetKind, targetSource, backupPath: body.backupPath }, '[BackupRoute] Restoring using target restore method');
        const result = await target.restore(backupData, {
          destination,
          overwrite: true,
        });

        databaseRestored = restoreReplacesHistory(targetKind);
        const completedId = await recordRestoreSuccess(historyService, historyId, historyParams.storageProvider, {
          targetKind, targetSource, path: body.backupPath
        });
        return reply.status(200).send({
          success: result.success,
          timestamp: result.timestamp,
          historyId: completedId,
        });
      } else {
        // restoreメソッドが実装されていない場合は通常の処理を実行
        await writeRestoredFile(destination!, backupData);
        const result = { success: true, timestamp: new Date() };

        // リストア履歴を完了として更新
        await historyService.completeHistory(historyId, {
          targetKind,
          targetSource,
          path: body.backupPath,
        });

        return reply.status(200).send({
          success: result.success,
          timestamp: result.timestamp,
          historyId,
        });
      }
    } catch (error) {
      await recordRestoreFailure(historyService, historyId, error, databaseRestored);
      throw error;
    }
  });

  // リストアのドライラン（破壊的操作なし）
  app.post('/backup/restore/dry-run', {
    preHandler: [mustBeAdmin],
    config: { rateLimit: RESTORE_RATE_LIMIT },
    schema: {
      body: {
        type: 'object',
        properties: {
          backupPath: { type: 'string' },
          targetKind: { type: 'string', enum: ['database', 'csv', 'image', 'file', 'directory', 'client-file', 'client-directory'] },
          storage: {
            type: 'object',
            properties: {
              provider: { type: 'string', enum: ['local', 'dropbox'] },
              options: { type: 'object' },
            },
          },
        },
        required: ['backupPath'],
      },
    },
  }, async (request, reply) => {
    const body = request.body as {
      backupPath: string;
      targetKind?: BackupKind;
      storage?: {
        provider: 'local' | 'dropbox';
        options?: Record<string, unknown>;
      };
    };

    const protocol = request.headers['x-forwarded-proto'] || request.protocol || 'http';
    const host = request.headers.host || 'localhost:8080';
    const config = await BackupConfigLoader.load();
    const configured = body.storage?.provider === 'dropbox' && !body.storage.options && config.storage.provider === 'dropbox'
      ? await StorageProviderFactory.createFromConfig(config, String(protocol), host, undefined, true)
      : undefined;
    if (configured && configured.provider !== 'dropbox') throw new ApiError(400, 'Dropboxの接続設定を確認してください');
    const storageProvider = configured?.storageProvider ?? (body.storage
      ? StorageProviderFactory.create({
        provider: body.storage.provider,
        accessToken: body.storage.options?.accessToken as string | undefined,
        basePath: body.storage.options?.basePath as string | undefined,
        refreshToken: body.storage.options?.refreshToken as string | undefined,
        appKey: body.storage.options?.appKey as string | undefined,
        appSecret: body.storage.options?.appSecret as string | undefined,
        redirectUri: `${protocol}://${host}/api/backup/oauth/callback`,
      })
      : new LocalStorageProvider());

    const backupService = new BackupService(storageProvider);
    const basePath = config.storage.options?.basePath as string | undefined;

    let normalizedBackupPath = body.backupPath;
    if (body.storage?.provider === 'dropbox' && basePath && normalizedBackupPath.startsWith(basePath)) {
      normalizedBackupPath = normalizedBackupPath.slice(basePath.length);
      if (normalizedBackupPath.startsWith('/')) {
        normalizedBackupPath = normalizedBackupPath.slice(1);
      }
    }

    const pathParts = normalizedBackupPath.split('/');
    const targetKind = body.targetKind || (pathParts[0] as BackupKind) || 'file';
    const targetSource = resolveRestoreSource(targetKind, pathParts[pathParts.length - 1] || normalizedBackupPath);

    const list = await backupService.listBackups({ prefix: targetKind });
    let exists;
    if (configured?.provider === 'dropbox' && targetKind === 'database') {
      // 再帰一覧には別階層の同名ファイルもあるため、ダウンロードと同じ完全パスで照合する。
      const findBackup = (path: string) => {
        const fullPath = configured.storageProvider.normalizePath?.(path).toLowerCase();
        const relativePath = path.startsWith('/') ? undefined : path.toLowerCase();
        return list.find(entry => {
          const listedPath = entry.path?.toLowerCase();
          return listedPath && (listedPath === fullPath || listedPath === relativePath);
        });
      };
      exists = findBackup(normalizedBackupPath);
      const fallback = dropboxRestoreFallbackPath(targetKind, normalizedBackupPath);
      if (!exists && fallback) {
        exists = findBackup(fallback);
        if (exists) normalizedBackupPath = fallback;
      }
    } else {
      exists = list.find(entry => entry.path && (
        entry.path === body.backupPath || entry.path === normalizedBackupPath || entry.path.endsWith(`/${normalizedBackupPath}`)
      ));
    }

    if (exists?.path && targetKind === 'csv') {
      const target = BackupTargetFactory.createFromConfig(config, targetKind, targetSource);
      if (!(target instanceof CsvBackupTarget)) throw new ApiError(400, 'CSVの復元対象が不正です');
      const csv = await validateBackupForRestore(await storageProvider.download(exists.path), {
        backupPath: exists.path,
      });
      await parseCsvImportRows(target.type, csv, 'backup');
    }

    return reply.status(200).send({
      backupPath: body.backupPath,
      normalizedBackupPath,
      targetKind,
      targetSource,
      storageProvider: body.storage?.provider ?? 'local',
      exists: !!exists,
      sizeBytes: exists?.sizeBytes ?? null,
      modifiedAt: exists?.modifiedAt ?? null,
      preBackupDefault: targetKind === 'database',
    });
  });
}
