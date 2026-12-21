// Only the planning board has a cached shell. Other kiosk navigations stay network-first.
const NAVIGATION_TIMEOUT_MS = 8_000;

const OFFLINE_HTML = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
html,body{margin:0;height:100%;background:#1e293b;font-family:sans-serif}
.band{height:52px;display:flex;align-items:center;gap:24px;padding:0 24px;font-weight:700;font-size:26px;background:#fbbf24;color:#1c1300;box-sizing:border-box}
.lost{font-size:28px;letter-spacing:0.05em}
.since{margin-left:auto}
</style></head><body>
<div class="band" role="status"><span class="lost">圏外</span><span>つながっていません</span><span class="since"><span id="since">--:--</span> から</span></div>
<script>
(function () {
  // Same as the app band: the time this terminal found Pi5 unreachable.
  try {
    document.getElementById('since').textContent = new Intl.DateTimeFormat('ja-JP', {
      timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).format(Date.now());
  } catch (e) {}
  var inFlight = false;
  var successes = 0;
  function probe() {
    if (inFlight) return;
    inFlight = true;
    var done = false;
    var finish = function (ok) {
      if (done) return;
      done = true;
      inFlight = false;
      successes = ok ? successes + 1 : 0;
      if (successes >= 2) { try { location.reload(); } catch (e) {} }
    };
    try {
      var controller = new AbortController();
      var timer = setTimeout(function () { try { controller.abort(); } catch (e) {} finish(false); }, 3000);
      fetch('/api/system/deploy-status', { cache: 'no-store', signal: controller.signal })
        .then(function (response) {
          if (!response.ok) return false;
          return response.json().then(function (body) { return !!body && typeof body.isMaintenance === 'boolean'; });
        })
        .catch(function () { return false; })
        .then(function (ok) { clearTimeout(timer); finish(ok); });
    } catch (e) {
      finish(false);
    }
  }
  try {
    setInterval(probe, 5000);
    window.addEventListener('online', probe);
  } catch (e) {}
})();
</script></body></html>`;

const offlineResponse = () => new Response(OFFLINE_HTML, {
  status: 503,
  headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
});

const isKioskPath = (pathname) => pathname === '/kiosk' || pathname.startsWith('/kiosk/');

async function networkFirst(request, fallback = offlineResponse) {
  let timer;
  try {
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), NAVIGATION_TIMEOUT_MS); });
    const response = await Promise.race([fetch(request), timeout]);
    return response || fallback();
  } catch {
    return fallback();
  } finally {
    clearTimeout(timer);
  }
}

function directlyReferencedAssets(html) {
  const urls = new Set();
  for (const tag of html.matchAll(/<(?:script|link)\b[^>]*>/gi)) {
    const value = tag[0].match(/\b(?:src|href)\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!value) continue;
    const url = new URL(value, self.location.origin);
    if (url.origin === self.location.origin && url.pathname.startsWith('/assets/')) urls.add(url.href);
  }
  return urls;
}

function referencedAssets(html, manifest) {
  const urls = directlyReferencedAssets(html);
  const entry = manifest['index.html'];
  if (!entry || !urls.has(new URL(entry.file, self.location.origin).href)) {
    throw new Error('HTML/build manifest mismatch');
  }
  const visited = new Set();
  function visit(key) {
    if (visited.has(key)) return;
    visited.add(key);
    const chunk = manifest[key];
    if (!chunk) throw new Error('Missing app shell chunk');
    for (const file of [chunk.file, ...(chunk.css || []), ...(chunk.assets || [])]) {
      const url = new URL(file, self.location.origin);
      if (url.origin !== self.location.origin || !url.pathname.startsWith('/assets/')) {
        throw new Error('Invalid app shell asset');
      }
      urls.add(url.href);
    }
    for (const dependency of [...(chunk.imports || []), ...(chunk.dynamicImports || [])]) visit(dependency);
  }
  visit('index.html');
  return urls;
}

const scriptParams = new URL(self.location.href).searchParams;
const BOARD_SHELL_ENABLED = scriptParams.get('boardShell') === '1';
const BOARD_CLIENT_HASH = scriptParams.get('clientHash');
const SHELL = 'kiosk-planning-board-shell-v1';
const INDEX = '/index.html';
const DIRECT = 'x-planning-board-assets';
const BOARD_PATH = '/kiosk/production-schedule/planning-board';
const isPlanningBoardPath = (path) => path === BOARD_PATH || path === BOARD_PATH + '/';
const isHtml = (response) => response.status === 200 && response.headers.get('content-type')?.includes('text/html');

async function updateShell(collectForClientId, servedHtml) {
  const cache = await caches.open(SHELL);
  const load = (url) => fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(30000) });
  const [index, manifest] = await Promise.all([load(INDEX), load('/app-shell-manifest.json')]);
  if (!isHtml(index) || index.redirected || !manifest.ok || manifest.redirected) return;
  const html = await index.text();
  const urls = referencedAssets(html, await manifest.json());
  const queue = urls.values();
  const results = await Promise.allSettled(Array.from({ length: 6 }, async () => {
    for (const url of queue) {
      if (await cache.match(url)) continue;
      const asset = await load(url);
      if (asset.status !== 200 || asset.redirected ||
          (isHtml(asset) && !new URL(url).pathname.endsWith('.html'))) throw new Error('Missing shell asset');
      await cache.put(url, asset);
    }
  }));
  if (results.some(result => result.status === 'rejected')) return;
  // Commit the direct dependencies and HTML together, even if a cache write fails.
  await cache.put(INDEX, new Response(html, { headers: {
    'content-type': 'text/html; charset=utf-8', [DIRECT]: JSON.stringify([...directlyReferencedAssets(html)])
  } }));
  // Only delete older assets when this single window is already running the committed HTML
  // and no installing/waiting worker is concurrently populating the same cache.
  if (!collectForClientId || typeof servedHtml !== 'string' || servedHtml !== html) return;
  if (self.registration?.installing || self.registration?.waiting) return;
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (windows.some((client) => client?.id !== collectForClientId)) return;
  if (self.registration?.installing || self.registration?.waiting) return;
  const committedIndex = await cache.match(INDEX);
  if (!committedIndex || await committedIndex.text() !== html) return;
  for (const request of await cache.keys()) {
    if (new URL(request.url).pathname.startsWith('/assets/') && !urls.has(request.url)) await cache.delete(request);
  }
}

let warming;
function warmPlanningBoardShell(collectForClientId, servedHtml) {
  if (typeof caches === 'undefined') return Promise.resolve();
  return warming ??= updateShell(collectForClientId, servedHtml).catch(() => {}).finally(() => { warming = undefined; });
}

async function cachedShell() {
  try {
    const cache = await caches.open(SHELL);
    const index = await cache.match(INDEX);
    const direct = index && JSON.parse(index.headers.get(DIRECT));
    if (!direct?.length) return null;
    for (const url of direct) if (!await cache.match(url)) return null;
    const rawHtml = await index.text();
    const html = rawHtml.replace(/<head\b[^>]*>/i, '$&<meta name="kiosk-planning-board-offline" content="1">');
    return {
      rawHtml,
      response: new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
    };
  } catch { return null; }
}

const requiresNetwork = (url) => ['__raspi_kiosk_web_release', '__raspi_web_runtime_recovery']
  .some(key => url.searchParams.has(key));

function kioskRootNavigation(request, url) {
  return networkFirst(request, async () => {
    if (requiresNetwork(url) || !/^[a-f0-9]{32}$/.test(BOARD_CLIENT_HASH)) return offlineResponse();
    const keys = url.searchParams.getAll('clientKey');
    if (keys.length) {
      const key = keys[0].trim();
      if (!key || keys.length !== 1) return offlineResponse();
      try {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
        const hash = Array.from(new Uint8Array(digest, 0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
        if (hash !== BOARD_CLIENT_HASH) return offlineResponse();
      } catch { return offlineResponse(); }
    }
    if (!await cachedShell()) return offlineResponse();
    url.pathname = BOARD_PATH;
    url.searchParams.delete('__raspi_kiosk_idle_update');
    return Response.redirect(url.href, 302);
  });
}

async function boardNavigation(request, url, resultingClientId) {
  const forceNetwork = requiresNetwork(url);
  const idleUpdate = url.searchParams.has('__raspi_kiosk_idle_update');
  const refresh = forceNetwork || idleUpdate;
  if (!refresh) {
    const cached = await cachedShell();
    if (cached) return { response: cached.response, update: warmPlanningBoardShell(resultingClientId, cached.rawHtml) };
  }
  let failed = false;
  const response = await networkFirst(request, async () => {
    failed = true;
    // Never fall back to a stale shell on release verification / runtime recovery reloads.
    return (idleUpdate && (await cachedShell())?.response) || offlineResponse();
  });
  const servedHtml = !failed && isHtml(response) ? await response.clone().text().catch(() => undefined) : undefined;
  return { response, update: !failed && isHtml(response) ? warmPlanningBoardShell(resultingClientId, servedHtml) : undefined };
}

async function boardAsset(event) {
  try {
    const client = await self.clients.get(event.clientId);
    if (client) {
      const url = new URL(client.url);
      if (url.origin === self.location.origin && isPlanningBoardPath(url.pathname)) {
        const cached = await (await caches.open(SHELL)).match(event.request);
        if (cached) return cached;
      }
    }
  } catch { /* Storage and client lookup are best effort. */ }
  return fetch(event.request);
}

self.addEventListener('install', (event) => {
  if (BOARD_SHELL_ENABLED && typeof caches !== 'undefined' && typeof event?.waitUntil === 'function') {
    event.waitUntil(warmPlanningBoardShell().then(() => self.skipWaiting()));
    return;
  }
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([
    self.clients.claim(),
    !BOARD_SHELL_ENABLED && typeof caches !== 'undefined' ? caches.delete(SHELL).catch(() => {}) : undefined
  ]));
});
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  let url;
  try { url = new URL(request.url); } catch { return; }
  if (url.origin !== self.location.origin) return;
  if (request.mode !== 'navigate') {
    if (BOARD_SHELL_ENABLED && event.clientId && url.pathname.startsWith('/assets/')) event.respondWith(boardAsset(event));
    return;
  }
  if (BOARD_SHELL_ENABLED && isPlanningBoardPath(url.pathname)) {
    const navigation = boardNavigation(request, url, event.resultingClientId);
    event.respondWith(navigation.then(result => result.response));
    event.waitUntil(navigation.then(result => result.update));
  } else if (BOARD_SHELL_ENABLED && (url.pathname === '/kiosk' || url.pathname === '/kiosk/')) {
    event.respondWith(kioskRootNavigation(request, url));
  } else if (isKioskPath(url.pathname)) event.respondWith(networkFirst(request));
});
