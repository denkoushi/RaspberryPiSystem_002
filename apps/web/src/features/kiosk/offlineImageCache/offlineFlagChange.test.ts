import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { usePlanningBoardOfflineConfig } from '../grindingPlanningBoard/offline/usePlanningBoardOfflineConfig';
import { writeCached } from '../offline/offlineFlagCache';

import { clearKioskImageLocalCache } from './kioskImageIndexedDb';

vi.mock('../../../api/client', () => ({
  getResolvedClientKey: () => 'terminal',
  getMobilePlacementClientCapabilities: async () => ({ planningBoardOfflineEnabled: false })
}));
vi.mock('../offlineShell/registerKioskOfflineShell', () => ({ syncKioskOfflineShell: vi.fn() }));
vi.mock('./kioskImageIndexedDb', () => ({ clearKioskImageLocalCache: vi.fn() }));

afterEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

it.each([true, false])('clears only on transition to off (previously enabled=%s)', async enabled => {
  writeCached('terminal', enabled);
  const hook = renderHook(usePlanningBoardOfflineConfig);
  await act(async () => {});
  expect(hook.result.current.enabled).toBe(false);
  expect(clearKioskImageLocalCache).toHaveBeenCalledTimes(enabled ? 1 : 0);
  hook.unmount();
});
