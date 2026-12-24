import { act, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG } from '../grindingPlanningBoard/offline/planningBoardOfflineConfig';

import { isKioskOffline } from './kioskConnectivityState';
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
  const { unmount } = render(<StrictMode><KioskConnectivityStatus hidden={false} /></StrictMode>);
  await advance(20_000);
  expect(screen.queryByRole('status')).toBeNull();

  disconnect();
  await advance(10_000);
  expect(screen.queryByRole('status')).toBeNull();
  await advance(90_000);
  expect(isKioskOffline()).toBe(true);
  expect(screen.getByRole('status')).toHaveTextContent('圏外つながっていません06:03 から');
  expect(document.documentElement.style.getPropertyValue('--mobile-top-band')).toBe('52px');

  connect();
  await advance(10_000);
  expect(isKioskOffline()).toBe(false);
  expect(screen.getByRole('status')).toHaveTextContent('復帰つながりました');
  await advance(3_000);
  expect(screen.queryByRole('status')).toBeNull();
  expect(document.documentElement.style.getPropertyValue('--mobile-top-band')).toBe('');

  disconnect();
  await advance(20_000);
  expect(screen.getByRole('status')).toHaveTextContent('06:05 から');
  expect(isKioskOffline()).toBe(true);
  unmount();
  expect(isKioskOffline()).toBe(false);
});

it('shows the band at once when the page opens without a network', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  disconnect();
  render(<KioskConnectivityStatus hidden={false} />);
  await advance(0);
  expect(screen.getByRole('status')).toHaveTextContent('圏外');
});

it('does not count a page from somewhere else as connected', async () => {
  mocks.get.mockResolvedValue({ data: '<html></html>' });
  render(<KioskConnectivityStatus hidden={false} />);
  await advance(15_000);
  expect(screen.getByRole('status')).toHaveTextContent('圏外');
});

it('stays silent and sends nothing on devices without the setting', async () => {
  mocks.enabled = false;
  disconnect();
  render(<KioskConnectivityStatus hidden={false} />);
  await advance(60_000);
  expect(screen.queryByRole('status')).toBeNull();
  expect(mocks.get).not.toHaveBeenCalled();
});

it('keeps the lost time while hidden on a screen with its own band', async () => {
  const view = render(<KioskConnectivityStatus hidden={false} />);
  await advance(5_000);
  disconnect();
  await advance(20_000);
  expect(screen.getByRole('status')).toHaveTextContent('06:03 から');
  view.rerender(<KioskConnectivityStatus hidden />);
  expect(screen.queryByRole('status')).toBeNull();
  expect(document.documentElement.style.getPropertyValue('--mobile-top-band')).toBe('');
  await advance(120_000);
  view.rerender(<KioskConnectivityStatus hidden={false} />);
  expect(screen.getByRole('status')).toHaveTextContent('06:03 から');
});

it.each([true, false])('allows offline photo input only for local operation (%s)', async local => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  disconnect();
  configs[0].localOperationEnabled = local;
  render(<KioskConnectivityStatus hidden={false} allowInteractionWhenLocalOperation />);
  await advance(0);
  expect(screen.queryByTestId('kiosk-input-lock') === null).toBe(local);
  configs[0].localOperationEnabled = false;
});

it('unlocks only while the reading route allows interaction, even with a hidden band', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  disconnect();
  const view = render(<KioskConnectivityStatus hidden />);
  await advance(0);
  expect(screen.getByTestId('kiosk-input-lock')).toBeInTheDocument();
  view.rerender(<KioskConnectivityStatus hidden allowInteraction />);
  expect(screen.queryByTestId('kiosk-input-lock')).toBeNull();
  view.rerender(<KioskConnectivityStatus hidden allowInteraction={false} />);
  expect(screen.getByTestId('kiosk-input-lock')).toBeInTheDocument();
});
