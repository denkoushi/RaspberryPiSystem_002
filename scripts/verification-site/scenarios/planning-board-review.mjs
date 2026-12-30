// 製番ボードの総点検(B1〜B14)。見つけて証拠を残すだけで、アプリは直さない。
// 使い方: site.sh run planning-board-review [B6 B8s …](番号を付けるとその番号だけ。末尾 s は stonebase01 で流す。どの番号も単独で流せる)。
// 守っていること: DB は読むだけ。書き込みは必ず画面から(例外は、写しに無いパレットを作る B14 の準備 planning-board-review.api.mjs だけ)。使う棒・製番・部品は DB と画面から条件で選び、値はこのファイルに書かない。
// 注意: B1 と B1s は全部のチェックを外す(登録は残る)ので最後に流し、流した後は site.sh up で DB を戻す。1回の run は20分で切れるので、番号を分けて流す。
// 記録: observations.jsonl(秒・画面・DB・台帳)、events.jsonl(4xx/5xx・pageerror)、PNG。「期待外:」で始まる失敗は不具合の候補、それ以外は台本側の問題の可能性が高い。
import fs from 'node:fs';
import { BOARD, OUT, closeAll, finish, ledgerCounts, openDevice, outboxIds, siteOf, sql, trackOps, until, waitLocalReady } from './lib.mjs';
import { S, expect, note, obs, shot, softExpect, timed } from './review-lib.mjs';

const DASH = '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01'; // アプリの定数(製番ボードの CsvDashboard)
const LANE_BARS = '[data-gantt-bar-item]';
const TILE = '[data-testid^="planning-shelf-tile-"]';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
/** 品目の識別子 'row:<b64>' から [製番, 品番, 資源CD, 工順, 製造order]。行でない棒(片、「標準工数入力忘れ」の印)は空を返す */
const dec = (id) => (/row:/.test(id) ? JSON.parse(Buffer.from(id.replace(/^.*row:/, ''), 'base64url').toString()) : ['', '', null, '', '']);
/** 「標準工数入力忘れ」の印。読むだけの棒で、順位を持てない(動かした後は場所が変わる)。並びには数えず、本数を別に見る */
const isMark = (key) => key.startsWith('missing-standard-hours');
const keyOfTestId = (t) => t.replace(/^planning-(gantt-bar|shelf-tile)-/, '');

// ---- 台帳(サーバーが受けた書き込みの記録。操作の種類と対象が全部ここに残る) ----
const ledgerRows = async (site) => (await sql(`select "operationId" as op, "operationType" as type, "targetKeys" as keys, "responseStatus" as status from "ProductionScheduleGrindingPlanningBoardOperationLedger" where "siteKey" = $1 order by "createdAt", id`, [site])).map((r) => ({ ...r, keys: r.keys ?? [] }));
/** n 件を超えて台帳に入るまで待つ(want 件) */
async function ledgerNew(site, before, want = 1, label = '台帳') {
  const rows = await until(label, () => ledgerRows(site), (r) => r.length >= before + want, 30_000);
  await sleep(600); // 余計な2件目が来ないか、少しだけ見る
  const now = await ledgerRows(site);
  return now.slice(before);
}

/** サーバーのメモリの状態(端末の口から見える health)。重くなっていく様子を残す */
const apiHeap = async (dev) => { try { const j = await (await fetch(`${dev.terminal.origin}/api/system/health`)).json(); return j.checks?.memory?.message?.replace(/Allocated heap usage /, '') ?? j.status; } catch (e) { return `health ${e.message}`; } };

// ---- 盤面 ----
const barCount = (page) => page.locator(LANE_BARS).count();
async function waitBars(page, timeout = 90_000) {
  await until('ガントの棒', () => barCount(page), (n) => n > 0, timeout);
}
const btn = (page, name) => page.getByRole('button', { name, exact: true }).first();

/** 画面が送った書き込み(PUT・DELETE と、読み取りでない POST)と、その返事の状態 */
function watchWrites(page) {
  const writes = [];
  const read = /process-chips|target-times|grinding-planning-board\/changes|\/load/;
  page.on('request', (q) => { if (/\/api\/clients\/logs/.test(q.url())) obs('log', { kind: 'client-log', body: (q.postData() ?? '').slice(0, 600) }); });
  page.on('response', (r) => {
    const q = r.request();
    if (q.method() === 'GET' || read.test(r.url()) || !/\/api\/kiosk\/production-schedule\//.test(r.url())) return;
    writes.push({ method: q.method(), url: r.url().replace(/^.*\/api\/kiosk\/production-schedule\//, ''), status: r.status(), body: (q.postData() ?? '').slice(0, 300), at: Date.now() });
  });
  return writes;
}
const instrument = (dev) => { dev.ops = trackOps(dev.page); dev.writes = watchWrites(dev.page); };

/** 端末を開いて棒が出るまで。ローカル運用の端末は、端末の中の写しの準備まで待つ。秒を残す */
async function openBoard(id, name) {
  const t0 = Date.now();
  const dev = await openDevice(name);
  instrument(dev);
  await waitBars(dev.page);
  obs(id, { kind: 'time', label: `${name} を開いて棒が出るまで(端末を立ち上げる時間を含む)`, seconds: (Date.now() - t0) / 1000, slow: Date.now() - t0 > 5000 });
  dev.site = await siteOf(dev.key);
  obs(id, { kind: 'memory', label: `${name} を開いた直後のサーバーのメモリ`, text: await apiHeap(dev) });
  dev.local = name === 'sendai01';
  if (dev.local) await waitLocalReady(dev);
  return dev;
}
/** 同じ端末の中身で画面を開き直して、棒が出るまでの秒を測る */
async function reopenBoard(id, dev, label = '開き直して棒が出るまで') {
  let boardMs = null, aborted = 0;
  await timed(id, `${dev.name} ${label}`, async () => {
    await dev.reopen(BOARD);
    instrument(dev);
    dev.page.on('requestfailed', (q) => { if (/grinding-planning-board\?/.test(q.url())) aborted++; });
    dev.page.on('requestfinished', async (q) => { if (boardMs === null && /grinding-planning-board\?/.test(q.url())) { const t = q.timing(); if (t.responseEnd > 0) boardMs = Math.round(t.responseEnd); } });
    await waitBars(dev.page);
  }, 5);
  if (boardMs !== null) obs(id, { kind: 'time', label: `  うち盤面の最初のページをサーバーから取るまで(${dev.name}、途中で打ち切って取り直した回数 ${aborted})`, seconds: boardMs / 1000, slow: boardMs > 3000 });
}
/** 書き込みの前の目印(台帳の件数と、画面が送った書き込みの件数) */
const mark = async (dev) => ({ ledger: (await ledgerRows(dev.site)).length, writes: dev.writes.length });
/**
 * 書き込みの後の共通点検。画面が want 件の書き込みを送り、返事が成功で、(ローカル運用の端末は)送信待ちが空になり、
 * 台帳にそれぞれ1回入ること。fail:true なら、失敗の返事を期待外にしないで返す
 */
async function settled(id, dev, m, want = 1, { fail = false, ledger = true } = {}) {
  await until('書き込みの返事', async () => dev.writes.length, (n) => n >= m.writes + want, 30_000);
  await sleep(500);
  const sent = dev.writes.slice(m.writes);
  const bad = sent.filter((w) => w.status >= 300);
  obs(id, { kind: 'writes', device: dev.name, writes: sent.map((w) => `${w.method} ${w.url.replace(/[0-9a-f-]{36}/g, ':id')} ${w.status}`) });
  note(id, `${dev.name} が送った書き込み ${sent.length} 件: ${sent.map((w) => `${w.method} ${w.url.replace(/[0-9a-f-]{36}/g, ':id').slice(0, 60)} → ${w.status}`).join(' / ')}`);
  if (fail) return { sent, bad };
  expect(sent.length === want, `画面が送った書き込みが ${sent.length} 件(期待 ${want} 件)`);
  expect(bad.length === 0, `書き込みが失敗した: ${bad.map((w) => `${w.method} ${w.url.slice(0, 80)} → ${w.status} ${w.body.slice(0, 120)}`).join(' / ')}`);
  if (dev.local && ledger) {
    await until('送信待ちが空', () => outboxIds(dev.page, dev.key), (o) => o.length === 0, 30_000);
    const rows = await ledgerNew(dev.site, m.ledger, want);
    const ids = [...new Set(dev.ops.filter((o) => o.method !== 'GET').map((o) => o.id))];
    const counts = ids.length ? await ledgerCounts(ids) : {};
    const notOnce = Object.entries(counts).filter(([, n]) => n !== 1);
    obs(id, { kind: 'ledger', device: dev.name, types: rows.map((r) => r.type), statuses: rows.map((r) => r.status), pageOps: ids.length, notOnce });
    note(id, `操作台帳に ${rows.length} 件: ${rows.map((r) => r.type).join(',')}`);
    expect(rows.length === want, `操作台帳に入った操作が ${rows.length} 件(期待 ${want} 件: ${rows.map((r) => r.type).join(',')})`);
    expect(notOnce.length === 0, `画面が送った操作が台帳に1回ずつ入っていない: ${J(notOnce)}`);
  }
  return { sent, bad };
}

// ---- DB(読むだけ) ----
const overrides = async (site, keys) => (await sql(`select "itemKey" as k, "alternateRank" as rank, "overrideResourceCd" as res, "orderPinned" as pinned, "entered", "overrideDueDate"::text as due, "specialDueKind" as special from "ProductionScheduleGrindingPlanningBoardOverride" where "csvDashboardId" = $1 and "siteKey" = $2 and "itemKey" = any($3) order by 1`, [DASH, site, keys]));
/** 行の完了。品目の識別子から CsvDashboardRow を引く([製番, 品番, 資源CD, 工順, 製造order]) */
async function completedDb(key) {
  const [fseiban, fhincd, res, kojun, no] = dec(key);
  const r = await sql(`select coalesce(p."isCompleted", false) as done from "CsvDashboardRow" r left join "ProductionScheduleProgress" p on p."csvDashboardRowId" = r.id
    where r."csvDashboardId" = $1 and r."rowData"->>'ProductNo' = $2 and r."rowData"->>'FHINCD' = $3 and r."rowData"->>'FSIGENCD' = $4 and r."rowData"->>'FKOJUN' = $5 and r."rowData"->>'FSEIBAN' = $6`, [DASH, no, fhincd, res, kojun, fseiban]);
  return r.map((x) => x.done);
}

// ---- ガントの共通部品(B6 以降が使う) ----
const laneBars = (p, lane) => p.evaluate((lane) => {
  const els = [...document.querySelectorAll(`[data-gantt-lane][data-resource-code="${lane}"] [data-gantt-bar-item]`)];
  return els.map((b) => { const r = b.getBoundingClientRect(); const t = b.getAttribute('data-testid'); return { key: b.getAttribute('data-gantt-bar-item'), seg: /-segment-/.test(t), x: r.x, y: r.y, w: r.width, h: r.height }; });
}, lane);
const uniqKeys = (bars) => [...new Set(bars.map((b) => b.key))].filter((k) => !isMark(k));
/** 加工機の列の中の並び(左から右。同じ棒の続きは1つにまとめる) */
const laneOrder = async (p, lane) => uniqKeys((await laneBars(p, lane)).sort((a, c) => a.x - c.x));
/** 加工機の列に画面が並べた順(要素の順)。前の工程を待つ棒のすき間には後ろの棒が先に入る(#2563)ので、左からの順とは違うことがある */
const laneQueue = async (p, lane) => uniqKeys(await laneBars(p, lane));
const laneCodes = (p) => p.evaluate(() => [...document.querySelectorAll('[data-gantt-lane]')].map((l) => l.getAttribute('data-resource-code')));
const allKeys = (p) => p.evaluate(() => [...new Set([...document.querySelectorAll('[data-gantt-bar-item]')].map((b) => b.getAttribute('data-gantt-bar-item')))]);
/**
 * DB の並び(個別の順位の小さい順)と画面の並びが食い違っている加工機。空なら全部合っている。
 * 順位は、画面が並べた順と同じであること。左からの位置が順位と逆の2本は、先の棒が前の工程の終わりを待っていて、その終わりより前に後の棒が始まるときだけ認める。
 * 同じ部品の後の工程が、前の工程より左で始まっているのも食い違いに数える
 */
async function dbOrderNg(dev, p) {
  // 見えている所から遠い加工機の棒は、画面が作らない。前の工程の棒を見落とさないよう、列を順に見える所へ出して全部集める
  const view = p.locator('[data-gantt-viewport]').first(), top = await view.evaluate((v) => v.scrollTop);
  const lanes = [];
  for (const lane of await laneCodes(p)) {
    await p.locator(`[data-gantt-lane][data-resource-code="${lane}"]`).evaluate((l) => { l.closest('[data-gantt-viewport]').scrollTop += l.getBoundingClientRect().top - l.closest('[data-gantt-viewport]').getBoundingClientRect().top - 100; });
    await sleep(200);
    lanes.push([lane, await laneBars(p, lane)]);
  }
  await view.evaluate((v, y) => { v.scrollTop = y; }, top);
  await sleep(200);
  const rows = new Map((await overrides(dev.site, [...new Set(lanes.flatMap(([, bars]) => bars.map((b) => b.key)))])).map((r) => [r.k, r]));
  const span = new Map(); // 棒の始めと終わり(続きの棒も合わせる)
  for (const [, bars] of lanes) for (const b of bars) { const o = span.get(b.key); span.set(b.key, { x: Math.min(o?.x ?? Infinity, b.x), end: Math.max(o?.end ?? -Infinity, b.x + b.w) }); }
  const parts = new Map();
  for (const k of span.keys()) { const [fseiban, fhincd, , , no] = dec(k); if (!fseiban) continue; const q = J([fseiban, fhincd, no]); parts.set(q, [...(parts.get(q) ?? []), k]); }
  const before = new Map(); // 棒 → 1つ前の工程の棒
  const bad = [];
  for (const ks of parts.values()) {
    ks.sort((x, y) => Number(dec(x)[3]) - Number(dec(y)[3]));
    for (let i = 1; i < ks.length; i++) { before.set(ks[i], ks[i - 1]); if (Number(dec(ks[i])[3]) > Number(dec(ks[i - 1])[3]) && span.get(ks[i]).x < span.get(ks[i - 1]).x - 1) bad.push(`${dec(ks[i])[2]} 工程が逆`); }
  }
  for (const [lane, bars] of lanes) {
    const scr = uniqKeys(bars).filter((k) => rows.get(k)?.rank != null && (rows.get(k).res ?? dec(k)[2]) === lane);
    const ranked = [...scr].sort((x, y) => rows.get(x).rank - rows.get(y).rank);
    if (J(ranked) !== J(scr)) { bad.push(lane); continue; }
    const waits = (k, x) => before.has(k) && span.get(before.get(k)).end > x;
    const odd = ranked.filter((k, i) => ranked.slice(i + 1).some((later) => span.get(later).x < span.get(k).x - 1 && !waits(k, span.get(later).x)));
    if (odd.length) bad.push(`${lane} 左からの順(前の工程待ちで説明できない棒 ${odd.length} 本)`);
  }
  return bad;
}
/** 棒の DB 上の加工機(個別の指定が無ければ、元の加工機) */
const dbLane = async (dev, key) => (await overrides(dev.site, [key]))[0]?.res ?? dec(key)[2];
/** 加工機の列を、ガントの見えている所へ出す(下の列は棚の部品の裏に隠れていて、マウスではつかめない) */
const showLane = async (p, lane) => { await p.locator(`[data-gantt-lane][data-resource-code="${lane}"]`).evaluate((l) => l.scrollIntoView({ block: 'center' })); await sleep(800); };
/** その点に見えている加工機の列と棒 */
const seenAt = (p, { x, y }) => p.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return { lane: e?.closest('[data-gantt-lane]')?.getAttribute('data-resource-code') ?? null, key: e?.closest('[data-gantt-bar-item]')?.getAttribute('data-gantt-bar-item') ?? null }; }, [x, y]);
async function dragBar(p, from, to, { through } = {}) {
  await p.mouse.move(from.x, from.y); await p.mouse.down();
  await p.mouse.move(from.x - 6, from.y, { steps: 3 });
  for (const t of through ?? []) await p.mouse.move(t.x, t.y, { steps: 8 });
  await p.mouse.move(to.x, to.y, { steps: 15 });
  await sleep(200);
}
const undoBtn = (p) => btn(p, '↶ 戻す');
const center = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });


