import { dailyDueAt, recoverGmailImport } from './gmail-import-recovery.js';
import cron, { validate } from 'node-cron';
import type { BackupConfig } from '../backup/backup-config.js';
import { BackupHistoryService } from '../backup/backup-history.service.js';
import { logger } from '../../lib/logger.js';
import { ImportHistoryService, STALE_PROCESSING_MINUTES } from './import-history.service.js';
import { buildCsvImportCrons, extractIntervalMinutes, MIN_CSV_IMPORT_INTERVAL_MINUTES } from './import-schedule-policy.js';
import { ImportAlertService } from './import-alert.service.js';
import { CsvDashboardRetentionService } from '../csv-dashboard/csv-dashboard-retention.service.js';
import { CsvDashboardDedupCleanupService } from '../csv-dashboard/csv-dashboard-dedup-cleanup.service.js';
import { CsvDashboardIngestor } from '../csv-dashboard/csv-dashboard-ingestor.js';
import { CsvImportAutoBackupService } from './csv-import-auto-backup.service.js';
import { CsvImportExecutionService } from './csv-import-execution.service.js';
import { ApiError } from '../../lib/errors.js';
import { MeasuringInstrumentLoanRetentionService } from '../measuring-instruments/measuring-instrument-loan-retention.service.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../production-schedule/constants.js';
import { loadBackupConfigWithFkojunstImportScheduleEnsured } from './fkojunst-import-schedule.ensure.js';
import { ProductionScheduleCleanupService } from '../production-schedule/retention/index.js';
import { GmailReauthRequiredError, isInvalidGrantMessage } from '../backup/gmail-oauth.service.js';
import { GmailRateLimitedDeferredError } from '../backup/gmail-request-gate.service.js';
import { GmailImportOrchestrator } from '../backup/gmail-import-orchestrator.js';
import { prisma } from '../../lib/prisma.js';
import { AlertSeverity, AlertChannel, AlertDeliveryStatus } from '@prisma/client';
import { loadAlertsDispatcherConfig, resolveRouteKey } from '../alerts/alerts-config.js';
import crypto from 'crypto';

/**
 * CSVインポートスケジューラー
 */
export class CsvImportScheduler {
  private tasks: Map<string, cron.ScheduledTask[]> = new Map();
  private cleanupTask: cron.ScheduledTask | null = null;
  private csvDashboardRetentionTask: cron.ScheduledTask | null = null;
  private measuringInstrumentLoanRetentionTask: cron.ScheduledTask | null = null;
  private productionScheduleCleanupTask: cron.ScheduledTask | null = null;
  private csvDashboardDedupCleanupTask: cron.ScheduledTask | null = null;
  private isRunning = false;
  private generation = 0;
  private leaderSession = 0;
  private recoveredSession = -1;
  private runningImports: Set<string> = new Set(); // 実行中のインポートID
  private historyService: ImportHistoryService;
  private alertService: ImportAlertService;
  private backupHistoryService: BackupHistoryService;
  private createExecutionService: () => CsvImportExecutionService;
  private createAutoBackupService: () => CsvImportAutoBackupService;
  private createCsvDashboardRetentionService: () => CsvDashboardRetentionService;
  private createMeasuringInstrumentLoanRetentionService: () => MeasuringInstrumentLoanRetentionService;
  private createProductionScheduleCleanupService: () => ProductionScheduleCleanupService;
  private createCsvDashboardDedupCleanupService: () => CsvDashboardDedupCleanupService;
  private gmailOrchestrator: GmailImportOrchestrator;
  private activeGmailCsvRuns = 0;

