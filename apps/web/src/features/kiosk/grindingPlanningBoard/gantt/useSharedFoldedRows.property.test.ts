import { renderHook } from '@testing-library/react';
import * as fc from 'fast-check';
import { StrictMode } from 'react';
import { expect, it, vi } from 'vitest';

import { planningBoardPieceRanges, usePlanningBoardPieceRanges } from './planningBoardChainStripBars';
import { layoutForwardRowChips } from './planningBoardChipStrips';
import { nextWorkingStart, placeForward, type GanttBar, type GanttLayout, type GanttRow } from './planningBoardGanttLayout';
import { planningBoardGanttReads } from './planningBoardGanttReads';
import { buildSingleResourceTicks, singleResourceTickReader } from './planningBoardSingleResourceTicks';
import { buildSingleResourceWindows, foldedBarStart, foldSingleResourceRows } from './planningBoardSingleResourceWindows';
import { foldedLane, foldedSelections, mountedFoldedRows, useSharedFoldedRows } from './useSharedFoldedRows';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

vi.setConfig({ testTimeout: 60_000 });

const runs = { seed: 20261227, numRuns: 300 };
const piece = (i: number): GrindingPlanningBoardItem => ({
  itemId: String(i), sourceRowId: String(i), kind: 'piece', version: 1, itemRevision: 'a',
  parentItemId: String(i >> 2), pieceId: String(i >> 1), piecePosition: 1 + ((i >> 1) % 2),
  quantity: 1, parentPlannedQuantity: 2, opRange: { fromOpNo: i % 2, toOpNo: i % 2 },
  fseiban: 'S', fhincd: String(i % 3), fhinmei: null, machineName: null, productNo: 'P', processOrder: '1',
  originalResourceCd: '304', effectiveResourceCd: null, originalDueDate: null, effectiveDueDate: null,
  originalRank: null, alternateRank: i, plannedQuantity: 1, requiredMinutes: 30, requiredMinutesKnown: true,
  originalRequiredMinutes: 30, ownRequiredMinutes: null, requiredMinutesSource: 'original',
  isCompleted: false, lslhSurface: false, progress: { completed: 0, total: 1, quantityKnown: true }
});

const board = (minutes: number[], origin: number, hours: number, pauses: boolean): GanttRow => {
  let cursor = origin;
  const bars = minutes.map((duration, i): GanttBar => {
    const timing = placeForward(cursor, duration, hours, pauses);
    cursor = timing.end;
    return { ...timing, item: piece(i), partKey: String(i % 3), resource: '304', due: null, unknown: false,
      tone: i % 2 ? 'planned' : 'late', overlaps: [], flagged: false, setupSegments: timing.segments, mountedHead: i === 0 };
  });
  return { key: '304', label: '304', detail: '', bars, flagged: false, connectors: [{ start: origin, end: cursor }] };
};

