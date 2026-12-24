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
let running = false;
const check = () => recoverGmailImport('a', due, { active: () => true, running: () => running, enqueue });
const stale = { id: 'x', startedAt: due, status: 'PROCESSING', errorMessage: null };
const failed = (errorMessage: string) => ({ ...stale, status: 'FAILED', errorMessage });
const NO_MAIL = 'No matching Gmail message found for CSV dashboard import';
const DEFERRED = 'Gmail API is rate limited; deferred until later';
beforeEach(() => {
  vi.resetAllMocks();
  running = false;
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
  it.each([[], [stale], [failed('timeout')], [failed(NO_MAIL), failed('timeout')], [failed(DEFERRED), stale]]
    .map(rows => ({ rows })))('queues once for $rows', async ({ rows }) => {
    db.findMany.mockResolvedValue(rows);
    await check();
    expect(db.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { scheduleId: 'a', startedAt: { gte: due } } }));
    expect(enqueue).toHaveBeenCalledOnce();
    expect(db.updateMany).not.toHaveBeenCalled();
  });
  it('leaves a completed run alone', async () => {
    db.findMany.mockResolvedValue([stale, { status: 'COMPLETED' }]);
    await check();
    expect(enqueue).not.toHaveBeenCalled();
    expect(db.updateMany).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each([
    [stale, GMAIL_RECOVERY_STOPPED],
    [failed('timeout'), `${GMAIL_RECOVERY_STOPPED} timeout`]
  ])('marks only the last run after the retry ends as %o', async (last, errorMessage) => {
    db.findMany.mockResolvedValueOnce([stale]).mockResolvedValue([last, stale]);
    await check();
    await vi.advanceTimersByTimeAsync(3600000);
    expect(enqueue).toHaveBeenCalledOnce();
    expect(db.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'x', status: last.status },
      data: { status: 'FAILED', completedAt: new Date(+now + 3600000), errorMessage }
    });
    expect(vi.getTimerCount()).toBe(0);
  });
  it('checks again after a database error', async () => {
    db.findMany.mockRejectedValueOnce(new Error('db')).mockResolvedValue([stale]);
    await check();
    expect(enqueue).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3600000);
    expect(enqueue).toHaveBeenCalledOnce();
  });
  it('gives up when the next day\'s run is due', async () => {
    db.findMany.mockResolvedValue([stale]);
    await check();
    await vi.advanceTimersByTimeAsync(24 * 3600000);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('does not mark twice', async () => {
    db.findMany.mockResolvedValue([failed(GMAIL_RECOVERY_STOPPED), stale]);
    await check();
    expect(db.updateMany).not.toHaveBeenCalled();
  });
  it('rechecks a recent run before retrying', async () => {
    db.findMany.mockResolvedValue([{ ...stale, startedAt: now }]);
    await check();
    expect(enqueue).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3600001);
    expect(enqueue).toHaveBeenCalledOnce();
  });
  it('never touches a run this process is still executing, however long it takes', async () => {
    db.findMany.mockResolvedValue([stale, stale]);
    running = true;
    await check();
    await vi.advanceTimersByTimeAsync(3600000);
    expect(enqueue).not.toHaveBeenCalled();
    expect(db.updateMany).not.toHaveBeenCalled();
    running = false;
    await vi.advanceTimersByTimeAsync(3600000);
    expect(db.updateMany).toHaveBeenCalledOnce();
  });
  it('does not fail a run finished by the outgoing leader', async () => {
    db.findMany.mockResolvedValueOnce([{ ...stale, startedAt: now }, stale]).mockResolvedValue([{ status: 'COMPLETED' }, stale]);
    await check();
    await vi.advanceTimersByTimeAsync(3600001);
    expect(db.updateMany).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });
});