  constructor(overrides: {
    historyService?: ImportHistoryService;
    alertService?: ImportAlertService;
    backupHistoryService?: BackupHistoryService;
    createExecutionService?: () => CsvImportExecutionService;
    createAutoBackupService?: () => CsvImportAutoBackupService;
    createCsvDashboardRetentionService?: () => CsvDashboardRetentionService;
    createMeasuringInstrumentLoanRetentionService?: () => MeasuringInstrumentLoanRetentionService;
    createProductionScheduleCleanupService?: () => ProductionScheduleCleanupService;
    createCsvDashboardDedupCleanupService?: () => CsvDashboardDedupCleanupService;
  } = {}) {
    this.historyService = new ImportHistoryService();
    this.alertService = new ImportAlertService();
    this.backupHistoryService = new BackupHistoryService();
    this.createExecutionService = () => new CsvImportExecutionService();
    this.createAutoBackupService = () =>
      new CsvImportAutoBackupService({ backupHistoryService: this.backupHistoryService });
    this.createCsvDashboardRetentionService = () => new CsvDashboardRetentionService();
    this.createMeasuringInstrumentLoanRetentionService = () => new MeasuringInstrumentLoanRetentionService();
    this.createProductionScheduleCleanupService = () => new ProductionScheduleCleanupService();
    this.createCsvDashboardDedupCleanupService = () => new CsvDashboardDedupCleanupService();
    this.gmailOrchestrator = new GmailImportOrchestrator({
      runningImports: this.runningImports,
      executeSchedule: async ({ config, importSchedule, isManual }) =>
        this.executeTrackedSingleRun({ config, importSchedule, isManual }),
    });

    if (overrides.historyService) this.historyService = overrides.historyService;
    if (overrides.alertService) this.alertService = overrides.alertService;
    if (overrides.backupHistoryService) this.backupHistoryService = overrides.backupHistoryService;
    if (overrides.createExecutionService) this.createExecutionService = overrides.createExecutionService;
    if (overrides.createAutoBackupService) this.createAutoBackupService = overrides.createAutoBackupService;
    if (overrides.createCsvDashboardRetentionService)
      this.createCsvDashboardRetentionService = overrides.createCsvDashboardRetentionService;
    if (overrides.createMeasuringInstrumentLoanRetentionService)
      this.createMeasuringInstrumentLoanRetentionService = overrides.createMeasuringInstrumentLoanRetentionService;
    if (overrides.createProductionScheduleCleanupService)
      this.createProductionScheduleCleanupService = overrides.createProductionScheduleCleanupService;
    if (overrides.createCsvDashboardDedupCleanupService)
      this.createCsvDashboardDedupCleanupService = overrides.createCsvDashboardDedupCleanupService;
  }

  private hasCsvDashboardTarget(importSchedule: NonNullable<BackupConfig['csvImports']>[0]): boolean {
    return Array.isArray(importSchedule.targets) && importSchedule.targets.some((target) => target.type === 'csvDashboards');
  }

  private isGmailCsvDashboardSchedule(
    config: BackupConfig,
    importSchedule: NonNullable<BackupConfig['csvImports']>[0]
  ): boolean {
    const resolvedProvider = importSchedule.provider ?? config.storage.provider;
    return resolvedProvider === 'gmail' && this.hasCsvDashboardTarget(importSchedule);
  }

  private isGmailImportSchedule(
    config: BackupConfig,
    importSchedule: NonNullable<BackupConfig['csvImports']>[0]
  ): boolean {
    return (importSchedule.provider ?? config.storage.provider) === 'gmail';
  }

  private async executeTrackedSingleRun(
    params: Parameters<CsvImportScheduler['executeSingleRun']>[0]
  ): ReturnType<CsvImportScheduler['executeSingleRun']> {
    const tracked = this.isGmailImportSchedule(params.config, params.importSchedule);
    if (tracked) this.activeGmailCsvRuns += 1;
    try {
      return await this.executeSingleRun(params);
    } finally {
      if (tracked) this.activeGmailCsvRuns = Math.max(0, this.activeGmailCsvRuns - 1);
    }
  }

