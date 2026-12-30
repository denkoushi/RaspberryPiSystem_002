import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { usePlanningBoardArrival } from '../usePlanningBoardArrival';

import type { GrindingPlanningBoardItem, GrindingPlanningBoardResponse } from '@raspi-system/shared-types';

const mocks = vi.hoisted(() => ({ arrival: vi.fn(), first: vi.fn(), isPending: false, isError: false }));
vi.mock('../../../../api/hooks', () => ({
  useUpdateKioskGrindingPlanningBoardArrival: () => ({ mutateAsync: mocks.arrival, isPending: false, isError: false }),
  useUpdateKioskGrindingPlanningBoardFirstProcessArrival: () => ({ mutateAsync: mocks.first, isPending: mocks.isPending, isError: mocks.isError })
}));
vi.mock('../../usePersistedArrivalFilter', () => ({
  usePersistedArrivalFilter: () => ({ arrivalFilterEnabled: true, toggleArrivalFilter: vi.fn() })
}));

const item = { itemId: 'first', itemRevision: 'revision', version: 2, isFirstProcess: true,
  firstProcessState: null, arrived: false } as GrindingPlanningBoardItem;
const board = (items = [item], siteKey = 'site-a') => ({ siteKey, items } as GrindingPlanningBoardResponse);
const beforeMidnight = new Date('2026-11-06T14:59:00Z').getTime();
const afterMidnight = new Date('2026-11-06T15:01:00Z').getTime();
const initialBoard = board();
const setup = () => renderHook(({ data, now }) => usePlanningBoardArrival(data, now), {
  initialProps: { data: initialBoard, now: beforeMidnight }
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isPending = false;
  mocks.isError = false;
  mocks.first.mockImplementation(async ({ itemId, state }) => ({ itemId, firstProcessState: state }));
});

