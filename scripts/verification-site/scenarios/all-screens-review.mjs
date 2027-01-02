// site.sh [--site N] run all-screens-review [道の一部 …]
// 総点検の順番4・1段目: 全部の画面を順に開く(開くだけ)。エラー表示・通信の失敗・白い画面が1つでもあれば不合格。
// 検証場では確かめられない画面(all-screens.mjs の SITE_CANNOT)は、名前を出して合否に数えない。
// 画面ごとの「開くまでの秒」と通信の回数は screens.json に残す。引数を付けると、その文字を含む道だけ開く。
import fs from 'node:fs';
import { DEFAULT_APP, readRoutes } from '../coverage.mjs';
import { cancelledByScreen, compareScreens, judge, SCREENS, screenUrl, SITE_CANNOT, splitFailures } from '../all-screens.mjs';
import { closeAll, closeOpen, finish, openAdmin, openDevice, OUT, sql, step } from './lib.mjs';

const TIMEOUT_MS = 30_000;
const QUIET_MS = 1_000;
const LOADING = /画面を準備しています|読み込み中|読込中|読み込んでいます/;
const only = process.argv.slice(2);
const results = [];
const noData = [];
const screens = SCREENS.filter((s) => !only.length || only.some((o) => s.path.includes(o)));
const save = () => fs.writeFileSync(`${OUT}/screens.json`, JSON.stringify({ results, noData }, null, 2));

await step('画面一覧(App.tsx)と行き先の表を突き合わせる', async () => {
  const { missing, stale } = compareScreens(readRoutes(DEFAULT_APP));
  if (!screens.length) throw new Error(`指定に合う画面が無い: ${only.join(' ')}`);
  if (stale.length) console.log(`     表にあるが画面一覧に無い(開く前に表を直す): ${stale.join(' ')}`);
  if (missing.length) throw new Error(`台本に行き先が無い画面: ${missing.join(' ')}`);
});

async function idsFor(dev, { sql: query, api, pick }) {
  if (query) return (await sql(query))[0];
  const res = await dev.page.context().request.get(new URL(api, dev.terminal.origin).href, { headers: { 'x-client-key': dev.key } });
  if (!res.ok()) throw new Error(`ID の一覧が取れない: ${api} → ${res.status()}`);
  return pick(await res.json());
}

/** 1画面を開いて、通信が落ち着くまで待ち、画面の様子と回数を返す */
async function visit(dev, url, state, movesTo) {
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
    // 見えている範囲だけを数える。スクロールするまで読み込まない写真などは、開いた時点では待たない
    const loading = () => p.getByText(LOADING).filter({ visible: true }).evaluateAll((els) => Promise.all(els.map((e) => new Promise((resolve) => {
      new IntersectionObserver((entries, observer) => { observer.disconnect(); resolve(entries[0].isIntersecting); }).observe(e);
    }))).then((seen) => seen.some(Boolean))).catch(() => false);
    let timedOut;
    while (pending.size || Date.now() - last < QUIET_MS || (await loading())) {
      if (Date.now() - t0 > TIMEOUT_MS) {
        timedOut = pending.size ? `返らない通信: ${[...pending].slice(0, 3).map((r) => short(r.url())).join(' ')}` : (await loading()) ? '読み込み中のまま' : '通信が続く';
        break;
      }
      await p.waitForTimeout(100);
    }
    const seconds = Math.round((last - t0) / 100) / 10;
    const seen = await p.evaluate(() => {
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
    const reasons = judge({ ...seen, movesTo, expected: new URL(url, dev.terminal.origin).pathname, actual: new URL(p.url()).pathname, problems: [...new Set(problems)], timedOut });
    return { seconds, requests: total, apiRequests: api, reasons };
  } finally {
    for (const [name, fn] of Object.entries(listeners)) p.off(name, fn);
  }
}

let dev;
let loggedIn = false;
try {
  for (const screen of screens) {
    let url;
    let row;
    // 行き先を決める(端末を替えて、要れば実在の ID を取る)。ここで落ちたら不合格。
    // 端末の起動とログインの失敗は、確かめられない画面でも不合格にする
    let prepared = false;
    const ready = async () => {
      if (dev?.name !== screen.dev) {
        await closeOpen();
        dev = undefined;
        dev = await openDevice(screen.dev, screen.dev === 'mac' ? '/login' : undefined);
        loggedIn = false;
      }
      if (screen.path.startsWith('/admin') && !loggedIn) {
        await openAdmin(dev, '/admin/clients', dev.page.getByRole('heading', { name: 'クライアント端末' }));
        loggedIn = true;
      }
      prepared = true;
      row = screen.ids ? await idsFor(dev, screen.ids) : undefined;
      url = screen.ids?.use && !row ? null : screenUrl(screen.path, row, screen.ids?.use);
    };
    let broken;
    await ready().catch((e) => { broken = e; });
    // データが無い画面は、合格にも不合格にも数えない
    if (!broken && !url) {
      noData.push(screen.path);
      save();
      console.log(`     開けなかった(データなし): ${screen.path}`);
      continue;
    }
    await step(screen.path, async () => {
      const record = (more) => { results.push({ screen: screen.path, terminal: screen.dev, url, ...more }); save(); };
      let result;
      try {
        if (broken) throw broken;
        result = await visit(dev, url, screen.ids?.use === 'state' ? row : undefined, screen.movesTo);
      } catch (e) {
        record({ opened: false, reasons: [String(e?.message ?? e).split('\n')[0]] });
        if (SITE_CANNOT[screen.path] && prepared) return;
        throw e;
      }
      record({ opened: true, ...result });
      console.log(`     ${result.seconds}s 通信 ${result.requests} 回(API ${result.apiRequests}) ${screen.path}`);
      if (result.reasons.length && !SITE_CANNOT[screen.path]) throw new Error(result.reasons.slice(0, 4).join(' / ')); // 画像は step が fail-<番号>-<端末>.png に残す
    });
  }
} finally {
  save();
  await closeAll();
}
const { failed, unverifiable } = splitFailures(results);
console.log(`開いた画面 ${results.filter((r) => r.opened).length}(表 ${SCREENS.length})、うち不合格 ${failed.length}、開けなかった(データなし) ${noData.length}、検証場では確かめられない ${unverifiable.length}`);
for (const r of failed) console.log(`  不合格 ${r.screen}: ${r.reasons.join(' / ')}`);
for (const r of unverifiable) console.log(`  確かめられない ${r.screen}(${SITE_CANNOT[r.screen]}): ${r.reasons.join(' / ') || '理由は出ていない'}`);
for (const s of noData) console.log(`  データなし ${s}`);
finish('all-screens-review');
