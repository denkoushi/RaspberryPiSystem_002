import { describe, expect, it, vi } from 'vitest';
import { buildScheduleRowPresenceCondition, readScheduleRowPresence } from '../schedule-row-presence.service.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';

import { evaluateScheduleDay, readScheduleDayReview, scheduleDayNotice } from '../schedule-complete-day.js';

const base = new Date('2026-12-16T15:00:00Z');
const mail = (day: number, i: number) => new Date(+base + day * 86400000 + i * 60000);
const eight = Array.from({ length: 8 }, (_, i) => [i]);

// Each group is a mail. Each number stands for a block of ten rows.
function review(...days: number[][][]) {
  const seen = new Map<number, number>();
  const messages = days.flatMap((groups, day) => groups.map((group, i) => {
    const received = mail(day, i);
    for (const block of group) seen.set(block, +received);
    return { received, rows: group.length * 10 };
  }));
  const counts = new Map<number, number>();
  for (const time of seen.values()) counts.set(time, (counts.get(time) ?? 0) + 10);
  return evaluateScheduleDay(base, messages, counts);
}

describe('schedule day coverage', () => {
  it('advances after all eight mails', () => {
    expect(review(eight, eight)).toMatchObject({ complete: true, cutoff: mail(1, 0) });
  });
  it('waits during ingestion', () => {
    expect(review(eight, eight.slice(0, 3)).complete).toBe(false);
  });
  it('waits when a mail is missing', () => {
    expect(review(eight, eight.slice(1)).complete).toBe(false);
  });
  it('checks intermediate days when a different mail is missing next day', () => {
    const result = review(eight, eight.slice(1), eight.slice(0, 7));
    expect(result.complete).toBe(false);
    expect(result.insufficient).toEqual([{ received: mail(1, 6), rows: 10, ratio: 0 }]);
  });
  it('accepts additional mail', () => {
    expect(review(eight, [...eight, [8]]).complete).toBe(true);
  });
  it('uses the largest size for repeated receipts and includes exactly 20%', () => {
    const first = { received: base, rows: 10 };
    const next = { received: mail(1, 0), rows: 8 };
    const evaluate = (messages: typeof first[]) => evaluateScheduleDay(base, messages, new Map([[+base, 8]]));
    expect(evaluate([first, next, first, { ...first, rows: 8 }])).toEqual(evaluate([first, next]));
    expect(evaluate([first, next]).complete).toBe(true);
  });
  it('accepts regrouped mail', () => {
    expect(review(eight, [[0, 2, 4, 6], [1, 3, 5, 7]]).complete).toBe(true);
  });
  it('requires a base, a newer day and at least one previous mail', () => {
    expect(evaluateScheduleDay(null, [{ received: base, rows: 10 }], new Map()).complete).toBe(false);
    expect(review(eight).complete).toBe(false);
    expect(review([], eight).complete).toBe(false);
  });
});

describe('schedule day notice', () => {
  const next = mail(1, 0);
  const failed = { messageId: 'missing', startedAt: mail(1, 1), status: 'FAILED', rowsProcessed: 0, rowSeenRecordedAt: null };
  function client(advanced: boolean, remaining: number, extra: (typeof failed)[] = [], notice = true) {
    const runs = [base, next].map(startedAt => ({
      startedAt, rowsProcessed: 10, completedAt: startedAt, status: 'COMPLETED', rowSeenRecordedAt: startedAt, messageId: String(+startedAt)
    }));
    const findMany = vi.fn().mockResolvedValue([...runs, ...extra]);
    if (notice) findMany.mockResolvedValueOnce(advanced ? runs : runs.slice(0, 1));
    return {
      csvDashboardIngestRun: { findMany },
      productionScheduleRowSeen: { groupBy: vi.fn().mockResolvedValue([{ lastSeenAt: base, _count: remaining }]) }
    } as never;
  }
  it('waits two hours after completion and lists insufficient mail', async () => {
    const due = +next + 7200000;
    expect(await scheduleDayNotice(client(false, 9), new Date(due - 1))).toBeNull();
    expect(await scheduleDayNotice(client(false, 9), new Date(due))).toMatch(/2026-12-17 で止まっています。.*10行 10.0%/);
  });
  it('stays open right after the next incomplete day, including a repeated import', async () => {
    const later = [mail(2, 0), mail(2, 9)].map(startedAt => ({ messageId: 'later', startedAt, completedAt: startedAt, status: 'COMPLETED',
      rowsProcessed: 10, rowSeenRecordedAt: startedAt }));
    expect(await scheduleDayNotice(client(false, 9, later), new Date(+mail(2, 9) + 1))).toContain('2026-12-17 で止まっています');
  });
  it.each(['FAILED', 'PROCESSING'])('waits for a completed retry of %s mail on the latest day', async status => {
    const pending = { ...failed, status };
    const check = (...extra: (typeof failed)[]) => readScheduleDayReview(client(false, 0, extra, false), base);
    expect(await check(pending, pending, { ...failed, messageId: 'earlier', startedAt: next }))
      .toMatchObject({ complete: false, unfinished: [next, pending.startedAt] });
    expect(await check(pending, { ...failed, status: 'COMPLETED' })).toMatchObject({ complete: true, unfinished: [] });
    expect((await check({ ...pending, startedAt: base })).complete).toBe(true);
  });
  it('lists unfinished mail alongside low ratios or reports a delayed switch', async () => {
    const now = new Date(+next + 7200000);
    expect(await scheduleDayNotice(client(false, 9, [failed]), now)).toMatch(/10行 10.0%、.*0:01:00受信の取り込みが終わっていません/);
    expect(await scheduleDayNotice(client(false, 0, [failed]), now)).toContain('受信の取り込みが終わっていません');
    expect(await scheduleDayNotice(client(false, 0), now)).toContain('切り替えの処理が終わっていません。次の取り込みでやり直します');
  });
  it('reports the previous interval from 20% up to but excluding 60%', async () => {
    expect(await scheduleDayNotice(client(true, 8), next)).toContain('10行 20.0%');
    expect(await scheduleDayNotice(client(true, 5), next)).toContain('10行 50.0%');
    expect(await scheduleDayNotice(client(true, 4), next)).toBeNull();
  });
});

describe('schedule row presence', () => {
  it('uses the latest marked receipt in JST, falling back to startedAt', async () => {
    const findMany = vi.fn().mockResolvedValue([
      { sourceReceivedAt: null, startedAt: base },
      { sourceReceivedAt: new Date(+base - 1), startedAt: mail(1, 0) }
    ]);
    expect(await readScheduleRowPresence({ csvDashboardIngestRun: { findMany } } as never))
      .toEqual({ key: '2026-12-17', cutoff: base });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, scheduleDayCompletedAt: { not: null }
    } }));
  });
  it('disables hiding without a complete day', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    expect(await readScheduleRowPresence({ csvDashboardIngestRun: { findMany } } as never)).toEqual({ key: 'none', cutoff: null });
    expect(buildScheduleRowPresenceCondition(null).sql).toBe('TRUE');
  });
  it('builds the shared row-level existence predicate with a bound inclusive cutoff', () => {
    const cutoff = new Date('2026-11-13T15:00:00Z');
    const sql = buildScheduleRowPresenceCondition(cutoff);
    expect(sql.sql).toContain('s."dataHash" = "CsvDashboardRow"."dataHash" AND s."lastSeenAt" >= ?');
    expect(sql.values).toEqual([cutoff]);
  });
});
