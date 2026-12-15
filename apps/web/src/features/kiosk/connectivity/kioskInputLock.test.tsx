import { act, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useSerialBarcodeStream } from '../../barcode-scan/useSerialBarcodeStream';
import { DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG } from '../grindingPlanningBoard/offline/planningBoardOfflineConfig';

import { KioskConnectivityStatus } from './KioskConnectivityStatus';
import { isKioskInputLocked } from './kioskInputLock';

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../../../api/client', () => ({ api: { get: mocks.get } }));
const config = { ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true };
vi.mock('../grindingPlanningBoard/offline/usePlanningBoardOfflineConfig', () => ({
  usePlanningBoardOfflineConfig: () => config
}));

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const connect = () => mocks.get.mockResolvedValue({ data: { isMaintenance: false } });
const disconnect = () => mocks.get.mockRejectedValue(new Error('Network Error'));

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-13T06:03:00+09:00') });
  mocks.get.mockReset();
  connect();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('locks while offline and unlocks once connected again', async () => {
  render(<KioskConnectivityStatus hidden={false} />);
  await advance(20_000);
  expect(isKioskInputLocked()).toBe(false);
  disconnect();
  await advance(100_000);
  expect(isKioskInputLocked()).toBe(true);
  connect();
  await advance(10_000);
  expect(isKioskInputLocked()).toBe(false);
});

it('covers every layer while locked, with the band on top unless the screen shows its own', async () => {
  disconnect();
  const view = render(<KioskConnectivityStatus hidden />);
  await advance(100_000);
  expect(isKioskInputLocked()).toBe(true);
  const cover = document.body.querySelector('[data-testid="kiosk-input-lock"]');
  expect(cover?.parentElement).toBe(document.body);
  expect(cover?.className).toContain('z-[2147483647]');
  expect(cover?.textContent).toBe('');
  view.rerender(<KioskConnectivityStatus hidden={false} />);
  expect(cover?.textContent).toContain('圏外');
  view.unmount();
  expect(document.body.querySelector('[data-testid="kiosk-input-lock"]')).toBeNull();
  expect(isKioskInputLocked()).toBe(false);
});

it('keeps key events from reaching other listeners while locked, and drops NFC and serial scans', async () => {
  disconnect();
  const view = render(<KioskConnectivityStatus hidden={false} />);
  await advance(100_000);
  const other = vi.fn();
  window.addEventListener('keydown', other, true);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', cancelable: true }));
  expect(other).not.toHaveBeenCalled();

  const sockets: Array<{ onmessage?: (message: MessageEvent) => void; close: () => void }> = [];
  vi.stubGlobal('WebSocket', vi.fn().mockImplementation(function () { const s = { close: vi.fn() }; sockets.push(s); return s; }));
  const onScan = vi.fn();
  renderHook(() => useSerialBarcodeStream(true, onScan, 'ws://test.local/stream'));
  await advance(0);
  const message = { data: JSON.stringify({ type: 'barcodeScan', text: 'ABC', eventId: 1 }) } as MessageEvent;
  sockets[0]?.onmessage?.(message);
  expect(onScan).not.toHaveBeenCalled();

  view.unmount();
  // A reconnect replays recent scans; the one dropped while locked must not arrive now.
  sockets[0]?.onmessage?.(message);
  expect(onScan).not.toHaveBeenCalled();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
  expect(other).toHaveBeenCalledTimes(1);
  window.removeEventListener('keydown', other, true);
});