  private async executeSingleRun(params: {
    config: BackupConfig;
    importSchedule: NonNullable<BackupConfig['csvImports']>[0];
    isManual: boolean;
  }): Promise<{
    employees?: { processed: number; created: number; updated: number };
    items?: { processed: number; created: number; updated: number };
    measuringInstruments?: { processed: number; created: number; updated: number };
    riggingGears?: { processed: number; created: number; updated: number };
    machines?: { processed: number; created: number; updated: number };
    csvDashboards?: Record<
      string,
      { rowsProcessed: number; rowsAdded: number; rowsSkipped: number; debug?: unknown }
    >;
  }> {
    const { config, importSchedule, isManual } = params;
    const taskId = importSchedule.id;
    let historyId: string | undefined;

    try {
      logger?.info(
        { taskId, name: importSchedule.name },
        isManual ? '[CsvImportScheduler] Starting manual CSV import' : '[CsvImportScheduler] Starting scheduled CSV import'
      );

      // インポート履歴を作成（旧形式との互換性のため）
      historyId = await this.historyService.createHistory({
        scheduleId: taskId,
        scheduleName: importSchedule.name,
        employeesPath: importSchedule.employeesPath,
        itemsPath: importSchedule.itemsPath,
      });

      const summary = await this.executeImport(config, importSchedule, isManual);
      if (
        isManual &&
        this.isGmailCsvDashboardSchedule(config, importSchedule) &&
        Object.keys(summary.csvDashboards ?? {}).length === 0
      ) {
        throw new Error('No matching Gmail message found for CSV dashboard import');
      }

      // インポート履歴を完了として更新
      if (historyId) {
        await this.historyService.completeHistory(historyId, summary);
      }

      logger?.info(
        { taskId, name: importSchedule.name },
        isManual ? '[CsvImportScheduler] Manual CSV import completed' : '[CsvImportScheduler] Scheduled CSV import completed'
      );

      // 自動バックアップが有効な場合、バックアップを実行
      if (importSchedule.autoBackupAfterImport?.enabled) {
        try {
          const autoBackupService = this.createAutoBackupService();
          await autoBackupService.execute({
            config,
            importSchedule,
            importSummary: summary,
          });
        } catch (backupError) {
          // バックアップ失敗はログに記録するが、インポート成功は維持
          logger?.error(
            { err: backupError, taskId, name: importSchedule.name },
            '[CsvImportScheduler] Auto backup after import failed'
          );
        }
      }

      // CSVダッシュボードへの取込は、取込ごとの知らせ(csv-feed-freshness-evaluator)が失敗も含めて1本で知らせる。
      if (!this.hasCsvDashboardTarget(importSchedule)) {
        try {
          await this.alertService.notifyRecovered({ scheduleId: taskId, scheduleName: importSchedule.name });
        } catch (noticeError) {
          // 知らせの失敗で、成功した取込を失敗扱いにしない
          logger?.error({ err: noticeError, taskId }, '[CsvImportScheduler] Failed to post CSV import recovery notice');
        }
      }

      return summary;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      let alertMessage = errorMessage;
      if (error instanceof ApiError && error.code === 'CSV_HEADER_MISMATCH') {
        const details = error.details as { missingColumn?: string; internalName?: string; candidates?: string[] } | undefined;
        alertMessage = [
          'CSVインポートが列構成不一致で失敗しました。',
          details?.missingColumn
            ? `不足列: ${details.missingColumn}${details.internalName ? ` (内部名: ${details.internalName})` : ''}`
            : undefined,
          details?.candidates?.length ? `候補: ${details.candidates.join(', ')}` : undefined,
          '対応: CSVヘッダー行を確認し、必要なら管理コンソールで列定義の候補を追加してください。'
        ]
          .filter(Boolean)
          .join(' ');
      }

      // scheduledのみ: Gmail 429クールダウン中は「延期」として扱い、アラート/連続失敗を抑制する
      if (!isManual && error instanceof GmailRateLimitedDeferredError) {
        logger?.warn(
          { taskId, name: importSchedule.name, ...error.toLogFields() },
          '[CsvImportScheduler] Gmail rate limit cooldown active, deferring scheduled import'
        );

        if (historyId) {
          await this.historyService.failHistory(historyId, errorMessage);
        }

        return {};
      }

      logger?.error(
        { err: error, taskId, name: importSchedule.name },
        isManual ? '[CsvImportScheduler] Manual CSV import failed' : '[CsvImportScheduler] Scheduled CSV import failed'
      );

      // Gmail認証切れの検知（定期実行のみ）
      if (!isManual && (error instanceof GmailReauthRequiredError || isInvalidGrantMessage(errorMessage))) {
        try {
          await this.generateGmailOAuthExpiredAlert();
        } catch (alertError) {
          // アラート生成の失敗はログに記録するが、例外は投げない（インポート処理を中断しない）
          logger?.error(
            { err: alertError, taskId },
            '[CsvImportScheduler] Failed to generate Gmail OAuth expired alert'
          );
        }
      }

      // インポート履歴を失敗として更新
      if (historyId) {
        await this.historyService.failHistory(historyId, errorMessage);
      }

      // scheduledのみ: 失敗が続いたらフローティングチャットへ知らせる（手動は画面にエラーが出る）
      // CSVダッシュボードへの取込は、取込ごとの知らせが同じ判定で知らせる。
      if (!isManual && !this.hasCsvDashboardTarget(importSchedule)) {
        try {
          await this.alertService.notifyFailureIfPersistent({
            scheduleId: taskId,
            scheduleName: importSchedule.name,
            errorMessage: alertMessage,
          });
        } catch (noticeError) {
          logger?.error({ err: noticeError, taskId }, '[CsvImportScheduler] Failed to post CSV import failure notice');
        }
      }

      throw error;
    }
  }

