// 再現: 通常の端末(圏外表示もローカル運用も無い Mac)の切削のガントで、棒を完了にした直後に、同じ機械(021)の別の棒を並べ替えると、
// 赤い帯「対象の工程が変わったため並べ替えできません。表示を確認してください。」で断られる。
// 使い方: site.sh run <このファイル> [D1 … D8](番号を付けるとその番号だけ。完了は DB に残るので、流し直す前に site.sh up で DB を戻す)。
//   D1 = 別の部品の棒を完了 → 1秒後に、同じ機械の別の棒を並べ替え
//   D2 = 1台ずつに分けた片を完了 → 1秒後に、同じ部品の隣の片を並べ替え
//   D3 = 完了の要求の返事だけを route で止め、返事が来る前に別の部品の棒を並べ替え。その後に返事を通す
//   D4 = D3 と同じで、同じ部品の隣の片を並べ替え
//   D5 = 製番の納期日の保存の返事を止め、来る前に同じ製番の別の棒を並べ替え
//   D6 = 同じ棒を、返事を待たずに続けて3回並べ替え
//   D9 = N 台(既定8)が同時に止まった後、一斉に戻る(D9 と名前を付けたときだけ)
//   D7 = 待っている間に別の端末が同じ棒を動かす / D8 = 待っている間に通信が切れて、戻る
// 記録(番号ごと): 出た文言の全文、棒が元に戻ったか、PUT placements の HTTP の番号、断られたときは2秒おきにやり直して通るまでの秒(最大60秒)、通ったら DB の並びが画面と同じか。
// 合否: 断られたら softExpect で落とす(直った版で合格になる)。DB は読むだけ。製番・品番の値は出さない(id は比べるだけで出さない)。
import { BOARD, closeAll, finish, openDevice, siteOf, sql, until, waitLocalReady } from './lib.mjs';
import { keyOf, openTerminal } from '../terminals.mjs';
import { S, expect, note, obs, shot, softExpect } from './review-lib.mjs';

const DEV = (process.argv.find((a) => a.startsWith('DEV=')) ?? 'DEV=mac').slice(4), LOCAL = DEV === 'sendai01'; // 既定は通常の方式。DEV=sendai01 でローカル運用
const LANE = '021';
const KIND = '切削';
const DASH = '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01'; // 製番ボードの CsvDashboard
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const dec = (id) => JSON.parse(Buffer.from(id.replace(/^.*row:/, ''), 'base64').toString());
const mask = (url) => new URL(url).pathname.replace(/[0-9a-f-]{36}/g, ':id').replace(/row:[A-Za-z0-9+/=]+/g, ':key');

// ---- 通信の見張り(最初の読み込みが終わるまで待つため。定期の読み直しは数えない)と、送った書き込みの記録 ----
function track(p) {
  const n = { open: new Map(), last: Date.now(), seen: 0, writes: [] };
  const api = (r) => r.url().includes('/api/') && !/clients\/logs|telemetry|deploy-status|kiosk\/call|inquiries|resource-capacity|arrival-revision|process-chips|local-llm|kiosk\/config/.test(r.url());
  p.on('request', (r) => { if (!api(r)) return; n.open.set(r, Date.now()); n.seen++; n.last = Date.now(); if (r.method() !== 'GET') n.writes.push({ r, method: r.method(), path: mask(r.url()), status: null }); });
  p.on('response', (r) => { const w = n.writes.find((x) => x.r === r.request()); if (w) w.status = r.status(); });
  for (const e of ['requestfinished', 'requestfailed']) p.on(e, (r) => { n.open.delete(r); n.last = Date.now(); });
  return n;
}
const quiet = (n) => until('最初の読み込みの終わり', async () => n.seen > 0 && [...n.open.values()].every((t) => Date.now() - t > 20_000) && Date.now() - n.last >= 2000, Boolean, 240_000);

