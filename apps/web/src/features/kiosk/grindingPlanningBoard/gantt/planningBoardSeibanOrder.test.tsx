import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';

import { planningBoardSeibanStarts, sortPlanningBoardSeibans, usePlanningBoardSeibanColors } from './usePlanningBoardSeibanShelf';

import type { GanttBar } from './planningBoardGanttLayout';

const bar = (seiban: string, resource: string, start?: number, extra: object = {}) => ({ resource, start, end: start === undefined ? undefined : start + 1, item: { kind: 'row', fseiban: seiban }, ...extra }) as unknown as GanttBar;
const ORDER = ['A', 'B', 'C', 'D'];

it('uses the earliest bar start per seiban, including segments and other lanes', () => {
  const bars = [bar('A', '305', 5), bar('A', '305', 2), bar('B', '306', 1), bar('C', '305', 3, { segments: [{ start: 0.5 }] }), bar('T', '305', 0, { item: { kind: 'test', fseiban: 'T' } })];
  expect([...planningBoardSeibanStarts(bars)]).toEqual([['A', 2], ['B', 1], ['C', 0.5]]);
  expect([...planningBoardSeibanStarts(bars, '305').keys()]).toEqual(['A', 'C']);
});

it('orders shown seibans by earliest start even against the left pane order', () => {
  const starts = new Map([['A', 9], ['B', 5], ['C', 1]]);
  expect(sortPlanningBoardSeibans(['A', 'B', 'C'], ORDER, starts)).toEqual(['C', 'B', 'A']);
});

it('breaks start ties by seibanOrder and puts Infinity shown seibans before hidden ones', () => {
  const starts = new Map([['C', 4], ['B', 4], ['D', Infinity], ['A', Infinity]]);
  expect(sortPlanningBoardSeibans(['C', 'B', 'D', 'A', 'H2', 'H1', 'X'], ORDER, starts)).toEqual(['B', 'C', 'A', 'D', 'H2', 'H1', 'X']);
});

it('orders hidden seibans by seibanOrder, unknown ones last in appearance order', () => {
  expect(sortPlanningBoardSeibans(['Z2', 'C', 'Z1', 'A'], ORDER, new Map())).toEqual(['A', 'C', 'Z2', 'Z1']);
  expect(sortPlanningBoardSeibans(['C', 'A', 'B'], ORDER, new Set(['B']))).toEqual(['B', 'A', 'C']);
});

it('orders the legend by start while colors stay keyed to seibanOrder', () => {
  const starts = new Map([['A', 3], ['B', 1]]);
  const { result } = renderHook(() => usePlanningBoardSeibanColors(starts, true, ORDER));
  const legendOrder = [...result.current!.keys()];
  expect(legendOrder).toEqual(['B', 'A']);
  const reference = renderHook(() => usePlanningBoardSeibanColors(new Map([['A', 1], ['B', 3]]), true, ORDER)).result.current!;
  expect(result.current!.get('A')).toEqual(reference.get('A'));
  expect(result.current!.get('B')).toEqual(reference.get('B'));
});
