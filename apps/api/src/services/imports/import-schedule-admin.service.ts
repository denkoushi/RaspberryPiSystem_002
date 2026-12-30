import { ApiError } from '../../lib/errors.js';
import { BackupConfigLoader } from '../backup/backup-config.loader.js';
import type { BackupConfig } from '../backup/backup-config.js';
import { getCsvImportScheduler } from './csv-import-scheduler.js';
import { mapManualImportRunError } from './import-schedule-error-mapper.js';
import { assertUniqueMasterTargets, buildCsvImportCrons, detectGmailScheduleMinuteCollisions } from './import-schedule-policy.js';
import { ensureProductionScheduleCsvImportSchedules } from './fkojunst-import-schedule.ensure.js';
import { CUSTOMER_SCAW_CSV_IMPORT_SCHEDULE_ID } from './customer-scaw-import-schedule.policy.js';
import { SCAW_STFUTEKIGO_CSV_IMPORT_SCHEDULE_ID } from './scaw-stfutekigo-import-schedule.policy.js';
import { FKOBAINO_CSV_IMPORT_SCHEDULE_ID } from './fkobaino-import-schedule.policy.js';
import { FKOJUNST_CSV_IMPORT_SCHEDULE_ID } from './fkojunst-import-schedule.policy.js';
import { FKOJUNST_STATUS_MAIL_CSV_IMPORT_SCHEDULE_ID } from './fkojunst-status-mail-import-schedule.policy.js';
import { SEIBAN_MACHINE_NAME_SUPPLEMENT_CSV_IMPORT_SCHEDULE_ID } from './seiban-machine-name-supplement-import-schedule.policy.js';
import { RIGGING_SLINGS_INSPECTION_CSV_IMPORT_SCHEDULE_ID } from './slings-inspection-import-schedule.policy.js';
import { PROCEDURE_MATERIAL_GMAIL_CSV_IMPORT_SCHEDULE_ID } from './procedure-material-import-schedule.policy.js';
import { ITEM_INVENTORY_GMAIL_CSV_IMPORT_SCHEDULE_ID } from './item-inventory-import-schedule.policy.js';
import { MACHINE_SIGNAL_GMAIL_CSV_IMPORT_SCHEDULE_ID } from '../machine-signal/machine-signal-import-schedule.policy.js';
import { D_SCHEDULE_MINUTES_SCHEDULE_ID } from './system-csv-import-schedule-builtin-rows.js';
import { normalizeSystemCsvImportRowForPersistence } from './system-csv-import-schedule-invariants.js';
import { assertCsvGmailSubjectPatternAllowed } from '../gmail/gmail-subject-reservation.policy.js';

type CsvImportSchedule = NonNullable<BackupConfig['csvImports']>[number];

function assertNightSchedule(schedule: CsvImportSchedule): void {
  if (!buildCsvImportCrons(schedule.schedule, schedule.night)) {
    throw new ApiError(400, '夜の設定は毎時のスケジュールに指定してください');
  }
}

type CsvImportSchedulerPort = {
  reload: () => Promise<void>;
  runImport: (scheduleId: string) => Promise<unknown>;
  isImportRunning?: (scheduleId: string) => boolean;
};

type BackupConfigStore = {
  load: () => Promise<BackupConfig>;
  save: (config: BackupConfig) => Promise<void>;
};

export type CsvImportScheduleCreateInput = {
  id: string;
  name?: string;
  provider?: 'dropbox' | 'gmail';
  targets?: CsvImportSchedule['targets'];
  employeesPath?: string;
  itemsPath?: string;
  schedule: string;
  night?: CsvImportSchedule['night'];
  enabled?: boolean;
  replaceExisting?: boolean;
  autoBackupAfterImport?: CsvImportSchedule['autoBackupAfterImport'];
  retryConfig?: CsvImportSchedule['retryConfig'];
  metadata?: CsvImportSchedule['metadata'];
};

export type CsvImportScheduleUpdateInput = {
  id?: string;
  name?: string;
  provider?: 'dropbox' | 'gmail';
  targets?: CsvImportSchedule['targets'];
  employeesPath?: string;
  itemsPath?: string;
  schedule?: string;
  night?: CsvImportSchedule['night'] | null;
  enabled?: boolean;
  replaceExisting?: boolean;
  autoBackupAfterImport?: CsvImportSchedule['autoBackupAfterImport'];
  retryConfig?: CsvImportSchedule['retryConfig'];
  metadata?: CsvImportSchedule['metadata'];
};

export type RunScheduleContext = {
  requestId: string | null;
};

export type RunScheduleAcceptedResponse = {
  accepted: true;
  mode: 'background';
  scheduleId: string;
  message: string;
};

