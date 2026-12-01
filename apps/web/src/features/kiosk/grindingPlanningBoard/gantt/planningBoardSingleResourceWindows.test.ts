import { describe, expect, it } from 'vitest';

import { buildForwardPlanningBoardGanttLayout, dateToDay, nextWorkingStart, workingPeriods } from './planningBoardGanttLayout';
import { buildSingleResourceWindows, foldSingleResourceRow, foldSingleResourceRows, singleResourceWindowTime } from './planningBoardSingleResourceWindows';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const day = dateToDay('2026-11-09');
const workingMinutes = (periods: { start: number; end: number }[]) => periods.reduce((sum, period) => sum + (period.end - period.start) * 1440, 0);
describe('single resource windows', () => {
  it.each([8, 10, 24])('chunks %iH working time into 360-minute rows from the origin, carrying across day changes', (hours) => {
    const origin = nextWorkingStart(day + 0.4, hours, true);
    const windows = buildSingleResourceWindows(origin, origin + 3, 1, hours);
    expect(windows[0]!.start).toBe(origin);
    expect(windows.length).toBeGreaterThanOrEqual(Math.ceil(hours * 3 / 6));
    expect(windows[windows.length - 1]!.end).toBeGreaterThanOrEqual(origin + 3);
    expect(windows.map((window) => window.key)).toEqual(windows.map((_, index) => `${index}`));
    windows.forEach((window, index) => {
      expect(workingMinutes(window.periods)).toBeCloseTo(360);
      expect(window.day).toBe(Math.floor(window.start + 1e-9));
      expect(singleResourceWindowTime(window, window.end) - window.start).toBeCloseTo(360 / 1440);
      for (const period of window.periods) expect(workingPeriods(hours).some((working) => {
        const periodDay = Math.floor(period.start + 1e-9);
        return period.start >= periodDay + working.start - 1e-9 && period.end <= periodDay + working.end + 1e-9;
      })).toBe(true);
      if (index > 0) expect(nextWorkingStart(windows[index - 1]!.end, hours, true)).toBeCloseTo(window.start);
    });
  });
  it('honors running through breaks while retaining the capacity shift end', () => {
    const withBreaks = buildSingleResourceWindows(day + 8 / 24, day + 3, 1, 8, true);
    const throughBreaks = buildSingleResourceWindows(day + 8 / 24, day + 3, 1, 8, false);
    expect(withBreaks[0]!.end).toBeCloseTo(day + (14 * 60 + 50) / 1440);
    expect(throughBreaks[0]!.end).toBeCloseTo(day + 14 / 24);
    const onDay = throughBreaks.flatMap((window) => window.periods).filter((period) => Math.floor(period.start + 1e-9) === day);
    expect(workingMinutes(onDay)).toBeCloseTo(540);
  });
  it.each([2, 4, 7, 14, 28, 56])('builds %i calendar-day windows including nights and weekends', (scale) => {
    const windows = buildSingleResourceWindows(day, day + 10, scale, 8);
    expect(windows.length).toBeGreaterThanOrEqual(3);
    windows.forEach((window, index) => {
      expect(window.start).toBe(day + index * scale);
      expect(window.end - window.start).toBe(scale);
      expect(window.working).toBe(false);
      expect(singleResourceWindowTime(window, window.start + 0.5)).toBe(window.start + 0.5);
    });
  });
  it('clips every segment once with original IDs/items and retains predecessors on other resources', () => {
    const predecessor = { itemId: 'pre', kind: 'row', fseiban: 'S', fhincd: 'P', productNo: '1', processOrder: '10', originalResourceCd: '306', requiredMinutes: 480, requiredMinutesKnown: true } as GrindingPlanningBoardItem;
    const successor = { ...predecessor, itemId: 'next', processOrder: '20', originalResourceCd: '305', requiredMinutes: 720 };
    const layout = buildForwardPlanningBoardGanttLayout({ items: [successor, predecessor], allocation: 'alternate', view: 'resource', resources: ['305', '306'], seibanOrder: [], dailyHoursByResource: {}, today: '2026-11-09', now: new Date('2026-11-08T23:00:00Z'), scale: 1 });
    const row = layout.groups.find((group) => group.resource === '305')!.rows[0]!;
    const original = row.bars[0]!;
    expect(original.start).toBeGreaterThanOrEqual(layout.groups.find((group) => group.resource === '306')!.rows[0]!.bars[0]!.end!);
    const windows = buildSingleResourceWindows(day, layout.end, 1, 10);
    const rows = windows.map((window) => foldSingleResourceRow(row, window, 2400));
    const bars = rows.flatMap((entry) => entry.bars);
    expect(bars.length).toBeGreaterThan(1);
    for (const bar of bars) { expect(bar.item).toBe(successor); expect(bar.item.itemId).toBe('next'); }
    expect(workingMinutes(bars.flatMap((bar) => bar.segments!))).toBeCloseTo(720);
    expect(original.item).toBe(successor);
    expect(new Set(rows.map((entry) => entry.key)).size).toBe(rows.length);
  });
});

