// 試し3: 2台で同じ物をほぼ同時に違う値へ変え、最後に両方の画面と DB が同じ値になるかを確かめる。
// 製番ボード(sendai01 と stonebase01 が同じ品目の個別指定の番号)と、自主検査(sessaku01 と kensakumain が同じ検査の同じ測定点)。
// 画面の定期の読み直しは5分ごと。画面の時計を進めると通信の確認が飛んで圏外になってしまうので、実際の時間で待つ(最大7分)。断られたときは画面に出た文字を記録する。
import { BOARD, closeAll, dbValue, fillEntry, finish, notices, openDevice, openInspection, overrideOf, pickInspection, pickRanked, pointButton, rankText, setRank, showBoardList, showFirstEntry, siteOf, step, until } from './lib.mjs';

const INSPECTIONS = '/kiosk/part-measurement/self-inspection';
const ctx = {};

await step('製番ボード: 2台が同じ品目の番号をほぼ同時に違う値へ', async () => {
  ctx.a = await openDevice('sendai01');
  ctx.b = await openDevice('stonebase01');
  ctx.site = await siteOf(ctx.a.key);
  await Promise.all([showBoardList(ctx.a.page), showBoardList(ctx.b.page)]);
  ctx.target = await pickRanked(ctx.a.page, ctx.site);
  const [x, y] = [3, 4, 5, 6].filter((n) => n !== Number(ctx.target.rank));
  ctx.values = { sendai01: x, stonebase01: y };
  await until('相手の画面にも同じ品目', () => ctx.b.page.locator(`[data-planning-board-item-id="${ctx.target.id}"]`).count(), (n) => n > 0);
  await Promise.all([setRank(ctx.a.page, ctx.target.id, x, { wait: false }), setRank(ctx.b.page, ctx.target.id, y, { wait: false })]);
  ctx.notices = { sendai01: await notices(ctx.a.page), stonebase01: await notices(ctx.b.page) };
  console.log(`     入れた値 ${JSON.stringify(ctx.values)}、画面の通知 ${JSON.stringify(ctx.notices)}`);
  await until('DB の個別指定', () => overrideOf(ctx.site, ctx.target.id), (o) => o.version > ctx.target.db.version);
});
await step('製番ボード: 最後に両方の画面と DB が同じ番号', async () => {
  const read = async () => [await rankText(ctx.a.page, ctx.target.id), await rankText(ctx.b.page, ctx.target.id)];
  await until('2台の番号', read, ([p, q]) => p === q, 420_000);
  const [shown] = await read();
  await ctx.b.reopen(BOARD); // サーバー(DB)から読み直した番号
  await showBoardList(ctx.b.page);
  const fresh = await rankText(ctx.b.page, ctx.target.id);
  if (fresh !== shown) throw new Error(`画面の番号 ${shown} と、DB から読み直した番号 ${fresh} が違います`);
  if (!Object.values(ctx.values).includes(Number(shown))) throw new Error(`番号 ${shown} は、2台が入れた値 ${JSON.stringify(ctx.values)} のどちらでもありません`);
});
await ctx.a?.close();
await ctx.b?.close();

await step('自主検査: 2台が同じ測定点へほぼ同時に違う値', async () => {
  ctx.insp = await pickInspection();
  ctx.s = await openDevice('sessaku01', INSPECTIONS);
  ctx.k = await openDevice('kensakumain', INSPECTIONS);
  const ids = await Promise.all([openInspection(ctx.s, ctx.insp), openInspection(ctx.k, ctx.insp)]);
  ctx.session = ids[0];
  const cur = await dbValue(ctx.session, 1);
  const others = ctx.insp.values.filter((v) => cur === undefined || Math.abs(v - cur) > 1e-6);
  ctx.v = { sessaku01: others[0], kensakumain: others[1] };
  await fillEntry(ctx.s.page, ctx.session, ctx.v.sessaku01);
  await fillEntry(ctx.k.page, ctx.session, ctx.v.kensakumain);
  await Promise.all([ctx.s, ctx.k].map((d) => d.page.getByRole('button', { name: '入力を保存' }).click()));
  await Promise.all([ctx.s, ctx.k].map((d) => d.page.waitForTimeout(3000)));
  ctx.notices2 = { sessaku01: await notices(ctx.s.page), kensakumain: await notices(ctx.k.page) };
  console.log(`     入れた値 ${JSON.stringify(ctx.v)}、画面の通知 ${JSON.stringify(ctx.notices2)}`);
  await until('DB の測定値', () => dbValue(ctx.session, 1), (v) => v !== undefined && Object.values(ctx.v).some((x) => Math.abs(x - v) < 1e-6));
});
await step('自主検査: 最後に両方の画面と DB が同じ値', async () => {
  const db = await dbValue(ctx.session, 1);
  const shown = async (d) => { await showFirstEntry(d.page); return pointButton(d.page, 1).textContent(); };
  // 断られた側の画面に何と出ているか(入力件の見出しの文字)を記録する
  for (const [name, d] of [['sessaku01', ctx.s], ['kensakumain', ctx.k]]) {
    console.log(`     ${name}: 入力件の見出し「${(await d.page.getByText('入力件', { exact: true }).locator('xpath=..').innerText()).replace(/\s+/g, ' ')}」`);
  }
  console.log(`     DB の値 ${db}`);
  await until('2台の画面の値', async () => [await shown(ctx.s), await shown(ctx.k)], (t) => t.every((x) => x.includes(String(db))), 90_000);
});
await closeAll();
finish('two-terminals');
