import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { productionFixture } from '../__perf__/fixture';

import * as core from './changedLayout';
import { ganttBarGeometry } from './planningBoardGanttGeometry';
import * as legacy from './planningBoardGanttLayout';
import { buildSingleResourceTicks } from './planningBoardSingleResourceTicks';
import { buildSingleResourceWindows, foldSingleResourceRow } from './planningBoardSingleResourceWindows';
import { usePlanningBoardGanttLayout } from './usePlanningBoardGanttLayout';
import { useSharedFoldedRows } from './useSharedFoldedRows';

import type { GanttLayoutOptions, GanttRow } from './planningBoardGanttLayout';

const width = 4000;
function board(length: number): GanttLayoutOptions {
  const { options, items } = productionFixture(length, 1);
  return { ...options, resources: ['021', '022'], items: items.map(item => ({
    ...item, originalResourceCd: '021', processOrder: '10', specialDue: null, productNo: item.itemId, requiredMinutes: 30
  })) };
}

function first(options: GanttLayoutOptions, target = '021'): GanttLayoutOptions {
  return { ...options, items: options.items.map((item, i) => i === options.items.length - 1
    ? { ...item, effectiveResourceCd: target, alternateRank: 1 }
    : item.originalResourceCd === target ? { ...item, alternateRank: item.alternateRank! + 1 } : item) };
}

function geometry(row: GanttRow, start: number) {
  return row.bars.map(bar => ({
    key: row.key, id: bar.item.itemId, resource: bar.resource, segments: bar.segments, tone: bar.tone,
    first: ganttBarGeometry(bar, start, width, true, false, true),
    last: ganttBarGeometry(bar, start, width, true, true, true)
  }));
}

