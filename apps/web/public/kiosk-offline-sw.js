// Kiosk-only worker: network-first navigations, offline page only when the server is unreachable.
// Nothing is cached; every response (including HTTP errors) passes through unchanged.
// A powered-off Pi5 never answers; a slow but alive one only costs one self-recovering detour.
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

async function networkFirst(request) {
  let timer;
  try {
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), NAVIGATION_TIMEOUT_MS); });
    const response = await Promise.race([fetch(request), timeout]);
    return response || offlineResponse();
  } catch {
    return offlineResponse();
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  let url;
  try { url = new URL(request.url); } catch { return; }
  if (url.origin !== self.location.origin || !isKioskPath(url.pathname)) return;
  event.respondWith(networkFirst(request));
});
