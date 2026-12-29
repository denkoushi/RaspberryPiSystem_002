// 製番ボードのテスト加工の棒と、上の帯の「戻す」。通常の方式(stonebase01)とローカル運用(sendai01)の両方で見る。
// 使い方: site.sh run planning-board-test-bar.mjs [T1 … T5]。DB に棒が残るので、流し直す前に site.sh up で戻す。
//   T1 = 足す → 完了 → 上の「戻す」 → 棒が残り、未完了に戻る。続けて T2 = もう一度「戻す」 → 追加が取り消され、棒が消える
//   T3 = 足す → 完了 → 間を置かずに「戻す」 → 棒が消えない(通常の方式は、保存中は押せない)
//   T4 = 足す → 完了 → 棒の「未完了に戻す」 → 上の「戻す」 → また完了になる
//   T5 = ふつうの棒を1本並べ替えて「戻す」 → 元の順に戻る
// 落ちたときは、画面の写真と、送った要求の並びを残す。
import { closeAll, finish, openDevice, siteOf, sql, until, waitLocalReady } from './lib.mjs';
import { S, expect, note, shot, softExpect } from './review-lib.mjs';

const DASH = '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01', sleep = (ms) => new Promise((r) => setTimeout(r, ms)), J = JSON.stringify;
const FORMS = [['stonebase01', '通常の方式'], ['sendai01', 'ローカル運用']];

async function open(name) {
  const dev = await openDevice(name), p = dev.page, writes = [];
  let open = 0, last = Date.now();
  const api = (r) => /\/grinding-planning-board/.test(r.url());
  p.on('request', (r) => { if (!api(r)) return; open++; last = Date.now(); if (!/^(GET)$/.test(r.method()) && !/process-chips|target-times|\/changes/.test(r.url())) writes.push({ r, text: `${r.method()} ${new URL(r.url()).pathname.split('/grinding-planning-board')[1].replace(/[0-9a-f-]{36}/g, ':id')}${r.postData() ? ` ${r.postData().replace(/[0-9a-f-]{36}/g, ':id').slice(0, 120)}` : ''}`, status: null }); });
  p.on('response', (r) => { const w = writes.find((x) => x.r === r.request()); if (w) w.status = r.status(); });
  for (const e of ['requestfinished', 'requestfailed']) p.on(e, (r) => { if (api(r)) { open--; last = Date.now(); } });
  if (name === 'sendai01') await waitLocalReady(dev);
  const gantt = p.getByRole('button', { name: 'ガント', exact: true });
  await gantt.waitFor({ timeout: 60_000 });
  if ((await gantt.getAttribute('aria-pressed')) === 'false') await gantt.click();
  await until('棒', () => p.locator('[data-gantt-bar-item]').count(), (n) => n > 5, 120_000);
  const quiet = () => until('読み終わり', async () => open <= 0 && Date.now() - last > 2500, Boolean, 90_000).catch(() => {});
  await quiet();
  return { name, dev, p, writes, quiet, site: await siteOf(dev.key) };
}
const rows = (c) => sql(`select id, "completedAt" is not null as done, "deletedAt" is not null as gone from "ProductionScheduleGrindingPlanningBoardTestBar" where "csvDashboardId" = $1 and "siteKey" = $2`, [DASH, c.site]);
const row = async (c, id) => (await rows(c)).find((r) => r.id === id);
const bar = (c, id) => c.p.locator(`[data-gantt-bar-item="test:${id}"]`);
/** 上の帯の「戻す」。下に出る知らせにも同じ名前のボタンがあるので、画面の上にある物だけ */
async function topUndo(c) {
  for (const b of await c.p.getByRole('button', { name: '↶ 戻す', exact: true }).all()) { const r = await b.boundingBox(); if (r && r.y < 95) return b; }
  throw new Error('流せず: 上の帯に「戻す」が無い');
}
async function add(c) {
  const had = new Set((await rows(c)).map((r) => r.id));
  await c.p.locator('button[aria-label="棒を差し込む"]').first().click();
  const marks = c.p.getByRole('button', { name: 'ここに差し込む' });
  await marks.first().waitFor({ timeout: 10_000 });
  for (const m of await marks.all()) { const r = await m.boundingBox(); if (r && r.x > 300 && r.x < 1700 && r.y > 140 && r.y < 330) { await m.click(); break; } }
  await c.p.getByRole('dialog').getByRole('button', { name: '差し込む', exact: true }).click();
  const made = await until('足した棒', async () => (await rows(c)).find((r) => !had.has(r.id)), Boolean, 40_000);
  await until('画面の棒', () => bar(c, made.id).count(), (n) => n > 0, 30_000);
  await c.quiet();
  return made.id;
}
async function strip(c, id) {
  const s = c.p.getByRole('region', { name: 'テスト加工' });
  if (!(await s.count())) { await bar(c, id).first().click(); await s.waitFor({ timeout: 8000 }); }
  return s;
}
const state = async (c, id) => { const r = await row(c, id); return { 画面: (await bar(c, id).count()) > 0, DB: r ? `${r.gone ? '消えた' : '残る'}・${r.done ? '完了' : '未完了'}` : '無い' }; };
const sent = (c, from) => c.writes.slice(from).map((w) => `${w.text} → ${w.status ?? '返事待ち'}`).join(' ⇒ ') || 'なし';
async function clean(c, id) { const r = await row(c, id); if (r && !r.gone) await (await strip(c, id)).getByRole('button', { name: '消す', exact: true }).click({ timeout: 5000 }).catch(() => {}); await c.quiet(); }
async function report(id, c, bid, from, what) { note(id, `${c.name} ${what}: ${J(bid ? await state(c, bid) : {})}。送った要求: ${sent(c, from)}`); await shot(c.dev, id, `${c.name}-${what.replace(/[^ぁ-んァ-ヶ一-龠0-9A-Za-z]/g, '').slice(0, 14)}`); }

