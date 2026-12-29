// 一覧が返る前に、工程を2秒おきに7回替えて止める(奇数。偶数だと最後が最初の工程に戻り、切り替わらなくても通ってしまう)。最後に選んだ工程の列が出るまでの秒と、一覧の要求の始まり・終わり・打ち切りを出す。合否は「最後の工程が6分以内に出て、5秒後もそのままか」だけ。DB には書かない。
// 使い方: site.sh run category-switch-rapid.mjs [DEV=sendai01] [TIMES=7] [EVERY=2]
import { BOARD, closeAll, finish, openDevice, step, until } from './lib.mjs';
const arg = (k, d) => (process.argv.find((a) => a.startsWith(k + '=')) ?? `${k}=${d}`).slice(k.length + 1), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DEV = arg('DEV', 'sendai01'), TIMES = Number(arg('TIMES', 7)), EVERY = Number(arg('EVERY', 2)) * 1000;
const view = (p) => p.evaluate(() => ({ l: [...document.querySelectorAll('[data-gantt-lane]')].map((x) => x.getAttribute('data-resource-code')).sort().join(','), n: document.querySelectorAll('[data-gantt-bar-item]').length }));
if (TIMES % 2 !== 1) throw new Error('TIMES は奇数にしてください');
await step(`${DEV} 工程を ${EVERY / 1000} 秒おきに ${TIMES} 回替えて止める`, async () => {
  const dev = await openDevice(DEV, BOARD), p = dev.page, reqs = [], by = new Map();
  p.on('request', (r) => { const u = r.url(); if (!/\/grinding-planning-board(\?|\/changes(\?|$))/.test(u)) return; const q = { at: Date.now(), what: `${r.method()} ${u.includes('/changes') ? '/changes' : '一覧'} ${new URL(u).searchParams.get('category') ?? ''}`, end: null, how: null }; reqs.push(q); by.set(r, q); });
  p.on('requestfinished', (r) => { const q = by.get(r); if (q) { q.end = Date.now(); q.how = '返った'; } }); p.on('requestfailed', (r) => { const q = by.get(r); if (q) { q.end = Date.now(); q.how = r.failure()?.errorText; } });
  await until('最初の棒', async () => (await view(p)).n, (n) => n > 0, 180_000);
  const b = p.locator('button[aria-label="工程"]'), now = async () => (await b.innerText()).replace('▾', '').trim(), other = (c) => (c === '切削' ? '研削' : '切削'), firstLanes = (await view(p)).l, first = await now();
  await until('最初の読み込みの終わり', async () => reqs.every((q) => q.end) && Date.now() - Math.max(...reqs.map((q) => q.end)) > 2500, Boolean, 180_000).catch(() => {});
  const t0 = Date.now(); let last = first; const at = [];
  for (let k = 0; k < TIMES; k++) { while (Date.now() - t0 < k * EVERY) await sleep(20); last = other(last); await b.click(); await p.locator('button[aria-pressed]').filter({ hasText: new RegExp(`^${last}$`) }).last().click(); at.push(`${((Date.now() - t0) / 1000).toFixed(1)}秒 ${last}`); }
  const stop = Date.now(), good = (v) => v.n > 0 && v.l && (last === first ? v.l === firstLanes : v.l !== firstLanes);
  console.log(`     始まり ${new Date(t0).toISOString()}。替えた時刻: ${at.join(' / ')}`);
  const ok = await until('最後の工程の列', () => view(p), good, 360_000).then(() => true, () => false), sec = (Date.now() - stop) / 1000; await sleep(5000); const kept = good(await view(p)); // 前の工程の遅れた返事で上書きされないか
  const mine = reqs.filter((q) => q.at >= t0 - 50), cut = mine.filter((q) => q.how && q.how !== '返った');
  console.log(`     最後に「${last}」を選んでから列が出るまで ${ok ? `${sec.toFixed(1)} 秒` : '6分たっても出ない'}(表示中の工程 ${await now()})`);
  console.log(`     一覧の要求 ${mine.length} 本、うち /changes ${mine.filter((q) => /changes/.test(q.what)).length} 本、画面が打ち切った物 ${cut.length} 本`);
  for (const q of mine) console.log(`       ${((q.at - t0) / 1000).toFixed(1)}秒 ${q.what} → ${q.end ? `${((q.end - q.at) / 1000).toFixed(1)}秒で ${q.how}` : 'まだ返らない'}`);
  let peak = 0; for (const q of mine) peak = Math.max(peak, mine.filter((z) => z.at <= q.at && (z.end ?? Infinity) > q.at).length); console.log(`     画面から見た、同時に動いていた一覧の要求: 最大 ${peak} 本`);
  if (!ok) throw new Error('最後に選んだ工程の列が出ない');
  if (!kept) throw new Error('最後に選んだ工程の列が出た後、別の列に変わった');
});
await closeAll(); finish('category-switch-rapid');
