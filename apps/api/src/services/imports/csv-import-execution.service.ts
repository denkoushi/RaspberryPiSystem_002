import { runWithGmailSenderVerification } from '../gmail/gmail-sender-verification-session.js';
import { DScheduleMinutesContentError, getDScheduleMinutesGmailIngestionService, type DScheduleMinutesCycleSummary, type DScheduleMinutesGmailIngestionService } from '../production-schedule/d-schedule-minutes/d-schedule-minutes-gmail-ingestion.service.js';
import { createHash } from 'crypto';
import { getProcedureMaterialGmailIngestionService, type ProcedureMaterialCycleSummary, type ProcedureMaterialGmailIngestionService } from '../assembly/procedure-material-gmail-ingestion.service.js';
import { BackupConfigLoader } from '../backup/backup-config.loader.js';
import type { BackupConfig } from '../backup/backup-config.js';
import { StorageProviderFactory } from '../backup/storage-provider-factory.js';
import type { StorageProvider } from '../backup/storage/storage-provider.interface.js';
import { logger } from '../../lib/logger.js';
import { processCsvImportFromTargets } from './csv-import-process.service.js';
import type { CsvImportTarget } from './csv-importer.types.js';
import { CsvDashboardImportService } from '../csv-dashboard/csv-dashboard-import.service.js';
import { CsvImportSourceService } from './csv-import-source.service.js';
import { CsvImportConfigService } from './csv-import-config.service.js';
import { GmailRateLimitedDeferredError } from '../backup/gmail-request-gate.service.js';
import { ActualHoursImportOrchestratorService } from '../production-schedule/actual-hours/actual-hours-import-orchestrator.service.js';
import { getItemInventoryServices } from '../item-inventory/item-inventory-service.factory.js';
import type {
  ItemInventoryCycleSummary,
  ItemInventoryGmailIngestionService,
} from '../item-inventory/item-inventory-gmail-ingestion.service.js';
import { D_SCHEDULE_MINUTES_GMAIL_SUBJECT, ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS, MACHINE_SIGNAL_GMAIL_SUBJECT, PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKENS } from '../gmail/gmail-subject-reservation.policy.js';
import {
  getMachineSignalGmailIngestionService,
  type MachineSignalGmailCycleSummary,
  type MachineSignalGmailIngestionService,
} from '../machine-signal/machine-signal-gmail-ingestion.service.js';

export type CsvImportExecutionSummary = {
  employees?: { processed: number; created: number; updated: number };
  items?: { processed: number; created: number; updated: number };
  measuringInstruments?: { processed: number; created: number; updated: number };
  riggingGears?: { processed: number; created: number; updated: number };
  machines?: { processed: number; created: number; updated: number };
  csvDashboards?: Record<string, { rowsProcessed: number; rowsAdded: number; rowsSkipped: number }>;
  productionActualHours?: {
    rowsProcessed: number;
    rowsInserted: number;
    rowsIgnored: number;
    sourceRows: number;
    candidateKeys: number;
    canonicalCreated: number;
    canonicalUpdated: number;
    canonicalSkipped: number;
    totalRows: number;
    totalRawRows: number;
    excludedRecentRows: number;
    excludedOutlierRows: number;
    excludedPreFlaggedRows: number;
    featureKeyCount: number;
  };
  procedureMaterialGmail?: ProcedureMaterialCycleSummary;
  itemInventoryGmail?: ItemInventoryCycleSummary;
  dScheduleMinutesGmail?: DScheduleMinutesCycleSummary;
  machineSignalGmail?: MachineSignalGmailCycleSummary;
};

type LoggerLike = {
  info?: (obj: unknown, msg: string) => void;
  warn?: (obj: unknown, msg: string) => void;
  error?: (obj: unknown, msg: string) => void;
};

export interface BackupConfigStore {
  load(): Promise<BackupConfig>;
  save(config: BackupConfig): Promise<void>;
}

export interface StorageProviderFactoryLike {
  createFromConfig(
    config: BackupConfig,
    requestProtocol?: string,
    requestHost?: string,
    onTokenUpdate?: (token: string) => Promise<void>,
    options?: { allowFallbackToLocal?: boolean; gmailAllowWait?: boolean }
  ): Promise<StorageProvider>;
}

