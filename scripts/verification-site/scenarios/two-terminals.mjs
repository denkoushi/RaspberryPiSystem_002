// 試し3: 2台で同じ物をほぼ同時に違う値へ変え、最後に両方の画面と DB が同じ値になるかを確かめる。
// 製番ボード(sendai01 と stonebase01 が同じ品目の個別指定の番号)と、自主検査(sessaku01 と kensakumain が同じ検査の同じ測定点)。
// 画面の定期の読み直しは5分ごと。画面の時計を進めると通信の確認が飛んで圏外になってしまうので、実際の時間で待つ(最大7分)。断られたときは画面に出た文字を記録する。
import { BOARD, INSPECTIONS, closeAll, dbValue, fillEntry, finish, notices, openDevice, openInspection, overrideOf, pickInspection, pickRanked, pointButton, rankText, setRank, showBoardList, showFirstEntry, siteOf, step, until } from './lib.mjs';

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
  // 後から操作した端末の番号が残る。先に通った端末が相手の番号に変わるのは、遅いと5分ごとの読み直しのとき
  await until('2台の番号', read, ([p, q]) => p === q, 330_000);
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
  await until('保存で確定した DB の測定値', () => dbValue(ctx.session, 1, { saved: true }), (v) => v !== undefined && Object.values(ctx.v).some((x) => Math.abs(x - v) < 1e-6));
});
await step('自主検査: 断られた側に案内が出て、開き直すと DB の値になる', async () => {
  const db = await dbValue(ctx.session, 1);
  const loser = Math.abs(ctx.v.sessaku01 - db) < 1e-6 ? ctx.k : ctx.s;
  // 入力件のボタンを押すと案内が消えるので、触る前に見る
  await loser.page.getByText(/^他端末で(更新されています|既に登録された)/).first().waitFor({ timeout: 15_000 });
  await loser.reopen(INSPECTIONS);
  await openInspection(loser, ctx.insp);
  await showFirstEntry(loser.page);
  await until('開き直した画面の値', () => pointButton(loser.page, 1).textContent(), (t) => t.includes(String(db)));
});
await closeAll();
finish('two-terminals');
