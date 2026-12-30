import { beforeAll, describe, expect, it, vi } from 'vitest';
import { initializeCsvImporters } from '../index.js';
import { CsvImporterFactory } from '../csv-importer-factory.js';
import { isMasterCsvTarget } from '../import-schedule-policy.js';
import { CsvImportExecutionService } from '../csv-import-execution.service.js';
import { ActualHoursImportOrchestratorService } from '../../production-schedule/actual-hours/actual-hours-import-orchestrator.service.js';
import type { StorageProvider } from '../../backup/storage/storage-provider.interface.js';
import { ImportScheduleAdminService } from '../import-schedule-admin.service.js';
import { BackupConfigSchema, type BackupConfig } from '../../backup/backup-config.js';

beforeAll(initializeCsvImporters);

describe('ImportScheduleAdminService', () => {
  it('uses the registered importer types for master selection', () => {
    const registered = vi.spyOn(CsvImporterFactory, 'getRegisteredTypes').mockReturnValue(['productionActualHours']);
    try {
      expect(isMasterCsvTarget({ type: 'productionActualHours', source: 'a' })).toBe(true);
      expect(isMasterCsvTarget({ type: 'employees', source: 'b' })).toBe(false);
    } finally {
      registered.mockRestore();
    }
  });

  it('rejects duplicate masters on create and update but keeps distinct dashboard targets', async () => {
    let config = BackupConfigSchema.parse({ storage: { provider: 'local' }, targets: [], csvImports: [] });
    const store = { load: vi.fn(async () => config), save: vi.fn(async (next: BackupConfig) => { config = next; }) };
    const scheduler = { reload: vi.fn(async () => {}), runImport: vi.fn(async () => ({})) };
    const service = new ImportScheduleAdminService(store, () => scheduler);
    const input = { id: 'night', schedule: '0 4 * * *' };
    const targets = ['a', 'b'].map(source => ({ type: 'employees' as const, source }));
    await expect(service.createSchedule({ ...input, targets })).rejects.toMatchObject({ statusCode: 400 });
    expect(config.csvImports?.some(row => row.id === input.id)).toBe(false);
    const dashboards = ['a', 'b'].map(source => ({ type: 'csvDashboards' as const, source }));
    await service.createSchedule({ ...input, targets: dashboards });
    store.save.mockClear();
    await expect(service.updateSchedule(input.id, { targets })).rejects.toMatchObject({ statusCode: 400 });
    expect(store.save).not.toHaveBeenCalled();
    expect(config.csvImports?.find(row => row.id === input.id)?.targets).toEqual(dashboards);
  });
});

