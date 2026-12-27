// 試し2: 通信を切って(refuse=接続を断つ / hang=返事を返さない)操作し、戻して、1回だけ届くことを確かめる。
// sendai01 の製番ボード(圏外表示 → 2つの操作 → 復帰後に送信待ち0・操作台帳に1回ずつ)と、sessaku01 の自主検査(入力直後に切る → 復帰後に画面と DB が同じ)。
import { BOARD, INSPECTIONS, band, closeAll, closeOpen, confirmCount, dbValue, finish, ledgerCounts, openDevice, openInspection, otherRank, outboxIds, overrideOf, pickInspection, pickRanked, rankText, saveEntry, showFirstEntry, setRank, showBoardList, siteOf, step, trackOps, until, waitLocalReady, pointButton } from './lib.mjs';


for (const mode of ['refuse', 'hang']) {
  await closeOpen();
  const ctx = {};
  await step(`[${mode}] sendai01 製番ボード: 圏外にして2つの操作`, async () => {
    ctx.dev = await openDevice('sendai01');
    const p = ctx.dev.page;
    ctx.site = await siteOf(ctx.dev.key);
    ctx.ops = trackOps(p);
    await waitLocalReady(ctx.dev);
    await showBoardList(p);
    const first = await pickRanked(p, ctx.site);
    const second = await pickRanked(p, ctx.site, [first.id], [first.lane]);
    ctx.targets = [first, second].map((t) => ({ ...t, next: otherRank(t.rank) }));
    ctx.dev.setLink(mode);
    await band(p).filter({ hasText: '圏外' }).waitFor({ timeout: 120_000 });
    for (const t of ctx.targets) await setRank(p, t.id, t.next);
    ctx.queued = await until('端末の送信待ち', () => outboxIds(p, ctx.dev.key), (ids) => ids.length === 2);
    if (!(await band(p).innerText()).includes('保留 2件')) throw new Error(`画面の帯に「保留 2件」が出ていません: ${await band(p).innerText()}`);
  });
  await step(`[${mode}] sendai01 製番ボード: 復帰後に送信待ち0・台帳に1回ずつ`, async () => {
    const p = ctx.dev.page;
    ctx.dev.setLink('ok');
    await until('送信待ち0', () => outboxIds(p, ctx.dev.key), (ids) => ids.length === 0, 180_000);
    await until('帯が消える', () => band(p).count(), (n) => n === 0, 60_000);
    for (const [id, n] of Object.entries(await ledgerCounts(ctx.queued))) if (n !== 1) throw new Error(`操作台帳に ${id} が ${n} 回`);
    for (const t of ctx.targets) {
      const db = await overrideOf(ctx.site, t.id);
      if (db.version <= t.db.version) throw new Error(`DB の版が進んでいません ${t.id}`);
    }
  });
  await step(`[${mode}] sendai01 製番ボード: 復帰後も画面と DB が同じ`, async () => {
    await ctx.dev.reopen(BOARD);
    await showBoardList(ctx.dev.page);
    for (const t of ctx.targets) await until('番号', () => rankText(ctx.dev.page, t.id), (x) => x === String(t.next), 120_000);
    await ctx.dev.close();
  });

  await step(`[${mode}] sessaku01 自主検査: 入力直後に切って、復帰`, async () => {
    const insp = await pickInspection();
    const dev = await openDevice('sessaku01', INSPECTIONS);
    const p = dev.page;
    const session = await openInspection(dev, insp);
    const cur = await dbValue(session, 1);
    const value = insp.values.find((v) => cur === undefined || Math.abs(v - cur) > 1e-6);
    // 切れている間に、保存(下書きの自動保存を含む)の要求が失敗する(refuse)/返事が来ない(hang)ことを見てから戻す。切った後の要求だけを待つ
    const isSave = (r) => r.method() !== 'GET' && r.url().includes('/api/part-measurement/self-inspection');
    const before = await confirmCount(session);
    let cut;
    await saveEntry(p, session, value, { beforeSave: () => {
      dev.setLink(mode);
      cut = mode === 'refuse' ? p.waitForEvent('requestfailed', { predicate: isSave, timeout: 60_000 }) : p.waitForRequest(isSave, { timeout: 60_000 });
      cut.catch(() => {});
    } });
    const request = await cut;
    if (mode === 'hang' && await p.waitForResponse((r) => r.request() === request, { timeout: 5_000 }).then(() => true, () => false)) throw new Error('hang なのに保存の返事が来ました');
    await p.screenshot({ path: `${process.env.OUT_DIR ?? '/out'}/outage-${mode}.png` });
    console.log(`     切れている間の DB の測定値: ${await dbValue(session, 1)}(入れた値 ${value})`);
    dev.setLink('ok');
    await until('復帰後に保存で確定した DB の測定値', () => dbValue(session, 1, { saved: true }), (v) => v !== undefined && Math.abs(v - value) < 1e-6, 120_000);
    await until('復帰後の画面の測定値', async () => { await showFirstEntry(p); return pointButton(p, 1).textContent(); }, (t) => t.includes(String(value)), 60_000);
    const times = (await confirmCount(session)) - before;
    if (times !== 1) throw new Error(`確定が ${times} 回記録されています(1回のはず)`);
    await dev.close();
  });
}
await closeAll();
finish('offline-recovery');