function setup(options: GanttLayoutOptions) {
  let frame!: FrameRequestCallback;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frame = callback; return 1; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const build = vi.spyOn(legacy, 'buildPlanningBoardGanttLayout');
  const prepare = vi.spyOn(core, 'buildChangedLayout');
  const hook = renderHook(({ input, resource, at, revision }) => {
    const state = usePlanningBoardGanttLayout(input, revision);
    const row = state.layout.groups.find(group => group.resource === resource)?.rows[0];
    const hours = input.dailyHoursByResource[resource] ?? 8;
    const origin = legacy.nextWorkingStart(legacy.jstDay(input.now!), hours, true);
    const windows = buildSingleResourceWindows(origin, state.foldedRange?.end(resource) ?? state.layout.end, 1, hours);
    const ticks = buildSingleResourceTicks(windows, hours, true, width, 1000, 0, 1);
    const key = resource + ':single:' + at;
    const folded = useSharedFoldedRows(row && [row], windows, ticks, width, state.foldedRange, new Set([key]));
    return { ...state, folded };
  }, { initialProps: { input: options, resource: '021', at: 0, revision: 'v1' } });
  const check = (input: GanttLayoutOptions, resource = '021', at = 0, revision = 'v1') => {
    hook.rerender({ input, resource, at, revision });
    const expected = legacy.buildForwardPlanningBoardGanttLayout(input);
    const row = expected.groups.find(group => group.resource === resource)!.rows[0]!;
    const hours = input.dailyHoursByResource[resource] ?? 8;
    const end = Math.min(expected.end, Math.max(expected.today + 3, ...row.bars.map(bar => Math.ceil(bar.end!) + 1)));
    const windows = buildSingleResourceWindows(legacy.nextWorkingStart(expected.now!, hours, true), end, 1, hours);
    const window = windows[at]!;
    const actual = hook.result.current.folded.get(resource + ':single:' + at)!.row;
    const reference = foldSingleResourceRow(row, window, width);
    expect(hook.result.current.folded.size).toBe(windows.length);
    expect(geometry(actual, window.start)).toEqual(geometry(reference, window.start));
    expect(actual.connectors).toEqual(reference.connectors);
  };
  const move = (target = '021') => hook.result.current.trackOrder(1, options.items.at(-1)!.itemId,
    '021', target, options.items.find(item => item.originalResourceCd === target)?.itemId, 'before');
  build.mockClear();
  return { hook, build, prepare, move, check, paint: () => act(() => frame(0)) };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('paints a tail-to-head reorder before full layout with the same bar count for 200 and 2000', () => {
  const counts = [200, 2000].map(length => {
    const input = board(length);
    const { hook, prepare, build, move, check, paint } = setup(input);
    const base: ReturnType<typeof core.buildChangedLayout> = prepare.mock.results.at(-1)!.value;
    if (!base.ok) throw Error(base.reason);
    const apply = base.index.move;
    let count = 0;
    vi.spyOn(base.index, 'move').mockImplementation(edit => {
      const next = apply(edit);
      if (!next.ok) throw Error(next.reason);
      const read = next.index.window;
      vi.spyOn(next.index, 'window').mockImplementation((...args) => {
        const result = read(...args);
        count += result.bars.length + result.stats.sequential;
        return result;
      });
      return next;
    });
    const moved = first(input);
    move();
    check(moved);
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(20);
    const beforePaint = count;
    expect(build).not.toHaveBeenCalled();
    check(moved, '021', Math.floor((length - 1) / 12));
    paint();
    expect(build).not.toHaveBeenCalled();
    paint();
    expect(build).toHaveBeenCalledTimes(1);
    build.mockClear();
    hook.result.current.trackUndo(1);
    check(input);
    check(input, '021', Math.floor((length - 1) / 12));
    expect(build).not.toHaveBeenCalled();
    expect(prepare).toHaveBeenCalledTimes(1);
    hook.unmount();
    prepare.mockClear();
    return beforePaint;
  });
  expect(counts[0]).toBe(counts[1]);
});

it('matches both folded machines on transfer, scroll and undo with mounted, pinned, test and waiting bars', () => {
  const input = board(48);
  const items = input.items;
  Object.assign(items[0]!, { mountedResourceCd: '021', countingStartedAt: '2026-11-05T07:50:00+09:00' });
  Object.assign(items[1]!, { orderPinned: true, requiredMinutes: 500 });
  Object.assign(items[2]!, { originalResourceCd: '022', processOrder: '20', productNo: items[1]!.productNo });
  input.testBars = [{ kind: 'test', itemId: 'test-1', itemRevision: '1', version: 1, sequence: 1,
    name: 'test', partName: null, resourceCd: '021', minutes: 45, alternateRank: 4,
    isCompleted: false, deletedAt: null, completedAt: null }];
  input.testBars = [{ ...input.testBars[0]!, itemId: 'test-2', sequence: 2, alternateRank: 6 }, ...input.testBars];
  const { hook, move, check, build } = setup(input);
  move('022');
  const moved = first(input, '022');
  for (const resource of input.resources) for (const at of [0, 1, 2]) check(moved, resource, at);
  expect(build).not.toHaveBeenCalled();
  hook.result.current.trackUndo(1);
  for (const resource of input.resources) check(input, resource);
  expect(build).not.toHaveBeenCalled();
  hook.unmount();
});

it('uses the current full layout before the next pointer gesture', () => {
  const input = board(30);
  const { move, check, hook } = setup(input);
  move();
  const moved = first(input);
  check(moved);
  act(() => { window.dispatchEvent(new Event('pointerdown')); });
  expect(hook.result.current.layout).toEqual(legacy.buildForwardPlanningBoardGanttLayout(moved));
  hook.unmount();
});

it('rebuilds the index when another bar changes together with the drop', () => {
  const input = board(30);
  const { build, prepare, move, check, hook } = setup(input);
  move();
  const moved = first(input);
  check({ ...moved, items: moved.items.map((item, i) => i === 3 ? { ...item, requiredMinutes: 480 } : item) });
  expect(hook.result.current.foldedRange?.deferred).toBe(false);
  expect(prepare).toHaveBeenCalledTimes(2);
  build.mockClear();
  hook.unmount();
});

it('drops an index that disagrees with the full layout', () => {
  const input = board(30);
  const { prepare, move, check, paint, hook } = setup(input);
  move();
  // Another terminal's order arrives in the same render: the ranks do not match the tracked drop.
  const swapped = { ...first(input), items: first(input).items.map((item, i) => i === 2 ? { ...item, alternateRank: 9.5 } : item) };
  hook.rerender({ input: swapped, resource: '021', at: 0, revision: 'v1' });
  paint();
  paint();
  expect(prepare).toHaveBeenCalledTimes(2);
  check(swapped);
  hook.unmount();
});

it('falls back for alternation, backward and seiban views and restores the forward range', () => {
  const input = board(30);
  const { hook, check, move } = setup(input);
  const alternate = { ...input, alternatePartKeys: [JSON.stringify([input.items[0]!.fseiban, input.items[0]!.fhincd, input.items[0]!.productNo, '021'])] };
  check(alternate);
  move();
  check(first(alternate));
  for (const next of [first(alternate), { ...input, mode: 'backward' as const }, { ...input, view: 'seiban' as const }]) {
    hook.rerender({ input: next, resource: '021', at: 0, revision: 'v1' });
    expect(hook.result.current.foldedRange).toBeUndefined();
    expect(hook.result.current.layout).toEqual(legacy.buildPlanningBoardGanttLayout(next));
  }
  check(input);
  expect(hook.result.current.foldedRange).toBeDefined();
  hook.unmount();
});

it('rebuilds for list, capacity, clock and revision changes', () => {
  const input = board(30);
  const { check, prepare, hook } = setup(input);
  const reload = board(32);
  const capacity: GanttLayoutOptions = { ...reload, dailyHoursByResource: { '021': 10 } };
  const clock = { ...capacity, now: new Date('2026-11-05T09:00:00+09:00') };
  check(reload);
  check(capacity);
  check(clock);
  check(clock, '021', 0, 'v2');
  expect(prepare).toHaveBeenCalledTimes(5);
  hook.unmount();
});
