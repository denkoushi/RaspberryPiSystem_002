import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// node-cronをモックして、登録されたcallbackを明示的に実行できるようにする
const callbacksBySchedule = new Map<string, Array<() => unknown>>();
const scheduleMock = vi.fn((schedule: string, callback: () => unknown) => {
  const list = callbacksBySchedule.get(schedule) ?? [];
  list.push(callback);
  callbacksBySchedule.set(schedule, list);
  return { stop: vi.fn() };
});
const validateMock = vi.fn((schedule: string) => schedule !== 'invalid');

vi.mock('node-cron', () => ({
  default: { schedule: scheduleMock },
  schedule: scheduleMock,
  validate: validateMock,
}));

// BackupConfigLoader.loadを最小限モック
const loadMock = vi.fn();
vi.mock('../../backup/backup-config.loader.js', () => ({
  BackupConfigLoader: { load: (...args: any[]) => loadMock(...args) },
}));

// noisy logsを抑制
vi.mock('../../../lib/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// Prismaのモック（Gmail OAuth expired alertテスト用）
const mockCreateAlert = vi.fn();
const mockCreateAlertDelivery = vi.fn();
const mockFindCsvDashboards = vi.fn().mockResolvedValue([]);
vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    csvDashboard: {
      findMany: mockFindCsvDashboards,
    },
    alert: {
      create: mockCreateAlert,
    },
    alertDelivery: {
      create: mockCreateAlertDelivery,
    },
  },
}));

// alerts-configのモック
vi.mock('../../alerts/alerts-config.js', async () => {
  const actual = await vi.importActual('../../alerts/alerts-config.js');
  return {
    ...actual,
    loadAlertsDispatcherConfig: vi.fn().mockResolvedValue({
      routing: {
        byTypePrefix: {
          'gmail-oauth-': 'ops',
        },
        defaultRoute: 'ops',
      },
    }),
    resolveRouteKey: vi.fn((type: string) => {
      if (type?.startsWith('gmail-oauth-')) return 'ops';
      return 'ops';
    }),
  };
});

