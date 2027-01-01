// 検証場の端末役。Playwright の Chromium(1920x1080)を、通信を切れる中継ごとに1台ずつ開く。
// 台本からは openTerminal() を import して使う。直接動かすと、立てっぱなしの2台(sendai01=4501、stonebase01=4502)を開く。
// 守っていること: 依存は /pw の playwright だけ。中継は 127.0.0.1:<port> -> 127.0.0.1:80 だけ(囲いの外へは出ない)。
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { recordScreens } from './screen-log.mjs';

export const BOARD = '/kiosk/production-schedule/planning-board';
/** 検証用の端末の鍵(sanitize.sql が付ける) */
export const keyOf = (name) => `client-key-kenshoba-${name}`;
const LINKS = ['ok', 'refuse', 'hang', 'drop'];

// ok=通す / refuse=今の接続も新しい接続も切る / hang=受け付けるが、サーバーへ渡さず何も返さない / drop=サーバーへは渡すが、返事を返さない
function startRelay(port, upstreamPort = 80) {
  let mode = 'ok';
  const open = new Set();
  const track = (s) => {
    open.add(s);
    s.on('error', () => {});
    s.on('close', () => open.delete(s));
  };
  const server = net.createServer((client) => {
    track(client);
    if (mode === 'refuse') return client.destroy();
    if (mode === 'hang') return client.resume();
    const upstream = net.connect(upstreamPort, '127.0.0.1');
    track(upstream);
    upstream.on('close', () => client.destroy());
    client.on('close', () => upstream.destroy());
    client.pipe(upstream);
    if (mode === 'drop') upstream.resume();
    else upstream.pipe(client);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () =>
      resolve({
        setLink(next) {
          if (!LINKS.includes(next)) throw new Error(`link must be one of ${LINKS.join('|')}`);
          mode = next;
          for (const s of open) s.destroy();
        },
        get link() {
          return mode;
        },
        close: () => new Promise((r) => { for (const s of open) s.destroy(); server.close(r); }),
      }),
    );
  });
}

// そのブラウザ(--user-data-dir で見分ける)と子プロセス全部の実メモリ(MB)
function browserRssMb(profileDir) {
  const procs = new Map();
  for (const pid of fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      const rss = Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0);
      procs.set(Number(pid), { ppid, cmd, rss });
    } catch { /* 読む間に終わった */ }
  }
  const mine = new Set();
  for (const [pid, p] of procs) {
    if (p.cmd.includes(`--user-data-dir=${profileDir}`) && !p.cmd.includes('--type=')) mine.add(pid);
  }
  for (let grew = true; grew;) {
    grew = false;
    for (const [pid, p] of procs) if (!mine.has(pid) && mine.has(p.ppid)) { mine.add(pid); grew = true; }
  }
  let kb = 0;
  for (const pid of mine) kb += procs.get(pid).rss;
  return Math.round(kb / 1024);
}

// 速さの設定(pace.json の profiles)。名前を渡さなければ何も掛けない。知らない名前は理由つきで断る
function paceOf(name) {
  if (!name) return null;
  const { profiles } = JSON.parse(fs.readFileSync(new URL('./pace.json', import.meta.url), 'utf8'));
  if (!profiles[name]) throw new Error(`--pace=${name} は知らない名前です(使えるのは ${Object.keys(profiles).join(' / ')})`);
  return profiles[name];
}

// 端末の形(devices.json)。書いていない名前は 1920x1080 のマウス
export function deviceOf(name) {
  const { devices } = JSON.parse(fs.readFileSync(new URL('./devices.json', import.meta.url), 'utf8'));
  return devices[name] ?? null;
}

