// 端末の中に控えが無いとき・あるとき・版を上げた直後で、開いて最初の棒が出るまでと、切削へ最初に切り替えるまでの秒を比べる。DB には書かない。
// 使い方: site.sh run category-switch-warm.mjs [DEV=stonebase01] [PROF=名前](端末の中身の置き場所。up をまたいで残る) [NEW=1](中身を消して始める) [N=3](閉じて開き直す回数)
//   版を上げた直後を見るときは、同じ番号・同じ PROF のまま up <新しい sha> --keep-data をしてから、NEW を付けずに流す。
import fs from 'node:fs';
import { BOARD, OUT, closeAll, finish, step, until } from './lib.mjs';
import { keyOf, openTerminal } from '../terminals.mjs';
const arg = (k, d) => (process.argv.find((a) => a.startsWith(k + '=')) ?? `${k}=${d}`).slice(k.length + 1);
const DEV = arg('DEV', 'stonebase01'), N = Number(arg('N', 3)), profileDir = `/profiles/warm-${DEV}-${arg('PROF', 'a').replace(/[^a-z0-9]/gi, '')}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), MARK = { 切削: '021', 研削: '581' }, rows = [];
if (arg('NEW', '0') === '1') fs.rmSync(profileDir, { recursive: true, force: true });
const view = (p) => p.evaluate(() => ({ l: [...document.querySelectorAll('[data-gantt-lane]')].map((x) => x.getAttribute('data-resource-code')), n: document.querySelectorAll('[data-gantt-bar-item]').length }));
for (let i = 1; i <= N; i++) await step(`${DEV} ${i}回目`, async () => {
  const t0 = Date.now(), reqs = [], by = new Map();
  const term = await openTerminal({ name: DEV, clientKey: keyOf(DEV), port: 4540, profileDir, path: BOARD }), p = term.page;
  try {
    p.on('request', (r) => { const u = new URL(r.url()), m = u.pathname.match(/\/grinding-planning-board(\/changes)?$/); if (!m) return; const q = { at: Date.now(), what: `${m[1] ? 'changes' : '一覧'} ${u.searchParams.get('category') ?? ''}` }; reqs.push(q); by.set(r, q); });
    for (const [ev, how] of [['requestfinished', 'ok'], ['requestfailed', '失敗']]) p.on(ev, (r) => { const q = by.get(r); if (q) Object.assign(q, { end: Date.now(), how }); });
    const quiet = () => until('要求が静か', async () => reqs.every((q) => q.end) && Date.now() - Math.max(t0, ...reqs.map((q) => q.end ?? 0)) > 8000, Boolean, 180_000);
    const b = p.locator('button[aria-label="工程"]'), now = async () => (await b.innerText()).replace('▾', '').trim();
    const show = (from) => reqs.filter((q) => q.at >= from).map((q) => `${((q.at - from) / 1000).toFixed(1)}〜${q.end ? ((q.end - from) / 1000).toFixed(1) : '?'} ${q.what}${q.how === '失敗' ? ' 失敗' : ''}`).join(' / ');
    const to = async (label) => { const t = Date.now(); await b.click(); await p.locator('button[aria-pressed]').filter({ hasText: new RegExp(`^${label}$`) }).last().click(); await until(`${label}の盤面`, () => view(p), (v) => v.n > 0 && v.l.includes(MARK[label]), 120_000); return [t, (Date.now() - t) / 1000]; };
    await until('最初の棒', () => view(p), (v) => v.n > 0, 180_000); const first = (Date.now() - t0) / 1000, at = await now();
    await quiet(); console.log(`     開いて最初の棒(${at}) ${first.toFixed(1)}秒 | ${show(t0)}`);
    if (at !== '研削') { await to('研削'); await quiet(); }
    const [t1, cut] = await to('切削'); await quiet(); console.log(`     切削への最初の切り替え ${cut.toFixed(1)}秒 | ${show(t1)}`);
    const [t2, back] = await to('研削'); await quiet(); console.log(`     研削へ戻す ${back.toFixed(1)}秒 | ${show(t2)}`);
    await sleep(3000); rows.push({ i, first, at, cut, back });
  } finally { await term.close(); }
});
fs.writeFileSync(`${OUT}/warm.json`, JSON.stringify(rows)); console.log('     まとめ ' + JSON.stringify(rows));
await closeAll(); finish('category-switch-warm');
