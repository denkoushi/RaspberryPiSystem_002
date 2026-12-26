import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  load: vi.fn(), findMany: vi.fn(), cron: new Map<string, () => Promise<void>>()
}));
vi.mock('node-cron', () => ({
  validate: () => true,
  default: { schedule: (key: string, callback: () => Promise<void>) => {
    mocks.cron.set(key, callback);
    return { stop: () => mocks.cron.delete(key) };
  } }
}));
vi.mock('../fkojunst-import-schedule.ensure.js', () => ({ loadBackupConfigWithFkojunstImportScheduleEnsured: mocks.load }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: { csvImportHistory: { findMany: mocks.findMany } } }));
vi.mock('../../../lib/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  vi.useRealTimers();
  mocks.cron.clear();
  vi.clearAllMocks();
});

async function setup() {
  const { CsvImportScheduler } = await import('../csv-import-scheduler.js');
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-23T17:00:00Z'));
  const config = { storage: { provider: 'gmail' }, csvImports: ['A', 'B', 'C'].map((id, i) => ({
    id, enabled: true, schedule: i ? `${i} * * * *` : '0 0 * * *', targets: [{ type: 'csvDashboards', source: id }]
  })) };
  mocks.load.mockResolvedValue({ config });
  mocks.findMany.mockResolvedValue([]);
  let release!: () => void;
  const first = new Promise<void>(resolve => { release = resolve; });
  const execute = vi.fn().mockResolvedValue({}).mockImplementationOnce(async () => { await first; return {}; });
  const scheduler = new CsvImportScheduler({
    historyService: { createHistory: vi.fn().mockResolvedValue('h'), completeHistory: vi.fn(), failHistory: vi.fn() } as any,
    createExecutionService: () => ({ execute } as any)
  });
  await scheduler.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(execute).toHaveBeenCalledOnce();
  expect(scheduler.isScheduledGmailRunning()).toBe(true);
  await mocks.cron.get('1 * * * *')!();
  await mocks.cron.get('2 * * * *')!();
  return { scheduler, execute, config, release };
}

describe('Gmail cron registration', () => {
  it('keeps waiting imports on reload without starting recovery twice', async () => {
    const { scheduler, execute, config, release } = await setup();
    const next = structuredClone(config);
    next.csvImports[1].enabled = false;
    mocks.load.mockResolvedValue({ config: next });
    await scheduler.reload();
    expect(mocks.findMany).toHaveBeenCalledOnce();
    expect(scheduler.isImportRunning('A')).toBe(true);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(execute.mock.calls.map(([params]) => params.importSchedule.id)).toEqual(['A', 'C']);
    expect(scheduler.isScheduledGmailRunning()).toBe(false);
    scheduler.stop();
  });

  it('does not start queued work or reload on standby', async () => {
    const { scheduler, execute, release } = await setup();
    scheduler.stop();
    await scheduler.reload();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(execute).toHaveBeenCalledOnce();
    expect(mocks.load).toHaveBeenCalledOnce();
  });
});
