// 2台が同じ品目の番号をほぼ同時に違う値へ変えた後、両方の画面がそろうまでを1秒ごとに控える。どちらの端末が遅れたか、その間に何を送ったかを出す。
// 使い方: site.sh run two-ranks-timing.mjs [A=sendai01] [B=stonebase01]。1回に1度だけ(毎回新しいブラウザ)。DB の番号が1つ変わる。
import { closeAll, finish, notices, openDevice, overrideOf, pickRanked, rankText, setRank, showBoardList, siteOf, step, until } from './lib.mjs';
const arg = (k, d) => (process.argv.find((a) => a.startsWith(k + '=')) ?? `${k}=${d}`).slice(k.length + 1), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const A = arg('A', 'sendai01'), B = arg('B', 'stonebase01');
await step(`${A} と ${B}: 同じ品目の番号をほぼ同時に違う値へ → 両方がそろうまで`, async () => {
  const a = await openDevice(A), b = await openDevice(B), site = await siteOf(a.key), log = { [A]: [], [B]: [] };
  for (const [n, d] of [[A, a], [B, b]]) {
    const at = new Map();
    d.page.on('request', (r) => { const u = r.url(); if (/\/grinding-planning-board/.test(u) && !/process-chips|target-times|resource-/.test(u)) { const e = { t: Date.now(), w: `${r.method()} ${new URL(u).pathname.split('/grinding-planning-board')[1] || '一覧'}`, end: null, s: null }; at.set(r, e); log[n].push(e); } });
    d.page.on('response', (r) => { const e = at.get(r.request()); if (e) e.s = r.status(); }); for (const ev of ['requestfinished', 'requestfailed']) d.page.on(ev, (r) => { const e = at.get(r); if (e) { e.end = Date.now(); if (ev === 'requestfailed') e.s = r.failure()?.errorText; } });
  }
  await Promise.all([showBoardList(a.page), showBoardList(b.page)]);
  const target = await pickRanked(a.page, site); await until('相手の画面にも同じ品目', () => b.page.locator(`[data-planning-board-item-id="${target.id}"]`).count(), (n) => n > 0, 60_000);
  const [x, y] = [3, 4, 5, 6].filter((n) => n !== Number(target.rank)), t0 = Date.now();
  await Promise.all([setRank(a.page, target.id, x, { wait: false }), setRank(b.page, target.id, y, { wait: false })]);
  let last = '', same = null; const seen = [];
  while (Date.now() - t0 < 420_000) {
    const [p, q] = [await rankText(a.page, target.id), await rankText(b.page, target.id)], db = (await overrideOf(site, target.id)).rank ?? (await overrideOf(site, target.id)).version, v = `${A} ${p} / ${B} ${q}`;
    if (v !== last) seen.push(`${((Date.now() - t0) / 1000).toFixed(1)}秒 ${v}(DB ${db})`); last = v;
    if (p === q && Date.now() - t0 > 3000) { same ??= Date.now(); if (Date.now() - same > 3000) break; } else same = null; // 3秒続けて同じならそろったとみなす
    await sleep(500);
  }
  const sec = same ? (same - t0) / 1000 : null;
  console.log(`     入れた値 ${A} ${x} / ${B} ${y}。画面の番号の移り変わり: ${seen.join(' → ')}`);
  for (const [n, d] of [[A, a], [B, b]]) console.log(`     ${n} が送った物: ${log[n].filter((e) => e.t >= t0 - 100).map((e) => `${((e.t - t0) / 1000).toFixed(1)}秒 ${e.w} ${e.s ?? '返事待ち'}(${e.end ? ((e.end - e.t) / 1000).toFixed(1) : '…'}秒)`).join(' / ') || 'なし'}。知らせ ${JSON.stringify(await notices(d.page))}`);
  console.log(`     そろうまで ${sec === null ? '7分たってもそろわない' : `${sec.toFixed(1)} 秒`}`);
  if (sec === null) throw new Error('両方の画面がそろわない');
});
await closeAll(); finish('two-ranks-timing');
