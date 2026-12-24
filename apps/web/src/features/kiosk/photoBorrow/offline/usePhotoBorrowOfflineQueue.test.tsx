import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { setStoredPhotoBorrowOutboxRecords } from './photoBorrowOutboxPresence';
import { usePhotoBorrowOfflineQueue } from './usePhotoBorrowOfflineQueue';

const runner = vi.hoisted(() => ({ refresh: vi.fn(async () => []), subscribe: vi.fn() }));
vi.mock('./photoBorrowOutboxRunner', () => ({ photoBorrowOutboxRunner: runner }));

it('only reads and subscribes when enabled and partitions updates by status', () => {
  const off = vi.fn();
  runner.subscribe.mockReturnValue(off);
  const { result, rerender } = renderHook(usePhotoBorrowOfflineQueue, { initialProps: false });
  expect(runner.refresh).not.toHaveBeenCalled();
  expect(runner.subscribe).not.toHaveBeenCalled();
  rerender(true);
  expect(runner.refresh).toHaveBeenCalledOnce();
  const pending = { status: 'pending' };
  const check = { status: 'needs_check' };
  act(() => { runner.subscribe.mock.calls[0][0]([pending, check]); });
  expect(result.current).toEqual({ pending: [pending], needsCheck: [check] });
  act(() => setStoredPhotoBorrowOutboxRecords(true));
  rerender(false);
  expect(off).not.toHaveBeenCalled();
  expect(result.current).toEqual({ pending: [pending], needsCheck: [check] });
  act(() => setStoredPhotoBorrowOutboxRecords(false));
  expect(off).toHaveBeenCalledOnce();
  expect(result.current).toEqual({ pending: [], needsCheck: [] });
});
