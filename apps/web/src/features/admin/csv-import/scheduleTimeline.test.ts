import { describe, expect, it } from 'vitest';

import {
  ALL_DAYS,
  autoAdjust,
  countConflictPairs,
  durationsFromHistory,
  findConflicts,
  findRoomiestTiming,
  firesOn,
  formatCronTiming,
  formatTimingShort,
  moveMarker,
  parseCronTiming,
  shiftTiming,
  toDaily,
  withInterval,
  type TimelineEntry
} from './scheduleTimeline';

function entry(id: string, cron: string, overrides: Partial<TimelineEntry> = {}): TimelineEntry {
  return {
    ...parseCronTiming(cron)!,
    id,
    name: id,
    enabled: true,
    gated: true,
    durationSec: 45,
    editable: true,
    ...overrides
  };
}

// 2026-10-01 時点の本番に近い並び
const production = () => [
  entry('rigging', '*/30 * * * *'),
  entry('measuring', '15,30,45 * * * 0,1,2,3,4,5,6'),
  entry('machine', '21,36,51 * * * 0,1,2,3,4,5,6'),
  entry('order', '24,39,54 * * * 0,1,2,3,4,5,6'),
  entry('inventory', '*/5 * * * *', { gated: false }),
  entry('fkobaino', '25 6 * * 1,2,3,4,5,6', { durationSec: 240 })
];

describe('parseCronTiming / formatCronTiming', () => {
  it('reads step, list and time-of-day crons', () => {
    expect(parseCronTiming('*/30 * * * *')).toEqual({ minutes: [0, 30], hours: null, days: ALL_DAYS });
    expect(parseCronTiming('21,36,51 * * * 0,1,2,3,4,5,6')).toEqual({ minutes: [21, 36, 51], hours: null, days: ALL_DAYS });
    expect(parseCronTiming('25 6 * * 1,2,3,4,5,6')).toEqual({ minutes: [25], hours: [6], days: [1, 2, 3, 4, 5, 6] });
    expect(parseCronTiming('25 * * * 1,2-6/2')?.days).toEqual([2, 4, 6]);
  });

  it('rejects crons the board cannot draw', () => {
    expect(parseCronTiming('0 2 1 * *')).toBeNull();
    expect(parseCronTiming('abc')).toBeNull();
    expect(parseCronTiming(undefined)).toBeNull();
  });

  it('writes the shortest equivalent cron', () => {
    expect(formatCronTiming({ minutes: [0, 30], hours: null, days: ALL_DAYS })).toBe('*/30 * * * *');
    expect(formatCronTiming({ minutes: [12, 42], hours: null, days: ALL_DAYS })).toBe('12,42 * * * *');
    expect(formatCronTiming({ minutes: [12], hours: null, days: ALL_DAYS })).toBe('12 * * * *');
    expect(formatCronTiming({ minutes: [25], hours: [6], days: [1, 2, 3, 4, 5, 6] })).toBe('25 6 * * 1,2,3,4,5,6');
  });
});

describe('findConflicts', () => {
  it('flags imports that fire in the same minute and ignores ungated ones', () => {
    const conflicts = findConflicts(production(), 0);
    expect(countConflictPairs(conflicts)).toEqual({ hard: 1, soft: 0 });
    expect(conflicts.every((c) => c.same && c.at % 60 === 30)).toBe(true);
    expect(conflicts.some((c) => c.victimId === 'inventory' || c.causeId === 'inventory')).toBe(false);
  });

  it('flags a fire while a long import is running, and right after it', () => {
    const during = findConflicts([entry('long', '25 6 * * *', { durationSec: 240 }), entry('x', '27 6 * * *')], 1);
    expect(during).toEqual([{ victimId: 'x', causeId: 'long', at: 387, causeAt: 385, level: 'hard', same: false }]);
    const after = findConflicts([entry('long', '25 6 * * *', { durationSec: 240 }), entry('x', '30 6 * * *')], 1);
    expect(after.map((c) => c.level)).toEqual(['soft']);
  });

  it('does not warn right after a short import', () => {
    expect(findConflicts([entry('a', '21 * * * *'), entry('b', '22 * * * *')], 1)).toEqual([]);
  });

  it('skips disabled imports and other weekdays', () => {
    const list = [entry('a', '30 6 * * 1'), entry('b', '30 6 * * *', { enabled: false }), entry('c', '30 6 * * 2')];
    expect(findConflicts(list, 1)).toEqual([]);
  });
});

