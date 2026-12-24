import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const db = vi.hoisted(() => ({ findMany: vi.fn(), updateMany: vi.fn() }));
const warn = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/prisma.js', () => ({ prisma: { csvImportHistory: db } }));
vi.mock('../../../lib/logger.js', () => ({ logger: { warn } }));
vi.mock('../../kiosk-inquiry/system-notice.service.js', () => ({ deliverSystemNotice: vi.fn() }));
import { dailyDueAt, recoverGmailImport } from '../gmail-import-recovery.js';
import { GMAIL_RECOVERY_STOPPED } from '../import-alert.service.js';

const now = new Date('2026-12-23T17:00:00Z');
const due = new Date('2026-12-23T15:00:00Z');
const enqueue = vi.fn();
const check = () => recoverGmailImport('a', due, () => true, enqueue);
const stale = { startedAt: due, status: 'PROCESSING' };
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(now);
});
afterEach(() => { vi.useRealTimers(); });

describe('Gmail startup recovery', () => {
  it('uses the JST weekday and day boundary', () => {
    expect(dailyDueAt(now, '0 0 24 12 *')).toEqual(due);
    expect(dailyDueAt(now, '0 0 25 12 *')).toBeUndefined();
    expect(dailyDueAt(now, '0 0 * * 4')).toEqual(due);
    expect(dailyDueAt(new Date(+due - 1), '0 0 * * 4')).toBeUndefined();
    expect(dailyDueAt(new Date(+due + 1), '0 0 * * *')).toEqual(due);
  });
  it.each(['30 2 * * *', '*/30 * * * *', '0 0,1 * * *', '0 0 * * 3'])('ignores %s', cron => {
    expect(dailyDueAt(now, cron)).toBeUndefined();
  });
  it.each([[], [stale], [{ ...stale, status: 'FAILED' }]].map(rows => ({ rows })))('queues once for $rows', async ({ rows }) => {
    db.findMany.mockResolvedValue(rows);
    await check();
    expect(db.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { scheduleId: 'a', startedAt: { gte: due } } }));
    expect(enqueue).toHaveBeenCalledOnce();
  });
  it('leaves a completed run alone', async () => {
    db.findMany.mockResolvedValue([stale, { status: 'COMPLETED' }]);
    await check();
    expect(enqueue).not.toHaveBeenCalled();
    expect(db.updateMany).not.toHaveBeenCalled();
  });
  it('marks only stale processing rows after the second interruption', async () => {
    db.findMany.mockResolvedValue([stale, stale]);
    await check();
    expect(enqueue).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
    expect(db.updateMany).toHaveBeenCalledWith({
      where: { scheduleId: 'a', status: 'PROCESSING', startedAt: { gte: due, lt: new Date(+now - 3600000) } },
      data: { status: 'FAILED', completedAt: now, errorMessage: GMAIL_RECOVERY_STOPPED }
    });
  });
  it('rechecks a recent run before retrying', async () => {
    db.findMany.mockResolvedValue([{ ...stale, startedAt: now }]);
    await check();
    expect(enqueue).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3600001);
    expect(enqueue).toHaveBeenCalledOnce();
  });
  it('does not fail a run finished by the outgoing leader', async () => {
    db.findMany.mockResolvedValueOnce([{ ...stale, startedAt: now }, stale]).mockResolvedValue([{ status: 'COMPLETED' }, stale]);
    await check();
    await vi.advanceTimersByTimeAsync(3600001);
    expect(db.updateMany).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });
});
