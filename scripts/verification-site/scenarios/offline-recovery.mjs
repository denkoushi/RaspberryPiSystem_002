// 試し2: 通信を切って(refuse=接続を断つ / hang=返事を返さない)操作し、戻して、1回だけ届くことを確かめる。
// sendai01 の製番ボード(圏外表示 → 2つの操作 → 復帰後に送信待ち0・操作台帳に1回ずつ)と、sessaku01 の自主検査(入力直後に切る → 復帰後に画面と DB が同じ・二重の登録なし)。
import { BOARD, band, closeAll, closeOpen, dbValue, finish, ledgerCounts, openDevice, openInspection, otherRank, outboxIds, overrideOf, pickInspection, pickRanked, saveEntry, showFirstEntry, setRank, showBoardList, siteOf, sql, step, trackOps, until, waitLocalReady, pointButton } from './lib.mjs';

const INSPECTIONS = '/kiosk/part-measurement/self-inspection';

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
    for (const t of ctx.targets) await until('番号', () => ctx.dev.page.locator(`[data-planning-board-item-id="${t.id}"] button[aria-label$="の個別指定"]`).textContent(), (x) => x.trim() === String(t.next), 120_000);
    await ctx.dev.close();
  });

  await step(`[${mode}] sessaku01 自主検査: 入力直後に切って、復帰`, async () => {
    const insp = await pickInspection();
    const dev = await openDevice('sessaku01', INSPECTIONS);
    const p = dev.page;
    const session = await openInspection(dev, insp);
    const cur = await dbValue(session, 1);
    const value = insp.values.find((v) => cur === undefined || Math.abs(v - cur) > 1e-6);
    const saveRequest = p.waitForRequest((r) => r.method() !== 'GET' && r.url().includes('/api/part-measurement/self-inspection'), { timeout: 60_000 });
    await saveEntry(p, session, value, { beforeSave: () => dev.setLink(mode) });
    const request = await saveRequest;
    // 切れている間に保存の要求が失敗する(refuse)/返事が来ない(hang)ことを見てから戻す
    if (mode === 'refuse') await p.waitForEvent('requestfailed', { predicate: (r) => r === request, timeout: 60_000 });
    else if (await p.waitForResponse((r) => r.request() === request, { timeout: 5_000 }).then(() => true, () => false)) throw new Error('hang なのに保存の返事が来ました');
    await p.screenshot({ path: `${process.env.OUT_DIR ?? '/out'}/outage-${mode}.png` });
    console.log(`     切れている間の DB の測定値: ${await dbValue(session, 1)}(入れた値 ${value})`);
    dev.setLink('ok');
    await until('復帰後の DB の測定値', () => dbValue(session, 1), (v) => v !== undefined && Math.abs(v - value) < 1e-6, 120_000);
    await until('復帰後の画面の測定値', async () => { await showFirstEntry(p); return pointButton(p, 1).textContent(); }, (t) => t.includes(String(value)), 60_000);
    const dup = await sql(`select count(*)::int as n from (select e."entryIndex", v."templateItemId" from "SelfInspectionMeasurementValue" v join "SelfInspectionLotEntry" e on e.id = v."entryId"
      where e."sessionId" = $1 group by 1, 2 having count(*) > 1) d`, [session]);
    const entries = await sql(`select "entryIndex" from "SelfInspectionLotEntry" where "sessionId" = $1 group by 1 having count(*) > 1`, [session]);
    if (dup[0].n || entries.length) throw new Error(`二重の登録があります(測定値 ${dup[0].n} 件、入力件 ${entries.length} 件)`);
    await dev.close();
  });
}
await closeAll();
finish('offline-recovery');
