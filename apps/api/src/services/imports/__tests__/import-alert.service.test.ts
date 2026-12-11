import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../lib/prisma.js', () => ({ prisma: {} }));
vi.mock('../../kiosk-inquiry/system-notice.service.js', () => ({ deliverSystemNotice: vi.fn() }));

import { ImportAlertService } from '../import-alert.service.js';

const now = new Date('2026-12-11T12:00:00Z');
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

function setup(lastSuccess: Date | null, failures: Array<{ startedAt: Date; errorMessage: string | null }>) {
  const deliver = vi.fn().mockResolvedValue(undefined);
  const findMany = vi.fn(async ({ where }: { where: { startedAt: { gt: Date } } }) =>
    failures.filter((row) => row.startedAt > where.startedAt.gt));
  const db = { csvImportHistory: {
    findFirst: vi.fn().mockResolvedValue(lastSuccess ? { startedAt: lastSuccess } : null), findMany
  } } as never;
  return { deliver, service: new ImportAlertService({ deliver, db }) };
}

const params = { scheduleId: 's1', scheduleName: '生産日程', errorMessage: 'Gmail\n timeout', now };

describe('ImportAlertService', () => {
  it('stays quiet for a single failure', async () => {
    const { deliver, service } = setup(hoursAgo(30), [{ startedAt: hoursAgo(20), errorMessage: 'x' }]);
    await service.notifyFailureIfPersistent(params);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('stays quiet for a burst of failures shorter than 12 hours', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ startedAt: hoursAgo(11 - i * 0.25), errorMessage: 'x' }));
    const { deliver, service } = setup(hoursAgo(12), rows);
    await service.notifyFailureIfPersistent(params);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('opens the notice when failures continue for 12 hours since the last success', async () => {
    const { deliver, service } = setup(hoursAgo(40), [
      { startedAt: hoursAgo(50), errorMessage: 'before success' },
      { startedAt: hoursAgo(13), errorMessage: 'x' },
      { startedAt: hoursAgo(1), errorMessage: 'x' }
    ]);
    await service.notifyFailureIfPersistent(params);
    expect(deliver).toHaveBeenCalledWith({
      key: 'csv-import:s1:failed', title: 'CSV取込 生産日程', state: 'open',
      body: '「生産日程」の取込が 13時間 失敗し続けています（2回）。最後のエラー: Gmail timeout'
    }, now);
  });

  it('does not count 429 deferrals or manual runs that found no mail', async () => {
    const { deliver, service } = setup(null, [
      { startedAt: hoursAgo(20), errorMessage: 'Gmail API is rate limited; deferred until 2026-12-11T00:00:00.000Z' },
      { startedAt: hoursAgo(18), errorMessage: 'No matching Gmail message found for CSV dashboard import' },
      { startedAt: hoursAgo(1), errorMessage: 'x' }
    ]);
    await service.notifyFailureIfPersistent(params);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('posts recovery under the same key', async () => {
    const { deliver, service } = setup(null, []);
    await service.notifyRecovered({ scheduleId: 's1', scheduleName: '生産日程', now });
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ key: 'csv-import:s1:failed', state: 'recovered' }), now);
  });
});