export class ImportScheduleAdminService {
  private readonly backgroundRuns = new Set<string>();

  constructor(
    private readonly store: BackupConfigStore = BackupConfigLoader,
    private readonly getScheduler: () => CsvImportSchedulerPort = () => getCsvImportScheduler()
  ) {}

  private assertGmailScheduleSubjectPatternsAllowed(
    config: BackupConfig,
    schedule: CsvImportSchedule
  ): void {
    const provider = schedule.provider ?? config.storage.provider;
    if (provider !== 'gmail') return;

    for (const target of schedule.targets ?? []) {
      // csvDashboards targets store a dashboard UUID, not a Gmail subject.
      // machineSignalGmail は予約済みの件名そのものを使う専用の取り込みなので、予約チェックの対象外。
      if (target.type !== 'csvDashboards' && target.type !== 'machineSignalGmail' && target.type !== 'procedureMaterialGmail' && target.type !== 'dScheduleMinutesGmail' && target.type !== 'itemInventoryGmail') {
        assertCsvGmailSubjectPatternAllowed(target.source);
      }
    }
    if (schedule.employeesPath) {
      assertCsvGmailSubjectPatternAllowed(schedule.employeesPath);
    }
    if (schedule.itemsPath) {
      assertCsvGmailSubjectPatternAllowed(schedule.itemsPath);
    }
  }

  private async loadConfigEnsured(): Promise<{ config: BackupConfig; repaired: boolean }> {
    const config = await this.store.load();
    const ensured = ensureProductionScheduleCsvImportSchedules(config);
    if (ensured.repaired) {
      await this.store.save(ensured.config);
    }
    return ensured;
  }

  async listSchedules(): Promise<{ schedules: CsvImportSchedule[]; warnings: string[]; runningScheduleIds: string[] }> {
    const { config, repaired } = await this.loadConfigEnsured();
    if (repaired) {
      await this.getScheduler().reload();
    }
    return {
      schedules: config.csvImports ?? [],
      warnings: detectGmailScheduleMinuteCollisions(config),
      runningScheduleIds: (config.csvImports ?? [])
        .filter(({ id }) => this.backgroundRuns.has(id) || this.getScheduler().isImportRunning?.(id))
        .map(({ id }) => id),
    };
  }

  async createSchedule(input: CsvImportScheduleCreateInput): Promise<{ schedule: CsvImportSchedule; warnings: string[] }> {
    const { config, repaired } = await this.loadConfigEnsured();
    if (repaired) {
      await this.getScheduler().reload();
    }

    if (config.csvImports?.some((schedule) => schedule.id === input.id)) {
      throw new ApiError(409, `スケジュールIDが既に存在します: ${input.id}`);
    }

    const newSchedule: CsvImportSchedule = {
      id: input.id,
      name: input.name,
      provider: input.provider,
      targets: input.targets,
      employeesPath: input.employeesPath,
      itemsPath: input.itemsPath,
      schedule: input.schedule,
      ...(input.night && { night: input.night }),
      enabled: input.enabled ?? true,
      replaceExisting: input.replaceExisting ?? false,
      autoBackupAfterImport: input.autoBackupAfterImport ?? { enabled: false, targets: ['csv'] },
      retryConfig: input.retryConfig,
      metadata: input.metadata,
    };
    assertUniqueMasterTargets(newSchedule.targets);
    assertNightSchedule(newSchedule);
    this.assertGmailScheduleSubjectPatternsAllowed(config, newSchedule);

    config.csvImports = [...(config.csvImports ?? []), newSchedule];
    const warnings = detectGmailScheduleMinuteCollisions(config);
    await this.store.save(config);
    await this.getScheduler().reload();

    return { schedule: newSchedule, warnings };
  }

  async updateSchedule(
    scheduleId: string,
    input: CsvImportScheduleUpdateInput
  ): Promise<{ schedule: CsvImportSchedule; warnings: string[] }> {
    const { config, repaired } = await this.loadConfigEnsured();
    if (repaired) {
      await this.getScheduler().reload();
    }
    const scheduleIndex = config.csvImports?.findIndex((schedule) => schedule.id === scheduleId);

    if (scheduleIndex === undefined || scheduleIndex === -1) {
      throw new ApiError(404, `スケジュールが見つかりません: ${scheduleId}`);
    }

    const existingSchedule = config.csvImports![scheduleIndex];
    const { night, ...changes } = input;
    const updatedSchedule: CsvImportSchedule = {
      ...existingSchedule,
      ...changes,
      id: scheduleId,
      autoBackupAfterImport:
        input.autoBackupAfterImport ?? existingSchedule.autoBackupAfterImport ?? { enabled: false, targets: ['csv'] },
    };
    if (night === null) delete updatedSchedule.night;
    else if (night !== undefined) updatedSchedule.night = night;

    const canonicalSchedule = normalizeSystemCsvImportRowForPersistence(updatedSchedule);
    assertUniqueMasterTargets(canonicalSchedule.targets);
    assertNightSchedule(canonicalSchedule);
    this.assertGmailScheduleSubjectPatternsAllowed(config, canonicalSchedule);
    config.csvImports![scheduleIndex] = canonicalSchedule;
    const warnings = detectGmailScheduleMinuteCollisions(config);
    await this.store.save(config);
    await this.getScheduler().reload();

    return { schedule: canonicalSchedule, warnings };
  }