it('matches full folds, ticks and chip heights after edits, clock steps and unordered inputs', () => {
  const chips = new Map([['0', [{ rowId: '1', resourceCd: '021', isCompleted: true }, { rowId: '2', resourceCd: '305', isCompleted: false }]]]);
  const placements = new Map([['1', { shelves: [{ label: '棚', placedAt: '', shelfCodeRaw: 'a' }] }]]);
  fc.assert(fc.property(fc.array(fc.integer({ min: 1, max: 520 }), { minLength: 3, maxLength: 12 }),
    fc.constantFrom(8, 12, 24), fc.boolean(), fc.constantFrom(1, 2, 7), fc.integer({ min: 150, max: 1500 }),
    fc.nat(), fc.integer({ min: 0, max: 5 }), (minutes, hours, pauses, scale, width, seed, edit) => {
      const origin = nextWorkingStart(20700 + seed % 1440 / 1440, hours, pauses);
      const dayWidth = width / (scale === 1 ? 0.25 : scale);
      const inputs = (start: number) => {
        const windows = buildSingleResourceWindows(start, start + 4, scale, hours, pauses);
        return { windows, ticks: singleResourceTickReader(windows, hours, pauses, dayWidth, width, 62, scale) };
      };
      const row = board(minutes, origin, hours, pauses);
      const other = { ...row, key: '305', bars: row.bars.slice(0, 1) };
      const initial = inputs(origin);
      const hook = renderHook(({ current, windows, ticks }) => useSharedFoldedRows([current, other], windows, ticks, dayWidth),
        { initialProps: { current: row, ...initial } });
      const before = hook.result.current;
      const old = [...before.values()].map(entry => entry.row);
      const index = seed % minutes.length;
      const bars = row.bars.slice();
      const bar = bars[index]!;
      const item = { ...bar.item, alternateRank: -1, version: 2, itemRevision: 'b', orderPinned: true };
      bars[index] = { ...bar, item };
      if (edit === 1) bars.reverse();
      if (edit === 2) bars[index] = { ...bar, unknown: true, end: null };
      if (edit === 3) bars[1] = { ...bars[1]!, start: bars[0]!.start, segments: bars[0]!.segments };
      if (edit === 4) bars.splice(index, 1);
      const start = edit === 5 ? nextWorkingStart(origin + 30 / 86400, hours, pauses) : origin;
      const current = edit === 5 ? board(minutes, start, hours, pauses) : { ...row, bars };
      const { windows, ticks } = edit === 5 ? inputs(start) : initial;
      hook.rerender({ current, windows, ticks });
      const expected = foldSingleResourceRows(current, windows, dayWidth);
      const allTicks = buildSingleResourceTicks(windows, hours, pauses, dayWidth, width, 62, scale);
      for (let i = windows.length - 1; i >= 0; i--) {
        const key = expected[i]!.key;
        const entry = hook.result.current.get(key)!;
        expect(entry.display.ticks).toEqual(allTicks[i]);
        expect(entry.row).toEqual(expected[i]);
        const clip = entry.clipWindow;
        if (clip) expect(layoutForwardRowChips(entry.members.bars, chips, placements, clip.start, dayWidth, bar => foldedBarStart(bar, clip)).lines)
          .toEqual(layoutForwardRowChips(expected[i]!.bars, chips, placements, windows[i]!.start, dayWidth).lines);
        if (edit !== 5) expect(hook.result.current.get(`305:single:${i}`)).toBe(before.get(`305:single:${i}`));
        if (edit === 0) {
          if (!old[i]!.bars.some(candidate => candidate.item.itemId === item.itemId)) expect(entry.row).toBe(old[i]);
          entry.row.bars.forEach((candidate, j) => {
            if (candidate.item.itemId !== item.itemId) expect(candidate).toBe(old[i]!.bars[j]);
          });
        }
      }
      hook.unmount();
    }), runs);
});