type ProcessCsvImportFromTargetsFn = typeof processCsvImportFromTargets;

function resolveImportMetadataLocationKey(metadata: unknown): string {
  if (!metadata || typeof metadata !== 'object') {
    return 'default';
  }
  const locationKey = (metadata as { locationKey?: unknown }).locationKey;
  if (typeof locationKey === 'string' && locationKey.trim().length > 0) {
    return locationKey.trim();
  }
  return 'default';
}

type CsvImportExecutionDeps = {
  configStore: BackupConfigStore;
  storageProviderFactory: StorageProviderFactoryLike;
  createCsvImportSourceService: () => CsvImportSourceService;
  createCsvDashboardImportService: () => CsvDashboardImportService;
  createCsvImportConfigService: () => CsvImportConfigService;
  createProcedureMaterialGmailIngestionService: () => Pick<ProcedureMaterialGmailIngestionService, 'runOnce'>;
  createItemInventoryGmailIngestionService: () => ItemInventoryGmailIngestionService;
  createDScheduleMinutesGmailIngestionService: () => Pick<DScheduleMinutesGmailIngestionService, 'runOnce'>;
  createMachineSignalGmailIngestionService: () => Pick<MachineSignalGmailIngestionService, 'runOnce'>;
  processCsvImportFromTargets: ProcessCsvImportFromTargetsFn;
  logger: LoggerLike;
};

export class CsvImportExecutionService {
  private readonly deps: CsvImportExecutionDeps;

  constructor(overrides: Partial<CsvImportExecutionDeps> = {}) {
    this.deps = {
      configStore: {
        load: BackupConfigLoader.load,
        save: BackupConfigLoader.save,
      },
      storageProviderFactory: {
        createFromConfig: (
          config: BackupConfig,
          requestProtocol?: string,
          requestHost?: string,
          onTokenUpdate?: (token: string) => Promise<void>,
          options?: { allowFallbackToLocal?: boolean; gmailAllowWait?: boolean }
        ) => StorageProviderFactory.createFromConfig(config, requestProtocol, requestHost, onTokenUpdate, options),
      },
      createCsvImportSourceService: () => new CsvImportSourceService(),
      createCsvDashboardImportService: () => new CsvDashboardImportService(),
      createCsvImportConfigService: () => new CsvImportConfigService(),
      createProcedureMaterialGmailIngestionService: getProcedureMaterialGmailIngestionService,
      createItemInventoryGmailIngestionService: () => getItemInventoryServices().ingestion,
      createDScheduleMinutesGmailIngestionService: getDScheduleMinutesGmailIngestionService,
      createMachineSignalGmailIngestionService: getMachineSignalGmailIngestionService,
      processCsvImportFromTargets,
      logger,
      ...overrides,
    };
  }

  /**
   * CSVインポートを実行（リトライ機能付き）
   * @param skipRetry 手動実行の場合はtrueを指定してリトライをスキップ
   */
  async execute(params: {
    config: BackupConfig;
    importSchedule: NonNullable<BackupConfig['csvImports']>[0];
    skipRetry?: boolean;
  }): Promise<CsvImportExecutionSummary> {
    if ((params.importSchedule.provider ?? params.config.storage.provider) !== 'gmail') return this.executeInSession(params);
    return runWithGmailSenderVerification(params.config, async () => {
      if (params.config.gmailIngestSenderPolicy?.allowedSenderDomains.length === 0) return {};
      return this.executeInSession(params);
    });
  }

