// 製番ボードの「端末に保存した控え」の点検(P1〜P7。P8 は切り分けの記録だけ)。PR #4149(変わった製番だけ受け取り、端末に保存する)用。見つけて証拠を残すだけで、アプリは直さない。
// 使い方: site.sh run planning-board-restart P1 P1s …(番号が無いと不合格。P1s だけが stonebase01(圏外表示だけ。本番では端末に控えを作らない)の方式で、ほかは仙台01の方式。1回の run は20分で切れるので番号を分けて流す)。工程は CAT=研削 などで替えられる(既定は切削)。
// P2 に引数 P2ROW を付けると、P2 で触った機械の全行(id・entered・特急の納期・順位・完了)を、操作の前/圏外で操作した後/つないで開き直した後の3時点で、OUT_DIR の p2-rows.json に残す(PC の中だけ)。
// 版の入れ替え(P3a→P3b→P4a→P4b)は、端末役のブラウザのフォルダを PC の ~/kenshoba/profiles(箱の /profiles)に置いて、up をまたいで残す。P3a の始めに、その端末のフォルダを空にする。
// 守っていること: DB は読むだけ。製番・品番の値は出さない。「棒の並び」は一覧の全行(id・機械・順位・完了の表示)で比べ、違ったら足りない行・余分な行・中身の違う行(と項目名)・順番の違う行の件数だけを出す。ガントは、棒が1本以上出ることだけを見る。端末役は番号ごとに必ず閉じる。
// 強制終了は、ブラウザのプロセスを SIGKILL で止める。仙台01(ローカル運用)は中継を refuse にして本当に圏外で起動し直す。
//   stonebase01(P1s)は、開いたまま /api だけをブラウザ側で abort して届かない状態にする(圏外で起動し直すと盤面の画面が無く、控えも作らないため)。
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { BOARD, keyOf, openTerminal } from '../terminals.mjs';
import { OUT, band, closeAll, closeOpen, finish, ledgerCounts, outboxIds, overrideOf, pickRanked, rankText, setRank, showBoardList, siteOf, sql, step, until } from './lib.mjs';
import { expect, note, obs } from './review-lib.mjs';

const PORT = { sendai01: 4511, stonebase01: 4512 };
const CATS = { 切削: ['cutting', '切削'], 研削: ['grinding', '研削'], 両方: ['all', '切削・研削'] }; // [控えの区分, 閉じた「工程」ボタンの字]
const CAT = process.argv.find((a) => a.startsWith('CAT='))?.slice(4) ?? '切削';
const want = new Set(process.argv.slice(2).filter((a) => /^P[1-8][ab]?s?$/.test(a)));
const DASH = '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01'; // 製番ボードの CsvDashboard
const CONFLICT = 'ほかの変更と重なったため保存しませんでした';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const sha = (x) => createHash('sha1').update(x).digest('hex').slice(0, 10);
const dec = (id) => JSON.parse(Buffer.from(id.replace(/^.*row:/, ''), 'base64').toString());
const profile = (name) => { if (!fs.existsSync('/profiles')) throw new Error('流せず: 端末のフォルダの置き場所(/profiles)が無い(remote.sh が古い)'); return `/profiles/${name}`; };
const STATE = '/profiles/planning-board-restart.json';
const getState = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; } };
const setState = (name, patch, keep = true) => { const s = getState(); s[name] = { ...(keep ? s[name] : {}), ...patch }; fs.writeFileSync(STATE, J(s)); };

// ---- P2ROW: P2 で触った機械の全行の値を、3つの時点で p2-rows.json に残す(PC の中だけの記録。製番・品番・氏名は残さない) ----
const P2ROW = process.argv.includes('P2ROW');
const rec = { server: new Map(), ops: [] };
const scrub = (v) => Array.isArray(v) ? v.map(scrub) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !/fseiban|fhincd|fhinmei|productNo|machineName|employee|name/i.test(k)).map(([k, x]) => [k, scrub(x)])) : v;
const subset = (o) => ({ itemId: o.itemId, resource: o.effectiveResourceCd ?? o.originalResourceCd ?? null, entered: o.entered ?? null, specialDueExpiresAt: o.specialDue?.expiresAt ?? null, alternateRank: o.alternateRank ?? null, isCompleted: o.isCompleted ?? null });
const walkItems = (v, out = [], depth = 0) => { if (v && typeof v === 'object' && depth < 5) { if (typeof v.itemId === 'string' && ('alternateRank' in v || 'effectiveResourceCd' in v)) out.push(v); else for (const x of Array.isArray(v) ? v : Object.values(v)) walkItems(x, out, depth + 1); } return out; };
/** 盤面のサーバーの返事(一覧・changes)の行を覚え、書き込みの要求と返事も残す */
function watchRec(page) {
  page.on('response', async (r) => {
    const path = new URL(r.url()).pathname, at = path.indexOf('/grinding-planning-board');
    if (at < 0 || !path.startsWith('/api/')) return;
    const sub = path.slice(at + '/grinding-planning-board'.length), method = r.request().method();
    const body = await r.json().catch(() => null);
    if (!body) return;
    if ((method === 'GET' && sub === '') || sub === '/changes') for (const o of walkItems(body)) rec.server.set(o.itemId, subset(o));
    else if (method !== 'GET' && !/process-chips|target-times|\/load/.test(sub)) {
      let request = null; try { request = scrub(JSON.parse(r.request().postData() ?? 'null')); } catch { /* JSON でない */ }
      rec.ops.push({ at: new Date().toISOString(), method, path: sub, status: r.status(), request, responseItems: walkItems(body).map((o) => ({ itemId: o.itemId, alternateRank: o.alternateRank ?? null })) });
    }
  });
}
/** 端末の控え(kiosk-planning-board-offline-chunks)の行と、固定した表示(frozen)の行。新しい版だけ。無ければ null */
const copyItems = (p, category) => p.evaluate(async (category) => {
  if (!(await indexedDB.databases()).some((d) => d.name === 'kiosk-planning-board-offline-chunks')) return null;
  const db = await new Promise((ok, ng) => { const o = indexedDB.open('kiosk-planning-board-offline-chunks'); o.onsuccess = () => ok(o.result); o.onerror = () => ng(o.error); });
  const get = (store, key) => new Promise((ok) => { const r = db.transaction(store).objectStore(store).get(key); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); });
  try {
    const heads = await new Promise((ok) => { const r = db.transaction('snapshots').objectStore('snapshots').getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => ok([]); });
    const head = heads.filter((h) => h.complete && h.scope?.category === category && h.scope?.plant === 'mishima').sort((a, b) => (b.fetchedAt ?? 0) - (a.fetchedAt ?? 0))[0];
    if (!head) return { chunks: [], frozen: null, fetchedAt: null };
    const sub = (o) => ({ itemId: o.itemId, resource: o.effectiveResourceCd ?? o.originalResourceCd ?? null, entered: o.entered ?? null, specialDueExpiresAt: o.specialDue?.expiresAt ?? null, alternateRank: o.alternateRank ?? null, isCompleted: o.isCompleted ?? null });
    const chunks = []; for (const c of head.chunks) chunks.push(...((await get('parts', c.key))?.items ?? []).map(sub));
    const frozen = head.frozen ? ((await get('parts', head.frozen))?.items ?? []).map(sub) : null;
    return { chunks, frozen, fetchedAt: head.fetchedAt ?? null };
  } finally { db.close(); }
}, category);
const snapAll = async (p, rows) => ({ screen: rows.map((r) => ({ itemId: r.id, lane: r.lane, rank: r.rank, done: r.done })), server: [...rec.server.values()].map((o) => ({ ...o })), copy: p ? await copyItems(p, CATS[CAT][0]) : null });