it.each([1, 2, 4])('shares queried rows across equal updates with fillers and boundary marks at scale %i', scale => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 300 }), fc.boolean(), (duration, pauses) => {
    const start = nextWorkingStart(20700, 8, pauses);
    const windows = buildSingleResourceWindows(start, start + 24, scale, 8, pauses);
    const width = 800 / (scale === 1 ? 0.25 : scale);
    const source = board([duration, 6000, 30], start, 8, pauses);
    const filler = source.bars.shift()!;
    const point = (i: number, time: number, unknown: boolean) =>
      ({ ...filler, item: piece(i), start: time, end: time, segments: [], unknown });
    const boundary = windows[1]!.start;
    source.bars.push({ ...point(3, boundary, true), missingHoursMark: true } as GanttBar,
      { ...point(4, start - 1, true), missingHoursMark: true } as GanttBar, point(5, boundary, false),
      point(6, windows[0]!.end - 0.001, true), filler);
    const expected = foldSingleResourceRows(source, windows, width);
    const build = (row: GanttRow) => {
      const reads = planningBoardGanttReads({ groups: [{ key: '304', resource: '304', label: '304', rows: [row] }],
        start: start - 1, today: start, end: start + 24, mode: 'forward', overlapCount: 0 })!;
      const query = vi.spyOn(reads, 'markedWindow');
      return { row, query, lane: foldedLane(reads, '304', windows, width) };
    };
    const initial = build(source);
    const hook = renderHook(({ row, lane }) => useSharedFoldedRows([row], windows, [], width, lane), { initialProps: initial });
    const first = hook.result.current.get(expected[0]!.key)!;
    expect(first.row).toEqual(expected[0]);
    expect(initial.query).toHaveBeenCalledTimes(1);
    const selected = new Set(source.bars.map(bar => bar.item.itemId));
    const keys = foldedSelections(initial.lane, selected);
    const before = [...hook.result.current.values()].map(entry => entry.row);
    expect(before).toEqual(expected);
    expect(initial.query).toHaveBeenCalledTimes(1);
    const members = [...hook.result.current.values()].map(entry => entry.members);
    for (const row of expected) {
      const ids = new Set(row.bars.map(bar => bar.item.itemId));
      expect(keys.get(row.key) ?? new Set()).toEqual(ids);
      expect(mountedFoldedRows(hook.result.current, new Set([row.key]), initial.lane)).toEqual(new Set([row.key,
        ...expected.filter(other => other.bars.some(bar => ids.has(bar.item.itemId))).map(other => other.key)]));
    }
    const fresh = build({ ...source, bars: source.bars.map(bar => ({ ...bar })), connectors: source.connectors.map(line => ({ ...line })) });
    hook.rerender(fresh);
    [...hook.result.current.values()].forEach((entry, i) => expect(entry.members).toBe(members[i]));
    for (const old of before) {
      const current = hook.result.current.get(old.key)!.row;
      expect(current).toBe(old);
      current.bars.forEach((bar, i) => expect(bar).toBe(old.bars[i]));
      expect(current.connectors).toBe(old.connectors);
    }
    initial.query.mockRestore();
    fresh.query.mockRestore();
    hook.unmount();
  }), { ...runs, numRuns: 12 });
});

it('reads an offscreen row and its ticks only on demand in StrictMode', () => {
  const source = board([2000], 10, 24, false);
  const windows = buildSingleResourceWindows(10, 13, 1, 24, false);
  const ticks = vi.fn(singleResourceTickReader(windows, 24, false, 4000, 1000, 0, 1));
  const setup = vi.fn(() => []);
  Object.defineProperty(source.bars[0]!, 'setupSegments', { enumerable: true, get: setup });
  const hook = renderHook(() => useSharedFoldedRows([source], windows, ticks, 4000), { wrapper: StrictMode });
  const entry = hook.result.current.get('304:single:4')!;
  expect(entry.members.bars).toHaveLength(1);
  expect(setup).not.toHaveBeenCalled();
  expect(ticks).not.toHaveBeenCalled();
  expect(entry.row).toBe(entry.row);
  expect(entry.display.ticks).toBe(entry.display.ticks);
  expect(ticks).toHaveBeenCalledWith(4);
  expect(setup).toHaveBeenCalled();
});

it('shares piece labels between panes and matches fresh grouping after parent changes', () => {
  const layout: GanttLayout = { groups: [], start: 0, end: 1, today: 0, overlapCount: 0 };
  const hook = renderHook((items: GrindingPlanningBoardItem[]) => [
    usePlanningBoardPieceRanges(items, layout), usePlanningBoardPieceRanges(items, layout)
  ], { initialProps: [] as GrindingPlanningBoardItem[] });
  fc.assert(fc.property(fc.integer({ min: 1, max: 12 }), fc.nat(), fc.integer({ min: 0, max: 5 }), (count, seed, action) => {
    const items = Array.from({ length: count * 4 }, (_, i) => piece(i));
    hook.rerender(items);
    const previous = hook.result.current[0];
    const index = seed % items.length;
    const next = items.slice();
    const item = items[index]!;
    if (action === 0) next.reverse();
    if (action === 1) next.splice(index, 1);
    if (action === 2) next[index] = { ...item, parentItemId: 'other' };
    if (action === 3) next[index] = { ...item, quantity: 2 };
    if (action === 4) next[index] = { ...item, piecePosition: 0 };
    if (action === 5) next[index] = { ...item, version: 2, alternateRank: 7 };
    hook.rerender(next);
    const [left, right] = hook.result.current;
    expect(left).toEqual(planningBoardPieceRanges(next));
    expect(right).toBe(left);
    if (action === 0 || action === 5) expect(left).toBe(previous);
  }), runs);
});
