import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { dismissKioskGrindingPlanningBoardMountBlinks, getKioskGrindingPlanningBoardSnapshot } from '../../../api/domains/production-schedule/grinding-planning-board';
import { LEADER_BOARD_SCHEDULE_REFETCH_MS } from '../leaderOrderBoard/performance/leaderBoardRefetchPolicy';

import { beginForwardDropCache, endForwardDropCache } from './gantt/planningBoardForwardDrop';
import * as offline from './offline/planningBoardOfflineContext';
import { setPlanningBoardRefreshPhaseForTest } from './offline/planningBoardRefreshPhase';
import { usePlanningBoardShelfCompletion } from './usePlanningBoardShelfCompletion';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import type { ReactNode } from 'react';

vi.mock('../../../api/domains/production-schedule/grinding-planning-board', () => ({
  getKioskGrindingPlanningBoardSnapshot: vi.fn(), dismissKioskGrindingPlanningBoardMountBlinks: vi.fn()
}));

const row = (itemId: string, isCompleted: boolean) => ({ itemId, isCompleted, sourceRowId: 'source-' + itemId }) as GrindingPlanningBoardItem;
const params = { scheduleSource: 'both', category: 'grinding', view: 'resource', completionFilter: 'incomplete', dueSource: 'excel' } as const;
const request = vi.mocked(getKioskGrindingPlanningBoardSnapshot);
const dismissRequest = vi.mocked(dismissKioskGrindingPlanningBoardMountBlinks);
const response = (items: GrindingPlanningBoardItem[]) => ({ items }) as Awaited<ReturnType<typeof request>>;
beforeEach(() => {
  localStorage.clear();
  request.mockReset().mockResolvedValue(response([]));
  dismissRequest.mockReset().mockResolvedValue(undefined);
});

it('keeps completed items by display, hidden priority and undoes with an incomplete intent', () => {
  const toggle = vi.fn().mockResolvedValue(undefined);
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => usePlanningBoardShelfCompletion(params, [row('a', true), row('b', false)], [row('b', true), row('c', true)], toggle, new Set(), false, true), { wrapper });
  expect(result.current.items.map(item => item.itemId)).toEqual(['a', 'c']);
  result.current.onToggle(result.current.items[0]!);
  expect(toggle).toHaveBeenCalledWith(result.current.items[0], 'incomplete');
});

const mount = (id: string) => ({ ...row(id, false), fseiban: 'A', mountedResourceCd: '305' });
const finished = (id: string, completionBlinking = true) => ({ ...mount(id), isCompleted: true, mountedResourceCd: null, completionBlinking });

function renderShelf(shown: GrindingPlanningBoardItem[]) {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const pending = new Set<string>();
  const toggle = vi.fn();
  const none: GrindingPlanningBoardItem[] = [];
  return renderHook(({ display, hidden = none, category = 'cutting', ready = true }: {
    display: GrindingPlanningBoardItem[]; hidden?: GrindingPlanningBoardItem[]; category?: 'cutting' | 'grinding'; ready?: boolean
  }) => usePlanningBoardShelfCompletion({ ...params, category }, display, hidden, toggle, pending, false, ready),
  { wrapper, initialProps: { display: shown } });
}

it.each([false, true])('keeps a missing chip until the first shelf reply includes it or drops it: %s', async included => {
  const a = finished('a', false);
  const other = finished('other', false);
  let resolve!: (value: ReturnType<typeof response>) => void;
  request.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const { result, rerender } = renderShelf([mount('b')]);
  rerender({ display: [mount('b')], hidden: [a] });
  rerender({ display: [mount('b')] });
  expect(result.current.items).toEqual([a]);
  const saved = included ? [a, other] : [other];
  resolve(response(saved));
  await waitFor(() => expect(result.current.items).toEqual(saved));
});

it('drops a held chip on undo before the first shelf reply', () => {
  request.mockImplementation(() => new Promise(() => undefined));
  const { result, rerender } = renderShelf([finished('a', false), mount('b')]);
  rerender({ display: [mount('b')] });
  expect(result.current.items).toHaveLength(1);
  rerender({ display: [mount('a'), mount('b')] });
  expect(result.current.items).toEqual([]);
});

it('drops a held chip on scope change before the first shelf reply', () => {
  request.mockImplementation(() => new Promise(() => undefined));
  const display = [mount('b')];
  const { result, rerender } = renderShelf(display);
  rerender({ display, hidden: [finished('a', false)] });
  rerender({ display });
  expect(result.current.items).toHaveLength(1);
  rerender({ display, category: 'grinding' });
  expect(result.current.items).toEqual([]);
});

