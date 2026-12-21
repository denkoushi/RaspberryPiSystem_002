// @vitest-environment node
import { createHash, webcrypto } from 'node:crypto';
import { runInNewContext } from 'node:vm';

import { afterEach, describe, expect, it, vi } from 'vitest';

import workerSource from '../../../../public/kiosk-offline-sw.js?raw';
import mobileWorkerSource from '../../../../public/sw.js?raw';
import { isPlanningBoardPath } from '../../mobile-app-shell/registerMobileAppShell';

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
    location: { origin, href: origin + '/kiosk-offline-sw.js' },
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

const board = '/kiosk/production-schedule/planning-board';
const shell = 'kiosk-planning-board-shell-v1';
function terminal(local = true, clientHash = '') {
  const remove = vi.fn(async () => true);
  const entries = new Map<string, Response>();
  const key = (input: string | Request) => new URL(typeof input === 'string' ? input : input.url, origin).href;
  const cache = {
    match: async (input: Request | string) => entries.get(key(input))?.clone(),
    put: async (input: string, response: Response) => { entries.set(key(input), response); },
    keys: async () => [...entries.keys()].map(url => ({ url })),
    delete: async (input: Request) => entries.delete(key(input))
  };
  const open = vi.fn(async (_name: string) => cache);
  const state = { version: 'a', online: true, missing: '', windows: 1, client: board, installing: false, waiting: false };
  const html = () => new Response(`<head><script src="/assets/${state.version}.js"></script></head>`, { headers: { 'content-type': 'text/html' } });
  const fetch = vi.fn(async (input: Request | string) => {
    if (!state.online) throw new Error('offline');
    const path = new URL(key(input)).pathname;
    if (path === '/app-shell-manifest.json') return Response.json({
      'index.html': { file: 'assets/' + state.version + '.js', imports: ['base'] },
      base: { file: 'assets/base.js', css: ['assets/base.css'], dynamicImports: ['board'] },
      board: { file: 'assets/lazy-' + state.version + '.js', assets: ['assets/font.woff'], imports: ['base'] }
    });
    if (path === state.missing) return new Response('', { status: 503 });
    return path.startsWith('/assets/') ? new Response('network') : html();
  });
  function boot(source = workerSource) {
    const listeners: Record<string, (event: Partial<FetchEvent> & { clientId?: string; resultingClientId?: string }) => void> = {};
    const self = {
      location: { origin, href: origin + '/kiosk-offline-sw.js' + (local ? '?boardShell=1' + clientHash : '') }, skipWaiting: vi.fn(),
      registration: {
        get installing() { return state.installing ? {} : null; },
        get waiting() { return state.waiting ? {} : null; }
      },
      clients: {
        claim: vi.fn(),
        matchAll: async () => Array.from({ length: state.windows }, (_, index) => ({ id: String(index + 1) })),
        get: async () => ({ url: key(state.client) })
      },
      addEventListener(name: string, listener: typeof listeners[string]) { listeners[name] = listener; }
    };
    runInNewContext(source, { self, fetch, crypto: webcrypto, TextEncoder, caches: { open, delete: remove }, URL, Response, AbortSignal, setTimeout, clearTimeout });
    const pending: Promise<unknown>[] = [];
    const waitUntil = (task: Promise<unknown>) => { pending.push(task); };
    const flush = async () => { await Promise.all(pending.splice(0)); };
    const install = () => { listeners.install({ waitUntil }); return flush(); };
    const activate = () => { listeners.activate({ waitUntil }); return flush(); };
    const visit = (path: string, mode = 'navigate') => {
      let result: Promise<Response> | undefined;
      listeners.fetch({ clientId: '1', resultingClientId: '1', request: { url: key(path), mode, method: 'GET' }, waitUntil, respondWith: task => { result = task; } });
      if (!result) throw new Error('No response');
      return result;
    };
    return { visit, install, activate, flush, self };
  }
  return { ...boot(), remove, boot, entries, open, state, fetch, cache };
}

const hashQuery = '&clientHash=' + createHash('sha256').update('client-key-ssd').digest('hex').slice(0, 32);

it.each(['/kiosk', '/kiosk/'])('redirects offline %s to a working board shell', async root => {
  const t = terminal(true, hashQuery);
  await t.install();
  const query = '?clientKey=client-key-ssd&_appRef=1';
  expect((await t.visit(root + query)).status).toBe(200);
  t.state.online = false;
  const response = await t.visit(root + query);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(origin + board + query);
  t.state.client = response.headers.get('location')!;
  expect(await (await t.visit(t.state.client)).text()).toContain('kiosk-planning-board-offline');
  await t.flush();
  t.fetch.mockClear();
  expect((await t.visit('/assets/a.js', 'cors')).status).toBe(200);
  expect(t.fetch).not.toHaveBeenCalled();
});

