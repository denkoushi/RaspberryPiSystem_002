import { WEEKDAYS, dayLabel, isWeekend, weekdayOf, workingPeriods } from './planningBoardGanttLayout';

import type { SingleResourceWindow } from './planningBoardSingleResourceWindows';

const EPSILON = 1e-9;
/** Drawn width of the date label and of a time label (a label of more than four characters is wider). */
const DATE_SPAN = 64;
const LEFT_DATE_X = 5;
const LEFT_DATE_CLEAR = 66;

/** `kind` 'calendar' is a day line of a multi-day row. `x` is px from the row's left edge; `labelLeft` is the label's offset from `x`. */
export type SingleTick = { x: number; kind: 'hour' | 'break' | 'day' | 'calendar'; label?: string; labelLeft?: number };
export type SingleDate = { x: number; label: string };
export type SingleWeekend = { left: number; width: number };
export type SingleRowTicks = { ticks: SingleTick[]; dates: SingleDate[]; weekends: SingleWeekend[] };

const dayOf = (time: number) => Math.floor(time + EPSILON);
const dateText = (day: number) => `${dayLabel(day)}(${WEEKDAYS[weekdayOf(day)]})`;
const timeText = (time: number) => {
  const minute = Math.round((time - dayOf(time)) * 1440);
  return `${minute % 60 ? `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, '0')}` : minute / 60}時`;
};

function calendarRow(window: SingleResourceWindow, first: boolean, dayWidth: number, width: number, reserve: number, scale: number): SingleRowTicks {
  const firstDay = dayOf(window.start);
  const ticks: SingleTick[] = [];
  const weekends: SingleWeekend[] = [];
  for (let day = firstDay; day < window.end - EPSILON; day++) {
    const x = (day - window.start) * dayWidth;
    if (isWeekend(day)) {
      const left = Math.max(0, x);
      const right = Math.min(width, x + dayWidth);
      if (right > left) weekends.push({ left, width: right - left });
    }
    if (x < -EPSILON || x >= width - 0.01) continue;
    const label = (scale <= 7 || (day - firstDay) % 7 === 0) && x < width - 70 - reserve ? dateText(day) : undefined;
    ticks.push({ x, kind: 'calendar', label });
  }
  // Beyond seven days only every seventh day line is labelled, so each row names its first day.
  const dates = (first || scale > 7) && !ticks.some((tick) => tick.label && tick.x < 74) ? [{ x: 6, label: dateText(firstDay) }] : [];
  return { ticks, dates, weekends };
}

/**
 * Vertical lines, dates and weekend bands of every row of the single-machine view, as px from the row's left edge.
 * `firstRowReserve` is the width the first row keeps free on its right (the send-out button).
 */
export function singleResourceTickReader(windows: readonly SingleResourceWindow[], hours: number, pausesForBreaks: boolean, dayWidth: number, width: number, firstRowReserve: number, scale: number) {
  const shiftStart = workingPeriods(hours, pausesForBreaks)[0]!.start;
  const cache: SingleRowTicks[] = [];
  const carries: boolean[] = [];
  const build = (index: number, carried: boolean): SingleRowTicks => {
    const window = windows[index]!;
    const reserve = index === 0 ? firstRowReserve : 0;
    if (!window.working) return calendarRow(window, index === 0, dayWidth, width, reserve, scale);
    let elapsed = 0;
    const periods = window.periods.map((period) => {
      const entry = { ...period, before: elapsed };
      elapsed += period.end - period.start;
      return entry;
    });
    const xOf = (time: number) => {
      const period = periods.find((candidate) => time >= candidate.start - EPSILON && time < candidate.end - EPSILON);
      return period ? (period.before + Math.max(0, time - period.start)) * dayWidth : null;
    };
    const ticks: SingleTick[] = [];
    const tickDay = new Map<SingleTick, number>();
    const weekends: SingleWeekend[] = [];
    const days = [...new Set(periods.map((period) => dayOf(period.start)))];
    for (const day of days) {
      const dayPeriods = workingPeriods(hours, pausesForBreaks).map((period) => ({ start: day + period.start, end: day + period.end }));
      let before = 0;
      for (const period of dayPeriods) {
        const length = (period.end - period.start) * 1440;
        for (let minute = Math.ceil(before / 60 - 1e-9) * 60; minute < before + length - 1e-6; minute += 60) {
          const time = Math.max(period.start, period.start + (minute - before) / 1440);
          const x = xOf(time);
          if (x === null || x < -0.01 || x >= width - 0.01) continue;
          const tick: SingleTick = { x, kind: minute === 0 && x > 1 ? 'day' : 'hour', label: timeText(time) };
          ticks.push(tick);
          tickDay.set(tick, day);
        }
        before += length;
      }
      const inRow = periods.filter((period) => dayOf(period.start) === day);
      if (isWeekend(day)) weekends.push({ left: inRow[0]!.before * dayWidth, width: inRow.reduce((sum, period) => sum + period.end - period.start, 0) * dayWidth });
    }
    periods.forEach((period, order) => {
      if (order > 0 && dayOf(period.start) === dayOf(periods[order - 1]!.start)) ticks.push({ x: period.before * dayWidth, kind: 'break' });
    });
    ticks.sort((a, b) => a.x - b.x);

    const dates: SingleDate[] = [];
    const dateLines: SingleTick[] = [];
    const dayLines = ticks.filter((tick) => tick.kind === 'day');
    for (const tick of dayLines) {
      if (tick.x + DATE_SPAN < width - reserve) {
        dates.push({ x: tick.x + LEFT_DATE_X, label: dateText(tickDay.get(tick)!) });
        tick.labelLeft = DATE_SPAN;
        dateLines.push(tick);
      }
    }
    const atDayStart = Math.abs(window.start - dayOf(window.start) - shiftStart) < EPSILON;
    const frame = index === 0 || carried || atDayStart;
    carries[index] = dayLines.length > dateLines.length;
    if (frame && !(dateLines[0] && dateLines[0].x < DATE_SPAN)) dates.unshift({ x: LEFT_DATE_X, label: dateText(dayOf(window.start)) });
    for (const tick of ticks) {
      if (!tick.label) continue;
      const long = tick.label.length > 4 ? 58 : 40;
      const hasDate = dateLines.includes(tick);
      const hidden = (frame && tick.kind !== 'day' && tick.x < LEFT_DATE_CLEAR)
        || tick.x + (hasDate ? 60 : 0) + long > width - reserve
        || dateLines.some((line) => line.x < tick.x && tick.x < line.x + DATE_SPAN);
      if (hidden) delete tick.label;
    }
    return { ticks, dates, weekends };
  };
  return (index: number) => {
    if (cache[index]) return cache[index]!;
    // Carry depends only on the preceding working row's day lines, never on its frame.
    let previous = index - 1;
    while (windows[index]!.working && previous >= 0 && !windows[previous]!.working) previous--;
    if (windows[index]!.working && previous >= 0 && carries[previous] === undefined) build(previous, false);
    return cache[index] = build(index, Boolean(carries[previous]));
  };
}

export function buildSingleResourceTicks(...args: Parameters<typeof singleResourceTickReader>): SingleRowTicks[] {
  const read = singleResourceTickReader(...args);
  return args[0].map((_, index) => read(index));
}