// ---- 端末役(開いたものは番号の終わりに必ず閉じる) ----
const mine = new Set();
const closeTerm = (t) => Promise.race([t.close().catch(() => {}), sleep(15_000)]);
const closeMine = async () => { for (const d of [...mine]) { mine.delete(d); await closeTerm(d.terminal); } };
/** そのブラウザ(--user-data-dir で見分ける)を SIGKILL で止める。止めた数を返す */
function killBrowser(dir) {
  let n = 0;
  for (const pid of fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try { if (fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(`--user-data-dir=${dir}`)) { process.kill(Number(pid), 'SIGKILL'); n++; } } catch { /* 読む間に終わった */ }
  }
  for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) fs.rmSync(`${dir}/${f}`, { force: true });
  return n;
}
/** 通信を切る/戻す。仙台01は中継ごと、stonebase01は /api だけをブラウザで断つ */
async function offline(dev, on) {
  if (dev.local) return dev.terminal.setLink(on ? 'refuse' : 'ok');
  if (on) await dev.terminal.context.route('**/api/**', (r) => r.abort('connectionrefused'));
  else await dev.terminal.context.unroute('**/api/**');
}
async function bring(dev, cut) { // cut=true: 先に通信を切ってから盤面を開く(最初は /favicon.ico を開いて、盤面は開かない)
  dev.terminal = await openTerminal({ name: dev.name, clientKey: dev.key, port: PORT[dev.name], profileDir: dev.dir, path: cut ? '/favicon.ico' : BOARD });
  if (P2ROW) watchRec(dev.page);
  dev.page.on('pageerror', (e) => obs('page', { kind: 'pageerror', device: dev.name, message: String(e).slice(0, 300) }));
  dev.page.on('request', (r) => { const m = /grinding-planning-board(\/changes)?\?.*category=(\w+)/.exec(r.url()); if (m || /grinding-planning-board\/changes$/.test(r.url())) obs('page', { kind: 'board-request', device: dev.name, changes: Boolean(m?.[1]) || r.method() === 'POST', category: m?.[2] }); }); // 盤面を読む要求の記録(工程の切り替えが要求になったかを見る)
  const net = (dev.page.__net = { open: new Map(), seen: 0, last: Date.now(), paths: new Map() }); // /api の要求の数(最初の読み込みが終わったかを見る。ログ送信は数えない)
  const api = (r) => r.url().includes('/api/') && !/clients\/logs|telemetry|system\/deploy-status|kiosk\/call|inquiries|resource-capacity|arrival-revision|process-chips|local-llm|kiosk\/config/.test(r.url());
  dev.page.on('request', (r) => { if (api(r)) { net.open.set(r, Date.now()); net.seen++; const k = new URL(r.url()).pathname.replace(/[0-9a-f-]{36}/g, ':id'); net.paths.set(k, (net.paths.get(k) ?? 0) + 1); net.last = Date.now(); } });
  for (const e of ['requestfinished', 'requestfailed']) dev.page.on(e, (r) => { if (api(r)) { net.open.delete(r); net.last = Date.now(); } });
  if (!cut) return;
  await offline(dev, true);
  await dev.page.goto(`${dev.terminal.origin}${BOARD}?clientKey=${dev.key}`, { waitUntil: 'domcontentloaded' }).catch((e) => { throw new Error(`期待外: 圏外で開けない(${String(e.message).split('\n')[0]})`); });
}
async function launch(name, dir, cut = false) {
  const dev = { name, key: keyOf(name), dir, local: name === 'sendai01', get page() { return dev.terminal.page; }, offline: (on) => offline(dev, on) };
  mine.add(dev);
  await bring(dev, cut);
  return dev;
}
async function restart(dev, { cut = true, kill = false } = {}) {
  if (kill && killBrowser(dev.dir) === 0) throw new Error('流せず: ブラウザのプロセスが見つからない');
  await closeTerm(dev.terminal);
  await bring(dev, cut);
}