describe('usePlanningBoardArrival', () => {
  it.each(['arrived', 'excluded'] as const)('applies %s immediately across midnight, and clears it on the next board response', async (state) => {
    const hook = setup();
    await act(async () => { await hook.result.current.changeFirstProcessArrival(item, state); });
    expect(mocks.first).toHaveBeenCalledWith({ itemId: 'first', itemRevision: 'revision', overrideVersion: 2, state });
    const expected = { firstProcessState: state, arrived: state === 'arrived' };
    expect(hook.result.current.applyArrival(item)).toMatchObject(expected);
    hook.rerender({ data: initialBoard, now: afterMidnight });
    expect(hook.result.current.applyArrival(item)).toMatchObject(expected);
    hook.rerender({ data: board([{ ...item, ...expected }]), now: afterMidnight });
    // Passing the old object now proves that the acknowledged overlay was removed.
    expect(hook.result.current.applyArrival(item)).toBe(item);
  });

  it('drops the overlay when the next response disagrees, such as a newer placement or another kiosk', async () => {
    const hook = setup();
    await act(async () => { await hook.result.current.changeFirstProcessArrival(item, 'excluded'); });
    const automatic = { ...item, arrived: true, firstProcessState: null };
    hook.rerender({ data: board([automatic]), now: beforeMidnight });
    expect(hook.result.current.applyArrival(automatic)).toBe(automatic);
  });

  it('shows both buttons released on null and waits for server automatic arrival', async () => {
    const hook = setup();
    const pressed = { ...item, firstProcessState: 'arrived' as const, arrived: true };
    await act(async () => { await hook.result.current.changeFirstProcessArrival(pressed, null); });
    expect(hook.result.current.applyArrival(pressed)).toEqual({ ...pressed, firstProcessState: null });
    const automatic = { ...item, arrived: true };
    hook.rerender({ data: board([automatic]), now: beforeMidnight });
    expect(hook.result.current.applyArrival(automatic)).toBe(automatic);
  });

  it('switches state and isolates overlays by site', async () => {
    const hook = setup();
    await act(async () => { await hook.result.current.changeFirstProcessArrival(item, 'arrived'); });
    await act(async () => { await hook.result.current.changeFirstProcessArrival(item, 'excluded'); });
    expect(hook.result.current.applyArrival(item)).toMatchObject({ arrived: false, firstProcessState: 'excluded' });
    hook.rerender({ data: board([item], 'site-b'), now: beforeMidnight });
    expect(hook.result.current.applyArrival(item)).toBe(item);
  });

  it('preserves manual arrival across midnight and new board responses for later processes', async () => {
    const later = { ...item, isFirstProcess: false };
    const hook = setup();
    mocks.arrival.mockResolvedValue({ itemId: item.itemId, manualArrivalDate: '2026-11-06' });
    await act(async () => { await hook.result.current.changeArrival(later, true); });
    expect(hook.result.current.applyArrival(later)).toMatchObject({ arrived: true, manualArrivalDate: '2026-11-06' });
    hook.rerender({ data: initialBoard, now: afterMidnight });
    expect(hook.result.current.applyArrival(later)).toMatchObject({ arrived: true, manualArrivalDate: '2026-11-06' });
    hook.rerender({ data: board([later]), now: afterMidnight });
    expect(hook.result.current.applyArrival(later)).toMatchObject({ arrived: true, manualArrivalDate: '2026-11-06' });
  });

  it('clears the manual overlay when the server returns a different non-null date', async () => {
    const later = { ...item, isFirstProcess: false };
    const hook = setup();
    mocks.arrival.mockResolvedValue({ itemId: item.itemId, manualArrivalDate: '2026-11-06' });
    await act(async () => { await hook.result.current.changeArrival(later, true); });
    const saved = { ...later, arrived: true, manualArrivalDate: '2026-11-05' };
    hook.rerender({ data: board([saved]), now: afterMidnight });
    expect(hook.result.current.applyArrival(saved)).toBe(saved);
    expect(hook.result.current.applyArrival(later)).toBe(later);
  });

  it.each([false, true])('sends a second bar after the first arrival is saved (first fails=%s)', async (fails) => {
    const hook = setup(), other = { ...item, itemId: 'other', isFirstProcess: false, manualArrivalDate: '2026-11-06' };
    let finish!: () => void;
    mocks.first.mockImplementationOnce(() => new Promise((resolve, reject) => {
      finish = () => fails ? reject(new Error('failed')) : resolve({ itemId: item.itemId, firstProcessState: 'arrived' });
    }));
    mocks.arrival.mockResolvedValue({ itemId: 'other', manualArrivalDate: null });
    let first!: Promise<boolean>, second!: Promise<boolean>;
    act(() => {
      first = hook.result.current.changeFirstProcessArrival(item, 'arrived');
      second = hook.result.current.changeArrival(other, false);
    });
    await act(async () => { expect(await hook.result.current.changeArrival(other, false)).toBe(false); });
    expect(mocks.arrival).not.toHaveBeenCalled();
    await act(async () => { finish(); await Promise.all([first, second]); });
    expect(mocks.arrival).toHaveBeenCalledExactlyOnceWith({ itemId: 'other', itemRevision: 'revision', overrideVersion: 2, recorded: false });
  });

  it('removes the manual overlay on cancellation after midnight', async () => {
    const later = { ...item, isFirstProcess: false };
    const hook = setup();
    mocks.arrival.mockResolvedValueOnce({ itemId: item.itemId, manualArrivalDate: '2026-11-06' });
    await act(async () => { await hook.result.current.changeArrival(later, true); });
    hook.rerender({ data: initialBoard, now: afterMidnight });
    mocks.arrival.mockResolvedValueOnce({ itemId: item.itemId, manualArrivalDate: null });
    await act(async () => { await hook.result.current.changeArrival(later, false); });
    expect(hook.result.current.applyArrival(later)).toBe(later);
  });

  it.each([false, true])('shows a cancelled manual arrival from the click until the next board response (fallback arrived=%s)', async (fallback) => {
    const recorded = { ...item, isFirstProcess: false, arrived: true, manualArrivalDate: '2026-11-06', arrivedWithoutManual: fallback };
    const hook = renderHook(({ data }) => usePlanningBoardArrival(data, beforeMidnight), { initialProps: { data: board([recorded]) } });
    let finish!: (value: { itemId: string; manualArrivalDate: null }) => void;
    mocks.arrival.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    let writing!: Promise<boolean>;
    act(() => { writing = hook.result.current.changeArrival(recorded, false); });
    expect(hook.result.current.applyArrival(recorded)).toMatchObject({ arrived: fallback, manualArrivalDate: null });
    await act(async () => { finish({ itemId: item.itemId, manualArrivalDate: null }); await writing; });
    expect(hook.result.current.applyArrival(recorded)).toMatchObject({ arrived: fallback, manualArrivalDate: null });
    const reread = { ...recorded, arrived: fallback, manualArrivalDate: null };
    hook.rerender({ data: board([reread]) });
    expect(hook.result.current.applyArrival(reread)).toBe(reread);
  });

  it('keeps a saved cancel through one stale response, such as a view switch, and gives way to the next one', async () => {
    const recorded = { ...item, isFirstProcess: false, arrived: true, manualArrivalDate: '2026-11-06', arrivedWithoutManual: false };
    const hook = renderHook(({ data }) => usePlanningBoardArrival(data, beforeMidnight), { initialProps: { data: board([recorded]) } });
    let finish!: (value: { itemId: string; manualArrivalDate: null }) => void;
    mocks.arrival.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    let writing!: Promise<boolean>;
    act(() => { writing = hook.result.current.changeArrival(recorded, false); });
    hook.rerender({ data: board([recorded]) });
    expect(hook.result.current.applyArrival(recorded)).toMatchObject({ arrived: false, manualArrivalDate: null });
    await act(async () => { finish({ itemId: item.itemId, manualArrivalDate: null }); await writing; });
    hook.rerender({ data: board([recorded]) });
    expect(hook.result.current.applyArrival(recorded)).toMatchObject({ arrived: false, manualArrivalDate: null });
    hook.rerender({ data: board([recorded]) });
    expect(hook.result.current.applyArrival(recorded)).toBe(recorded);
  });

  it('shows a new manual arrival after a cancel', async () => {
    const recorded = { ...item, isFirstProcess: false, arrived: true, manualArrivalDate: '2026-11-05', arrivedWithoutManual: false };
    const reread = board([{ ...recorded, arrived: false, manualArrivalDate: null }]);
    const hook = renderHook(({ data }) => usePlanningBoardArrival(data, beforeMidnight), { initialProps: { data: board([recorded]) } });
    mocks.arrival.mockResolvedValueOnce({ itemId: item.itemId, manualArrivalDate: null });
    await act(async () => { await hook.result.current.changeArrival(recorded, false); });
    hook.rerender({ data: reread });
    mocks.arrival.mockResolvedValueOnce({ itemId: item.itemId, manualArrivalDate: '2026-11-06' });
    await act(async () => { await hook.result.current.changeArrival(recorded, true); });
    expect(hook.result.current.applyArrival(recorded)).toMatchObject({ arrived: true, manualArrivalDate: '2026-11-06' });
  });

  it('restores the manual arrival when the cancel fails', async () => {
    const recorded = { ...item, isFirstProcess: false, arrived: true, manualArrivalDate: '2026-11-06', arrivedWithoutManual: false };
    const hook = renderHook(() => usePlanningBoardArrival(board([recorded]), beforeMidnight));
    mocks.arrival.mockRejectedValueOnce(new Error('network'));
    await act(async () => { expect(await hook.result.current.changeArrival(recorded, false)).toBe(false); });
    expect(hook.result.current.applyArrival(recorded)).toBe(recorded);
  });

  it('waits for the board when the read did not say what a cancel falls back to', async () => {
    const recorded = { ...item, isFirstProcess: false, arrived: true, manualArrivalDate: '2026-11-06' };
    const hook = renderHook(() => usePlanningBoardArrival(board([recorded]), beforeMidnight));
    let finish!: (value: { itemId: string; manualArrivalDate: null }) => void;
    mocks.arrival.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    let writing!: Promise<boolean>;
    act(() => { writing = hook.result.current.changeArrival(recorded, false); });
    expect(hook.result.current.applyArrival(recorded)).toBe(recorded);
    await act(async () => { finish({ itemId: item.itemId, manualArrivalDate: null }); await writing; });
  });

  it('retains the current state on failure and exposes the existing error and pending flags', async () => {
    const hook = setup();
    mocks.first.mockRejectedValue(new Error('conflict'));
    await act(async () => { await hook.result.current.changeFirstProcessArrival(item, 'arrived'); });
    expect(hook.result.current.applyArrival(item)).toBe(item);
    mocks.isError = true;
    mocks.isPending = true;
    hook.rerender({ data: board(), now: beforeMidnight });
    expect(hook.result.current.arrivalError).toBe(true);
    expect(hook.result.current.arrivalPending).toBe(true);
  });

  it.each([true, false])('only overlays the saved piece (first process=%s)', async isFirstProcess => {
    const target = { ...item, itemId: 'piece:a', parentItemId: 'row:parent', isFirstProcess } as GrindingPlanningBoardItem;
    const sibling = { ...target, itemId: 'pieceops:b:2' };
    const data = board([target, sibling]);
    const hook = renderHook(() => usePlanningBoardArrival(data, beforeMidnight));
    mocks.arrival.mockResolvedValueOnce({ itemId: target.itemId, manualArrivalDate: '2026-11-06' });
    await act(async () => {
      expect(await (isFirstProcess ? hook.result.current.changeFirstProcessArrival(target, 'arrived')
        : hook.result.current.changeArrival(target, true))).toBe(true);
    });
    expect(hook.result.current.applyArrival(target).arrived).toBe(true);
    expect(hook.result.current.applyArrival(sibling)).toBe(sibling);
  });

  it('serializes arrival mutations while a first-process write is pending', async () => {
    let finish!: (value: { itemId: string; firstProcessState: 'arrived' }) => void;
    mocks.first.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const hook = setup();
    await act(async () => {
      const writing = hook.result.current.changeFirstProcessArrival(item, 'arrived');
      await hook.result.current.changeArrival(item, true);
      await hook.result.current.changeFirstProcessArrival(item, 'excluded');
      finish({ itemId: item.itemId, firstProcessState: 'arrived' });
      await writing;
    });
    expect(mocks.first).toHaveBeenCalledTimes(1);
    expect(mocks.arrival).not.toHaveBeenCalled();
  });
});