describe('night band', () => {
  const night = { startHour: 20, endHour: 8, intervalMinutes: 20, startMinute: 3 };
  const inHour = (row: TimelineEntry, day: number, hour: number) =>
    firesOn(row, day).filter((time) => Math.floor(time / 60) === hour).map((time) => time % 60);

  it('keeps legacy timing, and leaves no fires in a stopped band', () => {
    const legacy = entry('legacy', '5,35 * * * 6');
    expect(firesOn(legacy, 6)).toHaveLength(48);
    expect(inHour(legacy, 6, 20)).toEqual([5, 35]);
    const stopped = { ...legacy, night: { ...night, intervalMinutes: null } };
    expect(inHour(stopped, 6, 19)).toEqual([5, 35]);
    expect(inHour(stopped, 6, 20)).toEqual([]);
    expect(inHour(stopped, 0, 7)).toEqual([]);
    expect(inHour(stopped, 6, 8)).toEqual([5, 35]);
    expect(toDaily(stopped, 6).night).toBeUndefined();
  });

  it('assigns the hours after midnight to the weekday when night began', () => {
    const timed = entry('sat', '5,35 * * * 6', { night });
    expect(inHour(timed, 6, 7)).toEqual([]);
    expect(inHour(timed, 6, 20)).toEqual([3, 23, 43]);
    expect(inHour(timed, 0, 7)).toEqual([3, 23, 43]);
    expect(inHour(timed, 0, 8)).toEqual([]);
    expect(inHour(timed, 0, 20)).toEqual([]);
  });

  it('uses changed bounds in a band within one calendar day', () => {
    const timed = entry('sat', '5,35 * * * 6', { night: { ...night, startHour: 1, endHour: 4 } });
    expect(inHour(timed, 6, 0)).toEqual([5, 35]);
    expect(inHour(timed, 6, 1)).toEqual([3, 23, 43]);
    expect(inHour(timed, 6, 3)).toEqual([3, 23, 43]);
    expect(inHour(timed, 6, 4)).toEqual([5, 35]);
    expect(inHour(timed, 0, 1)).toEqual([]);
  });

  it('detects night overlaps and the guard across the night/day boundary, then adjusts hourly starts', () => {
    const first = entry('long', '58 7 * * 0', { durationSec: 240 });
    const timed = entry('timed', '3 * * * *', { night });
    const other = entry('other', '9 * * * *', { night: { ...night, intervalMinutes: 60 } });
    const list = [first, timed, other];
    expect(findConflicts(list, 0)).toEqual(expect.arrayContaining([
      expect.objectContaining({ victimId: 'timed', causeId: 'long', at: 483, level: 'soft' }),
      expect.objectContaining({ victimId: 'timed', causeId: 'other', at: 423, level: 'hard', same: true }),
    ]));
    const adjusted = autoAdjust(list);
    expect(adjusted.remaining).toBe(0);
    expect(adjusted.entries[0]).toEqual(first);
  });

  it('moves only the half that overlaps, and shifts day and night independently when both do', () => {
    const quarterNight = { ...night, intervalMinutes: 15, startMinute: 0 };
    const timed = entry('timed', '*/15 * * * *', { night: quarterNight });
    const nightBlocker = entry('night-block', '0 20 * * *');
    const nightOnly = findRoomiestTiming([timed, nightBlocker], 'timed')!;
    expect(nightOnly.minutes).toEqual(timed.minutes);
    expect(nightOnly.night!.startMinute).not.toBe(0);

    // 昼は 10〜14 分、夜は 2〜6 分だけが空く。同じ分数のずらしでは解けない
    const dayBlocker = entry('day-block', '0 10 * * *', { durationSec: 8 * 60 });
    const lateNightBlocker = entry('late-block', '7 21 * * *', { durationSec: 8 * 60 });
    const both = [timed, dayBlocker, nightBlocker, lateNightBlocker];
    const adjusted = autoAdjust(both);
    expect(adjusted.remaining).toBe(0);
    expect(adjusted.movedIds).toEqual(['timed']);
  });

  it('checks both sides of midnight when choosing an adjustment', () => {
    const saturday = entry('sat', '59 23 * * 6', { durationSec: 120 });
    const sunday = entry('sun', '0 * * * 0', { night: { ...night, startHour: 0, endHour: 1, startMinute: 0 } });
    const list = [saturday, sunday];
    expect(findConflicts(list, 0)).toEqual([
      { victimId: 'sun', causeId: 'sat', at: 0, causeAt: -1, level: 'hard', same: false },
    ]);
    expect(autoAdjust(list).remaining).toBe(0);
  });
});

