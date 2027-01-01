// 製番ボードの「続けて操作」の総当たり。1つ目を押し終えたら、返事も読み直しも待たずに 0.3 秒後に2つ目を押し、どうなるかを記録する(アプリは直さない)。
// 使い方: site.sh run board-combo [O] [C] [C:完了-*] [C:*-並べ替え] [C001-C080] [C017] [MODE=normal|local|stone] [DELAY=2] [FROM=C041]
//   O=1つずつ / C=続けて(全部)。MODE: normal=mac(DBの印が圏外表示もローカル運用も false の通常の端末) / local=sendai01 / stone=stonebase01。DELAY=書き込みと盤面の読み直しの返事を遅らせる秒。
//   15分たつと区切り、済んだ組と残りの組を combo-<MODE>.json に書いて正常に終わる。続きは FROM=C041 のように流す。
// 合格: 2つ目が「受け付けられて両方が正しく保存」か「待つ間だと画面で分かり、待った後は受け付けられる」。断る・黙って消える・片方だけ保存・別の結果は不合格。
// 守っていること: DB は読むだけ(元に戻す・準備の一部だけ、画面が送るのと同じ要求を送る)。製番・品番・氏名・パスワードの値は出さない。
import { gunzipSync } from 'node:zlib';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { band, PORTS, REFUSAL, isOwnRequest, pairCountBase, pairSaved, reorderDropPoint, reorderUndone, scrub, selectReachableRankCandidate, selectReorderPair, selectReorderRef, shownAim, shownReaction, undidFirst } from './board-combo-helpers.mjs';
import { BOARD, OUT, closeAll, closeOpen, finish, openDevice, outboxIds, overrideOf, pickRanked, showBoardList, siteOf, sql, step, until, waitLocalReady } from './lib.mjs';
import { shot } from './review-lib.mjs';

// ---- 引数 ----
const kv = process.argv.slice(2).filter((a) => /^[A-Z_]+=/.test(a)).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]);
const ARG = Object.fromEntries(kv);
const SEL = process.argv.slice(2).filter((a) => !/^[A-Z_]+=/.test(a));
const VERBOSE = ARG.VERBOSE === '1', MODE = ARG.MODE ?? 'normal', DELAY = Number(ARG.DELAY ?? 2) * 1000, FROM = Number((ARG.FROM ?? 'C0').slice(1));
const NAME = { normal: 'mac', local: 'sendai01', stone: 'stonebase01' }[MODE];
const DASH = '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01', LIMIT = Number(ARG.LIMIT ?? 15) * 60_000, T0 = Date.now(), J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dec = (id) => (/^row:/.test(id) ? JSON.parse(Buffer.from(id.slice(4), 'base64').toString()) : []); // [製番, 品番, 資源CD, 工順, 製造order]
class Locked extends Error { constructor(m, what) { super(m); this.what = what; } } // 押せない状態(無効)。what=押せなかった部品の名前
class Gone extends Error {} // 押す所が画面に無い
const reason = (e) => scrub(e.message, e instanceof Gone ? Infinity : 160); // Gone は台本が書く文なので切らない(機械ごとの結果を全部残す)
class NG extends Error {} // 流せず(条件に合う対象が無い)
class Lost extends Error {} // 待たされている間に、押す所が消えた(アプリの動き)
const PRO = { 切削: 'cutting', 研削: 'grinding' };

// ---- 状態 ----
const C = { dev: null, net: null, site: null, cat: null, view: null, lane: null, burn: new Set(), kind: 'row', scale: null, dirty: 0, ranks: new Set(), flipH: 0, flipB: 0, nth: 0, tbTaken: new Set(), tbLeft: new Set(), hoursFinal: 8 };
const P = () => C.dev.page;
/** 検証場の DB への書き込み(戻す用だけ。書いた所を R.dbWrites に残す) */
let wc;
const wsql = async (what, text, params = []) => { wc ??= (async () => { const c = new pg.Client({ host: '127.0.0.1', port: 5432, user: 'postgres', password: 'kenshoba', database: 'borrow_return' }); await c.connect(); return c; })(); R.dbWrites.push(what); return (await (await wc).query(text, params)).rows; };
/** 名前のボタンのうち、画面に見えている最初の物(見えない複製が先にあることがある) */
const btn = (name, o = {}) => P().getByRole('button', { name, exact: true, ...o }).and(P().locator(':visible')).first();

