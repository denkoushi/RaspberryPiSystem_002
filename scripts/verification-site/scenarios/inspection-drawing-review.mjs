// 検査図面の総点検(D1〜D13)。見つけて証拠を残すだけで、アプリは直さない。
// 使い方: site.sh run <この台本の絶対パス> [D1 D5 …](番号を付けるとその番号だけ。どの番号も単独で流せる)。
// 編集に使う図面・登録に使う図面は、条件で DB から選ぶ。選べない番号は「流せず」(理由つきで落とす)。
// 台本が作る図面・テンプレートは、名前や品番の頭に TEST_PREFIX / KS を付けて、本番の物と見分ける。
import zlib from 'node:zlib';
import { activeOf, closeAll, finish, openDevice, pickEditable, pointButton, sql, until, versionCount } from './lib.mjs';
import { S, TEST_PREFIX, bodyText, expect, note, obs, shot, softExpect, timed, timeObs } from './review-lib.mjs';

const LIB = '/kiosk/part-measurement/inspection';
const PG_LABEL = { CUTTING: '切削', GRINDING: '研削' };
const count = async (p) => Number((await p.getByText(/^\d+件$/).first().innerText()).replace('件', ''));
const notice = async (p) => (await p.locator('p.text-amber-200, [role=status], [role=alert]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()).filter((t) => t && !/つながりました|圏外/.test(t));
const save = (p) => p.getByRole('button', { name: '保存', exact: true });
const blur = (p) => p.evaluate(() => document.activeElement?.blur());

// ---- 編集に使う図面と DB ----
const itemsOf = (tid) => sql(`select "markerXRatio"::float8 as x, "markerYRatio"::float8 as y, ("upperLimit" - "nominalValue")::float8 as u from "PartMeasurementTemplateItem" where "templateId" = $1 order by "sortOrder"`, [tid]);
async function openEdit(id, name, tid) {
  const dev = await openDevice(name, `${LIB}/templates/${tid}/edit`);
  await timed(id, '編集画面を開いて測定点が出るまで', () => pointButton(dev.page, 1).waitFor({ timeout: 60_000 }));
  return dev;
}
/** 点1の上限公差を delta 足す(「公差候補」の一覧が点の一覧に重なるので、入力のあと欄を外す) */
async function bumpUpper(p, delta) {
  await pointButton(p, 1).click();
  const u = p.getByLabel('上限公差');
  await until('上限公差', () => u.inputValue(), (v) => v !== '', 10_000);
  const next = Number((Number(await u.inputValue()) + delta).toFixed(3));
  await u.fill(String(next));
  await blur(p);
  return next;
}
/** 編集して保存し、新しい版ができるまで待つ */
async function editAndSave(id, T, delta = 0.1) {
  const total0 = await versionCount(T);
  const dev = await openEdit(id, 'stonebase01', (await activeOf(T)).id);
  await bumpUpper(dev.page, delta);
  const t0 = Date.now();
  await save(dev.page).click();
  await until('新しい版', () => versionCount(T), (n) => n > total0, 20_000);
  timeObs(id, '保存を押して新しい版が DB に出るまで', t0);
  await dev.close();
}
async function openLibrary(id, filter) {
  const dev = await openDevice('stonebase01', LIB);
  const total = await until('件数', () => count(dev.page).catch(() => 0), (n) => n > 0, 60_000);
  if (filter) {
    await dev.page.getByLabel('品番', { exact: true }).fill(filter);
    await until('絞り込み', () => count(dev.page), (n) => n >= 1 && n < total, 10_000); // 効く前に押すと、別の図面が開く
  }
  return dev;
}

// ---- 図面を登録・新規作成する部品 ----
function makePng(w = 320, h = 240) { // 灰色に黒い枠の PNG
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let r = 0xffffffff; for (const x of b) r = table[(r ^ x) & 255] ^ (r >>> 8); return (r ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.fill(x < 4 || y < 4 || x >= w - 4 || y >= h - 4 ? 0 : 235, y * (w * 3 + 1) + 1 + x * 3, y * (w * 3 + 1) + 4 + x * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/** まだ有効なテンプレが無い、台本が作った物ではない図面 */
async function freeVisual() {
  const [v] = await sql(`select v.id, v.name from "PartMeasurementVisualTemplate" v where v."isActive" and v.name not like $1 and not exists (select 1 from "PartMeasurementTemplate" t where t."visualTemplateId" = v.id and t."isActive") order by v."createdAt" desc limit 1`, [`${TEST_PREFIX}%`]);
  if (!v) throw new Error('流せず: まだ有効なテンプレが無い図面が DB に無い');
  return v;
}
/** 作成画面で、品番・資源(選べる最初の物)・測定点1つを入れて保存し、できたテンプレを返す。fhincd は台本が付ける */
async function fillAndSave(id, dev) {
  const p = dev.page;
  const fhincd = `KS${Date.now()}`;
  await p.locator('input:not([type])').nth(0).fill(fhincd);
  await p.getByRole('button', { name: '＋ 資源追加' }).click();
  const res = p.getByRole('dialog', { name: '資源追加' });
  const boxes = res.getByRole('checkbox');
  await until('選べる資源', async () => { for (let i = 0; i < (await boxes.count()); i++) if (await boxes.nth(i).isEnabled()) return i + 1; return 0; }, Boolean, 15_000);
  for (let i = 0; i < (await boxes.count()); i++) if (await boxes.nth(i).isEnabled()) { await boxes.nth(i).check(); break; }
  await res.getByRole('button', { name: '追加' }).click();
  await res.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
  const box = await p.locator('img').first().boundingBox({ timeout: 30_000 });
  // AI の丸数字の案がある図面では、案を片付けるまで「丸数字」が出ない。使う人と同じに、案を1つずつ却下してから足す
  const reject = p.getByRole('button', { name: /^AI案 .+ を却下$/ }), hand = p.getByRole('button', { name: '丸数字' }).first();
  await until('案か「丸数字」', async () => (await reject.count()) + (await hand.count()), Boolean, 15_000);
  for (let i = 0; i < 100 && (await reject.count()); i++) { await reject.first().click(); await p.waitForTimeout(150); }
  await hand.click();
  await p.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.3);
  await p.getByLabel('名称', { exact: true }).selectOption('全長');
  for (const [label, value] of [['基準値', '100'], ['上限公差', '0.1'], ['下限公差', '-0.1']]) { await p.getByLabel(label).fill(value); await p.keyboard.press('Tab'); await p.waitForTimeout(200); } // 間を置かないと「上限公差の形式が不正です」が残ることがある
  await blur(p);
  await p.waitForTimeout(500);
  expect(!(await save(p).isDisabled()), `必要な入力をしたのに保存が押せない(${(await save(p).locator('xpath=..').innerText()).replace(/\s+/g, ' ')})`);
  const t0 = Date.now();
  await save(p).click();
  const [made] = await until('新規テンプレ', () => sql(`select id, version, "isActive" as a, "visualTemplateId" as vid, fhincd from "PartMeasurementTemplate" where fhincd = $1`, [fhincd]), (r) => r.length === 1, 20_000);
  timeObs(id, '新規を保存して DB に出るまで', t0);
  return made;
}

// ================= D1 =================
// 期待: 品番・工程・資源CD で絞ると件数と行がその条件だけになり、0件は案内が出る。「リセット」で元の件数に戻り、「再読込」で件数が変わらない。数字キーは図面名の数字で絞る。
await S('D1', '一覧の絞り込み・リセット・再読込', async (id) => {
  const T = await pickEditable();
  const dev = await openDevice('stonebase01', LIB);
  const p = dev.page;
  await timed(id, '一覧を開いて件数が出るまで', () => until('件数', () => count(p).catch(() => 0), (n) => n > 0, 60_000));
  const total = await count(p);
  const rowsOf = () => p.locator('table[aria-label^="検査図面テンプレート"] tbody tr').evaluateAll((trs) => trs.filter((tr) => tr.children.length === 5).map((tr) => [...tr.children].map((td) => td.innerText.trim())));
  const reset = async () => { await p.getByRole('button', { name: 'リセット' }).last().click(); await until('リセット', () => count(p), (n) => n === total, 10_000).catch(() => { throw new Error(`期待外: リセットしても件数が ${total} に戻らない`); }); };
  await p.getByLabel('品番', { exact: true }).fill(T.fhincd);
  await timed(id, '品番で絞って件数が変わるまで', () => until('品番', () => count(p), (n) => n < total, 10_000));
  let rows = await rowsOf();
  expect(rows.length === (await count(p)) && rows.every((r) => r[0].includes(T.fhincd)), '品番で絞った行が、件数と合わない・別の品番が混ざる');
  await reset();
  await p.getByLabel('工程', { exact: true }).selectOption(T.pg.toLowerCase());
  await until('工程', () => count(p), (n) => n < total, 10_000);
  rows = await rowsOf();
  expect(rows.length > 0 && rows.every((r) => r[2] === PG_LABEL[T.pg]), `工程「${PG_LABEL[T.pg]}」で絞ったのに他の工程が混ざる`);
  await p.getByLabel('資源CD', { exact: true }).selectOption(T.rc);
  await p.waitForTimeout(800);
  const sec = await p.locator('table[aria-label^="検査図面テンプレート"] tbody tr').evaluateAll((trs) => trs.filter((tr) => tr.children.length === 1).map((tr) => tr.innerText));
  expect((await count(p)) > 0 && sec.every((t) => t.includes(T.rc)), `資源CD ${T.rc} で絞った行に、その資源が無いものがある`);
  await reset();
  await p.getByLabel('品番', { exact: true }).fill('ZZZZ9999');
  await until('0件', () => bodyText(p), (t) => t.includes('条件に合う検査図面はありません。'), 10_000).catch(() => { throw new Error('期待外: 0件の案内が出ない'); });
  await reset();
  await timed(id, '再読込を押して一覧が戻るまで', async () => { await p.getByRole('button', { name: '再読込' }).first().click(); await until('再読込', () => count(p), (n) => n === total, 10_000); });
  for (const d of T.vname.replace(/\D/g, '').slice(-4)) await p.getByRole('button', { name: d, exact: true }).first().click();
  await p.waitForTimeout(1200);
  expect((await bodyText(p)).includes(T.fhincd), '数字キーで図面名の数字を入れても、その図面が残らない');
});

// ================= D2 =================
// 期待: 測定点の公差・位置・追加・削除が画面に反映され(保存前は「未保存あり」)、基準値が未入力の点があると保存が押せず理由が出る。
await S('D2', '編集: 公差・移動・追加・削除', async (id) => {
  const T = await pickEditable();
  const t = await activeOf(T);
  const before = await itemsOf(t.id);
  const dev = await openEdit(id, 'stonebase01', t.id);
  const p = dev.page;
  const pts = () => p.getByRole('button', { name: /^測定点 No\.\d+ / }).count();
  const upper = await bumpUpper(p, 0.1);
  await timed(id, '公差を直して一覧に出るまで', () => until('一覧', () => pointButton(p, 1).innerText(), (x) => x.includes(String(upper)), 5_000));
  const box = await p.locator('img').first().boundingBox();
  await pointButton(p, 2).click();
  const sx = box.x + before[1].x * box.width, sy = box.y + before[1].y * box.height;
  await p.mouse.move(sx, sy); await p.mouse.down(); await p.mouse.move(sx + 60, sy + 40, { steps: 8 }); await p.mouse.up();
  await p.waitForTimeout(500);
  expect((await bodyText(p)).includes('未保存あり'), '点を動かしても「未保存あり」にならない');
  await pointButton(p, before.length).click();
  await p.getByRole('button', { name: '一点削除' }).click();
  await timed(id, '一点削除で一覧が1つ減るまで', () => until('減る', pts, (n) => n === before.length - 1, 5_000));
  await p.getByRole('button', { name: '丸数字' }).first().click();
  await p.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.25);
  await timed(id, '図面を押して点が増えるまで', () => until('増える', pts, (n) => n === before.length, 5_000));
  await p.getByLabel('名称', { exact: true }).selectOption('全長').catch(() => {});
  const reason = (await save(p).locator('xpath=..').innerText()).replace(/\s+/g, ' ');
  note(id, `点を足した直後の保存ボタン: ${(await save(p).isDisabled()) ? '押せない' : '押せる'}、ツールバー ${reason}`);
  expect((await save(p).isDisabled()) && /基準値/.test(reason), `基準値が未入力の点があるのに、保存が押せる、または理由が出ない(${reason})`);
});

// ================= D3 =================
// 期待: 保存すると新しい版(v+1)ができて旧版は無効になり、点の数・公差・位置が反映される。開き直しても残る。測定点が0のときは保存が押せず理由が出る。
await S('D3', '保存: 新しい版・保存できない案内', async (id) => {
  const T = await pickEditable();
  const t = await activeOf(T);
  const before = await itemsOf(t.id);
  let dev = await openEdit(id, 'stonebase01', t.id);
  dev.page.once('dialog', (d) => { void d.accept(); });
  await dev.page.getByRole('button', { name: '全削除' }).click();
  await dev.page.waitForTimeout(500);
  const reason = (await save(dev.page).locator('xpath=..').innerText()).replace(/\s+/g, ' ');
  expect((await save(dev.page).isDisabled()) && reason.includes('測定点なし'), `測定点が0なのに保存が押せる、または理由が出ない(${reason})`);
  expect((await activeOf(T)).version === t.version, '測定点0なのに新しい版ができた');
  await dev.close();
  dev = await openEdit(id, 'stonebase01', t.id);
  const p = dev.page;
  const next = await bumpUpper(p, 0.1);
  await pointButton(p, 2).click();
  const box = await p.locator('img').first().boundingBox();
  const sx = box.x + before[1].x * box.width, sy = box.y + before[1].y * box.height;
  await p.mouse.move(sx, sy); await p.mouse.down(); await p.mouse.move(sx + 60, sy + 40, { steps: 8 }); await p.mouse.up();
  const t0 = Date.now();
  await save(p).click();
  const saved = await until('新しい版', () => activeOf(T), (a) => a.version > t.version, 20_000);
  timeObs(id, '保存を押して新しい版が DB に出るまで', t0);
  const after = await itemsOf(saved.id);
  const [old] = await sql(`select "isActive" as a from "PartMeasurementTemplate" where id = $1`, [t.id]);
  expect(old.a === false && after.length === before.length && Math.abs(after[0].u - before[0].u - 0.1) < 1e-6, `保存後の版が期待と違う(旧版が有効のまま、点の数・公差が違う)`);
  expect(Math.abs(after[1].x - before[1].x) > 0.01, `点2を動かして保存したのに位置が変わらない(${before[1].x} → ${after[1].x})`);
  await dev.reopen(`${LIB}/templates/${saved.id}/edit`);
  await timed(id, '保存した版を開き直して測定点が出るまで', () => pointButton(dev.page, 1).waitFor({ timeout: 30_000 }));
  await pointButton(dev.page, 1).click();
  await until('開き直した上限公差', () => dev.page.getByLabel('上限公差').inputValue(), (v) => Number(v) === next, 10_000);
});

// ================= D4 =================
// 期待: 「履歴」を押しただけで、有効版と古い版が全部(DB の版と同じ)出る。履歴版は「表示」で開き、閲覧のみ(保存できない案内)。「この版を有効化して編集」で有効な版が切り替わり、有効は常に1つ。
await S('D4', '版の履歴・古い版の閲覧と有効化', async (id) => {
  const T = await pickEditable();
  if ((await versionCount(T)) < 2) await editAndSave(id, T);
  const versions = await sql(`select version, "isActive" as a from "PartMeasurementTemplate" where fhincd = $1 and "processGroup" = $2 and "resourceCd" = $3 order by version desc`, [T.fhincd, T.pg, T.rc]);
  const dev = await openLibrary(id, T.fhincd);
  const p = dev.page;
  await p.getByRole('button', { name: '履歴' }).first().click();
  const dlg = p.getByRole('dialog');
  await timed(id, '履歴を押して版の一覧が出るまで', () => dlg.getByText('版一覧').waitFor({ timeout: 10_000 }));
  // 一覧に無い古い版は、押した後に読んでから増える
  const hasAll = (t) => versions.every((v) => new RegExp(`v${v.version}\\b`).test(t));
  const shown = await until('全部の版', async () => (await dlg.innerText()).replace(/\s+/g, ' '), hasAll, 10_000).catch(async () => (await dlg.innerText()).replace(/\s+/g, ' '));
  await shot(dev, id, 'history-default');
  note(id, `履歴の窓: ${shown.slice(0, 200)} / DB の版 ${JSON.stringify(versions.map((v) => [v.version, v.a]))}`);
  softExpect(hasAll(shown), `「履歴」を押しただけでは、DB にある ${versions.length} 版のうち、窓に出ていない版がある`);
  await dlg.getByRole('button', { name: '表示' }).last().click().catch(async () => { throw new Error('期待外: 履歴の窓に古い版の「表示」が出ない'); });
  await p.waitForURL(/templates\/.+\/edit/, { timeout: 15_000 });
  await timed(id, '古い版を開いて案内が出るまで', () => until('閲覧のみの案内', () => bodyText(p), (t) => t.includes('履歴版は閲覧のみです'), 30_000));
  expect(await save(p).isDisabled(), '履歴版で「保存」が押せる');
  const t0 = Date.now();
  await p.getByRole('button', { name: 'この版を有効化して編集' }).click();
  const active = await until('有効化', async () => (await sql(`select version from "PartMeasurementTemplate" where fhincd = $1 and "processGroup" = $2 and "isActive"`, [T.fhincd, T.pg])).map((r) => r.version), (v) => v.length === 1 && v[0] !== versions[0].version, 20_000);
  timeObs(id, '有効化して DB に出るまで', t0);
  note(id, `有効化後の有効な版 ${JSON.stringify(active)}`);
});

// ================= D5 =================
// 期待: 図面の行の「研削」「切削」(新規作成)は、その工程に有効なテンプレがあれば押せず、無ければ作成画面が開く。品番・資源・測定点をそろえて保存すると、有効な新規テンプレ(v1)ができる。
await S('D5', '新規: 登録済みの図面から作る', async (id) => {
  const T = await pickEditable();
  const free = await freeVisual();
  const dev = await openDevice('stonebase01', LIB);
  const p = dev.page;
  await until('件数', () => count(p).catch(() => 0), (n) => n > 0, 60_000);
  await p.getByLabel('図面名で検索').first().fill(T.vname.split(/\s/)[0]);
  await p.waitForTimeout(1500);
  const disabled = await p.locator('span[aria-disabled="true"]').allInnerTexts();
  expect(disabled.includes(PG_LABEL[T.pg]), `${PG_LABEL[T.pg]}の有効テンプレがある図面で、その工程の新規ボタンが押せる(押せないもの: ${JSON.stringify(disabled)})`);
  await p.getByLabel('図面名で検索').first().fill(free.name.split(/\s/)[0]);
  await p.waitForTimeout(1500);
  const link = p.locator('table[aria-label="図面ライブラリ"] tbody tr').filter({ hasText: free.name.split(/\s/)[0] }).locator('a[title$="で新規作成"]').first();
  await timed(id, '新規作成を押して作成画面が出るまで', async () => { await link.click(); await p.waitForURL(/inspection\/create/, { timeout: 15_000 }); await until('図面', () => bodyText(p), (t) => t.includes(free.name), 30_000); });
  const made = await fillAndSave(id, dev);
  expect(made.a === true && made.version === 1 && made.vid === free.id, 'できたテンプレが期待(有効・v1・選んだ図面)と違う');
});

// ================= D7 =================
// 期待: 「拡大」で図面が大きく、「縮小」で小さくなり、「全面表示」で最初の大きさに戻る。
await S('D7', '拡大・縮小・全面表示', async (id) => {
  const T = await pickEditable();
  const dev = await openEdit(id, 'stonebase01', (await activeOf(T)).id);
  const p = dev.page;
  const w = async () => Math.round((await p.locator('img').first().boundingBox()).width);
  const w0 = await w();
  for (const name of ['拡大', '拡大']) await p.getByRole('button', { name, exact: true }).click();
  await p.waitForTimeout(500);
  const w1 = await w();
  await p.getByRole('button', { name: '縮小', exact: true }).click();
  await p.waitForTimeout(500);
  const w2 = await w();
  await p.getByRole('button', { name: '全面表示', exact: true }).click();
  await p.waitForTimeout(500);
  const w3 = await w();
  note(id, `図面の幅(px): 最初 ${w0} / 拡大2回 ${w1} / 縮小 ${w2} / 全面表示 ${w3}`);
  expect(w1 > w0 && w2 < w1 && Math.abs(w3 - w0) <= 2, `拡大・縮小・全面表示の幅が期待と違う(${w0},${w1},${w2},${w3})`);
});

// ================= D8 =================
// 期待: 「テスト入力」「ガイド試行」は試し操作で、測定の記録・テンプレの版(DB)を増やさない。テスト入力では点を選んで値を入れると合否が出る。
await S('D8', 'テスト入力・ガイド試行', async (id) => {
  const T = await pickEditable();
  const t = await activeOf(T);
  const dev = await openEdit(id, 'stonebase01', t.id);
  const p = dev.page;
  const state = async () => (await sql(`select (select count(*) from "SelfInspectionMeasurementValue")::int + (select count(*) from "PartMeasurementResult")::int + (select count(*) from "SelfInspectionLotEntry")::int as n`))[0].n + (await versionCount(T)) * 1e6;
  const s0 = await state();
  await p.getByRole('button', { name: 'テスト入力' }).click();
  await pointButton(p, 1).click();
  const input = p.getByLabel(/測定値/).first();
  expect(await input.count(), 'テスト入力に値の入力欄が出ない');
  const [{ nominal }] = await sql(`select "nominalValue"::float8 as nominal from "PartMeasurementTemplateItem" where "templateId" = $1 and "sortOrder" = 0`, [t.id]);
  await input.fill(String(nominal));
  await input.press('Enter');
  await p.waitForTimeout(500);
  expect(/OK|合格/.test(await bodyText(p)), '基準値どおりの値を入れても「OK」が出ない');
  await p.getByRole('button', { name: 'ガイド試行' }).click();
  await p.waitForTimeout(1000);
  expect((await state()) === s0, '試し操作で DB が変わった');
});

// ================= D9 =================
// 期待: 一覧の「帳票」で新しい画面が開き、図面の読み込み後に「印刷プレビュー」が使える(「図面読込中」が消える)。
await S('D9', '帳票の表示と印刷プレビュー', async (id) => {
  const T = await pickEditable();
  const dev = await openLibrary(id, T.fhincd);
  const [popup] = await Promise.all([dev.terminal.context.waitForEvent('page', { timeout: 15_000 }), dev.page.getByRole('link', { name: '帳票' }).first().click()]);
  await timed(id, '帳票を開いて図面が読み込まれるまで', () => until('印刷画面', () => bodyText(popup), (t) => t.includes('印刷プレビュー') && !t.includes('図面読込中'), 30_000));
  await popup.getByRole('button', { name: '印刷プレビュー' }).click();
  await popup.waitForTimeout(800);
});

// ================= D10 =================
// 期待: 保存の返事が届かないあとにつなぎ直して保存し直しても、版は1つだけ増える。保存できなかった間は、画面に知らせが出て、変更は画面に残る。
await S('D10', '編集中の通信断と復帰', async (id) => {
  const T = await pickEditable();
  const total0 = await versionCount(T);
  const dev = await openEdit(id, 'stonebase01', (await activeOf(T)).id);
  const p = dev.page;
  const next = await bumpUpper(p, 0.1);
  await dev.setLink('refuse');
  await save(p).click();
  await p.waitForTimeout(2500);
  note(id, `つながらない間に保存: 知らせ ${JSON.stringify(await notice(p))}`);
  expect((await notice(p)).some((x) => x.includes('失敗')) && (await pointButton(p, 1).innerText()).includes(String(next)), 'つながらない間の保存で、失敗の知らせが出ない、または変更が画面から消えた');
  expect((await versionCount(T)) === total0, 'つながらないのに版が増えた');
  await dev.setLink('ok');
  await save(p).click();
  await until('新しい版', () => versionCount(T), (n) => n > total0, 30_000);
  await p.waitForTimeout(1500);
  expect((await versionCount(T)) - total0 === 1, `つなぎ直して保存したら版が ${(await versionCount(T)) - total0} つ増えた`);
  // サーバーには届くが、返事だけが失われる。版は1つ増えていて、画面は知らない
  const total1 = await versionCount(T);
  await bumpUpper(p, 0.1);
  await dev.setLink('drop');
  const th = Date.now();
  await save(p).click();
  await until('返事の無い保存', () => versionCount(T), (n) => n === total1 + 1, 20_000);
  await until('失敗の知らせ', () => notice(p), (m) => m.some((x) => x.includes('失敗')), 40_000)
    .catch(() => { throw new Error('期待外: 返事が来ない保存が40秒たっても失敗と出ない'); });
  note(id, `返事が来ない状態から失敗の知らせまで ${(Date.now() - th) / 1000} 秒`);
  await dev.setLink('ok');
  await until('保存が押せる', async () => !(await save(p).isDisabled()), Boolean, 60_000);
  await shot(dev, id, 'after-lost-reply');
  note(id, `つなぎ直した後の知らせ ${JSON.stringify(await notice(p))}`);
  const again = p.waitForResponse((r) => r.request().method() === 'POST' && /revise/.test(r.url()), { timeout: 30_000 });
  await save(p).click();
  const status = (await again).status();
  note(id, `保存し直した返事 ${status}`);
  await p.waitForTimeout(1500);
  note(id, `保存し直した後の知らせ ${JSON.stringify(await notice(p))}`);
  expect(status === 200 && (await notice(p)).some((x) => x.includes('保存しました')), '返事が失われた後に保存し直しても、保存できたと出ない');
  expect((await versionCount(T)) === total1 + 1, `返事が失われた後に保存し直したら、版が ${(await versionCount(T)) - total1} つ増えた(1つのはず)`);
});

// ================= D11 =================
// 期待: 2台が同じ図面を開き、先の1台が保存して新しい版ができたあと、遅れた1台が保存すると断られて理由が画面に出る。同時に押しても、片方が成功しもう片方は断られて理由が画面に出る(版は1つだけ増える)。
await S('D11', '2台で同じ図面を同時に保存', async (id) => {
  const T = await pickEditable();
  const edit = async (dev, delta) => bumpUpper(dev.page, delta);
  const open2 = async () => { const tid = (await activeOf(T)).id; return Promise.all([openEdit(id, 'stonebase01', tid), openEdit(id, 'sessaku01', tid)]); };
  let total = await versionCount(T);
  let [a, b] = await open2();
  await edit(a, 0.1); await edit(b, 0.2);
  await save(a.page).click();
  await until('A の保存', () => versionCount(T), (n) => n > total, 20_000);
  await save(b.page).click();
  await b.page.waitForTimeout(2500);
  let mB = await notice(b.page);
  note(id, `A が先に保存、あとから B(古い画面): 増えた版 ${(await versionCount(T)) - total}、B の知らせ ${JSON.stringify(mB)}`);
  await shot(b, id, 'B-stale-save');
  expect((await versionCount(T)) - total === 1 && mB.some((x) => !x.includes('保存しました')), `古い画面からの保存が断られて理由が出る形になっていない(B ${JSON.stringify(mB)})`);
  await a.close(); await b.close();
  total = await versionCount(T);
  [a, b] = await open2();
  await edit(a, 0.1); await edit(b, 0.2);
  await Promise.all([a, b].map((d) => save(d.page).click()));
  await b.page.waitForTimeout(3000);
  const [mA, mB2] = [await notice(a.page), await notice(b.page)];
  const added = (await versionCount(T)) - total;
  const active = (await sql(`select count(*)::int as c from "PartMeasurementTemplate" where fhincd = $1 and "processGroup" = $2 and "isActive"`, [T.fhincd, T.pg]))[0].c;
  const last = await sql(`select t.version, t."isActive" as a, (i."upperLimit" - i."nominalValue")::float8 as u, t."createdAt" from "PartMeasurementTemplate" t join "PartMeasurementTemplateItem" i on i."templateId" = t.id and i."sortOrder" = 0 where t.fhincd = $1 and t."processGroup" = $2 order by t.version desc limit 3`, [T.fhincd, T.pg]);
  note(id, `同時に保存: 増えた版 ${added}、有効な版 ${active}、A ${JSON.stringify(mA)}、B ${JSON.stringify(mB2)}、できた版(新しい順) ${JSON.stringify(last.map((r) => [r.version, r.a, Number(r.u.toFixed(3)), r.createdAt]))}`);
  await shot(a, id, 'A-simul'); await shot(b, id, 'B-simul');
  expect(active === 1, `有効な版が ${active} つ`);
  const ok = [mA, mB2].filter((m) => m.some((x) => x.includes('保存しました'))).length;
  const refused = [mA, mB2].filter((m) => m.length > 0 && !m.some((x) => x.includes('保存しました'))).length;
  expect(added === 1 && ok === 1 && refused === 1, `同時に保存したら、片方が成功しもう片方は断られて理由が出る形になっていない(増えた版 ${added}、A ${JSON.stringify(mA)}、B ${JSON.stringify(mB2)})`);
});

// ================= D6 =================
// 期待: 「図面を登録」で小さな PNG を登録すると図面ができ、登録の後もサーバーが落ちない(502 が出たら不合格)。「名称」で名前を変えられる。 テンプレートの図面を別の図面に替えて保存すると新しい版が替えた図面を指し、図面の名前を変えると、その図面を使うテンプレートの一覧の図面名にも反映される。 サーバーが落ちたら画像が消えることがあるので、他の番号より後に流す。
await S('D6', '図面の登録・名前の変更・差し替え', async (id) => {
  const dev = await openLibrary(id);
  const p = dev.page;
  const name = `${TEST_PREFIX}図面 ${String(Date.now()).slice(-6)}`;
  await p.getByRole('button', { name: '図面を登録' }).first().click();
  const dlg = p.getByRole('dialog');
  await dlg.locator('input[type=file]').setInputFiles({ name: 'review-test.png', mimeType: 'image/png', buffer: makePng() });
  await dlg.getByAltText('選択中の図面プレビュー').waitFor({ timeout: 15_000 });
  await dlg.getByLabel('図面名').fill(name);
  const t0 = Date.now();
  await dlg.getByRole('button', { name: '図面を登録' }).click();
  const [v] = await until('図面が DB に出る', () => sql(`select id, "drawingImageRelativePath" as path from "PartMeasurementVisualTemplate" where name = $1`, [name]), (r) => r.length === 1, 20_000);
  timeObs(id, '図面を登録して DB に出るまで', t0);
  expect(Boolean(v.path), '登録した図面に画像のパスが無い');
  // 登録の後、40秒の間、サーバーが応答し続けるか(裏の文字読み取りが始まる)
  let down = 0;
  for (let i = 0; i < 40; i++) { if (!(await p.evaluate(() => fetch('/api/system/deploy-status', { cache: 'no-store' }).then((r) => r.ok).catch(() => false)))) down += 1; await p.waitForTimeout(1000); }
  expect(down === 0, `図面の登録の後、サーバーが応答しない時間があった(40回の確認のうち ${down} 回失敗。502 は events.jsonl)`);
  await p.getByLabel('図面名で検索').first().fill(TEST_PREFIX);
  const row = p.locator('table[aria-label="図面ライブラリ"] tbody tr').filter({ hasText: name.slice(-6) }).first();
  await row.waitFor({ timeout: 15_000 });
  const rename = async (row2, to) => { await row2.getByRole('button', { name: '名称' }).click(); await p.getByRole('dialog').getByLabel('図面名').fill(to); await p.getByRole('dialog').getByRole('button', { name: '名称を保存' }).click(); };
  await rename(row, `${name}(名称変更)`);
  await until('名称変更', async () => (await sql(`select name from "PartMeasurementVisualTemplate" where id = $1`, [v.id]))[0].name, (n) => n === `${name}(名称変更)`, 15_000);
  // 差し替え: 自分で作ったテンプレートの図面を、いま登録した図面(丸数字の案が無い)に替える
  const free = await freeVisual();
  const other = { id: v.id, name: `${name}(名称変更)` };
  await dev.goto(`${LIB}/create?visualTemplateId=${free.id}&processGroup=grinding`);
  const made = await fillAndSave(id, dev);
  await dev.goto(`${LIB}/templates/${made.id}/edit`);
  const q = dev.page;
  q.on('dialog', (d) => { void d.accept(); });
  await q.getByRole('button', { name: '図面ソースを選択' }).click();
  const pick = q.getByRole('dialog', { name: '図面ソース選択' });
  await pick.getByPlaceholder('図面名で絞り込み').fill(name);
  await q.waitForTimeout(1500);
  await pick.getByRole('button', { name: other.name }).first().click();
  // 差し替えた図面の画像が出るまで待つ
  const box = await until('差し替えた図面', () => q.locator('img').first().boundingBox({ timeout: 2_000 }).catch(() => null), (b) => b?.width > 100, 20_000);
  await q.getByRole('button', { name: '丸数字' }).first().click();
  await q.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.3);
  await q.getByLabel('名称', { exact: true }).selectOption('全長');
  for (const [label, value] of [['基準値', '100'], ['上限公差', '0.1'], ['下限公差', '-0.1']]) { await q.getByLabel(label).fill(value); await q.keyboard.press('Tab'); await q.waitForTimeout(200); }
  await blur(q);
  await q.waitForTimeout(500);
  await save(q).click();
  const [nv] = await until('差し替えた版', () => sql(`select version, "visualTemplateId" as vid from "PartMeasurementTemplate" where fhincd = $1 and "isActive"`, [made.fhincd]), (r) => r[0]?.version > made.version, 20_000);
  expect(nv.vid === other.id, '差し替えて保存したのに、新しい版が選んだ図面を指していない');
  // 名前の変更が、その図面を使うテンプレートの一覧の図面名に出るか
  await dev.goto(LIB);
  const r = dev.page;
  await r.getByLabel('図面名で検索').first().fill(name);
  await rename(r.locator('table[aria-label="図面ライブラリ"] tbody tr').filter({ hasText: name.slice(-6) }).first(), `${name}(名称試し)`);
  await r.getByLabel('品番', { exact: true }).fill(made.fhincd);
  await until('一覧の図面名', () => bodyText(r), (t) => t.includes(`${name}(名称試し)`), 15_000);
});

// ================= D12(#3299) =================
/** 作成・編集画面の上の帯が2段で、各段が1行に収まり、文字がはみ出していないか(e2e/helpers/inspectionDrawingCreateHeaderLayout.ts と同じ見方) */
const headerNg = (p) => p.getByTestId('inspection-drawing-create-header-band').evaluate((band) => {
  const ng = [];
  const rows = ['inspection-drawing-create-header-first-row', 'inspection-drawing-create-toolbar-slot'].map((t) => band.querySelector(`[data-testid="${t}"]`));
  for (const [i, row] of rows.entries()) {
    if (!row || !row.getBoundingClientRect().height) { ng.push(`${i + 1}段目が無い`); continue; }
    for (const g of [row, ...row.querySelectorAll('.flex-wrap')]) {
      const c = [...g.children].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0).map((r) => r.y + r.height / 2);
      if (c.length && Math.max(...c) - Math.min(...c) > 4) ng.push(`${i + 1}段目が折り返している`);
      if (g.scrollWidth - g.clientWidth > 1) ng.push(`${i + 1}段目がはみ出している`);
    }
    for (const e of row.querySelectorAll('*')) if (e.clientWidth && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && e.scrollWidth - e.clientWidth > 1) ng.push(`文字が欠けている: ${e.textContent.trim().slice(0, 20)}`);
  }
  if (band.scrollWidth - band.clientWidth > 1) ng.push('帯がはみ出している');
  if (band.children[0].getBoundingClientRect().bottom > band.children[1].getBoundingClientRect().top) ng.push('1段目と2段目が重なっている');
  return ng;
});
await S('D12', '資源のまとまりが無いテンプレートに資源を追加', async (id) => {
  const none = `"isActive" and "siblingGroupId" is null and "templateScope" = 'THREE_KEY'`;
  let [t] = await sql(`select id from "PartMeasurementTemplate" where ${none} and fhincd = 'MD005280561' and fkojun = '200' and "resourceCd" = '27M' and "processGroup" = 'CUTTING'`);
  [t] = t ? [t] : await sql(`select t.id from "PartMeasurementTemplate" t where ${none} and "resourceCd" <> '__LEGACY__' and "visualTemplateId" is not null and fhincd not like 'KS%' and fhincd not like $1 and exists (select 1 from "PartMeasurementTemplateItem" i where i."templateId" = t.id) order by "updatedAt" desc limit 1`, [`${TEST_PREFIX}%`]);
  if (!t) throw new Error('流せず: 資源のまとまりが無い有効なテンプレートが無い');
  const dev = await openEdit(id, 'stonebase01', t.id);
  const p = dev.page;
  await p.setViewportSize({ width: 1920, height: 1080 });
  const add = p.getByRole('button', { name: '＋ 資源追加' });
  const chips = add.locator('xpath=../..').locator(':scope > span[title]');
  const scope = p.getByRole('group', { name: '保存範囲' });
  const before = await chips.count();
  expect((await scope.count()) === 0, '追加の前から「保存範囲」が出ている');
  await add.click();
  const panel = p.getByRole('dialog', { name: '資源追加' });
  const boxes = panel.getByRole('checkbox');
  const index = await until('選べる資源', async () => { for (let i = 0; i < (await boxes.count()); i++) if ((await boxes.nth(i).isEnabled()) && !(await boxes.nth(i).isChecked())) return i + 1; return 0; }, Boolean, 15_000);
  await boxes.nth(index - 1).check();
  await panel.getByRole('button', { name: '追加', exact: true }).click();
  await panel.waitFor({ state: 'detached', timeout: 30_000 });
  await scope.waitFor({ timeout: 15_000 }).catch(() => {});
  await shot(dev, id, 'resource-added');
  const want = before + (process.argv.includes(`EXPECT_FAIL=${id}`) ? 2 : 1);
  softExpect((await chips.count()) === want, `資源の札が ${await chips.count()} 個(期待 ${want} 個)`);
  softExpect((await scope.count()) === 1, '追加の後に「保存範囲」が出ない');
  const ng = await headerNg(p);
  softExpect(!ng.length, `帯が2段に収まらない: ${[...new Set(ng)].join(' / ')}`);
  const added = (await chips.last().locator('b').innerText()).trim();
  const [{ gid }] = await sql(`select "siblingGroupId" as gid from "PartMeasurementTemplate" where id = $1`, [t.id]);
  expect(gid, 'DB の元のテンプレートに siblingGroupId が付いていない');
  const [{ n }] = await sql(`select count(*)::int as n from "PartMeasurementTemplate" where "siblingGroupId" = $1 and "resourceCd" = $2 and "isActive"`, [gid, added]);
  expect(n === 1, `資源 ${added} の有効なテンプレートが同じまとまりに ${n} 件`);
});

// ================= D13(#3916) =================
await S('D13', 'ブラウザの「戻る」: 作成中の確認と、配膳の「ほかの画面」の窓', async (id) => {
  const dev = await openLibrary(id);
  const p = dev.page;
  await p.locator('table[aria-label="図面ライブラリ"] a[title$="で新規作成"]').first().click();
  const field = p.getByLabel('品番', { exact: true });
  await until('作成画面', () => p.url(), (u) => u.includes('/inspection/create'), 30_000);
  const typed = `KS${Date.now()}`;
  await field.fill(typed);
  await blur(p);
  const MESSAGE = '保存されていない変更があります。保存せずに移動しますか？';
  const want = process.argv.includes(`EXPECT_FAIL=${id}`) ? `${MESSAGE}x` : MESSAGE;
  const back = async (answer) => {
    let message = null;
    const handler = (d) => { message = d.message(); void d[answer](); };
    p.once('dialog', handler);
    await p.evaluate(() => history.back());
    await until('確認の表示', async () => message, Boolean, 10_000).catch(() => {});
    p.off('dialog', handler);
    expect(message === want, `「戻る」の確認が ${message ?? '出ない'}`);
  };
  for (const n of [1, 2]) {
    await back('dismiss');
    await p.waitForTimeout(500);
    expect(p.url().includes('/inspection/create') && (await field.inputValue()) === typed, `取り消し${n}回目の後、画面か入力が残っていない`);
  }
  await back('accept');
  await until('一覧へ戻る', () => new URL(p.url()).pathname, (path) => path === LIB, 10_000);
  // 配膳
  await p.setViewportSize({ width: 390, height: 844 });
  await dev.goto('/kiosk/purchase-order-lookup');
  await dev.page.locator('button, a').filter({ hasText: /^\s*配膳\s*$/ }).first().click();
  await until('配膳の画面', () => p.url(), (u) => u.includes('/kiosk/mobile-placement'), 15_000);
  for (const n of [1, 2, 3]) {
    await p.getByRole('button', { name: 'ほかの画面' }).click();
    await p.getByRole('dialog').waitFor({ timeout: 10_000 });
    await p.evaluate(() => history.back());
    await until(`${n}回目の「戻る」で窓が閉じる`, () => p.getByRole('dialog').count(), (c) => c === 0, 10_000);
    await p.waitForTimeout(500);
    expect(new URL(p.url()).pathname === '/kiosk/mobile-placement', `${n}回目の「戻る」でハブから離れた(${new URL(p.url()).pathname})`);
  }
  await shot(dev, id, 'mobile-hub');
});

await closeAll();
finish('inspection-drawing-review');