  private async executeInSession(params: Parameters<CsvImportExecutionService['execute']>[0]): Promise<CsvImportExecutionSummary> {
    const { config, importSchedule, skipRetry = false } = params;

    // プロバイダーを決定（スケジュール固有のプロバイダーまたは全体設定）
    const provider = importSchedule.provider || config.storage.provider;

    if (provider !== 'dropbox' && provider !== 'gmail') {
      throw new Error(`CSV import requires Dropbox or Gmail storage provider, but got: ${provider}`);
    }

    // 手動実行の場合はリトライをスキップして直接実行
    if (skipRetry) {
      return await this.executeAttempt(config, importSchedule, provider, { gmailAllowWait: true, manual: true });
    }

    // リトライ設定
    const retryConfig = importSchedule.retryConfig || {
      maxRetries: 3,
      retryInterval: 60,
      exponentialBackoff: true,
    };

    // リトライロジックでインポートを実行
    let lastError: Error | undefined;
    const minutesContentFailures: string[] = [];
    for (let attempt = 0; attempt <= retryConfig.maxRetries; attempt++) {
      try {
        const result = await this.executeAttempt(config, importSchedule, provider, { gmailAllowWait: false, manual: false });
        // A retry can resolve transient failures after permanent bad mail has been marked read.
        if (minutesContentFailures.length > 0) throw new DScheduleMinutesContentError(minutesContentFailures);
        return result;
      } catch (error) {
        // 429クールダウンは「待つ/延期」すべき状態なので、ここで汎用Errorに包まず上位へ伝播させる
        if (error instanceof GmailRateLimitedDeferredError) {
          throw error;
        }
        if (error instanceof DScheduleMinutesContentError) {
          if (error.retryableFailures.length === 0) throw error;
          minutesContentFailures.push(...error.permanentFailures);
        }
        lastError = error instanceof Error ? error : new Error(String(error));

        if (attempt < retryConfig.maxRetries) {
          const delay = retryConfig.exponentialBackoff
            ? retryConfig.retryInterval * Math.pow(2, attempt)
            : retryConfig.retryInterval;

          this.deps.logger?.warn?.(
            {
              attempt: attempt + 1,
              maxRetries: retryConfig.maxRetries,
              delay,
              error: lastError.message,
            },
            '[CsvImportScheduler] Import attempt failed, retrying'
          );

          await new Promise((resolve) => setTimeout(resolve, delay * 1000));
        }
      }
    }

    // すべてのリトライが失敗した場合
    if (minutesContentFailures.length > 0) {
      throw new DScheduleMinutesContentError(minutesContentFailures, [lastError?.message ?? 'Import failed']);
    }
    throw new Error(`CSV import failed after ${retryConfig.maxRetries + 1} attempts: ${lastError?.message}`);
  }