// ---- 通信の見張り(最初の読み込みを待つため)と、送った書き込み ----
const routeName = r => new URL(r.url()).pathname.replace(/\/seiban\/[^/]+\//, '/seiban/:id/').replace(/[0-9a-f-]{36}|(?:row|piece|test)(?:%3A|:)[^/]+/gi, ':id');
function payload(r) {
  try {
    const b = r.postDataBuffer();
    return b ? JSON.parse(b[0] === 31 ? gunzipSync(b) : b) ?? {} : {};
  } catch { return {}; }
}
function track(p) {
  const n = { open: new Map(), last: Date.now(), lastWrite: 0, seen: 0, writes: [] };
  const latest = new Map(), active = new Map();
  n.parsed = Promise.resolve();
  p.on('request', r => {
    if (!api(r)) return;
    const at = Date.now(), path = routeName(r), method = r.method();
    const info = { at, path, method };
    active.set(r, info);
    n.flow?.push(info);
    if (!C.rec?.lanes || !path.includes('/grinding-planning-board/') || method === 'GET' || path.endsWith('/changes')) return;
    const body = payload(r), write = { at, path, category: body.laneCategory, columns: [] };
    C.rec.lanes.push(write); info.write = write;
    n.parsed = n.parsed.then(() => {
      for (const [lane, sent] of Object.entries(body.laneRevisions ?? {}))
        write.columns.push({ lane, sent, prior: Object.values(latest.get(lane) ?? {}).filter(v => !v.category || !write.category || v.category === write.category) });
    });
  });
  n.begin = () => { n.flow = [...active.values()]; };
  for (const event of ['requestfinished','requestfailed']) p.on(event, r => {
    const info = active.get(r);
    if (!info) return;
    active.delete(r);
    const { path, method } = info, at = info.end = Date.now();
    if (event === 'requestfailed' || !path.includes('/grinding-planning-board')) return;
    const source = path.endsWith('/changes') ? 'changes' : method !== 'GET' ? 'save' : path.endsWith('/grinding-planning-board') ? 'list' : null;
    if (!source) return;
    const category = info.write?.category ?? new URL(r.url()).searchParams.get('category');
    const reply = r.response().then(res => res?.ok() ? res.json() : null).catch(() => null);
    n.parsed = n.parsed.then(async () => {
      const x = await reply;
      for (const [lane, revision] of Object.entries(x?.fields?.laneRevisions ?? x?.laneRevisions ?? {})) {
        if (!latest.has(lane)) latest.set(lane, {});
        const scope = x.category ?? category;
        latest.get(lane)[source + '/' + scope] = { at, source, path, category: scope, revision };
      }
    });
  });
  const api = (r) => r.url().includes('/api/') && (r.method() === 'GET' ? !/clients\/logs|telemetry|deploy-status|kiosk\/call|inquiries|resource-capacity|arrival-revision|process-chips|local-llm|kiosk\/config/.test(r.url()) : !/clients\/logs|telemetry|process-chips|target-times|\/load|completion-blinks/.test(r.url()));
  p.on('response', (r) => {
    const rec = C.rec, req = r.request();
    const write = active.get(req)?.write;
    if (write) write.status = r.status();
    if (!rec || !r.url().includes('/api/') || (r.status() < 400 && (!api(req) || req.method() === 'GET'))) return;
    const path = new URL(r.url()).pathname.replace(/\/seiban\/[^/]+\//, '/seiban/:id/').replace(/[0-9a-f-]{36}|row:[^/]+/gi, ':id');
    const entry = { method: req.method(), path, status: r.status(), start: n.open.get(req), end: Date.now() };
    (rec.requests ??= []).push(entry);
    if (r.status() >= 400) r.json().then(x => { if (/^[A-Z][A-Z_0-9]+$/.test(x?.errorCode ?? '')) entry.code = x.errorCode; }).catch(() => {});
  });
  p.on('request', (r) => { if (!api(r)) return; n.open.set(r, Date.now()); n.seen++; n.last = Date.now(); if (r.method() !== 'GET') { n.lastWrite = Date.now(); n.writes.push({ r, at: n.open.get(r), method: r.method(), status: null }); } });
  p.on('response', (r) => { if (C.rec && r.url().includes('/api/') && (r.status() >= 500 || (api(r.request()) && r.status() >= 400 && r.request().method() !== 'GET'))) C.rec.http = r.status(); });
  p.on('response', (r) => { const w = n.writes.find((x) => x.r === r.request()); if (w) { w.status = r.status(); w.end = n.lastWrite = Date.now(); if (VERBOSE && w.status >= 400) r.text().then((t) => console.log(`     [断られた ${w.status}] ${new URL(r.url()).pathname.replace(/[0-9a-f-]{36}/g, ':id').slice(-60)} ${t.replace(/[A-Za-z0-9+/=_-]{16,}/g, '…').slice(0, 420)}`)).catch(() => {}); } if (VERBOSE && r.request().method() !== 'GET' && r.url().includes('/api/') && !/process-chips|telemetry|clients\/logs/.test(r.url())) console.log(`     [${new Date().toISOString().slice(14, 23)}] ${r.request().method()} ${new URL(r.url()).pathname.replace(/[0-9a-f-]{36}/g, ':id').replace(/row:[^/]+/, 'row:…')} → ${r.status()} 送った中身 ${String(r.request().postData() ?? '').replace(/row:[A-Za-z0-9_-]+/g, 'row:…').replace(/piece:[0-9a-f-]{36}/g, 'piece:…').replace(/[0-9a-f-]{36}/g, '<id>').replace(/"(sourceRevision|itemRevision|overrideVersion|operationId)":"?[^,}"]*"?,?/g, '').slice(0, 260)}`); });
  for (const e of ['requestfinished', 'requestfailed']) p.on(e, (r) => { n.open.delete(r); n.last = Date.now(); if (e === 'requestfailed') { const w = n.writes.find((x) => x.r === r); if (w) w.failed = true; } });
  return n;
}
/** 書き込みが全部終わったか(返事が来たか、通信が切れた)。ローカル運用は送信待ちも空 */
const writesDone = async () => C.net.writes.every((w) => w.status !== null || w.failed) && (MODE !== 'local' || (await outboxIds(P(), C.dev.key)).length === 0);
/** 書き込みの返事が全部返り、0.7秒新しい書き込みが無くなるまで(盤面の読み直しは待たない。既定は全部の要求を待つ。SETTLE=fast でこの書き込みだけ待つ形)。ローカル運用は送信待ちが空まで */
const settle = (ms = 60_000) => ((ARG.SETTLE ?? (SEL.some((x) => x.startsWith('C')) ? 'fast' : 'all')) !== 'fast' ? settleAll(ms) : until('書き込みが落ち着く', async () => Date.now() - C.net.lastWrite >= 700 && writesDone(), Boolean, ms).catch(() => {}));
/** 盤面の読み込みや開き直しの後: 返事待ちの要求が全部無くなるまで */
const settleAll = (ms = 60_000) => until('落ち着く', async () => {
  const n = C.net, young = [...n.open.values()].some((t) => Date.now() - t < 20_000);
  return !young && Date.now() - n.last >= 1000 && (MODE !== 'local' || (await outboxIds(P(), C.dev.key)).length === 0);
}, Boolean, ms).catch(() => {});

// 対象の値はページ内で比較し、一致・不一致だけ持ち帰る。
function observePress([el], { what, key, index, refusal }) {
  if (!el) return;
  const log = window.comboLog ??= { events: [], screen: [] };
  log.abort?.abort();
  const signal = (log.abort = new AbortController()).signal;
  const wordsRe = new RegExp(`完了にしました|未完了に戻しました|保存中|処理中|お待ち(?:ください)?|保存待ち|保存できませんでした|${refusal}|パレット番号|通信中|送信待ち|時間をおいて再試行してください|オフライン|読み込み中`, 'g');
  const visible = sel => [...document.querySelectorAll(sel)].filter(e => e.checkVisibility({ visibilityProperty: true }));
  const status = () => ({
    saving: !!visible('[data-planning-board-saving],[data-planning-board-pieces-writing=true],[aria-busy=true],[role=progressbar],.animate-spin').length,
    dialog: !!visible('dialog,[role=dialog],[aria-modal=true]').length,
    curtain: !!visible('.fixed.inset-0,[data-overlay],[class*=backdrop]').length,
    words: visible('[data-planning-board-notice],[role=alert],[role=status],[data-planning-board-saving],div.fixed')
      .flatMap(e => e.innerText?.match(wordsRe) ?? [])
  });
  const sample = () => {
    const state = status(), last = log.screen.at(-1);
    if (!last || JSON.stringify(state) !== JSON.stringify(last.state)) log.screen.push({ at: Date.now(), state });
  };
  const record = (type, x, y, event) => {
    const point = document.elementFromPoint(x,y), bar = '[data-gantt-bar-item]', tile = '[data-testid^=planning-shelf-tile-]';
    const item = ['棒','棚のチップ'].includes(what) ? point?.closest(bar + ',' + tile) : document.querySelector(bar + '[aria-pressed=true]');
    const id = item?.getAttribute('data-gantt-bar-item') ?? item?.dataset.testid?.slice('planning-shelf-tile-'.length);
    const row = { index, what, type, at: Date.now(), x, y, hit: el.contains(point), tag: point?.tagName, same: id ? id === key : null,
      connected: el.isConnected, disabled: el.matches(':disabled'), ariaDisabled: el.getAttribute('aria-disabled'),
      pressed: el.getAttribute('aria-pressed'), dragDisabled: el.getAttribute('data-drag-disabled'), ...status() };
    log.events.push(row);
    if (event) {
      row.detail = event.detail; row.target = event.composedPath().includes(el); row.reached = false;
      el.addEventListener(type, e => { if (e === event) row.reached = true; }, { capture: true, once: true, signal });
      if (type === 'click' || type === 'pointerup') requestAnimationFrame(() => record('after', x, y));
    }
    if (type !== 'after') log.until = row.at + 10000;
  };
  const b = el.getBoundingClientRect();
  record('before', b.x+b.width/2, b.y+b.height/2);
  for (const type of ['pointerdown','pointerup','pointercancel','click','dblclick'])
    window.addEventListener(type, e => record(type, e.clientX, e.clientY, e), { capture: true, signal });
  clearInterval(log.timer);
  log.timer = setInterval(() => { sample(); if (Date.now() >= log.until) clearInterval(log.timer); }, 100);
}
async function collectInput(rec) {
  const log = await P().evaluate(async () => {
    const l = window.comboLog;
    if (!l) return null;
    l.abort.abort();
    await new Promise(resolve => setTimeout(resolve, Math.max(0, l.until - Date.now())));
    clearInterval(l.timer); delete window.comboLog;
    return { events: l.events, screen: l.screen, end: Date.now() };
  }).catch(() => null);
  if (log) for (const e of log.events) e.inFlight = C.net.flow.filter(r => r.at <= e.at && (!r.end || r.end > e.at))
    .map(({ at, method, path, end }) => ({ at, method, path, end }));
  rec.observation = log;
}

// ---- 押す部品 ----
/** 押す。無効なら「待たせた」の印として Locked、画面に無ければ Gone。自動で待たない(待つと「待たせた」が隠れる) */
async function press(loc, what, patient = false) {
  const l = loc.first();
  if (!(await l.count())) { if (TOOLBAR.has(what)) throw new Locked(`${what}が画面に無い(上の帯が別の表示に替わっている)`, what); throw new Gone(`${what}が画面に無い`); } // 上の帯のボタンは、案の確認中などに別の表示へ替わって消える=押せないだけ
  if (C.watch) await l.evaluateAll(observePress, { index: C.watch.index, what, key: C.watch.t.piece ?? C.watch.t.key, refusal: REFUSAL.source }).catch(() => {});
  if (patient) await until(`${what}が押せる`, async () => (await l.isEnabled()) && (await l.getAttribute('aria-disabled')) !== 'true', Boolean, 25_000).catch(() => {});
  if (!(await l.isEnabled()) || (await l.getAttribute('aria-disabled')) === 'true') throw new Locked(`${what}が押せない`, what);
  await topIn(l, what);
  await l.click({ timeout: 2000, noWaitAfter: true }).catch(async (e) => {
    if (/performing click action/.test(String(e.message)) && !/intercepts/.test(String(e.message))) { C.froze = Date.now(); return; } // 押した瞬間から画面が固まって、押した返事が2秒以内に返らない(押せてはいる)
    if (VERBOSE && /intercepts pointer events/.test(String(e.message))) console.log(`     [覆われた] ${what}: ${String(e.message).split('\n').filter((x) => /intercepts/.test(x)).map((x) => x.replace(/class="[^"]*"/g, 'class=…').slice(0, 260)).join(' || ')} / 窓 ${await P().getByRole('dialog').count()}`);
    if (/intercepts pointer events/.test(String(e.message))) { await topIn(l, what); throw new Gone(what + 'を押す間に重なった'); }
    if (VERBOSE) {
    if (what === '並べ替え') console.log(`     [並べ替えのボタン一覧] ${J(await P().evaluate(() => [...document.querySelectorAll('button')].filter((b) => b.textContent.includes('並べ替え')).map((b) => [b.getAttribute('data-op'), Math.round(b.getBoundingClientRect().x), Math.round(b.getBoundingClientRect().y), Math.round(b.getBoundingClientRect().width), b.disabled, getComputedStyle(b).visibility, getComputedStyle(b).display])))} ページのスクロール ${J(await P().evaluate(() => [scrollY, document.querySelector('main')?.scrollTop]))}`); const b = await l.boundingBox().catch(() => null); console.log(`     [click失敗の原文] ${String(e.message).split('\n').filter((x) => x.trim()).slice(0, 14).map((x) => x.replace(/class="[^"]*"/g, 'class=…').replace(/data-op="[^"]*"/g, '').trim().slice(0, 160)).join(' || ')}`);
    console.log(`     [click失敗] ${what} 位置${J(b && [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)])} その点の物: ${await P().evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e ? `${e.tagName} ${(e.getAttribute('aria-label') || e.textContent || '').slice(0, 20)} / 親 ${e.parentElement?.tagName} ${(e.parentElement?.className || '').toString().slice(0, 60)}` : 'なし'; }, b ? [b.x + b.width / 2, b.y + b.height / 2] : [0, 0])}`); } throw e; });
}
// 押す点が隠れていたら中央へ送り、座標も取り直す。
async function topIn(loc, what, offset) {
  if (C.watch && ['棒','棚のチップ'].includes(what))
    await loc.first().evaluateAll(observePress, { index: C.watch.index, what, key: C.watch.t.piece ?? C.watch.t.key ?? `test:${C.watch.t.id}`, refusal: REFUSAL.source }).catch(() => {});
  const point = await loc.first().evaluate((e, offset) => {
    for (let i = 0; i < 2; i++) {
      if (i) e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const b = e.getBoundingClientRect(), x = b.x + (offset ?? b.width / 2), y = b.y + (offset ?? b.height / 2);
      const t = document.elementFromPoint(x, y);
      if (t && (e.contains(t) || (t.contains(e) && t.matches('button,label,[role=button],[data-gantt-bar-item]')))) return { x, y };
      if (i) {
        const mask = t?.closest('dialog,[role=dialog],[aria-modal=true],[data-planning-board-saving],[role=progressbar],.animate-spin,[data-planning-board-pieces-writing=true]');
        const curtain = t?.matches('.fixed.inset-0,[class*=backdrop],[data-overlay]');
        return { covered: t ? [t.tagName, t.closest('button') ? 'button' : '', mask ? '窓・保存中' : curtain ? '幕' : ''].filter(Boolean).join('/') : '画面外', wait: Boolean(mask || curtain) };
      }
    }
  }, offset);
  if (!point.covered) return point;
  if (C.rec) C.rec.covered = scrub(point.covered);
  if (point.wait) throw new Locked(what + 'が窓・幕に覆われて押せない', what);
  if (C.rec) C.rec.miss = true;
  throw new Gone(what + 'の上に別の物が重なっている');
}
const center = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
/** 棒の中心の座標。その点に本当にその棒が当たるか(別の物が重なっていないか)を確かめてから返す */
async function hit(key) {
  await P().locator(`[data-gantt-bar-item="${key}"]`).first().evaluate((e) => e.scrollIntoView({ block: 'center', inline: 'nearest' })).catch(() => {});
  let b = await box(key);
  for (let k = 0; !b && k < 12; k++) { await sleep(500); b = await box(key); } // 表示を替えた直後は、棒が出そろうまで少しかかる(人も出るのを待つ)
  if (!b) throw new Gone('棒が画面に無い');
  return topIn(P().locator(`[data-gantt-bar-item="${key}"]`), '棒');
}
/** つかむ棒の今の座標。保存中などで動かせない棒は「待たせた」と数え、動かせるようになってからつかみ直す */
async function grab(key) {
  const c = await hit(key);
  if ((await P().locator(`[data-gantt-bar-item="${key}"]`).first().getAttribute('data-drag-disabled')) === 'true') throw new Locked('棒が動かせず押せない', '棒');
  return c;
}
const TOOLBAR = new Set(['納期順', '並べ替え', '適用', '固定', '＋', '組', '品番の値', '一括変更', '製番登録ペイン']);
const lanes = () => P().evaluate(() => [...document.querySelectorAll('[data-gantt-lane]')].map((l) => l.getAttribute('data-resource-code')));
const laneBars = (lane) => P().evaluate((lane) => [...document.querySelectorAll(`[data-gantt-lane][data-resource-code="${lane}"] [data-gantt-bar-item]`)].map((b) => { const r = b.getBoundingClientRect(); return { key: b.getAttribute('data-gantt-bar-item'), label: b.getAttribute('aria-label'), dragDisabled: !b.matches('button:enabled') || b.dataset.dragDisabled === 'true', pinned: b.getAttribute('data-gantt-pinned') === 'true', seg: /-segment-/.test(b.getAttribute('data-testid')), x: r.x, y: r.y, w: r.width, h: r.height, vis: (document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('[data-gantt-bar-item]') === b), noHours: b.title.endsWith('標準工数入力忘れ') }; }), lane);
/** 動かせる棒: 横は画面の中、縦も実際に見えていて(別の物が重なっていない)押せるもの。seen=false なら縦は見ない(機械を選ぶ数え用) */
const movable = async (lane, kind = C.kind, seen = true) => (await laneBars(lane)).filter((x) => !x.seg && x.key.startsWith(`${kind}:`) && !x.pinned && x.w > 12 && x.x > 205 && x.x + x.w < 1850 && (!seen || x.vis)).sort((a, c) => a.x - c.x);
const box = (key) => P().evaluate((k) => { const e = [...document.querySelectorAll('[data-gantt-bar-item]')].find((x) => x.getAttribute('data-gantt-bar-item') === k); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, key); // 待たずに読む
async function drag(from, to) { const p = P(); await p.mouse.move(from.x, from.y); await p.mouse.down(); await p.mouse.move(from.x - 6, from.y, { steps: 3 }); await p.mouse.move(to.x, to.y, { steps: 15 }); await sleep(100); if (VERBOSE) console.log(`     [drag] ghost=${await p.getByTestId('planning-gantt-drag-ghost').count()} insertion=${await p.getByTestId('planning-gantt-insertion').count()} 始点(${Math.round(from.x)},${Math.round(from.y)}) 終点(${Math.round(to.x)},${Math.round(to.y)}) 始点の物=${await p.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[data-gantt-bar-item]')?.getAttribute('data-drag-disabled'), [from.x, from.y])}`); await p.mouse.up(); await p.mouse.move(5, 600); }
const texts = () => P().locator('[data-planning-board-notice], [role=alert], [role=status]').allInnerTexts().then((t) => [...new Set(t.map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean))]);
const busy = () => P().evaluate(() => { const e = document.querySelector('[aria-busy="true"], [role=progressbar], .animate-spin, [data-planning-board-saving], [data-planning-board-pieces-writing="true"]'); return e ? (e.getAttribute('aria-label') || e.className || e.tagName).toString().slice(0, 60) : null; });

// ---- 画面の準備 ----
async function openDev() {
  C.dev = await openDevice(NAME, BOARD);
  P().setDefaultTimeout(5000); // 無い物を30秒待たない(「待たせた」を隠さないため)
  C.net = track(P());
  C.site = await siteOf(C.dev.key);
  const [f] = await sql('select "planningBoardOfflineEnabled" as offline, "localOperationEnabled" as local from "ClientDevice" where "apiKey" = $1', [C.dev.key]);
  if (MODE === 'normal' && (!f || f.offline || f.local)) throw new NG(`mac に圏外表示かローカル運用の印がある(${J(f)})。通常の端末として使えない`);
  if (MODE === 'local') await waitLocalReady(C.dev);
  // 書き込みと盤面の読み直しの返事を DELAY 秒遅らせる(reopen しても残るよう context に掛ける)
  await C.dev.terminal.context.route((u) => u.pathname.startsWith('/api/kiosk/production-schedule/'), async (route) => {
    const q = route.request(), u = q.url();
    const slow = (q.method() !== 'GET' && !/process-chips|target-times|\/load|completion-blinks/.test(u)) || /\/grinding-planning-board(\/changes)?(\?|$)/.test(u);
    if (!slow || !DELAY) return route.fallback();
    try { const r = await route.fetch(); await sleep(DELAY); await route.fulfill({ response: r }); } catch { await route.abort().catch(() => {}); }
  });
}
async function reopen() { const keep = await C.dev.terminal.context.newPage().catch(() => null); /* 最後の窓を閉じるとブラウザごと閉じる環境があるので、別の窓を置いておく */ try { await C.dev.reopen(BOARD); } finally { await keep?.close().catch(() => {}); } P().setDefaultTimeout(5000); C.net = track(P()); C.cat = C.view = null; C.scale = null; await settleAll(); }
/** 工程(cat)と表示(view: gantt / list / single=1台表示 / single2=2台表示の「入れた分」)を合わせる。fast なら返事待ちを挟まない(人が切り替えて続ける形) */
async function ensure(cat, view, fast = false) {
  if (C.cat === cat && C.view === view) return;
  const p = P(), g = btn('ガント'), leave = p.locator('button[aria-label$="表示をやめる"]');
  for (let k = 0; k < 3 && (await p.getByRole('dialog').count()); k++) { await p.keyboard.press('Escape').catch(() => {}); if (await p.getByRole('dialog').count()) await p.getByRole('dialog').getByRole('button', { name: /^(やめる|閉じる|✕)$/ }).first().click({ timeout: 1000 }).catch(() => {}); await sleep(300); } // 表示や工程を替える前に、開いたままの窓を閉じる(人もそうする)
  await g.waitFor({ timeout: 60_000 });
  if (!fast) await settleAll();
  if ((await leave.count()) && !(view.startsWith('single') && C.cat === cat)) { await leave.first().click(); await until('1台表示を出る', () => leave.count(), (n) => n === 0, 15_000); C.view = null; }
  if (C.cat !== cat || (await p.locator('button[aria-label="工程"]').innerText()).replace('▾', '').trim() !== cat) {
    const opt = p.locator('button[aria-pressed]').filter({ hasText: new RegExp(`^${cat}$`) }).last();
    for (let k = 0; k < 3; k++) { // メニューが開いたままだと押すと閉じるので、選択肢が見えるまで押し直す
      await p.locator('button[aria-label="工程"]').click();
      if (await opt.waitFor({ timeout: 2500 }).then(() => true, () => false)) break;
      await p.keyboard.press('Escape'); await sleep(300);
    }
    await opt.click().catch(async (e) => { if (VERBOSE) console.log(`     [工程の選択肢が押せない] ${String(e.message).split('\n').filter((x) => x.trim()).slice(0, 12).map((x) => x.replace(/class="[^"]*"/g, 'class=…').slice(0, 200)).join(' || ')}`); throw e; });
    await until('工程の切り替え', async () => (await p.locator('button[aria-label="工程"]').innerText()).replace('▾', '').trim() === cat, Boolean, 60_000);
    if (!fast) { await sleep(1500); await settleAll(); }
    C.cat = cat;
  }
  if (view === 'list') await showBoardList(p);
  else if ((await g.getAttribute('aria-pressed')) === 'false') await g.click();
  if (cat === '研削' && view === 'gantt') { const f = p.locator('button[aria-label="前工程が済んだものだけ表示"]'); if ((await f.count()) && (await f.getAttribute('aria-pressed')) === 'true') { await f.click(); await sleep(600); } }
  if (view.startsWith('single')) {
    if (!(await leave.count())) {
      await press(p.locator('button[aria-label="1台"]'), '1台');
      const opt = p.locator('[data-planning-board-popover] button, [role=dialog] button, [role=listbox] [role=option]').filter({ hasText: /^\s*\d{3}/ });
      await opt.first().waitFor({ timeout: 10_000 }).catch(() => { throw new NG('「1台」の機械の選択肢が出ない'); });
      await opt.nth(Math.min(2, (await opt.count()) - 1)).click();
      await leave.first().waitFor({ timeout: 15_000 });
    }
    const mode = (n) => p.getByRole('group', { name: '表示台数' }).getByRole('button', { name: `${n}台`, exact: true });
    if (view === 'single2') {
      if (!(await mode(2).count()) || !(await mode(2).isEnabled())) throw new NG('2台表示にできない(組が無い)。「入れた分」の画面が出ない');
      if ((await mode(2).getAttribute('aria-pressed')) !== 'true') await mode(2).click();
      const only = p.getByRole('group', { name: 'ガントの表示対象' }).getByRole('button', { name: '入れた分', exact: true });
      await only.waitFor({ timeout: 10_000 }).catch(() => { throw new NG('「入れた分」のボタンが出ない'); });
      if ((await only.getAttribute('aria-pressed')) !== 'true') await only.click();
    } else if ((await mode(1).count()) && (await mode(1).getAttribute('aria-pressed')) !== 'true') await mode(1).click();
  }
  C.view = view;
  if (view !== 'list' && !fast) await loaded();
  else if (view !== 'list') { await until('機械の列', async () => (await lanes()).length > 0, Boolean, 60_000); await P().locator('[data-gantt-bar-item]').first().waitFor({ timeout: 30_000 }).catch(() => {}); await sleep(600); } // 切り替えた先の棒が出てから押す(人も出るのを見てから押す)
}
/** 盤面の読み込みが終わるまで: 返事待ちの要求が無く、棒の数が3回続けて同じ(工程を替えた後は順に届くので、列だけ出て棒が無い間がある) */
async function loaded() {
  await settleAll(120_000);
  let last = -1, same = 0;
  await until('棒の数が落ち着く', async () => { const n = await P().locator('[data-gantt-bar-item]').count(); same = n === last ? same + 1 : 0; last = n; return n > 0 && same >= 3; }, Boolean, 90_000);
}
/** 幅(1日・2日・4日…)を替える。「他の幅」の中にあるものはそれを開いて押す */
async function setScale(l) {
  const p = P(); let b = p.getByRole('button', { name: l, exact: true }).first();
  if (!(await b.count())) { await p.locator('button[aria-label="他の幅"]').click(); b = p.getByRole('group', { name: '他の幅' }).getByRole('button', { name: l, exact: true }).first(); }
  if ((await b.getAttribute('aria-pressed')) !== 'true') { await b.click(); await sleep(700); }
  C.scale = l;
}
/** 表示を合わせたうえで、ガントなら棒の多い機械を、1台表示なら今の機械を C.lane にする */
async function enter(cat, view, prefer) {
  await resetUi().catch(() => {});
  await ensure(cat, view);
  if (view === 'gantt') await chooseLane(prefer); else if (view !== 'list') C.lane = (await lanes())[0];
  await resetUi();
}
/** 棒の多い機械を選んで、その機械の列を画面の見える所へ送る(ガントの縦は数列ぶんしか見えない)。足りなければ幅を広げ、それでも足りなければ開き直す */
async function chooseLane(kind = 'row') {
  C.kind = kind;
  for (let again = 0; again < 2; again++) {
    for (const scale of [C.scale ?? '1日', ...['1日', '2日', '4日', '1週'].filter((x) => x !== (C.scale ?? '1日'))]) {
      if (scale !== C.scale) await setScale(scale);
      const all = [];
      for (const l of await lanes()) all.push([l, (await movable(l, kind, false)).filter((b) => !b.noHours && !C.burn.has(b.key)).length]);
      all.sort((a, b) => b[1] - a[1]);
      for (const [lane, n] of all.slice(0, 4)) {
        if (n < 6) break;
        await P().locator(`[data-gantt-lane][data-resource-code="${lane}"]`).first().evaluate((e) => e.scrollIntoView({ block: 'center' }));
        await sleep(300);
        if ((await movable(lane)).filter((b) => !b.noHours && !C.burn.has(b.key)).length >= 6) return (C.lane = lane);
      }
    }
    if (again === 0) { const cat = C.cat; C.dirty = 0; C.burn.clear(); await reopen(); await ensure(cat, 'gantt'); }
  }
  throw new NG(`${kind === 'row' ? '行' : '片'}の棒が、画面に見える所に6本以上ある機械が無い(幅は1日〜1週、機械の列は画面へ送って確かめた)`);
}
async function resetUi() {
  const p = P();
  const sp = p.getByRole('group', { name: '特別納期' }).locator('button[aria-pressed="true"]'); if (await sp.count()) await sp.first().click({ timeout: 1500 }).catch(() => {}); // 特別納期のモードが残っていたら戻す
  const dr = p.getByRole('button', { name: '製番登録ペインを閉じる' }); if (await dr.count()) await dr.first().click({ timeout: 1500 }).catch(() => {}); // 製番の窓が開いたままなら閉じる
  const du = p.locator('header', { hasText: '製番納期アシスト' }).getByRole('button', { name: '閉じる' }); if (await du.count()) await du.first().click({ timeout: 1500 }).catch(() => {}); // 納期詳細の窓
  const sh = p.locator('[data-planning-board-value-sheet] button[aria-label="閉じる"]'); if (await sh.count()) await sh.first().click({ timeout: 1500 }).catch(() => {}); // 品番の値の表
  for (let k = 0; k < 3 && (await p.getByRole('dialog').count()); k++) { await p.keyboard.press('Escape').catch(() => {}); if (await p.getByRole('dialog').count()) await p.getByRole('dialog').getByRole('button', { name: /^(やめる|閉じる|✕)$/ }).first().click({ timeout: 1000 }).catch(() => {}); } // 開いたままの窓を閉じる
  await p.keyboard.press('Escape').catch(() => {});
  if (await p.locator('[role=status][aria-label="並べ替えの比較"]').count()) await p.getByRole('button', { name: 'やめる', exact: true }).first().click({ timeout: 1500 }).catch(() => {}); // 並べ替えの案が開いたままなら閉じる(開いている間は他の操作が押せない)
  if ((await pinBtn().getAttribute('aria-pressed').catch(() => null)) === 'true') await pinBtn().click({ timeout: 1500 }).catch(() => {}); // 固定のモードが残っていたら戻す
  const close = p.locator('button[aria-label="工程のつながりを閉じる"]');
  if (await close.count()) await close.first().click({ timeout: 1500 }).catch(() => {});
  await p.mouse.move(5, 600);
}

// ---- 対象の選び方 ----
async function visibleMovableBars() {
  await P().locator(`[data-gantt-lane][data-resource-code="${C.lane}"]`).first().evaluate((e) => e.scrollIntoView({ block: 'center' })).catch(() => {}); // 前の操作で列が画面の外へ動いていたら戻す
  await sleep(200);
  return movable(C.lane);
}
async function pickBars(n, taken) {
  // 標準工数の無い棒は製品がいつも押せなくしているので対象にしない
  const all = (await visibleMovableBars()).filter((b) => !b.noHours), first = all[0]?.key, out = [];
  for (const distinct of [true, false]) { // まず別の部品の棒、足りなければ同じ部品の棒も使う
    for (const b of all) {
      if (out.length === n) break;
      if (b.key === first || C.burn.has(b.key) || taken.has(b.key) || out.some((o) => o.key === b.key) || (distinct && out.some((o) => o.label === b.label))) continue;
      out.push(b);
    }
  }
  if (out.length < n) throw new NG(`機械 ${C.lane} に、使える棒が ${n} 本そろわない(見えている ${all.length} 本、使い済み・先頭を除く)`);
  out.forEach((b) => taken.add(b.key));
  return out.map((b) => b.key);
}
async function rankOverrides(ids) {
  if (!ids.length) return new Map();
  const rows = await sql(`select "itemKey", "alternateRank" as rank, "overrideResourceCd" as res, entered, "specialDueKind", "specialDueExpiresAt"
    from "ProductionScheduleGrindingPlanningBoardOverride"
    where "csvDashboardId" = $1 and "siteKey" = $2 and "itemKey" = any($3)`, [DASH, C.site, ids]);
  return new Map(rows.map(row => [row.itemKey, { ...row, specialDueExpiresAt: row.specialDueExpiresAt instanceof Date ? row.specialDueExpiresAt.toISOString() : (row.specialDueExpiresAt ?? null) }]));
}
async function reorderDrag(t) {
  let c = await grab(t.key), r = await box(t.ref);
  if (!r && C.rec?.a === '納期順' && C.rec.bAt) { // 1つ目の納期順で相手が画面の描く範囲の外へ出た。人も今の画面で相手を選ぶ
    const bars = (await visibleMovableBars()).filter((b, i) => b.key === t.key || (i > 0 && !C.burn.has(b.key))), overrides = await rankOverrides(bars.map((b) => b.key));
    const ref = selectReorderRef(bars.map((b) => ({ ...b, ...overrides.get(b.key) })), t.key);
    if (!ref) throw new Gone('相手の棒が画面の外へ出て、選び直せる棒も無い');
    t.ref = ref; console.log('     並べ替えの相手の棒が画面の外へ出たので、今の画面で選び直した');
    c = await grab(t.key); r = await box(t.ref);
  }
  if (!r) throw new Gone('棒が画面に無い');
  const { after, x, y } = reorderDropPoint(c, r);
  t.after = after;
  await drag(c, { x, y });
}
async function pickReorderPair(taken) {
  // 到着待ちは forwardQueue のみ。レーンに描画された棒のボタンから選ぶ。
  const read = async () => {
    const bars = (await visibleMovableBars()).slice(1).filter(b => !taken.has(b.key) && !C.burn.has(b.key));
    const overrides = await rankOverrides(bars.map(b => b.key));
    return bars.map(b => ({ ...b, ...overrides.get(b.key) }));
  };
  const bars = await read();
  let pair = selectReorderPair(bars);
  // 個別順位の付いた棒が無い機械では、押す計測の前に右の棒を左の棒の前へ動かして順位を付け、選び直す
  const seed = pair ? null : selectReorderPair(bars.map(b => ({ ...b, rank: 0 })));
  if (seed) {
    const was = await rankOverrides([...taken]);
    await reorderDrag(seed); await settleAll();
    await until('準備の個別順位', async () => (await ovr(seed.key)).rank, (n) => n != null, 20_000); await settleAll();
    const now = await rankOverrides([...taken]);
    if ([...was].some(([key, { rank }]) => rank != null && rank !== now.get(key)?.rank)) throw new NG('準備の並べ替えで、もう片方の操作の対象の順位が変わった');
    pair = selectReorderPair(await read());
  }
  if (!pair) throw new NG('同じ順位帯内で並べ替えられる棒が2本見えていない');
  taken.add(pair.key);
  taken.add(pair.ref);
  return { ...pair, base: await orderOk(C.lane) };
}
const TILE = '[data-testid^="planning-shelf-tile-"]';
/** 盤面の読み(API)で、長押しで完了にできる行(標準工数があり、未完了)の id。読めなければ null(絞らない) */
async function completableIds(keys) {
  try {
    const seibans = [...new Set(keys.map((k) => dec(k)[0]).filter(Boolean))].slice(0, 14), ok = new Set();
    for (const f of seibans) {
      const q = new URLSearchParams({ category: PRO[C.cat] ?? 'cutting', includePieces: 'true', includeLoad: 'false', fseibans: f });
      for (let page = 0; page < 6; page++) {
        const r = await api('GET', `/kiosk/production-schedule/grinding-planning-board?${q}`);
        if (r.status !== 200) return null;
        for (const it of r.json.items) if (it.kind === 'row' && !it.isCompleted && !it.standardHoursMissing) ok.add(it.itemId);
        if (r.json.nextCursor == null) break;
        q.set('cursor', String(r.json.nextCursor)); q.set('snapshotId', r.json.snapshotId);
      }
    }
    return ok;
  } catch { return null; }
}
async function pickChip(taken) {
  const tiles = await P().evaluate((sel) => {
    const grey = (t) => { const m = getComputedStyle(t).backgroundColor.match(/\d+(\.\d+)?/g)?.map(Number) ?? []; return m.length >= 3 && Math.max(m[0], m[1], m[2]) - Math.min(m[0], m[1], m[2]) < 40 && (m[3] ?? 1) > 0.3; }; // 灰色=完了済み(取込で完了など DB の完了の印が無いものも)で、長押ししても完了にならない
    const all = [...document.querySelectorAll(sel)].filter((t) => !grey(t)).map((t) => { const r = t.getBoundingClientRect(); return { id: t.getAttribute('data-testid'), x: r.x, y: r.y, w: r.width, h: r.height }; });
    const col = (t) => Math.floor((t.x - 34) / 232);
    return all.filter((t) => t.w > 20 && t.x > 40 && t.x + t.w < 1850 && t.y > 480 && t.y + t.h < 1000 && all.filter((o) => col(o) === col(t)).length >= 3);
  }, TILE);
  const okIds = await completableIds(tiles.map((t) => t.id.replace(/^planning-shelf-tile-/, '')).filter((k) => /^row:/.test(k)));
  for (const t of tiles) {
    const key = t.id.replace(/^planning-shelf-tile-/, '');
    if (!/^row:/.test(key) || taken.has(t.id) || C.burn.has(t.id) || (okIds && !okIds.has(key)) || (await doneOf(key, t)) !== false) continue;
    taken.add(t.id); return { id: t.id, key, rowId: t.rowId };
  }
  throw new NG('画面に見えている未完了のチップが棚に見つからない');
}

// ---- DB(読むだけ) ----
const rowWhere = `r."csvDashboardId" = $1 and r."rowData"->>'ProductNo' = $2 and r."rowData"->>'FHINCD' = $3 and r."rowData"->>'FSIGENCD' = $4 and r."rowData"->>'FKOJUN' = $5 and r."rowData"->>'FSEIBAN' = $6`;
const rowArgs = (key) => { const [f, h, res, k, no] = dec(key); return [DASH, no, h, res, k, f]; };
const doneOf = async (key, chip) => { const r = await sql(`select r.id, coalesce(p."isCompleted", false) as d from "CsvDashboardRow" r left join "ProductionScheduleProgress" p on p."csvDashboardRowId" = r.id where ${rowWhere}`, rowArgs(key)); if (chip) chip.rowId = r[0]?.id; return r.length === 1 ? r[0].d : null; };
const rowIdOf = async (key) => (await sql(`select r.id from "CsvDashboardRow" r where ${rowWhere} and r."supersededAt" is null limit 1`, rowArgs(key)))[0]?.id;
const ovr = async (key) => (await sql('select "alternateRank" as rank, "overrideResourceCd" as res, "orderPinned" as pinned, "overrideDueDate"::text as due, "specialDueKind" as special, entered from "ProductionScheduleGrindingPlanningBoardOverride" where "csvDashboardId" = $1 and "siteKey" = $2 and "itemKey" = $3', [DASH, C.site, key]))[0] ?? {};
const mounts = (key) => sql('select "palletNo" as p, "countingStartedAt" as c from "ProductionScheduleGrindingPlanningBoardMount" where "itemKey" = $1', [key]);
const tbRows = () => sql(`select id, "partName" as name, "resourceCd" as res, "alternateRank" as rank, minutes, "completedAt" is not null as done, "deletedAt" is not null as gone, "mountedAt" is not null as mounted from "ProductionScheduleGrindingPlanningBoardTestBar" where "csvDashboardId" = $1 and "siteKey" = $2 order by "createdAt"`, [DASH, C.site]);
const tbRow = async (id) => (await tbRows()).find((r) => r.id === id);
const capacity = async (lane) => (await sql('select "dailyHours" as h, "runsThroughBreaks" as r from "ProductionScheduleGrindingPlanningBoardResourceCapacity" where "csvDashboardId" = $1 and "siteKey" = $2 and "resourceCd" = $3', [DASH, C.site, lane]))[0];
const seiban = async () => (await sql(`select "seibanOrder" as ord, coalesce("uncheckedFseibans", '[]'::jsonb) as unchecked from "ProductionScheduleGrindingPlanningBoardProcessState" where "csvDashboardId" = $1 and "siteKey" = $2 and process = $3`, [DASH, C.site, PRO[C.cat]]))[0];
const pairCount = async () => (await sql('select count(*)::int as n from "ProductionScheduleGrindingPlanningBoardPair" where "csvDashboardId" = $1 and "siteKey" = $2', [DASH, C.site]))[0].n;
const arrivalOf = async (key) => ({ manual: (await sql('select count(*)::int as n from "ProductionScheduleGrindingPlanningBoardArrival" where "siteKey" = $1 and "itemKey" = $2', [C.site, key]))[0].n, first: (await sql('select state from "ProductionScheduleGrindingPlanningBoardFirstProcessArrival" where "siteKey" = $1 and "itemKey" = $2', [C.site, key]))[0]?.state ?? null });
const piecesOf = (t) => sql(`select p.id, p."isCompleted" as done, (select count(*)::int from "ProductionScheduleSessakuPieceOpSplit" o where o."pieceId" = p.id) as splits from "ProductionScheduleSessakuPiece" p join "ProductionScheduleSessakuPieceSet" s on s.id = p."pieceSetId" where s."csvDashboardId" = $1 and s.fseiban = $2 and s.fhincd = $3 and s.fsigencd = $4 and s.fkojun = $5 and s."productNo" = $6 order by p.position`, [DASH, ...dec(t.key)]);
/** 画面の並びと DB の個別順位の並びが同じか(機械 lane) */
async function orderOk(lane) {
  const keys = [...new Set((await laneBars(lane)).sort((a, c) => a.x - c.x).map((b) => b.key))].filter((k) => /^row:/.test(k));
  const rows = [...(await rankOverrides(keys)).values()];
  const ranked = rows.filter((r) => r.rank != null && (r.res ?? dec(r.itemKey)[2]) === lane).sort((a, c) => a.rank - c.rank).map((r) => r.itemKey);
  return J(ranked) === J(keys.filter((k) => ranked.includes(k)));
}
const before = (rank, a, b) => rank[a] != null && rank[b] != null && rank[a] < rank[b];
/** 画面が送るのと同じ要求(元に戻す・準備用。測る操作には使わない) */
async function api(method, path, body) {
  const r = await fetch(`http://127.0.0.1:80/api${path}`, { method, headers: { 'x-client-key': C.dev.key, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? J(body) : undefined, signal: AbortSignal.timeout(30_000) });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const undoDone = async (key) => { const id = await rowIdOf(key); if (id) await api('PUT', `/kiosk/production-schedule/${id}/completion`, { intent: 'incomplete' }); C.dirty++; };

// ---- 画面の押し方(部品) ----
async function stripOpen(key) {
  const strip = P().getByTestId('planning-gantt-chain-strip');
  if (await strip.count()) { await P().locator('button[aria-label="工程のつながりを閉じる"]').first().click({ timeout: 1500 }).catch(() => {}); await sleep(250); } // 前に開いた帯が棒を覆っていると押せないので、先に閉じる(人もそうする)
  for (let k = 0; k < 3; k++) { // 分けた直後などは、押しても帯が出ないことがあるので、最大3回押し直す
    const c = await hit(key);
    await P().mouse.click(c.x, c.y);
    if (await strip.waitFor({ timeout: 4000 }).then(() => true, () => false)) return strip;
    if (VERBOSE) console.log(`     [strip出ず ${k + 1}回目] 押した点の物: ${await P().evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); const b = e?.closest('[data-gantt-bar-item]'); return b ? `棒 pinned=${b.getAttribute('data-gantt-pinned')} pressed=${b.getAttribute('aria-pressed')} 種類=${b.getAttribute('data-gantt-bar-item').split(':')[0]}` : `棒でない ${e?.tagName}`; }, [c.x, c.y])} / 画面の帯 ${J(await texts())}`);
    await sleep(1000);
  }
  throw new Gone('棒を押しても「工程のつながり」が出ない');
}
const stepBtn = (strip, name) => strip.locator('[aria-current="step"]').locator(`xpath=ancestor::div[.//button[@aria-label="${name}"]][1]`).getByRole('button', { name });
const complete = async (key) => press(stepBtn(await stripOpen(key), '完了にする'), '完了にする');
async function mount(key, on = true, patient = false) {
  await press(stepBtn(await stripOpen(key), '取り付け'), '取り付け', patient);
  if (on) await keypad(patient);
}
/** パレット番号の入力(5→決定)。保存の間は押せなくなるので、押せない所で止まったら、ここからやり直せる */
async function keypad(patient = false) {
  const kp = P().getByRole('dialog', { name: 'パレット番号' });
  await kp.waitFor({ timeout: 8000 }).catch(() => { throw new Gone('パレット番号の入力が出ない'); });
  if (!(await kp.getByTestId('planning-pallet-entry').innerText().then((x) => x.trim() === '5', () => false))) await press(kp.getByRole('button', { name: '5', exact: true }), '5', patient);
  await press(kp.getByRole('button', { name: '決定', exact: true }), '決定', patient);
}
async function chipHold(t, patient = false) { // 棚のチップを約0.5秒長押し(完了)。patient(準備用)は、知らせが出なければ最大3回押し直す
  for (let k = 0; k < (patient ? 3 : 1); k++) { if (await chipHold1(t)) return; await settle(); }
  if (patient) throw new Gone('長押ししても完了の知らせが出ない');
}
async function chipHold1(t) {
  if (!(await P().getByTestId(t.id).count())) { const n = await pickChip(new Set([t.id])).catch(() => null); if (n) Object.assign(t, n); } // 棚が組み直されてチップが消えたら、別のチップを選び直す(人も別のを押す)
  let b = await P().getByTestId(t.id).boundingBox({ timeout: 1500 }).catch(() => null);
  for (let k = 0; b && k < 8; k++) { await sleep(350); const b2 = await P().getByTestId(t.id).boundingBox({ timeout: 1500 }).catch(() => null); if (b2 && b2.x === b.x && b2.y === b.y) break; b = b2 ?? b; } // 棚が組み直されて動いている間は長押ししない(人も止まるのを見てから押す)
  if (!b) throw new Gone('チップが画面に無い');
  const { x, y } = await topIn(P().getByTestId(t.id), '棚のチップ');
  const start = C.net.writes.length;
  await P().mouse.move(x, y); await P().mouse.down();
  // 直前の完了通知でも同じ文言になる。別チップの長押しを途中で終えない。
  if (t.verifyChip) await sleep(550);
  const shown = await P().getByText('完了にしました').first().waitFor({ timeout: 10_000 }).then(() => true, () => false);
  await P().mouse.up();
  if (t.verifyChip && shown) {
    const id = await rowIdOf(t.key);
    await until('戻す対象のチップの完了', async () => (MODE === 'local' || C.net.writes.slice(start).some(w =>
      w.status >= 200 && w.status < 300 && new URL(w.r.url()).pathname.endsWith('/' + id + '/completion'))) && await doneOf(t.key), Boolean, 10_000).catch(() => { throw new Lost('戻す対象のチップの完了を確認できない'); });
    t.completed = true;
  }
  if (!shown && VERBOSE) console.log(`     [長押し無反応] 特別納期モード ${J(await P().getByRole('group', { name: '特別納期' }).locator('button').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-pressed'))).catch(() => null))} 窓 ${await P().getByRole('dialog').count()} 帯 ${J(await texts())} 書き込み中の印 ${await P().locator('[data-planning-board-pieces-writing="true"]').count()} 棚の状態 ${J(await P().evaluate(([id]) => { const t = document.querySelector(`[data-testid="${id}"]`); return t ? [t.getAttribute('aria-disabled'), t.getAttribute('data-state'), getComputedStyle(t).pointerEvents, t.className.slice(0, 80)] : null; }, [t.id]))}`);
  return shown;
}
const pinBtn = () => P().locator('button[aria-label="固定"]');
async function pinOnce(key) {
  if ((await pinBtn().getAttribute('aria-pressed')) !== 'true') await press(pinBtn(), '固定');
  const c = await hit(key);
  await P().mouse.click(c.x, c.y); await sleep(100);
  if ((await pinBtn().getAttribute('aria-pressed')) === 'true') await pinBtn().click();
}
const tbConfirmBtn = () => P().getByRole('dialog').getByRole('button', { name: '差し込む', exact: true });
const tbConfirm = () => press(tbConfirmBtn(), '差し込む');
async function tbCreate(again = false) { // ＋ → 差し込む位置 → 「差し込む」(again: 押し直し。位置の印が出ていれば「＋」は押さない=押すと印が消える)
  const marks = P().getByRole('button', { name: 'ここに差し込む' });
  if (!again || !(await marks.count())) await press(P().locator('button[aria-label="棒を差し込む"]'), '＋');
  await marks.first().waitFor({ timeout: 10_000 }).catch(() => { throw new Gone('「ここに差し込む」が出ない'); });
  await press(marks.nth(1), 'ここに差し込む');
  await tbConfirm();
}
const tbStrip = async (id) => { await press(P().locator(`[data-gantt-bar-item="test:${id}"]`), 'テスト加工の棒'); const s = P().getByRole('region', { name: 'テスト加工' }); await s.waitFor({ timeout: 8000 }).catch(() => { throw new Gone('テスト加工の帯が出ない'); }); return s; };
async function tbMake() { // 準備: 棒を作って、画面と DB に出るまで
  const ids = new Set((await tbRows()).map((r) => r.id)), start = C.net.writes.length;
  await tbCreate();
  const row = await until('テスト加工の棒', async () => { const r = (await tbRows()).find((x) => !ids.has(x.id)); if (!r) { const bad = C.net.writes.slice(start).reverse().find((w) => w.method === 'POST' && w.status >= 400 && /test-bars$/.test(new URL(w.r.url()).pathname)); if (bad) throw new Lost(`テスト加工の棒を作る要求が ${bad.status} で断られた(アプリの動き)`); } return r; }, Boolean, 30_000);
  await settle(); await until('棒', () => P().locator(`[data-gantt-bar-item="test:${row.id}"]`).count(), (n) => n > 0, 30_000);
  return row.id;
}
const tbRemove = async (id) => { await press((await tbStrip(id)).getByRole('button', { name: '消す', exact: true }), '消す'); };
// 後片付け: 消えるまで待つ。待たずに開き直すと、消す要求が新しい画面の一覧より後に届き、次の操作が古い版で断られる
// 30秒で消えなければ覚えておき、次の組の前に消えたのを確かめる(tbLeftGone)
const tbClear = async (id) => {
  if ((await tbRow(id)).gone) return;
  try { await tbRemove(id); } catch (e) { console.log(`     後片付けでテスト加工の棒の「消す」を押せない(棒が残る): ${scrub(e.message)}`); return; }
  C.tbLeft.add(id);
  await until('後片付け', async () => (await tbRow(id)).gone, Boolean, 30_000).then(() => C.tbLeft.delete(id), () => console.log('     後片付けのテスト加工の棒が30秒たっても消えない(次の組の前に確かめる)'));
};
/** 前の組が消した棒がまだ残っていれば、消えるまで待つ(消す要求が途中で届くと、操作が古い版で断られる)。消えなければ棒を R.tbLeft に残し、開き直して送りかけの要求を断ってから次へ進む */
const tbLeftGone = async () => {
  let left = false;
  for (const id of [...C.tbLeft]) {
    if (!(await until('前の組のテスト加工の棒の片付け', async () => (await tbRow(id)).gone, Boolean, 60_000).catch(() => false))) { left = true; (R.tbLeft ??= []).push(id); console.log('     前の組のテスト加工の棒が消えない(棒が残る)。開き直して続ける'); }
    C.tbLeft.delete(id);
  }
  if (left) await reopen();
};
/** 棒をダブルタップする。保存中で押せない棒は「待たせた」と数え、押せるようになってから押し直す */
const tbDoubleTap = async (id) => {
  const c = await hit(`test:${id}`);
  if (await P().locator(`[data-gantt-bar-item="test:${id}"]`).first().isDisabled()) throw new Locked('テスト加工の棒が押せない', 'テスト加工の棒');
  await P().mouse.dblclick(c.x, c.y);
};
const drawer = { regs: () => P().getByRole('dialog').locator('ol[aria-label="登録製番"] > li'),
  async open() { await press(P().getByRole('button', { name: '製番登録ペインを開く' }), '製番登録ペイン'); await this.regs().first().waitFor({ timeout: 30_000 }).catch(() => { throw new Gone('登録欄が出ない'); }); },
  close: () => P().getByRole('button', { name: '製番登録ペインを閉じる' }).click({ timeout: 2000 }).catch(() => {}) };
/** 加工機の棒にマウスを乗せて「次にやる順」を固定し、その札のボタンを押す */
async function pressInQueue(key, name) {
  const p = P();
  await p.locator(`[data-gantt-bar-item="${key}"]`).first().evaluate((e) => e.scrollIntoView({ block: 'center', inline: 'center' })).catch(() => {});
  await sleep(300);
  const b = await box(key);
  if (!b || b.x < 205 || b.x + b.w > 1850) throw new Gone('棒を画面の見える所へ送れない');
  await p.mouse.move(center(b).x, center(b).y); await p.mouse.move(center(b).x + 2, center(b).y + 1);
  const region = p.locator('[data-forward-queue]').first();
  await region.waitFor({ timeout: 10_000 }).catch(async () => { if (VERBOSE) console.log(`     [次にやる順が出ない] 棒の位置 ${J(b && [Math.round(b.x), Math.round(b.y), Math.round(b.w), Math.round(b.h)])} その点の物 ${await p.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); const k = e?.closest('[data-gantt-bar-item]'); return k ? `棒 ${k.getAttribute('data-gantt-bar-item').split(':')[0]}` : `棒でない ${e?.tagName}`; }, [center(b).x, center(b).y])} 今日から ${J(await p.locator('button[aria-pressed="true"]').filter({ hasText: /今日から|納期から/ }).allInnerTexts())} 窓 ${await p.getByRole('dialog').count()}`); throw new Gone('「次にやる順」が出ない'); });
  const rb = await region.boundingBox();
  await p.mouse.move(rb.x + rb.width / 2, rb.y + rb.height / 2, { steps: 8 });
  await until('固定', () => region.getAttribute('data-pinned'), (v) => v === 'true', 8000).catch(() => {});
  await press(p.locator(`[data-testid="planning-forward-queue-card-${key}"]`).first().getByRole('button', { name }), String(name));
  await p.keyboard.press('Escape'); await p.mouse.move(5, 600); // 「次にやる順」の固定を外す(開いたままだと棒に当たらない)
}
/** 登録製番の盤面を API で読み、条件に合う品で、ガントに見えているものを返す(研削の着・初工程用) */
async function pickItem(pred, taken) {
  const ord = (await sql('select "seibanOrder" as o from "ProductionScheduleGrindingPlanningBoardProcessState" where "csvDashboardId" = $1 and "siteKey" = $2 and process = $3', [DASH, C.site, PRO[C.cat]]))[0]?.o ?? [];
  for (let i = 0; i < Math.min(ord.length, 96); i += 8) {
    const q = new URLSearchParams({ category: PRO[C.cat], includePieces: 'true', includeLoad: 'false', fseibans: ord.slice(i, i + 8).join(',') });
    for (let page = 0; page < 20; page++) {
      const r = await api('GET', `/kiosk/production-schedule/grinding-planning-board?${q}`);
      if (r.status !== 200) throw new NG(`盤面を読めない(${r.status})`);
      for (const it of r.json.items) if (it.kind === 'row' && !it.isCompleted && !it.standardHoursMissing && !taken.has(it.itemId) && !C.burn.has(it.itemId) && pred(it) && ((await box(it.itemId))?.w ?? 0) >= 14) { /* 細すぎる棒は、マウスを乗せても「次にやる順」が出にくい */ taken.add(it.itemId); return { key: it.itemId }; }
      if (r.json.nextCursor == null) break;
      q.set('cursor', String(r.json.nextCursor)); q.set('snapshotId', r.json.snapshotId);
    }
  }
  throw new NG('条件に合う品が、ガントに見えている所に無い');
}
/** 1台ずつに分けられる(指示数 2・未分割・未完)021/022 の行で、ガントに見えている棒 */
async function pickUnsplit(taken, needOps = false) {
  const rows = await sql(`select r."rowData" as d from "CsvDashboardRow" r join "ProductionScheduleOrderSupplement" q on q."csvDashboardRowId" = r.id
    where r."csvDashboardId" = $1 and r."supersededAt" is null and q."plannedQuantity" = 2
      and not exists (select 1 from "ProductionScheduleSessakuPieceSet" s where s."csvDashboardId" = $1 and s.fseiban = coalesce(r."rowData"->>'FSEIBAN', '') and s.fhincd = coalesce(r."rowData"->>'FHINCD', '') and s.fsigencd = coalesce(r."rowData"->>'FSIGENCD', '') and s.fkojun = coalesce(r."rowData"->>'FKOJUN', '') and s."productNo" = coalesce(r."rowData"->>'ProductNo', ''))
      and not exists (select 1 from "ProductionScheduleProgress" p where p."csvDashboardRowId" = r.id and p."isCompleted")
      and (not $2 or exists (select 1 from "ProductionScheduleGrindingPlanningBoardResourcePartMinutes" m join "ProductionScheduleGrindingPlanningBoardResourcePartOpMinutes" o on o."partMinutesId" = m.id where m."csvDashboardId" = $1 and m."siteKey" = $3 and m.fhincd = btrim(r."rowData"->>'FHINCD') and m."resourceCd" = btrim(r."rowData"->>'FSIGENCD') group by m.id having count(*) >= 2)) limit 400`, [DASH, needOps, C.site]);
  for (const { d } of rows) {
    const key = `row:${Buffer.from(J([d.FSEIBAN ?? '', d.FHINCD ?? '', d.FSIGENCD ?? '', d.FKOJUN ?? '', d.ProductNo ?? ''])).toString('base64url')}`;
    if (!taken.has(key) && !C.burn.has(key) && (await P().locator(`[data-gantt-bar-item="${key}"]`).count())) { taken.add(key); return { key }; }
  }
  throw new NG('まだ分けていない指示数 2 の行で、ガントに棒が出ているものが写しに無い');
}
/** 夜の自動処理で分け済みの1台ずつの片(画面に見えている未完了・1個・工程の分け無し)を選ぶ。その片の組(兄弟の片)の id も取る */
async function pickExistingPiece(taken, needOps = false) {
  const kind = C.kind, lane = C.lane;
  try {
    const keys = [...new Set(await P().evaluate(() => [...document.querySelectorAll('[data-gantt-bar-item^="piece:"]')].map((e) => e.getAttribute('data-gantt-bar-item'))))].filter((k) => !taken.has(k) && !C.burn.has(k)); // 画面に出ている片の全部(画面の外の物は押す前に送る)
    if (!keys.length) throw new NG('画面に1台ずつの片の棒が出ていない');
    const rows = await sql(`select p.id, p.quantity as q, p."isCompleted" as done, (select count(*)::int from "ProductionScheduleSessakuPieceOpSplit" o where o."pieceId" = p.id) as splits, s.id as sid, s.fseiban as f, s.fhincd as h, s.fsigencd as r, s.fkojun as k, s."productNo" as n
      from "ProductionScheduleSessakuPiece" p join "ProductionScheduleSessakuPieceSet" s on s.id = p."pieceSetId" where p.id = any($1)
      and (not $2 or exists (select 1 from "ProductionScheduleGrindingPlanningBoardResourcePartMinutes" m join "ProductionScheduleGrindingPlanningBoardResourcePartOpMinutes" o on o."partMinutesId" = m.id where m."csvDashboardId" = $3 and m."siteKey" = $4 and m.fhincd = btrim(s.fhincd) and m."resourceCd" = btrim(s.fsigencd) group by m.id having count(*) >= 2))`, [keys.map((k) => k.slice(6)), needOps, DASH, C.site]);
    const pick = rows.find((r) => !r.done && r.q === 1 && r.splits === 0);
    if (!pick && needOps) { // 工程が定義された品の片が無ければ、画面の1台ずつの片で「2工程にする」→「まとめる」をして、その品の工程の定義だけを残す(準備。以降の組は定義のある片を使える)
      const found = await sql(`select p.id, s.id as sid, s.fseiban as f, s.fhincd as h, s.fsigencd as r, s.fkojun as k, s."productNo" as n from "ProductionScheduleSessakuPiece" p join "ProductionScheduleSessakuPieceSet" s on s.id = p."pieceSetId" where p.id = any($1) and not p."isCompleted" and p.quantity = 1 and not exists (select 1 from "ProductionScheduleSessakuPieceOpSplit" o where o."pieceId" = p.id) order by p.id`, [keys.map((k) => k.slice(6))]);
      let any = null; // 1台あたりの時間が無い片などには、画面が数量のボタンを出さない。帯にボタンが出る片を探す
      const { miss, covered } = C.rec ?? {};
      for (const x of found.slice(0, 12)) {
        try { await stripOpen(`piece:${x.id}`); } catch (e) { if (e instanceof Gone || e instanceof Locked) continue; throw e; } // 開けない片は飛ばして次の片へ
        await sleep(300);
        if (await quantityBtn(`piece:${x.id}`).count()) { any = x; break; }
        if (VERBOSE) { const it = (await api('GET', `/kiosk/production-schedule/grinding-planning-board?${new URLSearchParams({ category: PRO[C.cat], includePieces: 'true', includeLoad: 'false', fseibans: x.f })}`)).json?.items?.find((i) => i.itemId === `piece:${x.id}`); console.log(`     [数量のボタンが無い片を飛ばす] ${J(it && { 資源: it.effectiveResourceCd, 元の資源: x.r, 時間なし: it.standardHoursMissing, 一台の分: it.unitRequiredMinutes ?? null, 手で完了: it.manualIsCompleted, 数量: it.plannedQuantity, 警告: it.quantityWarning ?? null, 種類: it.kind })}`); }
      }
      if (!any) throw new NG('工程を定義できる1台ずつの片が見えていない');
      if (C.rec) Object.assign(C.rec, { miss, covered }); // 飛ばした片の「覆われた」印を、使える片で流した組の判定に残さない
      const piece = `piece:${any.id}`, sibs = (await sql('select id from "ProductionScheduleSessakuPiece" where "pieceSetId" = $1 order by position', [any.sid])).map((x) => x.id);
      await stripOpen(piece); await qty(piece); await press(btn('2工程にする'), '2工程にする'); await settle();
      const op = await until('工程の棒', async () => { const l = P().locator(`[data-gantt-bar-item^="pieceops:${any.id}:"]`).first(); return (await l.count()) ? l.getAttribute('data-gantt-bar-item') : null; }, Boolean, 30_000);
      await stripOpen(op); await qty(op); await press(btn('まとめる'), 'まとめる'); await settle();
      taken.add(piece);
      return { key: `row:${Buffer.from(J([any.f, any.h, any.r, any.k, any.n])).toString('base64url')}`, piece, pieceId: any.id, pieceIds: sibs };
    }
    if (!pick) throw new NG('見えている片は、完了済みか1個でないか工程が分けてあるものだけ');
    const sibs = (await sql('select id from "ProductionScheduleSessakuPiece" where "pieceSetId" = $1 order by position', [pick.sid])).map((x) => x.id);
    taken.add(`piece:${pick.id}`);
    return { key: `row:${Buffer.from(J([pick.f, pick.h, pick.r, pick.k, pick.n])).toString('base64url')}`, piece: `piece:${pick.id}`, pieceId: pick.id, pieceIds: sibs };
  } finally { C.kind = kind; C.lane = lane; }
}
async function pickRank(taken) {
  const rows = await P().locator('[data-planning-board-item-id^="row:"]:visible').evaluateAll(rs => rs.flatMap(r => {
    const btn = r.querySelector('button[aria-label$="の個別指定"]');
    const text = btn?.textContent.trim();
    const disabled = !btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true';
    return /^\d+$/.test(text ?? '') ? [{ id: r.dataset.planningBoardItemId, shown: Number(text), disabled }] : [];
  }));
  const overrides = await rankOverrides(rows.map(row => row.id));
  const candidate = selectReachableRankCandidate(rows.map(row => {
    const db = overrides.get(row.id);
    return { ...row, ...db, res: db?.res ?? dec(row.id)[2] };
  }), taken, C.burn, C.ranks);
  if (!candidate) throw new NG('同じ順位帯内で別の番号へ動かせる行が、一覧に見えていない');
  taken.add(candidate.id);
  for (let k = Math.min(candidate.shownWas, candidate.n); k <= Math.max(candidate.shownWas, candidate.n); k++) C.ranks.add(k);
  return candidate;
}
const ownSplits = async (t) => (await piecesOf(t)).find((x) => x.id === t.pieceId)?.splits ?? 0;
const quantityBtn = (key) => P().locator(`[data-planning-board-quantity-item="${key}"]`);
/** 数量のボタンを押して窓を開く。窓は開いて 350ms は中のボタンが無効(アプリの作り)なので、それが過ぎるのを待つ */
const qty = async (key) => { try { await press(quantityBtn(key), '数量'); } catch (e) { if (VERBOSE) console.log(`     [数量なし] 探した ${key.replace(/[0-9a-f-]{36}/, '<uuid>')} / 画面の数量ボタン ${J(await P().evaluate(() => [...document.querySelectorAll('[data-planning-board-quantity-item]')].map((b) => `${b.getAttribute('data-planning-board-quantity-item').replace(/[0-9a-f-]{36}/, '<uuid>').slice(0, 30)}${b.disabled ? '(無効)' : ''}`)))} / 帯の文字 ${J(await P().getByTestId('planning-gantt-chain-strip').innerText().then((x) => x.replace(/\s+/g, ' ').slice(0, 120).replace(/[A-Za-z0-9-]{7,}/g, '…'), () => null))}`); throw e; } await sleep(450); };
async function pieceSplit(t) { await stripOpen(t.key); await qty(t.key); await press(btn('2つに分ける'), '2つに分ける'); }
/** 準備: 分けて、片の棒が画面に出るまで待つ。片の棒の key を t.piece に */
async function pieceMake(t) {
  await pieceSplit(t); await settle();
  const ps = await until('片', () => piecesOf(t), (r) => r.length === 2, 30_000);
  t.piece = `piece:${ps[0].id}`; t.pieceId = ps[0].id; t.pieceIds = ps.map((x) => x.id);
  await until('片の棒', () => box(t.piece), Boolean, 30_000);
}
const rowsOnList = () => P().locator('[data-planning-board-item-id]').evaluateAll((rs) => rs.map((r) => r.getAttribute('data-planning-board-item-id')));
async function bulk(id, fn) { // 一覧の行を1つだけ選んで「一括変更」
  const p = P();
  for (const c of await p.locator('[data-planning-board-item-id] input[type=checkbox]:checked').all()) await c.uncheck().catch(() => {});
  const cb = p.locator(`[data-planning-board-item-id="${id}"] input[type=checkbox]`);
  if (!(await cb.count())) throw new Gone('一覧の行が画面に無い');
  await topIn(cb, '行のチェック'); await cb.check({ timeout: 2000 });
  await press(btn('一括変更'), '一括変更');
  const dlg = p.getByRole('dialog'); await dlg.getByText('対象 1件').waitFor({ timeout: 10_000 }).catch(() => { throw new Gone('一括変更の窓が出ない'); });
  await fn(dlg); await press(dlg.getByRole('button', { name: '適用', exact: true }), '適用');
}
const pickRow = async (taken) => { // 一覧の行の棒で、チェックが押せる(完了済み・標準工数なしでない)もの
  const ids = await P().locator('[data-planning-board-item-id]').evaluateAll((rs) => rs.filter((r) => { const c = r.querySelector('input[type=checkbox]'); return c && !c.disabled; }).map((r) => r.getAttribute('data-planning-board-item-id')));
  const id = ids.find((x) => /^row:/.test(x) && !taken.has(x) && !C.burn.has(x)); if (!id) throw new NG('一覧に、押せる行が無い'); taken.add(id); return { id };
};

/** 棚のチップの「未完了に戻す」(テスト加工の帯にも同じ名前のボタンがある)。チップをもう一度押すと選択が外れてボタンも消える */
const chipUndo = () => P().getByTestId('planning-seiban-shelf').getByRole('button', { name: '未完了に戻す', exact: true });

// ---- 操作の表 ----
// 各操作: name / cat(K=切削 G=研削) / view / pick(taken)→対象 / prep(t)=測らない準備 / run(t)=押す(返事は待たない) / done(t)=保存の確認 / after(t)=戻す・使い切り
const OPS = [
  { name: '完了', cat: 'KG', catPref: 'K', view: 'gantt', pick: async (tk) => ({ key: (await pickBars(1, tk))[0] }), run: (t) => complete(t.key), done: async (t) => (await doneOf(t.key)) === true, after: async (t) => { await undoDone(t.key); C.burn.add(t.key); } },
  { name: 'チップ完了', cat: 'KG', catPref: 'K', view: 'gantt', pick: pickChip, run: chipHold, done: async (t) => (await doneOf(t.key)) === true, after: async (t) => { await undoDone(t.key); C.burn.add(t.id); } },
  { name: 'チップ取消', cat: 'KG', catPref: 'K', view: 'gantt', pick: pickChip, prep: async (t) => { await chipHold(t, true); await settle(); await until('完了', () => doneOf(t.key), Boolean, 20_000); }, run: async (t) => { await press(P().getByTestId(t.id), 'チップ'); await press(chipUndo(), '未完了に戻す'); }, retry: async (t) => { if (!(await chipUndo().count())) await press(P().getByTestId(t.id), 'チップ'); await press(chipUndo(), '未完了に戻す'); }, done: async (t) => (await doneOf(t.key)) === false, after: (t) => C.burn.add(t.id) },
  { name: '知らせの戻す', cat: 'KG', catPref: 'K', view: 'gantt', pick: pickChip, retry: async (t) => { if ((t.verifyChip && !t.completed) || !(await toastUndo().count())) { if (t.locked) throw new Lost('「戻す」が押せないまま、知らせが消えた(取り消せなかった)'); if (!(await chipHold1(t))) throw new Locked('チップの長押し(完了の知らせが出ない)', 'チップの長押し'); } await pressToast(t); }, run: async (t) => { if (!(await chipHold1(t))) throw new Locked('チップの長押し(完了の知らせが出ない=前の保存中は無視される)', 'チップの長押し'); if (VERBOSE) for (let k = 0; k < 14; k++) { console.log(`     [+${k * 300}ms] 戻すボタン ${J(await P().evaluate(() => [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === '↶ 戻す').map((b) => [b.disabled, b.getAttribute('aria-disabled'), Math.round(b.getBoundingClientRect().top)])))} 知らせ ${J(await texts())}`); await sleep(300); } await pressToast(t); }, done: async (t) => (await doneOf(t.key)) === false, after: (t) => { C.burn.add(t.id); C.dirty++; } },
  { name: '並べ替え', cat: 'KG', view: 'gantt', pick: pickReorderPair, run: reorderDrag, done: async (t) => { const [a, b] = await Promise.all([ovr(t.key), ovr(t.ref)]), ok = t.after ? before({ [t.key]: a.rank, [t.ref]: b.rank }, t.ref, t.key) : before({ [t.key]: a.rank, [t.ref]: b.rank }, t.key, t.ref), ord = await orderOk(C.lane); t.why = `DB順位 動かした棒=${a.rank ?? 'なし'} 相手=${b.rank ?? 'なし'}、画面と DB の並び${ord ? '一致' : '不一致'}、画面の並び ${(await laneBars(C.lane)).sort((x, y) => x.x - y.x).map((z) => z.key === t.key ? 'A' : z.key === t.ref ? 'R' : '.').join('')}`; return ok && (ord || !t.base); }, undone: async (t) => { const [a, b] = await Promise.all([ovr(t.key), ovr(t.ref)]); return reorderUndone(t.after, a.rank, b.rank); } },
  { name: '機械の移動', cat: 'KG', view: 'gantt', pick: async (tk) => ({ key: (await pickBars(1, tk))[0] }), run: async (t) => {
    const tried = [];
    const current = (await ovr(t.key)).res ?? dec(t.key)[2];
    for (const other of (await lanes()).filter((c) => c !== C.lane && c !== current)) {
      const src = await grab(t.key); // 保存や読み直しで棒が動くので、機械ごとに取り直す
      const lb = await P().locator(`[data-gantt-lane][data-resource-code="${other}"]`).boundingBox();
      if (!lb || lb.y < 100 || lb.y + lb.height > 1040) { tried.push(`${other}:画面外`); continue; }
      await P().mouse.move(src.x, src.y); await P().mouse.down(); await P().mouse.move(src.x - 6, src.y, { steps: 3 }); await P().mouse.move(src.x, lb.y + lb.height / 2, { steps: 15 }); await sleep(100);
      await P().mouse.move(src.x + 2, lb.y + lb.height / 2 + 1);
      const ok = await until('差し込み線', () => P().getByTestId('planning-gantt-insertion').count(), Boolean, 1500).then(() => true, () => false);
      await P().mouse.up(); await P().mouse.move(5, 600);
      tried.push(`${other}:${ok ? '線あり' : '線なし'}`);
      if (ok) { t.to = other; return; }
      await sleep(300);
    }
    throw new Gone(`棒を移せる別の機械が見えていない(${tried.join(' ')})`);
  }, done: async (t) => t.to && ((await ovr(t.key)).res ?? dec(t.key)[2]) === t.to, after: (t) => C.burn.add(t.key) },
  { name: '固定', cat: 'KG', view: 'gantt', pick: async (tk) => ({ key: (await pickBars(1, tk))[0] }), run: (t) => pinOnce(t.key), done: async (t) => (await ovr(t.key)).pinned === true, after: (t) => C.burn.add(t.key) },
  { name: '固定の解除', cat: 'KG', view: 'gantt', pick: async (tk) => ({ key: (await pickBars(1, tk))[0] }), prep: async (t) => { await pinOnce(t.key); await settle(); await until('固定', async () => (await ovr(t.key)).pinned, Boolean, 20_000); }, run: (t) => pinOnce(t.key), done: async (t) => (await ovr(t.key)).pinned === false, after: (t) => C.burn.add(t.key) },
  { name: '段取り', cat: 'K', view: 'gantt', pick: async (tk) => ({ key: (await pickBars(1, tk))[0] }), run: (t) => mount(t.key), retry: () => keypad(), done: async (t) => (await mounts(t.key)).some((m) => m.p === 5), after: (t) => C.burn.add(t.key) },
  { name: '取り外し', cat: 'K', view: 'gantt', pick: async (tk) => ({ key: (await pickBars(1, tk))[0] }), prep: async (t) => { await mount(t.key, true, true); await settle(); await until('取り付け', async () => (await mounts(t.key)).length, Boolean, 20_000); await sleep(5500); }, run: (t) => mount(t.key, false), done: async (t) => (await mounts(t.key)).length === 0, after: (t) => C.burn.add(t.key) },
  { name: '計時の移動', cat: 'K', view: 'gantt', pick: async () => { // 計時が始まっている取り付け済みの先頭棒(写しに無ければ流せず)
    const ms = await sql('select "itemKey" as k, "countingStartedAt" as c from "ProductionScheduleGrindingPlanningBoardMount" where "siteKey" = $1 and "countingStartedAt" is not null limit 200', [C.site]);
    for (const m of ms) if (!C.burn.has(m.k) && (await P().locator(`[data-gantt-bar-item="${m.k}"]`).count())) return { key: m.k, c: m.c.getTime() }; // 画面に出ている棒のうち最初のもの(外にあれば押す前に送る)
    // 写しに計時中の取り付けが無ければ、機械の先頭の棒に取り付けて、計時が自動で始まる(最大130秒)のを待つ(準備。以降の組はこれを使える)
    const lane = C.lane, head = (await movable(lane))[0];
    if (!head || C.burn.has(head.key)) throw new NG('計時が始まった棒が無く、取り付ける先頭の棒も見えていない');
    await mount(head.key, true, true); await settle();
    const m = await until('計時の開始', async () => (await mounts(head.key))[0]?.c, Boolean, 130_000).catch(() => null);
    if (!m) throw new NG('先頭の棒に取り付けても、130秒たっても計時が始まらない(先に取り付け済み・投入済みの棒がある機械)');
    return { key: head.key, c: m.getTime() };
  }, run: async (t) => { const c = await hit(t.key), b = await box(t.key); await P().mouse.move(b.x + 6, c.y); await P().mouse.down({ button: 'right' }); await P().mouse.move(b.x + 66, c.y, { steps: 8 }); await P().mouse.up({ button: 'right' }); }, done: async (t) => (await mounts(t.key))[0]?.c?.getTime() !== t.c },
  { name: '納期順', cat: 'KG', view: 'gantt', pick: async () => ({ base: await orderOk(C.lane) }), run: () => press(P().locator('button[aria-label="納期順に並べる"]'), '納期順'), done: async (t) => (await orderOk(C.lane)) || !t.base },
  { name: '案の適用', cat: 'KG', view: 'gantt', pick: async () => ({ base: await orderOk(C.lane) }), run: async (t) => { if (VERBOSE) console.log(`     [案の適用 開始時] 並べ替えボタン ${await P().getByRole('button', { name: '並べ替え', exact: true }).count()} 適用ボタン ${await P().getByRole('button', { name: '適用', exact: true }).count()} 比較 ${await P().locator('[role=status][aria-label="並べ替えの比較"]').count()}`); const f0 = Date.now(); if (!t.proposed) { await press(btn('並べ替え'), '並べ替え'); t.proposed = true; } const c = P().locator('[role=status][aria-label="並べ替えの比較"]'); await c.or(P().getByText('並べ替える必要はありません', { exact: true })).first().waitFor({ timeout: 60_000 }).catch(() => { throw new Gone('案の比較が60秒以内に出ない(原因未確認)'); }); if (!(await c.isVisible())) throw new Gone('案の比較が出ない(すでに最善)'); t.fz = toSec(Date.now() - f0); await press(btn('適用'), '適用'); }, done: async (t) => (await orderOk(C.lane)) || !t.base },
  { name: '稼働時間', cat: 'KG', view: 'gantt', pick: async () => { const { g, lane } = await capGroup(false); const on8 = (await g.getByRole('button', { name: '8H', exact: true }).getAttribute('aria-pressed')) === 'true'; return { lane, want: ++C.flipH % 2 === 1 ? (on8 ? 10 : 8) : (on8 ? 8 : 10), group: g }; }, run: async (t) => { C.hoursFinal = t.want; await press(t.group.getByRole('button', { name: `${t.want}H`, exact: true }), `${t.want}H`); }, done: async (t) => ((await capacity(t.lane))?.h ?? 8) === C.hoursFinal },
  { name: '休憩', cat: 'KG', view: 'gantt', pick: async () => { const { g, lane } = await capGroup(true); return { lane, group: g, was: Boolean((await capacity(lane))?.r), flip: ++C.flipB }; }, run: (t) => press(t.group.getByRole('button', { name: '休憩', exact: true }), '休憩'), done: async (t) => Boolean((await capacity(t.lane))?.r) === (t.was !== (C.flipB % 2 === 1)) },
  { name: '品番の値', cat: 'KG', view: 'gantt', pick: async () => ({}), run: async (t) => {
    await press(btn(/^品番の値/), '品番の値');
    const sheet = P().locator('table').filter({ hasText: '段取り' }).first();
    await sheet.waitFor({ timeout: 15_000 }).catch(() => { throw new Gone('品番の値の表が出ない'); });
    await press(P().getByRole('button', { name: new RegExp(`^${C.lane} `) }), '機械');
    await sleep(600);
    const fh = ((await sheet.locator('tbody tr').first().innerText()).match(/\b[A-Z]{2}\d{6,}\b|\bMD\d+/) ?? [])[0];
    if (!fh) throw new Gone('品番の値の表の1行目から品番が読めない');
    const members = await sheet.locator('xpath=ancestor::div[.//select[@aria-label="機械を足す"]][1]').locator('button[aria-label$="を組から外す"]').evaluateAll(bs => bs.map(b => b.getAttribute('aria-label').replace(/を組から外す$/, '')));
    if (members.length && !members.includes(C.lane)) throw new NG('選んだ機械と品番の表が一致しない');
    t.fh = fh; t.selectedLane = C.lane; t.lane = members.sort()[0] ?? C.lane; t.was = (await sql(`select "perUnitMinutes" as u from "ProductionScheduleGrindingPlanningBoardResourcePartMinutes" where "csvDashboardId" = $1 and "siteKey" = $2 and "resourceCd" = $3 and fhincd = $4`, [DASH, C.site, t.lane, fh]))[0]?.u ?? null;
    await press(P().getByRole('button', { name: `${fh} 1台を増やす` }), '1台を増やす');
    await sleep(400); await btn(/^品番の値/).click().catch(() => {});
  }, done: async (t) => t.fh && ((await sql(`select "perUnitMinutes" as u from "ProductionScheduleGrindingPlanningBoardResourcePartMinutes" where "csvDashboardId" = $1 and "siteKey" = $2 and "resourceCd" = $3 and fhincd = $4`, [DASH, C.site, t.lane, t.fh]))[0]?.u ?? null) !== t.was },
  { name: 'テスト棒作る', cat: 'KG', view: 'gantt', pick: async () => ({ ids: new Set((await tbRows()).map((r) => r.id)) }), run: () => tbCreate(), retry: async () => ((await tbConfirmBtn().count()) ? tbConfirm() : tbCreate(true)), done: async (t) => { const row = (await tbRows()).find((r) => !t.ids.has(r.id) && !C.tbTaken.has(r.id)); if (row) { t.id = row.id; C.tbTaken.add(row.id); } return Boolean(row); }, after: async (t) => { await settle(); if (t.id) await tbClear(t.id); } },
  { name: 'テスト棒の名前', cat: 'KG', view: 'gantt', pick: async () => ({}), prep: async (t) => { t.id = await tbMake(); t.was = (await tbRow(t.id)).name; }, run: async (t) => {
    await press((await tbStrip(t.id)).getByRole('button', { name: '名前を書き換える' }), '名前を書き換える');
    const dlg = P().getByRole('dialog', { name: '名前を書き換える' });
    const cand = dlg.getByRole('group', { name: '部品候補' }).getByRole('button');
    if ((await cand.count()) > 1) await press(cand.nth(1), '名前の候補'); else await dlg.getByLabel('名前', { exact: true }).fill(`${t.was}改`, { timeout: 3000 }).catch(() => { throw new Gone('部品候補も名前の入力も出ない'); });
    await press(dlg.getByRole('button', { name: '決める', exact: true }), '決める');
  }, done: async (t) => (await tbRow(t.id)).name !== t.was, after: async (t) => { await settle(); await tbClear(t.id); } },
  { name: 'テスト棒の時間', cat: 'KG', view: 'gantt', pick: async () => ({}), prep: async (t) => { t.id = await tbMake(); t.was = (await tbRow(t.id)).minutes; }, run: async (t) => press((await tbStrip(t.id)).getByRole('button', { name: '5分長く' }), '5分長く'), done: async (t) => (await tbRow(t.id)).minutes === t.was + 5, after: async (t) => { await settle(); await tbClear(t.id); } },
  { name: 'テスト棒の完了', cat: 'KG', view: 'gantt', pick: async () => ({}), prep: async (t) => { t.id = await tbMake(); }, run: async (t) => press((await tbStrip(t.id)).getByRole('button', { name: '完了にする' }), '完了にする'), done: async (t) => (await tbRow(t.id)).done, after: async () => { C.dirty++; } },
  { name: 'テスト棒の投入', cat: 'K', view: 'gantt', pick: async () => ({}), prep: async (t) => { t.id = await tbMake(); }, run: async (t) => { await tbDoubleTap(t.id); await P().getByRole('dialog', { name: 'パレット番号' }).getByRole('button', { name: '閉じる' }).click({ timeout: 4000 }).catch(() => {}); }, done: async (t) => (await tbRow(t.id)).mounted, after: async (t) => { await settle(); await tbClear(t.id); } },
  { name: 'テスト棒の消去', cat: 'KG', view: 'gantt', pick: async () => ({}), prep: async (t) => { t.id = await tbMake(); }, run: async (t) => tbRemove(t.id), done: async (t) => (await tbRow(t.id)).gone, after: async (t) => { await settle(); await tbClear(t.id); /* 2つ目の「↶ 戻す」で戻った棒を残さない */ } },
  { name: '片の分割', cat: 'K', view: 'gantt', pick: pickUnsplit, run: pieceSplit, done: async (t) => (await piecesOf(t)).length === 2, after: (t) => C.burn.add(t.key) },
  { name: '工程の分け', cat: 'K', view: 'gantt', pick: pickExistingPiece, run: async (t) => { await stripOpen(t.piece); await qty(t.piece); await press(btn('2工程にする'), '2工程にする'); }, done: async (t) => (await ownSplits(t)) > 0, after: (t) => C.burn.add(t.key) },
  { name: '工程のまとめ', cat: 'K', view: 'gantt', pick: pickExistingPiece, prep: async (t) => { await stripOpen(t.piece); await qty(t.piece); await press(btn('2工程にする'), '2工程にする'); await settle(); t.op = await until('工程の棒', async () => { const l = P().locator(`[data-gantt-bar-item^="pieceops:${t.pieceId}:"]`).first(); return (await l.count()) ? l.getAttribute('data-gantt-bar-item') : null; }, Boolean, 30_000); }, run: async (t) => { await stripOpen(t.op); await qty(t.op); await press(btn('まとめる'), 'まとめる'); }, done: async (t) => (await ownSplits(t)) === 0, after: (t) => C.burn.add(t.key) },
  { name: '片の完了', cat: 'K', view: 'gantt', pick: pickUnsplit, prep: pieceMake, run: (t) => complete(t.piece), done: async (t) => (await piecesOf(t))[0]?.done === true, after: (t) => { C.burn.add(t.key); C.dirty++; } },
  { name: '製番の表示', cat: 'KG', view: 'gantt', pick: async () => ({ i: 2 + 2 * C.nth++ }), run: async (t) => { await drawer.open(); const f = await drawer.regs().nth(t.i).getAttribute('data-group'); t.f = f; t.was = (await seiban()).unchecked.includes(f); await press(drawer.regs().nth(t.i).locator('button[aria-pressed]'), '表示のチェック'); await sleep(300); await drawer.close(); }, done: async (t) => (await seiban()).unchecked.includes(t.f) !== t.was, after: async (t) => { await settle(); await drawer.open().catch(() => {}); await drawer.regs().nth(t.i).locator('button[aria-pressed]').click({ timeout: 2000 }).catch(() => {}); await drawer.close(); } },
  { name: '製番の順番', cat: 'KG', view: 'gantt', pick: async () => ({ i: 5 + 2 * C.nth++ }), run: async (t) => { await drawer.open(); t.f = await drawer.regs().nth(t.i).getAttribute('data-group'); t.prev = await drawer.regs().nth(t.i - 1).getAttribute('data-group'); if (await OPS.find((o) => o.name === '製番の順番').done(t)) throw new NG('すでにこの順番'); await press(P().getByRole('dialog').getByRole('button', { name: `製番${t.f}を上へ` }), '↑'); await sleep(300); await drawer.close(); }, done: async (t) => { const o = (await seiban()).ord; return o.indexOf(t.f) < o.indexOf(t.prev); }, after: async (t) => { await settle(); await drawer.open().catch(() => {}); await P().getByRole('dialog').getByRole('button', { name: `製番${t.f}を下へ` }).click({ timeout: 2000 }).catch(() => {}); await drawer.close(); } },
  { name: '製番の登録', cat: 'KG', view: 'gantt', pick: async () => ({}), run: async (t) => { await drawer.open(); const d = P().getByRole('dialog'); await press(d.getByLabel('完了表示'), '完了表示'); const un = d.locator('input[aria-label$="を登録候補に選択"]'); await un.first().waitFor({ timeout: 15_000 }).catch(() => { throw new Gone('未登録の候補が出ない'); }); t.f = (await un.first().getAttribute('aria-label')).replace('を登録候補に選択', ''); if ((await seiban()).ord.includes(t.f)) throw new NG('すでに登録済み'); await press(un.first(), '登録候補'); await press(d.getByRole('button', { name: '選択した製番を登録' }), '登録'); await sleep(300); await drawer.close(); }, done: async (t) => (await seiban()).ord.includes(t.f) },
  { name: '個別番号', cat: 'KG', view: 'list', pick: pickRank, run: async (t) => { await P().locator(`[data-planning-board-item-id="${t.id}"]`).first().evaluate((e) => e.scrollIntoView({ block: 'center' })).catch(() => {}); /* 番号の窓が画面からはみ出さないよう、行を画面の真ん中へ */ await press(P().locator(`[data-planning-board-item-id="${t.id}"] button[aria-label$="の個別指定"]`), '個別指定'); await press(P().getByText('順位を選択', { exact: true }).locator('xpath=ancestor::*[.//button][1]').getByRole('button', { name: String(t.n), exact: true }), `番号 ${t.n}`); }, done: async (t) => {
    const afterRank = (await overrideOf(C.site, t.id))?.rank;
    const b = P().locator(`[data-planning-board-item-id="${t.id}"] button[aria-label$="の個別指定"]`).first();
    const shownNow = await b.count() ? (await b.textContent()).trim() : null;
    t.why = `個別番号 DB:${t.was}→${afterRank} 表示:${t.shownWas}→${shownNow ?? '一覧なし'} 目標:${t.n}`;
    return afterRank !== t.was && (shownNow == null || shownNow === String(t.n));
  } }, /* DB の値は表示の番号とは別の尺度(間を空けた数)なので、DB は変わったことと、画面の番号が選んだ番号になったことを見る */
  { name: '一括の日付', cat: 'KG', view: 'list', pick: pickRow, run: (t) => bulk(t.id, async (d) => { await press(d.getByRole('button', { name: '+暦日', exact: true }), '+暦日'); await d.getByLabel('加算日数').fill('1'); }), done: async (t) => (await ovr(t.id)).due != null },
  { name: '一括の資源', cat: 'KG', view: 'list', pick: pickRow, run: (t) => bulk(t.id, async (d) => { const cd = d.locator('button[aria-label$="へ変更"]'); const names = await cd.evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label').match(/資源CD (\S+)へ変更/)?.[1])); const current = (await ovr(t.id)).res ?? dec(t.id)[2], to = names.find((x) => x && x !== current); if (!to) throw new Gone('変更先の資源が選べない'); t.to = to; await press(d.getByRole('button', { name: `資源CD ${to}へ変更` }), to); }), done: async (t) => (await ovr(t.id)).res === t.to, after: (t) => C.burn.add(t.id) },
  { name: '着', cat: 'G', view: 'gantt', pick: (tk) => pickItem((i) => i.arrived === false && !i.isFirstProcess, tk), run: (t) => pressInQueue(t.key, '着'), done: async (t) => (await arrivalOf(t.key)).manual > 0, after: (t) => C.burn.add(t.key) },
  { name: '着の取消', cat: 'G', view: 'gantt', pick: (tk) => pickItem((i) => i.arrived === false && !i.isFirstProcess, tk), prep: async (t) => { await pressInQueue(t.key, '着'); await settle(); await until('着', async () => (await arrivalOf(t.key)).manual, Boolean, 20_000); await P().keyboard.press('Escape'); }, run: (t) => pressInQueue(t.key, /^取消・手押/), done: async (t) => (await arrivalOf(t.key)).manual === 0, after: (t) => C.burn.add(t.key) },
  { name: '初工程の着', cat: 'G', view: 'gantt', pick: (tk) => pickItem((i) => i.isFirstProcess && i.firstProcessState == null, tk), run: (t) => pressInQueue(t.key, '着'), done: async (t) => (await arrivalOf(t.key)).first === 'arrived', after: (t) => C.burn.add(t.key) },
  { name: '初工程の外', cat: 'G', view: 'gantt', pick: (tk) => pickItem((i) => i.isFirstProcess && i.firstProcessState == null, tk), run: (t) => pressInQueue(t.key, '外'), done: async (t) => (await arrivalOf(t.key)).first === 'excluded', after: (t) => C.burn.add(t.key) },
  { name: '初工程の取消', cat: 'G', view: 'gantt', pick: (tk) => pickItem((i) => i.isFirstProcess && i.firstProcessState == null, tk), prep: async (t) => { await pressInQueue(t.key, '外'); await settle(); await until('外', async () => (await arrivalOf(t.key)).first, Boolean, 20_000); await P().keyboard.press('Escape'); }, run: (t) => pressInQueue(t.key, '外'), done: async (t) => (await arrivalOf(t.key)).first === null, after: (t) => C.burn.add(t.key) },
  { name: '組の登録', cat: 'G', view: 'gantt', pick: async () => ({ n: await pairCount() }), run: () => pairMake(), retry: () => pairMake(true), done: async (t) => pairSaved('組の登録', t.n, await pairCount()) },
  { name: '組の解除', cat: 'G', view: 'gantt', pick: async () => ({ n: await pairCount() }), prep: async (t) => { await pairMake(); await settle(); await until('組', pairCount, (n) => n === t.n + 1, 20_000); t.n++; }, run: async () => { await press(btn('組'), '組'); const dlg = P().getByRole('dialog', { name: '組' }); const del = dlg.getByRole('button', { name: /を削除$/ }); await del.last().waitFor({ timeout: 15_000 }).catch(() => { throw new Gone('組が出ない'); }); await press(del.last(), '✕'); await sleep(300); await pairClose(dlg, '✕'); }, done: async (t) => pairSaved('組の解除', t.n, await pairCount()) },
  // ---- 追加: 人が画面でする、残りの操作 ----
  { name: '同型機の追加', cat: 'KG', view: 'gantt', pick: async () => ({ n: (await groupMembers()).length }), run: async (t) => { await sheetOpen(); const sel = P().locator('select[aria-label="機械を足す"]').first(); const opts = await until('機械の選択肢', () => sel.locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean)), (o) => o.length > 0, 10_000).catch(() => []); if (!opts.length) throw new Gone('足せる機械が選択肢に無い'); if (!(await sel.isEnabled())) throw new Locked('機械を足すが押せない'); const members = await groupMembers(); t.cd = opts.find((cd) => !members.some((m) => m.cd === cd)); if (!t.cd) throw new NG('足せる機械が無い'); await topIn(sel, '機械を足す'); await sel.selectOption(t.cd, { timeout: 2000 }); await sheetClose(); }, done: async (t) => (await groupMembers()).some((m) => m.cd === t.cd), after: async (t) => { if (!t.dissolved) { await settle(); await groupDissolve(); } } },
  { name: '同型機の解除', cat: 'KG', view: 'gantt', pick: async () => ({ n: (await groupMembers()).length }), prep: async (t) => { await sheetOpen(); const sel = P().locator('select[aria-label="機械を足す"]').first(); const opts = await until('機械の選択肢', () => sel.locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean)), (o) => o.length > 0, 10_000).catch(() => []); if (!opts.length) throw new NG('足せる機械が選択肢に無い(解除の準備ができない)'); await topIn(sel, '機械を足す'); await sel.selectOption(opts[0]); await sheetClose(); await settle(); await until('組', async () => (await groupMembers()).length, (n) => n > t.n, 20_000); }, run: async (t) => {
    await sheetOpen();
    if (t.added) {
      const member = btn(`${t.added}を組から外す`);
      if (!(await member.count()) || !(await groupMembers()).some(m => m.cd === t.added)) throw new Locked('追加した機械がまだ組に出ていない', '組を解く');
      t.sawAdded = true;
      await press(member.locator('xpath=ancestor::div[.//button[normalize-space(.)="組を解く"]][1]').getByRole('button', { name: '組を解く', exact: true }), '組を解く');
    } else await press(btn('組を解く'), '組を解く');
    await sheetClose();
  }, done: async (t) => { const rows = await groupMembers(); return rows.length <= t.n && (!t.added || !rows.some(m => m.cd === t.added)); } },
  { name: '納期の範囲', cat: 'KG', view: 'gantt', pick: async () => ({}), run: async (t) => { // 製番の窓→対象を確認→「納期詳細」→「納期日」→日付
    await drawer.open();
    const target = await P().getByRole('button', { name: /^製番.+の納期詳細を開く$/ }).first().getAttribute('aria-label', { timeout: 3000 }).catch(() => null);
    if (!target) throw new NG('納期詳細の対象製番が選ばれていない');
    t.f = target.slice(2, -'の納期詳細を開く'.length); t.was = await dueOf(t.f); t.day = t.was?.endsWith('15') ? 16 : 15; // 過去の日付は断られるので、来月の15日(か16日)
    await dueStep(t);
  }, retry: (t) => dueStep(t), done: async (t) => (await dueOf(t.f))?.endsWith(String(t.day)), after: async (t) => { if (!t.picked) return; await settle(); if (t.was) await wsql('納期の範囲を元の日付へ', `update "ProductionScheduleGrindingPlanningBoardDueScope" set "dueDate" = $4::date where "csvDashboardId" = $1 and "siteKey" = $2 and fseiban = $3 and "scopeKind" = 'seiban'`, [DASH, C.site, t.f, t.was]); else await wsql('納期の範囲で足した行を消す', `delete from "ProductionScheduleGrindingPlanningBoardDueScope" where "csvDashboardId" = $1 and "siteKey" = $2 and fseiban = $3 and "scopeKind" = 'seiban'`, [DASH, C.site, t.f]); await resetUi(); } },
  special('特別納期の今日中', 'today'), special('特別納期の朝まで', 'overnight'),
  { name: '特別納期の解除', cat: 'KG', view: 'list', pick: pickRowNoSpecial, prep: async (t) => { await specialClick(t.id, '今日中'); await settle(); await until('特別納期', async () => (await ovr(t.id)).special, Boolean, 20_000); }, run: (t) => specialClick(t.id, '今日中'), done: async (t) => (await ovr(t.id)).special == null },
  { name: '片のまとめ', cat: 'K', view: 'list', pick: async (tk) => { // 準備: ガントで分けて、一覧でその製番を出す
    await enter('切削', 'gantt', 'row'); const t = await pickUnsplit(tk); await pieceMake(t); await settle();
    await enter('切削', 'list'); await focusSlip(dec(t.key)[4].trim(), `[data-planning-board-item-id="piece:${t.pieceIds[0]}"]`); return t;
  }, run: async (t) => { for (const id of t.pieceIds) { const cb = P().locator(`[data-planning-board-item-id="piece:${id}"] input[type=checkbox]`); if (!(await cb.count())) throw new Gone('一覧に片の行が出ない'); await topIn(cb, '行のチェック'); await cb.first().check({ timeout: 2000 }); } await qty(`piece:${t.pieceIds[0]}`); await press(btn('まとめる'), 'まとめる'); }, done: async (t) => (await piecesOf(t)).length <= 1, after: (t) => C.burn.add(t.key) },
  { name: '工程の✂', cat: 'K', view: 'gantt', pick: (tk) => pickExistingPiece(tk, true), run: async (t) => press(await findOpBtn(t, /^工程\d+の前で分ける$/), '✂'), done: async (t) => (await ownSplits(t)) > 0, after: (t) => C.burn.add(t.key) },
  { name: '工程の完了', cat: 'K', view: 'gantt', pick: (tk) => pickExistingPiece(tk, true), closeAfter: true, run: async (t) => press(await findOpBtn(t, /^工程\d+を完了にする$/), '工程を完了にする'), done: async (t) => (await opDone(t)) > 0, after: (t) => C.burn.add(t.key) },
  { name: '工程の完了取消', cat: 'K', view: 'gantt', pick: (tk) => pickExistingPiece(tk, true), prep: async (t) => { await press(await findOpBtn(t, /^工程\d+を完了にする$/), '工程を完了にする'); await settle(); await until('工程の完了', () => opDone(t), Boolean, 20_000); await P().keyboard.press('Escape'); }, run: async (t) => press(await findOpBtn(t, /^工程\d+を未完了にする$/), '工程を未完了にする'), done: async (t) => (await opDone(t)) === 0, after: (t) => C.burn.add(t.key) },
  { name: 'テスト棒の復元', cat: 'KG', undoLike: true, view: 'gantt', pick: async () => ({}), prep: async (t) => { t.id = await tbMake(); await tbRemove(t.id); await settle(); await until('消えた', async () => (await tbRow(t.id)).gone, Boolean, 20_000); }, run: (t) => { t.undoAt = Date.now(); return press(btn('↶ 戻す'), '↶ 戻す'); }, done: async (t) => !(await tbRow(t.id)).gone, after: async (t) => { await settle(); await tbClear(t.id); } },
  { name: 'テスト棒の完了取消', cat: 'KG', view: 'gantt', pick: async () => ({}), prep: async (t) => { t.id = await tbMake(); await press((await tbStrip(t.id)).getByRole('button', { name: '完了にする' }), '完了にする'); await settle(); await until('完了', async () => (await tbRow(t.id)).done, Boolean, 20_000); }, run: async (t) => press((await tbStrip(t.id)).getByRole('button', { name: '未完了に戻す' }), '帯の「未完了に戻す」'), done: async (t) => { const r = await tbRow(t.id); return !r.done && !r.gone; }, after: async (t) => { await settle(); await tbClear(t.id); } },
  { name: 'テスト棒の取り外し', cat: 'K', view: 'gantt', pick: async () => ({}), prep: async (t) => { t.id = await tbMake(); await tbDoubleTap(t.id); await P().getByRole('dialog', { name: 'パレット番号' }).getByRole('button', { name: '閉じる' }).click({ timeout: 4000 }).catch(() => {}); await settle(); await until('取り付け', async () => (await tbRow(t.id)).mounted, Boolean, 20_000); }, run: async (t) => { await tbDoubleTap(t.id); }, done: async (t) => !(await tbRow(t.id)).mounted, after: async (t) => { await settle(); await tbClear(t.id); } },
  { name: 'テスト棒の並べ替え', cat: 'KG', view: 'gantt', pick: async () => ({}), prep: async (t) => { t.id = await tbMake(); }, run: async (t) => {
    const c = await grab(`test:${t.id}`), row = await tbRow(t.id);
    const bars = (await laneBars(row.res)).filter((b) => !b.key.startsWith('test:') && !b.pinned && !b.seg && !C.burn.has(b.key) && b.w > 12 && b.x > Math.max(c.x, 205) && b.x + b.w < 1850).sort((a, b) => a.x - b.x);
    const overrides = await rankOverrides(bars.map((b) => b.key));
    // 順位は帯ごとに付くので、テスト棒と同じ帯(特別納期でも投入済みでもない)で、DB でもまだテスト棒より後ろの棒だけ
    const ref = bars.find((b) => { const o = overrides.get(b.key) ?? {}; return band(o) === null && reorderUndone(true, row.rank, o.rank); });
    if (!ref) throw new Gone('同じ機械に並べ替えの相手の棒が無い');
    t.ref = ref.key; await drag(c, reorderDropPoint(c, ref));
  }, done: async (t) => { // 順位の値は1つ目の案の適用・納期順でも変わるので、相手より後ろになったことで見る
    if (!t.ref) return false;
    const [a, b] = await Promise.all([tbRow(t.id), ovr(t.ref)]); return reorderUndone(false, a.rank, b.rank);
  }, after: async (t) => { await settle(); await tbClear(t.id); } },
  { name: '一覧の行の並べ替え', cat: 'KG', view: 'list', pick: pickRowPair, run: (t) => rowDrag(t, 'before'), done: async (t) => { const [a, b] = await Promise.all([ovr(t.id), ovr(t.ref)]); return before({ [t.id]: a.rank, [t.ref]: b.rank }, t.id, t.ref); } },
  { name: '一覧の行の移動', cat: 'KG', view: 'list', pick: pickRowPair, run: (t) => rowDrag(t, 'pane'), done: async (t) => t.to && (await ovr(t.id)).res === t.to, after: (t) => C.burn.add(t.id) },
  { name: '加工時間の切替', cat: 'KG', view: 'single', pick: async () => ({}), run: async (t) => { const g = P().getByRole('group', { name: '所要時間の値' }); const own = (await g.getByRole('button', { name: /^独自の値/ }).getAttribute('aria-pressed')) === 'true'; t.want = own ? 'original' : 'own'; if (await OPS.find((o) => o.name === '加工時間の切替').done(t)) throw new NG('加工時間が切替後と同じ'); await press(g.getByRole('button', { name: own ? /^元の値/ : /^独自の値/ }), t.want === 'own' ? '独自の値' : '元の値'); }, done: async (t) => ((await sql('select source from "ProductionScheduleGrindingPlanningBoardResourceMinutesSource" where "csvDashboardId" = $1 and "siteKey" = $2 and "resourceCd" = $3', [DASH, C.site, C.lane]))[0]?.source ?? 'original') === t.want },
  { name: '全て解除', cat: 'KG', view: 'gantt', pick: async () => ({ saved: (await seiban()).unchecked, proc: PRO[C.cat] }), run: async () => { await drawer.open(); await press(P().getByRole('dialog').getByRole('button', { name: '全て解除', exact: true }), '全て解除'); await sleep(300); await drawer.close(); }, done: async (t) => (await seiban()).unchecked.length > t.saved.length, after: async (t) => { await settle(); await wsql('全て解除を元のチェック一覧へ', 'update "ProductionScheduleGrindingPlanningBoardProcessState" set "uncheckedFseibans" = $4::jsonb where "csvDashboardId" = $1 and "siteKey" = $2 and process = $3', [DASH, C.site, t.proc, J(t.saved)]); await reopen(); } },
  { name: '投入', cat: 'KG', view: 'single2', pick: pickChip, run: enterDrop, done: async (t) => (await ovr(t.key)).entered === true, after: (t) => C.burn.add(t.id) },
  { name: '投入の取り外し', cat: 'KG', view: 'single2', pick: pickChip, prep: async (t) => { await enterDrop(t); await settle(); await until('投入', async () => (await ovr(t.key)).entered, Boolean, 20_000); }, run: async (t) => { const c = await hit(t.key), shelf = await P().locator('[aria-label="製番の棚"]').first().boundingBox({ timeout: 2000 }).catch(() => null); if (!shelf) throw new Gone('製番の棚が画面に無い'); await drag(c, { x: shelf.x + shelf.width / 2, y: shelf.y + shelf.height / 2 }); }, done: async (t) => (await ovr(t.key)).entered === false, after: (t) => C.burn.add(t.id) },
  { name: 'テスト棒の完了の後の上の戻す', cat: 'KG', undoLike: true, view: 'gantt', pick: async () => ({}), prep: async (t) => { t.id = await tbMake(); await press((await tbStrip(t.id)).getByRole('button', { name: '完了にする' }), '完了にする'); await settle(); await until('完了', async () => (await tbRow(t.id)).done, Boolean, 20_000); }, run: () => press(btn('↶ 戻す'), '上の帯の「↶ 戻す」'), done: async (t) => { const r = await tbRow(t.id); return !r.done && !r.gone; /* 期待: 棒は残り、完了だけが戻る(実際は棒の追加が取り消される=製品側の直す候補) */ }, after: async (t) => { await settle(); await tbClear(t.id); } },
];
// ---- 追加の操作の部品 ----
async function dueStep(t) { // 「納期詳細」→「納期日」→日付(保存の間は押せなくなるので、押せない所で止まったらここからやり直せる)
  if (!t.opened) { await press(btn(`製番${t.f}の納期詳細を開く`), '納期詳細'); t.opened = true; }
  await press(P().getByRole('button', { name: /^納期日:/ }), '納期日');
  const dlg = P().getByRole('dialog', { name: '納期日' }); await dlg.waitFor({ timeout: 8000 }).catch(() => { throw new Gone('日付の窓が出ない'); });
  await press(dlg.getByRole('button', { name: '次月' }), '次月');
  await press(dlg.getByRole('button', { name: new RegExp(`^\\d+月${t.day}日$`) }), `${t.day}日`);
  t.picked = true; await sleep(300); await P().keyboard.press('Escape');
  await P().locator('header', { hasText: '製番納期アシスト' }).getByRole('button', { name: '閉じる' }).click({ timeout: 1500 }).catch(() => {}); // 納期詳細の窓を閉じる(幕が残ると後ろの操作が押せない)
  await drawer.close();
}
/** 見えている機械の「1日の稼働時間」の組から1つ選ぶ(今の機械を優先。24H だと「休憩」は押せないので、休憩のときは押せる機械) */
async function capGroup(needBreak) {
  const groups = P().getByRole('group', { name: /の1日の稼働時間$/ }), n = await groups.count(), cands = [];
  for (let i = 0; i < n; i++) { const g = groups.nth(i), lane = (await g.getAttribute('aria-label')).replace('の1日の稼働時間', ''); if (!needBreak || (await g.getByRole('button', { name: '休憩', exact: true }).isEnabled())) cands.push({ g, lane }); }
  const c = cands.find((x) => x.lane === C.lane) ?? cands[0];
  if (!c) throw new NG(needBreak ? '「休憩」が押せる機械(24H でない)が見えていない' : '稼働時間のボタンが見えていない');
  return c;
}
const toastUndo = () => P().locator('div.fixed').filter({ hasText: '完了にしました' }).getByRole('button', { name: '↶ 戻す' });
const pressToast = async (t) => { if (t.verifyChip && (!t.completed || !(await doneOf(t.key)))) throw new Lost('戻す対象のチップが未完了'); try { await press(toastUndo(), '知らせの「戻す」'); } catch (e) { if (e instanceof Locked) t.locked = true; throw e; } };
const groupMembers = () => sql('select "resourceCd" as cd from "ProductionScheduleSameModelResourceMember" where "siteKey" = $1', [C.site]);
const sheetOpen = async () => { if (!(await P().locator('[data-planning-board-value-sheet]').count())) await press(btn(/^品番の値/), '品番の値'); await P().locator('[data-planning-board-value-sheet]').waitFor({ timeout: 15_000 }).catch(() => { throw new Gone('品番の値の表が出ない'); }); };
const sheetClose = () => P().locator('[data-planning-board-value-sheet] button[aria-label="閉じる"]').click({ timeout: 1500 }).catch(() => btn(/^品番の値/).click({ timeout: 1500 }).catch(() => {}));
async function groupDissolve() { await sheetOpen().catch(() => {}); await P().getByRole('button', { name: '組を解く', exact: true }).first().click({ timeout: 2000 }).catch(() => {}); await sheetClose(); }
const dueOf = async (f) => (await sql(`select "dueDate"::text as d from "ProductionScheduleGrindingPlanningBoardDueScope" where "csvDashboardId" = $1 and "siteKey" = $2 and fseiban = $3 and "scopeKind" = 'seiban'`, [DASH, C.site, f]))[0]?.d;
const opDone = async (t) => (await sql('select count(*)::int as n from "ProductionScheduleSessakuPieceOpCompletion" c where c."pieceId" = any($1)', [t.pieceIds]))[0].n;
/** 片と工程の棒を順に開いて、窓の中の re に合うボタンを探す */
async function findOpBtn(t, re) {
  const keys = [t.piece, ...await P().evaluate((id) => [...document.querySelectorAll(`[data-gantt-bar-item^="pieceops:${id}:"]`)].map((e) => e.getAttribute('data-gantt-bar-item')), t.pieceId)];
  for (const k of keys) {
    await stripOpen(k).catch(() => {});
    if (!(await quantityBtn(k).count())) continue;
    await qty(k);
    const b = P().getByRole('button', { name: re }).first();
    if (await b.count()) return b;
    await P().keyboard.press('Escape');
  }
  throw new Gone(`片の窓に ${re} のボタンが出ない(この品に工程の定義が無い)`);
}
async function focusSlip(pn, rowSel) { // 「移動票で製番を探す」にその製造order を読み取らせる(その製番の行を出す)
  await press(P().locator('button[aria-label="移動票で製番を探す"]'), '移動票');
  await P().getByRole('dialog', { name: '製造オーダー番号を読み取る' }).waitFor({ timeout: 10_000 });
  await P().keyboard.type(pn, { delay: 8 }); await P().keyboard.press('Enter');
  await until('その製番の行が出る', () => P().locator(rowSel ? `[data-seiban-focus], ${rowSel}` : '[data-seiban-focus]').count(), (n) => n > 0, 10_000);
}
/** 特別納期の付け外しで使う行: すでに特別納期が付いている行を押すと外れてしまうので、付いていない行を選ぶ */
async function pickRowNoSpecial(taken) {
  const ids = await P().locator('[data-planning-board-item-id]').evaluateAll((rs) => rs.filter((r) => { const c = r.querySelector('input[type=checkbox]'); return c && !c.disabled; }).map((r) => r.getAttribute('data-planning-board-item-id')));
  for (const id of ids) { if (!/^row:/.test(id) || taken.has(id) || C.burn.has(id)) continue; if ((await ovr(id)).special == null) { taken.add(id); return { id }; } }
  throw new NG('特別納期が付いていない押せる行が、一覧に見えていない');
}
function special(name, kind) { return { name, cat: 'KG', view: 'list', pick: pickRowNoSpecial, run: (t) => specialClick(t.id, kind === 'today' ? '今日中' : '朝まで'), done: async (t) => (await ovr(t.id)).special === kind, after: (t) => C.burn.add(t.id) }; }
async function specialClick(id, mode) { // 「特別納期」のモードを押し、行の本体を押し、モードを戻す
  const m = P().getByRole('group', { name: '特別納期' }).getByRole('button', { name: mode, exact: true });
  await press(m, `特別納期 ${mode}`);
  await press(P().locator(`[data-planning-board-item-id="${id}"] .break-words`), '一覧の行の本体');
  for (let k = 0; k < 3 && (await m.getAttribute('aria-pressed').catch(() => null)) === 'true'; k++) { await m.click({ timeout: 1500 }).catch(() => {}); await sleep(300); } // モードを必ず戻す(残ると、ほかの画面の押しが特別納期の付け外しになる)
}
async function pickRowPair(taken) { // 同じ機械の列の中の行を2つ
  const ids = (await rowsOnList()).filter((x) => /^row:/.test(x) && !taken.has(x) && !C.burn.has(x)), panes = new Map();
  for (const id of ids) { const pane = await P().locator(`[data-planning-board-item-id="${id}"]`).first().evaluate((e) => e.closest('[data-resource-code]')?.getAttribute('data-resource-code') ?? null); if (pane) panes.set(pane, [...(panes.get(pane) ?? []), id]); }
  const g = [...panes.values()].find((v) => v.length >= 2);
  if (!g) throw new NG('同じ機械の列に行が2つ見えていない');
  taken.add(g[0]); taken.add(g[1]); return { id: g[0], ref: g[1] };
}
/** 一覧の行の「資源CD …を変更」の所を押してドラッグ(how=before: 同じ列の相手の行の前へ / pane: 別の機械の列へ。t.to に行き先) */
async function rowDrag(t, how) {
  const p = P(), src = await p.locator(`[data-planning-board-item-id="${t.id}"] button[aria-label^="資源CD"]`).first().boundingBox({ timeout: 1500 }).catch(() => null);
  if (!src) throw new Gone('行の「資源CD」のボタンが画面に無い');
  let to;
  if (how === 'before') { const tb = await p.locator(`[data-planning-board-item-id="${t.ref}"]`).first().boundingBox({ timeout: 1500 }).catch(() => null); if (!tb) throw new Gone('相手の行が画面に無い'); to = { x: tb.x + tb.width / 2, y: tb.y + tb.height / 2 - 3 }; /* 相手の行の上半分(中央の少し上)に離すと「前」 */ }
  else {
    const own = await p.locator(`[data-planning-board-item-id="${t.id}"]`).first().evaluate((e) => e.closest('[data-resource-code]')?.getAttribute('data-resource-code'));
    const panes = await p.locator('article[data-resource-code]').evaluateAll((es) => es.map((e) => ({ cd: e.getAttribute('data-resource-code'), r: e.getBoundingClientRect() })).filter((x) => x.r.height > 40 && x.r.top > 80 && x.r.bottom < 1040));
    const current = (await ovr(t.id)).res ?? dec(t.id)[2], other = panes.find((x) => x.cd !== own && x.cd !== current);
    if (!other) throw new Gone('移せる別の機械の列が見えていない');
    t.to = other.cd; to = { x: other.r.x + other.r.width / 2, y: other.r.y + Math.min(30, other.r.height / 2) };
  }
  const { x: sx, y: sy } = await topIn(p.locator(`[data-planning-board-item-id="${t.id}"] button[aria-label^="資源CD"]`), '行の「資源CD」のボタン');
  await p.mouse.move(sx, sy); await p.mouse.down(); await p.mouse.move(sx + 30, sy, { steps: 4 }); await p.mouse.move(to.x, to.y, { steps: 14 }); await sleep(100); await p.mouse.up(); await p.mouse.move(5, 600);
}
async function enterDrop(t) { // 棚のチップを、1台表示の機械の列の上にドラッグして入れる
  const b = await P().getByTestId(t.id).boundingBox({ timeout: 1500 }).catch(() => null), lane = await P().locator('[data-gantt-lane]').first().boundingBox({ timeout: 1500 }).catch(() => null);
  if (!b || !lane) throw new Gone('チップか機械の列が画面に無い');
  const { x, y } = await topIn(P().getByTestId(t.id), '棚のチップ');
  await P().mouse.move(x, y); await P().mouse.down(); await P().mouse.move(x - 8, y - 8, { steps: 3 }); await P().mouse.move(lane.x + lane.width / 2, lane.y + lane.height / 2, { steps: 15 }); await sleep(100); await P().mouse.up(); await P().mouse.move(5, 600);
}
async function pairMake(opened = false) { // 「組」の窓で、まだ組でない品番を2つ選んで「組にする」(opened: すでに窓が開いている続きから)
  if (!opened || !(await P().getByRole('dialog', { name: '組' }).count())) await press(btn('組'), '組');
  const dlg = P().getByRole('dialog', { name: '組' }), opts = dlg.getByRole('group', { name: '品番候補' }).getByRole('button');
  await opts.first().waitFor({ timeout: 20_000 }).catch(() => { throw new Gone('品番候補が出ない'); });
  const free = async () => (await opts.evaluateAll((bs) => bs.map((b, i) => [i, b.innerText.includes('⇄')]))).filter(([, p]) => !p).map(([i]) => i);
  const [i1] = await free(); await press(opts.nth(i1), '組の候補'); await sleep(2800); /* 1つ目を選ぶと、2つ目の候補が読み直される(返事が遅いと2秒以上) */
  const [i2] = (await free()).filter((i) => i !== i1);
  if (i2 === undefined) throw new Gone('組にできる2つ目の品番が出ない');
  await press(opts.nth(i2), '組の候補'); await press(dlg.getByRole('button', { name: '組にする' }), '組にする'); await sleep(300);
  await pairClose(dlg, '組にする');
}
/** 「組」の窓を閉じる。保存中は「閉じる」を押せないので待ち、待った秒と、その間の印を記録に残す */
async function pairClose(dlg, what) {
  const close = dlg.getByRole('button', { name: '閉じる' }), from = Date.now(), indicator = await indicatorNow();
  C.pressedAt = from; // 押せたのはここ。この先の保存待ちは「押せなかった秒」に入れない
  try {
    try { await until('「組」の窓の「閉じる」が押せる', () => close.isEnabled(), Boolean, 60_000); }
    finally { if (C.rec) (C.rec.pairClose ??= []).push({ seconds: toSec(Date.now() - from), indicator }); }
    await press(close, '閉じる'); await dlg.waitFor({ state: 'hidden', timeout: 5000 });
  } catch (e) { throw new Lost(`「${what}」の後、「組」の窓を閉じられない(${scrub(e.message)})`); }
}
const DOC = { // [対象の選び方, 画面での押し方, 保存の確かめ方(DB), 元に戻すか]
  完了: ['機械の別の部品の棒', '棒を押す→「工程のつながり」の「完了にする」', '完了の印(CsvDashboardRow の進捗)', '要(完了を取り消す要求。棒は開き直しで戻す)'],
  チップ完了: ['棚の未完了チップ', 'チップを約0.5秒長押し', '完了の印', '要(完了を取り消す要求)'],
  チップ取消: ['棚の灰色チップ(準備で長押し完了)', 'チップを押す→「未完了に戻す」', '完了の印が無くなる', '不要'],
  知らせの戻す: ['棚の未完了チップ', '長押しで完了→画面下の知らせの「↶ 戻す」', '完了の印が無くなる', '不要'],
  並べ替え: ['同じ機械の別の部品の棒2本(動かす棒と、その前に置く棒)', '棒を左右へドラッグして離す', '個別順位の前後+画面の並びと一致', '不要(順番だけ)'],
  機械の移動: ['同じ機械の棒', '棒を上下へドラッグして別の機械の差し込み線の所で離す', '個別の資源CD', '不要(動いた棒は使い切り)'],
  固定: ['同じ機械の棒', '「固定」を押して青くして棒を押す(終わりに「固定」を戻す)', '固定の印', '不要(使い切り)'],
  固定の解除: ['同じ機械の棒(準備で固定)', '同上', '固定の印が無くなる', '不要(使い切り)'],
  段取り: ['同じ機械の棒(切削)', '棒を押す→「取り付け」→パレット番号 5→「決定」', '取り付けの行とパレット番号', '不要(使い切り)'],
  取り外し: ['同じ機械の棒(準備で取り付け)', '棒を押す→「取り付け」を外す', '取り付けの行が無くなる', '不要(使い切り)'],
  計時の移動: ['計時が始まっている取り付け済みの棒', '棒の頭を右ボタンで右へドラッグ', '計時の開始時刻が動く', '不要'],
  納期順: ['(棒は要らない)', '「納期順」', '画面の並びと個別順位が一致', '不要'],
  案の適用: ['(棒は要らない)', '「並べ替え」→「適用」', '画面の並びと個別順位が一致', '不要'],
  稼働時間: ['同じ機械', '機械の「8H/10H」', '機械の稼働時間', '不要(押すたびに切り替え)'],
  休憩: ['同じ機械', '機械の「休憩」', '休憩で止まるかの印', '不要(押すたびに切り替え)'],
  品番の値: ['(棒は要らない)先頭の品番', '「品番の値」→品番の「1台を増やす」→閉じる', '1台の時間', '不要'],
  テスト棒作る: ['(棒は要らない)', '「＋」→「ここに差し込む」→「差し込む」', 'テスト加工の棒の行が増える', '要(作った棒を「消す」)'],
  テスト棒の名前: ['準備で作った棒', '棒を押す→「名前を書き換える」→候補→「決める」', 'テスト棒の名前', '要(棒を「消す」)'],
  テスト棒の時間: ['準備で作った棒', '棒を押す→「5分長く」', 'テスト棒の分', '要(棒を「消す」)'],
  テスト棒の完了: ['準備で作った棒', '棒を押す→「完了にする」', 'テスト棒の完了日時', '不要(開き直しで戻す)'],
  テスト棒の投入: ['準備で作った棒(切削)', '棒をダブルタップ→パレット窓を閉じる', 'テスト棒の取り付け日時', '要(棒を「消す」)'],
  テスト棒の消去: ['準備で作った棒', '棒を押す→「消す」', 'テスト棒の削除日時', '不要'],
  片の分割: ['021/022 の指示数 2 の棒', '棒を押す→数量のボタン→「2つに分ける」', '片が2つ', '不要(使い切り)'],
  工程の分け: ['準備で分けた片の棒', '棒を押す→数量のボタン→「2工程にする」', '片の工程の分けの行', '不要(使い切り)'],
  工程のまとめ: ['準備で工程を分けた片の棒', '工程の棒を押す→数量のボタン→「まとめる」(口は ops/clear)', '工程の分けの行が無くなる', '不要(使い切り)'],
  片の完了: ['準備で分けた片の棒', '片の棒を押す→「完了にする」', '片の完了の印', '不要(開き直しで戻す)'],
  製番の表示: ['登録欄の4番目', '「製番」の窓→行のチェックを付け外し→閉じる', '未チェックの一覧', '要(チェックを戻す)'],
  製番の順番: ['登録欄の6番目', '「製番」の窓→「上へ」→閉じる', '製番の並び', '要(「下へ」)'],
  製番の登録: ['未登録の製番(完了表示で出す)', '「製番」の窓→「完了表示」→候補を選ぶ→「登録」', '製番の並びに入る', '不要(使い切り)'],
  個別番号: ['一覧の個別指定の番号が付いた行', '行の番号のボタン→「順位を選択」の番号', '個別順位', '不要(同じ順位帯の別番号を選ぶ)'],
  一括の日付: ['一覧の行', '行にチェック→「一括変更」→「+暦日」1日→「適用」', '個別の納期', '不要'],
  一括の資源: ['一覧の行', '行にチェック→「一括変更」→「資源CD ○○へ変更」→「適用」', '個別の資源CD', '不要(使い切り)'],
  着: ['研削で着になっていない品の棒', '棒にマウスを乗せて「次にやる順」を固定→札の「着」', '手押しの着の行', '不要(使い切り)'],
  着の取消: ['同上(準備で着)', '札の「取消・手押」', '手押しの着の行が無くなる', '不要(使い切り)'],
  初工程の着: ['研削の初工程の品の棒', '札の「着」', '初工程の状態=着', '不要(使い切り)'],
  初工程の外: ['同上', '札の「外」', '初工程の状態=外', '不要(使い切り)'],
  初工程の取消: ['同上(準備で外)', '札の「外」をもう一度', '初工程の状態が無くなる', '不要(使い切り)'],
  組の登録: ['(棒は要らない)', '「組」→品番2つ→「組にする」→閉じる', '組が1件増える', '不要'],
  組の解除: ['(棒は要らない)準備で作った組', '「組」→「✕」→閉じる', '組が1件減る', '不要'],
  同型機の追加: ['(棒は要らない)品番の値の表', '「品番の値」→「機械を足す」で機械を選ぶ→閉じる', '同型機の組の行', '要(「組を解く」)'],
  同型機の解除: ['(棒は要らない)準備で作った組', '「品番の値」→「組を解く」→閉じる', '同型機の組の行が減る', '不要'],
  納期の範囲: ['納期詳細ボタンに表示中の製番', '「製番」の窓→行→「納期詳細」→「納期日」→次月→日付(15日か16日)', '製番の納期日', '要(検証場の DB の納期日を元の日付へ書き戻す)'],
  特別納期の今日中: ['一覧の行', '「特別納期」の「今日中」を押す→行の本体を押す→「今日中」を戻す', '特別納期の種類', '不要(使い切り)'],
  特別納期の朝まで: ['一覧の行', '同上(「朝まで」)', '特別納期の種類', '不要(使い切り)'],
  特別納期の解除: ['一覧の行(準備で今日中)', '「今日中」を押す→同じ行の本体をもう一度押す', '特別納期が無くなる', '不要'],
  片のまとめ: ['準備でガントで2つに分けた片(切削021)', '一覧で製番を出す→2つの片にチェック→数量のボタン→「まとめる」', '片が1つに戻る', '不要(使い切り)'],
  '工程の✂': ['準備で分けた片(工程の定義がある品)', '片の窓の「工程Nの前で分ける」(✂)', '片の工程の分けの行', '不要(使い切り)'],
  工程の完了: ['準備で分けた片(工程の定義がある品)', '片の窓の「工程Nを完了にする」', '片の工程ごとの完了の行', '不要(使い切り)'],
  工程の完了取消: ['同上(準備で完了)', '片の窓の「工程Nを未完了にする」', '工程ごとの完了の行が無くなる', '不要(使い切り)'],
  テスト棒の復元: ['準備で作って消した棒', '画面上の「↶ 戻す」', 'テスト棒の削除日時が無くなる', '要(棒を「消す」)'],
  テスト棒の完了取消: ['準備で作って完了した棒', '画面上の「↶ 戻す」', 'テスト棒の完了日時が無くなる', '不要'],
  テスト棒の完了の後の上の戻す: ['準備で作って完了した棒', '画面上の「↶ 戻す」', '棒は残り、完了だけが戻る(期待)', '要(棒を「消す」)'],
  テスト棒の取り外し: ['準備で作って取り付けた棒(切削)', '棒をダブルタップ', 'テスト棒の取り付け日時が無くなる', '要(棒を「消す」)'],
  テスト棒の並べ替え: ['準備で作った棒と、同じ機械の棒', 'テスト棒を左右へドラッグ', 'テスト棒の順位が変わる', '要(棒を「消す」)'],
  一覧の行の並べ替え: ['一覧の同じ機械の列の行2つ', '行の「資源CD」のボタンを押してドラッグし、相手の行の前で離す', '個別順位の前後', '不要'],
  一覧の行の移動: ['一覧の行', '行の「資源CD」のボタンを押してドラッグし、別の機械の列で離す', '個別の資源CD', '不要(使い切り)'],
  加工時間の切替: ['(棒は要らない)1台表示の機械', '「1台」で機械を選ぶ→「元の値/独自の値」', '加工時間の出どころの行', '不要(押すたびに切り替え)'],
  全て解除: ['(棒は要らない)', '「製番」の窓→「全て解除」→閉じる', '未チェックの一覧', '要(検証場の DB の未チェック一覧を元へ書き戻し、開き直す)'],
  投入: ['棚の未完了チップ(2台表示の「入れた分」)', '1台表示→2台→「入れた分」→棚のチップを機械の列へドラッグ', '個別の投入の印', '不要(使い切り)'],
  投入の取り外し: ['準備で投入したチップの棒', '「入れた分」の棒を製番の棚へドラッグ', '個別の投入の印が無くなる', '不要(使い切り)'],
};
const EXCLUDED = [ // [API の口, 入らない理由(人の操作でない物だけ)]
  ['POST completion-blinks/dismiss', '自動: 完了した棚のチップの点滅が消えるときに画面が自分で送る'],
  ['POST pieces/auto-unit-split', '自動: 夜の処理(サーバーのスケジューラ)だけが呼ぶ'],
  ['POST pieces/ops/merge(工程の棒どうしのまとめ)', '画面に押す所が無い: api 関数と makeOpMerge の経路はあるが、呼び出す部品が無い(onOpMerge の呼び出し元が0件)。人の操作ではなく、「工程のまとめ」は ops/clear'],
  ['PUT resource-order(一覧の行の入れ替え)の一部', '「一覧の行の並べ替え」に入れた。ガントの案の適用・納期順も同じ口と推定'],
];
// 各操作が使う API の口(呼び出し元のコードからの推定。流して確かめた物ではない)

// ---- 実行 ----
const R = { mode: MODE, delaySeconds: DELAY / 1000, started: new Date().toISOString(), ops: OPS.map((o) => ({ name: o.name, cat: o.cat, view: o.view, doc: DOC[o.name], port: PORTS[o.name] })), excluded: EXCLUDED, O: {}, C: {}, done: [], remaining: [], stopped: false, dbWrites: [] };
// 番号は最初の59操作の並びで固定(後から操作を足しても、既存の番号は変わらない。足した操作の番号は 10000 から)
const N = OPS.length, N0 = 59, cid = (i, j) => (i < N0 && j < N0 ? i * N0 + j + 1 : 10000 + i * 100 + j), label = (id) => `C${String(id).padStart(4, '0')}`;
/** 「続けて」の対象: 1つずつで ○ になった操作(ELIG=名,名 で差し替え) */
const ELIG = new Set((ARG.ELIG ?? '完了,チップ完了,チップ取消,知らせの戻す,並べ替え,機械の移動,固定,固定の解除,段取り,取り外し,計時の移動,納期順,案の適用,稼働時間,休憩,品番の値,テスト棒作る,テスト棒の名前,テスト棒の時間,テスト棒の完了,テスト棒の投入,テスト棒の消去,テスト棒の復元,テスト棒の取り外し,テスト棒の並べ替え,片の分割,工程の分け,工程のまとめ,片の完了,片のまとめ,工程の✂,工程の完了,製番の表示,製番の順番,個別番号,一括の日付,一括の資源,同型機の追加,同型機の解除,納期の範囲,特別納期の今日中,特別納期の朝まで,特別納期の解除,全て解除,初工程の着,初工程の外,初工程の取消,組の登録').split(','));
/** 対象の組を、毎回同じ混ぜ方(番号の SHA-1 順)で並べ、SHARD=k/m の k 番目の分だけ取り、DONE の済みを除く */
function cPlan() {
  const all = []; let outOfScope = 0;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) { if (!ELIG.has(OPS[i].name) || !ELIG.has(OPS[j].name)) { outOfScope++; continue; } if (!wantC(i, j)) continue; all.push({ i, j, id: cid(i, j), h: createHash('sha1').update(`C${cid(i, j)}`).digest('hex') }); }
  all.sort((a, b) => (a.h < b.h ? -1 : 1));
  const [k, m] = (ARG.SHARD ?? '1/1').split('/').map(Number);
  const done = new Set(); if (ARG.DONE) { try { for (const l of fs.readFileSync(ARG.DONE, 'utf8').split('\n')) { const x = l.trim(); if (!x) continue; try { done.add(JSON.parse(x).id); } catch { done.add(x); } } } catch (e) { console.log(`DONE ファイルを読めない(${e.message.slice(0, 60)})。済みなしで進める`); } }
  const mine = all.filter((_, idx) => idx % m === k - 1), todo = mine.slice(Number(ARG.OFFSET ?? 0)).filter((x) => !done.has(label(x.id))); // OFFSET=n: この分の先頭 n 通りは済み(混ぜた並びの先頭から)
  const rep = Number(ARG.REPEAT ?? 1); // REPEAT=n: 同じ組を n 回流す(長い待ちが毎回出るかを見る)
  return { all: all.length, outOfScope, mine: mine.length, todo: Array.from({ length: rep }, () => todo).flat(), skippedDone: mine.length - todo.length };
}
const wantC = (i, j) => !SEL.length || SEL.some((s) => {
  const m = s.match(/^C(\d+)-C(\d+)$/); if (m) return cid(i, j) >= +m[1] && cid(i, j) <= +m[2];
  if (/^C\d+$/.test(s)) return cid(i, j) === +s.slice(1);
  if (s === 'C') return true;
  const [p, r] = s.split(':'); if (p !== 'C' || !r) return false;
  const [x, y] = r.split('-'); return (x === '*' || x === OPS[i].name) && (y === '*' || y === OPS[j].name);
});
const wantO = (i) => !SEL.length || SEL.some((s) => s === 'O' || (s.startsWith('O:') && s.slice(2).split(',').some((x) => x === '*' || x === OPS[i].name || (x.endsWith('*') && OPS[i].name.startsWith(x.slice(0, -1))))));
const WAITING = /保存中|処理中|お待ち/;
const cats = (a, b) => (a.cat.includes('K') && b.cat.includes('K') ? '切削' : a.cat.includes('G') && b.cat.includes('G') ? '研削' : null);
const toSec = (ms) => Math.round(ms / 100) / 10;

/** 押した後、書き込みの要求が出て、その返事が全部返るまで(盤面の読み直しは待たない。DB は別に確かめる) */
async function quietAfter(wb) {
  await sleep(700);
  await until('書き込みの返事', async () => { const w = C.net.writes.slice(wb); return w.every((x) => x.status !== null) && Date.now() - C.net.last >= 500; }, Boolean, 25_000).catch(() => {});
}
/** 押した後も開いたままになる窓を閉じる(開いたままだと、押し直し・後片付け・次の組が窓に覆われる) */
const closeWindow = async (op) => { if (op.closeAfter) await P().keyboard.press('Escape'); };
/** 操作を1回押して、受け付けられたか(ok)・待たせた(wait)・断った(refused)・消えた(gone/silent)を返す。窓は、中の文言を読み終えてから閉じる */
async function attempt(op, t, retry = false) {
  try { return await pressOnce(op, t, retry); } finally { await closeWindow(op); }
}
/** 一覧の全行の、個別指定の番号と特別納期の表示を1回で読む */
const rowsShown = () => P().locator('[data-planning-board-item-id]').evaluateAll((rs) => rs.map((r) => ({
  id: r.dataset.planningBoardItemId, rank: r.querySelector('button[aria-label$="の個別指定"]')?.textContent.trim() ?? '',
  special: [...r.querySelectorAll('span')].map((s) => s.textContent.trim()).find((x) => x === '今日中' || x === '朝まで') ?? '',
}))).catch(() => []);
/** from から、最後に試した操作を押せた時までの秒(押した後に保存が静まるのを待つ時間は入れない)。押せずに終わったときは今まで */
const pressWait = (from) => toSec((C.pressedAt ?? Date.now()) - from);
async function pressOnce(op, t, retry) {
  C.pressedAt = null;
  C.net.finishAttempt?.();
  const nb = await texts(), wb = C.net.writes.length, rec = C.rec;
  const evidence = rec && { retry, at: Date.now(), ownRequest: false };
  if (rec) (rec.attempts ??= []).push(evidence);
  if (rec) C.net.finishAttempt = () => {
    C.net.finishAttempt = null;
    evidence.sent = C.net.writes.slice(wb).map(({ r, at, method, status }) => {
      const path = new URL(r.url()).pathname;
      const own = isOwnRequest(op.name, t, { method, path, body: payload(r) });
      return { at, method, path: routeName(r), status, own };
    });
    evidence.ownRequest = evidence.sent.some(x => x.own);
    if (evidence.primary) rec.ownRequest = evidence.ownRequest;
  };
  if (rec?.input) C.watch = { index: rec.attempts.length - 1, t };
  const aim = shownAim(op.name, t), before = aim ? await rowsShown() : [];
  try { await (retry && op.retry ? op.retry(t) : op.run(t)); } catch (e) {
    if (e instanceof Locked) return { kind: 'wait', how: `押せない(${e.message})`, part: e.what, ind: await indicatorNow() };
    if (/Timeout/.test(String(e.message)) && /element is not enabled|waiting for element to be visible, enabled/.test(String(e.message))) return { kind: 'wait', how: '押せない(ボタンが有効にならない)', part: 'ボタン(有効にならない)', ind: await indicatorNow() };
    if (e instanceof Lost) return { kind: 'refused', text: scrub(e.message) };
    if (e instanceof Gone || /Timeout|Target|closed/.test(String(e.message))) return { kind: 'gone', text: reason(e) };
    throw e;
  } finally { C.watch = null; }
  C.pressedAt ??= Date.now();
  if (C.rec) (C.rec.presses ??= []).push({ at: Date.now(), retry, waiting: (await texts()).some(x => WAITING.test(x)), busy: !!(await busy()) });
  const [, after] = await Promise.all([quietAfter(wb), aim ? sleep(700).then(rowsShown) : []]);
  const na = (await texts()).filter((x) => !nb.includes(x)), sent = C.net.writes.slice(wb), bad = sent.filter((w) => w.status >= 400);
  if (rec) evidence.countAtDecision = sent.length;
  if (na.some((x) => REFUSAL.test(x)) || bad.length) return { kind: 'refused', text: scrub(na.join(' / ')) || `HTTP ${bad.map((w) => w.status)}` };
  const b = await busy(), ind = na.find((x) => WAITING.test(x)) ? `文言「${scrub(na.filter((x) => WAITING.test(x)).join(' / '))}」` : b ? `くるくる等の印(${scrub(b)})` : null;
  if (sent.length) { if (rec) evidence.ok = true; return { kind: 'ok', indicator: ind }; } // 押せて、自分の保存中の表示が出た=受け付けた(待たされたのではない)
  return { kind: 'silent', ind, shown: shownReaction(op.name, t, before, after) }; // 書き込みが出なかった。印(ind)があっても、実際に保存されるまでは待ちとは決めない(別の所の aria-busy を拾うことがある)
}
/** 今、画面に「待っている」と分かる印(くるくる・保存中の文言)が出ているか */
const indicatorNow = async () => { const dlg = await P().getByRole('dialog').count(); const b = (await busy()) ?? (dlg ? '窓が開いている(後ろの操作は受けない)' : null), tx = (await texts()).filter((x) => WAITING.test(x)); return tx.length ? `文言「${scrub(tx.join(' / '))}」` : b ? `くるくる等の印(${scrub(b)})` : null; };
const confirmed = (op, t) => until(`${op.name}の保存`, () => op.done(t), Boolean, Number(ARG.CONFIRM ?? 12) * 1000).then(() => true, () => false); // 書き込みの返事は済んでいるので、DB は数秒で変わる(既定12秒)

const prefLane = () => 'row';
const firstCat = (o) => (o.cat.includes('K') ? '切削' : '研削');
const reset = () => { C.ranks.clear(); C.flipH = C.flipB = C.nth = 0; C.tbTaken = new Set(); };

/** 操作を1つずつ(O)。○・×(アプリの動き)・流せず(対象が無い等)のどれかを R.O に残し、○以外は投げる */
async function runOne(i) {
  const op = OPS[i], cat = firstCat(op), ph = {}, lap = async (k, fn) => { const t = Date.now(); try { return await fn(); } finally { ph[k] = toSec(Date.now() - t); } };
  const rec = (R.O[op.name] = { mark: '流せず', phases: ph }), tsvLines = () => { try { return fs.readFileSync(`${OUT}/ops.tsv`, 'utf8').split('\n').filter(Boolean); } catch { return []; } }, n0 = tsvLines().length;
  const opmap = async () => { await sleep(1500); const bd = [...new Set(tsvLines().slice(n0).map((l) => l.split('\t')[0]))]; rec.bd = bd; console.log(`OPMAP\t${op.name}\t${rec.mark}\t${bd.join(',')}`); };
  try {
    await tbLeftGone(); await lap('表示', () => enter(cat, op.view, prefLane(op))); reset();
    const t = await lap('対象', async () => (await op.pick?.(new Set())) ?? {});
    await lap('準備', async () => { await op.prep?.(t); await settle(); await enter(cat, op.view, prefLane(op)); });
    const t0 = Date.now(), wb = C.net.writes.length;
    let r = await lap('押す+返事', () => attempt(op, t));
    if (r.kind === 'wait' && !r.executed) { // 押せない=待たせた: 2秒おきに最大30秒やり直す(待った秒を残す)
      rec.wait = r.how; const w0 = Date.now();
      await lap('待ち', async () => { while (Date.now() - w0 < 30_000) { await sleep(2000); const x = await attempt(op, t, true); if (x.kind !== 'wait') { r = x; rec.waitSeconds = pressWait(w0); return; } } r = { kind: 'wait-forever', text: `${rec.wait}。30秒待っても押せるようにならない` }; });
    }
    rec.sent = C.net.writes.slice(wb).map((w) => `${w.method} ${w.status}`).join(',');
    if (r.indicator) rec.indicator = r.indicator;
    const ok = r.kind === 'ok' && (await lap('DB確認', () => confirmed(op, t)));
    rec.seconds = toSec(Date.now() - t0); rec.kind = r.kind; rec.text = r.text ?? r.how;
    await lap('後始末', async () => { await settle(); await op.after?.(t); });
    if (ok) { rec.mark = '○'; await opmap(); if (rec.waitSeconds != null) rec.text = `待たせた(${rec.wait})→${rec.waitSeconds}秒後に受け付けられ、保存された`; else if (rec.indicator) rec.text = `受け付け・保存。保存中の表示: ${rec.indicator}`; if (t.fz) rec.text = `${rec.text ?? ''} 「並べ替え」を押してから案の比較が出るまで ${t.fz}秒(この間は画面が固まる)`; return; }
    if (r.kind === 'gone') { rec.mark = '流せず'; rec.text = r.text; throw new Error(`流せず: ${r.text}`); }
    rec.mark = '×'; await opmap(); rec.text = r.text ?? r.how ?? (r.kind === 'ok' ? `押して書き込みも成功したが、DB に期待の値が入らない(${t.why ?? ''})` : r.kind === 'silent' ? '押しても書き込みが出ない' : r.kind);
    await shot(C.dev, `O-${i + 1}`, 'x');
    throw new Error(`期待外: ${op.name}を単独で押したが ${r.kind}: ${rec.text}(書き込み ${rec.sent || 'なし'})`);
  } catch (e) {
    if (VERBOSE) console.log(`     [raw] ${String(e.message).replace(/[A-Za-z0-9+/=_-]{24,}/g, '…').slice(0, 700)}`);
    if (rec.mark === '○' || /^期待外|^流せず/.test(e.message)) throw e;
    rec.mark = '流せず'; await opmap().catch(() => {}); rec.text = `${e instanceof NG || e instanceof Gone || e instanceof Locked ? '' : '台本のエラー: '}${reason(e)}`;
    throw new Error(`流せず: ${rec.text}`);
  }
}

/** 続けて(C): op1 を押し終えたら 0.3 秒後に op2。表示が違う組は、人と同じく2つ目の前に表示を切り替える */
// 準備が済んだ時点で保存先の値が決まっている操作だけ。テスト棒作るの done は棒を使用済みにする。
async function prepare(op, tk) {
  for (;;) {
    const size = tk.size, t = await op.pick(tk);
    await op.prep?.(t); await settle();
    if (op.name === 'テスト棒作る') return t;
    if (op.name === '全て解除' && (await seiban()).ord.every((f) => t.saved.includes(f))) throw new NG('すでに全て解除済み');
    if (op.name === '並べ替え') t.after = false; // 右の棒を左の棒の前へ
    if (op.name === '稼働時間' || op.name === '休憩') {
      if (op.name === '休憩' ? t.flip % 2 : ((await capacity(t.lane))?.h ?? 8) !== t.want) return t;
      throw new NG('対象の機械がすでに操作後の値');
    }
    else if (/^(納期順|案の適用|知らせの戻す|製番の表示|製番の順番|製番の登録|一括の資源|同型機の追加|納期の範囲|加工時間の切替)$/.test(op.name) || !(await op.done(t))) return t;
    if (size === tk.size || op.prep) throw new NG('操作後と同じ値の対象しか無い');
  }
}

const CANCEL = { 個別番号: '納期順', 固定: '固定の解除' };
function classify(rec) {
  const one = (r) => {
    const mark = r.mark.slice(-1), saved = r.db2 || r.d2;
    if (r.http || /盤面を読めない\(5\d\d\)/.test(r.text) || r.second === 'refused' || r.refused || /^(準備|1つ目)の操作が断られた$/.test(r.why)) return ['不具合候補', r.http ? 'HTTP ' + r.http : '操作を断られた'];
    if (r.stuck) return ['不具合候補', '前の保存が終わらない'];
    if (r.miss || r.script || /Timeout|秒たっても|待ち切れ/.test(r.text)) return ['台本不備', r.miss ? '別の物に覆われた' : '台本のエラーか待ち不足'];
    if (mark === '▲' && r.second === 'silent' && r.db2 && r.b !== '納期順' && r.b !== '案の適用') return ['台本不備', '観測内に送信なし。画面の反応は未判定'];
    if (mark === '▲' || (saved && r.waitSeconds != null && !r.lockIndicator)) return ['不具合候補', '待つ印が無い'];
    if (r.db1 === false && CANCEL[r.a] === r.b && saved && !r.different) return ['合格', '後の操作が前を打ち消す組'];
    if (mark === '○' || (mark === '△' && r.lockIndicator && saved)) return ['合格', mark === '○' ? '保存された' : '表示を見て待った後に保存された'];
    if (/意味が変わる組|すでに最善|もう最善|未登録の候補が出ない|組にできる|工程の定義が無い|足せる機械が選択肢に無い|変更先の資源が選べない|移せる別の機械/.test(r.text) || r.noTarget) return ['流せず', '対象が無いか条件が変わった'];
    if (r.db1 === false && r.second !== 'gone') return ['不具合候補', '1つ目が保存されない'];
    if (r.second === 'gone' || r.second === 'wait-forever' || mark === '―') return ['台本不備', '押す所が無いか待ち不足'];
    return ['不具合候補', '押したのに保存されない'];
  };
  let result = one(rec);
  if (rec.first) {
    const first = one(rec.first);
    if (first[0] === '不具合候補' && result[0] !== first[0]) result = [first[0], '1回目だけ ' + first[1]];
    else if (result[0] === '合格' && (first[0] !== '合格' || first[1].includes('打ち消す'))) result = first;
  }
  [rec.kubun, rec.kubunWhy] = result;
}

/** 続けて(C)を1通り: op1 を押し終えたら 0.3 秒後に op2。表示が違う組は、人と同じく2つ目の前に表示を切り替える。結果の記録を返す(投げない) */
async function runPairOnce(i, j) {
  const A = OPS[i], B = OPS[j], rec = { a: A.name, b: B.name }, t00 = Date.now();
  let t1, t2;
  C.rec = rec;
  if ([2438,2440,729,760].includes(cid(i,j))) rec.lanes = [];
  if ([675,246,651,729,760].includes(cid(i,j))) { rec.input = true; C.net.begin(); }
  try {
    const cc = cats(A, B), cA = A.catPref ? '切削' : (cc ?? firstCat(A)), cB = B.catPref ? '切削' : (cc ?? firstCat(B)), same = cA === cB && A.view === B.view; // 完了の系は、研削だと前工程の着が要って断られるので、相手が研削だけでも切削で押す
    await tbLeftGone(); reset();
    const tk = new Set(), lp = (w) => { if (VERBOSE) console.log(`     [lap] ${w} +${toSec(Date.now() - t00)}s`); };
    // 表示が違う組は、2つ目(後で押す方)の準備を先にして、1つ目の表示へ移ってから準備し、そのまま1つ目を押す(戻りの表示替えで一覧の行などが外れるのを避ける。人もこの順で準備できる)
    let laneA, laneB;
    const prepA = async () => { await enter(cA, A.view, prefLane(A, B)); laneA = C.lane; lp('1つ目の表示'); t1 = await prepare(A, tk); };
    const prepB = async () => { if (!same) { await enter(cB, B.view, prefLane(A, B)); } laneB = C.lane; t2 = await prepare(B, tk); };
    if (same) { if (A.undoLike) { await prepB(); await prepA(); } else { await prepA(); await prepB(); } } else { await prepB(); await prepA(); rec.switched = `${cA}/${A.view}→${cB}/${B.view}`; }
    await settleAll(); await resetUi(); lp('盤面の読み直しが全部済んだ(ここから押す。押す前の影響を残さない)');
    delete t1.why; delete t2.why;
    if (A.name === '固定' && B.name === '固定の解除' && t1.key !== t2.key) rec.different = true;
    if (B.name === '知らせの戻す' && ['完了', 'チップ完了', '片の完了'].includes(A.name)) t2.verifyChip = true;
    if (A.name === '個別番号' && B.name === '個別番号') rec.sameLane = ((await ovr(t1.id)).res ?? dec(t1.id)[2]) === ((await ovr(t2.id)).res ?? dec(t2.id)[2]);
    const notices = await texts();
    // 1つ目(前の操作の影響で押せなければ20秒まで待つ)
    const ta = rec.aAt = Date.now(); let ra = await attempt1(A, t1); if (ra && VERBOSE) console.log(`     [1つ目の最初の失敗] ${A.name}: ${String(ra).slice(0, 200)}`);
    for (let k = 0; ra && /押せない/.test(ra) && Date.now() - ta < 20_000; k++) { await sleep(2000); await closeWindow(A); try { await (A.retry ? A.retry(t1) : A.run(t1)); ra = null; } catch (e) { if (e instanceof Locked) ra = e.message; else if (e instanceof Gone) ra = e.message; else throw e; } }
    const tEnd = Date.now(); lp('1つ目を押した');
    if (ra) { rec.refused = (await texts()).some((x) => !notices.includes(x) && REFUSAL.test(x)); C.rec = null; rec.mark = '―'; rec.text = `流せず: 1つ目が押せない(${ra})`; await closeWindow(A); await after2(A, t1, B, t2); return rec; }
    let waitingInWindow = false;
    if (A.closeAfter) { waitingInWindow = (await texts()).some(x => WAITING.test(x)); await closeWindow(A); } // 開いた窓を閉じてから2つ目へ。窓の中の「保存中…」は閉じる前に読む
    if (!same) { await ensure(cB, B.view, true); C.lane = laneB; }
    await sleep(Math.max(0, 300 - (Date.now() - tEnd)));
    const beforeB = await texts();
    if (rec.sameLane != null) rec.firstShownBeforeB = await P().locator(`[data-planning-board-item-id="${t1.id}"] button[aria-label$="の個別指定"]`).evaluateAll(bs => bs[0]?.textContent.trim());
    rec.refused = beforeB.some((x) => !notices.includes(x) && REFUSAL.test(x));
    if (A.name === '同型機の追加' && B.name === '同型機の解除') t2.added = t1.cd;
    rec.waitingBeforeB = waitingInWindow || beforeB.some(x => WAITING.test(x));
    const tb = rec.bAt = Date.now(); let rb = await attempt(B, t2), waited = null, lockInd = null, part = null;
    const waitMax = Number(ARG.WAITMAX ?? ([A, B].some((x) => x.name.startsWith('テスト棒')) ? 120 : 60)); // テスト加工の棒は、前の保存が終わるまで押せない時間が長い
    if (rb.kind === 'wait' && !rb.executed) { // 押せない: 2秒おきに同じ操作を試す(最大 waitMax 秒)
      part = rb.part; lockInd = rb.ind;
      while (Date.now() - tb < waitMax * 1000) { await sleep(2000); const x = await attempt(B, t2, true); if (x.kind !== 'wait' || x.executed) { rb = x; waited = pressWait(tb); break; } }
      if (waited === null) rb = { kind: 'wait-forever' };
    }
    rec.attempts.at(-1).primary = true;
    if (rb.indicator) rec.indicator = rb.indicator; lp('2つ目を押した');
    await settle(); lp('落ち着く');
    rec.refused ||= (await texts()).some((x) => !notices.includes(x) && REFUSAL.test(x));
    if (t2.added) rec.addedBeforeDissolve = !!t2.sawAdded;
    const pairN = t2.n, pairBase = pairCountBase(A.name, B.name, pairN);
    if (pairBase !== null) t1.n = t2.n = ['ok', 'silent', 'wait'].includes(rb.kind) ? pairBase : pairN; // 件数は2つとも押した後に見る。2つ目も受け付けられたら2組分、だめなら1組分の増減を期待する
    let d1 = t2.added ? rec.addedBeforeDissolve : await confirmed(A, t1), stuck = false; const d2 = ['ok', 'silent', 'wait'].includes(rb.kind) ? await confirmed(B, t2) : null;
    if (t1.why) rec.orderCheck = t1.why;
    if (t2.why) rec.orderCheckB = t2.why;
    if (A.name === '品番の値') rec.laneChanged = t1.selectedLane !== C.lane;
    if (rec.sameLane != null) rec.ranks = await Promise.all([t1, t2].map(async t => ({ wanted: t.n, before: t.was, after: (await ovr(t.id)).rank, shown: await P().locator(`[data-planning-board-item-id="${t.id}"] button[aria-label$="の個別指定"]`).first().evaluateAll(bs => bs[0]?.textContent.trim()) })));
    if (rb.kind !== 'silent') C.rec = null;
    if (rb.kind === 'gone') {
      if (rec.input) await collectInput(rec);
      C.net.finishAttempt?.();
    }
    Object.assign(rec, { second: rb.kind, db1: d1, db2: d2, waitSeconds: waited, lockedPart: part, lockIndicator: lockInd });
    // 2つ目の「↶ 戻す」が、保存済みの1つ目を戻したか(通信と DB の両方で見る)
    const undidA = async () => B.name === 'テスト棒の復元' && !rec.http && !rec.refused && undidFirst(A.name, t1, t2, C.net.writes.filter((w) => w.at >= ta).map(({ r, at, end, method, status }) => ({ at, end, method, status, path: new URL(r.url()).pathname, body: payload(r) }))) && (A.undone ? await A.undone(t1) : !(await A.done(t1))) && !(await B.done(t2));
    let undone = false; // 押し直す前に戻っていた(押し直しで出た要求は証拠にしない)
    if (rb.kind === 'ok') rec.mark = d1 && d2 ? (waited === null ? '○' : lockInd ? '△' : '▲') : '×';
    else if (rb.kind === 'silent') {
      let mark = rb.ind ?? rb.shown ?? null; // 待っている印か、押した行の表示がねらいの値に変わったこと
      rec.waitSeconds = d2 ? waited ?? toSec(Date.now() - tb) : null; rec.lockedPart = mark ? `(観測内に送信なし。印: ${mark})` : '(観測内に送信なし)'; rec.lockIndicator = mark;
      if (!d2) { // 最初の確認では保存を確認できなかった。前の保存が続いている間は順番を待っているので、全部終わるまで待って見直す(途中で押し直すと、入れる・外すが裏返る)
        await until('前の保存の終わり', async () => Date.now() - C.net.last >= 2000 && writesDone(), Boolean, 120_000).catch(() => { stuck = true; });
        if (!d1 && !t2.added) rec.db1 = d1 = await confirmed(A, t1); // 待つ間に1つ目も保存されていることがある
        if (await confirmed(B, t2)) { rec.waitSeconds = waited ?? toSec(Date.now() - tb); rec.d2 = true; }
        undone = !stuck && !rec.d2 && await undidA();
        // それでも保存されていなければ、使う人と同じく2秒おきに押し直して、受け付けられるまでの秒を測る(最大30秒)
        for (const from = Date.now(); !stuck && !rec.d2 && !undone && Date.now() - from < 30_000;) {
          await sleep(2000);
          const x = await attempt(B, t2, true);
          if (x.kind === 'ok' && (await confirmed(B, t2))) { rec.waitSeconds = pressWait(tb); rec.lockedPart = '(初回の観測内に送信なし・再試行後に保存確認)' + (rb.ind ? `印: ${rb.ind}` : ''); rec.d2 = true; rec.lockIndicator = mark = rb.ind ?? null; break; } // 押し直しで保存できたときは、最初の表示の変化を受け付けの証拠にしない
          if (x.kind === 'refused' || x.kind === 'gone') { rec.second = x.kind; rec.text = x.text; break; }
        }
        if (pairBase !== null && rec.d2 && !d1) rec.db1 = d1 = await confirmed(A, t1); // 2組分の件数は、2つ目が押し直しで保存されて初めてそろう
      }
      rec.mark = (d2 || rec.d2) && d1 ? (mark ? '△' : '▲') : '×';
      if (rec.mark === '×' && stuck) { rec.stuck = true; rec.text = '前の保存が120秒たっても終わらない'; }
    }
    else if (rb.kind === 'gone' && /すでに最善/.test(rb.text ?? '')) { rec.mark = '―'; rec.text = `流せず: 並べ替えの案が出ない(前の操作で、もう最善の並びになっている)`; }
    else if (rb.kind === 'gone') { rec.mark = '×'; rec.text = rb.text; if (!(await soloOk(B))) { rec.mark = '―'; rec.text = `流せず: ${B.name}は単独でも押せない(${rb.text})`; } }
    else { rec.mark = '×'; rec.text = rb.text ?? (rb.kind === 'wait-forever' ? `押せないまま(${part})${waitMax}秒待っても押せるようにならない` : rb.kind); }
    if (pairBase !== null && rec.mark === '×' && !d1 && !d2 && !rec.d2) { t1.n = t2.n = pairN; rec.db1 = d1 = await confirmed(A, t1); } // 2つ目が保存されなかったので、1つ目は1組分で見直す(× のまま、理由だけ正しくする)
    if (t1.why) rec.orderCheck = t1.why;
    if (t2.why) rec.orderCheckB = t2.why;
    lp('保存の確認'); rec.text ??= rb.text; rec.seconds = toSec(Date.now() - ta);
    C.rec = null;
    if (t2.added && (d2 || rec.d2)) t1.dissolved = true;
    if (rec.mark === '×' && B.name === 'テスト棒の復元' && ['納期順', '案の適用', 'テスト棒作る'].includes(A.name) && d1 && !rec.http && !rec.refused && rb.kind === 'ok' && !d2 && rec.requests?.some(r => r.start >= t2.undoAt && r.method !== 'GET' && r.status >= 200 && r.status < 300 && (/\/resource-order(\/bulk)?$/.test(r.path) || (r.method === 'DELETE' && r.path.includes('/test-bars/')))) && !rec.requests.some(r => r.start >= t2.undoAt && r.path.endsWith('/restore'))) { rec.mark = '―'; rec.text = `流せず: 2つ目の「↶ 戻す」は直前の操作(1つ目)を戻す物なので、復元要求が出ず別の履歴を操作(意味が変わる組)`; }
    if (rec.mark === '×' && (undone || (rb.kind === 'ok' && await undidA()))) { rec.mark = '―'; rec.text = '流せず: 2つ目の「↶ 戻す」は、保存済みの1つ目を戻した(1つ目を戻す要求の成功と DB で確認。意味が変わる組)'; }
    if (rec.mark === '×') { rec.why = `1つ目 ${d1 ? '保存された' : '保存されず'}・2つ目 ${rb.kind}${rec.d2 ? '・再試行後に保存確認' : d2 === null ? '' : d2 ? '・保存された' : '・保存されず'}`; }
    if (rec.mark === '×' || rec.mark === '▲') await shot(C.dev, `${A.name}-${B.name}`, rec.mark === '×' ? 'x' : 'lock');
    if (rec.input && !('observation' in rec)) await collectInput(rec);
    C.net.finishAttempt?.();
    await after2(A, t1, B, t2);
  } catch (e) {
    if (e instanceof Lost) { rec.mark = '×'; rec.text = scrub(e.message); rec.why = rec.aAt ? '1つ目の操作が断られた' : '準備の操作が断られた'; C.rec = null; await (rec.aAt ? after2(A, t1, B, t2) : settle()).catch(() => {}); rec.total = toSec(Date.now() - t00); return rec; }
    const known = e instanceof NG || e instanceof Gone || e instanceof Locked;
    rec.noTarget = e instanceof NG && !/ボタンが出ない|選択肢が出ない|秒たっても|盤面を読めない/.test(e.message);
    rec.mark = '―'; rec.script = !known; rec.text = `${known ? '流せず: ' : '台本のエラー: '}${reason(e)}`;
    await settle().catch(() => {});
  } finally {
    C.rec = null;
    if (rec.input && !('observation' in rec)) await collectInput(rec);
    C.net.finishAttempt?.(); C.net.flow = null;
    if (rec.lanes) await C.net.parsed;
  }
  rec.total = toSec(Date.now() - t00);
  return rec;
}
/** ×が出たら、新しい表示に開き直して同じ組をもう1回だけ流し、2回とも残す(×× / ×○ …) */
async function runPairFull(i, j) {
  const t0 = Date.now(), r1 = await runPairOnce(i, j); r1.total = toSec(Date.now() - t0);
  if (r1.mark !== '×') return r1;
  await tbLeftGone().catch(() => {}); await reopen().catch(() => {}); C.cat = C.view = null;
  const t1 = Date.now(), r2 = await runPairOnce(i, j); r2.total = toSec(Date.now() - t1);
  if (r2.mark === '×') { await tbLeftGone().catch(() => {}); await reopen().catch(() => {}); C.cat = C.view = null; } // 断られた後は盤面が書き込みを止めた状態(再読み込みが要る)になりうるので、次の組の前にも開き直す
  return { ...r2, mark: `×${r2.mark}`, first: r1, total: toSec(Date.now() - t0) };
}
async function attempt1(op, t) { try { await op.run(t); return null; } catch (e) { if (e instanceof Gone || e instanceof Locked) return e.message; throw e; } }
async function after2(A, t1, B, t2) { await settle(); await Promise.resolve().then(() => A.after?.(t1)).catch(() => {}); await Promise.resolve().then(() => B.after?.(t2)).catch(() => {}); await settle(); }
const solo = new Map();
async function soloOk(op) { // 単独でも押せるか(1回だけ確かめる)
  if (!solo.has(op.name)) { try { await enter(firstCat(op), op.view, prefLane(op)); const t = (await op.pick?.(new Set())) ?? {}; await op.prep?.(t); await settle(); solo.set(op.name, (await attempt1(op, t)) === null); await settle(); await closeWindow(op); await op.after?.(t); } catch { solo.set(op.name, false); } }
  return solo.get(op.name);
}

async function main() {
  await openDev();
  if (SEL.length === 0 || SEL.some((s) => s === 'O' || s.startsWith('O:'))) {
    for (let i = 0; i < N; i++) {
      if (!wantO(i)) continue;
      if (Date.now() - T0 > LIMIT) { R.stopped = true; R.remaining.push(`O:${OPS[i].name}`); continue; }
      await step(`O ${OPS[i].name}`, () => runOne(i));
      await recover();
    }
  }
  if (SEL.length === 0 || SEL.some((s) => s.startsWith('C'))) {
    const plan = cPlan();
    R.plan = { 組の総数: N0 * N0, 対象外: plan.outOfScope, 対象: plan.all, この分: plan.mine, 済みで飛ばす: plan.skippedDone, 流す: plan.todo.length, shard: ARG.SHARD ?? '1/1' };
    console.log(`C の計画: ${J(R.plan)}`);
    for (const { i, j, id } of plan.todo) {
      if (Date.now() - T0 > LIMIT) { R.stopped = true; R.remaining.push(label(id)); continue; }
      const rec = await runPairFull(i, j);
      rec.id = label(id); rec.at = new Date().toISOString();
      classify(rec);
      R.C[`${OPS[i].name}|${OPS[j].name}`] = rec; R.done.push(rec.id);
      fs.appendFileSync(`${OUT}/combo-c.jsonl`, `${J(rec)}\n`);
      console.log(`${rec.id} ${rec.mark} ${rec.a}→${rec.b} ${rec.seconds ?? ''}s(全体 ${rec.total}s)${rec.lockedPart ? ` 押せなかった部品「${rec.lockedPart}」${rec.waitSeconds}秒` : ''}${rec.text ? ` ${rec.text}` : ''}${rec.first ? ` [1回目 ${rec.first.why ?? rec.first.text ?? ''}]` : ''}`);
      if (/has been closed|Target closed/.test(`${rec.text ?? ''} ${rec.first?.text ?? ''}`)) { // ブラウザが閉じた: 端末役を開き直して続ける(3回続けて閉じたら止める)
        C.closedRuns = (C.closedRuns ?? 0) + 1; if (C.closedRuns >= 3) { R.stopped = true; R.remaining.push('ブラウザが3回続けて閉じたので止めた'); break; }
        await closeOpen().catch(() => {}); await openDev().catch(() => {}); C.cat = C.view = null; C.scale = null;
      } else C.closedRuns = 0;
      await recover();
    }
  }
}
/** 画面が崩れたら開き直して続ける */
async function recover() {
  const ok = await P().evaluate(() => document.querySelectorAll('[data-gantt-bar-item], [data-planning-board-item-id]').length > 0).catch(() => false);
  if (!ok) { await reopen().catch(() => {}); C.cat = C.view = null; }
}
function cSummary() {
  const recs = Object.values(R.C).filter((r) => r.mark), by = {};
  for (const r of recs) by[r.mark] = (by[r.mark] ?? 0) + 1;
  const counts = { 合格: 0, 不具合候補: 0, 台本不備: 0, 流せず: 0 };
  for (const r of recs) counts[r.kubun]++;
  console.log('区分別', J(counts));
  for (const r of recs.filter((x) => x.kubun === '不具合候補')) console.log('不具合候補', r.id, r.a, '→', r.b, r.kubunWhy);
  const sec = recs.map((r) => r.total).filter((x) => typeof x === 'number').sort((a, b) => a - b), one = recs.map((r) => r.seconds).filter((x) => typeof x === 'number').sort((a, b) => a - b);
  const med = (a) => (a.length ? a[Math.floor(a.length / 2)] : null);
  console.log(`\n== C のまとめ: 流した ${recs.length} 通り / 種類ごと ${J(by)} / 1通りの全体の秒 中央 ${med(sec)} 最大 ${sec.at(-1) ?? null} / 押す2操作の間の秒(1つ目から保存確認まで) 中央 ${med(one)} 最大 ${one.at(-1) ?? null}`);
  for (const r of recs.filter((x) => x.mark.startsWith('×'))) console.log(`  ${r.mark} ${r.id} ${r.a}→${r.b}: ${r.why ?? r.text ?? ''}${r.first ? ` / 1回目: ${r.first.why ?? r.first.text ?? ''}` : ''}`);
  for (const r of recs.filter((x) => x.mark === '▲' || x.mark === '△')) console.log(`  ${r.mark} ${r.id} ${r.a}→${r.b}: 押せなかった部品「${r.lockedPart ?? ''}」 ${r.waitSeconds}秒 ${r.lockIndicator ?? ''}`);
  for (const r of recs.filter((x) => x.mark === '―')) console.log(`  ― ${r.id} ${r.a}→${r.b}: ${r.script ? '【台本のエラー】' : ''}${r.text}`);
  if (recs.some((r) => r.mark.startsWith('×') || r.script)) R.bad = true;
}
function report() {
  console.log('\n== 操作の一覧(OPS)==');
  for (const o of R.ops) console.log(`${o.name} [${o.cat} ${o.view}] 対象:${o.doc[0]} / 押し方:${o.doc[1]} / DB:${o.doc[2]} / 戻す:${o.doc[3]} / 口:${o.port}`);
  console.log('\n== 入らない口(EXCLUDED)==');
  for (const [k, v] of EXCLUDED) console.log(`${k}: ${v}`);
  console.log(`\n== 1つずつ(O)==`);
  for (const [k, v] of Object.entries(R.O)) console.log(`${v.mark} ${k} ${v.seconds ?? ''}s ${v.text ?? ''} ${v.phases ? J(v.phases) : ''}`);
  const O = Object.entries(R.O), n = (m) => O.filter(([, v]) => v.mark === m).length;
  console.log(`\nO の結果: ○${n('○')} ×${n('×')} 流せず${n('流せず')}`);
  for (const [k, v] of O.filter(([, v]) => v.mark === '×')) console.log(`  × ${k}: ${v.text}`);
  for (const [k, v] of O.filter(([, v]) => v.mark === '流せず')) console.log(`  流せず ${k}: ${v.text}`);
  if (O.some(([, v]) => v.mark !== '○') || Object.values(R.C).some((v) => v.mark === '×' || v.mark === '―')) R.bad = true;
  console.log(`\n== 続けて(C)行=1つ目 列=2つ目 ○受け付け △待たせた ▲待たせたが印なし ×断った・消えた ―流せず ・未実施 ==`);
  console.log(`     ${OPS.map((_, j) => String(j + 1).padStart(2)).join(' ')}`);
  OPS.forEach((a, i) => console.log(`${String(i + 1).padStart(2)} ${a.name.padEnd(8, '　')} ${OPS.map((b) => (R.C[`${a.name}|${b.name}`]?.mark ?? '・').padStart(2)).join(' ')}`));
  console.log(OPS.map((o, j) => `${j + 1}=${o.name}`).join(' '));
  const xs = Object.entries(R.C).filter(([, v]) => v.mark === '×' || v.mark === '▲');
  console.log(`\n== ×・▲の組の文言(${xs.length}件)==`);
  for (const [k, v] of xs) console.log(`${v.id} ${k.replace('|', '→')} ${v.mark} ${v.why ?? ''} ${v.text ?? ''} ${v.second === 'wait-forever' ? '(30秒待っても押せるようにならなかった)' : ''}`);
  const ws = Object.entries(R.C).filter(([, v]) => v.mark === '△');
  console.log(`\n== △(待たせた)${ws.length}件: ${ws.map(([k, v]) => `${v.id} ${k.replace('|', '→')} 押せなかった部品「${v.lockedPart ?? ''}」 → ${v.waitSeconds}秒`).join(' / ')}`);
  if (Object.keys(R.C).length) cSummary();
  console.log(`\n検証場の DB へ書いた所(戻す用): ${R.dbWrites.length ? R.dbWrites.join(' / ') : 'なし'}`);
  console.log(`済み ${R.done.length} 組。${R.stopped ? `15分で区切り。残り ${R.remaining.length} 組(続きは FROM=${R.remaining[0]})` : '最後まで流した'}`);
}
try { await main(); } finally {
  R.finished = new Date().toISOString();
  fs.writeFileSync(`${OUT}/combo-${MODE}.json`, J(R, null, 2));
  report();
  await closeOpen(); await closeAll(); await wc?.then((c) => c.end()).catch(() => {});
  finish('board-combo');
  if (R.bad) process.exitCode = 1;
}
