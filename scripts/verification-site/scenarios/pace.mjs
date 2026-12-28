// 読むだけの4つの画面を開く秒を測り、実機で測った秒(pace.json の real)と並べる。書き込みは一切しない(GET と読み取りの POST 以外の /api は止める。端末のログと生存通知の POST は、検証場では通し、実機では止める)。
// 検証場: site.sh run --pace=home pace   (CPU と通信は --pace の設定。この台本では絞らない。合否は「測れたか」だけ。ずれでは落とさない)
// 実機:   CDP=http://127.0.0.1:9222 node pace.mjs   (本番の画面とは別の窓を開いて閉じるだけ。終わりに pace.json の real へ貼れる JSON を1行出す)
import { createRequire } from 'node:module';
import fs from 'node:fs';

const E = process.env;
const ROUNDS = Number(E.ROUNDS ?? 3);
const OUT = E.OUT_DIR ?? E.OUT ?? '.';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BOARD = '/kiosk/production-schedule/planning-board'; // terminals.mjs の BOARD と同じ値(実機では読めないので写す。検証場では下で突き合わせる)
const LIB = '/kiosk/part-measurement/inspection';
const SELF = '/kiosk/part-measurement/self-inspection';
const { real } = JSON.parse(fs.readFileSync(new URL('../pace.json', import.meta.url), 'utf8'));
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const sec2 = (ms) => Math.round(ms / 10) / 100;
const detail = [];

let lib, page, origin, done;
if (E.CDP) {
  const req = createRequire(E.PWREQ ?? `${process.cwd()}/x.js`);
  let pw; try { pw = req('playwright-core'); } catch { pw = req('@playwright/test'); }
  const browser = await pw.chromium.connectOverCDP(E.CDP);
  const live = browser.contexts().flatMap((c) => c.pages()).find((p) => /\/kiosk\//.test(p.url()));
  origin = new URL(live.url()).origin;
  page = await live.context().newPage(); // 本番の画面とは別の窓。閉じるだけで元に戻る
  done = async () => { await page.close(); await browser.close(); };
} else {
  lib = await import('./lib.mjs');
  if (lib.BOARD !== BOARD) throw new Error(`BOARD が terminals.mjs とずれています: ${BOARD} / ${lib.BOARD}`);
  const dev = await lib.openDevice(E.DEVICE ?? 'stonebase01', LIB); // CPU と通信は、端末を開くときに --pace の設定が掛かる
  page = dev.page; origin = dev.terminal.origin;
  done = lib.closeAll;
}
const READ_POST = E.CDP ? /process-chips|target-times|\/changes|\/load|\/search/ : /process-chips|target-times|\/changes|\/load|\/search|clients\/logs|heartbeat/; // 実機では端末のログと生存通知(書き込み)を通さない
await page.route('**/api/**', (route) => {
  const q = route.request();
  return q.method() === 'GET' || READ_POST.test(q.url()) ? route.continue() : route.abort();
});

/** 条件が満たされて、その画面が描き終わるまでの ms。読み込みの始まり(navigationStart)から測る */
const seen = (cond) => page.evaluate((src) => new Promise((ok) => {
  const f = (0, eval)(`(${src})`);
  const tick = () => { let r = false; try { r = f(); } catch { /* まだ */ } if (r) { const c = new MessageChannel(); c.port1.onmessage = () => ok(performance.now()); requestAnimationFrame(() => c.port2.postMessage(0)); } else requestAnimationFrame(tick); };
  tick();
}), cond.toString());
const apis = () => page.evaluate(() => performance.getEntriesByType('resource').filter((e) => /\/api\//.test(e.name)).map((e) => ({
  path: new URL(e.name).pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id'), wait: Math.round(e.responseStart - e.requestStart), get: Math.round(e.responseEnd - e.responseStart), kb: Math.round(e.encodedBodySize / 1024) })));

const samples = {};
async function open(op, path, cond) {
  await page.goto('about:blank');
  await page.goto(origin + path, { waitUntil: 'commit' });
  const ms = await Promise.race([seen(cond), sleep(120_000).then(() => null)]);
  await sleep(1500);
  const top = (await apis()).sort((a, b) => b.wait - a.wait).slice(0, 12); // API ごとの待ち(長い順)
  detail.push({ op, ms: ms && Math.round(ms), apis: top });
  fs.writeFileSync(`${OUT}/pace-detail.json`, JSON.stringify(detail));
  console.log(`     ${op} ${ms === null ? '測れず' : `${sec2(ms)}s`}`);
  if (ms === null) throw new Error(`${op}: 120秒待っても画面が出ません`);
  (samples[op] ??= []).push(ms);
}

async function measure() {
  for (let r = 1; r <= ROUNDS; r++) {
    await open('検査図面の一覧を開く', LIB, () => document.querySelectorAll('table tbody tr').length > 5);
    const href = await page.locator('a[href*="/templates/"][href$="/edit"]').first().getAttribute('href').catch(() => null);
    if (!href) throw new Error('検査図面の編集を開くリンクが見つかりません');
    await open('検査図面の編集を開く', href, () => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === '保存') && document.querySelector('img,canvas'));
    await open('自主検査の一覧を開く', SELF, () => document.querySelectorAll('[data-testid="self-inspection-item-identity"]').length > 0);
    await open('製番ボードを開く', BOARD, () => document.querySelectorAll('[data-gantt-bar-item]').length > 0);
    await sleep(8000);
  }
}

/** 実機の秒と並べた表。使った profile が real.profile と違うときは、比べずに秒だけを出す */
function report(result) {
  const same = result.profile === real.profile;
  console.log(`\n操作 | 実機(${real.profile}) | 検証場(${result.profile ?? '絞りなし'}) | 比${same ? '' : '(profile が違うので比べない)'}`);
  for (const [op, s] of Object.entries(result.seconds)) {
    const r = real.seconds[op];
    const ratio = same && r ? Math.round((s / r) * 100) / 100 : null;
    console.log(`${op} | ${r ?? '-'} | ${s} | ${ratio ?? '-'}${ratio !== null && (ratio < 0.8 || ratio > 1.25) ? ' ずれ' : ''}`);
  }
}

let ok = true;
try {
  await (lib ? lib.step('4つの画面を開く秒を測る', measure) : measure().catch((e) => { ok = false; console.error(`NG   ${e.message}`); }));
} finally {
  await done();
}
const seconds = Object.fromEntries(Object.entries(samples).map(([op, xs]) => [op, sec2(median(xs))]));
const result = E.CDP
  ? { device: E.DEVICE_NAME ?? '', profile: E.PROFILE ?? real.profile, measuredAt: today, version: E.VERSION ?? '', rounds: ROUNDS, seconds }
  : { device: `検証場(${E.DEVICE ?? 'stonebase01'})`, profile: E.PACE ?? null, measuredAt: today, version: null, rounds: ROUNDS, seconds };
fs.writeFileSync(`${OUT}/pace-result.json`, JSON.stringify(result, null, 2));
if (E.CDP) console.log(JSON.stringify(result)); // pace.json の real へ貼る
else report(result);
if (lib) lib.finish('pace');
else process.exitCode = ok ? 0 : 1;