  isScheduledGmailRunning() {
    return this.gmailOrchestrator.isRunning();
  }

  async start(): Promise<void> {
    if (this.isRunning) {
      logger?.warn('[CsvImportScheduler] Already running');
      return;
    }

    this.isRunning = true;
    const generation = ++this.generation;
    const session = this.leaderSession;
    const { config } = await loadBackupConfigWithFkojunstImportScheduleEnsured();
    if (!this.isRunning || generation !== this.generation) return;
    const now = new Date();
    const recover = this.recoveredSession !== session;
    this.recoveredSession = session;
    this.gmailOrchestrator.resume(config);
    const recoveries: Promise<void>[] = [];
    // 各CSVインポートスケジュールを設定
    for (const importSchedule of config.csvImports ?? []) {
      if (!importSchedule.enabled || !importSchedule.schedule) {
        continue;
      }

      const taskId = importSchedule.id;
      
      // 既存のタスクがあれば削除
      this.tasks.get(taskId)?.forEach((task) => task.stop());
      const crons = buildCsvImportCrons(importSchedule.schedule, importSchedule.night);

      // cron形式のバリデーション（無効な形式の場合はスキップ）
      try {
        // node-cronのバリデーションを試行
        if (!crons || !validate(importSchedule.schedule) || (importSchedule.night && !crons.every(validate))) {
          logger?.warn(
            { taskId, name: importSchedule.name, schedule: importSchedule.schedule },
            '[CsvImportScheduler] Invalid cron schedule format, skipping'
          );
          continue;
        }
      } catch (error) {
        logger?.warn(
          { err: error, taskId, name: importSchedule.name, schedule: importSchedule.schedule },
          '[CsvImportScheduler] Invalid cron schedule format, skipping'
        );
        continue;
      }

      const intervalMinutes = extractIntervalMinutes(importSchedule.schedule);
      if (intervalMinutes !== null && intervalMinutes < MIN_CSV_IMPORT_INTERVAL_MINUTES) {
        logger?.warn(
          { taskId, name: importSchedule.name, schedule: importSchedule.schedule, intervalMinutes },
          '[CsvImportScheduler] Schedule interval is too short, skipping'
        );
        continue;
      }

      // 新しいタスクを作成
      const run = async () => {
        if (!this.isRunning || generation !== this.generation) return;
        if (this.isGmailCsvDashboardSchedule(config, importSchedule)) {
          return this.gmailOrchestrator.runCycle({ config, triggerScheduleId: taskId, isManual: false });
        }
        if (this.runningImports.has(taskId)) {
          logger?.warn(
            { taskId, name: importSchedule.name },
            '[CsvImportScheduler] Import already running, skipping'
          );
          return;
        }

        this.runningImports.add(taskId);
        try {
          await this.executeTrackedSingleRun({ config, importSchedule, isManual: false });
        } finally {
          this.runningImports.delete(taskId);
          this.gmailOrchestrator.resume();
        }
      };
      const tasks = crons.map((schedule) => cron.schedule(schedule, run, {
        scheduled: true,
        timezone: 'Asia/Tokyo'
      }));

      this.tasks.set(taskId, tasks);
      if (recover && this.isGmailCsvDashboardSchedule(config, importSchedule)) {
        const due = dailyDueAt(now, importSchedule.schedule, importSchedule.night);
        if (due) recoveries.push(recoverGmailImport(taskId, due, {
          active: () => session === this.leaderSession,
          running: () => this.runningImports.has(taskId),
          enqueue: () => void this.gmailOrchestrator.enqueue(taskId)
        }));
      }
      logger?.info(
        { taskId, name: importSchedule.name, schedule: importSchedule.schedule },
        '[CsvImportScheduler] Scheduled task registered'
      );
    }

    logger?.info(
      { taskCount: this.tasks.size },
      '[CsvImportScheduler] Scheduler started'
    );

    await Promise.all(recoveries);
    if (!this.isRunning || generation !== this.generation) return;
    try {
      await this.historyService.failStaleProcessingHistory?.({ staleMinutes: STALE_PROCESSING_MINUTES });
    } catch (error) {
      logger?.warn({ err: error }, '[CsvImportScheduler] Failed to auto-fail stale PROCESSING histories on startup');
    }
    if (!this.isRunning || generation !== this.generation) return;
    // 履歴クリーンアップJobを開始
    await this.startCleanupJob(config);
    
    // CSVダッシュボードレテンション削除Jobを開始
    await this.startCsvDashboardRetentionJob();

    // 計測機器持出返却イベントの年次削除Jobを開始
    await this.startMeasuringInstrumentLoanRetentionJob();

    // 生産スケジュール日次クリーンアップJobを開始
    await this.startProductionScheduleCleanupJob();
    // CSVダッシュボード共通DEDUP収束Jobを開始
    await this.startCsvDashboardDedupCleanupJob();
  }

