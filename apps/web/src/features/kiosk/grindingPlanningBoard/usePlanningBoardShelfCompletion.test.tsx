import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { getKioskGrindingPlanningBoardSnapshot } from '../../../api/domains/production-schedule/grinding-planning-board';

import { usePlanningBoardShelfCompletion } from './usePlanningBoardShelfCompletion';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import type { ReactNode } from 'react';

vi.mock('../../../api/domains/production-schedule/grinding-planning-board', () => ({
  getKioskGrindingPlanningBoardSnapshot: vi.fn().mockResolvedValue({ items: [] })
}));

const row = (itemId: string, isCompleted: boolean) => ({ itemId, isCompleted }) as GrindingPlanningBoardItem;
const params = { scheduleSource: 'both', category: 'grinding', view: 'resource', completionFilter: 'incomplete', dueSource: 'excel' } as const;
beforeEach(() => {
  localStorage.clear();
  vi.mocked(getKioskGrindingPlanningBoardSnapshot).mockReset().mockResolvedValue({ items: [] } as never);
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
const finished = (id: string) => ({ ...mount(id), isCompleted: true, mountedResourceCd: null });

function trackMounts(shown: GrindingPlanningBoardItem[]) {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const pending = new Set<string>();
  const toggle = vi.fn();
  const none: GrindingPlanningBoardItem[] = [];
  return renderHook(({ display, hidden = none, category = 'cutting' }: {
    display: GrindingPlanningBoardItem[]; hidden?: GrindingPlanningBoardItem[]; category?: 'cutting' | 'grinding'
  }) => usePlanningBoardShelfCompletion({ ...params, category }, display, hidden, toggle, pending, false, true),
  { wrapper, initialProps: { display: shown } });
}

it('keeps the last mounted operation in scope through a missing response and a reload', async () => {
  const id = 'pieceops:piece-1:3';
  const first = trackMounts([mount(id)]);
  first.rerender({ display: [] });
  expect(first.result.current.beacons?.ids.size).toBe(0);
  first.unmount();
  const imported = { ...finished(id), completionSource: 'import', completedAt: '2026-12-03T00:05:00Z' } as const;
  const request = vi.mocked(getKioskGrindingPlanningBoardSnapshot);
  request.mockResolvedValue({ items: [imported] } as Awaited<ReturnType<typeof request>>);
  const second = trackMounts([]);
  expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ fseibans: ['A'], completionFilter: 'complete' }));
  await waitFor(() => expect(second.result.current.beacons?.ids).toEqual(new Set([id])));
  expect(second.result.current.items).toEqual([imported]);
  act(() => second.result.current.beacons?.dismiss(id));
  second.rerender({ display: [imported] });
  expect(second.result.current.beacons?.ids.size).toBe(0);
});

it('dismisses every blink at once and keeps watching the mounted items', () => {
  const { result, rerender } = trackMounts([mount('row:a'), mount('row:b'), mount('row:c')]);
  rerender({ display: [mount('row:c')], hidden: [finished('row:a'), finished('row:b')] });
  expect(result.current.beacons?.ids).toEqual(new Set(['row:a', 'row:b']));
  expect(result.current.beacons?.promoted).toEqual(['row:b', 'row:a']);
  act(() => result.current.beacons?.dismissAll());
  expect(result.current.beacons?.ids.size).toBe(0);
  expect(result.current.beacons?.promoted).toEqual(['row:b', 'row:a']);
  expect(JSON.parse(localStorage.getItem('kiosk.planning-board.shelf-promoted:cutting') ?? '[]')).toEqual(['row:b', 'row:a']);
  rerender({ display: [], hidden: [finished('row:a'), finished('row:b'), finished('row:c')] });
  expect(result.current.beacons?.ids).toEqual(new Set(['row:c']));
  expect(result.current.beacons?.promoted).toEqual(['row:c', 'row:b', 'row:a']);
  rerender({ display: [mount('row:a')], hidden: [finished('row:b'), finished('row:c')] });
  rerender({ display: [], hidden: [finished('row:a'), finished('row:b'), finished('row:c')] });
  expect(result.current.beacons?.promoted).toEqual(['row:a', 'row:c', 'row:b']);
});

it('forgets an unmounted item and stops blinking after completion is undone', () => {
  const { result, rerender } = trackMounts([mount('row:a'), mount('piece:b')]);
  const unmounted = { ...mount('row:a'), mountedResourceCd: null };
  rerender({ display: [unmounted, mount('piece:b')] });
  rerender({ display: [], hidden: [finished('row:a'), finished('piece:b')] });
  expect(result.current.beacons?.ids).toEqual(new Set(['piece:b']));
  rerender({ display: [{ ...mount('piece:b'), mountedResourceCd: null }], hidden: [finished('piece:b')] });
  expect(result.current.beacons?.ids.size).toBe(0);
  rerender({ display: [], hidden: [finished('piece:b')] });
  expect(result.current.beacons?.ids.size).toBe(0);
});

it('keeps separate histories by category and discards the oldest entries at the limit', () => {
  const mounted = Array.from({ length: 513 }, (_, index) => mount(`row:${index}`));
  const { result, rerender } = trackMounts(mounted);
  const hidden = [finished('row:0'), finished('row:512')];
  rerender({ display: [], hidden, category: 'grinding' });
  expect(result.current.beacons?.ids.size).toBe(0);
  rerender({ display: [], hidden, category: 'cutting' });
  expect(result.current.beacons?.ids).toEqual(new Set(['row:512']));
});

it('fills in a locally completed chip timestamp from the later completed response', async () => {
  const request = vi.mocked(getKioskGrindingPlanningBoardSnapshot);
  request.mockResolvedValue({ items: [{ ...finished('a'), completedAt: '2026-12-03T00:05:00Z' }] } as Awaited<ReturnType<typeof request>>);
  const { result, rerender } = trackMounts([mount('a')]);
  rerender({ display: [], hidden: [finished('a')] });
  await waitFor(() => expect(result.current.items[0]?.completedAt).toBe('2026-12-03T00:05:00Z'));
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
