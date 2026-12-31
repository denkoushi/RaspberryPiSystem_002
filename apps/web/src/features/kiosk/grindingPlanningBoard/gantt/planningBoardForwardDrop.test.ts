import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { allowedForwardDropResources, beginForwardDropCache, endForwardDropCache, findForwardDrop, forwardDropBoard, forwardDropInLane, forwardDropViewportRect, invalidateForwardDropCache, isForwardDragActive, resolveForwardDrop, subscribeForwardDragActivity } from './planningBoardForwardDrop';
import { usePlanningBoardDragPreview } from './usePlanningBoardSharedDrag';

import type { GanttBar } from './planningBoardGanttLayout';
import type { ForwardDragLane } from './planningBoardSingleResourceWindows';

type Rect = { left: number; top: number; right: number; bottom: number };

const bar = (itemId: string, resource: string, start: number, end: number) =>
  ({ item: { itemId, kind: 'row' }, resource, start, end }) as unknown as GanttBar;

let rects = new Map<Element, Rect>();
const place = (element: Element, rect: Rect) => {
  rects.set(element, rect);
  Object.defineProperty(element, 'getBoundingClientRect', { configurable: true, value: () => {
    const r = rects.get(element)!;
    return { ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => r };
  } });
};
const div = (parent: Element, attributes: Record<string, string> = {}) => {
  const element = document.createElement('div');
  Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, value));
  parent.appendChild(element);
  return element;
};