/** つないだ状態で開き直し、最初の読み込みが終わってから一覧を読む(開いた直後は、保存した工程の中身が届くまで別の工程の一覧が出る) */
async function reopen(dev, cat = CAT) { // ブラウザを強制終了した後は、保存した工程が戻らないことがあるので、工程も合わせる
  await restart(dev, { cut: false });
  return openCat(dev.page, cat);
}
// ---- 画面 ----
// ガントの棒が1本以上出るまで待つ。控えから開くと、保存した時の表示(一覧)で開くことがあるので、ガントが閉じていれば開く
const waitBars = (p, ms = 90_000) => {
  const gantt = p.getByRole('button', { name: 'ガント', exact: true });
  return until('ガントの棒', async () => { if ((await gantt.getAttribute('aria-pressed', { timeout: 1000 }).catch(() => null)) === 'false') await gantt.click().catch(() => {}); return p.locator('[data-gantt-bar-item]').count(); }, (n) => n > 0, ms);
};
const lanes = (p) => p.evaluate(() => [...document.querySelectorAll('[data-gantt-lane]')].map((l) => l.getAttribute('data-resource-code')));
/** 最初の読み込み(一覧・changes・load など)の要求が全部終わり、2秒間新しい要求が出ないまで待つ。読み込みが終わる前に工程を替えると、切削の要求が出ないことがある */
const quiet = (p) => until('最初の読み込みの終わり', async () => {
  const n = p.__net, idle = Math.round((Date.now() - n.last) / 1000);
  const active = [...n.open].filter(([, t]) => Date.now() - t < 20_000).map(([r]) => r); // 20秒以上返事の無い要求は、待たない(通信を切り替えた時に取り残された物)
  return n.seen > 0 && active.length === 0 && idle >= 2 ? true : `未完了 ${active.map((r) => `${r.method()} ${new URL(r.url()).pathname}`).slice(0, 4).join(' | ') || 'なし'}(返事の無いまま残った要求 ${n.open.size - active.length} 件)、要求 ${n.seen} 件、最後の要求から ${idle} 秒、多い要求 ${[...n.paths].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, c]) => `${k.slice(-40)}×${c}`).join(' | ')}`;
}, (v) => v === true, 240_000);
/** 「工程」ボタンの字。開いた直後は元の値から保存した値へ変わるので、1.5秒変わらなくなってから読む */
async function catLabel(p) {
  const closed = p.locator('button[aria-label="工程"]');
  let label = '', since = Date.now();
  while (Date.now() - since < 1500) { const now = (await closed.innerText()).trim(); if (now !== label) { label = now; since = Date.now(); } await sleep(200); }
  return label;
}
async function ensureBoard(p, cat, { wait = true } = {}) { // ガントを出し、(読み込みが落ち着いてから)工程を cat にする
  const gantt = p.getByRole('button', { name: 'ガント', exact: true });
  await gantt.waitFor({ timeout: 60_000 });
  if ((await gantt.getAttribute('aria-pressed')) === 'false') await gantt.click();
  const closed = p.locator('button[aria-label="工程"]');
  if ((await catLabel(p)) === CATS[cat][1]) return;
  if (wait) await quiet(p);
  await closed.click();
  await p.locator('button[aria-pressed]').filter({ hasText: new RegExp(`^${cat}$`) }).last().click();
}
// ---- 一覧の全行(棒の比べ先。ガントは画面の外の棒を描かず、時計でも動くので、比べには使わない) ----
const collect = (p) => p.evaluate(async () => {
  window.dispatchEvent(new Event('beforeprint')); // 一覧は見えている行しか描かない。印刷の前の合図で全行を描かせる
  const read = () => [...document.querySelectorAll('tr[data-planning-board-item-id]')];
  let n = -1;
  for (let i = 0; i < 80; i++) { await new Promise((r) => setTimeout(r, 500)); const c = read().length; if (c === n && c > 0) break; n = c; }
  const rows = read().map((tr) => ({ id: tr.getAttribute('data-planning-board-item-id'), lane: tr.closest('[data-resource-code]')?.getAttribute('data-resource-code') ?? '',
    res: tr.querySelector('[data-planning-board-resource]')?.getAttribute('aria-label') ?? '', rank: tr.querySelector('button[aria-label$="の個別指定"]')?.textContent.trim() ?? '',
    done: tr.querySelector('[data-planning-board-piece-write="completion"]')?.getAttribute('aria-label') ?? '' }));
  window.dispatchEvent(new Event('afterprint'));
  return rows;
});
const fpRows = (rows) => sha(J(rows.map((r) => [r.id, r.lane, r.res, r.rank, r.done])));
/** ガントを閉じて一覧の全行を読み(同じ内容が2回続くまで)、ガントを戻す。notFp と同じ内容の間は待つ(工程を替えた直後など) */
async function readRows(p, notFp) {
  const gantt = p.getByRole('button', { name: 'ガント', exact: true });
  const wasOn = (await gantt.getAttribute('aria-pressed')) === 'true';
  if (wasOn) await gantt.click();
  await p.locator('tr[data-planning-board-item-id]').first().waitFor({ timeout: 90_000 });
  let rows = [], last, before = [];
  await until('一覧の全行', async () => {
    rows = await collect(p);
    const f = fpRows(rows), ok = rows.length > 0 && f !== notFp && f === last;
    const why = ok || (f === notFp ? `工程を替える前の中身のまま(${rows.length} 行)` : last && f !== last ? `前回の読みと違う(${diffRows(before, rows).text})` : `${rows.length} 行`);
    last = f; before = rows;
    return why;
  }, (v) => v === true, 240_000);
  if (wasOn) await gantt.click();
  return rows;
}
/** 2つの一覧の違い(足りない行・余分な行・中身の違う行と項目・順番の違う行)。製番・品番の値は出さず、件数だけ */
function diffRows(a, b) {
  const A = new Map(a.map((r) => [r.id, r])), B = new Map(b.map((r) => [r.id, r]));
  const common = [...A.keys()].filter((k) => B.has(k)), later = [...B.keys()].filter((k) => A.has(k));
  const fields = { 機械: 'lane', 資源表示: 'res', 順位: 'rank', 完了: 'done' }, bad = {}, samples = [];
  for (const k of common) for (const [name, f] of Object.entries(fields)) if (A.get(k)[f] !== B.get(k)[f]) { bad[name] = (bad[name] ?? 0) + 1; if (samples.length < 4) samples.push(`${name} ${A.get(k)[f] || '空'}→${B.get(k)[f] || '空'}(機械 ${A.get(k).lane}→${B.get(k).lane}、全体の${common.indexOf(k) + 1}番目)`); }
  const missing = a.length - common.length, extra = b.length - common.length, order = common.filter((k, i) => k !== later[i]).length;
  const changed = Object.entries(bad).map(([n, c]) => `${n} ${c}`).join('・');
  return { ok: !missing && !extra && !changed && !order, text: `行 ${a.length}→${b.length}、足りない ${missing}、余分 ${extra}、中身の違い ${changed || 0}${samples.length ? `〔${samples.join(' / ')}〕` : ''}、順番の違い ${order}` };
}
function sameRows(id, what, a, b) {
  const r = diffRows(a, b);
  expect(r.ok, `${what}: ${r.text}`);
  note(id, `${what}: 同じ(行 ${b.length}、機械 ${new Set(b.map((x) => x.lane)).size} 台)`);
}
/** 一覧が truth と同じになるまで読み直す(最後に読んだ一覧を返す) */
async function catchUp(p, truth, ms) {
  let rows, t0 = Date.now();
  do { rows = await readRows(p); if (fpRows(rows) === fpRows(truth)) break; await sleep(5000); } while (Date.now() - t0 < ms);
  return rows;
}

