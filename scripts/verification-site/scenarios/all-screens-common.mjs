// all-screens-review / all-screens-click-capture で共有するブラウザ操作ヘルパー。
import { cancelledByScreen, DEFAULT_OPEN_TIMEOUT_MS, judge, screenUrl } from '../all-screens.mjs';
import { closeOpen, IGNORED_CONSOLE_ERROR_RE, LOGIN_PATH, openAdmin, openDevice, sql } from './lib.mjs';

export const DEFAULT_TIMEOUT_MS = DEFAULT_OPEN_TIMEOUT_MS;
export const DEFAULT_QUIET_MS = 1_000;
export const LOADING_RE = /画面を準備しています|読み込み中|読込中|読み込んでいます/;

export async function idsFor(dev, { sql: query, api, pick }) {
  if (query) return (await sql(query))[0];
  const dest = new URL(api, dev.terminal.origin);
  if (dest.origin !== dev.terminal.origin) {
    throw new Error(`許可された接続先以外の API は呼び出せません: ${dest.origin}`);
  }
  const headers = dev.key ? { 'x-client-key': dev.key } : {};
  const res = await dev.page.context().request.get(dest.href, { headers });
  if (!res.ok()) throw new Error(`ID の一覧が取れない: ${dest.pathname} → ${res.status()}`);
  return pick(await res.json());
}

