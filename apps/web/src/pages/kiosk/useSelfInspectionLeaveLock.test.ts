import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSelfInspectionLeaveLock } from './useSelfInspectionLeaveLock';

describe('自主検査の離脱ロック', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('opens at five seconds and starts a fresh lock for the next save', () => {
    const hook = renderHook(useSelfInspectionLeaveLock, { initialProps: true });
    act(() => { vi.advanceTimersByTime(4999); });
    expect(hook.result.current).toBe(true);
    act(() => { vi.advanceTimersByTime(1); });
    expect(hook.result.current).toBe(false);
    hook.rerender(false);
    hook.rerender(true);
    expect(hook.result.current).toBe(true);
  });

  it('cancels the old deadline on completion and cleans up on unmount', () => {
    const hook = renderHook(useSelfInspectionLeaveLock, { initialProps: true });
    act(() => { vi.advanceTimersByTime(4000); });
    hook.rerender(false);
    expect(hook.result.current).toBe(false);
    hook.rerender(true);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(hook.result.current).toBe(true);
    hook.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
