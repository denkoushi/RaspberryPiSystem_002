import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { clearPlanningBoardLocalSnapshots } from '../grindingPlanningBoard/offline/planningBoardSnapshotStore';
import { usePlanningBoardOfflineConfig } from '../grindingPlanningBoard/offline/usePlanningBoardOfflineConfig';
import { readLocalOperationCached, readLocalOperationCleanupPending, writeLocalOperationCached } from '../offline/offlineFlagCache';
import { syncKioskOfflineShell } from '../offlineShell/registerKioskOfflineShell';
import { setStoredPhotoBorrowOutboxRecords } from '../photoBorrow/offline/photoBorrowOutboxPresence';
import { photoBorrowOutboxRunner } from '../photoBorrow/offline/photoBorrowOutboxRunner';

import { clearKioskImageLocalCache } from './kioskImageIndexedDb';

const capabilities = vi.hoisted(() => vi.fn());
vi.mock('../grindingPlanningBoard/offline/planningBoardSnapshotStore', () => ({ clearPlanningBoardLocalSnapshots: vi.fn(async () => true) }));
vi.mock('../photoBorrow/offline/photoBorrowOutboxRunner', () => ({ photoBorrowOutboxRunner: { flush: vi.fn(async () => {}) } }));
vi.mock('../../../api/client', () => ({
  getResolvedClientKey: () => 'terminal',
  getMobilePlacementClientCapabilities: capabilities
}));
vi.mock('../offlineShell/registerKioskOfflineShell', () => ({ syncKioskOfflineShell: vi.fn() }));
vi.mock('./kioskImageIndexedDb', () => ({ clearKioskImageLocalCache: vi.fn(async () => true) }));

afterEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

it.each([true, false, undefined])('cleans display-only terminals once (previous local setting=%s)', async previous => {
  if (previous !== undefined) writeLocalOperationCached('terminal', previous);
  capabilities.mockResolvedValue({ planningBoardOfflineEnabled: true, localOperationEnabled: false });
  const hook = renderHook(usePlanningBoardOfflineConfig);
  const other = renderHook(usePlanningBoardOfflineConfig);
  await act(async () => {});
  expect(capabilities).toHaveBeenCalledTimes(1);
  expect(other.result.current).toEqual(hook.result.current);
  expect(photoBorrowOutboxRunner.flush).not.toHaveBeenCalled();
  expect(hook.result.current).toMatchObject({ enabled: true, localOperationEnabled: false });
  expect(syncKioskOfflineShell).toHaveBeenCalledExactlyOnceWith({ force: true });
  for (const cleanup of [clearKioskImageLocalCache, clearPlanningBoardLocalSnapshots]) {
    expect(cleanup).toHaveBeenCalledTimes(previous === false ? 0 : 1);
  }
});

it('enables connectivity and storage with local operation alone, including on restart', async () => {
  capabilities.mockResolvedValue({ planningBoardOfflineEnabled: false, localOperationEnabled: true });
  const hook = renderHook(usePlanningBoardOfflineConfig);
  await act(async () => {});
  expect(hook.result.current).toMatchObject({ enabled: true, localOperationEnabled: true });
  capabilities.mockRejectedValue(new Error('offline'));
  const next = renderHook(usePlanningBoardOfflineConfig);
  expect(next.result.current).toMatchObject({ enabled: true, localOperationEnabled: true });
  expect(clearPlanningBoardLocalSnapshots).not.toHaveBeenCalled();
});

it('replays existing records during migration', async () => {
  setStoredPhotoBorrowOutboxRecords(true);
  capabilities.mockResolvedValue({ localOperationEnabled: false });
  renderHook(usePlanningBoardOfflineConfig);
  await act(async () => {});
  expect(photoBorrowOutboxRunner.flush).toHaveBeenCalledTimes(1);
});

it.each([clearPlanningBoardLocalSnapshots, clearKioskImageLocalCache])('retries a failed deletion on restart (%#)', async clear => {
  vi.mocked(clear).mockResolvedValueOnce(false);
  capabilities.mockResolvedValue({ localOperationEnabled: false });
  const hook = renderHook(usePlanningBoardOfflineConfig);
  await act(async () => {});
  expect(readLocalOperationCleanupPending('terminal')).toBe(true);
  expect(localStorage.getItem('kiosk.local-operation.enabled:terminal')).toBe('false');
  hook.unmount();
  renderHook(usePlanningBoardOfflineConfig);
  await act(async () => {});
  expect(clear).toHaveBeenCalledTimes(2);
  expect(readLocalOperationCleanupPending('terminal')).toBe(false);
});

it('preserves cached local operation with an older API and shares subsequent updates', async () => {
  writeLocalOperationCached('terminal', true);
  capabilities.mockResolvedValueOnce({ planningBoardOfflineEnabled: false })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ localOperationEnabled: false });
  const first = renderHook(usePlanningBoardOfflineConfig);
  await act(async () => {});
  expect(first.result.current.localOperationEnabled).toBe(true);
  expect(readLocalOperationCached('terminal')).toBe(true);
  const second = renderHook(usePlanningBoardOfflineConfig);
  await act(async () => {});
  expect(second.result.current).toEqual(first.result.current);
  expect(second.result.current.localOperationEnabled).toBe(true);
  renderHook(usePlanningBoardOfflineConfig);
  await act(async () => {});
  expect(first.result.current.localOperationEnabled).toBe(false);
  expect(second.result.current).toEqual(first.result.current);
});

it('ignores a late opt-out from an earlier subscription generation', async () => {
  let finish!: () => void;
  capabilities.mockReturnValueOnce(new Promise(resolve => {
    finish = () => resolve({ localOperationEnabled: false });
  })).mockResolvedValueOnce({ localOperationEnabled: true });
  renderHook(usePlanningBoardOfflineConfig).unmount();
  const first = renderHook(usePlanningBoardOfflineConfig);
  const second = renderHook(usePlanningBoardOfflineConfig);
  await act(async () => {});
  await act(async () => finish());
  expect(capabilities).toHaveBeenCalledTimes(2);
  expect(first.result.current.localOperationEnabled).toBe(true);
  expect(second.result.current).toEqual(first.result.current);
  expect(readLocalOperationCached('terminal')).toBe(true);
  expect(clearPlanningBoardLocalSnapshots).not.toHaveBeenCalled();
});

it('keeps a newer cleanup pending when an older deletion finishes after re-enabling', async () => {
  let finish!: () => void;
  vi.mocked(clearKioskImageLocalCache)
    .mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(true); }))
    .mockResolvedValueOnce(false);
  capabilities.mockResolvedValueOnce({ localOperationEnabled: false })
    .mockResolvedValueOnce({ localOperationEnabled: true })
    .mockResolvedValueOnce({ localOperationEnabled: false });
  renderHook(usePlanningBoardOfflineConfig);
  await act(async () => {});
  expect(readLocalOperationCleanupPending('terminal')).toBe(true);
  renderHook(usePlanningBoardOfflineConfig);
  await act(async () => {});
  expect(readLocalOperationCleanupPending('terminal')).toBe(false);
  renderHook(usePlanningBoardOfflineConfig);
  await act(async () => {});
  await act(async () => finish());
  expect(readLocalOperationCleanupPending('terminal')).toBe(true);
});
