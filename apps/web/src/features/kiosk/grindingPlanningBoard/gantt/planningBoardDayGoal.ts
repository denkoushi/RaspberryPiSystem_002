import { singleResourceWindowTime, type SingleResourceWindow } from './planningBoardSingleResourceWindows';

import type { GanttBar, GanttRow } from './planningBoardGanttLayout';
import type { GanttReads } from './planningBoardGanttReads';

export const MINUTES_PER_DAY = 1440;
/** Day values are fractions of a day; this is one millisecond. */
export const ONE_MS_IN_DAYS = 1 / 86_400_000;

export type DayGoal = {
  time: number;
  rowKey: string | null;
  anchor: { itemId: string; offsetMinutes: number } | null;
};

export function initialDayGoal(today: number): DayGoal {
  return { time: today + 17 / 24, rowKey: null, anchor: null };
}

function goalWindow(reads: GanttReads, resource: string, time: number) {
  if (!Number.isFinite(time)) return [];
  const { start } = reads.bounds();
  // Windows are half-open, but the goal includes both endpoints and zero-length marks.
  const to = time + ONE_MS_IN_DAYS;
  for (let span = 1; ; span *= 8) {
    const bars = reads.markedWindow(resource, time - span, to).bars;
    if (time - span <= start || bars.some(bar => bar.start != null && bar.start <= time && (bar.start >= time - span || bar.end! >= time))) return bars;
  }
}

export function attachDayGoal(row: Pick<GanttRow, 'key' | 'bars'>, time: number, reads?: GanttReads): DayGoal {
  let containing: GanttBar | undefined;
  let preceding: GanttBar | undefined;
  for (const bar of reads ? goalWindow(reads, row.key, time) : row.bars) {
    if (bar.start == null || bar.end == null || bar.start > time) continue;
    if (!preceding || bar.start >= preceding.start!) preceding = bar;
    if (time <= bar.end && (!containing || bar.start >= containing.start!)) containing = bar;
  }
  const bar = containing ?? preceding;
  return { time, rowKey: row.key, anchor: bar ? {
    itemId: bar.item.itemId, offsetMinutes: (time - bar.start!) * MINUTES_PER_DAY
  } : null };
}

export function resolveDayGoal(goal: DayGoal, rows: readonly GanttRow[], panes?: readonly GanttReads[]) {
  if (goal.anchor) {
    const { itemId, offsetMinutes } = goal.anchor;
    const anchor = panes?.map(reads => reads.item(itemId).bar).find(bar => bar && !bar.arrivalPending);
    for (const row of rows) {
      const bar = panes ? anchor?.resource === row.key ? anchor : undefined : row.bars.find(entry => entry.item.itemId === itemId);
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
