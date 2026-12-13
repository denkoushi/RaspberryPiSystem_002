import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const httpMock = vi.hoisted(() => ({ headers: {} as Record<string, string>, key: 'k1' }));
vi.mock('../../api/http', () => ({
  api: { defaults: { headers: { common: httpMock.headers } } },
  apiBase: '/api',
  getResolvedClientKey: () => httpMock.key
}));

import { UI_TELEMETRY_BUFFER_LIMIT, UI_TELEMETRY_FLUSH_INTERVAL_MS, createUiTelemetry, sanitizeScreen, sendUiTelemetryBatch } from '../ui-telemetry';

describe('sanitizeScreen', () => {
  it('drops query string and fragment and limits length', () => {
    expect(sanitizeScreen('/kiosk/tools?token=abc#x')).toBe('/kiosk/tools');
    expect(sanitizeScreen('/a#b')).toBe('/a');
    expect(sanitizeScreen('?only=query')).toBe('/');
    expect(sanitizeScreen('/' + 'a'.repeat(300))).toHaveLength(120);
  });

  it('normalizes numeric, UUID, and alphanumeric ID segments to :id', () => {
    expect(sanitizeScreen('/kiosk/mobile-placement/schedule-seibans/AB123456')).toBe(
      '/kiosk/mobile-placement/schedule-seibans/:id'
    );
    expect(sanitizeScreen('/admin/work-sessions/550e8400-e29b-41d4-a716-446655440000/detail')).toBe(
      '/admin/work-sessions/:id/detail'
    );
    expect(sanitizeScreen('/admin/items/42')).toBe('/admin/items/:id');
  });
});

describe('createUiTelemetry', () => {
  const send = vi.fn<(events: unknown[]) => Promise<unknown>>();
  let telemetry: ReturnType<typeof createUiTelemetry>;

  beforeEach(() => {
    vi.useFakeTimers();
    send.mockReset();
    send.mockResolvedValue(undefined);
    telemetry = createUiTelemetry({ send, now: () => 1000 });
  });
  afterEach(() => {
    telemetry.stop();
    vi.useRealTimers();
  });

  it('batches events and sends them on the interval', async () => {
    telemetry.trackPageView('/admin?x=1');
    telemetry.trackUiAction({ screen: '/admin', action: 'save', meta: { n: 1, nested: { a: 1 } as never } });
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(UI_TELEMETRY_FLUSH_INTERVAL_MS);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toEqual([
      { type: 'page_view', screen: '/admin', ts: 1000 },
      { type: 'ui_action', screen: '/admin', action: 'save', ts: 1000, meta: { n: 1 } }
    ]);
  });

  it('flushes when the buffer limit is reached', () => {
    for (let i = 0; i < UI_TELEMETRY_BUFFER_LIMIT; i += 1) telemetry.trackPageView(`/p${i}`);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toHaveLength(UI_TELEMETRY_BUFFER_LIMIT);
  });

  it('flushes on visibilitychange hidden and pagehide', async () => {
    telemetry.trackPageView('/a');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(send).not.toHaveBeenCalled();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);
    telemetry.trackPageView('/b');
    window.dispatchEvent(new Event('pagehide'));
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('drops events silently when sending fails, without retrying', async () => {
    send.mockRejectedValue(new Error('network'));
    telemetry.trackPageView('/a');
    telemetry.flush();
    await vi.advanceTimersByTimeAsync(UI_TELEMETRY_FLUSH_INTERVAL_MS * 3);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('survives a synchronously throwing sender', () => {
    send.mockImplementation(() => { throw new Error('boom'); });
    telemetry.trackPageView('/a');
    expect(() => telemetry.flush()).not.toThrow();
  });

  it('does nothing when disabled', async () => {
    const disabled = createUiTelemetry({ send, enabled: false });
    disabled.trackPageView('/a');
    disabled.flush();
    await vi.advanceTimersByTimeAsync(UI_TELEMETRY_FLUSH_INTERVAL_MS);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('sendUiTelemetryBatch', () => {
  const fetchMock = vi.fn();
  const events = [{ type: 'page_view' as const, screen: '/a', ts: 1 }];
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    delete httpMock.headers['Authorization'];
    httpMock.key = 'k1';
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('posts with raw fetch, keepalive and auth headers', async () => {
    httpMock.headers['Authorization'] = 'Bearer t';
    await sendUiTelemetryBatch(events);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/telemetry/ui-events');
    expect(init).toMatchObject({ method: 'POST', keepalive: true, headers: { Authorization: 'Bearer t', 'x-client-key': 'k1' } });
  });

  it('skips sending without any credentials', async () => {
    httpMock.key = '';
    await sendUiTelemetryBatch(events);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('trims oversized batches under 60 KiB', async () => {
    const big = Array.from({ length: 50 }, (_, i) => ({ type: 'ui_action' as const, screen: '/a', ts: i, meta: { a: 'x'.repeat(120), b: 'y'.repeat(120) } }));
    const huge = big.map((e) => ({ ...e, meta: { ...e.meta, c: 'z'.repeat(120) } }));
    await sendUiTelemetryBatch(huge);
    expect(String(fetchMock.mock.calls[0][1].body).length).toBeLessThanOrEqual(60 * 1024);
  });

  it('swallows network errors', async () => {
    fetchMock.mockRejectedValue(new Error('net'));
    await expect(sendUiTelemetryBatch(events)).resolves.toBeUndefined();
  });
});