  /**
   * 履歴クリーンアップJobを開始
   */
  private async startCleanupJob(config: BackupConfig): Promise<void> {
    // 既存のクリーンアップタスクがあれば停止
    if (this.cleanupTask) {
      this.cleanupTask.stop();
      this.cleanupTask = null;
    }

    // 設定がない場合はスキップ
    if (!config.csvImportHistory) {
      logger?.info('[CsvImportScheduler] No CSV import history cleanup configuration');
      return;
    }

    const { retentionDays = 90, cleanupSchedule = '0 2 * * *' } = config.csvImportHistory;

    // cron形式のバリデーション
    try {
      if (!validate(cleanupSchedule)) {
        logger?.warn(
          { schedule: cleanupSchedule },
          '[CsvImportScheduler] Invalid cleanup schedule format, skipping'
        );
        return;
      }
    } catch (error) {
      logger?.warn(
        { err: error, schedule: cleanupSchedule },
        '[CsvImportScheduler] Invalid cleanup schedule format, skipping'
      );
      return;
    }

    // クリーンアップタスクを作成
    this.cleanupTask = cron.schedule(cleanupSchedule, async () => {
      try {
        logger?.info(
          { retentionDays },
          '[CsvImportScheduler] Starting history cleanup'
        );

        let staleFailedCount: number | undefined;
        try {
          staleFailedCount = await this.historyService.failStaleProcessingHistory?.({ staleMinutes: STALE_PROCESSING_MINUTES });
        } catch (error) {
          logger?.warn({ err: error }, '[CsvImportScheduler] Failed to auto-fail stale PROCESSING histories');
        }
        const deletedCount = await this.historyService.cleanupOldHistory(retentionDays);

        logger?.info(
          { deletedCount, retentionDays, staleFailedCount },
          '[CsvImportScheduler] History cleanup completed'
        );
      } catch (error) {
        logger?.error(
          { err: error },
          '[CsvImportScheduler] History cleanup failed'
        );
      }
    }, {
      scheduled: true,
      timezone: 'Asia/Tokyo'
    });

    logger?.info(
      { schedule: cleanupSchedule, retentionDays },
      '[CsvImportScheduler] History cleanup job registered'
    );
  }

  /**
   * CSVダッシュボードレテンション削除Jobを開始
   */
  private async startCsvDashboardRetentionJob(): Promise<void> {
    // 既存のレテンション削除タスクがあれば停止
    if (this.csvDashboardRetentionTask) {
      this.csvDashboardRetentionTask.stop();
      this.csvDashboardRetentionTask = null;
    }

    // デフォルトスケジュール: 毎月1日の2時（前月分を削除）
    const retentionSchedule = '0 2 1 * *';

    // cron形式のバリデーション
    try {
      if (!validate(retentionSchedule)) {
        logger?.warn(
          { schedule: retentionSchedule },
          '[CsvImportScheduler] Invalid CSV dashboard retention schedule format, skipping'
        );
        return;
      }
    } catch (error) {
      logger?.warn(
        { err: error, schedule: retentionSchedule },
        '[CsvImportScheduler] Invalid CSV dashboard retention schedule format, skipping'
      );
      return;
    }

    // レテンション削除タスクを作成
    this.csvDashboardRetentionTask = cron.schedule(retentionSchedule, async () => {
      try {
        logger?.info(
          '[CsvImportScheduler] Starting CSV dashboard retention cleanup'
        );

        const retentionService = this.createCsvDashboardRetentionService();
        const { deletedRows, deletedIngestRuns, deletedFiles, deletedSize } =
          await retentionService.cleanup();

        logger?.info(
          { deletedRows, deletedIngestRuns, deletedFiles, deletedSize },
          '[CsvImportScheduler] CSV dashboard retention cleanup completed'
        );
      } catch (error) {
        logger?.error(
          { err: error },
          '[CsvImportScheduler] CSV dashboard retention cleanup failed'
        );
      }
    }, {
      scheduled: true,
      timezone: 'Asia/Tokyo'
    });

    logger?.info(
      { schedule: retentionSchedule },
      '[CsvImportScheduler] CSV dashboard retention job registered'
    );
  }