  /**
   * CSVインポートの1回の試行を実行
   */
  private async executeAttempt(
    config: BackupConfig,
    importSchedule: NonNullable<BackupConfig['csvImports']>[0],
    provider: 'dropbox' | 'gmail',
    opts: { gmailAllowWait: boolean; manual: boolean }
  ): Promise<CsvImportExecutionSummary> {
    // ストレージプロバイダーを作成（Factoryパターンを使用）
    const protocol = 'http'; // スケジューラー内ではプロトコルは不要
    const host = 'localhost:8080'; // スケジューラー内ではホストは不要

    // トークン更新コールバック（provider別名前空間へ保存）
    const onTokenUpdate = async (token: string) => {
      const latestConfig = await this.deps.configStore.load();
      // NOTE: global provider(dropbox)運用でも、CSV import provider(gmail)のトークン更新を保存できるようにする
      if (provider === 'gmail') {
        latestConfig.storage.options = {
          ...(latestConfig.storage.options || {}),
          gmail: {
            ...latestConfig.storage.options?.gmail,
            accessToken: token,
          },
        };
      } else if (provider === 'dropbox') {
        latestConfig.storage.options = {
          ...(latestConfig.storage.options || {}),
          dropbox: {
            ...latestConfig.storage.options?.dropbox,
            accessToken: token,
          },
        };
      }
      await this.deps.configStore.save(latestConfig);
      this.deps.logger?.info?.({ provider }, '[CsvImportScheduler] Access token updated');
    };

    // ターゲットを取得（新形式優先、旧形式は変換）
    let targets: CsvImportTarget[] = [];
    if (importSchedule.targets && importSchedule.targets.length > 0) {
      targets = importSchedule.targets;
    } else {
      // 旧形式から新形式へ変換
      if (importSchedule.employeesPath) {
        targets.push({ type: 'employees', source: importSchedule.employeesPath });
      }
      if (importSchedule.itemsPath) {
        targets.push({ type: 'items', source: importSchedule.itemsPath });
      }
    }

    if (targets.length === 0) {
      throw new Error('No CSV import targets specified in import schedule');
    }

    const configService = this.deps.createCsvImportConfigService();
    const filteredTargets: CsvImportTarget[] = [];
    for (const target of targets) {
      if (
        target.type === 'csvDashboards' ||
        target.type === 'itemInventoryGmail' ||
        target.type === 'machineSignalGmail' ||
        target.type === 'procedureMaterialGmail' || target.type === 'dScheduleMinutesGmail'
      ) {
        filteredTargets.push(target);
        continue;
      }
      const config = await configService.getEffectiveConfig(target.type);
      if (config && !config.allowedScheduledImport) {
        this.deps.logger?.warn?.(
          { type: target.type },
          '[CsvImportScheduler] Scheduled import disabled by config, skipping target'
        );
        continue;
      }
      filteredTargets.push(target);
    }

    if (filteredTargets.length === 0) {
      this.deps.logger?.warn?.({}, '[CsvImportScheduler] All targets are skipped by config');
      return {};
    }

    targets = filteredTargets;

    // CSVダッシュボード用のターゲットと通常のインポート用のターゲットを分離
    const csvDashboardTargets = targets.filter((t) => t.type === 'csvDashboards');
    const productionActualHoursTargets = targets.filter((t) => t.type === 'productionActualHours');
    const itemInventoryTargets = targets.filter((t) => t.type === 'itemInventoryGmail');
    const procedureMaterialTargets = targets.filter((t) => t.type === 'procedureMaterialGmail');
    const machineSignalTargets = targets.filter((t) => t.type === 'machineSignalGmail');
    const importTargets = targets.filter(
      (t) =>
        t.type !== 'csvDashboards' &&
        t.type !== 'productionActualHours' &&
        t.type !== 'itemInventoryGmail' &&
        t.type !== 'machineSignalGmail' &&
        t.type !== 'procedureMaterialGmail' && t.type !== 'dScheduleMinutesGmail'
    );

    if (itemInventoryTargets.length > 0 && provider !== 'gmail') {
      throw new Error('itemInventoryGmail import requires Gmail storage provider');
    }
    if (machineSignalTargets.length > 0 && provider !== 'gmail') {
      throw new Error('machineSignalGmail import requires Gmail storage provider');
    }

    if (procedureMaterialTargets.length > 0 && provider !== 'gmail') {
      throw new Error('procedureMaterialGmail import requires Gmail storage provider');
    }

    // The JSON+JPEG intake uses its Gmail client directly. Do not create a
    // CSV storage provider, or pass the special target to the CSV parser, when
    // this schedule contains only the inventory intake target.
    const storageProvider = targets.some(
      (target) => target.type !== 'itemInventoryGmail' && target.type !== 'machineSignalGmail' && target.type !== 'procedureMaterialGmail' && target.type !== 'dScheduleMinutesGmail'
    )
      ? await this.deps.storageProviderFactory.createFromConfig(
        {
          ...config,
          storage: {
            ...config.storage,
            provider,
          },
        },
        protocol,
        host,
        onTokenUpdate,
        { allowFallbackToLocal: provider !== 'gmail', gmailAllowWait: opts.gmailAllowWait }
      )
      : undefined;

    let procedureMaterialResult: ProcedureMaterialCycleSummary | undefined;
    if (procedureMaterialTargets.length > 0) {
      if (procedureMaterialTargets.some((target) => target.source !== PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKENS[0])) {
        throw new Error('要領書の素材の件名は[Procedure-material]で固定です');
      }
      const settings = config.procedureMaterialGmailIngest ?? { enabled: false, subjectTokens: [...PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKENS], allowedSenderDomains: ['thkintechs.co.jp'] };
      const fromEmail = typeof importSchedule.metadata?.procedureMaterialFromEmail === 'string'
        ? importSchedule.metadata.procedureMaterialFromEmail : settings.fromEmail;
      procedureMaterialResult = await this.deps.createProcedureMaterialGmailIngestionService().runOnce({
        config: { ...config, procedureMaterialGmailIngest: { ...settings, enabled: true, fromEmail } },
        allowWait: opts.gmailAllowWait, manual: opts.manual,
      });
    }

    let itemInventoryResult: ItemInventoryCycleSummary | undefined;
    if (itemInventoryTargets.length > 0) {
      const legacyConfig = config.itemInventoryGmailIngest ?? {
        enabled: false,
        subjectTokens: [ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS[0]],
      };
      const metadata = importSchedule.metadata;
      const fromEmail = metadata && typeof metadata === 'object' && typeof metadata.itemInventoryFromEmail === 'string'
        ? metadata.itemInventoryFromEmail
        : legacyConfig.fromEmail;
      const invalidSubjectTarget = itemInventoryTargets.find(
        (target) => !ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS.some(token => token === target.source.trim()),
      );
      if (invalidSubjectTarget) {
        throw new Error(`Raspberry Pi在庫写真メールの件名は${ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS.join(' または ')}です`);
      }
      itemInventoryResult = await this.deps.createItemInventoryGmailIngestionService().runOnce({
        config: {
          ...config,
          itemInventoryGmailIngest: {
            ...legacyConfig,
            enabled: true,
            subjectTokens: [...ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS],
            ...(fromEmail ? { fromEmail } : {}),
          },
        },
        allowWait: opts.gmailAllowWait,
        manual: opts.manual,
      });
    }

    // 設備稼働ログは1通に全センサー分の日報が添付される。専用の取り込みが Gmail から全添付を読む。
    let machineSignalResult: MachineSignalGmailCycleSummary | undefined;
    if (machineSignalTargets.length > 0) {
      if (machineSignalTargets.some((target) => target.source.trim() !== MACHINE_SIGNAL_GMAIL_SUBJECT)) {
        throw new Error(`設備稼働ログの件名は${MACHINE_SIGNAL_GMAIL_SUBJECT}で固定です`);
      }
      machineSignalResult = await this.deps.createMachineSignalGmailIngestionService().runOnce({
        config,
        allowWait: opts.gmailAllowWait,
      });
    }

    let minutesResult: DScheduleMinutesCycleSummary | undefined;
    const minutesTargets = targets.filter((target) => target.type === 'dScheduleMinutesGmail');
    if (minutesTargets.length > 0) {
      if (provider !== 'gmail') throw new Error('dScheduleMinutesGmail requires Gmail storage provider');
      if (minutesTargets.some((target) => target.source !== D_SCHEDULE_MINUTES_GMAIL_SUBJECT)) throw new Error('D社日程会議議事録の件名条件が不正です');
      minutesResult = await this.deps.createDScheduleMinutesGmailIngestionService().runOnce({ config, allowWait: opts.gmailAllowWait });
    }

    // CSVファイルをダウンロード
    const fileMap = new Map<string, Buffer>();
    let csvDashboardResults: Record<string, { rowsProcessed: number; rowsAdded: number; rowsSkipped: number }> = {};
    let productionActualHoursResult: CsvImportExecutionSummary['productionActualHours'] | undefined;
    const csvImportSourceService = this.deps.createCsvImportSourceService();
    // 1回の実行中だけ件名パターン取得をキャッシュ（挙動は不変、DB往復を削減）
    const subjectPatternCache = new Map<string, string[]>();

    // CSVダッシュボード用の処理
    if (csvDashboardTargets.length > 0) {
      if (!storageProvider) throw new Error('CSV dashboard import requires a storage provider');
      const csvDashboardImportService = this.deps.createCsvDashboardImportService();
      const dashboardIds = csvDashboardTargets.map((t) => t.source);
      csvDashboardResults = await csvDashboardImportService.ingestTargets({
        provider,
        storageProvider,
        dashboardIds,
      });
    }

    if (productionActualHoursTargets.length > 0) {
      if (!storageProvider) throw new Error('Production actual hours import requires a storage provider');
      const orchestrator = new ActualHoursImportOrchestratorService();
      const locationKey = resolveImportMetadataLocationKey(importSchedule.metadata);
      let rowsProcessed = 0;
      let rowsInserted = 0;
      let rowsIgnored = 0;
      let sourceRows = 0;
      let candidateKeys = 0;
      let canonicalCreated = 0;
      let canonicalUpdated = 0;
      let canonicalSkipped = 0;

      for (const target of productionActualHoursTargets) {
        const { buffer, resolvedSource } = await csvImportSourceService.downloadMasterCsv({
          target,
          provider,
          storageProvider,
          patternCache: subjectPatternCache,
          logger: this.deps.logger,
        });
        const fileDigest = createHash('sha256').update(buffer).digest('hex');
        const sourceFileKey = `${importSchedule.id}:${resolvedSource}:${fileDigest}`;
        const result = await orchestrator.importFromCsv({
          buffer,
          sourceFileKey,
          locationKey,
          sourceScheduleId: importSchedule.id,
        });
        rowsProcessed += result.rowsProcessed;
        rowsInserted += result.rowsInserted;
        rowsIgnored += result.rowsIgnored;
        sourceRows += result.sourceRows;
        candidateKeys += result.candidateKeys;
        canonicalCreated += result.canonicalCreated;
        canonicalUpdated += result.canonicalUpdated;
        canonicalSkipped += result.canonicalSkipped;

        this.deps.logger?.info?.(
          { type: target.type, source: resolvedSource, size: buffer.length, provider, sourceFileKey, ...result },
          '[CsvImportScheduler] production actual hours CSV imported'
        );
      }

      const aggregateResult = await orchestrator.rebuildFeatures({ locationKey });
      productionActualHoursResult = {
        rowsProcessed,
        rowsInserted,
        rowsIgnored,
        sourceRows,
        candidateKeys,
        canonicalCreated,
        canonicalUpdated,
        canonicalSkipped,
        ...aggregateResult,
      };
    }

    // 通常のCSVインポート処理
    if (importTargets.length > 0) {
      if (!storageProvider) throw new Error('CSV import requires a storage provider');
      for (const target of importTargets) {
        const { buffer, resolvedSource } = await csvImportSourceService.downloadMasterCsv({
          target,
          provider,
          storageProvider,
          patternCache: subjectPatternCache,
          logger: this.deps.logger,
        });

        fileMap.set(target.type, buffer);
        this.deps.logger?.info?.(
          { type: target.type, source: resolvedSource, size: buffer.length, provider },
          `[CsvImportScheduler] ${target.type} CSV downloaded`
        );
      }

      // CSVインポートを実行
      const logWrapper = {
        info: (obj: unknown, msg: string) => {
          this.deps.logger?.info?.(obj, msg);
        },
        error: (obj: unknown, msg: string) => {
          this.deps.logger?.error?.(obj, msg);
        },
      };

      const { summary } = await this.deps.processCsvImportFromTargets(
        importTargets,
        fileMap,
        importSchedule.replaceExisting ?? false,
        logWrapper
      );

      this.deps.logger?.info?.({ taskId: importSchedule.id, summary }, '[CsvImportScheduler] CSV import completed');

      // CSVダッシュボードの結果も含めて返す
      return {
        ...summary,
        csvDashboards: csvDashboardResults,
        productionActualHours: productionActualHoursResult,
        ...(itemInventoryResult ? { itemInventoryGmail: itemInventoryResult } : {}),
        ...(procedureMaterialResult ? { procedureMaterialGmail: procedureMaterialResult } : {}),
        ...(minutesResult ? { dScheduleMinutesGmail: minutesResult } : {}),
        ...(machineSignalResult ? { machineSignalGmail: machineSignalResult } : {}),
      };
    }

    // CSVダッシュボードのみの場合
    return {
      csvDashboards: csvDashboardResults,
      productionActualHours: productionActualHoursResult,
      ...(itemInventoryResult ? { itemInventoryGmail: itemInventoryResult } : {}),
      ...(procedureMaterialResult ? { procedureMaterialGmail: procedureMaterialResult } : {}),
      ...(minutesResult ? { dScheduleMinutesGmail: minutesResult } : {}),
      ...(machineSignalResult ? { machineSignalGmail: machineSignalResult } : {}),
    };
  }
}
