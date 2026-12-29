import cron from 'node-cron';
import { BackupConfigLoader } from './backup-config.loader.js';
import type { BackupConfig } from './backup-config.js';
import { BackupTargetFactory } from './backup-target-factory.js';
import { logger } from '../../lib/logger.js';
import { executeBackupAcrossProviders, resolveBackupProviders, type BackupExecutionResult } from './backup-execution.service.js';
import { cleanupBackupsAfterManualExecution } from './post-backup-cleanup.service.js';
import { notifyScheduledBackupFailure, type BackupFailureDetails } from './backup-failure-alert.service.js';

/**
 * バックアップスケジューラー
 */
export class BackupScheduler {
  private tasks: Map<string, cron.ScheduledTask> = new Map();
  private isRunning = false;

  /**
   * スケジューラーを開始
   */
  async start(): Promise<void> {
    if (this.isRunning) {
      logger?.warn('[BackupScheduler] Already running');
      return;
    }

    this.isRunning = true;
    const config = await BackupConfigLoader.load();
    
    // 各ターゲットのスケジュールを設定
    for (const target of config.targets) {
      if (!target.enabled || !target.schedule) {
        continue;
      }

      const taskId = `${target.kind}-${target.source}`;
      
      // 既存のタスクがあれば削除
      const existingTask = this.tasks.get(taskId);
      if (existingTask) {
        existingTask.stop();
      }

      // スケジュールのバリデーション
      try {
        // node-cronのvalidate関数を使用してスケジュールを検証
        if (!cron.validate(target.schedule)) {
          logger?.warn(
            { taskId, schedule: target.schedule, kind: target.kind, source: target.source },
            '[BackupScheduler] Invalid cron schedule, skipping task'
          );
          continue;
        }
      } catch (error) {
        logger?.error(
          { err: error, taskId, schedule: target.schedule, kind: target.kind, source: target.source },
          '[BackupScheduler] Failed to validate cron schedule, skipping task'
        );
        continue;
      }

      // 新しいタスクを作成
      try {
        const task = cron.schedule(target.schedule, async () => {
          let failure: BackupFailureDetails | undefined;
          try {
            logger?.info(
              { kind: target.kind, source: target.source },
              '[BackupScheduler] Starting scheduled backup'
            );

            const results = await this.executeBackup(config, target);
            const failed = results.filter((result) => !result.success);
            const allFailed = failed.length === results.length;
            if (allFailed || failed.length > 0) {
              failure = {
                targetKind: target.kind,
                failureType: allFailed ? 'all-providers-failed' : 'partial-providers-failed',
                providerCount: results.length,
                failedProviderCount: failed.length,
                failedProviders: [...new Set(failed.map((result) => result.provider))]
              };
            }

            if (allFailed) {
              logger?.error(
                { kind: target.kind, source: target.source },
                '[BackupScheduler] Scheduled backup failed on all providers'
              );
            } else {
              logger?.info(
                { kind: target.kind, source: target.source },
                '[BackupScheduler] Scheduled backup completed'
              );
            }
          } catch (error) {
            failure = { targetKind: target.kind, failureType: 'execution-failed' };
            logger?.error(
              { err: error, kind: target.kind, source: target.source },
              '[BackupScheduler] Scheduled backup failed'
            );
          }
          if (failure) {
            await notifyScheduledBackupFailure(target.source, failure);
          }
        }, {
          scheduled: true,
          timezone: 'Asia/Tokyo'
        });

        this.tasks.set(taskId, task);
        logger?.info(
          { taskId, schedule: target.schedule },
          '[BackupScheduler] Scheduled task registered'
        );
      } catch (error) {
        logger?.error(
          { err: error, taskId, schedule: target.schedule, kind: target.kind, source: target.source },
          '[BackupScheduler] Failed to create scheduled task'
        );
        // エラーが発生しても処理を続行（他のタスクに影響しない）
      }
    }

    logger?.info(
      { taskCount: this.tasks.size },
      '[BackupScheduler] Scheduler started'
    );
  }

  /**
   * スケジューラーを停止
   */
  stop(): void {
    if (!this.isRunning) {
      return;
    }

    for (const [taskId, task] of this.tasks.entries()) {
      task.stop();
      logger?.info({ taskId }, '[BackupScheduler] Task stopped');
    }

    this.tasks.clear();
    this.isRunning = false;
    logger?.info('[BackupScheduler] Scheduler stopped');
  }

  /**
   * スケジュールを再読み込み
   */
  async reload(): Promise<void> {
    this.stop();
    await this.start();
  }

  /**
   * バックアップを実行
   */
  private async executeBackup(
    config: BackupConfig,
    target: BackupConfig['targets'][0]
  ): Promise<BackupExecutionResult[]> {
    // Dropboxのアクセストークン更新時は設定ファイルへ書き戻す（次回以降の実行を安定化）
    // Dropbox専用: options.dropbox.accessToken へ保存
    const onTokenUpdate = async (newToken: string) => {
      const latestConfig = await BackupConfigLoader.load();
      latestConfig.storage.options = {
        ...(latestConfig.storage.options ?? {}),
        dropbox: {
          ...latestConfig.storage.options?.dropbox,
          accessToken: newToken
        }
      };
      await BackupConfigLoader.save(latestConfig);
    };

    // バックアップターゲットを作成（Factoryパターンを使用）
    const backupTarget = BackupTargetFactory.createFromConfig(config, target.kind, target.source, target.metadata);

    const resolvedProviders = resolveBackupProviders({ config, targetConfig: target });
    const { results } = await executeBackupAcrossProviders({
      config,
      targetConfig: target,
      target: backupTarget,
      targetKind: target.kind,
      targetSource: target.source,
      protocol: 'http',
      host: 'localhost',
      onTokenUpdate,
      label: target.metadata?.label as string
    });

    const allFailed = results.every((r) => !r.success);
    if (allFailed) {
      return results;
    }

    await cleanupBackupsAfterManualExecution({
      config,
      targetConfig: target,
      targetKind: target.kind,
      targetSource: target.source,
      protocol: 'http',
      host: 'localhost',
      resolvedProviders,
      results,
      onTokenUpdate,
    });
    return results;
  }
}

// シングルトンインスタンス
let schedulerInstance: BackupScheduler | null = null;

/**
 * バックアップスケジューラーのインスタンスを取得
 */
export function getBackupScheduler(): BackupScheduler {
  if (!schedulerInstance) {
    schedulerInstance = new BackupScheduler();
  }
  return schedulerInstance;
}
