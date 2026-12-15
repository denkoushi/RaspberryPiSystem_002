// @vitest-environment node
import { runInNewContext } from 'node:vm';

import { afterEach, describe, expect, it, vi } from 'vitest';

import workerSource from '../../../../public/kiosk-offline-sw.js?raw';

const origin = 'https://factory.test';
type FetchEvent = {
  request: { url: string; method: string; mode: string };
  waitUntil: (promise: Promise<unknown>) => void;
  respondWith: (promise: Promise<Response>) => void;
};

function setup(fetchImpl: (input: unknown) => Promise<Response>) {
  const listeners: Record<string, (event: FetchEvent) => void> = {};
  const fetchMock = vi.fn(fetchImpl);
  const self = {
    location: { origin },
    addEventListener: (name: string, listener: (event: FetchEvent) => void) => { listeners[name] = listener; },
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn() }
  };
  runInNewContext(workerSource, { self, fetch: fetchMock, URL, Response, setTimeout, clearTimeout });
  const navigate = (url: string, options: Partial<FetchEvent['request']> = {}) => {
    const respondWith = vi.fn<(promise: Promise<Response>) => void>();
    listeners.fetch({
      request: { url: new URL(url, origin).href, method: 'GET', mode: 'navigate', ...options },
      waitUntil: vi.fn(), respondWith
    });
    return respondWith;
  };
  return { self, listeners, fetchMock, navigate };
}

afterEach(() => vi.useRealTimers());

describe('kiosk offline Service Worker', () => {
  it('activates immediately and claims clients', async () => {
    const { self, listeners } = setup(async () => new Response('ok'));
    listeners.install({} as FetchEvent);
    expect(self.skipWaiting).toHaveBeenCalled();
    const waitUntil = vi.fn();
    listeners.activate({ waitUntil } as unknown as FetchEvent);
    expect(waitUntil).toHaveBeenCalled();
    expect(self.clients.claim).toHaveBeenCalled();
  });

  it.each([
    ['/kiosk', { mode: 'cors' }],
    ['/kiosk', { method: 'POST' }],
    ['https://other.test/kiosk', {}],
    ['/admin', {}],
    ['/kioskx', {}]
  ])('does not intercept %s %j', (url, options) => {
    const { navigate } = setup(async () => new Response('ok'));
    expect(navigate(url, options)).not.toHaveBeenCalled();
  });

  it.each(['/kiosk?clientKey=x', '/kiosk/borrow'])('returns the network response as-is for %s', async (url) => {
    const network = new Response('page', { status: 200 });
    const { navigate } = setup(async () => network);
    const respondWith = navigate(url);
    expect(await respondWith.mock.calls[0][0]).toBe(network);
  });

  it('passes an HTTP 503 page through unchanged', async () => {
    const network = new Response('<p>maintenance</p>', { status: 503, headers: { 'content-type': 'text/html' } });
    const { navigate } = setup(async () => network);
    const response = await navigate('/kiosk').mock.calls[0][0];
    expect(response).toBe(network);
  });

  it('returns the offline page when fetch rejects', async () => {
    const { navigate } = setup(async () => { throw new TypeError('network'); });
    const response = await navigate('/kiosk').mock.calls[0][0];
    const body = await response.text();
    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(body).toContain('圏外');
    expect(body).toContain('つながっていません');
    expect(body).not.toMatch(/<button|<input|<a /);
  });

  it('returns the offline page after 8 s of silence', async () => {
    vi.useFakeTimers();
    const { navigate } = setup(() => new Promise<Response>(() => {}));
    const pending = navigate('/kiosk').mock.calls[0][0];
    await vi.advanceTimersByTimeAsync(7_999);
    let settled = false;
    void pending.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).status).toBe(503);
  });
});

describe('offline page reload script', () => {
  async function pageScript() {
    const { navigate } = setup(async () => { throw new TypeError('network'); });
    const body = await (await navigate('/kiosk').mock.calls[0][0]).text();
    const start = body.indexOf('<script>') + '<script>'.length;
    return body.slice(start, body.lastIndexOf('</script>'));
  }
  async function run(results: Array<unknown>) {
    vi.useFakeTimers();
    const reload = vi.fn();
    const queue = [...results];
    const fetchMock = vi.fn(async () => {
      const next = queue.shift();
      if (next === 'fail') throw new TypeError('network');
      return { ok: true, json: async () => ({ isMaintenance: next }) };
    });
    const listeners: Record<string, () => void> = {};
    runInNewContext(await pageScript(), {
      fetch: fetchMock, AbortController, setTimeout, clearTimeout, setInterval, location: { reload },
      window: { addEventListener: (name: string, fn: () => void) => { listeners[name] = fn; } }
    });
    for (let i = 0; i < results.length; i += 1) await vi.advanceTimersByTimeAsync(5000);
    return { reload, fetchMock, listeners };
  }

  it('probes the deploy-status endpoint and reloads after 2 consecutive successes', async () => {
    const { reload, fetchMock } = await run([false, true]);
    expect(fetchMock.mock.calls[0]).toEqual(['/api/system/deploy-status', expect.objectContaining({ cache: 'no-store' })]);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('does not reload after a single success', async () => {
    expect((await run([false])).reload).not.toHaveBeenCalled();
  });

  it('resets the count on a failure in between', async () => {
    expect((await run([false, 'fail', true, 'fail', false])).reload).not.toHaveBeenCalled();
  });

  it('treats a non-boolean isMaintenance as a failure', async () => {
    expect((await run(['yes', 'yes', undefined])).reload).not.toHaveBeenCalled();
  });

  it('probes immediately on the online event', async () => {
    const { listeners, fetchMock } = await run([]);
    listeners.online();
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