it('does not hold the old rows still shown while the next scope loads', () => {
  request.mockImplementation(() => new Promise(() => undefined));
  const { result, rerender } = renderShelf([finished('a', false), mount('b')]);
  rerender({ display: [finished('a', false), mount('b')], category: 'grinding', ready: false });
  rerender({ display: [mount('c')], category: 'grinding' });
  expect(result.current.items).toEqual([]);
});

it('keeps a chip of a seiban added after the last shelf reply until its own reply', async () => {
  const a = finished('a', false);
  const added = { ...finished('added', false), fseiban: 'B' };
  request.mockResolvedValueOnce(response([a]));
  const { result, rerender } = renderShelf([mount('b')]);
  await waitFor(() => expect(result.current.items).toEqual([a]));
  let resolve!: (value: ReturnType<typeof response>) => void;
  request.mockImplementation(() => new Promise(done => { resolve = done; }));
  const open = { ...mount('open'), fseiban: 'B' };
  rerender({ display: [mount('b'), open], hidden: [added] });
  rerender({ display: [mount('b'), open] });
  expect(result.current.items.map(item => item.itemId).sort()).toEqual(['a', 'added']);
  resolve(response([a]));
  await waitFor(() => expect(result.current.items).toEqual([a]));
});

it('defers shelf polling during a drag and catches up once after release', async () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  setPlanningBoardRefreshPhaseForTest(0);
  const shelf = renderShelf([]);
  try {
    act(beginForwardDropCache);
    await act(() => vi.advanceTimersByTimeAsync(2 * LEADER_BOARD_SCHEDULE_REFETCH_MS));
    expect(request).toHaveBeenCalledTimes(1);
    act(endForwardDropCache);
    await act(() => vi.advanceTimersByTimeAsync(600));
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    shelf.unmount();
    endForwardDropCache();
    setPlanningBoardRefreshPhaseForTest();
    vi.useRealTimers();
  }
});

it('shows the same server blinks on both terminals with no visible seibans and shares a dismissal after reread', async () => {
  const a = finished('pieceops:piece-1:3');
  const b = finished('row:b');
  const old = finished('row:old', false);
  let saved = [a, b, old];
  request.mockImplementation(async () => response(saved));
  dismissRequest.mockImplementation(async (items) => {
    saved = saved.map(item => items.some(key => key.itemId === item.itemId && key.sourceRowId === item.sourceRowId)
      ? { ...item, completionBlinking: false } : item);
  });
  localStorage.setItem('kiosk.planning-board.mount-history:cutting', JSON.stringify([[old.itemId, { seiban: 'OLD', blinking: true }]]));
  const first = renderShelf([]);
  localStorage.clear();
  const second = renderShelf([]);

  expect(request).toHaveBeenLastCalledWith(expect.objectContaining({
    fseibans: [], completionFilter: 'complete', includeMountedSeibans: true
  }));
  const both = new Set([a.itemId, b.itemId]);
  await waitFor(() => {
    expect(first.result.current.beacons?.ids).toEqual(both);
    expect(second.result.current.beacons?.ids).toEqual(both);
  });
  expect(second.result.current.items).toContainEqual(a);
  act(() => first.result.current.beacons?.dismiss(a.itemId));
  expect(dismissRequest).toHaveBeenCalledExactlyOnceWith([{ itemId: a.itemId, sourceRowId: a.sourceRowId }]);
  expect(first.result.current.beacons?.ids).toEqual(new Set([b.itemId]));
  expect(second.result.current.beacons?.ids).toEqual(both);
  act(() => second.result.current.refresh());
  await waitFor(() => expect(second.result.current.beacons?.ids).toEqual(new Set([b.itemId])));
  expect(first.result.current.beacons?.promoted).toEqual([b.itemId, a.itemId]);
});

