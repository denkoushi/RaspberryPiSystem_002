import { UNKNOWN_FORWARD_BAR_WIDTH } from './planningBoardGanttGeometry';
import { workingPeriods } from './planningBoardGanttLayout';
import { isMissingHoursMark } from './planningBoardMissingHoursMarks';

import type { GanttBar, GanttRow } from './planningBoardGanttLayout';

const EPSILON = 1e-9;
type Period = { start: number; end: number };
export type SingleResourceWindow = {
  key: string;
  day: number;
  start: number;
  end: number;
  periods: Period[];
  working: boolean;
};

/** One-day rows have 360 working minutes, counted from `origin` (a working moment) without cutting at day changes; calendar rows keep nights and weekends. */
export function buildSingleResourceWindows(origin: number, end: number, scale: number, hours: number, pausesForBreaks = true): SingleResourceWindow[] {
  const windows: SingleResourceWindow[] = [];
  const push = (index: number, start: number, windowEnd: number, periods: Period[], working: boolean) =>
    windows.push({ key: `${index}`, day: Math.floor(start + EPSILON), start, end: windowEnd, periods, working });
  if (scale > 1) {
    const count = Math.max(3, Math.ceil((end - origin) / scale));
    for (let index = 0; index < count; index++) {
      const start = origin + index * scale;
      push(index, start, start + scale, [{ start, end: start + scale }], false);
    }
    return windows;
  }
  const shifts = workingPeriods(hours, pausesForBreaks);
  const minRows = Math.ceil(hours * 3 / 6);
  let periods: Period[] = [];
  let remaining = 360 / 1440;
  for (let day = Math.floor(origin + EPSILON); day < origin + 3660; day++) {
    for (const period of shifts) {
      let cursor = Math.max(origin, day + period.start);
      const periodEnd = day + period.end;
      while (cursor < periodEnd - EPSILON) {
        const take = Math.min(remaining, periodEnd - cursor);
        periods.push({ start: cursor, end: cursor + take });
        cursor += take;
        remaining -= take;
        if (remaining < EPSILON) {
          push(windows.length, periods[0]!.start, periods[periods.length - 1]!.end, periods, true);
          periods = [];
          remaining = 360 / 1440;
          if (windows.length >= minRows && windows[windows.length - 1]!.end >= end) return windows;
        }
      }
    }
  }
  return windows;
}

/** Compress only non-working gaps in a six-working-hour row; scale remains pixels/hour. */
export function singleResourceWindowTime(window: SingleResourceWindow, time: number): number {
  if (!window.working) return time;
  let elapsed = 0;
  for (const period of window.periods) {
    elapsed += Math.max(0, Math.min(time, period.end) - period.start);
    if (time <= period.end) break;
  }
  return window.start + elapsed;
}

/** The first visible segment, without making clipped copies for row height and marks. */
export function foldedBarStart(bar: GanttBar, window: SingleResourceWindow): number | undefined {
  for (const segment of bar.segments ?? []) for (const period of window.periods) {
    const start = Math.max(period.start, segment.start);
    if (Math.min(period.end, segment.end) > start + EPSILON) return singleResourceWindowTime(window, start);
  }
}

/** Only ordered, disjoint intervals with known bounds support the two binary searches. */
export function canIndexFoldedBars(bars: readonly GanttBar[]) {
  let end = -Infinity;
  for (const bar of bars) {
    if (bar.unknown || bar.start == null || bar.end == null || !Number.isFinite(bar.start) ||
      !Number.isFinite(bar.end) || bar.start < end || bar.end < bar.start) return false;
    end = bar.start;
    for (const segment of bar.segments ?? []) {
      if (!(segment.start >= end && segment.end >= segment.start && segment.end <= bar.end)) return false;
      end = segment.end;
    }
    end = bar.end;
  }
  return true;
}

export function foldedBarBounds(bars: readonly GanttBar[], window: SingleResourceWindow) {
  let low = 0, high = bars.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (bars[mid]!.end! <= window.start) low = mid + 1;
    else high = mid;
  }
  const first = low;
  high = bars.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (bars[mid]!.start! < window.end) low = mid + 1;
    else high = mid;
  }
  return { first, limit: low };
}

export const unknownBarSpan = (dayWidth: number) => UNKNOWN_FORWARD_BAR_WIDTH / dayWidth;

// A running head's tag stays at the left edge even if it started before the first window.
export const foldedSourceBar = (bar: GanttBar, first: number) =>
  isMissingHoursMark(bar) && bar.start < first ? { ...bar, start: first, end: first } : bar;