  async deleteSchedule(scheduleId: string): Promise<void> {
    if (
      scheduleId === D_SCHEDULE_MINUTES_SCHEDULE_ID ||
      scheduleId === FKOJUNST_CSV_IMPORT_SCHEDULE_ID ||
      scheduleId === FKOJUNST_STATUS_MAIL_CSV_IMPORT_SCHEDULE_ID ||
      scheduleId === SEIBAN_MACHINE_NAME_SUPPLEMENT_CSV_IMPORT_SCHEDULE_ID ||
      scheduleId === CUSTOMER_SCAW_CSV_IMPORT_SCHEDULE_ID ||
      scheduleId === FKOBAINO_CSV_IMPORT_SCHEDULE_ID ||
      scheduleId === RIGGING_SLINGS_INSPECTION_CSV_IMPORT_SCHEDULE_ID ||
      scheduleId === SCAW_STFUTEKIGO_CSV_IMPORT_SCHEDULE_ID ||
      scheduleId === ITEM_INVENTORY_GMAIL_CSV_IMPORT_SCHEDULE_ID ||
      scheduleId === MACHINE_SIGNAL_GMAIL_CSV_IMPORT_SCHEDULE_ID ||
      scheduleId === PROCEDURE_MATERIAL_GMAIL_CSV_IMPORT_SCHEDULE_ID
    ) {
      throw new ApiError(400, 'このスケジュールはシステムで固定されており削除できません');
    }
    const config = await this.store.load();
    const scheduleIndex = config.csvImports?.findIndex((schedule) => schedule.id === scheduleId);

    if (scheduleIndex === undefined || scheduleIndex === -1) {
      throw new ApiError(404, `スケジュールが見つかりません: ${scheduleId}`);
    }

    config.csvImports = config.csvImports!.filter((schedule) => schedule.id !== scheduleId);
    await this.store.save(config);
    await this.getScheduler().reload();
  }

  async runSchedule(scheduleId: string, context: RunScheduleContext): Promise<unknown> {
    void context;
    const { config, repaired } = await this.loadConfigEnsured();
    if (repaired) {
      await this.getScheduler().reload();
    }
    const schedule = config.csvImports?.find((item) => item.id === scheduleId);
    if (!schedule) {
      throw new ApiError(404, `スケジュールが見つかりません: ${scheduleId}`);
    }

    const scheduler = this.getScheduler();
    try {
      const summary = await scheduler.runImport(scheduleId);
      return summary;
    } catch (error) {
      throw mapManualImportRunError(error, scheduleId);
    }
  }

  async runScheduleInBackground(
    scheduleId: string,
    context: RunScheduleContext
  ): Promise<{ response: RunScheduleAcceptedResponse; completion: Promise<unknown> }> {
    void context;
    const { config, repaired } = await this.loadConfigEnsured();
    if (repaired) {
      await this.getScheduler().reload();
    }
    const schedule = config.csvImports?.find((item) => item.id === scheduleId);
    if (!schedule) {
      throw new ApiError(404, `スケジュールが見つかりません: ${scheduleId}`);
    }
    if (!schedule.enabled) {
      throw new ApiError(400, `スケジュールは無効です: ${scheduleId}`);
    }

    const scheduler = this.getScheduler();
    if (this.backgroundRuns.has(scheduleId) || scheduler.isImportRunning?.(scheduleId)) {
      throw new ApiError(409, `インポートは既に実行中です: ${scheduleId}`);
    }

    this.backgroundRuns.add(scheduleId);
    const completion = Promise.resolve()
      .then(() => scheduler.runImport(scheduleId))
      .catch((error) => {
        throw mapManualImportRunError(error, scheduleId);
      })
      .finally(() => {
        this.backgroundRuns.delete(scheduleId);
      });

    return {
      response: {
        accepted: true,
        mode: 'background',
        scheduleId,
        message: 'インポートを開始しました。完了状況はインポート履歴で確認してください。',
      },
      completion,
    };
  }
}