it('optimistically clears all blinks, restores them on failure and maintains promotion on retry', async () => {
  const a = finished('row:a');
  const b = finished('row:b');
  const c = finished('row:c', false);
  request.mockResolvedValue(response([a, b, c]));
  dismissRequest.mockRejectedValueOnce(new Error('offline'));
  const { result } = renderShelf([mount('row:d')]);
  await waitFor(() => expect(result.current.beacons?.ids).toEqual(new Set([a.itemId, b.itemId])));
  act(() => result.current.beacons?.dismissAll());
  expect(result.current.beacons?.ids.size).toBe(0);
  expect(dismissRequest).toHaveBeenCalledExactlyOnceWith([a, b].map(({ sourceRowId, itemId }) => ({ sourceRowId, itemId })));
  await waitFor(() => expect(result.current.beacons?.ids).toEqual(new Set([a.itemId, b.itemId])));
  request.mockResolvedValue(response([finished(a.itemId, false), finished(b.itemId, false), c]));
  await act(async () => result.current.beacons?.dismissAll());
  await waitFor(() => expect(result.current.items[0]?.completionBlinking).toBe(false));
  expect(result.current.beacons?.ids.size).toBe(0);
  expect(result.current.beacons?.promoted).toEqual([b.itemId, a.itemId]);
  expect(JSON.parse(localStorage.getItem('kiosk.planning-board.shelf-promoted:cutting') ?? '[]')).toEqual([b.itemId, a.itemId]);
});

it('dismisses the displayed blink generation and shows a newer blink after refresh', async () => {
  const earlier = { ...finished('row:a'), completedAt: '2026-12-03T00:05:00.000Z', completionBlinkCreatedAt: '2026-12-03T00:05:01.123Z' };
  const later = { ...earlier, completionBlinkCreatedAt: '2026-12-03T00:05:02.456Z' };
  request.mockResolvedValue(response([earlier]));
  const { result, rerender } = renderShelf([mount('row:c')]);
  rerender({ display: [mount('row:c')], hidden: [earlier] });
  await waitFor(() => expect(request).toHaveBeenCalled());
  expect(result.current.beacons?.ids).toEqual(new Set([earlier.itemId]));

  // Another terminal has already replaced the blink when the stale dismissal arrives.
  request.mockResolvedValue(response([later]));
  act(() => result.current.beacons?.dismiss(earlier.itemId));
  expect(dismissRequest).toHaveBeenCalledExactlyOnceWith([{
    itemId: earlier.itemId, sourceRowId: earlier.sourceRowId, expectedCreatedAt: earlier.completionBlinkCreatedAt
  }]);
  expect(result.current.beacons?.ids.size).toBe(0);
  await waitFor(() => expect(result.current.items[0]?.completionBlinkCreatedAt).toBe(later.completionBlinkCreatedAt));
  expect(result.current.beacons?.ids).toEqual(new Set([later.itemId]));
});

it('uses server dismissal and re-completion even while a local completed chip is still displayed', async () => {
  const earlier = { ...finished('row:a'), completedAt: '2026-12-03T00:05:00Z' };
  const later = { ...earlier, completedAt: '2026-12-04T00:05:00Z' };
  request.mockResolvedValue(response([{ ...earlier, completionBlinking: false }, finished('row:b')]));
  const { result, rerender } = renderShelf([mount('row:c')]);
  rerender({ display: [mount('row:c')], hidden: [earlier] });
  await waitFor(() => expect(result.current.beacons?.ids).toEqual(new Set(['row:b'])));
  request.mockResolvedValue(response([later, finished('row:b')]));
  act(() => result.current.refresh());
  await waitFor(() => expect(result.current.beacons?.ids).toEqual(new Set(['row:a', 'row:b'])));
  expect(result.current.beacons?.promoted).toEqual(['row:a', 'row:b']);
  expect(result.current.items[0]?.completedAt).toBe(later.completedAt);
  rerender({ display: [mount('row:a')], hidden: [earlier], category: 'grinding' });
  expect(result.current.beacons?.ids.size).toBe(0);
});

it('fills in a locally completed chip timestamp from the later completed response', async () => {
  request.mockResolvedValue(response([{ ...finished('a'), completedAt: '2026-12-03T00:05:00Z' }]));
  const { result, rerender } = renderShelf([mount('a')]);
  rerender({ display: [], hidden: [finished('a')] });
  await waitFor(() => expect(result.current.items[0]?.completedAt).toBe('2026-12-03T00:05:00Z'));
});

it('splits a long cutting selection while discovering mounted seibans only once', async () => {
  const display = Array.from({ length: 101 }, (_, index) => ({ ...mount(`row:${index}`), fseiban: String(index).padStart(40, '0') }));
  renderShelf(display);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(request.mock.calls.flatMap(([params]) => params.fseibans ?? [])).toEqual(display.map(item => item.fseiban));
  expect(request.mock.calls.every(([params]) => !!params.fseibans?.length && params.fseibans.join().length <= 4000)).toBe(true);
  expect(request.mock.calls.filter(([params]) => params.includeMountedSeibans)).toHaveLength(1);
});

