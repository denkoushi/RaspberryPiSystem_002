// 試し1: 端末 sendai01(ローカル運用)と stonebase01(圏外表示だけ)で、画面の操作だけで3機能を使い、DB と開き直しで確かめる。
// 製番ボードの個別指定の番号、自主検査の測定値、検査図面の測定点(上限公差)を1つずつ変える。対象は毎回 DB から選ぶので、2回流しても通る。
import { BOARD, INSPECTIONS, closeAll, dbValue, finish, openDevice, openInspection, otherRank, pickInspection, overrideOf, pickRanked, pointButton, rankText, saveEntry, showFirstEntry, setRank, showBoardList, siteOf, sql, step, trackOps, ledgerCounts, until } from './lib.mjs';

const LIST = '/kiosk/part-measurement/inspection';

for (const name of ['sendai01', 'stonebase01']) {
  const dev = await openDevice(name);
  const p = () => dev.page;
  const site = await siteOf(dev.key);
  const ops = trackOps(p());
  const ctx = {};

  await step(`${name} 製番ボード: 個別指定の番号を変える`, async () => {
    await showBoardList(p());
    ctx.target = await pickRanked(p(), site);
    ctx.next = otherRank(ctx.target.rank);
    await setRank(p(), ctx.target.id, ctx.next);
    const db = await until('DB の個別指定', () => overrideOf(site, ctx.target.id), (o) => o.version > ctx.target.db.version);
    if (db.rank === ctx.target.db.rank) throw new Error(`DB の順位が変わっていません(${db.rank})`);
    const acceptedOps = () => ops.filter((o) => o.status !== null && o.status < 300).map((o) => o.id);
    // 操作の番号が付くのはローカル運用の端末だけ。返事は DB への反映より後に届くことがある
    const accepted = name === 'sendai01' ? await until('操作の番号の付いた保存の返事', acceptedOps, (ids) => ids.length > 0) : acceptedOps();
    for (const [id, n] of Object.entries(await ledgerCounts(accepted))) if (n !== 1) throw new Error(`操作台帳に ${id} が ${n} 回`);
  });
  await step(`${name} 製番ボード: 開き直しても同じ番号`, async () => {
    await dev.reopen(BOARD);
    await showBoardList(p());
    await until('開き直した後の番号', () => rankText(p(), ctx.target.id), (t) => t === String(ctx.next));
  });

  await step(`${name} 自主検査: 測定値を1つ入れて保存`, async () => {
    ctx.insp = await pickInspection();
    await dev.reopen(INSPECTIONS);
    ctx.session = await openInspection(dev, ctx.insp);
    const cur = await dbValue(ctx.session, 1);
    ctx.value = ctx.insp.values.find((v) => cur === undefined || Math.abs(v - cur) > 1e-6);
    await saveEntry(p(), ctx.session, ctx.value);
    await until('保存で確定した DB の測定値', () => dbValue(ctx.session, 1, { saved: true }), (v) => v !== undefined && Math.abs(v - ctx.value) < 1e-6);
  });
  await step(`${name} 自主検査: 開き直しても値が残る`, async () => {
    await dev.reopen(INSPECTIONS);
    await openInspection(dev, ctx.insp);
    await showFirstEntry(p());
    await until('画面の測定値', () => pointButton(p(), 1).textContent(), (t) => t.includes(String(ctx.value)));
  });

  await step(`${name} 検査図面: 測定点を1つ変えて保存`, async () => {
    const [t] = await sql(`select t.id, t.fhincd, t.version from "PartMeasurementTemplate" t join "PartMeasurementTemplateItem" i on i."templateId" = t.id and i."sortOrder" = 0
      where t."isActive" and t."visualTemplateId" is not null and i."measurementLabel" ~ '径|長|幅|厚|高'
      and not exists (select 1 from "PartMeasurementTemplate" o where o."isActive" and o.id <> t.id and o.fhincd like '%' || t.fhincd || '%') order by t.id limit 1`);
    ctx.template = t;
    await dev.reopen(LIST);
    await p().getByPlaceholder('品番').fill(t.fhincd);
    await p().getByText('1件', { exact: true }).waitFor({ timeout: 15_000 }); // 絞り込みが効く前に押すと、別の図面が開く
    await p().getByText('編集', { exact: true }).first().click();
    await p().waitForURL(new RegExp(`templates/${t.id}/edit`));
    await pointButton(p(), 1).click();
    const upper = p().getByLabel('上限公差');
    await until('編集画面の上限公差', () => upper.inputValue(), (v) => v !== '');
    ctx.limit = Number((Number(await upper.inputValue()) + 0.1).toFixed(3));
    await upper.fill(String(ctx.limit));
    await p().getByRole('button', { name: '保存', exact: true }).click();
    ctx.saved = await until('新しい版', () => sql(`select id, version from "PartMeasurementTemplate" where fhincd = $1 and "isActive"`, [t.fhincd]), (r) => r[0]?.version === t.version + 1);
    const [item] = await sql(`select ("upperLimit" - "nominalValue")::float8 as v from "PartMeasurementTemplateItem" where "templateId" = $1 order by "sortOrder" limit 1`, [ctx.saved[0].id]);
    if (Math.abs(item.v - ctx.limit) > 1e-6) throw new Error(`DB の上限公差 ${item.v}(期待 ${ctx.limit})`);
  });
  await step(`${name} 検査図面: 開き直しても残る`, async () => {
    await dev.reopen(`${LIST}/templates/${ctx.saved[0].id}/edit`);
    await until('開き直した上限公差', () => p().getByLabel('上限公差').inputValue(), (v) => Number(v) === ctx.limit);
  });
  await dev.close();
}
await closeAll();
finish('three-screens');