it('clips and compresses setup and operation metadata across a six-hour window', () => {
  const item = { itemId: 'unit', kind: 'piece', parentItemId: 'parent', fseiban: 'S1', fhincd: 'H1', productNo: '1', processOrder: '10',
    originalResourceCd: '305', unitRequiredMinutes: 420, requiredMinutes: 999, requiredMinutesKnown: true,
    ops: [{ opNo: 10, minutes: 1 }, { opNo: 20, minutes: 1 }], completedOpNos: [10] } as GrindingPlanningBoardItem;
  const layout = buildForwardPlanningBoardGanttLayout({ items: [item], allocation: 'alternate', view: 'resource',
    seibanOrder: ['S1'], resources: ['305'], dailyHoursByResource: {}, today: '2026-11-09', now: new Date('2026-11-09T08:00:00+09:00'), scale: 1,
    resourceMinutes: { ownSourceResourceCds: ['305'], values: [{ resourceCd: '305', fhincd: 'H1', perUnitMinutes: 420, setupMinutes: 15 }] } });
  const row = layout.groups[0]!.rows[0]!;
  const windows = buildSingleResourceWindows(day, day + 1, 1, 8).filter(window => window.day === day);
  const folded = windows.flatMap(window => foldSingleResourceRow(row, window, 1440).bars);
  expect(workingMinutes(folded.flatMap(bar => bar.setupSegments ?? []))).toBeCloseTo(15);
  expect(workingMinutes(folded.flatMap(bar => bar.opSegments ?? []))).toBeCloseTo(420);
  expect(folded[0]!.setupSegments![0]!.start).toBeCloseTo(folded[0]!.start!);
  expect(folded[1]!.setupSegments).toEqual([]);
  expect(folded.flatMap(bar => bar.opSegments ?? []).filter(op => op.opNo === 10).every(op => op.completed)).toBe(true);
  for (const bar of folded) for (const segment of [...bar.setupSegments!, ...bar.opSegments!]) {
    expect(segment.start).toBeGreaterThanOrEqual(bar.start! - 1e-9);
    expect(segment.end).toBeLessThanOrEqual(bar.end! + 1e-9);
  }
});


it.each([1, 2, 4, 7, 14, 28, 56])('matches the full-scan folding result at scale %s, including gaps, boundaries and unknown bars', scale => {
  const item = { itemId: 'base', kind: 'row', fseiban: 'S', fhincd: 'P', productNo: '1', processOrder: '10',
    originalResourceCd: '305', requiredMinutes: 6000, requiredMinutesKnown: true } as GrindingPlanningBoardItem;
  const layout = buildForwardPlanningBoardGanttLayout({ items: [item], allocation: 'alternate', view: 'resource', resources: ['305'],
    seibanOrder: [], dailyHoursByResource: {}, today: '2026-11-09', now: new Date('2026-11-09T08:00:00+09:00'), scale });
  const base = layout.groups[0]!.rows[0]!;
  for (const hours of [8, 10, 24]) for (const pauses of [false, true]) for (const dayWidth of [10, 1440, 5000]) {
    const windows = buildSingleResourceWindows(day, day + 60, scale, hours, pauses);
    const first = windows[0]!;
    const bar = base.bars[0]!;
    const row = { ...base, connectors: [{ start: day - 1, end: day + 15 }], bars: [
      // Deliberately keep scheduler order different from start order.
      { ...bar, start: day + 8, end: day + 12, segments: [{ start: day + 8, end: day + 9 }, { start: day + 11, end: day + 12 }] },
      bar,
      { ...bar, item: { ...item, itemId: 'unknown' }, unknown: true, start: first.end - 35 / dayWidth, end: first.end - 35 / dayWidth },
      { ...bar, start: day - 10, end: first.start, segments: [{ start: day - 10, end: first.start }] },
      { ...bar, start: first.end, end: first.end + 1, segments: [{ start: first.end, end: first.end + 1 }] },
      { ...bar, start: first.end - 1e-10, end: first.end + 1e-10, segments: [{ start: first.end - 1e-10, end: first.end + 1e-10 }] },
      { ...bar, item: { ...item, kind: 'piece' as const, opRange: { fromOpNo: 10, toOpNo: 20 } },
        setupSegments: [{ start: day + 8, end: day + 8.1 }],
        opSegments: [{ opNo: 10, completed: false, start: day + 8.1, end: day + 9 }] },
      { ...bar, segments: [], start: null, end: null }
    ] };
    const expected = windows.map(window => foldSingleResourceRow(row, window, dayWidth));
    const actual = foldSingleResourceRows(row, windows, dayWidth);
    expect(actual).toEqual(expected);
    actual.forEach((folded, index) => folded.bars.forEach((clipped, barIndex) => {
      expect(clipped.item).toBe(expected[index]!.bars[barIndex]!.item);
    }));
  }
});