/** 書き込みの件数が決まっていない操作(全部の加工機に効くもの)の後の点検。書き込みが出尽くすまで待ってから、全部が成功したことを見る */
async function settledAny(id, dev, m, min = 1, opt = {}) {
  await until('書き込み', async () => dev.writes.length, (n) => n >= m.writes + min, 30_000);
  if (dev.local) await until('送信待ちが空', () => outboxIds(dev.page, dev.key), (o) => o.length === 0, 120_000);
  for (let last = -1; dev.writes.length !== last;) { last = dev.writes.length; await sleep(3500); }
  return settled(id, dev, m, dev.writes.length - m.writes, opt);
}
const boardSig = async (p) => J(await Promise.all((await laneCodes(p)).map(async (c) => [c, await laneOrder(p, c)])));
/** 順番が落ち着くまで待つ(書き込みの返事の後に、画面の順番がもう一度変わることがある)。落ち着いた順番を返し、変わったら秒を残す */
async function stableSig(id, label, p) {
  const t0 = Date.now(); let last = await boardSig(p), since = Date.now(), changedAt = null;
  while (Date.now() - since < 7000 && Date.now() - t0 < 90_000) { await sleep(1500); const s = await boardSig(p); if (s !== last) { last = s; since = Date.now(); changedAt = (Date.now() - t0) / 1000; } }
  if (changedAt !== null) { note(id, `${label}: 書き込みの返事の ${changedAt} 秒後に、画面の順番がもう一度変わった`); obs(id, { kind: 'time', label: `${label}: 返事の後に順番が落ち着くまで`, seconds: changedAt, slow: changedAt > 1 }); }
  return last;
}
const barAttr = (p, key) => p.locator(`[data-gantt-bar-item="${key}"]`).first().getAttribute('data-gantt-pinned');


// ---- 番号の登録: 書き込みのある番号は sendai01(番号そのまま)と stonebase01(番号の末尾に s)で流す ----
const both = async (id, title, fn) => {
  await S(id, `${title} [sendai01]`, (n) => fn(n, 'sendai01'));
  await S(`${id}s`, `${title} [stonebase01]`, (n) => fn(n, 'stonebase01'));
};
const only = (id, title, fn) => S(id, `${title} [sendai01]`, (n) => fn(n, 'sendai01'));

// ================= B2 =================
// 期待: 「製番」「資源CD」で表示が切り替わり(資源CDは加工機の列、製番は製番ごとの行)、一覧の「未完」「両方」「完了」で行の数が変わる(両方=未完+完了)。
//   工程の「研削」「切削」「両方」で、出てくる加工機が入れ替わる(両方は両方の和)。どれも画面が1秒以内に変わる。
const rowsAll = (p) => p.evaluate(async () => { window.dispatchEvent(new Event('beforeprint')); await new Promise((r) => setTimeout(r, 400)); const n = document.querySelectorAll('tr[data-planning-board-item-id]').length; window.dispatchEvent(new Event('afterprint')); return n; });
const processPick = async (p, label) => { await p.locator('button[aria-label="工程"]').click(); await p.locator('button[aria-pressed]').filter({ hasText: new RegExp(`^${label}$`) }).last().click(); };

await only('B2', '表示の切り替え(製番・資源CD、未完・両方・完了、研削・切削)', async (id, name) => {
  const dev = await openBoard(id, name);
  const p = dev.page;
  const lanes0 = await laneCodes(p), grind0 = new Set(lanes0), k0 = await allKeys(p);
  // 製番 ⇄ 資源CD(ガント)
  await timed(id, '「製番」に切り替えて加工機の列が消えるまで', async () => { await btn(p, '製番').click(); await until('列', () => laneCodes(p), (l) => l.length === 0); }, 1);
  const seibanText = (await p.locator('[data-testid="planning-board-gantt"]').innerText()).replace(/\s+/g, ' ');
  softExpect(seibanText.includes(dec(k0[0])[0]), '「製番」表示に、盤面の製番の行が出ていない');
  await shot(dev, id, 'seiban-gantt');
  await timed(id, '「資源CD」に戻して加工機の列が出るまで', async () => { await btn(p, '資源CD').click(); await until('列', () => laneCodes(p), (l) => l.length === lanes0.length); }, 1);
  // 一覧: 未完・両方・完了
  await btn(p, 'ガント').click(); await p.locator('[data-planning-board-item-id]').first().waitFor({ timeout: 30_000 });
  const counts = { 未完: await rowsAll(p) };
  let prev = counts.未完;
  for (const f of ['完了', '両方', '未完']) {
    await timed(id, `一覧で「${f}」を押して行の数が変わるまで`, async () => { await btn(p, f).click(); counts[f] = await until(`${f}の行数`, () => rowsAll(p), (n) => n !== prev, 60_000); }, 1);
    prev = counts[f]; await sleep(3000); counts[f] = await rowsAll(p); prev = counts[f];
  }
  note(id, `一覧の行数(資源CD表示、着の絞り込み付き): 未完 ${counts.未完} / 両方 ${counts.両方} / 完了 ${counts.完了}`);
  softExpect(counts.両方 >= counts.未完, '「両方」の行数が「未完」より少ない');
  softExpect(counts.両方 === counts.未完 + counts.完了, `「両方」(${counts.両方})が「未完」+「完了」(${counts.未完 + counts.完了})と合わない`);
  await btn(p, 'ガント').click(); await waitBars(p);
  // 工程: 切削 → 両方 → 研削
  const sets = {};
  for (const label of ['切削', '両方', '研削']) {
    const t0 = Date.now();
    await processPick(p, label);
    const ok = (l) => label === '研削' ? J(l) === J(lanes0) : label === '切削' ? l.length > 0 && !l.some((c) => grind0.has(c)) : l.length > 0 && lanes0.every((c) => l.includes(c)) && l.length > lanes0.length + 5;
    sets[label] = await until(`${label}の加工機`, () => laneCodes(p), ok, 60_000).catch(async () => laneCodes(p));
    const sec = (Date.now() - t0) / 1000;
    obs(id, { kind: 'time', label: `工程を「${label}」にして加工機の列が入れ替わるまで`, seconds: sec, slow: sec > 1 });
    note(id, `工程「${label}」: ${sec}秒、加工機 ${sets[label].length} 台 ${sets[label].join(',')}`);
    await shot(dev, id, `process-${label}`);
  }
  const cut = new Set(sets.切削), grind = grind0;
  softExpect(sets.切削.length > 0 && ![...cut].some((c) => grind.has(c)), `「切削」の加工機に研削の加工機が混ざっている(${[...cut].filter((c) => grind.has(c))})`);
  softExpect([...cut, ...grind].every((c) => sets.両方.includes(c)), '「両方」に、研削と切削の加工機が全部は出ていない');
  softExpect(J(sets.研削) === J(lanes0), '「研削」に戻しても、加工機の列が最初の並びに戻らない');
});

// ================= B5 =================
// 期待: 幅(1日・2日・4日…8週)を選ぶと棒が細くなる(幅が広いほど細い)。‹ › で2時間ずつ横に動く。「納期から」「今日から」で棒の並べ方が変わる。
//   パレットで色分けを外すと遅れの棒が赤くなる。「遅れ」の件数と、赤い棒の数が合う。どれも画面が1秒以内に変わる。
const firstBarWidth = async (p) => (await p.evaluate(() => { const bs = [...document.querySelectorAll('[data-gantt-lane] [data-gantt-bar-item]')].filter((b) => !/-segment-/.test(b.getAttribute('data-testid'))).map((b) => b.getBoundingClientRect().width).filter((w) => w > 6); return bs.length ? Math.max(...bs.slice(0, 40)) : 0; }));
const labelX = (p, text) => p.evaluate((t) => { const e = [...document.querySelectorAll('[data-gantt-viewport] *')].find((x) => x.children.length === 0 && x.textContent.trim() === t && x.getBoundingClientRect().width > 0); return e ? e.getBoundingClientRect().x : null; }, text);

await only('B5', 'ガント: 幅、左右の移動、今日から・納期から、色分け、遅れ', async (id, name) => {
  const dev = await openBoard(id, name);
  const p = dev.page;
  // 幅
  const widths = {};
  const pick = async (label) => { if (['1日', '2日'].includes(label)) await btn(p, label).click(); else { await p.locator('button[aria-label="他の幅"]').click(); await p.getByRole('button', { name: label, exact: true }).click(); } };
  let prevW = null;
  for (const label of ['1日', '2日', '4日', '1週', '2週', '4週', '8週']) {
    const t0 = Date.now();
    await pick(label);
    await until(`${label}`, () => firstBarWidth(p), (w) => w > 0 && w !== prevW, 15_000).catch(() => {});
    const sec = (Date.now() - t0) / 1000;
    widths[label] = await firstBarWidth(p);
    obs(id, { kind: 'time', label: `幅を「${label}」にして棒の幅が変わるまで`, seconds: sec, slow: sec > 1 });
    prevW = widths[label];
    await sleep(400);
  }
  note(id, `同じ棒の幅(px): ${J(widths)}`);
  const ws = Object.values(widths);
  softExpect(ws.every((w, i) => i === 0 || w <= ws[i - 1]) && ws[1] < ws[0] && ws[3] < ws[1], `幅を広げても棒が細くならない箇所がある: ${J(widths)}(4週と8週は最小の幅で止まる)`);
  await shot(dev, id, 'width-8w');
  await btn(p, '1日').click(); await sleep(1500);
  // ‹ ›
  const hourPx = (await labelX(p, '11時') ?? 0) - (await labelX(p, '10時') ?? 0);
  const x0 = await labelX(p, '10時');
  await timed(id, '「›」を押して2時間先へ動くまで', async () => { await p.locator('button[aria-label="2時間進む"]').click(); await until('動く', () => labelX(p, '10時'), (x) => x !== x0); }, 1);
  const x1 = await labelX(p, '10時');
  softExpect(Math.abs((x0 - x1) - 2 * hourPx) < hourPx * 0.3, `「›」で動いた量(${Math.round(x0 - x1)}px)が2時間分(${Math.round(2 * hourPx)}px)と違う`);
  await p.locator('button[aria-label="2時間戻る"]').click(); await sleep(800);
  softExpect(Math.abs((await labelX(p, '10時')) - x0) < 3, '「‹」で元の位置に戻らない');
  // 納期から ⇄ 今日から
  const barsFwd = await barCount(p);
  await timed(id, '「納期から」を押して棒の並べ方が変わるまで', async () => { await btn(p, '納期から').click(); await until('納期から', async () => (await btn(p, '納期から').getAttribute('aria-pressed')) === 'true' && (await p.locator('[data-testid^="planning-forward-lane-"]').count()) === 0, Boolean, 20_000); }, 1);
  await shot(dev, id, 'backward');
  const lateB = await p.locator('[data-gantt-late="true"]').count();
  await timed(id, '「今日から」に戻して棒の並べ方が戻るまで', async () => { await btn(p, '今日から').click(); await until('今日から', () => p.locator('[data-testid^="planning-forward-lane-"]').count(), (n) => n > 0, 20_000); }, 1);
  // 色分けと遅れ
  const lateBtn = async () => Number(((await btn(p, /^遅れ/).innerText()).match(/\d+/) ?? ['0'])[0]);
  const lateN = await lateBtn();
  const colored = (await p.locator('button[aria-label="製番ごとに色分け"]').getAttribute('aria-pressed')) === 'true';
  await timed(id, `色分けを${colored ? '外し' : '付け'}て棒の色が変わるまで`, async () => { await p.locator('button[aria-label="製番ごとに色分け"]').click(); await until('色', async () => (await p.locator('button[aria-label="製番ごとに色分け"]').getAttribute('aria-pressed')) === String(!colored), Boolean); }, 1);
  await sleep(800);
  const reds = await p.locator('[data-gantt-late="true"]').count();
  note(id, `「遅れ」ボタンの件数 ${lateN}、色分けを外した画面の遅れの棒 ${reds} 本(画面に出ている分だけ)、納期からの遅れの棒 ${lateB} 本`);
  softExpect(reds <= lateN && (lateN === 0 || reds > 0), `遅れの件数(${lateN})と、画面の遅れの棒(${reds}本)が合わない`);
  await p.locator('button[aria-label="製番ごとに色分け"]').click(); await sleep(500);
  await timed(id, '「遅れ」を押して画面が動くまで', async () => { await btn(p, /^遅れ/).click(); await sleep(600); }, 1);
  softExpect(barsFwd > 0 && (await barCount(p)) > 0 && (await firstBarWidth(p)) > 0, '遅れを押した後、ガントが空になった');
});