  /**
   * 計測機器持出返却イベントの年次削除Jobを開始
   */
  private async startMeasuringInstrumentLoanRetentionJob(): Promise<void> {
    if (this.measuringInstrumentLoanRetentionTask) {
      this.measuringInstrumentLoanRetentionTask.stop();
      this.measuringInstrumentLoanRetentionTask = null;
    }

    // 1月中の2:30に実行（年次削除）
    const retentionSchedule = '30 2 1 1 *';

    try {
      if (!validate(retentionSchedule)) {
        logger?.warn(
          { schedule: retentionSchedule },
          '[CsvImportScheduler] Invalid measuring instrument retention schedule format, skipping'
        );
        return;
      }
    } catch (error) {
      logger?.warn(
        { err: error, schedule: retentionSchedule },
        '[CsvImportScheduler] Invalid measuring instrument retention schedule format, skipping'
      );
      return;
    }

    this.measuringInstrumentLoanRetentionTask = cron.schedule(retentionSchedule, async () => {
      try {
        logger?.info(
          '[CsvImportScheduler] Starting measuring instrument loan retention cleanup'
        );

        const retentionService = this.createMeasuringInstrumentLoanRetentionService();
        const { deletedEvents, twoYearsAgo } = await retentionService.cleanupTwoYearsAgo();

        logger?.info(
          { deletedEvents, twoYearsAgo },
          '[CsvImportScheduler] Measuring instrument loan retention cleanup completed'
        );
      } catch (error) {
        logger?.error(
          { err: error },
          '[CsvImportScheduler] Measuring instrument loan retention cleanup failed'
        );
      }
    }, {
      scheduled: true,
      timezone: 'Asia/Tokyo'
    });

    logger?.info(
      { schedule: retentionSchedule },
      '[CsvImportScheduler] Measuring instrument loan retention job registered'
    );
  }

  /**
   * 生産スケジュール（CSVダッシュボード）の日次クリーンアップJobを開始
   * - 1年超過データの削除
   * - 重複loserの削除
   */
  private async startProductionScheduleCleanupJob(): Promise<void> {
    if (this.productionScheduleCleanupTask) {
      this.productionScheduleCleanupTask.stop();
      this.productionScheduleCleanupTask = null;
    }

    // デフォルト: 毎日 02:10（Asia/Tokyo）
    const cleanupSchedule = '10 2 * * *';

    try {
      if (!validate(cleanupSchedule)) {
        logger?.warn(
          { schedule: cleanupSchedule },
          '[CsvImportScheduler] Invalid production schedule cleanup schedule format, skipping'
        );
        return;
      }
    } catch (error) {
      logger?.warn(
        { err: error, schedule: cleanupSchedule },
        '[CsvImportScheduler] Invalid production schedule cleanup schedule format, skipping'
      );
      return;
    }

    this.productionScheduleCleanupTask = cron.schedule(
      cleanupSchedule,
      async () => {
        try {
          logger?.info('[CsvImportScheduler] Starting production schedule cleanup');
          const cleanupService = this.createProductionScheduleCleanupService();
          const result = await cleanupService.runDailyCleanup({
            csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
          });
          logger?.info(
            result,
            '[CsvImportScheduler] Production schedule cleanup completed'
          );
        } catch (error) {
          logger?.error(
            { err: error },
            '[CsvImportScheduler] Production schedule cleanup failed'
          );
        }
      },
      { scheduled: true, timezone: 'Asia/Tokyo' }
    );

    logger?.info(
      { schedule: cleanupSchedule },
      '[CsvImportScheduler] Production schedule cleanup job registered'
    );
  }