// ---- 棒(restart の押し方の写し) ----
const laneBars = (p) => p.evaluate((lane) => [...document.querySelectorAll(`[data-gantt-lane][data-resource-code="${lane}"] [data-gantt-bar-item]`)].map((b) => { const r = b.getBoundingClientRect(); return { key: b.getAttribute('data-gantt-bar-item'), label: b.getAttribute('aria-label'), seg: /-segment-/.test(b.getAttribute('data-testid')), x: r.x, y: r.y, w: r.width, h: r.height }; }), LANE);
const movable = async (p) => (await laneBars(p)).filter((x) => !x.seg && x.w > 30 && x.x > 205 && x.x + x.w < 1850).sort((a, c) => a.x - c.x);
const CSS_ = (v) => String(v).replace(/["\\]/g, '\\$&');
const center = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
async function drag(p, from, to) { await p.mouse.move(from.x, from.y); await p.mouse.down(); await p.mouse.move(from.x - 6, from.y, { steps: 3 }); await p.mouse.move(to.x, to.y, { steps: 15 }); await sleep(200); }
const drop = async (p) => { await p.mouse.up(); await p.mouse.move(5, 600); };
const order = async (p) => J((await laneBars(p)).sort((a, c) => a.x - c.x).map((b) => b.key));
const watchBanner = (p) => p.evaluate(() => { window.__said = []; const seen = () => { for (const e of document.querySelectorAll('[role=alert],[role=status],p,div,span')) if (e.children.length === 0 && /並べ替え(できません|てください)|反映しています|変わったため/.test(e.textContent) && !window.__said.includes(e.textContent.trim())) window.__said.push(e.textContent.trim()); }; window.__sayer?.disconnect(); window.__sayer = new MutationObserver(seen); window.__sayer.observe(document.body, { subtree: true, childList: true, characterData: true }); seen(); });
const said = (p) => p.evaluate(() => window.__said?.join(' / ') || null);
/** 棒の場所が0.4秒動かなくなるまで(完了の後は詰め直しで動く) */
const still = (p) => { let last; return until('棒が止まる', async () => { const o = J((await laneBars(p)).map((b) => [b.key, Math.round(b.x)])); const ok = o === last; last = o; await sleep(400); return ok; }, Boolean, 15_000).catch(() => {}); };
const partOf = (label) => label.replace(/\d+\s*[／/]\s*\d+/g, '').replace(/\s+/g, ' ').trim(); // 片の番号(1/5 など)を除いた、部品の表示
const banner = async (p) => { const el = p.getByText(/並べ替え(できません|てください)/).first(); return (await el.count()) ? (await el.innerText()).replace(/\s+/g, ' ') : null; };

/** 動かせる棒のうち、固定(ピン留め)されていない物 */
async function loose(ctx) {
  const bars = await movable(ctx.p), pinned = new Set((await sql('select "itemKey" as k from "ProductionScheduleGrindingPlanningBoardOverride" where "csvDashboardId" = $1 and "siteKey" = $2 and "orderPinned" and "itemKey" = any($3)', [DASH, ctx.site, bars.map((b) => b.key)])).map((x) => x.k));
  return bars.filter((b) => !pinned.has(b.key));
}

/** 端末を開き、(印が無いことを確かめ)切削のガントで機械 021 の棒が出て落ち着くまで */
async function prepare(id, open = () => openDevice(DEV, BOARD)) {
  const dev = await open();
  const p = dev.page, net = track(p);
  const [flags] = await sql('select "planningBoardOfflineEnabled" as offline, "localOperationEnabled" as local from "ClientDevice" where "apiKey" = $1', [dev.key]);
  if (LOCAL ? !flags?.local : !flags || flags.offline || flags.local) throw new Error(`流せず: mac に圏外表示かローカル運用の印がある(圏外表示 ${flags?.offline ?? '端末なし'}、ローカル運用 ${flags?.local ?? '端末なし'})。通常の端末で流す`);
  if (LOCAL) await waitLocalReady(dev);
  const gantt = p.getByRole('button', { name: 'ガント', exact: true });
  await gantt.waitFor({ timeout: 60_000 });
  if ((await gantt.getAttribute('aria-pressed')) === 'false') await gantt.click();
  await quiet(net); // 読み込みの途中で工程を替えると、中身が替わらないことがある
  const closed = p.locator('button[aria-label="工程"]');
  if ((await closed.innerText()).replace('▾', '').trim() !== KIND) {
    await closed.click();
    await p.locator('button[aria-pressed]').filter({ hasText: new RegExp(`^${KIND}$`) }).last().click();
    await sleep(2500); await quiet(net);
  }
  await p.getByRole('button', { name: '2日', exact: true }).click().catch(() => {});
  let last;
  await until(`機械 ${LANE} の棒が落ち着く`, async () => { const o = await order(p); const ok = (await movable(p)).length >= 4 && o === last; last = o; return ok; }, Boolean, 180_000);
  return { dev, p, net, site: await siteOf(dev.key) };
}

/** 棒を押して「工程のつながり」を出し、押した棒の「完了にする」を押す */
async function complete(p, bar) {
  await p.mouse.click(center(bar).x, center(bar).y);
  const strip = p.getByTestId('planning-gantt-chain-strip');
  await strip.waitFor({ timeout: 8000 }).catch(() => { throw new Error('流せず: 棒を押しても「工程のつながり」が出ない'); });
  const button = strip.locator('[aria-current="step"]').locator('xpath=ancestor::div[.//button[@aria-label="完了にする"]][1]').getByRole('button', { name: '完了にする' });
  if (!(await button.count())) throw new Error('流せず: 工程のつながりに、押した棒の「完了にする」が見つからない');
  await button.first().click();
}
const completionResponse = (p) => p.waitForResponse((r) => r.request().method() !== 'GET' && /complet/i.test(new URL(r.url()).pathname), { timeout: 20_000 });

/** keyB を keyT の前へドラッグする。断られたか(帯の文言)、PUT placements の番号、棒が元に戻ったかを返す */
async function tryReorder(p, keyB, keyT, pass) { // pass = 棒を放した後に、止めていた返事を通す(完了の後に続けて送る作りなら、通した後に PUT が出る)
  await still(p);
  const bars = await laneBars(p), b = bars.find((x) => x.key === keyB && !x.seg), t = bars.find((x) => x.key === keyT && !x.seg);
  if (!b || !t) return { gone: true };
  await until('前の帯が消える', () => banner(p), (v) => v === null, 15_000).catch(() => {});
  await watchBanner(p);
  const before = await order(p);
  let putAt = null, passedAt = null;
  const put = p.waitForResponse((r) => r.request().method() === 'PUT' && /placements/.test(r.url()), { timeout: pass ? 90_000 : 5000 }).then((r) => { putAt = Date.now(); return r.status(); }, () => null);
  await drag(p, center(b), { x: t.x + 4, y: center(t).y });
  await drop(p);
  let text = null, moved = null;
  if (pass) { await sleep(1500); text = await said(p); moved = (await order(p)) !== before; await pass(); passedAt = Date.now(); }
  const status = await put; // 帯は自動で消えず、前の回の文言が残ることがある。断られたかは、送った書き込みで決める
  await sleep(500);
  text ??= await said(p);
  await sleep(1500);
  return { status, text, restored: (await order(p)) === before, ...(pass ? { heldMoved: moved, putAfter: putAt && Math.round((putAt - passedAt) / 100) / 10 } : {}) };
}
const refused = (r) => r.status !== 200;
const placements = (net) => net.writes.filter((w) => w.method === 'PUT' && /placements/.test(w.path)).length;
const describe = (r) => (r.gone ? '棒が見つからない' : `帯の文言「${r.text ?? 'なし'}」、PUT placements ${r.status ?? '送られず'}${r.putAfter != null ? `(返事を通して ${r.putAfter} 秒後)` : ''}、棒は${r.restored ? '元に戻った' : '動いたまま'}`);

/** 通ったときの DB: 並べ替えた棒の個別順位が、先の棒より前か。画面の並び(左から)と、順位のある棒だけの DB の並びも残す */
async function dbSays(p, site, keyB, keyT) {
  const read = async () => {
    const keys = [...new Set((await laneBars(p)).sort((a, c) => a.x - c.x).map((b) => b.key))];
    const rows = new Map((await sql('select "itemKey" as k, "alternateRank"::float8 as rank, "overrideResourceCd" as res from "ProductionScheduleGrindingPlanningBoardOverride" where "csvDashboardId" = $1 and "siteKey" = $2 and "itemKey" = any($3)', [DASH, site, keys])).map((r) => [r.k, r]));
    return { screen: keys.indexOf(keyB) < keys.indexOf(keyT), b: rows.get(keyB)?.rank ?? null, t: rows.get(keyT)?.rank ?? null, ranks: keys.map((k) => rows.get(k)?.rank ?? null) };
  };
  const v = await until('DB の順位', read, (x) => x.b !== null && (x.t === null || x.b < x.t), 10_000).catch(read);
  return `画面では先の棒の${v.screen ? '前' : '後ろ'}。DB の順位は 並べ替えた棒 ${v.b ?? 'なし'}、先の棒 ${v.t ?? 'なし'} → ${v.b !== null && (v.t === null || v.b < v.t) === v.screen ? '一致' : '食い違い'}(画面の左からの DB の順位: ${v.ranks.map((x) => x ?? '-').join(', ')})`;
}

/** 並べ替えて結果を記録し、断られたら2秒おきにやり直して通るまでの秒を測る(t0 から数える) */
async function reorderAndReport(id, ctx, keyB, keyT, t0 = Date.now()) {
  const first = await tryReorder(ctx.p, keyB, keyT);
  note(id, `並べ替え(1回目): ${describe(first)}`);
  obs(id, { kind: 'reorder', ...first });
  let ok = !first.gone && !refused(first);
  if (first.gone) throw new Error('流せず: 並べ替える棒が、完了の後に画面から無くなった');
  if (!ok) {
    let seconds = null;
    while (seconds === null && Date.now() - t0 < 60_000) { await sleep(2000); const r = await tryReorder(ctx.p, keyB, keyT); if (!r.gone && !refused(r)) seconds = Math.round((Date.now() - t0) / 100) / 10; }
    note(id, seconds === null ? '2秒おきにやり直しても、60秒たっても断られ続けた' : `断られた後、2秒おきにやり直して通るまで ${seconds} 秒(完了を押した後から数えて)`);
    obs(id, { kind: 'retry', seconds });
    ok = seconds !== null;
  }
  if (ok) note(id, `通った後: ${await dbSays(ctx.p, ctx.site, keyB, keyT)}`);
  softExpect(!refused(first), `棒を完了にした直後の並べ替えが断られた: ${describe(first)}`);
  note(id, `この間に送った書き込み: ${[...new Set(ctx.net.writes.map((w) => `${w.method} ${w.path}`))].join(' / ')}`);
}

// ================= D1 =================
await S('D1', '別の部品の棒を完了 → 1秒後に、同じ機械の別の棒を並べ替え', async (id) => {
  const ctx = await prepare(id), bars = await loose(ctx);
  const a = bars.find((x, i) => i > 0 && bars.filter((y) => partOf(y.label) === partOf(x.label)).length === 1) ?? bars[1];
  const b = bars.find((x) => x !== a && partOf(x.label) !== partOf(a?.label ?? '') && x !== bars[0]);
  expect(a && b && bars.length >= 4, `流せず: 完了にする棒と、並べ替える棒(別の部品)が見つからない(動かせる棒 ${bars.length} 本)`);
  const target = bars.find((x) => x !== a && x !== b);
  const done = completionResponse(ctx.p); done.catch(() => {});
  await complete(ctx.p, a);
  const resp = await done;
  const t0 = Date.now();
  note(id, `完了の要求: ${resp.request().method()} ${mask(resp.url())} → ${resp.status()}`);
  await sleep(1000);
  await reorderAndReport(id, ctx, b.key, target.key, t0);
});

// ================= D2 =================
await S('D2', '1台ずつに分けた片を完了 → 1秒後に、同じ部品の隣の片を並べ替え', async (id) => {
  const ctx = await prepare(id), bars = await loose(ctx);
  const group = bars.map((x) => partOf(x.label)).find((g, k, all) => all.indexOf(g) !== k);
  expect(group, `流せず: 同じ部品の片が2つ以上並んでいる棒が機械 ${LANE} に見えない(動かせる棒 ${bars.length} 本)`);
  const [a, b] = bars.filter((x) => partOf(x.label) === group);
  const target = bars.find((x) => x !== a && x !== b);
  expect(target, '流せず: 並べ替えの先にする棒が無い');
  const done = completionResponse(ctx.p); done.catch(() => {});
  await complete(ctx.p, a);
  const resp = await done;
  const t0 = Date.now();
  note(id, `完了の要求: ${resp.request().method()} ${mask(resp.url())} → ${resp.status()}`);
  await sleep(1000);
  await reorderAndReport(id, ctx, b.key, target.key, t0);
});

// ================= D3・D4 =================
// 完了の返事を台本で止めておき、来る前に並べ替える。放してから1.5秒後の画面(文言、棒が動いたままか、処理中の印)を見て、返事を通す。
for (const [no, same, title] of [['D3', false, '別の部品の棒'], ['D4', true, '同じ部品の隣の片']]) await S(no, `完了の返事が来る前に、${title}を並べ替え`, async (id) => {
  const ctx = await prepare(id), bars = await loose(ctx);
  const count = (x) => bars.filter((y) => partOf(y.label) === partOf(x.label)).length;
  const a = bars.find((x, k) => (same ? count(x) >= 2 : k > 0 && count(x) === 1));
  const b = bars.find((x) => x !== a && (same ? partOf(x.label) === partOf(a?.label ?? '') : partOf(x.label) !== partOf(a?.label ?? '') && x !== bars[0]));
  expect(a && b && bars.length >= 4, `流せず: 完了にする棒と、並べ替える棒が見つからない(動かせる棒 ${bars.length} 本)`);
  const target = bars.find((x) => x !== a && x !== b);
  let release; const hold = new Promise((r) => { release = r; });
  let held = null;
  await ctx.p.route((u) => u.pathname.includes('/api/') && /complet/i.test(u.pathname), async (route) => {
    if (route.request().method() === 'GET') return route.continue();
    held = `${route.request().method()} ${mask(route.request().url())}`;
    const response = await route.fetch();
    await hold;
    await route.fulfill({ response });
  });
  try {
    await complete(ctx.p, a);
    await until('止めた完了の要求', async () => held, Boolean, 8000).catch(() => { throw new Error(`流せず: 完了の要求が見つからない(送った書き込み: ${ctx.net.writes.map((w) => `${w.method} ${w.path}`).join(' / ') || 'なし'})`); });
    const busy = await ctx.p.evaluate((key) => { const e = document.querySelector(`[data-gantt-bar-item="${CSS.escape(key)}"]`); return { cursor: e && getComputedStyle(e).cursor, busy: Boolean(e?.closest('[aria-busy="true"]')) || document.querySelectorAll('[aria-busy="true"]').length, disabled: e?.getAttribute('aria-disabled') }; }, b.key);
    note(id, `返事を止めた要求: ${held}。返事を待つ間の、並べ替える棒の印 ${J(busy)}`);
    const sent = placements(ctx.net);
    const first = await tryReorder(ctx.p, b.key, target.key, async () => { await shot(ctx.dev, id, 'held'); release(); });
    note(id, `並べ替え(placements)を送った回数: ${placements(ctx.net) - sent}`);
    note(id, `放した後: ${first.heldMoved ? '棒は動いたまま' : '棒は動いていない'} → 返事を通した後: ${describe(first)}`);
    obs(id, { kind: 'reorder-before-response', ...first });
    if (first.gone) throw new Error('流せず: 並べ替える棒が画面から無くなった');
    if (refused(first)) {
      const t0 = Date.now(); let seconds = null;
      while (seconds === null && Date.now() - t0 < 60_000) { await sleep(2000); const r = await tryReorder(ctx.p, b.key, target.key); if (!r.gone && !refused(r)) seconds = Math.round((Date.now() - t0) / 100) / 10; }
      note(id, seconds === null ? '返事を通した後、60秒たっても断られ続けた' : `返事を通した後、やり直して通るまで ${seconds} 秒`);
    } else note(id, `通った後: ${await dbSays(ctx.p, ctx.site, b.key, target.key)}`);
    await shot(ctx.dev, id, 'end');
    softExpect(first.heldMoved, '返事を待つ間、放した棒が動いて見えない');
    softExpect(placements(ctx.net) - sent === 1 || refused(first), `並べ替えを1回だけ送るはずが ${placements(ctx.net) - sent} 回`);
    softExpect(!refused(first) && !first.restored, `完了の返事が来る前の並べ替えが断られたか、残らなかった: ${describe(first)}`);
    note(id, `この間に送った書き込み: ${[...new Set(ctx.net.writes.map((w) => `${w.method} ${w.path}`))].join(' / ')}`);
  } finally { release(); }
});

// ================= D5 =================
// 製番の納期日の保存の返事を止めておき、同じ製番の別の棒を並べ替える。
await S('D5', '納期の保存の返事が来る前に、同じ製番の棒を並べ替え', async (id) => {
  const ctx = await prepare(id), { p } = ctx, bars = await loose(ctx);
  const keys = bars.map((x) => x.key), seiban = new Map((await sql(`select 'piece:' || p.id as k, s.fseiban as f from "ProductionScheduleSessakuPiece" p join "ProductionScheduleSessakuPieceSet" s on s.id = p."pieceSetId" where 'piece:' || p.id = any($1)`, [keys])).map((x) => [x.k, x.f]));
  for (const k of keys) if (/^row:/.test(k)) seiban.set(k, dec(k)[0]);
  const a = bars.find((x, i) => i > 0 && seiban.get(x.key) && bars.some((y, j) => j > 0 && y !== x && seiban.get(y.key) === seiban.get(x.key)));
  const b = a && bars.find((y, j) => j > 0 && y !== a && seiban.get(y.key) === seiban.get(a.key)), target = bars.find((x) => x !== a && x !== b);
  expect(a && b && target, `流せず: 同じ製番の棒が2本見つからない(動かせる棒 ${bars.length} 本)`);
  let release, held = null; const hold = new Promise((r) => { release = r; });
  await p.route((u) => /\/grinding-planning-board\/(overrides|seiban\/[^/]+\/due-scope)$/.test(u.pathname), async (route) => {
    if (route.request().method() === 'GET') return route.continue();
    held = `${route.request().method()} ${mask(route.request().url())}`;
    const response = await route.fetch(); await hold; await route.fulfill({ response });
  });
  try {
    // 「製番」の窓 → その製番の行 → 納期詳細 → 納期日 → 日付(今と違う日)
    await p.getByRole('button', { name: '製番登録ペインを開く' }).first().click();
    const li = p.getByRole('dialog').locator(`ol[aria-label="登録製番"] > li[data-group="${CSS_(seiban.get(a.key))}"]`);
    await li.waitFor({ timeout: 30_000 }).catch(() => { throw new Error('流せず: 登録欄にその製番が無い'); });
    // 行の余白を押しても製番は選ばれない。製番の文字を押すと選ばれるが、チェックも入れ替わるので2回押して戻す
    const f5 = seiban.get(a.key), name = li.getByText(f5, { exact: true }).first();
    await name.click(); await sleep(400); await name.click(); await sleep(400);
    const detail = p.getByRole('button', { name: /の納期詳細を開く$/ });
    await until('選ばれた製番', () => detail.first().getAttribute('aria-label'), (l) => l?.includes(f5), 8000).catch(() => { throw new Error('流せず: 納期詳細が、動かす棒の製番にならない'); });
    await detail.first().click();
    const due = p.getByRole('button', { name: /^納期日:/ }), day = /28日?$|-28/.test(await due.innerText()) ? 27 : 28;
    await due.click();
    await p.getByRole('dialog', { name: '納期日' }).getByRole('button', { name: new RegExp(`^\\d+月${day}日$`) }).click();
    await until('止めた納期の保存', async () => held, Boolean, 8000).catch(() => { throw new Error(`流せず: 納期の保存が見つからない(送った書き込み: ${ctx.net.writes.map((w) => `${w.method} ${w.path}`).join(' / ') || 'なし'})`); });
    // 窓を閉じる。幕が残ると、棒の代わりに幕を引いてしまう
    await p.getByRole('button', { name: '閉じる', exact: true }).first().click({ timeout: 5000 }).catch(() => {});
    await p.getByRole('button', { name: '製番登録ペインを閉じる' }).first().click({ timeout: 2000 }).catch(() => {});
    await until('窓の幕が消える', () => p.locator('[role=presentation].fixed').count(), (n) => n === 0, 10_000);
    await still(p);
    const at = center((await laneBars(p)).find((x) => x.key === b.key && !x.seg));
    expect(await p.evaluate(([x, y, k]) => document.elementFromPoint(x, y)?.closest('[data-gantt-bar-item]')?.getAttribute('data-gantt-bar-item') === k, [at.x, at.y, b.key]), '流せず: 動かす棒の上に別の物が重なっている');
    const sent = placements(ctx.net);
    const first = await tryReorder(p, b.key, target.key, async () => { await shot(ctx.dev, id, 'held'); release(); });
    if (first.gone) throw new Error('流せず: 並べ替える棒が画面から無くなった');
    note(id, `返事を止めた要求: ${held}。放した後: ${first.heldMoved ? '棒は動いたまま' : '棒は動いていない'} → 返事を通した後: ${describe(first)}。送った回数 ${placements(ctx.net) - sent}`);
    if (!refused(first)) note(id, `通った後: ${await dbSays(p, ctx.site, b.key, target.key)}`);
    await shot(ctx.dev, id, 'end');
    softExpect(first.heldMoved, '返事を待つ間、放した棒が動いて見えない');
    softExpect(!refused(first) && !first.restored, `納期の保存の返事が来る前の並べ替えが断られたか、残らなかった: ${describe(first)}`);
  } finally { release(); }
});

// ================= D6 =================
await S('D6', '同じ棒を、返事を待たずに続けて3回並べ替え', async (id) => {
  const ctx = await prepare(id), { p } = ctx, bars = await loose(ctx);
  expect(bars.length >= 5, `流せず: 動かせる棒が5本無い(${bars.length} 本)`);
  const b = bars[4], sent = placements(ctx.net);
  let target;
  for (const k of [3, 2, 1]) { // 1本ずつ前へ
    target = bars[k];
    const now = await laneBars(p), from = now.find((x) => x.key === b.key && !x.seg), to = now.find((x) => x.key === target.key && !x.seg);
    if (!from || !to) throw new Error('流せず: 動かす棒が画面から無くなった');
    await drag(p, center(from), { x: to.x + 4, y: center(to).y }); await drop(p); await sleep(300);
  }
  await quiet(ctx.net); await still(p);
  const keys = (await laneBars(p)).sort((x, y) => x.x - y.x).map((x) => x.key);
  note(id, `並べ替え(placements)を送った回数: ${placements(ctx.net) - sent}。${await dbSays(p, ctx.site, b.key, target.key)}`);
  await shot(ctx.dev, id, 'end');
  softExpect(keys.indexOf(b.key) < keys.indexOf(target.key), '3回目に放した場所に残っていない');
});

// ================= D7・D8 =================
/** 完了の返事を止めたまま、別の部品の棒を並べ替えて「待っている」形を作る。end(true) で返事を通し、end(false) で通信の失敗にする */
async function waiting(id, ctx, used = new Set()) {
  const { p } = ctx, every = await loose(ctx), bars = every.filter((x) => !used.has(x.key)), count = (x) => every.filter((y) => partOf(y.label) === partOf(x.label)).length;
  const a = bars.find((x, k) => k > 0 && count(x) === 1) ?? bars[1], b = bars.slice().reverse().find((x) => x !== a && partOf(x.label) !== partOf(a?.label ?? '')), target = every.find((x) => x !== a && x !== b); // 置く先の棒は、ほかの台と同じでもよい
  expect(a && b && target, `流せず: 完了にする棒と、並べ替える棒が見つからない(まだ使っていない棒 ${bars.length} 本)`);
  used.add(a.key); used.add(b.key);
  let end, held = false; const hold = new Promise((r) => { end = r; });
  await p.route((u) => u.pathname.includes('/api/') && /complet/i.test(u.pathname), async (route) => {
    if (route.request().method() === 'GET') return route.continue();
    const response = await route.fetch(); held = true;
    if (await hold) await route.fulfill({ response }); else await route.abort('connectionreset');
  });
  await complete(p, a); await until('止めた完了の要求', async () => held, Boolean, 8000);
  const sent = placements(ctx.net);
  await still(p); await watchBanner(p);
  const now = await laneBars(p), from = now.find((x) => x.key === b.key && !x.seg), to = now.find((x) => x.key === target.key && !x.seg), before = await order(p);
  await drag(p, center(from), { x: to.x + 4, y: center(to).y }); await drop(p); await sleep(1500);
  note(id, `放した後: ${(await order(p)) !== before ? '棒は動いたまま' : '棒は動いていない'}、並べ替えを送った回数 ${placements(ctx.net) - sent}`);
  return { a, b, target, sent, end };
}
/** 画面の左から並べた、個別順位のある棒の順位が、小さい順になっているか */
async function dbOrder(ctx) {
  const keys = [...new Set((await laneBars(ctx.p)).sort((a, c) => a.x - c.x).map((b) => b.key))], rows = new Map((await sql('select "itemKey" as k, "alternateRank"::float8 as rank from "ProductionScheduleGrindingPlanningBoardOverride" where "csvDashboardId" = $1 and "siteKey" = $2 and "itemKey" = any($3)', [DASH, ctx.site, keys])).map((r) => [r.k, r.rank]));
  const ranks = keys.map((k) => rows.get(k)).filter((x) => x != null); return ranks.length > 0 && ranks.every((x, i) => i === 0 || ranks[i - 1] <= x);
}
const nextOf = async (p, key, skip) => { const ks = (await laneBars(p)).sort((x, y) => x.x - y.x).map((x) => x.key).filter((k, i, all) => k !== skip && all.indexOf(k) === i); return ks[ks.indexOf(key) + 1] ?? null; };
const rankOf = async (site, key) => (await sql('select "alternateRank"::float8 as r from "ProductionScheduleGrindingPlanningBoardOverride" where "csvDashboardId" = $1 and "siteKey" = $2 and "itemKey" = $3', [DASH, site, key]))[0]?.r ?? null;
const alerts = (p) => p.locator('[role=alert],[role=status]').allInnerTexts().then((t) => t.map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' / ') || 'なし');
const statuses = (net, from) => net.writes.filter((w) => w.method === 'PUT' && /placements/.test(w.path)).slice(from).map((w) => w.status ?? '返事なし').join(', ') || '送っていない';
/** sec 秒のあいだ、知らせの文と棒の位置が変わるたびに控える(すぐ消える知らせも拾う) */
async function timeline(p, key, sec, stop) {
  const t0 = Date.now(), log = []; let last;
  while (Date.now() - t0 < sec * 1000) { const v = `「${await alerts(p)}」${await place(p, key)}番目`; if (v !== last) log.push(`${((Date.now() - t0) / 1000).toFixed(1)}秒 ${v}`); last = v; if (stop?.(v)) break; await sleep(250); }
  return log;
}
const place = async (p, key) => (await laneBars(p)).sort((x, y) => x.x - y.x).map((x) => x.key).filter((k, i, all) => all.indexOf(k) === i).indexOf(key);

const STUCK = LOCAL ? /圏外|保留/ : /最新状態を取得できませんでした/; // 「保存できませんでした」は、人が ✕ で消すまで残る別の知らせ
await S('D7', '待っている間に、別の端末が同じ棒を動かす', async (id) => {
  const key = keyOf(DEV);
  const second = await openTerminal({ name: 'mac2', clientKey: key, port: 4517, profileDir: `/tmp/profile-mac2-${Date.now()}`, path: BOARD });
  try {
    const other = await prepare(id, async () => ({ key, get page() { return second.page; } }));
    const ctx = await prepare(id), w = await waiting(id, ctx);
    // 別の端末: 同じ棒を、違う場所(右から2番目の棒の前)へ
    const bars = (await loose({ p: other.p, site: other.site })).filter((x) => x.key !== w.b.key), to = bars.at(-2);
    const theirs = await tryReorder(other.p, w.b.key, to.key);
    if (theirs.gone || refused(theirs)) { w.end(true); throw new Error(`流せず: 別の端末の並べ替えが通らない(${describe(theirs)})`); }
    const rank = await rankOf(ctx.site, w.b.key), spot = await place(other.p, w.b.key), spotNext = await nextOf(other.p, w.b.key, w.a.key);
    await shot(ctx.dev, id, 'held'); w.end(true);
    const log = await timeline(ctx.p, w.b.key, 60); note(id, `返事を通した後の画面: ${log.join(' → ')}`);
    const said7 = log.join(' '), after = await rankOf(ctx.site, w.b.key), mine = await place(ctx.p, w.b.key);
    note(id, `返事を通した後: 並べ替えを送った回数 ${placements(ctx.net) - w.sent}、返事の番号 ${statuses(ctx.net, w.sent)}、棒の位置 この端末 ${mine} 番目・別の端末 ${spot} 番目、DB の順位 ${after === rank ? '別の端末のまま' : '変わった'}`);
    await shot(ctx.dev, id, 'end');
    const same7 = await dbOrder(ctx);
    note(id, `最後の画面と DB: ${same7 ? '一致' : '違う'}`); softExpect(same7, '画面と DB の並びが違う');
    if (LOCAL) return; // ローカル運用は、送信待ちに入れて後から送る。どちらの順番が残ったかは記録だけ
    softExpect(statuses(ctx.net, w.sent) === '409', `サーバーが 409 で1回だけ断る形でない(${statuses(ctx.net, w.sent)})`);
    softExpect(/ほかの変更と重なったため保存しませんでした/.test(said7), '重なった知らせが出ない');
    softExpect(after === rank, 'DB の順位が別の端末の物でなくなった');
    const mineNext = await nextOf(ctx.p, w.b.key, w.a.key);
    note(id, `次に並ぶ棒: ${mineNext === spotNext ? '別の端末と同じ' : '違う'}`);
    softExpect(mineNext === spotNext, '棒が別の端末の動かした場所に見えない');
  } finally { await second.close().catch(() => {}); }
});

await S('D8', '待っている間に通信が切れる(通常の端末)', async (id) => {
  const ctx = await prepare(id), w = await waiting(id, ctx), was = await rankOf(ctx.site, w.b.key);
  ctx.dev.setLink('refuse'); w.end(false); await sleep(15_000);
  note(id, `切れている間: 文言「${await alerts(ctx.p)}」、棒の位置 ${await place(ctx.p, w.b.key)} 番目(放す前の目標は ${await place(ctx.p, w.target.key)} 番目の前)、送ろうとした回数 ${placements(ctx.net) - w.sent}`);
  await shot(ctx.dev, id, 'cut');
  const cut = placements(ctx.net);
  ctx.dev.setLink('ok');
  const t1 = Date.now(), solved = (v) => !STUCK.test(v);
  note(id, `戻った後の画面: ${(await timeline(ctx.p, w.b.key, 330, solved)).join(' → ')}`); // 解けなければ、5分おきの読み直しをまたぐ
  const free = solved(await alerts(ctx.p));
  note(id, free ? `何もしないで解けるまで ${((Date.now() - t1) / 1000).toFixed(1)} 秒` : '何もしないと5分半たっても「最新状態を取得できませんでした」が消えない');
  await sleep(5000);
  const back = placements(ctx.net) - cut, now = await rankOf(ctx.site, w.b.key);
  note(id, `戻って待った後: 文言「${await alerts(ctx.p)}」、送った回数 ${back}(この場面の返事の番号 ${statuses(ctx.net, w.sent)})、DB の順位 ${now === was ? '前のまま' : '変わった'}`);
  note(id, `画面と DB: ${await dbSays(ctx.p, ctx.site, w.b.key, w.target.key)}`);
  softExpect(await dbOrder(ctx), '画面と DB の並びが違う');
  if (LOCAL) softExpect(back === 1, `切れている間の並べ替えが、戻った後に1回だけ送られるはずが ${back} 回`);
  else softExpect(back === 0, `通信が戻った後、並べ替えがひとりでに ${back} 回送られた`);
  await shot(ctx.dev, id, 'end');
  if (free) { // 解けた後は並べ替えを受け付けるか
    const more = (await loose(ctx)).filter((x) => x.key !== w.a.key), r8 = await tryReorder(ctx.p, more.at(-1).key, more.at(-3).key);
    note(id, `解けた後の並べ替え: ${describe(r8)}`); softExpect(!r8.gone && !refused(r8), '解けた後の並べ替えを受け付けない');
  }
  // 画面がサーバーと同じになったか(何もしないで / ↻ を押して)は、別に開き直した画面の並びと比べて決める
  const idle = await order(ctx.p), refresh = ctx.p.getByRole('button', { name: '最新状態を取得', exact: true }).first();
  if (await refresh.count()) { await refresh.click({ timeout: 5000 }); note(id, `↻ を押した後の画面: ${(await timeline(ctx.p, w.b.key, 40)).join(' → ')}`); } else note(id, '画面に ↻ は無い');
  const s1 = await order(ctx.p); await shot(ctx.dev, id, 'refreshed'); await ctx.dev.close();
  const again = await prepare(id); // 表示の幅まで同じ手順で合わせてから比べる
  const s2 = await order(again.p), k1 = JSON.parse(s1), k2 = JSON.parse(s2);
  note(id, `開き直しとの違い: 棒の数 ${k1.length}→${k2.length}、完了にした棒 前${k1.includes(w.a.key) ? 'あり' : 'なし'}・後${k2.includes(w.a.key) ? 'あり' : 'なし'}、完了の棒を除いた並びは${J(k1.filter((k) => k !== w.a.key)) === J(k2.filter((k) => k !== w.a.key)) ? '同じ' : '違う'}`);
  note(id, `サーバーの並びと同じか: 何もしないで ${idle === s2 ? '同じ' : '違う'}、↻ の後 ${s1 === s2 ? '同じ' : '違う'}`);
  softExpect(s2 === s1, '通信が戻って ↻ を押した後も、画面の並びが開き直した(サーバーの)並びと違う');
});

// ================= D9(名前を付けたときだけ流す) =================
// 8台で D8 と同じ「止まった状態」を作り、同時に通信を戻す。台数は N=8
if (process.argv.includes('D9')) await S('D9', '何台も同時に止まった後、一斉に戻る', async (id) => {
  const N = Number((process.argv.find((a) => /^N=\d+$/.test(a)) ?? 'N=8').slice(2)), key = keyOf(DEV), used = new Set(), all = [];
  try {
    for (let i = 0; i < N; i += 4) await Promise.all(Array.from({ length: Math.min(4, N - i) }, async (_, k) => { // 4台ずつ開く
      const n = i + k, term = await openTerminal({ name: `mac${n}`, clientKey: key, port: 4520 + n, profileDir: `/tmp/profile-many-${n}-${Date.now()}`, path: BOARD });
      const c = { n, term, bad: [], done: null }; all.push(c);
      term.page.on('response', (r) => { if (r.status() >= 500) c.bad.push(`${r.status()} ${mask(r.url())}`); });
      c.ctx = await prepare(id, async () => ({ key, get page() { return term.page; } }));
    }));
    for (const c of all) c.w = await waiting(id, c.ctx, used);
    for (const c of all) c.term.setLink('refuse');
    for (const c of all) c.w.end(false);
    await sleep(20_000);
    const stuck = await Promise.all(all.map((c) => alerts(c.term.page)));
    note(id, `止まった画面: ${stuck.filter((t) => /できませんでした/.test(t)).length}/${N} 台`);
    for (const c of all) c.cut = placements(c.ctx.net);
    for (const c of all) c.bad.length = 0; // 切れている間の失敗は数えない
    const t0 = Date.now(); console.log(`     戻した時刻 ${new Date(t0).toISOString()}`);
    for (const c of all) c.term.setLink('ok');
    await Promise.all(all.map(async (c) => { while (Date.now() - t0 < 330_000) { if (!STUCK.test(await alerts(c.term.page))) { c.done = (Date.now() - t0) / 1000; return; } await sleep(250); } }));
    const back = all.map((c) => c.done).filter((x) => x !== null).sort((x, y) => x - y);
    console.log(`     戻り終えた時刻 ${new Date().toISOString()}`);
    note(id, `何も押さずに戻った ${back.length}/${N} 台。いちばん早い ${back[0]?.toFixed(1) ?? '-'} 秒、いちばん遅い ${back.at(-1)?.toFixed(1) ?? '-'} 秒(全部: ${back.map((x) => x.toFixed(1)).join(' ')})`);
    await sleep(15_000);
    const sent = all.map((c) => placements(c.ctx.net) - c.cut), bad = all.flatMap((c) => c.bad), orders = await Promise.all(all.map((c) => order(c.term.page)));
    note(id, `ひとりでに送った並べ替え ${sent.reduce((x, y) => x + y, 0)} 回、5xx ${bad.length} 件 ${[...new Set(bad)].slice(0, 4).join(' / ')}、画面の並びの種類 ${new Set(orders).size}(1なら全部同じ)`);
    note(id, `画面と DB(1台目): ${await dbSays(all[0].term.page, all[0].ctx.site, all[0].w.b.key, all[0].w.target.key)}`);
    await all[0].term.page.screenshot({ path: `${process.env.OUT_DIR ?? '/out'}/${id}-end.png` });
    softExpect(back.length === N, '何も押さずに戻らない画面がある');
    softExpect(sent.every((x) => x === 0), '切れていた間の操作がひとりでに送られた');
    softExpect(!bad.length, 'サーバーが 5xx を返した');
    softExpect(new Set(orders).size === 1, '画面の並びがそろわない');
  } finally { for (const c of all) { c.w?.end(false); await c.term.close().catch(() => {}); } }
});

await closeAll();
finish('reorder-after-complete');
