import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { toolsQueryKeys } from '../../../../api/queryKeys/tools';
import { setKioskOffline } from '../../connectivity/kioskConnectivityState';
import { writeLocalOperationCached } from '../../grindingPlanningBoard/offline/offlineFlagCache';
import { usePlanningBoardOfflineConfig } from '../../grindingPlanningBoard/offline/usePlanningBoardOfflineConfig';

import { hasStoredPhotoBorrowOutboxRecords, setStoredPhotoBorrowOutboxRecords } from './photoBorrowOutboxPresence';
import { usePhotoBorrowOutboxReplay } from './usePhotoBorrowOutboxReplay';

const runner = vi.hoisted(() => ({ flush: vi.fn(async () => {}), onSent: vi.fn() }));
const client = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));
const capabilities = vi.hoisted(() => vi.fn());
vi.mock('./photoBorrowOutboxRunner', () => ({ photoBorrowOutboxRunner: runner }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => client }));
vi.mock('../../../../api/client', () => ({
  getResolvedClientKey: () => 'terminal', getMobilePlacementClientCapabilities: capabilities
}));
vi.mock('../../offlineImageCache/kioskImageIndexedDb', () => ({ clearKioskImageLocalCache: vi.fn() }));
vi.mock('../../offlineShell/registerKioskOfflineShell', () => ({ syncKioskOfflineShell: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});
afterEach(() => {
  setKioskOffline(false);
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
});

it('only replays on enabled terminals and tears down on unmount', async () => {
  writeLocalOperationCached('terminal', true);
  capabilities.mockResolvedValue({ planningBoardOfflineEnabled: false, localOperationEnabled: true });
  const off = vi.fn();
  runner.onSent.mockReturnValue(off);
  const { unmount } = renderHook(usePhotoBorrowOutboxReplay);
  await act(async () => {});
  expect(runner.flush).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(30000);
  expect(runner.flush).toHaveBeenCalledTimes(2);
  window.dispatchEvent(new Event('online'));
  expect(runner.flush).toHaveBeenCalledTimes(3);
  runner.onSent.mock.calls[0][0]();
  expect(client.invalidateQueries).toHaveBeenCalledWith({ queryKey: toolsQueryKeys.loansAll });
  unmount();
  expect(off).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(30000);
  window.dispatchEvent(new Event('online'));
  expect(runner.flush).toHaveBeenCalledTimes(3);
});

it('never subscribes or starts replay when disabled', async () => {
  writeLocalOperationCached('terminal', false);
  const interval = vi.spyOn(window, 'setInterval');
  capabilities.mockResolvedValue({ planningBoardOfflineEnabled: true, localOperationEnabled: false });
  renderHook(usePhotoBorrowOutboxReplay);
  await act(async () => {});
  expect(hasStoredPhotoBorrowOutboxRecords()).toBe(false);
  expect(interval).not.toHaveBeenCalled();
  vi.advanceTimersByTime(60000);
  window.dispatchEvent(new Event('online'));
  expect(runner.flush).not.toHaveBeenCalled();
  expect(runner.onSent).not.toHaveBeenCalled();
});

it('attempts one final flush across config consumers on transition to disabled', async () => {
  setStoredPhotoBorrowOutboxRecords(true);
  writeLocalOperationCached('terminal', true);
  capabilities.mockResolvedValue({ planningBoardOfflineEnabled: true, localOperationEnabled: false });
  renderHook(usePlanningBoardOfflineConfig);
  renderHook(usePlanningBoardOfflineConfig);
  await act(async () => {});
  expect(runner.flush).toHaveBeenCalledOnce();
});

it('flushes immediately on upstream recovery and keeps replay active until disabled records clear', async () => {
  writeLocalOperationCached('terminal', true);
  const interval = vi.spyOn(window, 'setInterval');
  const clear = vi.spyOn(window, 'clearInterval');
  setStoredPhotoBorrowOutboxRecords(true);
  setKioskOffline(true);
  capabilities.mockResolvedValue({ planningBoardOfflineEnabled: true, localOperationEnabled: false });
  const off = vi.fn();
  runner.onSent.mockReturnValue(off);
  renderHook(usePhotoBorrowOutboxReplay);
  await act(async () => {});
  expect(off).not.toHaveBeenCalled();
  runner.flush.mockClear();
  setKioskOffline(false);
  expect(runner.flush).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(30000);
  expect(runner.flush).toHaveBeenCalledTimes(2);
  act(() => setStoredPhotoBorrowOutboxRecords(false));
  expect(off).toHaveBeenCalledOnce();
  expect(interval).toHaveBeenCalledWith(expect.any(Function), 30_000);
  expect(clear).toHaveBeenCalledWith(interval.mock.results[0].value);
  setKioskOffline(true);
  setKioskOffline(false);
  window.dispatchEvent(new Event('online'));
  vi.advanceTimersByTime(30000);
  expect(runner.flush).toHaveBeenCalledTimes(2);
});