it('requires a complete shell and removes only the idle update flag', async () => {
  const t = terminal(true, hashQuery);
  t.state.online = false;
  expect((await t.visit('/kiosk')).status).toBe(503);
  t.state.online = true;
  await t.install();
  t.state.online = false;
  const response = await t.visit('/kiosk?__raspi_kiosk_idle_update=1&_appRef=1');
  expect(response.headers.get('location')).toBe(origin + board + '?_appRef=1');
  t.entries.delete(origin + '/assets/a.js');
  expect((await t.visit('/kiosk')).status).toBe(503);
});

it.each(['/kiosk?clientKey=other', '/kiosk?clientKey=', '/kiosk?clientKey=client-key-ssd&clientKey=other',
  '/kiosk?__raspi_kiosk_web_release', '/kiosk?__raspi_web_runtime_recovery&__raspi_kiosk_idle_update',
  '/kiosk/borrow'])('keeps the offline page for %s', async path => {
  const t = terminal(true, hashQuery);
  await t.install();
  t.state.online = false;
  const response = await t.visit(path);
  expect(response.status).toBe(503);
  expect(await response.text()).toContain('圏外');
});

it.each([false, true])('never redirects without a registered hash (local=%s)', async local => {
  const t = terminal(local);
  await t.install();
  t.state.online = false;
  expect((await t.visit('/kiosk?clientKey=client-key-ssd')).status).toBe(503);
  expect((await t.visit('/kiosk')).status).toBe(503);
});

it('deletes the old shell and serves only the offline band on display-only terminals', async () => {
  const t = terminal(false);
  await t.install();
  await t.activate();
  expect(t.remove).toHaveBeenCalledWith('kiosk-planning-board-shell-v1');
  t.state.online = false;
  expect((await t.visit(board)).status).toBe(503);
  expect(() => t.visit('/assets/a.js', 'cors')).toThrow('No response');
  expect(t.open).not.toHaveBeenCalled();
});

it('commits only complete manifest trees on install, preserves the last shell on failure and keeps activate fast', async () => {
  const t = terminal();
  t.state.missing = '/assets/lazy-a.js';
  await t.install();
  expect(t.self.skipWaiting).toHaveBeenCalledTimes(1);
  expect(await t.cache.match('/index.html')).toBeUndefined();
  t.state.missing = '';
  await t.install();
  for (const file of ['a.js', 'base.css', 'base.js', 'lazy-a.js', 'font.woff']) expect(await t.cache.match('/assets/' + file)).toBeDefined();
  t.fetch.mockClear();
  await t.activate();
  // activate must only claim clients and never trigger network fetches that block other kiosk routes.
  expect(t.fetch).not.toHaveBeenCalled();
  t.state.version = 'b';
  t.state.missing = '/assets/lazy-b.js';
  await t.install();
  t.state.online = false;
  expect(await (await t.visit(board + '/')).text()).toContain('<head><meta name="kiosk-planning-board-offline" content="1"><script src="/assets/a.js">');
  await t.flush();
  t.entries.delete(origin + '/assets/a.js');
  expect((await t.visit(board)).status).toBe(503);
  expect(t.open.mock.calls.every(args => args[0] === shell)).toBe(true);
});

it.each(['__raspi_kiosk_web_release', '__raspi_web_runtime_recovery', '__raspi_kiosk_idle_update'])('refreshes via network for %s', async query => {
  const t = terminal();
  await t.install();
  t.state.windows = 2;
  t.state.version = 'b';
  const path = board + '?' + query + '=1';
  expect(await (await t.visit(path)).text()).toBe('<head><script src="/assets/b.js"></script></head>');
  await t.flush();
  expect(await t.cache.match('/assets/a.js')).toBeDefined();
  t.state.windows = 1;
  await t.visit(board);
  await t.flush();
  expect(await t.cache.match('/assets/a.js')).toBeUndefined();
  t.state.version = 'c';
  // Serving cached 'b' while background update commits 'c' must keep 'b' assets for the running tab.
  expect(await (await t.visit(board)).text()).toContain('/assets/b.js');
  await t.flush();
  expect(await t.cache.match('/assets/b.js')).toBeDefined();
  expect(await t.cache.match('/assets/c.js')).toBeDefined();
  t.state.online = false;
  const offlineRes = await t.visit(path);
  if (query === '__raspi_kiosk_idle_update') {
    expect(await offlineRes.text()).toContain('kiosk-planning-board-offline');
  } else {
    expect(offlineRes.status).toBe(503);
    expect(await offlineRes.text()).toContain('つながっていません');
  }
});

