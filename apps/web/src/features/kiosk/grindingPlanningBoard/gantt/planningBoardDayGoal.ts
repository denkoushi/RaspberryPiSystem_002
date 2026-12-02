import { singleResourceWindowTime, type SingleResourceWindow } from './planningBoardSingleResourceWindows';

import type { GanttBar, GanttRow } from './planningBoardGanttLayout';

const MINUTES_PER_DAY = 1440;

export type DayGoal = {
  time: number;
  rowKey: string | null;
  anchor: { itemId: string; offsetMinutes: number } | null;
};

export function initialDayGoal(today: number): DayGoal {
  return { time: today + 17 / 24, rowKey: null, anchor: null };
}

export function attachDayGoal(row: Pick<GanttRow, 'key' | 'bars'>, time: number): DayGoal {
  let containing: GanttBar | undefined;
  let preceding: GanttBar | undefined;
  for (const bar of row.bars) {
    if (bar.start == null || bar.end == null || bar.start > time) continue;
    if (!preceding || bar.start >= preceding.start!) preceding = bar;
    if (time <= bar.end && (!containing || bar.start >= containing.start!)) containing = bar;
  }
  const bar = containing ?? preceding;
  return { time, rowKey: row.key, anchor: bar ? {
    itemId: bar.item.itemId, offsetMinutes: (time - bar.start!) * MINUTES_PER_DAY
  } : null };
}

export function resolveDayGoal(goal: DayGoal, rows: readonly GanttRow[]) {
  if (goal.anchor) {
    const { itemId, offsetMinutes } = goal.anchor;
    for (const row of rows) {
      const bar = row.bars.find((entry) => entry.item.itemId === itemId);
      if (bar?.start != null && bar.end != null) {
        return { rowKey: row.key, time: bar.start + offsetMinutes / MINUTES_PER_DAY };
      }
    }
  }
  return { rowKey: goal.rowKey, time: goal.time };
}

export function dayGoalDuration(time: number, now: number): string {
  // The fractional-day axis can put an exact minute fractionally below its boundary.
  const minutes = Math.max(0, Math.floor(Math.round((time - now) * 86_400_000) / 60_000));
  return `${Math.floor(minutes / 60)}時間${minutes % 60}分`;
}

export function dayGoalClock(time: number): string {
  const minutes = Math.round((((time % 1) + 1) % 1) * MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export function dayGoalAxisTime(time: number, window?: SingleResourceWindow) {
  return window ? singleResourceWindowTime(window, time) : time;
}

export function dayGoalClockTime(axisTime: number, window?: SingleResourceWindow) {
  if (!window?.working) return axisTime;
  let elapsed = axisTime - window.start;
  for (const period of window.periods) {
    const duration = period.end - period.start;
    if (elapsed <= duration) return period.start + elapsed;
    elapsed -= duration;
  }
  return window.end;
}