  /**
   * CSVダッシュボード（DEDUP）の日次収束クリーンアップJobを開始
   * - Production Schedule は専用Jobを維持するため除外
   */
  private async startCsvDashboardDedupCleanupJob(): Promise<void> {
    if (this.csvDashboardDedupCleanupTask) {
      this.csvDashboardDedupCleanupTask.stop();
      this.csvDashboardDedupCleanupTask = null;
    }

    // デフォルト: 毎日 02:40（Asia/Tokyo）
    const cleanupSchedule = '40 2 * * *';
    try {
      if (!validate(cleanupSchedule)) {
        logger?.warn(
          { schedule: cleanupSchedule },
          '[CsvImportScheduler] Invalid csv dashboard dedup cleanup schedule format, skipping'
        );
        return;
      }
    } catch (error) {
      logger?.warn(
        { err: error, schedule: cleanupSchedule },
        '[CsvImportScheduler] Invalid csv dashboard dedup cleanup schedule format, skipping'
      );
      return;
    }

    this.csvDashboardDedupCleanupTask = cron.schedule(
      cleanupSchedule,
      async () => {
        // 2026-10-24: 05:20 JST に Pi5 全体が止まったため、負荷を下げる修正が入るまで既定で止める
        if (process.env.CSV_DASHBOARD_NIGHTLY_DEDUP_ENABLED !== 'true') {
          logger?.warn(
            '[CsvImportScheduler] Nightly csv dashboard dedup cleanup is paused (set CSV_DASHBOARD_NIGHTLY_DEDUP_ENABLED=true to run)'
          );
          return;
        }
        const todayJst = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(new Date());
        const deadline = new Date(`${todayJst}T05:30:00+09:00`);
        try {
          const dashboards = await prisma.csvDashboard.findMany({
            where: {
              enabled: true,
              ingestMode: 'DEDUP',
              NOT: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID },
            },
            select: {
              id: true,
              name: true,
              dedupKeyColumns: true,
            },
          });
          if (dashboards.length === 0) {
            logger?.info('[CsvImportScheduler] No DEDUP csv dashboards for nightly cleanup');
            return;
          }

          logger?.info(
            { dashboardCount: dashboards.length },
            '[CsvImportScheduler] Starting nightly csv dashboard dedup convergence cleanup'
          );
          const cleanupService = this.createCsvDashboardDedupCleanupService();
          for (const dashboard of dashboards) {
            if (Date.now() >= deadline.getTime()) {
              logger?.warn(
                { deadline, dashboardId: dashboard.id },
                '[CsvImportScheduler] Nightly dedup cleanup deadline reached; skipping remaining dashboards'
              );
              break;
            }
            const startedAt = Date.now();
            try {
              const keyColumns = dashboard.dedupKeyColumns.filter((v) => v.trim().length > 0);
              if (keyColumns.length === 0) {
                logger?.warn(
                  { dashboardId: dashboard.id, dashboardName: dashboard.name },
                  '[CsvImportScheduler] Skip nightly dedup cleanup: dedupKeyColumns is empty'
                );
                continue;
              }
              const result = await cleanupService.deleteDuplicateLosersGlobally({
                csvDashboardId: dashboard.id,
                deadline,
                keyColumns,
                winnerOrder: CsvDashboardIngestor.buildDedupWinnerOrder({
                  isProductionScheduleDashboard: false,
                  dashboardId: dashboard.id
                }),
              });
              logger?.info(
                {
                  dashboardId: dashboard.id,
                  dashboardName: dashboard.name,
                  keyColumns,
                  deletedCount: result.deletedCount,
                  stoppedReason: result.stoppedReason,
                  scans: result.scans,
                  elapsedMs: Date.now() - startedAt,
                },
                '[CsvImportScheduler] Nightly csv dashboard dedup cleanup completed'
              );
            } catch (error) {
              logger?.error(
                { err: error, dashboardId: dashboard.id, dashboardName: dashboard.name, elapsedMs: Date.now() - startedAt },
                '[CsvImportScheduler] Nightly csv dashboard dedup cleanup failed for dashboard'
              );
            }
          }
        } catch (error) {
          logger?.error(
            { err: error },
            '[CsvImportScheduler] Nightly csv dashboard dedup cleanup failed'
          );
        }
      },
      { scheduled: true, timezone: 'Asia/Tokyo' }
    );

