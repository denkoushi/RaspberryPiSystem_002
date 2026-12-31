// 最初の一覧をページに分けて受け取っている間に、別の端末(mac、通常の方式)が番号の変更(PUT placements)と完了を保存しても、
// その後の画面が DB と同じになり、古い行が残らないかを見る。比べる相手は、保存の後に中身の無い端末で新しく開いた同じ形の画面。
// 使い方: site.sh run save-during-paged-read.mjs [DEV=stonebase01,sendai01] [CAT=研削,切削]。研削は開いたとき、切削は最初に切り替えたときの受け取りの途中で保存する。
// 遅れてそろうのは5分ごとの読み直しのときなので、5分30秒まで待つ。DB の番号1つと完了1つが変わる。
import { BOARD, INSPECTIONS, closeAll, finish, openDevice, overrideOf, rankButton, rankText, setRank, showBoardList, siteOf, sql, step, until } from './lib.mjs';
import { keyOf, openTerminal } from '../terminals.mjs';
const arg = (k, d) => (process.argv.find((a) => a.startsWith(k + '=')) ?? `${k}=${d}`).slice(k.length + 1).split(',');
const MARK = { 切削: '021', 研削: '581' }, DASH = '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01', used = [], usedLanes = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), dec = (k) => JSON.parse(Buffer.from(k.slice(4), 'base64').toString());
// 加工機ごとの棒の並びと、棒に付いた印(data-*)。場所や幅は時刻で動くので入れない
const look = (p) => p.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-gantt-lane]')].map((l) => { const seen = new Map(); [...l.querySelectorAll('[data-gantt-bar-item]')].map((b) => [b.getBoundingClientRect().x, b]).sort((a, c) => a[0] - c[0]).forEach(([, b]) => { const k = b.getAttribute('data-gantt-bar-item'); if (!seen.has(k)) seen.set(k, Object.entries(b.dataset).filter(([n]) => !/testid|barItem/i.test(n)).map(([n, v]) => `${n}=${v}`).sort().join(' ')); }); return [l.getAttribute('data-resource-code'), [...seen]]; })));
const has = (s, k) => Object.values(s).some((l) => l.some(([x]) => x === k));
const diff = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((l) => JSON.stringify(a[l]) !== JSON.stringify(b[l])).map((l) => { const A = new Set((a[l] ?? []).map(([k]) => k)), B = new Set((b[l] ?? []).map(([k]) => k)); return `${l}: 画面だけ ${[...A].filter((k) => !B.has(k)).length}本、新しい画面だけ ${[...B].filter((k) => !A.has(k)).length}本${JSON.stringify([...A]) !== JSON.stringify([...B]) ? '、並びが違う' : '、印が違う'}`; });
// 列表示の行の全部(順番と個別指定の番号)
const list = async (p) => { await showBoardList(p); await sleep(2000); return p.locator('[data-planning-board-item-id]').evaluateAll((r) => r.map((x) => `${x.getAttribute('data-planning-board-item-id')} ${x.querySelector('button[aria-label$="の個別指定"]')?.textContent.trim() ?? ''}`)); };
const place = (s, a) => (s[a.lane] ?? []).findIndex(([k]) => k === a.id) + 1, mark = (s, k) => Object.values(s).flat().find(([x]) => x === k)?.[1];
const catButton = (p) => p.locator('button[aria-label="工程"]'), shown = async (p) => (await catButton(p).innerText()).replace('▾', '').trim();
const pick = async (p, label) => { if ((await shown(p)) === label) return; await catButton(p).click(); await p.locator('button[aria-pressed]').filter({ hasText: new RegExp(`^${label}$`) }).last().click(); };
const ready = (p, cat) => until(`${cat}の盤面`, () => look(p), (s) => Object.keys(s).includes(MARK[cat]) && Object.values(s).some((l) => l.length), 120_000);
let mac, port = 4550;
const openFresh = (dev) => openTerminal({ name: dev, clientKey: keyOf(dev), port: port++, profileDir: `/tmp/profile-paged-${port}-${Date.now()}`, path: BOARD });