it('serves assets only to same-origin board clients and keeps other kiosk offline pages', async () => {
  const t = terminal();
  await t.install();
  t.fetch.mockClear();
  await t.visit('/assets/a.js', 'cors');
  expect(t.fetch).not.toHaveBeenCalled();
  for (const path of ['/kiosk', '/kiosk/borrow', '/kiosk/production-schedule', board + '-other', board + '/sub', 'https://other.test' + board]) {
    t.state.client = path;
    t.state.online = true;
    expect(await (await t.visit('/assets/a.js', 'cors')).text()).toBe('network');
    expect(t.fetch).toHaveBeenCalledOnce();
    t.fetch.mockClear();
    if (path.startsWith('/')) {
      t.state.online = false;
      expect((await t.visit(path)).status).toBe(503);
      t.fetch.mockClear();
    }
  }
});

it('ignores retained shell data after a network-only worker takes over and restarts', async () => {
  const t = terminal();
  await t.install();
  const previous = workerSource.slice(0, workerSource.indexOf('function directlyReferencedAssets')) + `
    self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
    self.addEventListener('fetch', event => event.respondWith(networkFirst(event.request)));`;
  await t.boot(previous).activate();
  t.state.online = false;
  expect((await t.boot(previous).visit(board)).status).toBe(503);
  expect(await t.cache.match('/index.html')).toBeDefined();
});

it('skips asset collection while another worker is installing/waiting or when network HTML differs from warmed build', async () => {
  const t = terminal();
  await t.install();
  t.state.version = 'b';
  t.state.installing = true;
  await t.visit(board + '?__raspi_kiosk_web_release=1');
  await t.flush();
  expect(await t.cache.match('/assets/a.js')).toBeDefined();
  t.state.installing = false;
  t.state.waiting = true;
  await t.visit(board);
  await t.flush();
  expect(await t.cache.match('/assets/a.js')).toBeDefined();
  t.state.waiting = false;

  // Simulate release switch between the navigation response (b) and /index.html fetch during warming (c).
  const baseFetch = t.fetch.getMockImplementation()!;
  t.fetch.mockImplementation(async (input: Request | string) => {
    const path = new URL(typeof input === 'string' ? input : input.url, origin).pathname;
    if (path === board) {
      t.state.version = 'c';
      return new Response('<head><script src="/assets/b.js"></script></head>', { headers: { 'content-type': 'text/html' } });
    }
    return baseFetch(input);
  });
  await t.visit(board + '?__raspi_kiosk_web_release=2');
  await t.flush();
  expect(await t.cache.match('/assets/b.js')).toBeDefined();
  expect(await t.cache.match('/assets/c.js')).toBeDefined();
});

it('keeps manifest asset validation in sync with sw.js and path matching in sync with app code', () => {
  const extract = (source: string) => {
    const sandbox: Record<string, unknown> = {
      self: { location: { origin, href: origin + '/kiosk-offline-sw.js' }, addEventListener: vi.fn() },
      URL, Response, setTimeout, clearTimeout
    };
    runInNewContext(`${source}\n;this.__exports = { directlyReferencedAssets, referencedAssets, isPlanningBoardPath: typeof isPlanningBoardPath === 'function' ? isPlanningBoardPath : null };`, sandbox);
    return sandbox.__exports as {
      directlyReferencedAssets: (html: string) => Set<string>;
      referencedAssets: (html: string, manifest: Record<string, unknown>) => Set<string>;
      isPlanningBoardPath: ((path: string) => boolean) | null;
    };
  };
  const kioskSw = extract(workerSource);
  const mobileSw = extract(mobileWorkerSource);
  const sampleHtml = '<head><link rel="stylesheet" href="/assets/app.css"><script src="/assets/main.js"></script></head>';
  const sampleManifest = {
    'index.html': { file: 'assets/main.js', css: ['assets/app.css'], imports: ['dep'] },
    dep: { file: 'assets/dep.js', assets: ['assets/font.woff2'], dynamicImports: ['lazy'] },
    lazy: { file: 'assets/lazy.js' }
  };
  expect([...kioskSw.directlyReferencedAssets(sampleHtml)]).toEqual([...mobileSw.directlyReferencedAssets(sampleHtml)]);
  expect([...kioskSw.referencedAssets(sampleHtml, sampleManifest)]).toEqual([...mobileSw.referencedAssets(sampleHtml, sampleManifest)]);
  expect(() => kioskSw.referencedAssets(sampleHtml, {})).toThrow();
  expect(() => mobileSw.referencedAssets(sampleHtml, {})).toThrow();
  expect(() => kioskSw.referencedAssets(sampleHtml, { 'index.html': { file: 'other/main.js' } })).toThrow();
  expect(() => mobileSw.referencedAssets(sampleHtml, { 'index.html': { file: 'other/main.js' } })).toThrow();

  const paths = [board, board + '/', board + '//', board + '/sub', board + '-other', '/kiosk/production-schedule', '/kiosk', '/kiosk/viewer'];
  expect(paths.map(p => kioskSw.isPlanningBoardPath!(p))).toEqual(paths.map(isPlanningBoardPath));
});