    logger?.info(
      { schedule: cleanupSchedule },
      '[CsvImportScheduler] CSV dashboard dedup cleanup job registered'
    );
  }

  /**
   * スケジューラーを停止
   */
  stop(reloading = false): void {
    if (!reloading) this.leaderSession++;
    // Another leader takes over the schedule, so runs waiting here would be duplicates later.
    this.gmailOrchestrator.stop(!reloading);
    if (!this.isRunning) {
      return;
    }

    for (const [taskId, tasks] of this.tasks.entries()) {
      tasks.forEach((task) => task.stop());
      logger?.info({ taskId }, '[CsvImportScheduler] Task stopped');
    }

    // クリーンアップタスクを停止
    if (this.cleanupTask) {
      this.cleanupTask.stop();
      this.cleanupTask = null;
      logger?.info('[CsvImportScheduler] Cleanup task stopped');
    }

    // CSVダッシュボードレテンション削除タスクを停止
    if (this.csvDashboardRetentionTask) {
      this.csvDashboardRetentionTask.stop();
      this.csvDashboardRetentionTask = null;
      logger?.info('[CsvImportScheduler] CSV dashboard retention task stopped');
    }

    // 生産スケジュール日次クリーンアップタスクを停止
    if (this.productionScheduleCleanupTask) {
      this.productionScheduleCleanupTask.stop();
      this.productionScheduleCleanupTask = null;
      logger?.info('[CsvImportScheduler] Production schedule cleanup task stopped');
    }
    if (this.csvDashboardDedupCleanupTask) {
      this.csvDashboardDedupCleanupTask.stop();
      this.csvDashboardDedupCleanupTask = null;
      logger?.info('[CsvImportScheduler] CSV dashboard dedup cleanup task stopped');
    }

    this.tasks.clear();
    this.isRunning = false;
    logger?.info('[CsvImportScheduler] Scheduler stopped');
  }

  /**
   * スケジュールを再読み込み
   */
  async reload(): Promise<void> {
    if (!this.isRunning) return;
    this.stop(true);
    await this.start();
  }

  /**
   * 手動でインポートを実行
   */
  isImportRunning(importId: string): boolean {
    return this.runningImports.has(importId);
  }

  isGmailImportRunning(): boolean {
    return this.activeGmailCsvRuns > 0;
  }

  async runImport(importId: string): Promise<Awaited<ReturnType<CsvImportScheduler['executeSingleRun']>>> {
    const { config } = await loadBackupConfigWithFkojunstImportScheduleEnsured();
    const importSchedule = config.csvImports?.find(imp => imp.id === importId);
    
    if (!importSchedule) {
      throw new Error(`CSV import schedule not found: ${importId}`);
    }

    if (!importSchedule.enabled) {
      throw new Error(`CSV import schedule is disabled: ${importId}`);
    }

    // 既に実行中の場合はエラー
    if (this.runningImports.has(importId)) {
      throw new Error(`CSV import is already running: ${importId}`);
    }

    this.runningImports.add(importId);
    try {
      return await this.executeTrackedSingleRun({ config, importSchedule, isManual: true });
    } finally {
      this.runningImports.delete(importId);
      this.gmailOrchestrator.resume();
    }
  }

  /**
   * CSVインポートを実行（リトライ機能付き）
   * @param skipRetry 手動実行の場合はtrueを指定してリトライをスキップ
   */
  private async executeImport(
    config: BackupConfig,
    importSchedule: NonNullable<BackupConfig['csvImports']>[0],
    skipRetry = false
  ) {
    const executionService = this.createExecutionService();
    return await executionService.execute({ config, importSchedule, skipRetry });
  }

  /**
   * Gmail認証切れアラートを生成（定期実行時のみ）
   */
  private async generateGmailOAuthExpiredAlert(): Promise<void> {
    const alertType = 'gmail-oauth-expired';
    const message = 'Gmail認証が切れています。管理コンソールの「OAuth認証」を実行してください。';
    const alertId = crypto.randomUUID();
    const timestamp = new Date();

    try {
      const config = await loadAlertsDispatcherConfig();
      const routeKey = resolveRouteKey(alertType, config.routing);

      // アラートをDBに作成
      await prisma.alert.create({
        data: {
          id: alertId,
          type: alertType,
          severity: AlertSeverity.WARNING,
          message,
          timestamp,
          acknowledged: false,
          fingerprint: crypto.createHash('sha256').update(`${alertType}:${message}`).digest('hex')
        }
      });

      // AlertDeliveryを作成（Dispatcherが配送する）
      await prisma.alertDelivery.create({
        data: {
          alertId,
          channel: AlertChannel.SLACK,
          routeKey,
          status: AlertDeliveryStatus.PENDING,
          attemptCount: 0
        }
      });

      logger?.info(
        { alertId, routeKey },
        '[CsvImportScheduler] Gmail OAuth expired alert generated'
      );
    } catch (error) {
      logger?.error(
        { err: error, alertId },
        '[CsvImportScheduler] Failed to create Gmail OAuth expired alert'
      );
      throw error;
    }
  }

}

// シングルトンインスタンス
let schedulerInstance: CsvImportScheduler | null = null;

/**
 * CSVインポートスケジューラーのインスタンスを取得
 */
export function getCsvImportScheduler(): CsvImportScheduler {
  if (!schedulerInstance) {
    schedulerInstance = new CsvImportScheduler();
  }
  return schedulerInstance;
}