export async function openTerminal({ name, clientKey, port, profileDir, path, clock = false, pace = process.env.PACE, record = true }) {
  const profile = paceOf(pace);
  const form = deviceOf(name);
  const relay = await startRelay(port);
  const origin = `http://127.0.0.1:${port}`;
  const url = new URL(path, origin);
  url.searchParams.set('clientKey', clientKey);
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: true,
    viewport: form ? { width: form.width, height: form.height } : { width: 1920, height: 1080 },
    ...(form?.touch ? { hasTouch: true, isMobile: true } : {}),
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    chromiumSandbox: false,
  });
  // 開いた画面の道を残す(coverage.mjs で数える)
  if (record) recordScreens(context, { name, file: `${process.env.OUT_DIR ?? '/out'}/screens.jsonl` });
  // 囲いの中は外への口が無く、Chromium はいつも「つながっていない」と答える。実機は通信断の間も true のままなので、それに合わせる
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'onLine', { configurable: true, get: () => true }));
  // 操作の番号(data-op)を埋めた版だけで働く: 人が触れた番号を /out/ops.tsv に残す(まだ試していない操作を数えるため)
  await context.exposeBinding('__op', (_source, id, type) => { try { fs.appendFileSync(`${process.env.OUT_DIR ?? '/out'}/ops.tsv`, `${id}\t${type}\t${name}\n`); } catch { /* 記録だけなので止めない */ } });
  await context.addInitScript(() => {
    for (const type of ['click', 'change', 'input', 'pointerdown', 'dblclick', 'keydown', 'dragstart', 'drop', 'contextmenu', 'submit']) {
      addEventListener(type, (e) => { for (let el = e.target?.closest?.('[data-op]'); el; el = el.parentElement?.closest('[data-op]')) window.__op?.(el.dataset.op, type); }, true);
    }
  });
  // 速さ: ページごとに CPU と通信を絞る(接続は開いたまま。ページの開き直しや新しい窓にも掛ける)
  const shaped = new WeakMap();
  const shape = (page) => {
    if (!profile) return Promise.resolve();
    if (!shaped.has(page)) {
      shaped.set(page, (async () => {
        const cdp = await context.newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu });
        const bps = profile.mbps ? profile.mbps * 125000 : -1;
        await cdp.send('Network.enable');
        await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: profile.latencyMs, downloadThroughput: bps, uploadThroughput: bps });
      })());
    }
    return shaped.get(page);
  };
  context.on('page', (p) => shape(p).catch(() => {}));
  let current = context.pages()[0] ?? (await context.newPage());
  await shape(current);
  const terminal = {
    name,
    origin,
    url: url.href,
    context,
    get page() {
      return current;
    },
    get link() {
      return relay.link;
    },
    setLink: (state) => relay.setLink(state),
    // 画面を閉じて、同じ profile(端末の中身つき)で開き直す。ページが落ちたときにも使う
    async reopen(next) {
      await current.close().catch(() => {});
      current = await context.newPage();
      await shape(current);
      await current.goto(next ? new URL(next, origin).href : url.href, { waitUntil: 'domcontentloaded' });
      return current;
    },
    async memory() {
      const cdp = await context.newCDPSession(current);
      try {
        await cdp.send('HeapProfiler.collectGarbage');
        await cdp.send('Performance.enable');
        const { metrics } = await cdp.send('Performance.getMetrics');
        const pick = (n) => metrics.find((m) => m.name === n)?.value ?? 0;
        return {
          jsHeapMb: Math.round((pick('JSHeapUsedSize') / 1048576) * 10) / 10,
          domNodes: pick('Nodes'),
          rssMb: browserRssMb(profileDir),
        };
      } finally {
        await cdp.detach().catch(() => {});
      }
    },
    async close() {
      await context.close().catch(() => {});
      await relay.close();
    },
  };
  if (clock) await current.clock.install(); // 画面の時計を進められるようにする(定期の読み直しを待たないため)
  await current.goto(url.href, { waitUntil: 'domcontentloaded' });
  return terminal;
}

// ---- 直接動かしたとき ----
async function main() {
  const out = process.env.OUT_DIR ?? '/out';
  const specs = [
    { name: 'sendai01', port: 4501 },
    { name: 'stonebase01', port: 4502 },
  ];
  const terminals = new Map();
  const note = (name, row) =>
    fs.appendFileSync(`${out}/memory-${name}.jsonl`, `${JSON.stringify({ t: new Date().toISOString(), name, ...row })}\n`);

  for (const spec of specs) {
    const terminal = await openTerminal({ ...spec, clientKey: keyOf(spec.name), profileDir: `/tmp/profile-${spec.name}`, path: BOARD, record: false }).catch((e) => {
      note(spec.name, { event: 'open-failed', error: String(e) });
      throw e;
    });
    terminals.set(spec.name, terminal);
    const watch = (page) => {
      page.on('crash', () => {
        note(spec.name, { event: 'page-crash' });
        terminal.reopen().then(() => { note(spec.name, { event: 'reopened' }); watch(terminal.page); })
          .catch((e) => note(spec.name, { event: 'reopen-failed', error: String(e) }));
      });
    };
    watch(terminal.page);
  }

  for (const name of terminals.keys()) note(name, { event: 'start' }); // 立て直しの印(memory は、ここから後を見せる)
  const sample = async () => {
    for (const [name, terminal] of terminals) {
      await terminal.memory().then((m) => note(name, m)).catch((e) => note(name, { event: 'memory-failed', error: String(e) }));
    }
  };
  await sample();
  setInterval(sample, 5 * 60 * 1000);

  const pick = (q) => terminals.get(q.get('t'));
  http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const terminal = pick(url.searchParams);
    try {
      if (req.method === 'GET' && url.pathname === '/status') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify([...terminals.values()].map((t) => ({ name: t.name, url: t.page.url(), link: t.link }))));
      } else if (req.method === 'POST' && url.pathname === '/link' && terminal) {
        terminal.setLink(url.searchParams.get('mode'));
        res.end(`${terminal.name} ${terminal.link}\n`);
      } else if (req.method === 'GET' && url.pathname === '/shot' && terminal) {
        res.setHeader('content-type', 'image/png');
        res.end(await terminal.page.screenshot());
      } else {
        res.statusCode = 404;
        res.end('not found\n');
      }
    } catch (e) {
      res.statusCode = 500;
      res.end(`${e}\n`);
    }
  }).listen(4500, '127.0.0.1');

  // Mac の画面から見るための入口(ssh の転送がこのソケットへつながる)
  fs.rmSync('/sock/web.sock', { force: true });
  net.createServer((client) => {
    const upstream = net.connect(80, '127.0.0.1');
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    client.pipe(upstream);
    upstream.pipe(client);
  }).listen('/sock/web.sock');

  const stop = () => Promise.all([...terminals.values()].map((t) => t.close())).finally(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
