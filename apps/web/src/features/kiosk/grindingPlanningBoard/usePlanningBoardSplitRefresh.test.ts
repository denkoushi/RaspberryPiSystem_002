import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePlanningBoardSplitRefresh } from './usePlanningBoardSplitRefresh';

import type { GrindingPlanningBoardItem, GrindingPlanningBoardResponse } from '@raspi-system/shared-types';

const lot = (fseiban: string, plannedQuantity: number) => ({
  fseiban, plannedQuantity, originalResourceCd: '021', effectiveResourceCd: '021'
} as GrindingPlanningBoardItem);
const response = (...items: GrindingPlanningBoardItem[]) => ({
  isError: false, data: { items, resourceCategories: { '021': 'cutting' } } as GrindingPlanningBoardResponse
});
const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

describe('unit split refresh after registration or checking', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('starts at ten seconds and stops once every requested order has unit pieces', async () => {
    const refetch = vi.fn().mockResolvedValueOnce(response(lot('A', 1), lot('B', 3)))
      .mockResolvedValueOnce(response(lot('A', 1), lot('B', 1), lot('unrelated', 5)));
    const hook = renderHook(() => usePlanningBoardSplitRefresh('cutting', false, refetch));
    act(() => hook.result.current(['A', 'B']));
    await advance(9_999);
    expect(refetch).not.toHaveBeenCalled();
    await advance(1);
    expect(refetch).toHaveBeenCalledExactlyOnceWith({ cancelRefetch: true });
    await advance(30_000);
    expect(refetch).toHaveBeenCalledTimes(2);
    await advance(250_000);
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  it('tries at most six reads if the requested order is missing or never finishes', async () => {
    const refetch = vi.fn().mockResolvedValue(response(lot('A', 5)));
    const hook = renderHook(() => usePlanningBoardSplitRefresh('cutting', false, refetch));
    act(() => hook.result.current(['A', 'missing']));
    await advance(250_000);
    expect(refetch).toHaveBeenCalledTimes(6);
  });

  it('cancels the old polling window on a scope change', async () => {
    const refetch = vi.fn().mockResolvedValue(response(lot('A', 1)));
    const hook = renderHook(({ scope }) => usePlanningBoardSplitRefresh(scope, false, refetch), { initialProps: { scope: 'cutting' } });
    act(() => hook.result.current(['A']));
    hook.rerender({ scope: 'grinding' });
    await advance(250_000);
    expect(refetch).not.toHaveBeenCalled();
  });
});
