import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';

import type { PlanningBoardWriteResult } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const items = ['a', 'b'].map((itemId) => ({ itemId, itemRevision: `${itemId}-0`, version: 0,
  fseiban: itemId, effectiveResourceCd: '305', alternateRank: null, specialDue: null, machineName: null } as unknown as GrindingPlanningBoardItem));
const board = (sourceRevision = 'board-0') => ({ isError: false, data: { items, sourceRevision } });
const failed = { isError: true };

function setup() {
  const requests: { reject: (error: unknown) => void }[] = [];
  const save = vi.fn(() => new Promise<PlanningBoardWriteResult>((_, reject) => requests.push({ reject })));
  const reads: ((result: unknown) => void)[] = [];
  const reread = vi.fn(() => new Promise<unknown>((resolve) => reads.push(resolve)));
  const refresh = vi.fn().mockResolvedValue(failed);
  const refreshLoad = vi.fn().mockResolvedValue(undefined);
  const onReread = vi.fn();
  const onError = vi.fn();
  const hook = renderHook(({ scope }: { scope: string }) => usePlanningBoardWriteQueue({ scope, items, order: ['a', 'b'], sourceRevision: 'board-0',
    refresh, reread, refreshLoad, onReread, onStart: vi.fn(), onSuccess: vi.fn(), onError }), { initialProps: { scope: 'site:grinding' } });
  const change = (id: string) => act(() => { hook.result.current.enqueue({ label: '順位', itemIds: [id], seibans: [id], apply: (display) => display, save }); });
  const block = async () => {
    change('a');
    await act(async () => requests[0]!.reject(new Error('offline')));
    expect(hook.result.current).toMatchObject({ blocked: true, pending: false });
  };
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const answer = (index: number, result: unknown) => act(async () => reads[index]!(result));
  return { ...hook, save, reread, reads, refresh, refreshLoad, onReread, onError, change, block, wait, answer };
}

describe('planning board automatic reread', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('unblocks after 2s on an unchanged board without resending the failed write', async () => {
    const h = setup();
    await h.block();
    expect(h.reread).not.toHaveBeenCalled();
    await h.wait(2000);
    expect(h.reread).toHaveBeenCalledTimes(1);
    await h.answer(0, board());
    expect(h.result.current.blocked).toBe(false);
    expect(h.onError).toHaveBeenCalledTimes(1);
    expect(h.refreshLoad).toHaveBeenCalledTimes(1);
    expect(h.onReread).toHaveBeenCalledTimes(1);
    h.change('b');
    expect(h.save).toHaveBeenCalledTimes(2);
  });

  it('stays blocked without pending while reading, and waits twice as long after each failure', async () => {
    const h = setup();
    await h.block();
    await h.wait(2000);
    expect(h.result.current).toMatchObject({ blocked: true, pending: false });
    await h.answer(0, failed);
    expect(h.result.current).toMatchObject({ blocked: true, pending: false });
    await h.wait(3999);
    expect(h.reread).toHaveBeenCalledTimes(1);
    await h.wait(1);
    expect(h.reread).toHaveBeenCalledTimes(2);
    expect(h.onReread).not.toHaveBeenCalled();
    await h.answer(1, failed);
    await h.wait(7999);
    expect(h.reread).toHaveBeenCalledTimes(2);
    await h.wait(1);
    expect(h.reread).toHaveBeenCalledTimes(3);
  });

  it('keeps trying when a reread fails at once', async () => {
    const h = setup();
    h.reread.mockResolvedValue(failed);
    await h.block();
    // React batches a start and an end that fall in the same task, so no render sees the read.
    vi.advanceTimersByTime(2000);
    await h.wait(0);
    expect(h.reread).toHaveBeenCalledTimes(1);
    await h.wait(4000);
    expect(h.reread).toHaveBeenCalledTimes(2);
    h.reread.mockResolvedValue(board());
    await h.wait(8000);
    expect(h.result.current.blocked).toBe(false);
  });

  it('reads again as soon as a read stuck on the dead line ends', async () => {
    const h = setup();
    await h.block();
    await h.wait(2000);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(h.reread).toHaveBeenCalledTimes(1);
    await h.answer(0, failed);
    expect(h.reread).toHaveBeenCalledTimes(2);
    await h.answer(1, board());
    expect(h.result.current.blocked).toBe(false);
  });

  it('rereads at once when the line comes back', async () => {
    const h = setup();
    await h.block();
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(h.reread).toHaveBeenCalledTimes(1);
  });

  it('lets a person reread replace a silent one and ignores the silent answer', async () => {
    const h = setup();
    await h.block();
    await h.wait(2000);
    const read = vi.fn().mockResolvedValue(board());
    await act(async () => { expect(await h.result.current.acceptRefreshedState(read)).toBe(true); });
    expect(read).toHaveBeenCalledTimes(1);
    expect(h.result.current.blocked).toBe(false);
    await h.answer(0, board('board-5'));
    expect(h.result.current.blocked).toBe(false);
    expect(h.onReread).not.toHaveBeenCalled();
    expect(h.refreshLoad).not.toHaveBeenCalled();
  });

  it('keeps the person reread failure blocked when the silent one is cut short', async () => {
    const h = setup();
    await h.block();
    await h.wait(2000);
    await act(async () => { expect(await h.result.current.acceptRefreshedState(async () => failed)).toBe(false); });
    expect(h.result.current).toMatchObject({ blocked: true, pending: false });
  });

  it('stops rereading after unmount and after the scope changes', async () => {
    const h = setup();
    await h.block();
    h.rerender({ scope: 'other' });
    await h.wait(60_000);
    expect(h.reread).not.toHaveBeenCalled();
    const g = setup();
    await g.block();
    g.unmount();
    await act(async () => { window.dispatchEvent(new Event('online')); });
    await g.wait(60_000);
    expect(g.reread).not.toHaveBeenCalled();
  });

  it('accepts a silent read that arrives after 30s but within 60s', async () => {
    const h = setup();
    await h.block();
    await h.wait(2000);
    await h.wait(40_000);
    expect(h.result.current.blocked).toBe(true);
    await h.answer(0, board());
    expect(h.result.current.blocked).toBe(false);
    expect(h.reread).toHaveBeenCalledTimes(1);
  });

  it('gives up a silent read after 60s', async () => {
    const h = setup();
    await h.block();
    await h.wait(2000);
    await h.wait(60_000);
    expect(h.result.current.blocked).toBe(true);
    await h.wait(4000);
    expect(h.reread).toHaveBeenCalledTimes(2);
  });
});
