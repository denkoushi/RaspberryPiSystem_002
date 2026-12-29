// 工程を切り替えた先の一覧(/changes)をわざと失敗させ、画面が自分でやり直すかを見る。DB には書かない。
//   R1 = 切削の /changes を最初の2回だけ失敗させ、触らずに待つ → 1回目の失敗の約5秒後、2回目の約10秒後に自分で送り直し、切削の列が出る。同時に2本出ない
//   R2 = 1回目の失敗の直後に研削へ戻す → その後60秒、切削の /changes が出ない。研削の列のまま
import { BOARD, closeAll, finish, openDevice, until, waitLocalReady } from './lib.mjs';
import { S, note, shot, softExpect } from './review-lib.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), DEV = (process.argv.find((a) => a.startsWith('DEV=')) ?? 'DEV=sendai01').slice(4);
const view = (p) => p.evaluate(() => ({ l: [...document.querySelectorAll('[data-gantt-lane]')].map((x) => x.getAttribute('data-resource-code')).sort().join(','), n: document.querySelectorAll('[data-gantt-bar-item]').length }));
async function open(fails) {
  const dev = await openDevice(DEV, BOARD), p = dev.page, reqs = [], by = new Map(), busy = new Set(); let left = fails, last = Date.now();
  p.on('request', (r) => { if (!/\/grinding-planning-board/.test(r.url())) return; busy.add(r); last = Date.now(); if (/\/changes(\?|$)/.test(r.url())) { const q = { at: Date.now(), cat: new URL(r.url()).searchParams.get('category'), end: null, how: null }; reqs.push(q); by.set(r, q); } });
  for (const [ev, how] of [['requestfinished', '返った'], ['requestfailed', '失敗']]) p.on(ev, (r) => { if (busy.delete(r)) last = Date.now(); const q = by.get(r); if (q) { q.end = Date.now(); q.how = how; } });
  await p.route((u) => /\/grinding-planning-board\/changes$/.test(u.pathname) && u.searchParams.get('category') === 'cutting', (route) => (left > 0 ? (left--, route.abort('connectionreset')) : route.continue()));
  if (DEV === 'sendai01') await waitLocalReady(dev);
  await until('最初の棒', async () => (await view(p)).n, (n) => n > 0, 120_000);
  await until('読み終わり', async () => busy.size === 0 && Date.now() - last > 4000, Boolean, 120_000);
  const b = p.locator('button[aria-label="工程"]'), pick = async (label) => { await b.click(); await p.locator('button[aria-pressed]').filter({ hasText: new RegExp(`^${label}$`) }).last().click(); };
  return { dev, p, reqs, pick, first: (await view(p)).l };
}
const list = (reqs, t0) => reqs.filter((q) => q.at >= t0).map((q) => `${((q.at - t0) / 1000).toFixed(1)}秒 ${q.cat === 'cutting' ? '切削' : '研削'} ${q.end ? `${((q.end - q.at) / 1000).toFixed(1)}秒で${q.how}` : '返事待ち'}`).join(' / ') || 'なし';
await S('R1', '切り替えた先の一覧が2回失敗しても、自分でやり直して出る', async (id) => {
  const c = await open(2), t0 = Date.now(); await c.pick('切削');
  const ok = await until('切削の列', () => view(c.p), (v) => v.n > 0 && v.l !== c.first, 120_000).then(() => true, () => false), sec = (Date.now() - t0) / 1000; await sleep(3000);
  const cut = c.reqs.filter((q) => q.at >= t0 && q.cat === 'cutting'), gap = (i) => (cut[i + 1] ? (cut[i + 1].at - cut[i].end) / 1000 : null);
  note(id, `/changes: ${list(c.reqs, t0)}`);
  note(id, `1回目の失敗から次まで ${gap(0)?.toFixed(1) ?? '送られない'} 秒、2回目の失敗から次まで ${gap(1)?.toFixed(1) ?? '送られない'} 秒。切削の列が出るまで ${ok ? `${sec.toFixed(1)} 秒` : '2分たっても出ない'}`);
  const twice = c.reqs.some((q, i) => c.reqs.some((z, j) => j < i && z.at <= q.at && (z.end ?? Infinity) > q.at + 50)); note(id, `同時に2本出たか: ${twice ? '出た' : '出ない'}`); await shot(c.dev, id, 'end');
  softExpect(ok, '切削の列が出ない'); softExpect(gap(0) >= 4 && gap(0) <= 8, '1回目の失敗の約5秒後にやり直していない'); softExpect(gap(1) >= 8.5 && gap(1) <= 14, '2回目の失敗の約10秒後にやり直していない'); softExpect(!twice, '/changes が同時に2本出た');
});
await S('R2', '失敗の直後に元の工程へ戻したら、やり直しが止まる', async (id) => {
  const c = await open(1), t0 = Date.now(); await c.pick('切削');
  await until('1回目の失敗', async () => c.reqs.some((q) => q.at >= t0 && q.how === '失敗'), Boolean, 30_000); await c.pick('研削'); const t1 = Date.now(); await sleep(62_000);
  const later = c.reqs.filter((q) => q.at > t1 && q.cat === 'cutting').length, v = await view(c.p);
  note(id, `/changes: ${list(c.reqs, t0)}`); note(id, `研削へ戻した後の62秒に出た切削の /changes: ${later} 本。列は${v.l === c.first && v.n > 0 ? '研削のまま' : '研削と違う'}`); await shot(c.dev, id, 'end');
  softExpect(later === 0, '戻した後も切削の /changes が出た'); softExpect(v.l === c.first && v.n > 0, '研削の列が出ていない');
});
await closeAll(); finish('category-switch-retry');