it('asks only for the shown seibans, after the list is loaded, and keeps the tiles while the seibans change', async () => {
  const request = vi.mocked(getKioskGrindingPlanningBoardSnapshot);
  const item = (itemId: string, fseiban: string, isCompleted = false) => ({ itemId, fseiban, isCompleted }) as GrindingPlanningBoardItem;
  type Response = Awaited<ReturnType<typeof getKioskGrindingPlanningBoardSnapshot>>;
  request.mockClear();
  request.mockResolvedValueOnce({ items: [item('done', 'A', true)] } as Response).mockReturnValue(new Promise<Response>(() => undefined));
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  type Props = { shown: GrindingPlanningBoardItem[]; ready: boolean; category?: 'grinding' | 'cutting' };
  const none: GrindingPlanningBoardItem[] = [];
  const toggle = vi.fn();
  const pending = new Set<string>();
  const { result, rerender } = renderHook(({ shown, ready, category = 'grinding' }: Props) =>
    usePlanningBoardShelfCompletion({ ...params, category }, shown, none, toggle, pending, false, ready), { wrapper, initialProps: { shown: none, ready: true } as Props });
  expect(request).not.toHaveBeenCalled();
  const first = [item('b', 'B')];
  rerender({ shown: first, ready: false });
  expect(request).not.toHaveBeenCalled();
  rerender({ shown: [...first, item('a', 'A')], ready: true });
  expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ fseibans: ['A', 'B'], completionFilter: 'complete' }));
  await waitFor(() => expect(result.current.items.map(row => row.itemId)).toEqual(['done']));
  rerender({ shown: first, ready: false });
  expect(request).toHaveBeenCalledTimes(1);
  rerender({ shown: [item('c', 'C'), item('a', 'A')], ready: true });
  expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ fseibans: ['A', 'C'] }));
  expect(result.current.items.map(row => row.itemId)).toEqual(['done']);
  rerender({ shown: [item('c', 'C')], ready: false, category: 'cutting' });
  expect(result.current.items).toEqual([]);
  expect(request).toHaveBeenCalledTimes(2);
});

it('starts all shelf completions immediately and waits for every save', async () => {
  const finish: Array<() => void> = [];
  const toggle = vi.fn(() => new Promise<void>(resolve => { finish.push(resolve); }));
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const shelf = renderHook(() => usePlanningBoardShelfCompletion(params, [], [], toggle, new Set(), false, true), { wrapper });
  const targets = ['a', 'b'].map(id => ({ ...row(id, false), kind: 'piece' as const, parentItemId: 'p' }));
  const done = vi.fn();
  const all = shelf.result.current.onComplete!(targets).then(done);
  expect(toggle.mock.calls).toEqual(targets.map(target => [target, 'complete']));
  finish[1]!();
  await Promise.resolve();
  expect(done).not.toHaveBeenCalled();
  finish[0]!();
  await all;
  expect(done).toHaveBeenCalledTimes(1);
});

it('queues same-parent completions in local operation without delaying other parents', async ({ onTestFinished }) => {
  const { result } = renderHook(offline.usePlanningBoardOffline);
  const mock = vi.spyOn(offline, 'usePlanningBoardOffline').mockReturnValue({ ...result.current, localOperationEnabled: true });
  onTestFinished(() => { mock.mockRestore(); });
  const finish: Array<() => void> = [];
  const toggle = vi.fn(() => new Promise<void>(resolve => { finish.push(resolve); }));
  const none: GrindingPlanningBoardItem[] = [];
  const pending = new Set<string>();
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const shelf = renderHook(() => usePlanningBoardShelfCompletion(params, none, none, toggle, pending, false, true), { wrapper });
  const piece = (id: string, parentItemId: string) => ({ ...row(id, false), kind: 'piece', parentItemId }) as GrindingPlanningBoardItem;
  const complete = shelf.result.current.onComplete!;
  const [a, b, c, other] = [piece('a', 'p'), piece('b', 'p'), piece('c', 'p'), piece('x', 'q')];
  const all = [complete([a!]), complete([b!]), complete([b!]), complete([c!]), complete([other!])];
  expect(toggle.mock.calls).toEqual([[a, 'complete'], [other, 'complete']]);
  finish[0]!();
  await waitFor(() => expect(toggle).toHaveBeenCalledTimes(3));
  expect(toggle).toHaveBeenLastCalledWith(b, 'complete');
  finish[2]!();
  await waitFor(() => expect(toggle).toHaveBeenCalledTimes(4));
  expect(toggle).toHaveBeenLastCalledWith(c, 'complete');
  finish[1]!(); finish[3]!();
  await Promise.all(all);
});