/** 画面定義から実在 ID を取り、行き先 URL と row を返す(データなしなら url: null) */
export async function resolveScreenUrl(dev, screen) {
  const row = screen.ids ? await idsFor(dev, screen.ids) : undefined;
  const url = screen.ids?.use && !row ? null : screenUrl(screen.path, row, screen.ids?.use);
  return { row, url };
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

/**
 * ページの通信・pageerror・console(error) をまとめて追跡する。
 * 一度返った通信(定期の取り直し)は完了待ちに含めない。
 */
export function attachPageTracker(page, origin, { formatPath = (p) => p, trackConsole = false } = {}) {
  const pending = new Set();
  const answered = new Set();
  const key = (r) => `${r.method()} ${r.url()}`;
  const networkErrors = [];
  const pageErrors = [];
  const consoleErrors = [];
  let total = 0;
  let api = 0;
  let last = Date.now();
  const local = (u) => {
    try { return new URL(u).origin === origin; } catch { return false; }
  };
  const pathnameOf = (u) => {
    try { return new URL(u).pathname; } catch { return ''; }
  };
  const done = (r) => {
    answered.add(key(r));
    if (pending.delete(r)) last = Date.now();
  };
  const listeners = {
    request: (r) => {
      if (!local(r.url()) || ['eventsource', 'websocket'].includes(r.resourceType())) return;
      if (!answered.has(key(r))) pending.add(r);
      total += 1;
      if (['fetch', 'xhr'].includes(r.resourceType())) api += 1;
    },
    requestfinished: done,
    requestfailed: (r) => {
      const rawPath = pathnameOf(r.url());
      if (cancelledByScreen(rawPath, r.failure()?.errorText)) {
        if (pending.delete(r)) last = Date.now();
        return;
      }
      done(r);
      if (local(r.url())) {
        networkErrors.push(`通信の失敗: ${r.method()} ${formatPath(rawPath)} ${r.failure()?.errorText}`);
      }
    },
    response: (r) => {
      if (r.status() >= 400) {
        networkErrors.push(`通信の失敗: ${r.request().method()} ${formatPath(pathnameOf(r.url()))} → ${r.status()}`);
      }
    },
    pageerror: (e) => pageErrors.push(`画面のプログラムの失敗: ${String(e).slice(0, 160)}`),
  };
  if (trackConsole) {
    listeners.console = (m) => {
      if (m.type() === 'error' && !IGNORED_CONSOLE_ERROR_RE.test(m.text())) {
        consoleErrors.push(m.text().slice(0, 200));
      }
    };
  }
  for (const [name, fn] of Object.entries(listeners)) page.on(name, fn);
  return {
    pending,
    resetClock(t = Date.now()) { last = t; },
    get last() { return last; },
    get total() { return total; },
    get api() { return api; },
    networkErrors,
    pageErrors,
    consoleErrors,
    pendingSummary() {
      return [...pending].slice(0, 3).map((r) => formatPath(pathnameOf(r.url()))).join(' ');
    },
    detach() {
      for (const [name, fn] of Object.entries(listeners)) page.off(name, fn);
    },
  };
}

/** 通信と読み込み中表示が落ち着くまで待つ。上限を超えたら理由文字列を返す */
export async function waitUntilSettled(page, tracker, { timeoutMs = DEFAULT_TIMEOUT_MS, quietMs = DEFAULT_QUIET_MS, t0 = Date.now() } = {}) {
  while (tracker.pending.size || Date.now() - tracker.last < quietMs || (await isVisibleLoading(page))) {
    if (Date.now() - t0 > timeoutMs) {
      return tracker.pending.size
        ? `返らない通信: ${tracker.pendingSummary()}`
        : (await isVisibleLoading(page))
          ? '読み込み中のまま'
          : '通信が続く';
    }
    await page.waitForTimeout(100);
  }
  return undefined;
}

/** 1画面を開いて、通信が落ち着くまで待ち、画面の様子と回数を返す */
export async function visitScreen(dev, url, state, movesTo, { timeoutMs = DEFAULT_TIMEOUT_MS, quietMs = DEFAULT_QUIET_MS, formatPath = (p) => p } = {}) {
  const p = dev.page;
  await p.goto('about:blank'); // 前の画面の通信(定期の取り直し)が、この画面の分に混ざらないように閉じる
  if (state) await dev.goto('/kiosk/part-measurement'); // state は画面の中の移動でしか渡せないので、先に別の画面を開く
  if (state) await p.waitForLoadState('networkidle');
  const tracker = attachPageTracker(p, dev.terminal.origin, { formatPath });
  try {
    const t0 = Date.now();
    tracker.resetClock(t0);
    if (state) {
      await p.evaluate(([next, usr]) => { history.pushState({ usr, key: 'all-screens', idx: 1 }, '', next); dispatchEvent(new PopStateEvent('popstate', { state: history.state })); }, [url, state]);
    } else await dev.goto(url);
    const timedOut = await waitUntilSettled(p, tracker, { timeoutMs, quietMs, t0 });
    const seconds = Math.round((tracker.last - t0) / 100) / 10;
    const seen = await readScreenSnapshot(p);
    const problems = [...new Set([...tracker.networkErrors, ...tracker.pageErrors])];
    const reasons = judge({ ...seen, movesTo, expected: new URL(url, dev.terminal.origin).pathname, actual: new URL(p.url()).pathname, problems, timedOut });
    return { seconds, requests: tracker.total, apiRequests: tracker.api, reasons };
  } finally {
    tracker.detach();
  }
}

export function isLoginPage(page) {
  try {
    return new URL(page?.url() ?? '').pathname === LOGIN_PATH;
  } catch {
    return false;
  }
}

/** 管理画面へのログイン(必要に応じて再ログイン)を行い、ログイン済み状態を返す */
export async function ensureAdminLogin(dev, screen, { loggedIn, reloginOnRedirect = false } = {}) {
  if (!screen.path.startsWith('/admin')) return loggedIn;
  const needsRelogin = reloginOnRedirect && isLoginPage(dev?.page);
  if (!loggedIn || needsRelogin) {
    await openAdmin(dev, '/admin/clients', dev.page.getByRole('heading', { name: 'クライアント端末' }));
    return true;
  }
  return loggedIn;
}

/** 端末の切り替え・管理画面ログイン・実在 ID の解決をまとめて行う */
export function createScreenSession({ onOpenDevice, reloginOnRedirect = false } = {}) {
  let dev;
  let loggedIn = false;

  async function ensureAdminIfNeeded(screen) {
    loggedIn = await ensureAdminLogin(dev, screen, { loggedIn, reloginOnRedirect });
  }

  return {
    get dev() { return dev; },
    resetAdminLogin() { loggedIn = false; },
    ensureAdminIfNeeded,
    async prepare(screen) {
      if (dev?.name !== screen.dev) {
        await closeOpen();
        dev = undefined;
        dev = await openDevice(screen.dev, screen.dev === 'mac' ? LOGIN_PATH : undefined);
        loggedIn = false;
        if (onOpenDevice) await onOpenDevice(dev);
      }
      await ensureAdminIfNeeded(screen);
      const prepared = true;
      let row;
      let url;
      try {
        ({ row, url } = await resolveScreenUrl(dev, screen));
      } catch (err) {
        if (err && typeof err === 'object') err.prepared = true;
        throw err;
      }
      return { dev, row, url, prepared };
    },
  };
}
