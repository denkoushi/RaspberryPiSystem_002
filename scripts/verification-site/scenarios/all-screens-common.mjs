// all-screens-review / all-screens-click-capture で共有するブラウザ操作ヘルパー。
import { cancelledByScreen, judge, screenUrl } from '../all-screens.mjs';
import { closeOpen, openAdmin, openDevice, sql } from './lib.mjs';

export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_QUIET_MS = 1_000;
export const LOADING_RE = /画面を準備しています|読み込み中|読込中|読み込んでいます/;

export async function idsFor(dev, { sql: query, api, pick }) {
  if (query) return (await sql(query))[0];
  const res = await dev.page.context().request.get(new URL(api, dev.terminal.origin).href, { headers: { 'x-client-key': dev.key } });
  if (!res.ok()) throw new Error(`ID の一覧が取れない: ${api} → ${res.status()}`);
  return pick(await res.json());
}

/** 画面内で見えている範囲に読み込み中表示が残っているか */
export function isVisibleLoading(page) {
  return page.getByText(LOADING_RE).filter({ visible: true }).evaluateAll((els) => Promise.all(els.map((e) => new Promise((resolve) => {
    new IntersectionObserver((entries, observer) => { observer.disconnect(); resolve(entries[0].isIntersecting); }).observe(e);
  }))).then((seen) => seen.some(Boolean))).catch(() => false);
}

/** 表示中の本文・メディア数・main 空白・alert 一覧を読み取る */
export function readScreenSnapshot(page) {
  return page.evaluate(() => {
    const visible = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const media = (root) => [...root.querySelectorAll('img,canvas,svg,video,iframe,input,button')].filter(visible).length;
    const main = [...document.querySelectorAll('main')].find(visible);
    return {
      text: document.body.innerText,
      media: media(document.body),
      mainBlank: Boolean(main) && !main.innerText.trim() && !media(main),
      alerts: [...document.querySelectorAll('[role=alert]')].filter(visible).map((e) => e.innerText.trim()).filter(Boolean),
    };
  });
}

/** 1画面を開いて、通信が落ち着くまで待ち、画面の様子と回数を返す */
export async function visitScreen(dev, url, state, movesTo, { timeoutMs = DEFAULT_TIMEOUT_MS, quietMs = DEFAULT_QUIET_MS } = {}) {
  const p = dev.page;
  const pending = new Set(); // 開き終わりを待つ通信
  const answered = new Set(); // 一度返った通信。同じ物の取り直し(定期の更新)は待たない
  const key = (r) => `${r.method()} ${r.url()}`;
  const problems = [];
  let total = 0;
  let api = 0;
  let last = Date.now();
  const local = (u) => new URL(u).origin === dev.terminal.origin;
  const short = (u) => new URL(u).pathname;
  const done = (r) => { answered.add(key(r)); if (pending.delete(r)) last = Date.now(); };
  const listeners = {
    request: (r) => {
      if (!local(r.url()) || ['eventsource', 'websocket'].includes(r.resourceType())) return;
      if (!answered.has(key(r))) pending.add(r);
      total += 1;
      if (['fetch', 'xhr'].includes(r.resourceType())) api += 1;
    },
    requestfinished: done,
    requestfailed: (r) => {
      // 画面が自分で取り消した分は、取り直しを待つので「返った」ことにしない
      if (cancelledByScreen(short(r.url()), r.failure()?.errorText)) { if (pending.delete(r)) last = Date.now(); return; }
      done(r);
      if (local(r.url())) problems.push(`通信の失敗: ${r.method()} ${short(r.url())} ${r.failure()?.errorText}`);
    },
    response: (r) => r.status() >= 400 && problems.push(`通信の失敗: ${r.request().method()} ${short(r.url())} → ${r.status()}`),
    pageerror: (e) => problems.push(`画面のプログラムの失敗: ${String(e).slice(0, 160)}`),
  };
  await p.goto('about:blank'); // 前の画面の通信(定期の取り直し)が、この画面の分に混ざらないように閉じる
  if (state) await dev.goto('/kiosk/part-measurement'); // state は画面の中の移動でしか渡せないので、先に別の画面を開く
  if (state) await p.waitForLoadState('networkidle');
  for (const [name, fn] of Object.entries(listeners)) p.on(name, fn);
  try {
    const t0 = Date.now();
    last = t0;
    if (state) {
      await p.evaluate(([next, usr]) => { history.pushState({ usr, key: 'all-screens', idx: 1 }, '', next); dispatchEvent(new PopStateEvent('popstate', { state: history.state })); }, [url, state]);
    } else await dev.goto(url);
    let timedOut;
    while (pending.size || Date.now() - last < quietMs || (await isVisibleLoading(p))) {
      if (Date.now() - t0 > timeoutMs) {
        timedOut = pending.size ? `返らない通信: ${[...pending].slice(0, 3).map((r) => short(r.url())).join(' ')}` : (await isVisibleLoading(p)) ? '読み込み中のまま' : '通信が続く';
        break;
      }
      await p.waitForTimeout(100);
    }
    const seconds = Math.round((last - t0) / 100) / 10;
    const seen = await readScreenSnapshot(p);
    const reasons = judge({ ...seen, movesTo, expected: new URL(url, dev.terminal.origin).pathname, actual: new URL(p.url()).pathname, problems: [...new Set(problems)], timedOut });
    return { seconds, requests: total, apiRequests: api, reasons };
  } finally {
    for (const [name, fn] of Object.entries(listeners)) p.off(name, fn);
  }
}

/** 端末の切り替え・管理画面ログイン・実在 ID の解決をまとめて行う */
export function createScreenSession({ onOpenDevice } = {}) {
  let dev;
  let loggedIn = false;

  async function ensureAdmin(targetDev) {
    await openAdmin(targetDev, '/admin/clients', targetDev.page.getByRole('heading', { name: 'クライアント端末' }));
    loggedIn = true;
  }

  return {
    get dev() { return dev; },
    resetAdminLogin() { loggedIn = false; },
    async ensureAdminIfNeeded(screen) {
      if (screen.path.startsWith('/admin') && (!loggedIn || dev?.page.url().includes('/login'))) {
        await ensureAdmin(dev);
      }
    },
    async prepare(screen) {
      if (dev?.name !== screen.dev) {
        await closeOpen();
        dev = undefined;
        dev = await openDevice(screen.dev, screen.dev === 'mac' ? '/login' : undefined);
        loggedIn = false;
        if (onOpenDevice) await onOpenDevice(dev);
      }
      if (screen.path.startsWith('/admin') && (!loggedIn || dev?.page.url().includes('/login'))) {
        await ensureAdmin(dev);
      }
      const prepared = true;
      let row;
      let url;
      try {
        row = screen.ids ? await idsFor(dev, screen.ids) : undefined;
        url = screen.ids?.use && !row ? null : screenUrl(screen.path, row, screen.ids?.use);
      } catch (err) {
        if (err && typeof err === 'object') err.prepared = true;
        throw err;
      }
      return { dev, row, url, prepared };
    },
  };
}