describe('CsvImportScheduler (DI-friendly)', () => {
  beforeEach(() => {
    callbacksBySchedule.clear();
    scheduleMock.mockClear();
    validateMock.mockClear();
    loadMock.mockReset();
    mockCreateAlert.mockReset();
    mockCreateAlertDelivery.mockReset();
    mockFindCsvDashboards.mockReset();
    mockFindCsvDashboards.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('nightly dedup is paused unless CSV_DASHBOARD_NIGHTLY_DEDUP_ENABLED=true', async () => {
    const { CsvImportScheduler } = await import('../csv-import-scheduler.js');
    loadMock.mockResolvedValue({ storage: { provider: 'dropbox', options: {} }, csvImports: [] });
    mockFindCsvDashboards.mockResolvedValue([{ id: 'first', name: 'First', dedupKeyColumns: ['key'] }]);
    const cleanup = vi.fn();
    const scheduler = new CsvImportScheduler({
      createCsvDashboardDedupCleanupService: () => ({ deleteDuplicateLosersGlobally: cleanup } as any),
    });
    await scheduler.start();
    const callback = callbacksBySchedule.get('40 2 * * *')?.[0];
    expect(callback).toBeDefined();
    await callback!();
    expect(cleanup).not.toHaveBeenCalled();
    scheduler.stop();
  });

  it.each([
    ['2026-10-22T17:40:00Z', '2026-10-22T20:30:00Z'],
    ['2026-10-22T20:00:00Z', '2026-10-22T20:30:00Z'],
  ])('nightly dedup uses today 05:30 JST even when started late (%s) and isolates failures', async (now, cutoff) => {
    vi.useFakeTimers();
    vi.stubEnv('CSV_DASHBOARD_NIGHTLY_DEDUP_ENABLED', 'true');
    vi.setSystemTime(new Date(now));
    const { CsvImportScheduler } = await import('../csv-import-scheduler.js');
    const { logger } = await import('../../../lib/logger.js');
    vi.mocked(logger.info).mockClear();
    vi.mocked(logger.warn).mockClear();
    loadMock.mockResolvedValue({ storage: { provider: 'dropbox', options: {} }, csvImports: [] });
    mockFindCsvDashboards.mockResolvedValue([
      { id: 'first', name: 'First', dedupKeyColumns: ['key'] },
      { id: 'second', name: 'Second', dedupKeyColumns: ['key'] },
    ]);
    const cleanup = vi.fn().mockRejectedValueOnce(new Error('failed dashboard')).mockResolvedValueOnce({
      deletedCount: 123, stoppedReason: 'completed', scans: 2,
    });
    const scheduler = new CsvImportScheduler({
      createCsvDashboardDedupCleanupService: () => ({ deleteDuplicateLosersGlobally: cleanup } as any),
    });
    await scheduler.start();
    const callback = callbacksBySchedule.get('40 2 * * *')?.[0];
    expect(callback).toBeDefined();
    await callback!();
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(cleanup.mock.calls.map(([params]) => params.deadline)).toEqual([new Date(cutoff), new Date(cutoff)]);
    expect(cleanup.mock.calls[1][0].csvDashboardId).toBe('second');
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({
      dashboardId: 'second', deletedCount: 123, stoppedReason: 'completed', scans: 2, elapsedMs: 0,
    }), expect.any(String));
    scheduler.stop();
  });

  it.each([true, false])('nightly dedup skips remaining dashboards at the deadline (already late: %s)', async (alreadyLate) => {
    vi.useFakeTimers();
    vi.stubEnv('CSV_DASHBOARD_NIGHTLY_DEDUP_ENABLED', 'true');
    const deadline = new Date('2026-10-22T20:30:00Z');
    vi.setSystemTime(alreadyLate ? deadline : new Date('2026-10-22T20:29:00Z'));
    const { CsvImportScheduler } = await import('../csv-import-scheduler.js');
    const { logger } = await import('../../../lib/logger.js');
    vi.mocked(logger.info).mockClear();
    vi.mocked(logger.warn).mockClear();
    loadMock.mockResolvedValue({ storage: { provider: 'dropbox', options: {} }, csvImports: [] });
    mockFindCsvDashboards.mockResolvedValue([
      { id: 'first', name: 'First', dedupKeyColumns: ['key'] },
      { id: 'second', name: 'Second', dedupKeyColumns: ['key'] },
    ]);
    const cleanup = vi.fn(async () => {
      vi.setSystemTime(deadline);
      return { deletedCount: 1, stoppedReason: 'deadline', scans: 1 };
    });
    const scheduler = new CsvImportScheduler({
      createCsvDashboardDedupCleanupService: () => ({ deleteDuplicateLosersGlobally: cleanup } as any),
    });
    await scheduler.start();
    const callback = callbacksBySchedule.get('40 2 * * *')?.[0];
    expect(callback).toBeDefined();
    await callback!();
    expect(cleanup).toHaveBeenCalledTimes(alreadyLate ? 0 : 1);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ deadline }), expect.stringContaining('skipping remaining dashboards'));
    scheduler.stop();
  });

  it('should register cron tasks (import + cleanup + retention)', async () => {
    const { CsvImportScheduler } = await import('../csv-import-scheduler.js');

    loadMock.mockResolvedValue({
      storage: { provider: 'dropbox', options: { dropbox: { accessToken: 'dummy' } } },
      csvImportHistory: { retentionDays: 90, cleanupSchedule: '0 2 * * *' },
      csvImports: [
        {
          id: 'test-1',
          name: 'Test Import',
          targets: [{ type: 'employees', source: '/backups/csv/employees.csv' }],
          schedule: '0 4 * * *',
          enabled: true,
          replaceExisting: false,
        },
      ],
    });

    const scheduler = new CsvImportScheduler({
      // ここはstart内では実行されないので最低限でよい
      createExecutionService: () => ({ execute: vi.fn() } as any),
    });

    await scheduler.start();

    // import schedule + cleanup schedule + retention schedule が登録される
    expect(validateMock).toHaveBeenCalledWith('0 4 * * *');
    expect(scheduleMock).toHaveBeenCalledWith('0 4 * * *', expect.any(Function), expect.any(Object));
    expect(scheduleMock).toHaveBeenCalledWith('0 2 * * *', expect.any(Function), expect.any(Object));
    expect(scheduleMock).toHaveBeenCalledWith('0 2 1 * *', expect.any(Function), expect.any(Object));
  });

  it.each([
    { days: '6', endHour: 8, intervalMinutes: null, crons: ['5,35 8-19 * * 6'] },
    { days: '6', endHour: 8, intervalMinutes: 15, crons: ['5,35 8-19 * * 6', '3,18,33,48 20-23 * * 6', '3,18,33,48 0-7 * * 0'] },
    { days: '6', endHour: 22, intervalMinutes: 30, crons: ['5,35 0-19 * * 6', '5,35 22-23 * * 6', '3,33 20-21 * * 6'] },
    { days: '6', endHour: 0, intervalMinutes: 60, crons: ['5,35 0-19 * * 6', '3 20-23 * * 6'] },
    { days: '1,2-6/2', endHour: 8, intervalMinutes: 60, crons: ['5,35 8-19 * * 1,2-6/2', '3 20-23 * * 1,2-6/2', '3 0-7 * * 0,3,5'] },
  ])('registers only the effective crons for $days with $endHour / $intervalMinutes', async ({ days, endHour, intervalMinutes, crons }) => {
    const { CsvImportScheduler } = await import('../csv-import-scheduler.js');
    const schedule = `5,35 * * * ${days}`;
    loadMock.mockResolvedValue({
      storage: { provider: 'dropbox', options: {} },
      csvImports: [{ id: 'night', enabled: true, schedule, night: { startHour: 20, endHour, intervalMinutes, startMinute: 3 } }],
    });
    const scheduler = new CsvImportScheduler();
    await scheduler.start();

    const dayCallback = callbacksBySchedule.get(crons[0])?.[0];
    expect(dayCallback).toBeTypeOf('function');
    expect(scheduleMock.mock.calls.filter(([, cb]) => cb === dayCallback).map(([cron]) => cron)).toEqual(crons);
    expect(callbacksBySchedule.has(schedule)).toBe(false);
    const registrations = scheduleMock.mock.results.filter((_, index) => scheduleMock.mock.calls[index][1] === dayCallback);
    scheduler.stop();
    registrations.forEach(({ value }) => expect(value?.stop).toHaveBeenCalledOnce());
  });

  it('scheduled execution should call execution service and auto backup', async () => {
    const { CsvImportScheduler } = await import('../csv-import-scheduler.js');

    loadMock.mockResolvedValue({
      storage: { provider: 'dropbox', options: { dropbox: { accessToken: 'dummy' } } },
      csvImports: [
        {
          id: 'test-1',
          name: 'Test Import',
          targets: [{ type: 'employees', source: '/backups/csv/employees.csv' }],
          schedule: '0 4 * * *',
          enabled: true,
          replaceExisting: false,
          autoBackupAfterImport: { enabled: true, targets: ['csv'] },
        },
      ],
    });

    const mockCreateHistory = vi.fn().mockResolvedValue('history-1');
    const mockCompleteHistory = vi.fn().mockResolvedValue(undefined);
    const mockFailHistory = vi.fn().mockResolvedValue(undefined);

    const mockNotifyFailure = vi.fn().mockResolvedValue(undefined);
    const mockNotifyRecovered = vi.fn().mockResolvedValue(undefined);

    const executionExecute = vi.fn().mockResolvedValue({
      employees: { processed: 1, created: 1, updated: 0 },
    });
    const autoBackupExecute = vi.fn().mockResolvedValue(undefined);

    const scheduler = new CsvImportScheduler({
      historyService: {
        createHistory: mockCreateHistory,
        completeHistory: mockCompleteHistory,
        failHistory: mockFailHistory,
        cleanupOldHistory: vi.fn(),
      } as any,
      alertService: {
        notifyFailureIfPersistent: mockNotifyFailure,
        notifyRecovered: mockNotifyRecovered,
      } as any,
      createExecutionService: () => ({ execute: executionExecute } as any),
      createAutoBackupService: () => ({ execute: autoBackupExecute } as any),
    });

    await scheduler.start();

    const cb = callbacksBySchedule.get('0 4 * * *')?.[0];
    expect(cb).toBeDefined();
    await cb?.();

    expect(executionExecute).toHaveBeenCalledWith(
      expect.objectContaining({ skipRetry: false })
    );
    expect(mockCreateHistory).toHaveBeenCalled();
    expect(mockCompleteHistory).toHaveBeenCalled();
    expect(autoBackupExecute).toHaveBeenCalled();
    expect(mockNotifyFailure).not.toHaveBeenCalled();
    expect(mockNotifyRecovered).toHaveBeenCalledWith({ scheduleId: 'test-1', scheduleName: 'Test Import' });
  });

  it('scheduled failures ask the notice service each time and keep the import error', async () => {
    const { CsvImportScheduler } = await import('../csv-import-scheduler.js');

    loadMock.mockResolvedValue({
      storage: { provider: 'dropbox', options: { dropbox: { accessToken: 'dummy' } } },
      csvImports: [
        {
          id: 'test-1',
          name: 'Test Import',
          targets: [{ type: 'employees', source: '/backups/csv/employees.csv' }],
          schedule: '0 4 * * *',
          enabled: true,
          replaceExisting: false,
        },
      ],
    });

    const executionExecute = vi.fn().mockRejectedValue(new Error('boom'));
    const mockNotifyFailure = vi.fn().mockResolvedValue(undefined);
    const mockNotifyRecovered = vi.fn().mockResolvedValue(undefined);

    const scheduler = new CsvImportScheduler({
      historyService: {
        createHistory: vi.fn().mockResolvedValue('history-1'),
        completeHistory: vi.fn(),
        failHistory: vi.fn(),
        cleanupOldHistory: vi.fn(),
      } as any,
      alertService: {
        notifyFailureIfPersistent: mockNotifyFailure,
        notifyRecovered: mockNotifyRecovered,
      } as any,
      createExecutionService: () => ({ execute: executionExecute } as any),
    });

    await scheduler.start();
    const cb = callbacksBySchedule.get('0 4 * * *')?.[0];
    expect(cb).toBeDefined();

    await expect(cb?.()).rejects.toThrow('boom');
    await expect(cb?.()).rejects.toThrow('boom');
    await expect(cb?.()).rejects.toThrow('boom');

    expect(mockNotifyFailure).toHaveBeenCalledTimes(3);
    expect(mockNotifyFailure).toHaveBeenCalledWith({ scheduleId: 'test-1', scheduleName: 'Test Import', errorMessage: 'boom' });
    expect(mockNotifyRecovered).not.toHaveBeenCalled();

    // 知らせが失敗しても、取込の元のエラーがそのまま返る
    mockNotifyFailure.mockRejectedValueOnce(new Error('db down'));
    await expect(cb?.()).rejects.toThrow('boom');
  });

  it('a failing recovery notice does not turn a completed import into a failure', async () => {
    const { CsvImportScheduler } = await import('../csv-import-scheduler.js');
    loadMock.mockResolvedValue({
      storage: { provider: 'dropbox', options: { dropbox: { accessToken: 'dummy' } } },
      csvImports: [{ id: 'test-1', name: 'Test Import', targets: [{ type: 'employees', source: '/backups/csv/employees.csv' }],
        schedule: '0 4 * * *', enabled: true, replaceExisting: false }],
    });
    const completeHistory = vi.fn();
    const failHistory = vi.fn();
    const scheduler = new CsvImportScheduler({
      historyService: { createHistory: vi.fn().mockResolvedValue('history-1'), completeHistory, failHistory, cleanupOldHistory: vi.fn() } as any,
      alertService: { notifyFailureIfPersistent: vi.fn(), notifyRecovered: vi.fn().mockRejectedValue(new Error('db down')) } as any,
      createExecutionService: () => ({ execute: vi.fn().mockResolvedValue({ employees: { processed: 1, created: 1, updated: 0 } }) } as any),
    });
    await scheduler.start();
    await expect(callbacksBySchedule.get('0 4 * * *')?.[0]?.()).resolves.toBeUndefined();
    expect(completeHistory).toHaveBeenCalled();
    expect(failHistory).not.toHaveBeenCalled();
  });

  it('scheduled execution should suppress alerts on GmailRateLimitedDeferredError', async () => {
    const { CsvImportScheduler } = await import('../csv-import-scheduler.js');
    const { GmailRateLimitedDeferredError } = await import('../../backup/gmail-request-gate.service.js');

    loadMock.mockResolvedValue({
      storage: { provider: 'dropbox', options: { dropbox: { accessToken: 'dummy' } } },
      csvImports: [
        {
          id: 'test-1',
          name: 'Test Import',
          targets: [{ type: 'employees', source: '/backups/csv/employees.csv' }],
          schedule: '0 4 * * *',
          enabled: true,
          replaceExisting: false,
        },
      ],
    });

    const executionExecute = vi.fn().mockRejectedValue(
      new GmailRateLimitedDeferredError({
        operation: 'gmail.users.messages.list',
        cooldownUntil: new Date('2026-02-19T12:00:30.000Z'),
        retryAfterMs: 30_000,
      })
    );

    const mockFailHistory = vi.fn().mockResolvedValue(undefined);
    const mockNotifyFailure = vi.fn().mockResolvedValue(undefined);
    const mockNotifyRecovered = vi.fn().mockResolvedValue(undefined);

    const scheduler = new CsvImportScheduler({
      historyService: {
        createHistory: vi.fn().mockResolvedValue('history-1'),
        completeHistory: vi.fn(),
        failHistory: mockFailHistory,
        cleanupOldHistory: vi.fn(),
      } as any,
      alertService: {
        notifyFailureIfPersistent: mockNotifyFailure,
        notifyRecovered: mockNotifyRecovered,
      } as any,
      createExecutionService: () => ({ execute: executionExecute } as any),
    });

    await scheduler.start();
    const cb = callbacksBySchedule.get('0 4 * * *')?.[0];
    expect(cb).toBeDefined();

    // Gmail 429 cooldownは「延期」扱いなので throw しない
    await expect(cb?.()).resolves.toBeUndefined();

    expect(mockFailHistory).toHaveBeenCalledTimes(1);
    expect(mockNotifyFailure).not.toHaveBeenCalled();
    expect(mockNotifyRecovered).not.toHaveBeenCalled();
  });

  it('retention cron should call retention service cleanup', async () => {
    const { CsvImportScheduler } = await import('../csv-import-scheduler.js');

    loadMock.mockResolvedValue({
      storage: { provider: 'dropbox', options: { dropbox: { accessToken: 'dummy' } } },
      csvImports: [],
    });

    const cleanup = vi.fn().mockResolvedValue({
      deletedRows: 1,
      deletedIngestRuns: 1,
      deletedFiles: 1,
      deletedSize: 10,
    });

    const scheduler = new CsvImportScheduler({
      createCsvDashboardRetentionService: () => ({ cleanup } as any),
    });

    await scheduler.start();

    const retentionCb = callbacksBySchedule.get('0 2 1 * *')?.[0];
    expect(retentionCb).toBeDefined();
    await retentionCb?.();

    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('scheduled execution should generate Gmail OAuth expired alert when GmailReauthRequiredError occurs', async () => {
    const { CsvImportScheduler } = await import('../csv-import-scheduler.js');
    const { GmailReauthRequiredError } = await import('../../backup/gmail-oauth.service.js');

    loadMock.mockResolvedValue({
      storage: { provider: 'dropbox', options: { dropbox: { accessToken: 'dummy' } } },
      csvImports: [
        {
          id: 'test-1',
          name: 'Test Import',
          targets: [{ type: 'csvDashboards', source: 'gmail' }],
          schedule: '0 4 * * *',
          enabled: true,
          replaceExisting: false,
        },
      ],
    });

    const executionExecute = vi.fn().mockRejectedValue(new GmailReauthRequiredError('Gmailの再認可が必要です（invalid_grant）'));
    const mockNotifyFailure = vi.fn().mockResolvedValue(undefined);
    mockCreateAlert.mockResolvedValue({ id: 'alert-1' });
    mockCreateAlertDelivery.mockResolvedValue({ id: 'delivery-1' });

    const scheduler = new CsvImportScheduler({
      historyService: {
        createHistory: vi.fn().mockResolvedValue('history-1'),
        completeHistory: vi.fn(),
        failHistory: vi.fn(),
        cleanupOldHistory: vi.fn(),
      } as any,
      alertService: {
        notifyFailureIfPersistent: mockNotifyFailure,
        notifyRecovered: vi.fn(),
      } as any,
      createExecutionService: () => ({ execute: executionExecute } as any),
    });

    await scheduler.start();
    const cb = callbacksBySchedule.get('0 4 * * *')?.[0];
    expect(cb).toBeDefined();

    await expect(cb?.()).rejects.toThrow();

    // CSVダッシュボードへの取込の失敗は、取込ごとの知らせ(csv-feed-freshness-evaluator)が知らせる
    expect(mockNotifyFailure).not.toHaveBeenCalled();
    // Gmail認証切れアラートも生成される（定期実行時のみ）
    expect(mockCreateAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: 'gmail-oauth-expired',
          message: 'Gmail認証が切れています。管理コンソールの「OAuth認証」を実行してください。',
        }),
      })
    );
    expect(mockCreateAlertDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          routeKey: 'ops',
          channel: 'SLACK',
          status: 'PENDING',
        }),
      })
    );
  });

  it('manual execution should NOT generate Gmail OAuth expired alert', async () => {
    const { CsvImportScheduler } = await import('../csv-import-scheduler.js');
    const { GmailReauthRequiredError } = await import('../../backup/gmail-oauth.service.js');

    loadMock.mockResolvedValue({
      storage: { provider: 'dropbox', options: { dropbox: { accessToken: 'dummy' } } },
      csvImports: [
        {
          id: 'test-1',
          name: 'Test Import',
          targets: [{ type: 'csvDashboards', source: 'gmail' }],
          schedule: '0 4 * * *',
          enabled: true,
          replaceExisting: false,
        },
      ],
    });

    const executionExecute = vi.fn().mockRejectedValue(new GmailReauthRequiredError('Gmailの再認可が必要です（invalid_grant）'));
    const mockNotifyFailure = vi.fn().mockResolvedValue(undefined);

    const scheduler = new CsvImportScheduler({
      historyService: {
        createHistory: vi.fn().mockResolvedValue('history-1'),
        completeHistory: vi.fn(),
        failHistory: vi.fn(),
        cleanupOldHistory: vi.fn(),
      } as any,
      alertService: {
        notifyFailureIfPersistent: mockNotifyFailure,
        notifyRecovered: vi.fn(),
      } as any,
      createExecutionService: () => ({ execute: executionExecute } as any),
    });

    // 手動実行
    await expect(scheduler.runImport('test-1')).rejects.toThrow();

    // 手動実行の失敗は画面に出るのでチャットへは知らせない
    expect(mockNotifyFailure).not.toHaveBeenCalled();
    // Gmail認証切れアラートは生成されない（手動実行時）
    expect(mockCreateAlert).not.toHaveBeenCalled();
  });

  it('tracks manual Gmail CSV activity for the complete effective execution', async () => {
    const { CsvImportScheduler } = await import('../csv-import-scheduler.js');
    let releaseExecution!: (value: { employees: { processed: number; created: number; updated: number } }) => void;
    const execution = new Promise<{ employees: { processed: number; created: number; updated: number } }>(
      (resolve) => {
        releaseExecution = resolve;
      }
    );

    loadMock.mockResolvedValue({
      storage: { provider: 'gmail', options: { gmail: { accessToken: 'dummy' } } },
      csvImports: [
        {
          id: 'gmail-manual',
          targets: [{ type: 'employees', source: '計測機器持出状況' }],
          schedule: '0 4 * * *',
          enabled: true,
          replaceExisting: false,
        },
      ],
    });

    const scheduler = new CsvImportScheduler({
      historyService: {
        createHistory: vi.fn().mockResolvedValue('history-1'),
        completeHistory: vi.fn(),
        failHistory: vi.fn(),
        cleanupOldHistory: vi.fn(),
      } as any,
      alertService: {
        notifyFailureIfPersistent: vi.fn(),
        notifyRecovered: vi.fn(),
      } as any,
      createExecutionService: () => ({ execute: vi.fn(() => execution) } as any),
    });

    const running = scheduler.runImport('gmail-manual');
    await vi.waitFor(() => expect(scheduler.isGmailImportRunning()).toBe(true));
    releaseExecution({ employees: { processed: 1, created: 1, updated: 0 } });
    await running;
    expect(scheduler.isGmailImportRunning()).toBe(false);
  });

  it('tracks scheduled Gmail CSV activity and releases it after failure', async () => {
    const { CsvImportScheduler } = await import('../csv-import-scheduler.js');
    let rejectExecution!: (reason: unknown) => void;
    const execution = new Promise<never>((_resolve, reject) => {
      rejectExecution = reject;
    });

    loadMock.mockResolvedValue({
      storage: { provider: 'dropbox', options: {} },
      csvImports: [
        {
          id: 'gmail-scheduled',
          provider: 'gmail',
          targets: [{ type: 'employees', source: '計測機器持出状況' }],
          schedule: '15 4 * * *',
          enabled: true,
          replaceExisting: false,
        },
      ],
    });

    const scheduler = new CsvImportScheduler({
      historyService: {
        createHistory: vi.fn().mockResolvedValue('history-1'),
        completeHistory: vi.fn(),
        failHistory: vi.fn(),
        cleanupOldHistory: vi.fn(),
      } as any,
      alertService: {
        notifyFailureIfPersistent: vi.fn(),
        notifyRecovered: vi.fn(),
      } as any,
      createExecutionService: () => ({ execute: vi.fn(() => execution) } as any),
    });

    await scheduler.start();
    const callback = callbacksBySchedule.get('15 4 * * *')?.[0];
    const running = Promise.resolve(callback?.());
    await vi.waitFor(() => expect(scheduler.isGmailImportRunning()).toBe(true));
    rejectExecution(new Error('failed'));
    await expect(running).rejects.toThrow('failed');
    expect(scheduler.isGmailImportRunning()).toBe(false);
  });

  it('manual Gmail csvDashboards run should fail when no matching message exists', async () => {
    const { CsvImportScheduler } = await import('../csv-import-scheduler.js');

    loadMock.mockResolvedValue({
      storage: { provider: 'dropbox', options: { dropbox: { accessToken: 'dummy' } } },
      csvImports: [
        {
          id: 'test-1',
          name: 'Test Import',
          provider: 'gmail',
          targets: [{ type: 'csvDashboards', source: 'dashboard-1' }],
          schedule: '0 4 * * *',
          enabled: true,
          replaceExisting: false,
        },
      ],
    });

    const executionExecute = vi.fn().mockResolvedValue({ csvDashboards: {} });
    const mockFailHistory = vi.fn().mockResolvedValue(undefined);
    const mockNotifyFailure = vi.fn().mockResolvedValue(undefined);

    const scheduler = new CsvImportScheduler({
      historyService: {
        createHistory: vi.fn().mockResolvedValue('history-1'),
        completeHistory: vi.fn(),
        failHistory: mockFailHistory,
        cleanupOldHistory: vi.fn(),
      } as any,
      alertService: {
        notifyFailureIfPersistent: mockNotifyFailure,
        notifyRecovered: vi.fn(),
      } as any,
      createExecutionService: () => ({ execute: executionExecute } as any),
    });

    await expect(scheduler.runImport('test-1')).rejects.toThrow('No matching Gmail message found');
    expect(mockFailHistory).toHaveBeenCalledTimes(1);
    expect(mockNotifyFailure).not.toHaveBeenCalled();
  });
});