describe('CsvImportExecutionService', () => {
  it('rejects repeated master types before replacing the first CSV with the second', async () => {
    const downloadMasterCsv = vi.fn()
      .mockResolvedValueOnce({ buffer: Buffer.from('first'), resolvedSource: 'a.csv' })
      .mockResolvedValueOnce({ buffer: Buffer.from('second'), resolvedSource: 'b.csv' });
    const process = vi.fn().mockResolvedValue({ summary: {} });
    const svc = new CsvImportExecutionService({
      storageProviderFactory: { createFromConfig: vi.fn().mockResolvedValue({}) },
      createCsvImportSourceService: vi.fn().mockReturnValue({ downloadMasterCsv }),
      createCsvImportConfigService: vi.fn().mockReturnValue({ getEffectiveConfig: vi.fn().mockResolvedValue(null) }),
      processCsvImportFromTargets: process
    });
    await expect(svc.execute({
      config: { storage: { provider: 'dropbox' } } as BackupConfig,
      importSchedule: {
        id: 'two-items', schedule: '0 4 * * *', enabled: true, replaceExisting: true,
        autoBackupAfterImport: { enabled: false, targets: [] },
        targets: [{ type: 'items', source: 'a.csv' }, { type: 'items', source: 'b.csv' }]
      },
      skipRetry: true
    })).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('items') });
    expect(downloadMasterCsv).not.toHaveBeenCalled();
    expect(process).not.toHaveBeenCalled();
  });

  it('should throw when provider is not gmail/dropbox', async () => {
    const svc = new CsvImportExecutionService({
      // ここは呼ばれない想定だが、念のため差し替え
      storageProviderFactory: { createFromConfig: vi.fn() as any },
      configStore: { load: vi.fn(), save: vi.fn() },
      createCsvImportSourceService: () => ({ downloadMasterCsv: vi.fn() } as any),
      createCsvDashboardImportService: () => ({ ingestTargets: vi.fn() } as any),
      createCsvImportConfigService: () => ({ getEffectiveConfig: vi.fn().mockResolvedValue(null) } as any),
      processCsvImportFromTargets: vi.fn() as any,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    const config = {
      storage: { provider: 'local', options: {} },
      csvImports: [],
    } as unknown as BackupConfig;

    await expect(
      svc.execute({
        config,
        importSchedule: {
          id: 'x',
          name: 'x',
          enabled: true,
          schedule: '0 0 * * *',
          provider: 'local' as any,
          targets: [{ type: 'employees', source: '/path.csv' }],
        } as any,
        skipRetry: true,
      })
    ).rejects.toThrow(/requires Dropbox or Gmail/);
  });

  it('should use injected deps and process master + dashboard targets', async () => {
    const load = vi.fn().mockResolvedValue({
      storage: { provider: 'dropbox', options: { dropbox: { accessToken: 't' } } },
      csvImports: [],
    });
    const save = vi.fn().mockResolvedValue(undefined);

    let capturedOnTokenUpdate: ((token: string) => Promise<void>) | undefined;
    const storageProvider: StorageProvider = {
      upload: vi.fn(),
      download: vi.fn(),
      delete: vi.fn(),
      list: vi.fn(),
    };

    const createFromConfig = vi.fn(async (_config, _protocol, _host, onTokenUpdate) => {
      capturedOnTokenUpdate = onTokenUpdate;
      return storageProvider;
    });

    const ingestTargets = vi.fn().mockResolvedValue({
      dashboardA: { rowsProcessed: 10, rowsAdded: 1, rowsSkipped: 9 },
    });

    const downloadMasterCsv = vi.fn().mockResolvedValue({
      buffer: Buffer.from('employeeCode,lastName,firstName\n0001,A,B', 'utf-8'),
      resolvedSource: 'resolved-pattern',
    });

    const processCsvImportFromTargets = vi.fn().mockResolvedValue({
      summary: { employees: { processed: 1, created: 1, updated: 0 } },
    });

    const svc = new CsvImportExecutionService({
      configStore: { load, save },
      storageProviderFactory: { createFromConfig },
      createCsvDashboardImportService: () => ({ ingestTargets } as any),
      createCsvImportSourceService: () => ({ downloadMasterCsv } as any),
      createCsvImportConfigService: () => ({ getEffectiveConfig: vi.fn().mockResolvedValue(null) } as any),
      processCsvImportFromTargets: processCsvImportFromTargets as any,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    const config = {
      storage: { provider: 'dropbox', options: { dropbox: { accessToken: 't' } } },
      csvImports: [],
    } as unknown as BackupConfig;

    const summary = await svc.execute({
      config,
      importSchedule: {
        id: 'sched-1',
        name: 'Schedule 1',
        enabled: true,
        schedule: '0 0 * * *',
        provider: 'gmail',
        replaceExisting: false,
        targets: [
          { type: 'csvDashboards', source: 'dashboardA' },
          { type: 'employees', source: 'legacy-pattern' },
        ],
      } as any,
      skipRetry: true,
    });

    expect(createFromConfig).toHaveBeenCalled();
    expect(ingestTargets).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'gmail',
        storageProvider,
        dashboardIds: ['dashboardA'],
      })
    );
    expect(downloadMasterCsv).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'gmail',
        storageProvider,
        target: { type: 'employees', source: 'legacy-pattern' },
      })
    );
    expect(processCsvImportFromTargets).toHaveBeenCalled();
    expect(summary).toEqual({
      employees: { processed: 1, created: 1, updated: 0 },
      csvDashboards: { dashboardA: { rowsProcessed: 10, rowsAdded: 1, rowsSkipped: 9 } },
    });

    // token update callback should update config store
    expect(capturedOnTokenUpdate).toBeTypeOf('function');
    await capturedOnTokenUpdate?.('new-token');
    expect(load).toHaveBeenCalled();
    expect(save).toHaveBeenCalled();
  });

  it('routes itemInventoryGmail targets to the JSON+JPEG intake service', async () => {
    const createFromConfig = vi.fn();
    const processCsvImportFromTargets = vi.fn();
    const runOnce = vi.fn().mockResolvedValue({
      scanned: 1,
      processed: 1,
      pending: 1,
      duplicate: 0,
      retryable: 0,
      skipped: 0,
      errors: [],
    });

    const svc = new CsvImportExecutionService({
      storageProviderFactory: { createFromConfig },
      configStore: { load: vi.fn(), save: vi.fn() },
      createCsvImportSourceService: () => ({ downloadMasterCsv: vi.fn() } as any),
      createCsvDashboardImportService: () => ({ ingestTargets: vi.fn() } as any),
      createCsvImportConfigService: () => ({ getEffectiveConfig: vi.fn() } as any),
      createItemInventoryGmailIngestionService: () => ({ runOnce } as any),
      processCsvImportFromTargets: processCsvImportFromTargets as any,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    const config = {
      storage: { provider: 'gmail', options: { gmail: { refreshToken: 'x' } } },
      csvImports: [],
      itemInventoryGmailIngest: { enabled: false, subjectTokens: ['[ItemlistRaspi-photo]'] },
    } as unknown as BackupConfig;

    const summary = await svc.execute({
      config,
      importSchedule: {
        id: 'item-inventory-gmail',
        name: 'Raspberry Pi在庫写真メール取込',
        enabled: true,
        schedule: '*/5 * * * *',
        provider: 'gmail',
        targets: [{ type: 'itemInventoryGmail', source: '[ItemlistRaspi-photo]' }],
      } as any,
      skipRetry: true,
    });

    expect(createFromConfig).not.toHaveBeenCalled();
    expect(processCsvImportFromTargets).not.toHaveBeenCalled();
    expect(runOnce).toHaveBeenCalledWith(expect.objectContaining({
      allowWait: true,
      manual: true,
      config: expect.objectContaining({
        itemInventoryGmailIngest: expect.objectContaining({ enabled: true }),
      }),
    }));
    expect(summary.itemInventoryGmail).toEqual(expect.objectContaining({ processed: 1, pending: 1 }));
  });

  it('routes machineSignalGmail targets to the machine signal intake, without a CSV storage provider', async () => {
    const createFromConfig = vi.fn();
    const processCsvImportFromTargets = vi.fn();
    const runOnce = vi.fn().mockResolvedValue({ scanned: 1, processed: 1, skipped: 0, runs: [] });
    const svc = new CsvImportExecutionService({
      storageProviderFactory: { createFromConfig },
      configStore: { load: vi.fn(), save: vi.fn() },
      createCsvImportSourceService: () => ({ downloadMasterCsv: vi.fn() } as any),
      createCsvDashboardImportService: () => ({ ingestTargets: vi.fn() } as any),
      createCsvImportConfigService: () => ({ getEffectiveConfig: vi.fn() } as any),
      createMachineSignalGmailIngestionService: () => ({ runOnce }),
      processCsvImportFromTargets: processCsvImportFromTargets as any,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    const config = {
      storage: { provider: 'gmail', options: { gmail: { refreshToken: 'x' } } },
      csvImports: [],
    } as unknown as BackupConfig;
    const importSchedule = {
      id: 'machine-signal-gmail',
      name: '設備稼働ログ（信号灯の日報）取込',
      enabled: true,
      schedule: '47 * * * *',
      provider: 'gmail',
      targets: [{ type: 'machineSignalGmail', source: 'AirGridFlexSignal' }],
    } as any;

    const summary = await svc.execute({ config, importSchedule, skipRetry: true });

    expect(createFromConfig).not.toHaveBeenCalled();
    expect(processCsvImportFromTargets).not.toHaveBeenCalled();
    expect(runOnce).toHaveBeenCalledWith({ config, allowWait: true });
    expect(summary.machineSignalGmail).toEqual({ scanned: 1, processed: 1, skipped: 0, runs: [] });

    await expect(
      svc.execute({
        config,
        importSchedule: { ...importSchedule, targets: [{ type: 'machineSignalGmail', source: 'Other' }] },
        skipRetry: true,
      })
    ).rejects.toThrow('設備稼働ログの件名はAirGridFlexSignalで固定です');
  });

  it('should execute productionActualHours target and include canonical summary', async () => {
    const storageProvider: StorageProvider = {
      upload: vi.fn(),
      download: vi.fn(),
      delete: vi.fn(),
      list: vi.fn(),
    };
    const createFromConfig = vi.fn().mockResolvedValue(storageProvider);
    const importFromCsvSpy = vi
      .spyOn(ActualHoursImportOrchestratorService.prototype, 'importFromCsv')
      .mockResolvedValue({
        rowsProcessed: 3,
        rowsInserted: 2,
        rowsIgnored: 1,
        sourceRows: 2,
        candidateKeys: 2,
        canonicalCreated: 1,
        canonicalUpdated: 1,
        canonicalSkipped: 0,
      });
    const rebuildFeaturesSpy = vi
      .spyOn(ActualHoursImportOrchestratorService.prototype, 'rebuildFeatures')
      .mockResolvedValue({
        totalRows: 2,
        totalRawRows: 2,
        excludedRecentRows: 0,
        excludedOutlierRows: 0,
        excludedPreFlaggedRows: 0,
        featureKeyCount: 2,
      });

    const downloadMasterCsv = vi.fn().mockResolvedValue({
      buffer: Buffer.from('csv'),
      resolvedSource: 'subject-pattern',
    });

    const svc = new CsvImportExecutionService({
      storageProviderFactory: { createFromConfig },
      configStore: { load: vi.fn(), save: vi.fn() },
      createCsvImportSourceService: () => ({ downloadMasterCsv } as any),
      createCsvDashboardImportService: () => ({ ingestTargets: vi.fn() } as any),
      createCsvImportConfigService: () => ({ getEffectiveConfig: vi.fn().mockResolvedValue(null) } as any),
      processCsvImportFromTargets: vi.fn() as any,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    const config = {
      storage: { provider: 'gmail', options: { gmail: { refreshToken: 'x' } } },
      csvImports: [],
    } as unknown as BackupConfig;

    const summary = await svc.execute({
      config,
      importSchedule: {
        id: 'sched-actual-hours',
        name: 'actual-hours',
        enabled: true,
        schedule: '0 0 * * *',
        provider: 'gmail',
        metadata: { locationKey: 'TestLocation' },
        targets: [{ type: 'productionActualHours', source: '実績工数CSV' }],
      } as any,
      skipRetry: true,
    });

    expect(downloadMasterCsv).toHaveBeenCalledTimes(1);
    expect(importFromCsvSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceScheduleId: 'sched-actual-hours',
        locationKey: 'TestLocation',
      })
    );
    expect(rebuildFeaturesSpy).toHaveBeenCalledWith({ locationKey: 'TestLocation' });
    expect(summary).toEqual({
      csvDashboards: {},
      productionActualHours: {
        rowsProcessed: 3,
        rowsInserted: 2,
        rowsIgnored: 1,
        sourceRows: 2,
        candidateKeys: 2,
        canonicalCreated: 1,
        canonicalUpdated: 1,
        canonicalSkipped: 0,
        totalRows: 2,
        totalRawRows: 2,
        excludedRecentRows: 0,
        excludedOutlierRows: 0,
        excludedPreFlaggedRows: 0,
        featureKeyCount: 2,
      },
    });

    importFromCsvSpy.mockRestore();
    rebuildFeaturesSpy.mockRestore();
  });
});