// ---- 端末の中の控え(前の版は kiosk-planning-board-offline、新しい版は kiosk-planning-board-offline-chunks) ----
const copyInfo = (p, category) => p.evaluate(async (category) => {
  const out = { old: 0, chunks: 0, newest: 0, oldNewest: 0 };
  const names = (await indexedDB.databases()).map((d) => d.name);
  const read = async (name, fn) => {
    if (!names.includes(name)) return;
    const db = await new Promise((ok, ng) => { const o = indexedDB.open(name); o.onsuccess = () => ok(o.result); o.onerror = () => ng(o.error); });
    try { await fn(db); } finally { db.close(); }
  };
  const all = (db, store) => new Promise((ok) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => ok([]); });
  const mine = (x) => x.complete && x.scope?.plant === 'mishima' && (!category || x.scope?.category === category);
  await read('kiosk-planning-board-offline', async (db) => {
    for (const x of await all(db, 'snapshots')) if (mine(x) && x.board?.items?.length > 0) { out.old++; out.oldNewest = Math.max(out.oldNewest, x.fetchedAt ?? 0); out.newest = Math.max(out.newest, x.fetchedAt ?? 0); }
  });
  await read('kiosk-planning-board-offline-chunks', async (db) => {
    for (const h of await all(db, 'snapshots')) {
      const key = h.chunks?.find((c) => c.count > 0)?.key;
      const part = key && await new Promise((ok) => { const r = db.transaction('parts').objectStore('parts').get(key); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); });
      if (mine(h) && part?.items?.length > 0) { out.chunks++; out.newest = Math.max(out.newest, h.fetchedAt ?? 0); }
    }
  });
  return out;
}, category);
const appId = async (p) => sha(await p.evaluate(() => [...document.querySelectorAll('script[src]')].map((s) => new URL(s.src).pathname).sort().join()));
/** 端末の準備(設定の印、service worker、画面の殻、控え)ができるまで。kind は old(前の版の控え)・chunks(新しい版の控え)・any */
async function ready(dev, cat, kind = 'any') {
  const p = dev.page;
  await p.waitForFunction((k) => localStorage.getItem(k) === 'true' && Boolean(navigator.serviceWorker.controller), `kiosk.local-operation.enabled:${dev.key}`, { timeout: 90_000 })
    .catch(() => { throw new Error('流せず: ローカル運用の印か service worker が有効にならない'); });
  await until('端末の中の控え', () => copyInfo(p, CATS[cat][0]), (c) => (kind === 'any' ? c.old + c.chunks : c[kind]) > 0, 120_000);
  await until('画面の殻の保存', () => p.evaluate(async () => Boolean(await (await caches.open('kiosk-planning-board-shell-v1')).match('/index.html'))), Boolean, 60_000);
  await sleep(2000);
}
async function startBoard(id, name, { cat = CAT, dir, kind = 'any' } = {}) { // つないで開き、棒と控えがそろうまで
  const dev = await launch(name, dir ?? `/tmp/restart-${id}-${name}`);
  await ensureBoard(dev.page, cat);
  await waitBars(dev.page);
  dev.site = await siteOf(dev.key);
  await ready(dev, cat, kind);
  return dev;
}

// ---- DB(読むだけ)と棒の操作(B6・B8 の押し方) ----
const overrides = (site, keys) => sql(`select "itemKey" as k, "alternateRank" as rank, "overrideResourceCd" as res from "ProductionScheduleGrindingPlanningBoardOverride" where "csvDashboardId" = $1 and "siteKey" = $2 and "itemKey" = any($3)`, [DASH, site, keys]);
const dbLane = async (site, key) => (await overrides(site, [key]))[0]?.res ?? dec(key)[2];
const completedDb = async (key) => { const [fseiban, fhincd, res, kojun, no] = dec(key); return (await sql(`select coalesce(p."isCompleted", false) as done from "CsvDashboardRow" r left join "ProductionScheduleProgress" p on p."csvDashboardRowId" = r.id where r."csvDashboardId" = $1 and r."rowData"->>'ProductNo' = $2 and r."rowData"->>'FHINCD' = $3 and r."rowData"->>'FSIGENCD' = $4 and r."rowData"->>'FKOJUN' = $5 and r."rowData"->>'FSEIBAN' = $6`, [DASH, no, fhincd, res, kojun, fseiban])).map((x) => x.done); };
const laneBars = (p, lane) => p.evaluate((lane) => [...document.querySelectorAll(`[data-gantt-lane][data-resource-code="${lane}"] [data-gantt-bar-item]`)].map((b) => { const r = b.getBoundingClientRect(); return { key: b.getAttribute('data-gantt-bar-item'), seg: /-segment-/.test(b.getAttribute('data-testid')), x: r.x, y: r.y, w: r.width, h: r.height }; }), lane);
const movable = async (p, lane) => (await laneBars(p, lane)).filter((x) => !x.seg && x.w > 30 && x.x > 205 && x.x + x.w < 1850).sort((a, c) => a.x - c.x);
const center = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
async function drag(p, from, to) { await p.mouse.move(from.x, from.y); await p.mouse.down(); await p.mouse.move(from.x - 6, from.y, { steps: 3 }); await p.mouse.move(to.x, to.y, { steps: 15 }); await sleep(200); }
const drop = async (p) => { await p.mouse.up(); await p.mouse.move(5, 600); };
/** 動かせる棒が3本以上ある機械で、3番目の棒を先頭の棒の前へ */
async function reorder(p) {
  await quiet(p); // 読み込みの途中で動かすと、離した後に元の並びへ戻ることがある
  for (const lane of await lanes(p)) {
    const m = await movable(p, lane);
    if (m.length < 3) continue;
    const before = J((await laneBars(p, lane)).sort((a, c) => a.x - c.x).map((b) => b.key));
    await drag(p, center(m[2]), { x: m[0].x + 4, y: center(m[0]).y });
    await drop(p);
    await until('並びが変わる', async () => J((await laneBars(p, lane)).sort((a, c) => a.x - c.x).map((b) => b.key)) !== before, Boolean, 15_000);
    return { lane, key: m[2].key };
  }
  throw new Error('流せず: 動かせる棒が3本以上見えている機械が無い');
}
/** 別の機械へ移せる(差し込み位置の線が出る)棒を、skip 以外から探して移す */
async function moveOther(p, lane, skip) {
  await until('盤面の操作可', () => p.getByRole('button', { name: '納期順に並べる', exact: true }).first().isEnabled(), Boolean, 60_000);
  await p.keyboard.press('Escape'); await p.mouse.move(5, 600); await sleep(1500);
  for (const src of (await movable(p, lane)).filter((b) => b.key !== skip).slice(0, 3)) for (const other of (await lanes(p)).filter((c) => c !== lane)) {
    const lb = await p.locator(`[data-gantt-lane][data-resource-code="${other}"]`).boundingBox();
    if (!lb) continue;
    await drag(p, center(src), { x: center(src).x, y: lb.y + lb.height / 2 });
    const ok = (await p.getByTestId('planning-gantt-insertion').count()) > 0;
    await drop(p);
    if (ok) { await until('移動先', async () => (await laneBars(p, other)).some((x) => x.key === src.key), Boolean, 30_000); return { key: src.key, to: other }; }
    await sleep(600);
  }
  throw new Error('流せず: 棒を移せる別の機械が見つからない');
}
const isGrey = (p, id) => p.getByTestId(id).evaluate((t) => { const m = getComputedStyle(t).backgroundColor.match(/\d+(\.\d+)?/g)?.map(Number) ?? []; return m.length >= 3 && Math.max(m[0], m[1], m[2]) - Math.min(m[0], m[1], m[2]) < 40 && (m[3] ?? 1) > 0.3; });
/** 棚のチップ(同じ列に3つ以上ある未完了のもの)を、0.5秒長押しで完了にする */
async function completeTile(p) {
  const tiles = await p.evaluate(() => {
    const all = [...document.querySelectorAll('[data-testid^="planning-shelf-tile-"]')].map((t) => { const r = t.getBoundingClientRect(); return { id: t.getAttribute('data-testid'), x: r.x, y: r.y, w: r.width, h: r.height }; });
    const col = (t) => Math.floor((t.x - 34) / 232);
    return all.filter((t) => t.w > 20 && t.x > 40 && t.x + t.w < 1850 && t.y > 480 && t.y + t.h < 1000 && all.filter((o) => col(o) === col(t)).length >= 3);
  });
  let tried = 0;
  for (const t of tiles) {
    const key = t.id.replace(/^planning-shelf-tile-/, '');
    if (!key.startsWith('row:') || await isGrey(p, t.id)) continue; // 通常の行のチップで、画面で完了の灰色でない物だけ(生産日程の側で完了になった工程は DB の進捗に入らない)
    const d = await completedDb(key);
    if (d.length !== 1 || d[0]) continue;
    await p.mouse.move(t.x + t.w / 2, t.y + t.h / 2); await p.mouse.down();
    const done = await p.getByText('完了にしました').first().waitFor({ timeout: 5_000 }).then(() => true, () => false);
    await p.mouse.up(); await p.mouse.move(5, 600);
    if (done) return { ...t, key };
    if (++tried >= 6) break; // 長押しが効かないチップ(押せない状態など)は飛ばして、次のチップを試す
  }
  throw new Error('流せず: 長押しで完了にできる未完了のチップが棚に見つからない');
}