for (const CAT of arg('CAT', '研削,切削')) for (const DEV of arg('DEV', 'stonebase01,sendai01')) await step(`${DEV} ${CAT}: 受け取りの途中で、別の端末が番号と完了を保存`, async () => {
  mac ??= await openDevice('mac'); const m = mac.page, site = await siteOf(mac.key);
  await showBoardList(m); await pick(m, CAT);
  // 保存の前の画面を同じ形の新しい端末で控え、そこに出ている棒から、番号を変える品目(列の5本目以降)と、完了にする行(別の加工機)を選ぶ
  const f0 = await openFresh(DEV); let before;
  try { await until('最初の棒', () => look(f0.page), (s) => Object.values(s).some((l) => l.length), 120_000); await pick(f0.page, CAT); await ready(f0.page, CAT); await sleep(4000); before = await look(f0.page); } finally { await f0.close(); }
  const onMac = async (k) => (await rankButton(m, k).count()) === 1;
  let A, C, rowId;
  for (const [lane, l] of Object.entries(before)) { if (A || usedLanes.includes(lane)) continue; for (const [k] of l.slice(4)) if (k.startsWith('row:') && !used.includes(k) && await onMac(k)) { A = { id: k, lane, rank: await rankText(m, k), db: await overrideOf(site, k) }; break; } }
  if (!A) throw new Error(`流せず: 番号を変える品目が無い(列ごとの棒 ${Object.entries(before).map(([k, l]) => `${k}:${l.length}`).join(' ')})`);
  const rank = A.rank === '2' ? 3 : 2; used.push(A.id); usedLanes.push(A.lane);
  for (const [lane, l] of Object.entries(before)) for (const [id] of l) {
    if (C || !id.startsWith('row:') || lane === A.lane || used.includes(id)) continue;
    const [fseiban, fhincd, res, kojun, no] = dec(id);
    const r = await sql(`select r.id, coalesce(p."isCompleted", false) as done from "CsvDashboardRow" r left join "ProductionScheduleProgress" p on p."csvDashboardRowId" = r.id where r."csvDashboardId" = $1 and r."rowData"->>'ProductNo' = $2 and r."rowData"->>'FHINCD' = $3 and r."rowData"->>'FSIGENCD' = $4 and r."rowData"->>'FKOJUN' = $5 and r."rowData"->>'FSEIBAN' = $6`, [DASH, no, fhincd, res, kojun, fseiban]);
    if (r.length === 1 && !r[0].done) { C = id; rowId = r[0].id; used.push(id); }
  }
  if (!C) throw new Error('流せず: 完了にする行が見つからない');

  const reqs = [], by = new Map(); let held = null, holding = false, first;
  const t = await openTerminal({ name: DEV, clientKey: keyOf(DEV), port: port++, profileDir: `/tmp/profile-paged-${port}-${Date.now()}`, path: CAT === '研削' ? INSPECTIONS : BOARD }); const p = t.page;
  const listen = (p) => { p.on('request', (r) => { const u = new URL(r.url()), k = u.pathname.match(/\/grinding-planning-board(\/changes)?$/); if (!k) return; const q = { at: Date.now(), what: `${k[1] ? 'changes' : '一覧'}${Number(u.searchParams.get('cursor')) > 0 ? '(続き)' : ''}${u.searchParams.has('boardVersions') ? '[版]' : ''}` }; reqs.push(q); by.set(r, q); });
  p.on('requestfinished', (r) => { const q = by.get(r); if (q) q.end = Date.now(); }); p.on('requestfailed', (r) => { const q = by.get(r); if (q) Object.assign(q, { end: Date.now(), what: q.what + '失敗' }); }); }; listen(p); t.context.on('page', listen);
  const wanted = CAT === '切削' ? 'cutting' : 'grinding';
  try {
    if (CAT === '切削') { await until('最初の棒', () => look(p), (s) => Object.values(s).some((l) => l.length), 120_000); if ((await shown(p)) === '切削') throw new Error('流せず: 最初の工程が切削'); await sleep(8000); } else await sleep(5000);
    // 切削は切り替えの後の2ページ目を止める。研削は開いてすぐ始まるので、別の画面を先に開き、止める仕掛けを付けてから製番ボードへ移る
    let release; const gate = new Promise((r) => { release = r; }), armed = new Promise((r) => { held = r; });
    await t.context.route(/\/grinding-planning-board\?/, async (route) => { const u = new URL(route.request().url()); if (!holding && !first && Number(u.searchParams.get('cursor')) > 0 && u.searchParams.get('category') === wanted) { holding = true; first = Date.now(); held(u.searchParams.has('boardVersions')); await gate; } await route.continue().catch(() => {}); });
    if (CAT === '切削') await pick(p, CAT); else await t.reopen(BOARD);
    const page = t.page;
    const versioned = await Promise.race([armed, sleep(60_000).then(() => { throw new Error('条件が作れない: 続きのページの要求が出ない'); })]), h0 = Date.now();
    let res;
    try {
      const done = fetch(`http://127.0.0.1:8080/api/kiosk/production-schedule/${rowId}/completion`, { method: 'PUT', headers: { 'x-client-key': mac.key, 'content-type': 'application/json' }, body: JSON.stringify({ intent: 'complete' }) });
      await setRank(m, A.id, rank, { wait: false }); res = await done;
      await until('DB の番号', () => overrideOf(site, A.id), (o) => o && o.version > (A.db?.version ?? 0), 10_000);
    } finally { release(); }
    const save = Date.now(); if (res.status !== 200) throw new Error(`流せず: 完了の保存が ${res.status}`);
    console.log(`     止めた続きのページは${versioned ? '版つき' : '版なし'}。止めていた ${((save - h0) / 1000).toFixed(1)}秒の間に、番号 ${A.rank || 'なし'}→${rank}(${A.lane})と完了1件を保存`);
    await ready(page, CAT); const s0 = await look(page); console.log(`     放してから最初の盤面まで ${((Date.now() - save) / 1000).toFixed(1)}秒。完了にした行は${has(s0, C) ? 'まだ出ている(保存の前の一覧)' : '出ていない'}`);
    const f = await openFresh(DEV); let ref, refRows;
    try { await ready(f.page, '研削').catch(() => {}); await pick(f.page, CAT); await ready(f.page, CAT); await sleep(6000); ref = await look(f.page); refRows = await list(f.page); } finally { await f.close(); }
    console.log(`     新しく開いた画面: 完了にした行は${has(ref, C) ? '出ている' : '出ていない'}、番号を変えた棒は列の ${place(before, A)}→${place(ref, A)}本目、棒 ${Object.values(ref).reduce((n, l) => n + l.length, 0)}本`);
    if (mark(ref, C) === mark(before, C) || place(ref, A) === place(before, A)) throw new Error('流せず: 保存の前と後で、画面の中身が変わらない品目だった');
    console.log(`     放してすぐの盤面は、保存の${mark(s0, C) === mark(before, C) ? '前' : '後'}の完了・${place(s0, A) === place(before, A) ? '前' : '後'}の並び`);
    let d = []; const same = await until('新しく開いた画面と同じ', async () => { d = diff(await look(page), ref); return d.length === 0; }, Boolean, 330_000 - (Date.now() - save)).then(() => true, () => false);
    console.log(`     ${same ? `保存から ${((Date.now() - save) / 1000).toFixed(0)}秒までに同じになった` : `5分30秒たっても違う: ${d.slice(0, 6).join(' / ')}`}。要求(止めた時が0秒): ${reqs.filter((q) => q.at >= first - 20000).map((q) => `${((q.at - first) / 1000).toFixed(1)}〜${q.end ? ((q.end - first) / 1000).toFixed(1) : '?'} ${q.what}`).join(' / ').slice(0, 900)}`);
    const rows = await list(page), R = new Set(refRows), S = new Set(rows), only = [rows.filter((x) => !R.has(x)).length, refRows.filter((x) => !S.has(x)).length], order = rows.join() === refRows.join();
    console.log(`     列表示の行: ${rows.length}行と${refRows.length}行。画面だけ ${only[0]}行、新しい画面だけ ${only[1]}行、順番は${order ? '同じ' : '違う'}`);
    if (!same || only[0] || only[1] || !order) throw new Error('画面に古い内容が残った');
  } finally { await t.close(); }
});
await closeAll(); finish('save-during-paged-read');