// ================= B12 =================
// 期待: 棒を押すと、同じ部品の工程が白枠・番号で出て、上の帯に工程の順と設備が出る(「× 閉じる」で消える)。棒にマウスを乗せると、その機械の次にやる順が全件出て、中にマウスを入れると固定され Esc で消える。
//   「移動票で製番を探す」で製造オーダー番号(数字10桁)を読み取ると、その製番が目立ち、Esc で解除される。10桁でない値は案内が出る。
await only('B12', '工程のつながり、次にやる順、移動票の読み取り', async (id, name) => {
  const dev = await openBoard(id, name);
  const p = dev.page;
  p.setDefaultTimeout(5000);
  // 工程のつながり: 工程が2つ以上ある部品の棒を探して押す
  const strip = p.getByTestId('planning-gantt-chain-strip');
  let hit = null, tried = 0;
  for (const code of await laneCodes(p)) {
    for (const b of (await laneBars(p, code)).filter((x) => !x.seg && x.w > 30 && x.x > 250 && x.x + x.w < 1850).slice(0, 8)) {
      tried++;
      await p.mouse.click(b.x + b.w / 2, b.y + b.h / 2);
      await sleep(500);
      const t = ((await strip.innerText().catch(() => '')) || '').replace(/\s+/g, ' ');
      if (/[2-9]工程/.test(t)) { hit = { code, key: b.key, text: t }; break; }
      await p.getByRole('button', { name: /閉じる/ }).first().click().catch(() => {});
    }
    if (hit) break;
  }
  if (!hit) note(id, `流せず(2工程以上のつながり): 見えている棒 ${tried} 本を押したが、どれも1工程の部品だった`);
  else {
    const badges = await p.locator('[data-testid^="planning-gantt-chain-badge-"]').count();
    softExpect(badges >= 2, `工程のつながり: 番号の付いた棒が ${badges} 本(2本以上のはず)`);
    note(id, `工程の帯: ${hit.text.slice(0, 80)} / 番号の付いた棒 ${badges} 本`);
    await shot(dev, id, 'chain');
    await p.getByRole('button', { name: /閉じる/ }).first().click();
    await until('帯が消える', () => strip.count(), (n) => n === 0, 10_000).catch(() => softExpect(false, '「× 閉じる」を押しても、工程の帯が残っている'));
  }
  // 1工程の部品でも、押すと帯が出て、閉じられる
  const one = (await laneBars(p, (await laneCodes(p))[2])).filter((x) => !x.seg && x.w > 30 && x.x > 250 && x.x + x.w < 1850)[0];
  await timed(id, '棒を押してから工程の帯が出るまで', async () => { await p.mouse.click(one.x + one.w / 2, one.y + one.h / 2); await strip.waitFor({ timeout: 10_000 }); }, 1);
  await p.getByRole('button', { name: /閉じる/ }).first().click(); await until('帯が消える', () => strip.count(), (n) => n === 0, 10_000);
  // 次にやる順
  const lane = (await laneCodes(p))[2] ?? (await laneCodes(p))[0];
  const bar = (await laneBars(p, lane)).filter((x) => !x.seg && x.w > 30 && x.x > 250 && x.x + x.w < 1850)[1];
  await p.mouse.move(bar.x + bar.w / 2, bar.y + bar.h / 2);
  await p.mouse.move(bar.x + bar.w / 2 + 2, bar.y + bar.h / 2 + 1);
  const region = p.locator('[data-forward-queue]').first();
  await timed(id, '棒にマウスを乗せてから「次にやる順」が出るまで', () => region.waitFor({ timeout: 10_000 }), 1);
  const cards = await p.locator('[data-testid^="planning-forward-queue-card-"]').count();
  note(id, `「次にやる順」: ${(await region.getAttribute('aria-label'))}、部品 ${cards} 件前後、加工機 ${lane} の棒 ${(await laneOrder(p, lane)).length} 本`);
  await shot(dev, id, 'queue-hover');
  const box = await region.boundingBox();
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
  const t0 = Date.now();
  await until('固定', () => region.getAttribute('data-pinned'), (v) => v === 'true', 8000).then(() => obs(id, { kind: 'time', label: '「次にやる順」の中にマウスを入れてから固定されるまで(説明書に秒数は無い)', seconds: (Date.now() - t0) / 1000, slow: false }), () => softExpect(false, '「次にやる順」の中にマウスを入れて8秒たっても固定されない'));
  await p.mouse.move(100, 700, { steps: 8 }); await sleep(1200);
  softExpect((await region.count()) > 0, '「次にやる順」を固定したのに、外に出たら消えた');
  await p.keyboard.press('Escape'); await sleep(600);
  softExpect((await p.locator('[data-forward-queue]').count()) === 0, 'Esc を押しても「次にやる順」が消えない');
  // 移動票の読み取り
  const target = (await allKeys(p)).map((k) => dec(k))[3];
  await p.locator('button[aria-label="移動票で製番を探す"]').click();
  const panel = p.getByRole('dialog', { name: '製造オーダー番号を読み取る' });
  await panel.waitFor({ timeout: 10_000 });
  await p.keyboard.type('123456789', { delay: 8 }); await p.keyboard.press('Enter');
  await panel.getByText(/数字10桁/).waitFor({ timeout: 5000 }).catch(() => softExpect(false, '9桁を読み取っても「数字10桁です」の案内が出ない'));
  await p.keyboard.type(target[4], { delay: 8 }); await p.keyboard.press('Enter');
  await timed(id, '10桁の番号を読み取ってから製番が目立つまで', () => until('目立つ', () => p.locator('[data-seiban-focus]').count(), (n) => n > 0, 10_000), 1);
  softExpect((await panel.count()) === 0, '読み取れた後も、読み取りの窓が閉じない');
  await shot(dev, id, 'scan-focus');
  await p.keyboard.press('Escape');
  await until('解除', () => p.locator('[data-seiban-focus]').count(), (n) => n === 0, 10_000).catch(() => softExpect(false, 'Esc を押しても、目立たせた製番が解除されない'));
});