/** 棒を1つ並べ替えて、書き込みの返事が来るまで待つ(サーバーを1件進める) */
async function advance(p) {
  const write = p.waitForResponse((r) => r.request().method() !== 'GET' && /\/api\/kiosk\/production-schedule\//.test(r.url()) && !/process-chips|target-times|changes|\/load/.test(r.url()), { timeout: 30_000 });
  write.catch(() => {});
  await reorder(p);
  await write;
}
/** 開いた直後の端末で工程を cat にして、その一覧を読む。工程を替えても、替わった一覧が届くまでは前の中身のままなので、中身が替わるのを待つ */
async function openCat(p, cat) {
  await waitBars(p);
  await quiet(p);
  if ((await catLabel(p)) !== CATS[cat][1]) { await ensureBoard(p, cat); await waitBars(p); await sleep(2500); await quiet(p); } // 替えた後の要求が始まって終わるまで待つ
  return readRows(p);
}
/** 控えの無い新しい端末(stonebase01 の空のフォルダ)でつないで開いた、サーバーの一覧 */
async function fresh(id, cat) {
  const d = await launch('stonebase01', `/tmp/restart-${id}-fresh`);
  const rows = await openCat(d.page, cat);
  mine.delete(d); await closeTerm(d.terminal);
  return rows;
}

// ---- 番号 ----
async function run(id, title, fn) {
  if (!want.has(id)) return;
  await closeOpen(); await closeMine();
  await step(`${id} ${title}`, async () => {
    try { await fn(id, id.endsWith('s') ? 'stonebase01' : 'sendai01'); }
    catch (e) { for (const d of mine) { try { await d.page.screenshot({ path: `${OUT}/fail-${id}-${d.name}.png` }); } catch { /* 撮れない */ } } throw e; }
    finally { await closeMine(); }
  });
}
const csvRows = async () => (await sql('select count(*)::int as n from "CsvDashboardRow" where "csvDashboardId" = $1', [DASH]))[0].n;
const cutBand = (dev) => band(dev.page).filter({ hasText: '圏外' }).waitFor({ timeout: 120_000 });

// P1: 本物の量(切削・三島)で開き、圏外にしてブラウザごと起動し直す(合否: 一覧の全行が圏外にする前と同じ。起動し直した後に圏外の帯が出て、ガントの棒が1本以上出る)
await run('P1', `${CAT}の本物の量で開き、圏外で起動し直しても一覧が同じ [sendai01]`, async (id, name) => {
  const dev = await startBoard(id, name);
  const s0 = await readRows(dev.page);
  note(id, `${name}: 一覧 ${s0.length} 行(DB の行 ${await csvRows()} 行)`);
  await restart(dev);
  await waitBars(dev.page);
  sameRows(id, '圏外で起動し直した後の一覧', s0, await readRows(dev.page));
  await cutBand(dev).catch(() => { throw new Error('期待外: 起動し直した後に、圏外の帯が出ない'); });
});
// P1s(stonebase01): つないで開いたまま /api だけ届かない状態を60秒続け、その間に一覧が崩れない。別の端末(仙台01)がその間にサーバーで1件並べ替える。
//   届くように戻すと、帯が消え、その1件が一覧に出て、開き直した画面(サーバーから読んだ画面)と一覧が同じになる
await run('P1s', 'つないだまま /api だけ60秒届かなくても一覧が崩れず、戻すと別の端末の変更が出る [stonebase01]', async (id) => {
  const dev = await launch('stonebase01', `/tmp/restart-${id}-stonebase01`), other = await startBoard(id, 'sendai01'), p = dev.page;
  const s0 = await openCat(p, CAT);
  note(id, `一覧 ${s0.length} 行`);
  await dev.offline(true);
  const t0 = Date.now();
  sameRows(id, '届かなくなった直後の一覧', s0, await readRows(p));
  await advance(other.page);
  while (Date.now() - t0 < 60_000) await sleep(2000);
  sameRows(id, '60秒届かなかった後の一覧', s0, await readRows(p));
  await waitBars(p);
  await until('圏外の帯', () => band(p).filter({ hasText: '圏外' }).count(), (n) => n > 0, 30_000);
  await dev.offline(false);
  await until('帯が消える', () => band(p).count(), (n) => n === 0, 240_000);
  let s1;
  await until('別の端末の変更が一覧に出る', async () => { s1 = await readRows(p); return fpRows(s1) !== fpRows(s0); }, Boolean, 360_000);
  sameRows(id, '戻した後の一覧(開き直した画面と)', s1, await reopen(dev));
});

/** P2ROW: 触った機械(lanes)の全行を3つの時点で p2-rows.json に書き、順位の表示が時点で違う行の数と値だけを標準出力に出す */
function writeP2Rows(id, lanes, touched, pts) {
  const inLane = (o) => lanes.includes(o.resource);
  const byId = (list) => new Map((list ?? []).map((o) => [o.itemId, o]));
  const view = (pt) => ({ screenRows: pt.screen.filter((r) => lanes.includes(r.lane)), server: pt.server.filter(inLane), copyChunks: pt.copy?.chunks.filter(inLane) ?? null, copyFrozen: pt.copy?.frozen?.filter(inLane) ?? null, copyFetchedAt: pt.copy?.fetchedAt ?? null });
  const out = { lanes, touched: { reorderLane: touched.reorder.lane, reorderedItemId: touched.reorder.key, movedItemId: touched.moved.key, movedTo: touched.moved.to, completedItemId: touched.completed.itemId },
    source: '画面=一覧の行の表示(画面の機械・順位・完了)/ server=サーバーの返事(一覧・changes)を受けた時点の値 / copyChunks・copyFrozen=端末の控え(IndexedDB の kiosk-planning-board-offline-chunks)の値',
    points: { before: view(pts.before), afterOffline: view(pts.afterOffline), reopened: view(pts.reopened) }, operations: rec.ops };
  fs.writeFileSync(`${OUT}/p2-rows.json`, J(out, null, 1));
  const rank = (pt) => byId(pt.screen);
  const [r0, r1, r2] = [pts.before, pts.afterOffline, pts.reopened].map(rank);
  const srv = [pts.before, pts.reopened].map((pt) => byId(pt.server)), cp = byId(pts.afterOffline.copy?.chunks), fz = byId(pts.afterOffline.copy?.frozen);
  const diff = [...new Set([...r0.keys(), ...r1.keys(), ...r2.keys()])].filter((k) => [r0, r1, r2].some((m) => lanes.includes(m.get(k)?.lane)) && new Set([r0, r1, r2].map((m) => m.get(k)?.rank ?? '(行なし)')).size > 1);
  const f = (o) => (o ? `entered ${o.entered}、specialDue ${o.specialDueExpiresAt ?? 'なし'}、alternateRank ${o.alternateRank ?? 'なし'}` : '値なし');
  note(id, `P2ROW: 機械 ${lanes.join('・')} の全行を p2-rows.json に記録(画面の行 ${out.points.before.screenRows.length}/${out.points.afterOffline.screenRows.length}/${out.points.reopened.screenRows.length}、サーバーの返事の行 ${out.points.before.server.length}/${out.points.afterOffline.server.length}/${out.points.reopened.server.length}、控え ${pts.afterOffline.copy ? `あり(frozen ${pts.afterOffline.copy.frozen ? 'あり' : 'なし'})` : '読めず'}、送った書き込み ${rec.ops.length} 件)`);
  note(id, `P2ROW: 順位の表示が3つの時点で違う行 ${diff.length} 件`);
  for (const k of diff.slice(0, 10)) note(id, `P2ROW: 順位 ${[r0, r1, r2].map((m) => m.get(k)?.rank || '空').join(' / ')} | 前(サーバー) ${f(srv[0].get(k))} | 圏外の控え ${f(cp.get(k))}${fz.size ? ` | 圏外の frozen ${f(fz.get(k))}` : ''} | 後(サーバー) ${f(srv[1].get(k))}`);
}
// P2: 圏外のまま、並べ替え・別の機械への移動・片の完了をしてから起動し直す(仙台01の方式だけ)。
//   合否: 送り待ちが 3 件以上入り、起動し直しても同じ操作 id が残る/帯に「保留 N件」/一覧の全行と灰色のチップが同じ → つなぐと送り待ちが0件になり、台帳に1回ずつ、
//   DB の機械・完了が画面と同じ、つないで開き直した一覧が、控えの無い新しい端末で開いた一覧と同じ(復帰前の画面との違いは記録だけ)
await run('P2', '圏外で並べ替え・移動・完了 → 起動し直し → 復帰後に送り待ち0・画面と DB が同じ [sendai01]', async (id) => {
  const dev = await startBoard(id, 'sendai01');
  let p = dev.page;
  const pts = {}; // P2ROW: 3つの時点の記録
  if (P2ROW) { const rows = await fresh(id, CAT); pts.before = await snapAll(p, rows); } // 操作の前: 操作する端末の画面は触らず、別の端末で一覧を読む。控えは操作する端末の物
  await dev.offline(true);
  await cutBand(dev);
  const base = (await outboxIds(p, dev.key)).length;
  const a = await reorder(p);
  const mv = await moveOther(p, a.lane, a.key);
  const tile = await completeTile(p);
  const queued = await until('端末の送り待ち', () => outboxIds(p, dev.key), (o) => o.length >= base + 3, 30_000);
  expect((await band(p).innerText()).includes(`保留 ${queued.length}件`), `圏外の帯に「保留 ${queued.length}件」が出ていない`);
  const r1 = await readRows(p);
  note(id, `圏外で操作した後の一覧 ${r1.length} 行、送り待ち ${queued.length} 件`);
  if (P2ROW) pts.afterOffline = await snapAll(p, r1);
  await restart(dev);
  p = dev.page;
  await waitBars(p);
  const left = await until('起動し直した後の送り待ち', () => outboxIds(p, dev.key), (o) => o.length > 0, 30_000);
  expect(J([...left].sort()) === J([...queued].sort()), `起動し直すと送り待ちが ${queued.length} 件 → ${left.length} 件に変わった`);
  expect((await band(p).innerText()).includes(`保留 ${queued.length}件`), '起動し直した後、帯に「保留」の件数が出ていない');
  sameRows(id, '起動し直した後の一覧', r1, await readRows(p));
  expect(await until('完了のチップが灰色', () => isGrey(p, tile.id).catch(() => false), Boolean, 30_000).catch(() => false), '起動し直した後、完了したチップが灰色でない(または棚に無い)');
  await dev.offline(false);
  await until('送り待ち0', () => outboxIds(p, dev.key), (o) => o.length === 0, 240_000);
  await until('帯が消える', () => band(p).count(), (n) => n === 0, 60_000);
  for (const [op, n] of Object.entries(await ledgerCounts(queued))) expect(n === 1, `操作台帳に ${op} が ${n} 回`);
  expect((await dbLane(dev.site, mv.key)) === mv.to, 'DB の機械が、移した先になっていない');
  expect(J(await completedDb(tile.key)) === '[true]', 'DB の完了が true でない');
  const r3 = await reopen(dev); // つないだ状態で開き直す(サーバーから読んだ画面)
  if (P2ROW) writeP2Rows(id, [a.lane, mv.to], { reorder: a, moved: mv, completed: { itemId: tile.key } }, { ...pts, reopened: await snapAll(dev.page, r3) });
  note(id, `復帰前の画面との違い(記録だけ。前の版でも出る): ${diffRows(r1, r3).text}`);
  expect(r3.find((r) => r.id === mv.key)?.lane === mv.to, '一覧で、移した行が移した先の機械に出ていない');
  sameRows(id, 'つないで開き直した一覧(控えの無い新しい端末で開いたサーバーの一覧と)', await fresh(id, CAT), r3);
});

// P3a: 前の版で控えを作る(端末のフォルダを空にして、つないで開く。前の版の控えは kiosk-planning-board-offline)。一覧の全行を /profiles に記録する
await run('P3a', `前の版で控えを作る(端末の中身を空から、${CAT})`, async (id, name) => {
  fs.rmSync(profile(name), { recursive: true, force: true }); fs.mkdirSync(profile(name), { recursive: true });
  const dev = await startBoard(id, name, { dir: profile(name), kind: 'old' });
  const rows = await readRows(dev.page);
  const c = await copyInfo(dev.page, CATS[CAT][0]);
  expect(c.old > 0 && c.chunks === 0, `前の版の控えだけがあるはずが、前の版 ${c.old} 件・新しい版 ${c.chunks} 件`);
  setState(name, { rows, appOld: await appId(dev.page), cat: CAT }, false);
  note(id, `${name}: 前の版の控えを作った(一覧 ${rows.length} 行、機械 ${new Set(rows.map((r) => r.lane)).size} 台)。この後 site.sh up <新しい版> --keep-data`);
});
/** P3b・P4b: つないで開く(新しい版の画面に替わるまで最大3回読み直す)→ 新しい版の控え → 圏外で起動し直す。
 *  P4b(again)は、P4a でサーバーが進んでいるので、一覧の比べ先を P3a の記録ではなく、控えの無い新しい端末で開いたサーバーの一覧にする */
async function openNew(id, name, again) {
  const st = getState()[name];
  expect(st?.rows, '流せず: P3a の記録が無い(P3a を先に流す。端末のフォルダは /profiles にある)');
  expect(!again || st.advanced, '流せず: P4a でサーバーを進めた記録が無い(P4a を先に流す)');
  const dev = await launch(name, profile(name));
  const p = dev.page, isNew = async () => (again ? (await appId(p)) === st.appNew : (await appId(p)) !== st.appOld);
  await ensureBoard(p, st.cat); await waitBars(p);
  for (let i = 0; i < 3 && !(await isNew()); i++) { await p.reload({ waitUntil: 'domcontentloaded' }); await ensureBoard(p, st.cat); await waitBars(p); }
  expect(await isNew(), '新しい版の画面に替わらない(つないで3回読み直しても前の版のまま。版の指定を確かめる)');
  setState(name, { appNew: await appId(p) });
  dev.site = await siteOf(dev.key);
  await ready(dev, st.cat, 'chunks');
  const truth = again ? await fresh(id, st.cat) : st.rows;
  sameRows(id, again ? 'つないだ後の一覧(控えの無い新しい端末で開いたサーバーの一覧と)' : 'つないで開いた一覧(前の版で控えを作った時と)', truth, await catchUp(p, truth, again ? 180_000 : 60_000));
  const old = (await copyInfo(p, CATS[st.cat][0])).old;
  await restart(dev);
  await waitBars(dev.page);
  sameRows(id, '圏外で起動し直した一覧', truth, await readRows(dev.page));
  note(id, `前の版の控えは ${old > 0 ? '残っている' : '無い'}、開いた画面は${(await appId(dev.page)) === getState()[name].appNew ? '新しい版' : '新しい版ではない'}`);
}
await run('P3b', '新しい版に替えて、一度つないで開く → 圏外で開ける', (id, name) => openNew(id, name, false));
// P4a: 前の版へ戻して、圏外では古い控えで開き、つなぐと追いつく(合否: 一覧が P3a と同じ、帯が消える、つないだ後の一覧が P3a と同じ。画面の版と控えの時刻は記録だけ)。
//   最後に、別の端末(stonebase01)で並べ替えを1件してサーバーを進めておく(P4b が、少し古い控えから始まる状態を作る)
await run('P4a', '前の版へ戻す → 圏外で開く → つなぐと追いつく', async (id, name) => {
  const st = getState()[name];
  expect(st?.rows && st.appNew, '流せず: P3a と P3b の記録が無い');
  const dev = await launch(name, profile(name), true);
  const p = dev.page;
  await waitBars(p);
  sameRows(id, '前の版へ戻した後、圏外で開いた一覧', st.rows, await readRows(p));
  const app = await appId(p);
  note(id, `圏外で開いた画面は${app === st.appOld ? '前の版' : app === st.appNew ? '新しい版(前の版の画面は端末に無い)' : '知らない版'}`);
  const before = (await copyInfo(p, CATS[st.cat][0])).oldNewest; // 前の版の控え(kiosk-planning-board-offline)だけの時刻
  await dev.offline(false);
  await until('帯が消える', () => band(p).count(), (n) => n === 0, 240_000);
  for (let i = 0; i < 3 && (await appId(p)) !== st.appOld; i++) { await p.reload({ waitUntil: 'domcontentloaded' }); await ensureBoard(p, st.cat); await waitBars(p); }
  note(id, `つないだ後の画面は${(await appId(p)) === st.appOld ? '前の版に替わった' : '前の版に替わらなかった(読み直し3回)'}`);
  sameRows(id, 'つないで開いた一覧', st.rows, await catchUp(p, st.rows, 60_000));
  const t1 = Date.now(), moved = await until('前の版の控えの時刻', async () => (await copyInfo(p, CATS[st.cat][0])).oldNewest, (t) => t > before, 120_000).then(() => true, () => false);
  note(id, `前の版の控え(kiosk-planning-board-offline)の時刻は、つないだ後${moved ? `さらに ${(Date.now() - t1) / 1000} 秒待って進んだ` : '120秒待っても進まなかった'}(開く前 ${before ? '記録あり' : '記録なし'})`);
  const helper = await launch('stonebase01', '/tmp/restart-P4a-stonebase01');
  await ensureBoard(helper.page, st.cat); await waitBars(helper.page);
  await advance(helper.page);
  setState(name, { advanced: true });
  note(id, '別の端末(stonebase01)で並べ替えを1件して、サーバーを進めた');
});
// P4b: 新しい版が自分の少し古い控え(chunks)から始めても、つないだ後の一覧がサーバー(控えの無い新しい端末で開いた画面)と同じ。圏外で起動し直した一覧も同じ
await run('P4b', 'もう一度新しい版にして、一度つないで開く → 圏外で開ける', (id, name) => openNew(id, name, true));

// P5: 保存の直後に強制終了(ブラウザのプロセスを SIGKILL)→ 開き直して一覧が出る。
//   つないだまま棒を1つ並べ替え、書き込みの返事の後に控えの時刻が進むのを待ち(8秒で諦める)、その 0.3 秒後・1.5 秒後に止める。止めた後は圏外で開き直す。
//   合否: ガントの棒が出て、一覧の全行が操作の前か、操作の後(つないで読んだ一覧)のどちらかと同じ(半端な控えにならない)
await run('P5', `保存の直後に強制終了 → 開き直して一覧が出る(${CAT})`, async (id, name) => {
  const dev = await startBoard(id, name);
  let s = await readRows(dev.page);
  note(id, `一覧 ${s.length} 行`);
  for (const [i, wait] of [300, 1500].entries()) {
    if (i > 0) await ready(dev, CAT);
    const p = dev.page, before = (await copyInfo(p, CATS[CAT][0])).newest;
    await advance(p);
    const saved = await until('控えの時刻', async () => (await copyInfo(p, CATS[CAT][0])).newest, (t) => t > before, 8000).then(() => true, () => false);
    await sleep(wait);
    await restart(dev, { cut: true, kill: true });
    await waitBars(dev.page);
    const off = await readRows(dev.page);
    const on = await reopen(dev);
    const was = diffRows(s, off), now = diffRows(on, off);
    expect(was.ok || now.ok, `${i + 1}回目(控えの更新を${saved ? '確かめて' : '確かめられず'} ${wait} ミリ秒後に強制終了)の後に圏外で開いた一覧が、操作の前とも後とも違う: 前と ${was.text} / 後と ${now.text}`);
    note(id, `${i + 1}回目(${wait} ミリ秒後に強制終了、控えの更新を${saved ? '確かめた' : '確かめられず'}): 圏外で開いた一覧 ${off.length} 行は操作の${now.ok ? '後' : '前'}と同じ`);
    s = on;
  }
});

// P6: 切削・研削・「両方」(工程のメニュー)を順につないで開いた後、圏外で3つとも切り替えられる(合否: 圏外で切り替えた3つの一覧が、つないで開いた時と同じ)
await run('P6', '切削・研削・両方を順に開いた後、圏外で3つとも切り替えられる', async (id, name) => {
  const dev = await startBoard(id, name, { cat: '切削' });
  const p = dev.page, online = {};
  let prev;
  for (const cat of ['切削', '研削', '両方']) {
    if (prev) await ensureBoard(p, cat);
    online[cat] = await readRows(p, prev && fpRows(online[prev]));
    await until(`${cat}の控え`, () => copyInfo(p, CATS[cat][0]), (c) => c.old + c.chunks > 0, 120_000);
    note(id, `${cat}: 一覧 ${online[cat].length} 行、機械 ${new Set(online[cat].map((r) => r.lane)).size} 台`);
    prev = cat;
  }
  await dev.offline(true);
  await cutBand(dev);
  for (const cat of ['研削', '両方', '切削']) {
    await ensureBoard(p, cat).catch((e) => { throw new Error(`期待外: 圏外で「工程」を${cat}に切り替えられない(${String(e.message).split('\n')[0]})`); });
    sameRows(id, `圏外で${cat}に切り替えた一覧`, online[cat], await readRows(p, fpRows(online[prev])));
    prev = cat;
  }
});

// P8(切り分け。合否は付けず、記録だけ): 端末の中身を空にして開き、一覧が出た直後に研削 → 切削に替え、切削の一覧に替わるまでの秒(最大6分)と、切削の要求が出た秒を記録する
await run('P8', '空の端末で開いた直後に工程を切削に替える(記録だけ) [sendai01]', async (id, name) => {
  const dev = await launch(name, `/tmp/restart-${id}-${name}`), p = dev.page;
  let asked = null;
  p.on('request', (r) => { if (asked === null && /category=cutting/.test(r.url())) asked = Date.now(); });
  await ensureBoard(p, '研削', { wait: false }); await waitBars(p);
  const first = J(await lanes(p)), t0 = Date.now();
  await ensureBoard(p, '切削', { wait: false });
  let switched = null;
  while (switched === null && Date.now() - t0 < 360_000) { if (J(await lanes(p)) !== first) switched = (Date.now() - t0) / 1000; else await sleep(1000); }
  const text = `開いた直後に切削に替えてから、切削の要求が出るまで ${asked === null ? '出ず' : `${(asked - t0) / 1000} 秒`}、一覧が切削に替わるまで ${switched === null ? '6分たっても替わらず' : `${switched} 秒`}`;
  obs(id, { kind: 'result', asked: asked === null ? null : (asked - t0) / 1000, switched });
  note(id, text);
});

// P7: 2台で同じ品目を編集して、競合の知らせが出る(合否: 「ほかの変更と重なったため保存しませんでした」がどちらかの画面に出て、DB は先に保存した側のまま)。
//   仙台01が先に保存して DB の版が進んだ後、画面を読み直す前の stonebase01 が同じ品目を変える(2台とも既定の工程。画面の定期の読み直しは5分ごと)
await run('P7', '2台で同じ品目を編集して、競合の知らせが出る', async (id) => {
  const a = await launch('sendai01', '/tmp/restart-P7-sendai01'), b = await launch('stonebase01', '/tmp/restart-P7-stonebase01');
  await Promise.all([showBoardList(a.page), showBoardList(b.page)]);
  const site = await siteOf(a.key), t = await pickRanked(a.page, site);
  const [x, y] = [3, 4, 5, 6].filter((n) => n !== Number(t.rank));
  await until('相手の画面にも同じ品目', () => b.page.locator(`[data-planning-board-item-id="${t.id}"]`).count(), (n) => n > 0);
  await setRank(a.page, t.id, x);
  const saved = await until('DB の番号', () => overrideOf(site, t.id), (o) => o.version > t.db.version, 60_000); // 先に保存された状態(画面の数字は「その機械で何番目か」で、DB の番号とは別なので、DB 同士で比べる)
  const seen = [a, b].map((d) => d.page.getByText(CONFLICT).first().waitFor({ timeout: 30_000 }).then(() => d.name, () => null));
  await setRank(b.page, t.id, y, { wait: false });
  const who = (await Promise.all(seen)).filter(Boolean);
  note(id, `仙台01が ${x}、stonebase01 が ${y}。知らせが出た端末: ${who.join(',') || 'なし'}`);
  expect(who.length > 0, '競合の知らせが、どちらの画面にも出ない(古い画面から同じ品目を変えたのに)');
  const now = await overrideOf(site, t.id);
  expect(now.rank === saved.rank && now.version === saved.version, '後から保存した側の変更が DB に入った(DB の番号か版が、先に保存した後から変わっている)');
  note(id, `stonebase01 の画面の番号: ${await until('読み直し', () => rankText(b.page, t.id), (v) => v === String(x), 60_000).catch(() => '読み直されず(60秒)')}`);
});

await closeMine();
await closeAll();
finish('planning-board-restart');