describe('forward drop hit-test cache', () => {
  let board: HTMLElement;
  let viewport: HTMLElement;
  let laneA: HTMLElement;
  let laneB: HTMLElement;
  let overlay: HTMLElement;
  let scrollbar = 0;
  const source = bar('s', '305', 0, 1);
  const lanes: ForwardDragLane[] = [
    { resource: '306', bars: [bar('a', '306', 1, 2), bar('b', '306', 3, 4)] },
    { resource: '307', bars: [bar('c', '307', 1, 2)] }
  ];
  const allowed = new Set(['305', '306', '307']);

  beforeEach(() => {
    rects = new Map();
    document.body.innerHTML = '';
    board = div(document.body, { 'data-testid': 'planning-board-gantt' });
    viewport = div(board, { 'data-gantt-viewport': '' });
    place(viewport, { left: 0, top: 0, right: 400, bottom: 300 });
    // jsdom has no layout: the client area follows the mocked rectangle unless a test adds a scrollbar.
    scrollbar = 0;
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, get: () => rects.get(viewport)!.right - rects.get(viewport)!.left - scrollbar });
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, get: () => rects.get(viewport)!.bottom - rects.get(viewport)!.top });
    laneA = div(viewport, { 'data-gantt-lane': '', 'data-resource-code': '306' });
    place(laneA, { left: 0, top: 0, right: 400, bottom: 100 });
    place(div(laneA, { 'data-gantt-track': '' }), { left: 50, top: 0, right: 400, bottom: 100 });
    laneB = div(viewport, { 'data-gantt-lane': '', 'data-resource-code': '307' });
    place(laneB, { left: 0, top: 100, right: 400, bottom: 500 });
    place(div(laneB, { 'data-gantt-track': '' }), { left: 50, top: 100, right: 400, bottom: 500 });
    overlay = div(document.body, { 'data-later-queue': '' });
    place(overlay, { left: 300, top: 0, right: 400, bottom: 60 });
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: (x: number, y: number) =>
      // Like a browser, a lane inside a scroll viewport is only hit where the viewport shows it.
      [overlay, laneA, laneB].filter((element) => [element, ...(element === overlay ? [] : [viewport])].every((target) => {
        const r = rects.get(target)!;
        return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
      })) });
  });
  afterEach(() => {
    endForwardDropCache();
    Reflect.deleteProperty(document, 'elementsFromPoint');
    document.body.innerHTML = '';
  });

  const drop = (x: number, y: number) => findForwardDrop(x, y, source, allowed, forwardDropBoard(viewport), lanes, 0, 100);

  it('matches the elementsFromPoint result for lanes, the overlay, a clipped lane and empty space', () => {
    const points: [number, number][] = [[60, 10], [140, 50], [260, 90], [350, 30], [60, 150], [200, 280], [200, 450], [450, 10], [-5, -5]];
    const expected = points.map(([x, y]) => drop(x, y));
    expect(expected.some((result) => result !== null)).toBe(true);
    beginForwardDropCache();
    expect(points.map(([x, y]) => drop(x, y))).toEqual(expected);
    // The overlay never takes a drop, and a lane is clipped to its scroll viewport (y 300..500 shows nothing).
    expect(drop(350, 30)).toBeNull();
    expect(drop(200, 450)).toBeNull();
  });

  it('measures geometry once per drag and refreshes it after a scroll', () => {
    beginForwardDropCache();
    const before = drop(60, 10);
    expect(before?.resource).toBe('306');
    // The lanes scroll up by 100px; without a scroll signal the cache keeps its old geometry.
    place(laneA, { left: 0, top: -100, right: 400, bottom: 0 });
    place(laneB, { left: 0, top: 0, right: 400, bottom: 400 });
    expect(drop(60, 10)?.resource).toBe('306');
    window.dispatchEvent(new Event('scroll'));
    expect(drop(60, 10)?.resource).toBe('307');
  });

  it('reuses overlay boxes and viewport dimensions between drop hits', () => {
    viewport.append(overlay);
    const query = vi.spyOn(document, 'querySelectorAll');
    const measureOverlay = vi.spyOn(overlay, 'getBoundingClientRect');
    const measureClientWidth = vi.spyOn(viewport, 'clientWidth', 'get');
    const measure = vi.spyOn(viewport, 'getBoundingClientRect');
    beginForwardDropCache();
    expect(drop(60, 10)?.resource).toBe('306');
    expect(forwardDropViewportRect(viewport).top).toBe(0);
    expect(drop(70, 10)?.resource).toBe('306');
    expect(drop(350, 30)).toBeNull();
    expect(query.mock.calls.filter(([selector]) => selector.includes('[data-forward-queue]'))).toHaveLength(1);
    expect(measureOverlay).toHaveBeenCalledTimes(1);
    expect(measureClientWidth).toHaveBeenCalledTimes(1);
    expect(measure).toHaveBeenCalledTimes(1);
    query.mockRestore();
    rects.set(viewport, { left: 0, top: 50, right: 400, bottom: 350 });
    window.dispatchEvent(new Event('scroll'));
    expect(forwardDropViewportRect(viewport).top).toBe(50);
    expect(drop(60, 10)).toBeNull();
    expect(measure).toHaveBeenCalledTimes(2);
  });

  it('refreshes when a lane viewport scrolls, even without a scroll event reaching the window', () => {
    beginForwardDropCache();
    expect(drop(60, 10)?.resource).toBe('306');
    place(laneA, { left: 0, top: -100, right: 400, bottom: 0 });
    place(laneB, { left: 0, top: 0, right: 400, bottom: 400 });
    viewport.scrollTop = 100;
    expect(drop(60, 10)?.resource).toBe('307');
  });

  it('refreshes on an explicit invalidation and on a changed lane list', () => {
    beginForwardDropCache();
    expect(drop(60, 10)?.resource).toBe('306');
    place(laneA, { left: 0, top: -100, right: 400, bottom: 0 });
    place(laneB, { left: 0, top: 0, right: 400, bottom: 400 });
    invalidateForwardDropCache();
    expect(drop(60, 10)?.resource).toBe('307');
    place(laneA, { left: 0, top: 0, right: 400, bottom: 100 });
    place(laneB, { left: 0, top: 100, right: 400, bottom: 500 });
    expect(findForwardDrop(60, 10, source, allowed, forwardDropBoard(viewport), [...lanes], 0, 100)?.resource).toBe('306');
  });

  it('falls back to elementsFromPoint when layout reports no size', () => {
    [laneA, laneB, viewport, overlay].forEach((element) => place(element, { left: 0, top: 0, right: 0, bottom: 0 }));
    beginForwardDropCache();
    expect(drop(60, 10)).toBeNull();
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [laneB] });
    expect(drop(60, 10)?.resource).toBe('307');
  });

  it('re-measures after a layout change reported by ResizeObserver, with no scroll or resize event', () => {
    const callbacks: (() => void)[] = [];
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class { constructor(callback: () => void) { callbacks.push(callback); } observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
    try {
      beginForwardDropCache();
      expect(drop(60, 10)?.resource).toBe('306');
      place(laneA, { left: 0, top: -100, right: 400, bottom: 0 });
      place(laneB, { left: 0, top: 0, right: 400, bottom: 400 });
      expect(drop(60, 10)?.resource).toBe('306');
      expect(callbacks).toHaveLength(1);
      callbacks[0]!();
      expect(drop(60, 10)?.resource).toBe('307');
    } finally { globalThis.ResizeObserver = original; }
  });

  it('never drops on an overlay that appears after the cache was built', async () => {
    beginForwardDropCache();
    expect(drop(60, 10)?.resource).toBe('306');
    const late = div(document.body, { 'data-forward-queue': '' });
    place(late, { left: 0, top: 0, right: 200, bottom: 50 });
    expect(drop(60, 10)).toBeNull();
    late.remove();
    await Promise.resolve();
    expect(drop(60, 10)?.resource).toBe('306');
  });

  it('does not drop over a scrollbar of the lane viewport', () => {
    scrollbar = 15;
    beginForwardDropCache();
    expect(drop(60, 10)?.resource).toBe('306');
    expect(drop(395, 10)).toBeNull();
    expect(drop(390, 150)).toBeNull();
  });

  it('coalesces moves and cancels the pending frame when the drag owner unmounts', () => {
    vi.useFakeTimers();
    const changes: boolean[] = [];
    const unsubscribe = subscribeForwardDragActivity(() => changes.push(isForwardDragActive()));
    try {
      const owner = renderHook(() => usePlanningBoardDragPreview());
      act(() => owner.result.current.setPreview({ bar: source, x: 60, y: 10, allowed, drop: null }));
      const hit = vi.fn();
      resolveForwardDrop(false, () => hit('old'));
      resolveForwardDrop(false, () => hit('latest'));
      vi.advanceTimersToNextFrame();
      expect(hit).toHaveBeenCalledExactlyOnceWith('latest');
      resolveForwardDrop(false, () => hit('after navigation'));
      owner.unmount();
      vi.advanceTimersToNextFrame();
      expect(hit).toHaveBeenCalledOnce();
      expect(changes).toEqual([true, false]);
    } finally {
      unsubscribe();
      vi.useRealTimers();
    }
  });

  it('keeps the shared cache when an unused local drag hook unmounts mid-drag', () => {
    const owner = renderHook(() => usePlanningBoardDragPreview());
    const idle = renderHook(() => usePlanningBoardDragPreview());
    act(() => owner.result.current.setPreview({ bar: source, x: 60, y: 10, allowed, drop: null }));
    expect(drop(60, 10)?.resource).toBe('306');
    place(laneA, { left: 0, top: -100, right: 400, bottom: 0 });
    place(laneB, { left: 0, top: 0, right: 400, bottom: 400 });
    idle.unmount();
    // Still cached (stale on purpose): the idle hook must not have ended the drag's cache.
    expect(drop(60, 10)?.resource).toBe('306');
    owner.unmount();
    expect(drop(60, 10)?.resource).toBe('307');
  });

  it.each(['all' as const, 'only' as const, undefined])('shows no same-machine target across the entered band, as the API refuses it (%s)', (mode) => {
    const entered = { item: { itemId: 'e', kind: 'row', entered: true }, resource: '306', start: 5, end: 6 } as unknown as GanttBar;
    const waiting = { item: { itemId: 'w', kind: 'row' }, resource: '306', start: 5, end: 6 } as unknown as GanttBar;
    const lane: ForwardDragLane = { resource: '306', bars: [bar('a', '306', 1, 2), bar('b', '306', 3, 4)] };
    expect(forwardDropInLane(150, entered, lane, [lane], 0, 100, undefined, mode)).toBeNull();
    expect(forwardDropInLane(150, waiting, lane, [lane], 0, 100, undefined, mode)?.bar?.item.itemId).toBe('b');
  });

  it.each([['only' as const, '306'], [undefined, null]])('lets a test bar drop into another machine only with an entry mode (%s)', (mode, expected) => {
    const test = { item: { itemId: 't', kind: 'test' }, resource: '305', start: 0, end: 1 } as unknown as GanttBar;
    expect(findForwardDrop(60, 10, test, allowed, forwardDropBoard(viewport), lanes, 0, 100, undefined, mode)?.resource ?? null).toBe(expected);
    expect(forwardDropInLane(60, test, lanes[0]!, lanes, 0, 100, undefined, mode)?.resource ?? null).toBe('306');
    expect(allowedForwardDropResources(test, lanes, () => Boolean(mode))).toEqual(new Set(mode ? ['306', '307'] : []));
  });
});
