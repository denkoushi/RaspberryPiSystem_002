import { describe, expect, it } from 'vitest';

import { attachDayGoal, dayGoalAxisTime, dayGoalClock, dayGoalClockTime, dayGoalDuration, initialDayGoal, resolveDayGoal } from './planningBoardDayGoal';
import { jstDay, type GanttBar, type GanttRow } from './planningBoardGanttLayout';

const today = Math.floor(jstDay(new Date('2026-12-01T16:00:00Z')));
const at = (minutes: number) => today + minutes / 1440;
const bar = (itemId: string, start: number, end: number): GanttBar => ({
  item: { itemId } as GanttBar['item'], start: at(start), end: at(end),
  resource: '021', partKey: itemId, due: null, unknown: false, tone: 'planned', overlaps: [], flagged: false
});
const row = (key: string, ...bars: GanttBar[]): GanttRow => ({ key, label: key, detail: '', bars, connectors: [], flagged: false });

describe('planning board day goal', () => {
  it('defaults to the current JST date at 17:00, even before UTC midnight', () => {
    expect(initialDayGoal(today)).toEqual({
      time: jstDay(new Date('2026-12-02T08:00:00Z')), rowKey: null, anchor: null
    });
  });

  it('keeps the fractional offset from a containing bar when it shifts and changes lanes', () => {
    const goal = attachDayGoal(row('021', bar('order-1', 480, 600), bar('order-2', 600, 660)), at(510.5));
    expect(goal.anchor?.itemId).toBe('order-1');
    expect(goal.anchor?.offsetMinutes).toBeCloseTo(30.5);
    expect(resolveDayGoal(goal, [row('022', bar('order-1', 540, 660))])).toEqual({ rowKey: '022', time: at(570.5) });
  });

  it('uses the latest preceding bar in a gap', () => {
    const goal = attachDayGoal(row('021', bar('later', 660, 720), bar('latest', 540, 600), bar('earlier', 480, 540)), at(630));
    expect(goal.anchor?.itemId).toBe('latest');
    expect(goal.anchor?.offsetMinutes).toBeCloseTo(90);
  });

  it('retains the absolute drop time when the bar disappears or the destination is empty', () => {
    const time = at(510);
    const empty = row('021');
    const attached = attachDayGoal(row('021', bar('order-1', 480, 600)), time);
    expect(resolveDayGoal(attached, [empty])).toEqual({ rowKey: '021', time });
    expect(attachDayGoal(empty, time)).toEqual({ rowKey: '021', time, anchor: null });
    expect(attachDayGoal(row('021', bar('later', 540, 600)), time).anchor).toBeNull();
  });

  it('inverts the folded timeline across a work break', () => {
    const window = { key: '0', day: today, start: at(480), end: at(870), working: true,
      periods: [{ start: at(480), end: at(720) }, { start: at(750), end: at(870) }] };
    expect(dayGoalAxisTime(at(780), window)).toBeCloseTo(at(750), 9);
    expect(dayGoalClockTime(at(750), window)).toBeCloseTo(at(780), 9);
  });

  it.each([[390, '6時間30分'], [389.99, '6時間29分'], [-1, '0時間0分']])('formats %s elapsed minutes', (elapsed, label) => {
    expect(dayGoalDuration(at(480 + elapsed), at(480))).toBe(label);
  });

  it('names the clock time of the mark', () => {
    expect(dayGoalClock(at(1020))).toBe('17:00');
    expect(dayGoalClock(at(1440 + 365.9))).toBe('06:06');
  });
});