// ================= B8 =================
// 期待: 棚のチップを約0.5秒長押しすると、確認なしでその1件だけが完了になり(チップが灰色、「完了にしました」と「戻す」)、DB の完了と台帳(completion)に1回入る。
//   開き直しても灰色。「戻す」(画面下の知らせ)と、灰色のチップを押して出る「未完了に戻す」のどちらでも、画面も DB も元に戻る(それぞれ台帳に1件)。
const tileBox = (page, id) => page.getByTestId(id).evaluate((t) => { const r = t.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
const isGrey = (page, id) => page.getByTestId(id).evaluate((t) => { const m = getComputedStyle(t).backgroundColor.match(/\d+(\.\d+)?/g)?.map(Number) ?? []; return m.length >= 3 && Math.max(m[0], m[1], m[2]) - Math.min(m[0], m[1], m[2]) < 40 && (m[3] ?? 1) > 0.3; });
/** 画面に見えている資源CDのチップのうち、DB でまだ完了しておらず、同じ列に他のチップもあるもの(最後の1つを完了にすると列ごと消えるため)。取込で完了したチップ(縞の模様)は DB の進捗に入らず、押せないので外す */
async function pickTile(page, skip = []) {
  const tiles = await page.evaluate((sel) => {
    const all = [...document.querySelectorAll(sel)].map((t) => { const r = t.getBoundingClientRect(); return { id: t.getAttribute('data-testid'), x: r.x, y: r.y, w: r.width, h: r.height, hatch: getComputedStyle(t).backgroundImage !== 'none' }; });
    const col = (t) => Math.floor((t.x - 34) / 232);
    return all.filter((t) => !t.hatch && t.w > 20 && t.x > 40 && t.x + t.w < 1850 && t.y > 480 && t.y + t.h < 1000 && all.filter((o) => col(o) === col(t)).length >= 3);
  }, TILE);
  for (const t of tiles) {
    if (skip.includes(t.id)) continue;
    const d = await completedDb(keyOfTestId(t.id));
    if (d.length === 1 && d[0] === false) return t;
  }
  throw new Error('流せず: 画面に見えている未完了のチップが棚に見つからない');
}
async function longPress(page, tile) {
  const box = await tileBox(page, tile.id);
  await page.mouse.move(box.x + box.w / 2, box.y + box.h / 2);
  await page.mouse.down();
  const t0 = Date.now();
  return { t0, release: () => page.mouse.up() };
}
const toast = (page) => page.getByText('完了にしました').first();
const toastUndo = (page) => page.locator('button', { hasText: /^↶ 戻す$/ }).last();

await both('B8', '完了と、完了の取り消し(長押し、戻す、✓)', async (id, name) => {
  const dev = await openBoard(id, name);
  let p = dev.page;
  const tile = await pickTile(p);
  const key = keyOfTestId(tile.id);
  note(id, `選んだチップ: ${tile.id.slice(-8)}(工程の資源 ${dec(key)[2]})`);
  expect(!(await isGrey(p, tile.id)), '押す前から灰色');
  const doneDb = async (want, ms = 15_000) => until(`DB の完了=${want}`, () => completedDb(key), (d) => d.length === 1 && d[0] === want, ms);
  // 1回目: 長押し → 画面 → DB → 「戻す」(画面下の知らせ)
  let m = await mark(dev);
  const hold = await longPress(p, tile);
  await timed(id, '長押しを始めてから「完了にしました」が出るまで(0.5秒の長押しを含む)', () => toast(p).waitFor({ timeout: 10_000 }), 1.2);
  await until('灰色になる', () => isGrey(p, tile.id), Boolean, 5000);
  await hold.release();
  await shot(dev, id, 'completed');
  await settled(id, dev, m, 1);
  await doneDb(true);
  note(id, '1回目: 画面(灰色・知らせ)と DB と書き込み(1件)が揃った');
  m = await mark(dev);
  await timed(id, '知らせの「戻す」を押してチップが灰色でなくなるまで', async () => { await toastUndo(p).click(); await until('灰色が消える', () => isGrey(p, tile.id), (g) => !g, 10_000); }, 1);
  const undo = await settled(id, dev, m, 1, { fail: true });
  await sleep(1500);
  await shot(dev, id, 'undo-after-1s');
  const restored = await doneDb(false, 8_000).then(() => true, () => false);
  await sleep(5000);
  await shot(dev, id, 'undo-after-7s');
  const still = await p.getByTestId(tile.id).count();
  note(id, `知らせの「戻す」の後: 書き込みの返事 ${undo.sent.map((w) => w.status).join(',')}、DB は${restored ? '未完了に戻った' : '完了のまま'}、7秒後にチップは${still ? 'ある' : '無い(棚から消えた)'}`);
  softExpect(undo.bad.length === 0 && restored, `完了した直後に知らせの「戻す」を押すと、画面は戻るがサーバーが断り(${undo.sent.map((w) => w.status).join(',')} ${undo.bad.map((w) => w.body.slice(0, 0)).join('')})、DB は完了のまま`);
  // 2回目(別のチップ): 完了 → 開き直し → 灰色チップ → 「未完了に戻す」。1回目で完了のままになったチップは、ここで先に戻す
  if (!restored) {
    await reopenBoard(id, dev);
    p = dev.page;
    const left = await tileBox(p, tile.id).catch(() => null);
    if (left) { await p.mouse.click(left.x + left.w / 2, left.y + left.h / 2); await p.getByRole('button', { name: '未完了に戻す' }).first().click({ timeout: 10_000 }).catch(() => {}); await doneDb(false, 15_000).catch(() => {}); }
  }
  await reopenBoard(id, dev);
  p = dev.page;
  const tile2 = await pickTile(p, [tile.id]);
  const key2 = keyOfTestId(tile2.id);
  m = await mark(dev);
  const hold2 = await longPress(p, tile2);
  await toast(p).waitFor({ timeout: 10_000 });
  await hold2.release();
  await settled(id, dev, m, 1);
  await until('DB の完了(2つ目)', () => completedDb(key2), (d) => d.length === 1 && d[0] === true, 15_000);
  await reopenBoard(id, dev);
  p = dev.page;
  softExpect(await until('開き直した画面でも灰色', () => isGrey(p, tile2.id).catch(() => false), Boolean, 20_000).catch(() => false), '完了したチップが、開き直すと灰色でない(または棚に無い)');
  expect((await completedDb(key2))[0] === true, '開き直した後、DB が完了でない');
  note(id, '開き直しても完了のまま(DB も完了)');
  m = await mark(dev);
  const box = await tileBox(p, tile2.id).catch(() => null);
  expect(box, '開き直した後、完了したチップが棚に見つからず、「未完了に戻す」を押せない');
  await p.mouse.click(box.x + box.w / 2, box.y + box.h / 2);
  const back = p.getByRole('button', { name: '未完了に戻す' }).first();
  await back.waitFor({ timeout: 10_000 });
  await shot(dev, id, 'grey-selected');
  await timed(id, '「未完了に戻す」を押してチップが灰色でなくなるまで', async () => { await back.click(); await until('灰色が消える', () => isGrey(p, tile2.id), (g) => !g, 10_000); }, 1);
  await settled(id, dev, m, 1);
  await until('DB の取り消し', () => completedDb(key2), (d) => d.length === 1 && d[0] === false, 15_000);
  await reopenBoard(id, dev);
  p = dev.page;
  expect(!(await isGrey(p, tile2.id)), '取り消して開き直したのに、また灰色');
});

// ================= B6 =================
// 期待: 同じ加工機の中で棒を左右へドラッグすると、その場で順番が変わり、サーバー(DB)に入り、開き直しても同じ。上下に動かして別の加工機へ移せる(移せる所だけ)。
//   「↶ 戻す」を続けて2回押すと、順番も DB も1つずつ元に戻る(同じ加工機の入れ替え2回、別の加工機への移動2回)。

await both('B6', 'ガント: 棒の並べ替え、別の加工機への移動、戻す(2回続けて)', async (id, name) => {
  const dev = await openBoard(id, name);
  let p = dev.page;
  const movable = async (lane) => (await laneBars(p, lane)).filter((x) => !x.seg && !isMark(x.key) && x.w > 30 && x.x > 250 && x.x + x.w < 1850).sort((a, c) => a.x - c.x);
  let lane;
  for (const code of await laneCodes(p)) if ((await movable(code)).length >= 4) { lane = code; break; }
  expect(lane, '流せず: 動かせる棒が4つ以上見えている加工機が無い');
  const codes = await laneCodes(p);
  note(id, `試す加工機の棒 ${(await laneOrder(p, lane)).length} 本、加工機 ${codes.length} 台`);
  // 同じ加工機の中で、idx 番目の棒を先頭の動かせる棒の前へ
  const reorder = async (label, idx) => {
    await showLane(p, lane);
    const m = await mark(dev);
    const cur = await movable(lane);
    for (const b of [cur[idx], cur[0]]) expect((await seenAt(p, center(b))).key === b.key, `流せず: ${label}の棒が画面に見えていない(加工機 ${lane})`);
    const exp = (await laneQueue(p, lane)).filter((k) => k !== cur[idx].key); exp.splice(exp.indexOf(cur[0].key), 0, cur[idx].key);
    await dragBar(p, center(cur[idx]), { x: cur[0].x + 4, y: center(cur[0]).y });
    await p.mouse.up(); await p.mouse.move(5, 600);
    await timed(id, `${label}: 離してから画面の順番が変わるまで`, () => until('画面の順番', () => laneQueue(p, lane), (o) => J(o) === J(exp)), 1);
    await settled(id, dev, m, 1);
    { const ng = await dbOrderNg(dev, p); softExpect(!ng.length, `${label}: DB の並びが画面と違う加工機がある(${ng.join(',')})`); };
    return { order: exp };
  };
  const a = await reorder('入れ替えA', 2);
  await reopenBoard(id, dev); p = dev.page;
  softExpect(J(await laneQueue(p, lane)) === J(a.order), '入れ替えAの後に開き直したら、棒の順番が違う');
  { const ng = await dbOrderNg(dev, p); softExpect(!ng.length, `開き直した後、DB の並びが画面と違う加工機がある(${ng.join(',')})`); };
  const b = await reorder('入れ替えB', 3);
  await reorder('入れ替えC', 2);
  const undo = async (label, want, moved, wantLane) => {
    const m = await mark(dev);
    await timed(id, `${label}: 押してから画面が戻るまで`, async () => { await undoBtn(p).click(); await until('画面', moved ? moved.screen : () => laneQueue(p, lane), moved ? Boolean : (o) => J(o) === J(want)); }, 1);
    const r = await settled(id, dev, m, 1, { fail: true });
    await sleep(800);
    softExpect(r.bad.length === 0, `${label}: 書き込みが断られた(${r.bad.map((w) => `${w.status}`)})`);
    { const ng = await dbOrderNg(dev, p); softExpect(!ng.length, `${label}: DB の並びが画面と違う加工機がある(${ng.join(',')})`); };
    for (const [k, l] of wantLane ?? []) softExpect((await dbLane(dev, k)) === l, `${label}: DB の加工機が ${l} に戻っていない`);
  };
  await undo('戻す1回目', b.order);
  await undo('戻す2回目', a.order);
  // 別の加工機への移動: 先頭の動かせる棒を、差し込み位置の線が出る(=移せる)加工機へ
  const move = async (label) => {
    await until('盤面の操作可', () => btn(p, '納期順に並べる').isEnabled(), Boolean, 60_000);
    await p.keyboard.press('Escape'); await p.mouse.move(5, 600); await sleep(1500); await showLane(p, lane);
    for (const src of (await movable(lane)).slice(0, 3)) for (const other of codes.filter((c) => c !== lane)) {
      const lb = await p.locator(`[data-gantt-lane][data-resource-code="${other}"]`).boundingBox();
      if (!lb) continue;
      const to = { x: center(src).x, y: lb.y + lb.height / 2 };
      if ((await seenAt(p, center(src))).key !== src.key || (await seenAt(p, to)).lane !== other) continue; // 棚の部品の裏に隠れている加工機へは落とせない
      const m = await mark(dev);
      await dragBar(p, center(src), to);
      if (await p.getByTestId('planning-gantt-insertion').count()) {
        await p.mouse.up(); await p.mouse.move(5, 600);
        await timed(id, `${label}: 離してから棒が ${other} へ移るまで`, () => until('移動先', async () => (await laneBars(p, other)).some((x) => x.key === src.key), Boolean), 1);
        await settled(id, dev, m, 1);
        softExpect((await dbLane(dev, src.key)) === other, `${label}: DB の加工機が ${other} になっていない`);
        return { key: src.key, to: other };
      }
      await p.mouse.up(); await p.mouse.move(5, 600); await sleep(600);
    }
    throw new Error('流せず: 棒を移せる別の加工機が見つからない(先頭の3本のどれも、どの加工機でも差し込み位置の線が出ない)');
  };
  const m0 = await move('移動A');
  await reopenBoard(id, dev); p = dev.page;
  softExpect((await laneBars(p, m0.to)).some((x) => x.key === m0.key), '移動Aの後に開き直したら、移した棒が移動先に無い');
  const m1 = await move('移動B');
  const m2 = await move('移動C');
  const home = async (k) => (await laneBars(p, lane)).some((x) => x.key === k);
  await undo('戻す1回目(移動)', null, { screen: async () => !(await laneBars(p, m2.to)).some((x) => x.key === m2.key) && (await home(m2.key)) }, [[m2.key, lane]]);
  await undo('戻す2回目(移動)', null, { screen: async () => (await home(m1.key)) }, [[m1.key, lane]]);
  note(id, `移動先 ${m0.to}, ${m1.to}, ${m2.to}`);
});

// ================= B7 =================
// 期待: 「固定」を押して青くした間に棒を押すと固定(黄色の枠とピン)、もう一度押すと外れる。DB の固定と台帳(pins)に1回ずつ入り、開き直しても同じ。
//   「並べ替え」は案(遅れ件数の比較)が出て、「やめる」なら何も書かず、「適用」なら全部の加工機の順番が変わって DB に入る。「納期順」も同じ。
//   「↶ 戻す」を続けて2回押すと、適用と納期順が1つずつ元に戻る(画面も DB も)。
await both('B7', 'ガント: 固定、並べ替えの案、納期順', async (id, name) => {
  const dev = await openBoard(id, name);
  let p = dev.page;
  const codes = await laneCodes(p);
  let key;
  for (const c of codes) { const b = (await laneBars(p, c)).filter((x) => !x.seg && x.w > 30 && x.x > 250 && x.x + x.w < 1850); if (b.length >= 2) { key = b[1].key; break; } }
  expect(key, '流せず: 固定できる棒が見つからない');
  const bar = () => p.locator(`[data-gantt-bar-item="${key}"]`).first();
  const pinMode = async () => { const b = p.locator('button[aria-label="固定"]'); if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click(); };
  // 固定
  let m = await mark(dev);
  await pinMode(); await bar().click();
  await timed(id, '棒を押してから固定の枠が付くまで', () => until('固定', () => barAttr(p, key), (v) => v === 'true'), 1);
  await settled(id, dev, m, 1);
  softExpect((await overrides(dev.site, [key]))[0]?.pinned === true, '固定: DB の固定が true になっていない');
  await reopenBoard(id, dev); p = dev.page;
  softExpect((await barAttr(p, key)) === 'true', '固定した後に開き直したら、固定の枠が無い');
  m = await mark(dev);
  await pinMode(); await bar().click();
  await timed(id, '棒をもう一度押してから固定の枠が消えるまで', () => until('解除', () => barAttr(p, key), (v) => v === null), 1);
  await settled(id, dev, m, 1);
  softExpect((await overrides(dev.site, [key]))[0]?.pinned === false, '固定の解除: DB の固定が false になっていない');
  await p.locator('button[aria-label="固定"]').click().catch(() => {});
  // 並べ替え: やめる → 適用
  const sig0 = await boardSig(p);
  const marks = async () => (await p.evaluate(() => [...new Set([...document.querySelectorAll('[data-gantt-bar-item]')].flatMap(b =>
    b.dataset.missingHoursMarks ? JSON.parse(b.dataset.missingHoursMarks) : [b.dataset.ganttBarItem]))])).filter(isMark).length;
  const marks0 = await marks();
  m = await mark(dev);
  await btn(p, '並べ替え').click();
  const cmp = p.locator('[role=status][aria-label="並べ替えの比較"]');
  const shown = await timed(id, '「並べ替え」を押してから案の比較が出るまで', () => cmp.waitFor({ timeout: 30_000 }).then(() => true, () => false), 2);
  let afterApply = null;
  if (!shown) note(id, `並べ替えの案が出ない(遅れ ${await btn(p, /^遅れ/).innerText().catch(() => '?')}。すでに最善なら正常)`);
  else {
    note(id, `案の比較: ${(await cmp.innerText()).replace(/\s+/g, ' ')}`);
    await shot(dev, id, 'sort-preview');
    await p.getByRole('button', { name: 'やめる', exact: true }).click();
    await sleep(1500);
    softExpect(dev.writes.length === m.writes, '「やめる」を押したのに書き込みが送られた');
    softExpect((await boardSig(p)) === sig0, '「やめる」を押したのに、順番が変わった');
    await btn(p, '並べ替え').click(); await cmp.waitFor({ timeout: 30_000 });
    m = await mark(dev);
    await timed(id, '「適用」を押してから案の比較が消えるまで', async () => { await p.getByRole('button', { name: '適用', exact: true }).click(); await cmp.waitFor({ state: 'detached', timeout: 30_000 }); }, 1);
    await settledAny(id, dev, m);
    afterApply = { sig: await stableSig(id, '適用', p) };
    softExpect(afterApply.sig !== sig0, '「適用」を押したのに、順番が変わっていない');
    { const ng = await dbOrderNg(dev, p); softExpect(!ng.length, `適用の後、DB の並びが画面と違う加工機がある(${ng.join(',')})`); };
  }
  // 納期順
  const sig1 = afterApply ? afterApply.sig : await boardSig(p);
  m = await mark(dev);
  await btn(p, '納期順に並べる').click();
  await sleep(2500);
  const changed = (await boardSig(p)) !== sig1;
  const wrote = changed || dev.writes.length > m.writes;
  if (wrote) { await settledAny(id, dev, m); await stableSig(id, '納期順', p); { const ng = await dbOrderNg(dev, p); softExpect(!ng.length, `納期順の後、DB の並びが画面と違う加工機がある(${ng.join(',')})`); }; }
  else note(id, '「納期順」: 順番も書き込みも変わらない(すでに納期順なら正常)');
  // 戻す(最大2回)
  const steps = [wrote ? sig1 : null, afterApply ? sig0 : null].filter(Boolean);
  let n = 0;
  for (const sig of steps) {
    n++;
    m = await mark(dev);
    await timed(id, `戻す${n}回目: 押してから画面が戻るまで`, async () => { await undoBtn(p).click(); await until('画面', () => boardSig(p), (s) => s === sig, 60_000); }, 1);
    const r = await settledAny(id, dev, m).catch((e) => ({ bad: [{ status: String(e.message).slice(0, 80) }] }));
    await stableSig(id, `戻す${n}回目`, p);
    softExpect(!r.bad?.length, `戻す${n}回目: 書き込みが断られた`);
    { const ng = await dbOrderNg(dev, p); softExpect(!ng.length, `戻す${n}回目: DB の並びが画面と違う加工機がある(${ng.join(',')})`); };
  }
  note(id, `「標準工数入力忘れ」の印(並びの比べには入れていない): はじめ ${marks0} 本、終わり ${await marks()} 本`);
});

// ================= B3 =================
// 期待: 一覧で2件にチェックを付けて「一括変更」→ 資源CD を選んで「適用」すると、その場で2件が別の資源へ移り、DB の資源が変わり、開き直しても同じ。
//   「+暦日」(加える日数)と「指定日」でも、行の日付が変わり DB の納期が入る。「元に戻す」で資源も日付も元に戻る。
const rowOf = (p, key) => p.locator(`[data-planning-board-item-id="${key}"]`);
// 一覧は見えている行だけを描く。資源を変えた行は個別の順位が消えて列の下へ回るので、描かれていない行は、使う人と同じように列を送って出す
const bring = async (p, key) => { if (!(await rowOf(p, key).count())) await p.evaluate(async (k) => {
  const found = () => document.querySelector(`[data-planning-board-item-id="${CSS.escape(k)}"]`);
  for (const pane of document.querySelectorAll('[data-resource-scroll]')) {
    const top0 = pane.scrollTop;
    for (let top = 0; top < pane.scrollHeight; top += Math.max(100, pane.clientHeight / 2)) { pane.scrollTop = top; await new Promise((r) => setTimeout(r, 50)); if (found()) return; }
    pane.scrollTop = top0;
  }
}, key); };
const rowLane = async (p, key) => { await bring(p, key); return rowOf(p, key).evaluate((e) => e.closest('article[data-resource-code]')?.getAttribute('data-resource-code') ?? null, undefined, { timeout: 2000 }).catch(() => null); };
const lanesOf = async (p, keys) => { const out = []; for (const k of keys) out.push(await rowLane(p, k)); return out; }; // 列を送るので、1件ずつ順に見る
const rowText = async (p, key) => { await bring(p, key); return ((await rowOf(p, key).innerText({ timeout: 2000 }).catch(() => '')) || '').replace(/\s+/g, ' '); };
const jstDate = (plus) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date(Date.now() + plus * 86400000));
async function showList(p) {
  await until('一覧表示', async () => { if (!(await p.locator('[data-planning-board-item-id]').count())) { const g = btn(p, 'ガント'); if ((await g.getAttribute('aria-pressed')) === 'true') await g.click(); } return p.locator('[data-planning-board-item-id]').count(); }, (n) => n > 0, 60_000);
}

await both('B3', '一括変更(資源、指定日、加える日数、元に戻す)', async (id, name) => {
  const dev = await openBoard(id, name);
  let p = dev.page;
  await showList(p);
  // 試す2件: 同じ資源の列にある、まだ個別の資源指定が無い行
  const all = await p.locator('[data-planning-board-item-id]').evaluateAll((rs) => rs.map((r) => r.getAttribute('data-planning-board-item-id')));
  const keys = []; let lane0;
  for (const k of all) {
    const l = await rowLane(p, k);
    if (!l || (lane0 && l !== lane0) || (await rowText(p, k)).includes('朝まで')) continue;
    const o = (await overrides(dev.site, [k]))[0];
    if (o?.res) continue;
    lane0 = l; keys.push(k); if (keys.length === 2) break;
  }
  expect(keys.length === 2, '流せず: 同じ資源の列に、一括変更できる行が2つ見つからない');
  const base = await overrides(dev.site, keys);
  let dueOf = async (k) => (await rowText(p, k)).match(/\b(\d{2}\/\d{2})\b/g)?.pop();
  const rowsNow = async () => { const out = []; for (const k of keys) out.push([await rowLane(p, k), await dueOf(k)]); return out; };
  const select = async () => { for (const k of keys) { await bring(p, k); const c = rowOf(p, k).locator('input[type=checkbox]'); if (!(await c.isChecked())) await c.check(); } };
  const dlg = () => p.getByRole('dialog');
  const apply = async (label, setup, expectScreen) => {
    await select();
    await btn(p, '一括変更').click();
    await dlg().getByText('対象 2件').waitFor({ timeout: 10_000 });
    await setup(dlg());
    const m = await mark(dev);
    await timed(id, `${label}: 「適用」を押してから画面が変わるまで`, async () => { await dlg().getByRole('button', { name: '適用', exact: true }).click(); await dlg().waitFor({ state: 'detached', timeout: 15_000 }); await until('画面', expectScreen, Boolean, 15_000); }, 1).catch(async (e) => { // 画面だけが古いのか、保存もされていないのかを残し、いつ直るかも見る
      const say = async () => `画面 ${J(await rowsNow())} DB ${J((await dbNow()).map((r) => [r.res, r.due]))}`;
      note(id, `${label}: 15秒たっても期待の画面にならない。${await say()}。送った書き込み ${J(dev.writes.slice(m.writes).map((w) => w.text ?? w))}`);
      const t0 = Date.now(), later = await until('その後', expectScreen, Boolean, 60_000).then(() => true, () => false);
      note(id, `${label}: ${later ? `さらに ${((Date.now() - t0) / 1000).toFixed(1)} 秒で期待の画面になった` : `さらに60秒たっても変わらない。${await say()}`}`); await shot(dev, id, 'late'); throw e;
    });
    await settledAny(id, dev, m);
    await sleep(500);
  };
  const dbNow = () => overrides(dev.site, keys);
  note(id, `始めの行: ${J(await rowsNow())}`);
  // 1) 資源
  const targets = await p.evaluate(() => [...document.querySelectorAll('button[aria-label$="へ変更"]')].map((b) => b.getAttribute('aria-label').match(/資源CD (\S+)へ変更/)?.[1]).filter(Boolean));
  await select(); await btn(p, '一括変更').click(); const cand = await dlg().locator('button[aria-label$="へ変更"]').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label').match(/資源CD (\S+)へ変更/)?.[1])); await p.keyboard.press('Escape'); await sleep(500);
  const target = cand.find((c) => c !== lane0);
  expect(target, '流せず: 変更先の資源が選べない');
  await apply(`資源 ${lane0}→${target}`, (d) => d.getByRole('button', { name: `資源CD ${target}へ変更` }).click(), async () => (await lanesOf(p, keys)).every((l) => l === target));
  softExpect((await dbNow()).every((r) => r.res === target), `資源: DB の資源が ${target} になっていない: ${J((await dbNow()).map((r) => r.res))}`);
  await reopenBoard(id, dev); p = dev.page; await showList(p);
  softExpect((await lanesOf(p, keys)).every((l) => l === target), '資源: 開き直したら、行が移動先の列に無い');
  // 2) +暦日(3日)
  dueOf = async (k) => (await rowText(p, k)).match(/\b(\d{2}\/\d{2})\b/g)?.pop();
  const due0 = await dueOf(keys[0]);
  let preview;
  await apply('+暦日 3日', async (d) => { await d.getByRole('button', { name: '+暦日', exact: true }).click(); await d.getByLabel('加算日数').fill('3'); preview = (await d.innerText()).match(/→ (\d{2}\/\d{2})/)?.[1]; }, async () => (await dueOf(keys[0])) !== due0);
  note(id, `+暦日 3日: 画面の日付 ${due0} → ${await dueOf(keys[0])}(案内 ${preview})`);
  softExpect(preview && (await dueOf(keys[0])) === preview, `+暦日: 行の日付(${await dueOf(keys[0])})が、適用前の案内(${preview})と違う`);
  softExpect((await dbNow()).every((r) => r.due), '+暦日: DB に納期が入っていない');
  // 3) 指定日
  const day = jstDate(30);
  await apply(`指定日 ${day}`, async (d) => { await d.getByRole('button', { name: '指定日', exact: true }).click(); await d.locator('input[type=date]').fill(day); }, async () => (await dueOf(keys[0])) === `${day.slice(5, 7)}/${day.slice(8)}`);
  softExpect((await dbNow()).every((r) => r.due === day), `指定日: DB の納期が ${day} になっていない: ${J((await dbNow()).map((r) => r.due))}`);
  // 4) 元に戻す(資源と日付)
  await apply('元に戻す(資源と日付)', async (d) => { for (const lg of ['資源CD', '日付']) await d.locator('fieldset', { has: p.locator(`legend:text-is("${lg}")`) }).getByRole('button', { name: '元に戻す', exact: true }).click(); }, async () => (await lanesOf(p, keys)).every((l) => l === lane0) && (await dueOf(keys[0])) === due0);
  const end = await dbNow();
  const was = (k) => base.find((r) => r.k === k); // 変更を持たない品目は、初めは行が無い
  softExpect(end.every((r) => (r.res ?? null) === (was(r.k)?.res ?? null) && (r.due ?? null) === (was(r.k)?.due ?? null)), `元に戻す: DB が最初と違う: ${J(end.map((r) => [r.res, r.due]))}`);
  await reopenBoard(id, dev); p = dev.page; await showList(p);
  softExpect((await lanesOf(p, keys)).every((l) => l === lane0), '元に戻した後に開き直したら、行が元の列に無い');
});

// ================= B9 =================
// 期待: 「組」で2つの品番を選んで「組にする」と組が1つ増え(DB の組が1件増える)、✕で消せる。「1台」で1つの加工機だけの表示になり、やめると戻る。
//   切削にして「製番」の窓の「交互」を押すと、交互にする部品のチェックが出て、チェックすると DB の交互の指定に入り、外すと戻る。
//   (投入・計時・1台ずつの分割は、写しに投入済みの棒と分割の設定が無いので、この台本では流せない)
const pairCount = async (dev) => (await sql(`select count(*)::int as n from "ProductionScheduleGrindingPlanningBoardPair" where "csvDashboardId" = $1 and "siteKey" = $2`, [DASH, dev.site]))[0].n;

await both('B9', '組、1台表示、交互(1台ずつの分割・投入・計時は流せず)', async (id, name) => {
  const dev = await openBoard(id, name);
  let p = dev.page;
  p.setDefaultTimeout(8000);
  // 組
  const n0 = await pairCount(dev);
  await btn(p, '組').click();
  const dlg = p.getByRole('dialog', { name: '組' });
  const options = dlg.getByRole('group', { name: '品番候補' }).getByRole('button');
  await options.first().waitFor({ timeout: 20_000 });
  const del = dlg.getByRole('button', { name: /を削除$/ });
  const d0 = await del.count();
  const free = async () => { const all = await options.evaluateAll((bs) => bs.map((b, i) => [i, b.innerText.includes('⇄')])); return all.filter(([, paired]) => !paired).map(([i]) => i); };
  const [i1] = await free();
  await options.nth(i1).click();
  await sleep(1500);
  const [i2] = (await free()).filter((i) => i !== i1);
  expect(i2 !== undefined, '流せず: 組にできる2つ目の品番の候補が出ない');
  await options.nth(i2).click();
  let m = await mark(dev);
  await timed(id, '「組にする」を押してから「組の有無」に出るまで', async () => { await dlg.getByRole('button', { name: '組にする' }).click(); await until('組', () => dlg.getByRole('button', { name: /を削除$/ }).count(), (n) => n > d0, 15_000); }, 1);
  await settledAny(id, dev, m, 1, { ledger: false });
  softExpect((await pairCount(dev)) === n0 + 1, `組にする: DB の組が ${n0} → ${await pairCount(dev)} 件`);
  await shot(dev, id, 'pair');
  m = await mark(dev);
  await timed(id, '✕を押してから組が消えるまで', async () => { await del.last().click(); await until('削除', () => del.count(), (n) => n === d0, 15_000); }, 1);
  await settledAny(id, dev, m, 1, { ledger: false });
  softExpect((await pairCount(dev)) === n0, `組を消す: DB の組が元の ${n0} 件に戻っていない`);
  await dlg.getByRole('button', { name: '閉じる' }).click();
  // 1台
  const lanes0 = (await laneCodes(p)).length;
  await p.locator('button[aria-label="1台"]').click(); await sleep(1500);
  await shot(dev, id, 'single-picker');
  const items = await p.evaluate(() => [...document.querySelectorAll('[data-planning-board-popover] button, [role=dialog] button, [role=listbox] [role=option]')].map((b) => b.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 6));
  note(id, `「1台」を押した後の選択肢: ${J(items)}`);
  if (items.length) {
    await p.getByRole('button', { name: /^\d+ \d+ / }).nth(2).click();
    await p.locator('button[aria-label$="表示をやめる"]').waitFor({ timeout: 15_000 }).catch(() => softExpect(false, '「1台」で加工機を選んでも、「表示をやめる」のボタンに変わらない'));
    await sleep(1000); await shot(dev, id, 'single');
    note(id, `1台表示: 加工機の列 ${(await laneCodes(p)).length}、見える棒 ${await barCount(p)} 本`);
    await p.locator('button[aria-label$="表示をやめる"]').click().catch(() => {});
    await until('戻る', async () => (await laneCodes(p)).length, (n) => n === lanes0, 15_000).catch(() => softExpect(false, '「表示をやめる」を押しても、加工機の列が元に戻らない'));
  } else softExpect(false, '「1台」を押しても、加工機の選択肢が出ない');
  // 交互(切削)
  await p.locator('button[aria-label="工程"]').click();
  await p.locator('button[aria-pressed]').filter({ hasText: /^切削$/ }).last().click();
  const cutLanes = await until('切削', () => laneCodes(p), (l) => l.length > 9, 60_000).catch(() => null);
  if (!cutLanes) softExpect(false, '流せず: 交互。60秒たっても切削の加工機が出ない');
  else {
    await p.getByRole('button', { name: '製番登録ペインを開く' }).first().click();
    const alt = p.getByRole('dialog').getByRole('button', { name: '交互', exact: true });
    await alt.waitFor({ timeout: 20_000 });
    await p.getByRole('dialog').locator('button[aria-label="資源"]').click();
    await p.getByRole('button', { name: new RegExp(`^${cutLanes[0]}`) }).last().click().catch(() => note(id, '資源の選択肢を押せなかった'));
    await sleep(1500);
    note(id, `「交互」の押した状態(押す前): ${await alt.getAttribute('aria-pressed')}`);
    if ((await alt.getAttribute('aria-pressed')) !== 'true') await alt.click();
    await sleep(1500);
    const checks = p.getByRole('dialog').locator('[role=checkbox][aria-label$="を交互"]');
    const got = await until('交互のチェック', () => checks.count(), (n) => n > 0, 15_000).then(() => true, () => false);
    await shot(dev, id, 'alt');
    if (!got) softExpect(false, '流せず: 交互。「交互」を押しても、チェックの列に使える製番が出ない');
    else {
      const altKeys = async () => (await sql(`select coalesce("alternatePartKeys", '[]'::jsonb) as k from "ProductionScheduleGrindingPlanningBoardProcessState" where "csvDashboardId" = $1 and "siteKey" = $2 and process = 'cutting'`, [DASH, dev.site]))[0]?.k.length ?? 0;
      const k0 = await altKeys();
      const on = () => checks.evaluateAll((cs) => cs.map((c) => c.getAttribute('aria-checked') === 'true'));
      const at = (await on()).indexOf(false); // 初めから印の付いている行もあるので、印の無い行で試す
      expect(at >= 0, '流せず: 交互。印の無い製番の行が無い');
      m = await mark(dev);
      await checks.nth(at).click();
      await settledAny(id, dev, m);
      softExpect((await on())[at] && (await altKeys()) > k0, '交互のチェックを付けたのに、画面の印か DB の交互の指定が増えない');
      m = await mark(dev);
      await checks.nth(at).click();
      await settledAny(id, dev, m);
      softExpect(!(await on())[at] && (await altKeys()) === k0, '交互のチェックを外したのに、画面の印か DB の交互の指定が元に戻らない');
    }
  }
  note(id, '流せず: 投入・計時(写しに投入済みの棒が0件)、1台ずつの分割(分割の設定が無く、一覧に数量のボタンが出ない)');
});

// ================= B10 =================
// 期待: 加工機の「8H・10H・24H」を押すと、その加工機の1日の稼働時間が変わって棒の並びが変わり、DB に入り、開き直しても同じ。「休憩」で休憩に止まるかが切り替わる。
//   「品番の値」の表で段取りの分を増やすと、DB に入って棒が長くなり、「元に戻す」で戻る。
const hoursOf = (c) => c?.h ?? 8; // 8H は初期値(行が無い)
const capacity = async (dev, lane) => (await sql(`select "dailyHours" as h, "runsThroughBreaks" as r from "ProductionScheduleGrindingPlanningBoardResourceCapacity" where "csvDashboardId" = $1 and "siteKey" = $2 and "resourceCd" = $3`, [DASH, dev.site, lane]))[0];
const laneGeometry = async (p, lane) => J((await laneBars(p, lane)).slice(0, 6).map((b) => [Math.round(b.x), Math.round(b.w)]));

await both('B10', '稼働時間(8H・10H・24H)、休憩、品番の値(段取り)', async (id, name) => {
  const dev = await openBoard(id, name);
  let p = dev.page;
  let lane;
  for (const c of await laneCodes(p)) { const g = p.getByRole('group', { name: `${c}の1日の稼働時間` }); if (await g.count() && (await laneBars(p, c)).length >= 4) { lane = c; break; } }
  expect(lane, '流せず: 稼働時間のボタンがある加工機が見つからない');
  const grp = () => p.getByRole('group', { name: `${lane}の1日の稼働時間` });
  const cap0 = await capacity(dev, lane);
  const pressed = async (label) => (await grp().getByRole('button', { name: label, exact: true }).getAttribute('aria-pressed')) === 'true';
  let was = `${hoursOf(cap0)}H`;
  const next = was === '8H' ? '10H' : '8H';
  note(id, `加工機 ${lane}: ${was} / 休憩で止まる ${cap0?.r}`);
  const geo0 = await laneGeometry(p, lane);
  const check = async (label, want, fn) => {
    const m = await mark(dev);
    await timed(id, `${label}: 押してから画面が変わるまで`, async () => { await fn(); await until('画面', async () => (await pressed(want.btn)) === want.on, Boolean); }, 1);
    await settled(id, dev, m, 1, { ledger: false });
    const t0 = Date.now();
    const c = await until(`${label}の DB`, () => capacity(dev, lane), want.db, 15_000).catch(async () => capacity(dev, lane));
    obs(id, { kind: 'time', label: `${label}: 書き込みの返事の後、DB に値が入るまで`, seconds: (Date.now() - t0) / 1000, slow: Date.now() - t0 > 1000 });
    softExpect(want.db(c), `${label}: DB の稼働時間・休憩が合っていない(${J(c)})`);
    return c;
  };
  await check(`稼働時間 ${was}→${next}`, { btn: next, on: true, db: (c) => `${hoursOf(c)}H` === next }, () => grp().getByRole('button', { name: next, exact: true }).click());
  await sleep(800);
  softExpect((await laneGeometry(p, lane)) !== geo0, `稼働時間を${next}にしても、棒の位置・長さが変わらない`);
  await reopenBoard(id, dev); p = dev.page;
  softExpect(await pressed(next), '稼働時間を変えて開き直したら、押した状態が元に戻っている');
  await check(`稼働時間 ${next}→${was}`, { btn: was, on: true, db: (c) => `${hoursOf(c)}H` === was }, () => grp().getByRole('button', { name: was, exact: true }).click());
  if (was === '24H') { const m10 = await mark(dev); await grp().getByRole('button', { name: '10H', exact: true }).click(); await until('10H', () => pressed('10H'), Boolean, 10_000); await settled(id, dev, m10, 1, { ledger: false }); }
  const br0 = await pressed('休憩');
  await check(`休憩 ${br0 ? 'オン→オフ' : 'オフ→オン'}`, { btn: '休憩', on: !br0, db: (c) => Boolean(c?.r) === br0 }, () => grp().getByRole('button', { name: '休憩', exact: true }).click());
  await check(`休憩 戻す`, { btn: '休憩', on: br0, db: (c) => Boolean(c?.r) === !br0 }, () => grp().getByRole('button', { name: '休憩', exact: true }).click());
  if (was === '24H') { const m24 = await mark(dev); await grp().getByRole('button', { name: '24H', exact: true }).click(); await settled(id, dev, m24, 1, { ledger: false }); }
  // 品番の値(段取り)
  await btn(p, /^品番の値/).click();
  const sheet = p.locator('table').filter({ hasText: '段取り' }).first();
  await sheet.waitFor({ timeout: 15_000 });
  await p.getByRole('button', { name: new RegExp(`^${lane} `) }).first().click().catch(() => {});
  await sleep(800);
  const fh = ((await sheet.locator('tbody tr').first().innerText()).match(/\b[A-Z]{2}\d{6,}\b|\bMD\d+/) ?? [])[0];
  expect(fh, '流せず: 品番の値の表の最初の行から品番が読めない');
  const part = async () => (await sql(`select "setupMinutes" as s, "perUnitMinutes" as u from "ProductionScheduleGrindingPlanningBoardResourcePartMinutes" where "csvDashboardId" = $1 and "siteKey" = $2 and "resourceCd" = $3 and fhincd = $4`, [DASH, dev.site, lane, fh]))[0] ?? null;
  const p0 = await part();
  note(id, `品番の値の表: 最初の行の DB の値 ${J(p0)}`);
  // 段取りだけでは保存されない(1台の時間も決めて初めて保存)。まず1台の「＋」、次に段取りの「＋」
  let m = await mark(dev);
  await p.getByRole('button', { name: `${fh} 1台を増やす` }).first().click();
  await settledAny(id, dev, m, 1, { ledger: false });
  const afterUnit = await part();
  softExpect(afterUnit?.u != null, `1台の「＋」: DB に1台の時間が入っていない(${J(afterUnit)})`);
  m = await mark(dev);
  await timed(id, '段取りの「＋」を押してから数字が変わるまで', async () => { await p.getByRole('button', { name: `${fh} 段取りを増やす` }).first().click(); await until('数字', async () => Number(await p.getByLabel(`${fh} 段取り`, { exact: true }).first().inputValue()), (v) => v === (p0?.s ?? 0) + 5); }, 1);
  await settledAny(id, dev, m, 1, { ledger: false });
  softExpect((await part())?.s === (p0?.s ?? 0) + 5, `段取り: DB の段取りが ${(p0?.s ?? 0) + 5} になっていない(${J(await part())})`);
  m = await mark(dev);
  await p.getByRole('button', { name: '元に戻す', exact: true }).first().click();
  await settledAny(id, dev, m, 1, { ledger: false });
  const end = await part();
  softExpect((end?.s ?? 0) === (p0?.s ?? 0) && J(end?.u ?? null) === J(p0?.u ?? null), `「元に戻す」の後、DB の値が最初(${J(p0)})と違う(${J(end)})`);
});

// ================= B11 =================
// 期待: 「＋」(棒を差し込む)を押して、加工機の棒の間の「ここに差し込む」を押し、名前と時間を決めて「差し込む」と、その位置にテスト加工の棒が入り、DB に入り、開き直しても同じ。
//   棒を押して出る「テスト加工」の帯で、5分長く・5分短く・消すができ、そのたびに画面と DB が合う。
const testRows = async (dev) => sql(`select id, "resourceCd" as res, minutes, "deletedAt" is not null as gone from "ProductionScheduleGrindingPlanningBoardTestBar" where "csvDashboardId" = $1 and "siteKey" = $2 and "deletedAt" is null and "completedAt" is null order by "createdAt"`, [DASH, dev.site]);
const testBars = (p) => p.locator('[data-gantt-bar-item^="test:"]');

await both('B11', 'テスト加工の棒(差し込む、5分長く・短く、消す)', async (id, name) => {
  const dev = await openBoard(id, name);
  let p = dev.page;
  const ids0 = new Set((await testRows(dev)).map((r) => r.id)), n0 = ids0.size, bars0 = await testBars(p).count();
  await p.locator('button[aria-label="棒を差し込む"]').click();
  const marks = p.getByRole('button', { name: 'ここに差し込む' });
  await marks.first().waitFor({ timeout: 10_000 });
  await marks.nth(1).click();
  const dlg = p.getByRole('dialog');
  await dlg.getByRole('button', { name: '差し込む', exact: true }).waitFor({ timeout: 10_000 });
  const label = (await dlg.innerText()).match(/テスト\d+/)?.[0];
  let m = await mark(dev);
  await timed(id, '「差し込む」を押してからテスト加工の棒が出るまで', async () => { await dlg.getByRole('button', { name: '差し込む', exact: true }).click(); await until('棒', () => testBars(p).count(), (n) => n === bars0 + 1, 15_000); }, 1);
  await settledAny(id, dev, m);
  const rows = await testRows(dev);
  softExpect(rows.length === n0 + 1, `差し込み: DB のテスト加工の棒が ${n0} → ${rows.length} 件(期待 ${n0 + 1})`);
  const row = rows.find((r) => !ids0.has(r.id));
  expect(row, '差し込んだテスト加工の棒が DB に無い');
  note(id, `差し込んだ棒: ${label ?? '名前不明'} 加工機 ${row?.res} ${row?.minutes}分`);
  await reopenBoard(id, dev); p = dev.page;
  softExpect((await testBars(p).count()) === bars0 + 1, '差し込んだ後に開き直したら、テスト加工の棒が無い');
  // 帯: 5分長く → 5分短く → 消す
  await p.locator(`[data-gantt-bar-item="test:${row.id}"]`).first().click();
  const strip = p.getByRole('region', { name: 'テスト加工' });
  await strip.waitFor({ timeout: 10_000 });
  const minutes = async () => (await sql(`select minutes from "ProductionScheduleGrindingPlanningBoardTestBar" where id = $1`, [row.id]))[0]?.minutes;
  for (const [btnName, delta] of [['5分長く', 5], ['5分短く', -5]]) {
    m = await mark(dev);
    await timed(id, `${btnName}: 押してから書き込みが出るまで`, () => strip.getByRole('button', { name: btnName }).click().then(() => until('書き込み', async () => dev.writes.length, (n) => n > m.writes, 10_000)), 1);
    await settledAny(id, dev, m);
    await until(`${btnName}の DB`, minutes, (v) => v === row.minutes + (delta > 0 ? delta : 0), 10_000).catch(async () => softExpect(false, `${btnName}: DB の分が ${row.minutes + (delta > 0 ? delta : 0)} になっていない(実際 ${await minutes()})`));
  }
  m = await mark(dev);
  await timed(id, '「消す」を押してから棒が消えるまで', async () => { await strip.getByRole('button', { name: '消す', exact: true }).click(); await until('棒', () => testBars(p).count(), (n) => n === bars0, 15_000); }, 1);
  await settledAny(id, dev, m);
  softExpect((await testRows(dev)).length === n0, '消す: DB のテスト加工の棒が元の件数に戻っていない');
  await reopenBoard(id, dev); p = dev.page;
  softExpect((await testBars(p).count()) === bars0, '消した後に開き直したら、テスト加工の棒が残っている');
});

// ================= B13(#4001) =================
// 期待: 2台表示の「並べ替え」で案を出したまま「まとめる」「順に回す」「2台に均す」を切り替えると、押した物が選ばれ、案の並びが変わる(切り替えの間は書き込み無し)。
//   「適用」で最後に選んだ案の並びになり、DB も同じ。「戻す」で元に戻る。
await both('B13', '2台表示の並べ替え: 並べ方の切り替えと適用', async (id, name) => {
  const dev = await openBoard(id, name);
  const p = dev.page;
  const cmp = p.locator('[role=status][aria-label="並べ替えの比較"]');
  const picker = p.getByRole('group', { name: '1台の資源CD' });
  const method = (label) => p.getByRole('group', { name: '並べ方' }).getByRole('button', { name: label, exact: true });
  const METHODS = ['まとめる', '順に回す', '2台に均す'];
  // 2台表示は「1台ずつの分割」が入っている資源どうしだけ。初めから入っている 021・022 は切削
  await processPick(p, '切削');
  await until('切削の加工機', () => laneCodes(p), (l) => l.length > 9 && l.includes('021'), 60_000);
  await btn(p, '1台').click();
  const resources = (await picker.locator('button b').allInnerTexts()).map((t) => t.trim()).filter((t) => t && !t.includes('+'))
    .sort((a, b) => Number(!['021', '022'].includes(a)) - Number(!['021', '022'].includes(b)));
  await p.keyboard.press('Escape');
  // 棒の動きが止まった(続けて2回同じ)並び
  const still = () => { let last; return until('並びが落ち着く', () => boardSig(p), (s) => { const same = s === last; last = s; return same; }, 15_000); };
  /** 通常の表示から、その資源の2台表示を開く。できなければ null */
  const leave = async () => { const x = p.getByRole('button', { name: /表示をやめる$/ }); if (await x.count()) await x.click(); };
  const openPair = async (cd) => {
    await leave();
    if (!(await picker.isVisible())) await btn(p, '1台').click();
    await picker.locator('button').filter({ has: p.locator('b', { hasText: new RegExp(`^${cd}$`) }) }).first().click();
    const two = p.getByRole('group', { name: '表示台数' }).getByRole('button', { name: '2台' });
    if (!(await until('2台', () => two.isEnabled().catch(() => false), Boolean, 5_000).catch(() => false))) return null;
    await two.click();
    return until('2台の列', async () => [...new Set(await laneCodes(p))], (l) => l.length === 2, 15_000).catch(() => null);
  };
  /** 棒の DB 上の加工機と順位。1台ずつの片は、自分の指定、無ければ親の行の指定、それも無ければ元の資源(API の projection と同じ) */
  const placed = async (keys) => {
    const sets = new Map((await sql(`select 'piece:' || p.id as k, s.fsigencd as home, s.fseiban, s.fhincd, s.fkojun, s."productNo" as no from "ProductionScheduleSessakuPiece" p join "ProductionScheduleSessakuPieceSet" s on s.id = p."pieceSetId" where 'piece:' || p.id = any($1)`, [keys]))
      .map((x) => [x.k, { home: x.home, parent: `row:${Buffer.from(J([x.fseiban, x.fhincd, x.home, x.fkojun, x.no])).toString('base64url')}` }]));
    const own = new Map((await overrides(dev.site, [...keys, ...[...sets.values()].map((x) => x.parent)])).map((x) => [x.k, x]));
    return new Map(keys.map((k) => { const o = own.get(k) ?? own.get(sets.get(k)?.parent); return [k, { lane: o?.res ?? sets.get(k)?.home ?? dec(k)[2], rank: o?.rank ?? null }]; }));
  };
  /** 加工機の列の棒を、画面が並べた順(要素の順)に全部集める。見えていない行の棒は作られないので、上から下まで送りながら読む */
  const collect = async (lane) => {
    const keys = await p.locator(`[data-gantt-viewport]:has([data-resource-code="${lane}"])`).last().evaluate(async (v, lane) => {
      const seen = new Set(), top = v.scrollTop, step = Math.max(100, v.clientHeight * 0.8), wait = (ms) => new Promise((r) => setTimeout(r, ms));
      for (let y = 0; ; y += step) {
        v.scrollTop = y;
        await wait(60);
        for (const b of v.querySelectorAll(`[data-gantt-lane][data-resource-code="${lane}"] [data-gantt-bar-item]`)) seen.add(b.getAttribute('data-gantt-bar-item'));
        if (v.scrollTop < y - 1) break;
      }
      v.scrollTop = top;
      await wait(300);
      return [...seen];
    }, lane);
    return keys.filter((k) => !isMark(k) && !k.startsWith('pieceops:'));
  };
  /** 2台の棒の加工機と順位が、DB と画面で違う所。順位は画面が並べた順と比べる */
  const pairNg = async (pair, label) => {
    const ng = [], lanes = new Map(), order = new Map(), counts = [];
    for (const lane of pair) {
      const keys = await collect(lane), db = await placed(keys);
      order.set(lane, keys);
      for (const k of keys) lanes.set(k, db.get(k).lane);
      const odd = keys.filter((k) => db.get(k).lane !== lane), ranks = keys.map((k) => db.get(k).rank).filter((r) => r != null);
      counts.push(ranks.length);
      if (odd.length) ng.push(`${lane} DB の加工機が違う棒 ${odd.length} 本`);
      if (ranks.some((r, n) => n && r < ranks[n - 1])) ng.push(`${lane} 順位が画面の順と違う`);
      obs(id, { kind: 'pair', label, lane, bars: keys.length, ranked: ranks.length, odd: odd.map((k) => [k, db.get(k)]), ranks });
    }
    note(id, `${label}: DB と比べた棒 ${pair.map((lane, n) => `${lane} ${order.get(lane).length} 本(うち順位あり ${counts[n]} 本)`).join('、')}`);
    return { ng, counts, lanes, order };
  };
  let tried = 0, found = null, switchWrites = 0;
  for (const cd of resources.slice(0, 10)) {
    if (tried >= 4) break;
    const pair = await openPair(cd);
    if (!pair) continue;
    tried++;
    const before = await pairNg(pair, '適用の前');
    const sig0 = await stableSig(id, `${cd} の2台表示`, p);
    await btn(p, '並べ替え').click();
    if (!(await cmp.waitFor({ timeout: 15_000 }).then(() => true, () => false))) continue;
    const sigs = {}, orders = {};
    const writes0 = dev.writes.length;
    if (await method('まとめる').count()) {
      for (const label of METHODS) {
        await until(`「${label}」が押せる`, () => method(label).isEnabled(), Boolean, 15_000);
        await method(label).click();
        await until(`「${label}」が選ばれる`, () => method(label).getAttribute('aria-pressed'), (v) => v === 'true', 15_000);
        for (const other of METHODS.filter((x) => x !== label)) softExpect((await method(other).getAttribute('aria-pressed')) === 'false', `「${label}」を押したのに「${other}」も選ばれている`);
        sigs[label] = await still();
        orders[label] = J([await collect(pair[0]), await collect(pair[1])]); // 見えている所だけでは同じに見える並べ方がある
      }
    }
    switchWrites += dev.writes.length - writes0;
    if (new Set(Object.values(orders)).size >= 2) { found = { cd, pair, before, sig0, sigs, orders }; break; }
    note(id, `${cd}: 並べ方で案の並びが変わらないので別の資源を試す`);
    await p.getByRole('button', { name: 'やめる', exact: true }).click();
  }
  if (!found) throw new Error(`流せず: 2台表示で並べ方による違いが出る資源が無い(2台にできた資源 ${tried} 件)`);
  const { cd, pair, before, sig0, sigs, orders } = found;
  softExpect(switchWrites === 0, `並べ方の切り替えの間に書き込みが ${switchWrites} 件送られた`);
  if (dev.local) softExpect((await outboxIds(dev.page, dev.key)).length === 0, '並べ方の切り替えの間に送信待ちができた');
  let last = '2台に均す';
  const start = J(pair.map((lane) => before.order.get(lane)));
  if (orders[last] === start) { last = METHODS.find((x) => orders[x] !== start); await method(last).click(); await until(`「${last}」の並び`, () => boardSig(p), (s) => s === sigs[last], 15_000); }
  note(id, `${cd} の2台表示で「${last}」を適用`);
  await shot(dev, id, 'preview');
  const want = process.argv.includes(`EXPECT_FAIL=${id}`) ? start : orders[last];
  note(id, `3通りの案の並びは ${new Set(Object.values(orders)).size} 種類(全部の棒で比べた)`);
  let m = await mark(dev);
  await p.getByRole('button', { name: '適用', exact: true }).click();
  await cmp.waitFor({ state: 'detached', timeout: 30_000 });
  await settledAny(id, dev, m);
  softExpect((await stableSig(id, '適用', p)) === sigs[last], '「適用」の後の並びが、最後に選んだ比較の並びと違う');
  const applied = await pairNg(pair, '適用');
  softExpect(J(pair.map((lane) => applied.order.get(lane))) === want, '「適用」の後の全部の棒の並びが、最後に選んだ案と違う');
  { const { ng, counts, lanes } = applied; const moved = [...lanes].filter(([k, lane]) => before.lanes.has(k) && before.lanes.get(k) !== lane).length;
    note(id, `「${last}」で加工機が変わった棒 ${moved} 本`);
    const plan = JSON.parse(orders[last]).flatMap((keys, n) => keys.filter((k) => before.lanes.has(k) && before.lanes.get(k) !== pair[n])).length;
    softExpect(moved === plan, `案で加工機が変わる棒は ${plan} 本なのに、適用の後の DB では ${moved} 本`);
    expect(counts.some((n) => n > 1), '流せず: 適用の後、DB の順位と比べられる棒が無い'); softExpect(!ng.length, `適用の後、DB が画面と違う(${ng.join(',')})`); }
  m = await mark(dev);
  await undoBtn(p).click();
  await settledAny(id, dev, m);
  await until('戻った画面', () => boardSig(p), (s) => s === sig0, 60_000).catch(() => softExpect(false, '「戻す」で元の並びに戻らない'));
  { const { ng, lanes, order } = await pairNg(pair, '戻す');
    softExpect(J(pair.map((lane) => order.get(lane))) === start, '「戻す」の後の全部の棒の並びが、適用の前と違う');
    softExpect(J([...lanes].sort()) === J([...before.lanes].sort()), '戻すの後、DB の加工機が適用の前と違う'); softExpect(!ng.length, `戻すの後、DB が画面と違う(${ng.join(',')})`); }
});

// ================= B14(#3737) =================
// 期待: 棚の部品を何も無い所へ落としても何もしない。パレットの枠へ落とすと結び付けが DB に入り、札が絵と棚の上に出て、開き直しても残る。札の ✕ で外れる。
/** canvas の枠と札は画素なので、直近の1回の描画の四角と文字を canvas ごとにためる */
function recordCanvas() {
  const drawn = new WeakMap();
  window.__drawn = (canvas) => drawn.get(canvas) ?? drawn.set(canvas, { rects: [], texts: [] }).get(canvas);
  for (const name of ['fillRect', 'clearRect', 'strokeRect', 'fillText']) {
    const original = CanvasRenderingContext2D.prototype[name];
    CanvasRenderingContext2D.prototype[name] = function (...args) {
      const d = window.__drawn(this.canvas);
      const [x, y, w, h] = args;
      if (name === 'strokeRect') d.rects.push(args);
      else if (name === 'fillText') d.texts.push(args);
      else if (x === 0 && y === 0 && w === this.canvas.clientWidth && h === this.canvas.clientHeight) { d.rects = []; d.texts = []; } // 描き始め
      return original.apply(this, args);
    };
  }
}

await only('B14', 'パレット追跡: 製番の棚から部品をドラッグして結び付ける', async (id, name) => {
  const PAGE = '/kiosk/pallet-tracking';
  const { objects } = JSON.parse(fs.readFileSync(`${OUT}/prepare/pallet.json`, 'utf8'));
  const dev = await openDevice(name, PAGE);
  await dev.terminal.context.addInitScript(recordCanvas);
  const posts = [];
  dev.terminal.context.on('request', (q) => { if (q.method() === 'POST' && q.url().includes('/pallet-tracking/part-links')) posts.push(q); });
  await dev.reopen(PAGE);
  let p = dev.page;
  const site = await siteOf(dev.key);
  const links = () => sql(`select "siteKey", "objectId", "partKey", seiban, "partName" from pallet_tracking_part_links where "siteKey" = $1`, [site]);
  const start = (await links()).length;
  const camera = () => p.getByLabel('カメラの静止画', { exact: true });
  /** 2つの物の枠(画面の座標)。札の文字にいちばん近い四角を、その物の枠とする */
  const boxes = () => camera().evaluate((c, labels) => labels.map((label) => {
    const { rects, texts } = window.__drawn(c);
    const text = texts.find((t) => t[0] === label);
    if (!text || !rects.length) return null;
    const far = (r) => Math.hypot(r[0] - text[1], r[1] - text[2]);
    const [x, y, w, h] = rects.reduce((a, b) => (far(b) < far(a) ? b : a));
    const r = c.getBoundingClientRect();
    const sx = r.width / c.clientWidth, sy = r.height / c.clientHeight;
    return { left: r.left + x * sx, right: r.left + (x + w) * sx, x: r.left + (x + w / 2) * sx, y: r.top + (y + h / 2) * sy };
  }), objects.map((o) => o.label));
  const readBoxes = async () => { await until('2つの枠', async () => (await boxes()).every(Boolean), Boolean, 60_000); return boxes(); };
  /** 絵の上に「製番 部品名」の札があるか(長い札は末尾が … に切られる) */
  const tagged = (parts) => camera().evaluate((c, wants) => wants.map((full) => window.__drawn(c).texts.some(([t]) =>
    (t.endsWith('…') ? t.length > 1 && full.startsWith(t.slice(0, -1)) : t === full))), parts.map((x) => `${x.seiban} ${x.name}`));
  const waitTags = (label, parts, want) => until(label, async () => J(await tagged(parts)) === J(want), Boolean, 15_000);

  // 前の回の試験用の物が残っていると古い物が選ばれた状態で開くので、今回の物を選ぶ
  const select = (i) => p.getByRole('group', { name: '対象' }).getByRole('button', { name: objects[i].label, exact: true }).click();
  await select(0);
  await readBoxes();
  await btn(p, '製番').click();
  const shelf = p.getByRole('group', { name: '製番の棚' });
  /** 棚で今見えている部品 */
  const shelfParts = () => shelf.evaluate((root) => [...root.querySelectorAll('button.cursor-grab')].flatMap((button) => {
    const b = button.querySelector('b'), span = button.querySelector('span');
    const seiban = button.parentElement?.parentElement?.parentElement?.querySelector(':scope > button[aria-label]')?.getAttribute('aria-label');
    const r = button.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (!b || !span || !seiban || !button.contains(document.elementFromPoint(x, y))) return [];
    const code = span.textContent.trim();
    return [{ seiban, code, name: b.textContent.trim() || code, x, y }];
  }));
  await until('棚の部品', async () => (await shelfParts()).length >= 2, Boolean, 60_000).catch(() => { throw new Error('流せず: 棚に見えている部品が2つ無い'); });
  // 棚は段階的に読み込まれて列が入れ替わるので、2秒変わらなくなってから選ぶ
  let last = '', since = Date.now();
  await until('棚の並びが落ち着く', async () => { const now = J(await shelfParts()); if (now !== last) { last = now; since = Date.now(); } return Date.now() - since > 2000; }, Boolean, 60_000);
  const seen = await shelfParts();
  const same = (a, b) => a.seiban === b.seiban && a.code === b.code && a.name === b.name;
  const A = seen[0];
  const B = seen.find((x) => x.seiban !== A.seiban) ?? seen.find((x) => x.name !== A.name); // 絵の上の札(製番と部品名)で見分けられる物
  expect(B, '流せず: 棚に違う部品が2つ無い');
  note(id, `部品A: 製番 ${A.seiban.length} 文字・部品名 ${A.name.length} 文字、部品B: 製番 ${B.seiban.length} 文字・部品名 ${B.name.length} 文字`);
  const drag = async (part, to) => {
    const from = (await shelfParts()).find((x) => same(x, part));
    expect(from, '流せず: 選んだ部品が棚に見えなくなった');
    await p.mouse.move(from.x, from.y);
    await p.mouse.down();
    await p.mouse.move(to.x, to.y, { steps: 8 });
    await p.mouse.up();
  };

  // (1) 枠の間の空き
  const [l, r] = await readBoxes();
  expect(l.right < r.left, '流せず: 2つの枠の間に空きが無い');
  await drag(A, { x: (l.right + r.left) / 2, y: l.y });
  await sleep(1500);
  expect(posts.length === 0 && (await links()).length === start, '何も無い所へ落としたのに結び付けが送られた');
  // (2) 左へ A、右へ B
  for (const [i, part] of [A, B].entries()) {
    await drag(part, (await readBoxes())[i]);
    await until('結び付けが DB に入る', async () => (await links()).length, (n) => n === start + i + 1, 15_000);
  }
  const rows = await links();
  for (const [i, part] of [A, B].entries()) {
    const mine = rows.filter((x) => x.objectId === objects[i].id);
    const want = process.argv.includes(`EXPECT_FAIL=${id}`) ? `${part.name}×` : part.name;
    expect(mine.length === 1 && mine[0].siteKey === site, `${i + 1}つ目の物の結び付けが1行でない`);
    expect(mine[0].seiban === part.seiban && mine[0].partName === want && J(JSON.parse(mine[0].partKey).slice(0, 2)) === J([part.seiban, part.code]),
      `${i + 1}つ目の物の結び付けの中身(製番・部品名・品番)が画面と違う`);
  }
  await waitTags('絵の上の2つの札', [A, B], [true, true]);
  const chips = () => p.locator('button[aria-label$="を外す"]');
  const chipIndex = async (part) => (await chips().evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')))).indexOf(`${part.seiban} ${part.name}を外す`);
  for (const [i, part] of [A, B].entries()) {
    await select(i);
    await until('棚の上の札', async () => (await chipIndex(part)) >= 0, Boolean, 15_000);
  }
  await shot(dev, id, 'linked');
  // (3) 開き直す
  await dev.reopen(PAGE);
  p = dev.page;
  await select(0);
  await readBoxes();
  await waitTags('開き直した後の2つの札', [A, B], [true, true]);
  // (4) ✕ で外す
  await btn(p, '製番').click();
  for (const [i, part] of [A, B].entries()) {
    await select(i);
    await until('棚の上の札', async () => (await chipIndex(part)) >= 0, Boolean, 15_000);
    await chips().nth(await chipIndex(part)).click();
    await until('DB から消える', async () => (await links()).length, (n) => n === start + 1 - i, 15_000);
    expect(!(await links()).some((x) => x.objectId === objects[i].id), '外した物と違う結び付けが消えた');
    await until('棚の上の札が消える', async () => (await chipIndex(part)) < 0, Boolean, 15_000);
    await waitTags('絵の上の札', [A, B], [false, i === 0]);
  }
});

// ================= B1 =================
// 期待: 「製番」で登録欄が開く。行の✓で表示のチェックが付け外しでき、外した製番の棒は盤面から消える。↑↓で順番が変わる。「機種」に数字を入れると候補が出る。
//   「全て解除」で全部のチェックが外れ、候補の「ボードに表示」と「登録」で表示・登録が戻る。どれも DB(製番の並びと未チェック)に入り、開き直しても同じ。
//   (説明書には行ごとのごみ箱があるが、画面に有るのは「全て解除」だけ。この番号は全部のチェックを外すので最後に流し、直後に site.sh up で DB を戻す)
const seibanState = async (dev) => (await sql(`select "seibanOrder" as ord, coalesce("uncheckedFseibans", '[]'::jsonb) as unchecked from "ProductionScheduleGrindingPlanningBoardProcessState" where "csvDashboardId" = $1 and "siteKey" = $2 and process = 'grinding'`, [DASH, dev.site]))[0];
const paneOpen = (p) => p.getByRole('button', { name: '製番登録ペインを開く' }).first();
const dialog = (p) => p.getByRole('dialog');
const regRows = (p) => dialog(p).locator('ol[aria-label="登録製番"] > li');
const seibanOnBoard = async (p, f) => (await allKeys(p)).filter((k) => dec(k)[0] === f).length;

await both('B1', '製番の登録・解除・並べ替え・表示のチェック・機種での検索', async (id, name) => {
  const dev = await openBoard(id, name);
  let p = dev.page;
  obs(id, { kind: 'memory', label: 'API(開いた直後)', text: await apiHeap(dev) });
  const keys = await allKeys(p);
  const target = dec(keys.find((k) => dec(k)[0]))[0];
  const s0 = await seibanState(dev);
  expect(s0.ord.length > 3, '流せず: 登録されている製番が少ない');
  note(id, `登録製番 ${s0.ord.length} 件、未チェック ${s0.unchecked.length} 件`);
  await timed(id, '「製番」を押して登録欄が開くまで', async () => { await paneOpen(p).click(); await regRows(p).first().waitFor({ timeout: 30_000 }); }, 1);
  obs(id, { kind: 'memory', label: 'API(登録欄を開いた直後)', text: await apiHeap(dev) });
  // 表示のチェック
  const row = (f) => regRows(p).filter({ hasText: f }).first();
  const toggle = (f) => row(f).locator('button[aria-pressed]').first();
  const before = await seibanOnBoard(p, target);
  const wasOn = (await toggle(target).getAttribute('aria-pressed')) === 'true';
  let m = await mark(dev);
  await timed(id, `表示のチェック(${wasOn ? '外す' : '付ける'}): 押してから印が変わるまで`, async () => { await toggle(target).click(); await until('印', async () => (await toggle(target).getAttribute('aria-pressed')) === 'true', (v) => v === !wasOn); }, 1);
  await settled(id, dev, m, 1);
  softExpect(((await seibanState(dev)).unchecked.includes(target)) === wasOn, 'チェック: DB の未チェックの一覧が画面と合っていない');
  await p.getByRole('button', { name: '製番登録ペインを閉じる' }).click(); await sleep(1200);
  const after = await seibanOnBoard(p, target);
  softExpect(wasOn ? after === 0 : after > 0, `チェックを${wasOn ? '外し' : '付け'}たのに、盤面の棒が${before}本→${after}本`);
  await paneOpen(p).click(); await regRows(p).first().waitFor();
  m = await mark(dev); await toggle(target).click(); await settled(id, dev, m, 1);   // もとに戻す
  softExpect(sameJson((await seibanState(dev)).unchecked, s0.unchecked), 'チェックを戻したのに、DB の未チェックの一覧が最初と違う');
  // ↑↓
  const orderOf = async () => regRows(p).evaluateAll((ls) => ls.map((l) => l.getAttribute('data-group')));
  const o0 = await orderOf(), i = Math.min(3, o0.length - 2), f = o0[i];
  m = await mark(dev);
  await timed(id, '↑を押してから行が1つ上がるまで', async () => { await dialog(p).getByRole('button', { name: `製番${f}を上へ` }).click(); await until('行', orderOf, (o) => o.indexOf(f) === i - 1); }, 1);
  await settled(id, dev, m, 1);
  softExpect((await seibanState(dev)).ord.indexOf(f) === i - 1, '↑: DB の製番の並びが画面と合っていない');
  m = await mark(dev); await dialog(p).getByRole('button', { name: `製番${f}を下へ` }).click(); await settled(id, dev, m, 1);
  softExpect(sameJson((await seibanState(dev)).ord, s0.ord), '↑↓で元に戻したのに、DB の製番の並びが最初と違う');
  // 機種で検索
  const rowTxt = ((await row(target).locator('button[aria-pressed] span').last().textContent()) ?? '').replace(/\s+/g, ' ');
  const digits = (rowTxt.match(/\d{3,}/g) ?? [])[0] ?? '';
  expect(digits, `流せず: 機種名から数字が取れない(行の文字 ${rowTxt.length} 字)`);
  await dialog(p).getByRole('button', { name: '機種名数字検索値' }).click();
  const pad = dialog(p).getByRole('group', { name: '共通数字テンキー' });
  await timed(id, `機種の数字 ${digits.length} 桁を入れてから候補が出るまで`, async () => { for (const d of digits) await pad.getByRole('button', { name: d, exact: true }).click(); await dialog(p).getByLabel(`${target}をボードに表示`).waitFor({ timeout: 15_000 }); }, 1);
  // 全て解除(画面では全部のチェックが外れる。登録は残る)
  m = await mark(dev);
  await timed(id, '「全て解除」を押してチェックが全部外れるまで', async () => { await dialog(p).getByRole('button', { name: '全て解除', exact: true }).click(); await until('全部外れる', () => regRows(p).locator('button[aria-pressed=true]').count(), (n) => n === 0, 30_000); }, 2);
  await settledAny(id, dev, m);
  const s1 = await seibanState(dev);
  note(id, `全て解除の後: 登録 ${s1.ord.length} 件、未チェック ${s1.unchecked.length} 件(登録の件数は減らない。説明書の「ごみ箱で解除」は画面に無い)`);
  const listed = await regRows(p).count();
  softExpect(s1.unchecked.length >= listed, `全て解除: DB の未チェック(${s1.unchecked.length})が、欄に出ている登録(${listed})より少ない`);
  await p.getByRole('button', { name: '製番登録ペインを閉じる' }).click(); await sleep(1500);
  softExpect((await barCount(p)) === 0, `全て解除の後も盤面に棒が ${await barCount(p)} 本ある`);
  await shot(dev, id, 'cleared');
  await paneOpen(p).click(); await regRows(p).first().waitFor();
  // 機種の候補から、同じ機種の2つを「ボードに表示」にする
  await dialog(p).getByRole('button', { name: '機種名数字検索値' }).click();
  for (const d of digits) await pad.getByRole('button', { name: d, exact: true }).click();
  const shows = dialog(p).locator('input[aria-label$="をボードに表示"]');
  await until('候補', () => shows.count(), (n) => n >= 1, 15_000);
  const chosen = [(await shows.first().getAttribute('aria-label')).replace('をボードに表示', '')];
  m = await mark(dev);
  for (const c of chosen) await dialog(p).getByLabel(`${c}をボードに表示`).click();
  await until('チェック', () => Promise.all(chosen.map((c) => dialog(p).getByLabel(`${c}をボードに表示`).isChecked())), (r) => r.every(Boolean), 15_000);
  await settledAny(id, dev, m);
  const s2 = await seibanState(dev);
  softExpect(chosen.every((c) => !s2.unchecked.includes(c)), `候補から「ボードに表示」にした製番が DB で未チェックのまま: ${J(chosen)}`);
  // 登録: 完了表示を付けて、まだ登録されていない製番を探して登録する
  await dialog(p).getByLabel('完了表示').click();
  const unreg = dialog(p).locator('input[aria-label$="を登録候補に選択"]');
  const got = await until('未登録の候補', () => unreg.count(), (n) => n >= 1, 15_000).then(() => true, () => false);
  if (!got) note(id, '流せず(登録): 完了表示を付けても、未登録の候補が出ない');
  else {
    const f = (await unreg.first().getAttribute('aria-label')).replace('を登録候補に選択', '');
    await unreg.first().click();
    const shownBefore = await regRows(p).count();
    m = await mark(dev);
    await timed(id, '候補を選んで「登録」を押してから登録欄に増えるまで', async () => { await dialog(p).getByRole('button', { name: '選択した製番を登録' }).click(); await until('登録', () => regRows(p).count(), (n) => n === shownBefore + 1, 20_000); }, 1);
    await settledAny(id, dev, m);
    softExpect((await seibanState(dev)).ord.includes(f), '登録: DB の製番の並びに登録した製番が無い');
  }
  // 最初に試した製番をもう一度表示にして、開き直しても盤面に出ることを見る
  if ((await toggle(target).getAttribute('aria-pressed')) !== 'true') { m = await mark(dev); await toggle(target).click(); await settled(id, dev, m, 1); }
  await p.getByRole('button', { name: '製番登録ペインを閉じる' }).click();
  await reopenBoard(id, dev); p = dev.page;
  softExpect((await seibanOnBoard(p, target)) > 0, '表示にした製番の棒が、開き直した盤面に出ない');
  obs(id, { kind: 'memory', label: 'API(終わり)', text: await apiHeap(dev) });
});
function sameJson(a, b) { return J(a) === J(b); }

await closeAll();
finish('planning-board-review');