describe('editing', () => {
  it('moves every hourly fire together', () => {
    const moved = moveMarker(parseCronTiming('*/30 * * * *')!, 0, 12);
    expect(formatCronTiming(moved)).toBe('12,42 * * * *');
    expect(shiftTiming(parseCronTiming('*/30 * * * *')!, -1).minutes).toEqual([29, 59]);
  });

  it('carries a once-a-day import across the hour', () => {
    expect(shiftTiming(parseCronTiming('59 6 * * *')!, 1)).toMatchObject({ hours: [7], minutes: [0] });
  });

  it('changes the interval and keeps the first minute', () => {
    expect(withInterval(parseCronTiming('12,42 * * * *')!, 15).minutes).toEqual([12, 27, 42, 57]);
  });

  it('labels timings compactly', () => {
    expect(formatTimingShort(parseCronTiming('12,42 * * * *')!)).toBe(':12 :42');
    expect(formatTimingShort(parseCronTiming('*/5 * * * *')!)).toBe('5分ごと');
    expect(formatTimingShort(parseCronTiming('25 6 * * 1,2,3,4,5,6')!)).toBe('月–土 06:25');
    expect(formatTimingShort({ ...parseCronTiming('*/10 * * * *')!, night: { startHour: 20, endHour: 8, intervalMinutes: null, startMinute: 0 } })).toBe('10分ごと 夜20–08 止める');
    expect(formatTimingShort({ ...parseCronTiming('12,42 * * * *')!, night: { startHour: 20, endHour: 8, intervalMinutes: 60, startMinute: 5 } })).toBe(':12 :42 夜20–08 60分ごと');
  });
});

describe('findRoomiestTiming / autoAdjust', () => {
  it('finds a slot with no conflict on any weekday', () => {
    const list = production();
    const next = findRoomiestTiming(list, 'rigging')!;
    const after = list.map((e) => (e.id === 'rigging' ? next : e));
    expect(ALL_DAYS.flatMap((d) => findConflicts(after, d)).filter((c) => c.victimId === 'rigging' || c.causeId === 'rigging')).toEqual([]);
    // 余裕が最大（前後2分以上）の候補のうち、今の :00 に近いものを選ぶ
    expect(next.minutes).toEqual([3, 33]);
  });

  it('auto-adjust moves only hourly imports and clears the overlap', () => {
    const result = autoAdjust(production());
    // 吊具点検（同時発火）に加えて、FKOBAINO の直後に当たる計測機器も動かす
    expect(result.movedIds).toEqual(['rigging', 'measuring']);
    expect(result.entries.find((e) => e.id === 'fkobaino')).toMatchObject({ hours: [6], minutes: [25] });
    expect(result.remaining).toBe(0);
  });

  it('reports what it could not fix', () => {
    const result = autoAdjust([entry('a', '0 6 * * *'), entry('b', '0 6 * * *')]);
    expect(result.movedIds).toEqual([]);
    expect(result.remaining).toBeGreaterThan(0);
  });
});

describe('durationsFromHistory', () => {
  it('uses the longest of the recent completed runs', () => {
    const run = (seconds: number, status = 'COMPLETED') => ({
      scheduleId: 'a',
      status,
      startedAt: '2026-10-01T00:00:00.000Z',
      completedAt: new Date(Date.UTC(2026, 9, 1, 0, 0, seconds)).toISOString()
    });
    expect(durationsFromHistory([run(20), run(95), run(300, 'FAILED')]).get('a')).toBe(95);
    expect(durationsFromHistory([]).get('a')).toBeUndefined();
  });
});
