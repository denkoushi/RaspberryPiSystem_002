import { act, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG } from '../grindingPlanningBoard/offline/planningBoardOfflineConfig';

import { KioskConnectivityStatus } from './KioskConnectivityStatus';

const mocks = vi.hoisted(() => ({ get: vi.fn(), enabled: true }));
vi.mock('../../../api/client', () => ({ api: { get: mocks.get } }));
const configs = [true, false].map((enabled) => ({ ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled }));
vi.mock('../grindingPlanningBoard/offline/usePlanningBoardOfflineConfig', () => ({
  usePlanningBoardOfflineConfig: () => configs[mocks.enabled ? 0 : 1]
}));

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const connect = () => mocks.get.mockResolvedValue({ data: { isMaintenance: false } });
const disconnect = () => mocks.get.mockRejectedValue(new Error('Network Error'));

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-13T06:03:00+09:00') });
  mocks.enabled = true;
  mocks.get.mockReset();
  connect();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('shows when the connection was lost, then the recovery, then nothing', async () => {
  render(<StrictMode><KioskConnectivityStatus /></StrictMode>);
  await advance(20_000);
  expect(screen.queryByRole('status')).toBeNull();

  disconnect();
  await advance(10_000);
  expect(screen.queryByRole('status')).toBeNull();
  await advance(90_000);
  expect(screen.getByRole('status')).toHaveTextContent('圏外つながっていません06:03 から');

  connect();
  await advance(10_000);
  expect(screen.getByRole('status')).toHaveTextContent('復帰つながりました');
  await advance(3_000);
  expect(screen.queryByRole('status')).toBeNull();

  disconnect();
  await advance(20_000);
  expect(screen.getByRole('status')).toHaveTextContent('06:05 から');
});

it('shows the band at once when the page opens without a network', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  disconnect();
  render(<KioskConnectivityStatus />);
  await advance(0);
  expect(screen.getByRole('status')).toHaveTextContent('圏外');
});

it('does not count a page from somewhere else as connected', async () => {
  mocks.get.mockResolvedValue({ data: '<html></html>' });
  render(<KioskConnectivityStatus />);
  await advance(15_000);
  expect(screen.getByRole('status')).toHaveTextContent('圏外');
});

it('stays silent and sends nothing on devices without the setting', async () => {
  mocks.enabled = false;
  disconnect();
  render(<KioskConnectivityStatus />);
  await advance(60_000);
  expect(screen.queryByRole('status')).toBeNull();
  expect(mocks.get).not.toHaveBeenCalled();
});