export function clipSingleResourceBar(bar: GanttBar, window: SingleResourceWindow, dayWidth: number): GanttBar | null {
  if (isMissingHoursMark(bar)) {
    if (bar.start < window.start - EPSILON || bar.start >= window.end - EPSILON) return null;
    const start = singleResourceWindowTime(window, bar.start);
    return { ...bar, start, end: start };
  }
  const clip = <T extends Period>(segments: T[]): T[] => {
    const result: T[] = [];
    for (const segment of segments) for (const period of window.periods) {
      const start = Math.max(period.start, segment.start);
      const end = Math.min(period.end, segment.end);
      if (end > start + EPSILON) result.push({ ...segment, start: singleResourceWindowTime(window, start), end: singleResourceWindowTime(window, end) });
    }
    return result;
  };
  const segments = clip(bar.unknown && bar.start != null ? [{ start: bar.start, end: bar.start + unknownBarSpan(dayWidth) }] : bar.segments ?? []);
  if (!segments.length) return null;
  return { ...bar,
    continuesInNextWindow: (bar.unknown ? bar.start! + unknownBarSpan(dayWidth) : bar.segments?.at(-1)?.end ?? bar.end!) > window.end + EPSILON,
    ...(bar.item.kind === 'piece' && bar.item.opRange ? {
      opSplitLast: bar.opSplitLast !== false && bar.end! <= window.end + EPSILON,
      opSplitContinuation: bar.start! < window.start - EPSILON
    } : {}), start: segments[0]!.start, end: segments[segments.length - 1]!.end, segments,
    ...(bar.setupSegments ? { setupSegments: clip(bar.setupSegments) } : {}),
    ...(bar.opSegments ? { opSegments: clip(bar.opSegments) } : {}) };
}

export function foldSingleResourceConnectors(row: GanttRow, window: SingleResourceWindow) {
  return row.connectors.flatMap((link) => {
    const start = Math.max(window.start, link.start);
    const end = Math.min(window.end, link.end);
    return end > start ? [{ start: singleResourceWindowTime(window, start), end: singleResourceWindowTime(window, end) }] : [];
  });
}

export function foldSingleResourceRow(row: GanttRow, window: SingleResourceWindow, dayWidth: number): GanttRow {
  return { ...row, key: `${row.key}:single:${window.key}`,
    bars: row.bars.flatMap((bar) => clipSingleResourceBar(bar, window, dayWidth) ?? []),
    connectors: foldSingleResourceConnectors(row, window) };
}

/** Fold chronological, non-overlapping windows using a start-time index and active bars. */
export function foldSingleResourceRows(row: GanttRow, windows: readonly SingleResourceWindow[], dayWidth: number): GanttRow[] {
  const first = windows[0]?.start ?? -Infinity;
  const byStart = row.bars.flatMap((source, order) => {
    const bar = foldedSourceBar(source, first);
    const segments = bar.unknown && bar.start != null ? [{ start: bar.start, end: bar.start + unknownBarSpan(dayWidth) }] : bar.segments ?? [];
    const start = segments.reduce((value, segment) => Math.min(value, segment.start), Infinity);
    const end = segments.reduce((value, segment) => Math.max(value, segment.end), -Infinity);
    return start < end ? [{ bar, order, start, end }] : [];
  }).sort((a, b) => a.start - b.start);
  const byEnd = [...byStart].sort((a, b) => a.end - b.end);
  const active = new Set<(typeof byStart)[number]>();
  let nextStart = 0;
  let nextEnd = 0;
  return windows.map(window => {
    while (nextStart < byStart.length && byStart[nextStart]!.start < window.end) active.add(byStart[nextStart++]!);
    while (nextEnd < byEnd.length && byEnd[nextEnd]!.end <= window.start) active.delete(byEnd[nextEnd++]!);
    // Keep scheduler order, even when segments start out of order or a bar spans several windows.
    const bars = [...active].sort((a, b) => a.order - b.order).map(entry => entry.bar);
    return foldSingleResourceRow({ ...row, bars }, window, dayWidth);
  });
}

export type ForwardDragLane = { resource: string; bars: GanttBar[]; rowKey?: string; start?: number; end?: number };
export type GanttBarLocation = { rowKey: string; bar: GanttBar; start: number };
export type GanttBarLocations = ReadonlyMap<string, { first: GanttBarLocation; last: GanttBarLocation }>;