for (const [name, form] of FORMS) {
  await S('T1', `${form} ${name}: 完了の後の「戻す」で棒が残り、もう一度(T2)で追加が取り消される`, async (id) => {
    const c = await open(name), b = await add(c); let from = c.writes.length;
    await (await strip(c, b)).getByRole('button', { name: '完了にする' }).click();
    await until('完了', async () => (await row(c, b)).done, Boolean, 40_000); await c.quiet();
    await report(id, c, b, from, '完了'); from = c.writes.length;
    await (await topUndo(c)).click(); await sleep(1500); await c.quiet();
    await until('未完了に戻る', async () => { const r = await row(c, b); return !r.gone && !r.done; }, Boolean, 20_000).catch(() => {});
    await report(id, c, b, from, '1回目の戻す');
    const r1 = await row(c, b), seen = await bar(c, b).count();
    softExpect(!r1.gone && seen > 0, 'T1: 「戻す」で棒が消えた'); softExpect(!r1.done, 'T1: 未完了に戻らない');
    if (r1.gone) return;
    from = c.writes.length; await (await topUndo(c)).click(); await sleep(1500); await c.quiet();
    await until('消える', async () => (await row(c, b)).gone, Boolean, 20_000).catch(() => {});
    await report(id, c, b, from, '2回目の戻す');
    softExpect((await row(c, b)).gone && (await bar(c, b).count()) === 0, 'T2: もう一度の「戻す」で、追加が取り消されない');
  });
  await S('T3', `${form} ${name}: 完了の直後(間を置かずに)「戻す」`, async (id) => {
    const c = await open(name), b = await add(c), from = c.writes.length, undo = await topUndo(c), s = await strip(c, b);
    await s.getByRole('button', { name: '完了にする' }).click();
    const enabled = await undo.isEnabled(), t0 = Date.now();
    if (enabled) await undo.click({ timeout: 2000 }).catch(() => {});
    note(id, `${name} 完了を押した直後の「戻す」: ${enabled ? '押せた' : '押せない'}`);
    await sleep(2500); await c.quiet();
    await report(id, c, b, from, '直後の戻す');
    const r = await row(c, b);
    softExpect(!r.gone, '棒が消えた'); // 完了のままなら「未完」の表示では隠れるので、残っているかは DB で見る
    if (enabled) softExpect(!r.done, '押せたのに、完了が戻っていない');
    if (name !== 'sendai01') softExpect(!enabled, '通常の方式で、保存中なのに「戻す」が押せた');
    note(id, `落ち着くまで ${((Date.now() - t0) / 1000).toFixed(1)} 秒`); await clean(c, b);
  });
  await S('T4', `${form} ${name}: 棒の「未完了に戻す」の後の「戻す」で、また完了になる`, async (id) => {
    const c = await open(name), b = await add(c); let from = c.writes.length;
    await (await strip(c, b)).getByRole('button', { name: '完了にする' }).click();
    await until('完了', async () => (await row(c, b)).done, Boolean, 40_000); await c.quiet();
    await (await strip(c, b)).getByRole('button', { name: '未完了に戻す' }).click();
    await until('未完了', async () => !(await row(c, b)).done, Boolean, 40_000); await c.quiet();
    await report(id, c, b, from, '完了と未完了'); from = c.writes.length;
    await (await topUndo(c)).click(); await sleep(1500); await c.quiet();
    await until('また完了', async () => (await row(c, b)).done, Boolean, 20_000).catch(() => {});
    await report(id, c, b, from, '戻す');
    const r = await row(c, b); softExpect(!r.gone, '棒が消えた'); softExpect(r.done, 'また完了にならない'); await clean(c, b);
  });
  await S('T5', `${form} ${name}: ふつうの棒の並べ替えの「戻す」`, async (id) => {
    const c = await open(name), { p } = c, from = c.writes.length;
    const cat = p.locator('button[aria-label="工程"]'), shown = async () => (await cat.innerText()).replace('▾', '').trim();
    if ((await shown()) !== '切削') { await cat.click(); await p.locator('button[aria-pressed]').filter({ hasText: /^切削$/ }).last().click(); await sleep(2500); await c.quiet(); }
    await p.getByRole('button', { name: '2日', exact: true }).click().catch(() => {}); await sleep(1500); await c.quiet();
    // 切削の 021(棒が多い列)で、固定されていない棒の右端を、左から2本目の前へ
    const lanes = await p.evaluate(() => [...document.querySelectorAll('[data-gantt-lane]')].map((l) => ({ lane: l.getAttribute('data-resource-code'), bars: [...l.querySelectorAll('[data-gantt-bar-item]')].map((b) => { const r = b.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2; return { key: b.getAttribute('data-gantt-bar-item'), x, y, l: r.x, w: r.width, ok: r.width > 24 && x > 220 && x < 1800 && document.elementFromPoint(x, y)?.closest('[data-gantt-bar-item]') === b }; }).filter((b) => b.ok && !b.key.startsWith('test:')) })));
    const lane = lanes.find((l) => l.lane === '021'); expect(lane, '流せず: 021 の列が無い'); const pinned = new Set((await sql('select "itemKey" as k from "ProductionScheduleGrindingPlanningBoardOverride" where "csvDashboardId" = $1 and "siteKey" = $2 and "orderPinned"', [DASH, c.site])).map((x) => x.k));
    const bars = lane.bars.filter((b) => !pinned.has(b.key)).sort((x, y) => x.x - y.x); expect(bars.length >= 4, `流せず: 動かせる棒が足りない(${bars.length} 本)`);
    const order = () => p.evaluate((code) => [...document.querySelectorAll(`[data-gantt-lane][data-resource-code="${code}"] [data-gantt-bar-item]`)].map((b) => [b.getAttribute('data-gantt-bar-item'), b.getBoundingClientRect().x]).sort((x, y) => x[1] - y[1]).map((x) => x[0]).join('|'), lane.lane);
    const before = await order(), a = bars.at(-2), t = bars[1];
    await p.mouse.move(a.x, a.y); await p.mouse.down(); await p.mouse.move(a.x - 6, a.y, { steps: 3 }); await p.mouse.move(t.l + 4, t.y, { steps: 15 }); await sleep(200); await p.mouse.up(); await p.mouse.move(5, 600);
    await sleep(1500); await c.quiet(); const moved = await order(); expect(moved !== before, `流せず: 並べ替えができない(送った要求: ${sent(c, from)})`);
    await (await topUndo(c)).click(); await sleep(1500); await c.quiet(); const after = await order();
    note(id, `${name} 並びは ${after === before ? '元どおり' : '元と違う'}。送った要求: ${sent(c, from)}`); await shot(c.dev, id, `${name}-after`);
    softExpect(after === before, '「戻す」で元の順に戻らない');
  });
}
await closeAll();
finish('planning-board-test-bar');
