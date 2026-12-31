// 閲覧タブレット(aiwa)の自主検査と検査図面の総点検(V1〜)。見つけて証拠を残すだけで、アプリは直さない。
// 使い方: site.sh run <この台本の絶対パス> [V1 V2 …](番号を付けるとその番号だけ。どの番号も単独で流せる)。
// 使う製造order・図面・社員は、すべて条件で DB と一覧から選ぶ。選べない番号は「流せず」(理由つきで落とす)。
// 端末は aiwa(800x1280・指)。実機の Android は接続の種類を wifi と答えるので、同じ答えを返す(でないと端末の送信待ちが動かない)。
import fs from 'node:fs';
import { hasConflict, kioskNotices, simultaneousSaveError } from './entry-conflict.mjs';
import { deviceOf } from '../terminals.mjs';
import { INSPECTIONS, activeOf, closeAll, confirmCount, confirmed, dbValue, finish, itemsOf, ngValue, notices, okValue, openDevice, pickEditable, pointButton, sql, until, versionCount } from './lib.mjs';
import { S, bodyText, expect, note, obs, shot, softExpect, timed, timeObs } from './review-lib.mjs';

const TAB = '/kiosk/viewer/self-inspection';
const DRAW = '/kiosk/viewer/inspection-drawing';
const { width: W, height: H } = deviceOf('aiwa'); // devices.json の大きさ(縦向き)。縦横の切り替えに使う
const PORTRAIT = { width: W, height: H };
const LANDSCAPE = { width: H, height: W };

// ---- 端末 ----
async function openTablet(path, id) {
  const dev = await openDevice('aiwa', path);
  const context = dev.terminal.context;
  // 実機(Android)は接続の種類を wifi と答える。ブラウザの既定は答えが無いので、同じ答えを返す
  await context.addInitScript(() => {
    const connection = new EventTarget();
    connection.type = 'wifi';
    Object.defineProperty(Navigator.prototype, 'connection', { configurable: true, get: () => connection });
  });
  dev.net = [];
  const t0 = Date.now();
  dev.netT0 = t0;
  context.on('response', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/')) dev.net.push({ ms: Date.now() - t0, method: r.request().method(), status: r.status(), path: u.pathname + (u.search ? '?' + u.search.slice(1, 80) : '') });
  });
  await dev.reopen(path);
  return dev;
}
const keyOf = (p, ch) => p.locator('.tsi-keys button').filter({ hasText: new RegExp(`^${ch}$`) }).first();
async function typeQuery(p, text) {
  if (!(await p.locator('.tsi-keys').count())) await p.getByLabel('製造order / 製番 / 品番', { exact: true }).click();
  for (const ch of text.toUpperCase()) await keyOf(p, ch).click();
}
const listRows = (p) => p.locator('.tsi-row').evaluateAll((rs) => rs.map((r) => ({
  text: r.innerText.replace(/\s+/g, ' '),
  resource: r.querySelector('.tsi-row-resource b')?.textContent?.trim(),
  part: r.querySelector('.tsi-row-part small')?.textContent?.trim(),
  order: r.querySelector('.tsi-row-order small')?.textContent?.trim(),
  stage: r.querySelector('.tsi-row-stage em')?.textContent?.trim(),
  count: r.querySelector('b:last-child')?.textContent?.trim()
})));
const settle = (p) => until('一覧の読込', () => bodyText(p), (t) => !t.includes('読込中'), 30_000);
const overflowX = (p) => p.evaluate(() => ({ doc: document.documentElement.scrollWidth - document.documentElement.clientWidth, body: document.body.scrollWidth - document.body.clientWidth }));

// ---- 値と DB ----
const worker = async () => (await sql(`select count(*)::int as n from "SelfInspectionMeasurementActorAuthentication"`))[0].n;
const sessionsFor = (order, rc) => sql(`select id from "SelfInspectionSession" where "productNo" = $1 and "resourceCd" = $2`, [order, rc]);

const entryValues = (sid) => sql(`select e."entryIndex" as i, e."persistenceStatus" as st, (select v.value::float8 from "SelfInspectionMeasurementValue" v join "PartMeasurementTemplateItem" t on t.id = v."templateItemId" where v."entryId" = e.id order by t."sortOrder" limit 1) as v from "SelfInspectionLotEntry" e where e."sessionId" = $1 order by 1`, [sid]);

// ---- 自主検査の画面の部品 ----
const slotButtons = (p) => p.locator('.tsi-slots button[aria-label$="件目"]');
const pointButtons = (p) => p.getByRole('group', { name: '測定点の一覧' }).getByRole('button');
const saveBtn = (p) => p.getByRole('button', { name: '入力を保存' });
const completeBtn = (p) => p.getByRole('button', { name: '自主検査を完了' });
const keypad = (p) => p.getByRole('group', { name: '数字キー' });
const keypadKey = (p, ch) => keypad(p).getByRole('button', { name: ch === '-' ? '−' : ch, exact: true });
async function typeValue(p, value) {
  for (const ch of String(value)) await keypadKey(p, ch).click();
}
/** 点 index に値を入れて「次へ」で確定。公差外なら確認の窓で「公差外のまま進む」 */
async function commitPoint(p, index, value, { ng = false } = {}) {
  await pointButtons(p).nth(index).click();
  await typeValue(p, value);
  await keypad(p).getByRole('button', { name: '次へ' }).click();
  if (ng) await p.getByRole('dialog').getByRole('button', { name: '公差外のまま進む' }).click();
}
/** 今の入力件の全部の点に値を入れる(1つ目は first があればその値) */
async function fillEntry(p, items, { first, ng = false } = {}) {
  for (let i = 0; i < items.length; i++) {
    await commitPoint(p, i, i === 0 && first !== undefined ? first : okValue(items[i]), { ng: ng && i === 0 });
    await p.waitForTimeout(150);
  }
}
async function pickWorker(dev, id) {
  const p = dev.page;
  const gate = p.locator('.tsi-gate');
  await gate.waitFor({ timeout: 30_000 });
  await until('作業者の一覧', () => gate.locator('button.tsi-btn').count(), (k) => k > 0, 30_000);
  const names = await gate.locator('button.tsi-btn').allInnerTexts();
  const name = names[0];
  await timed(id, '作業者の名前を押して入力できるまで', async () => {
    await gate.locator('button.tsi-btn').first().click();
    await gate.waitFor({ state: 'detached', timeout: 30_000 });
  });
  return { name, choices: names.length };
}

/** 一覧から新しい検査を始める。候補は DB のテンプレ(全数検査・点が items の範囲・数値だけ)から探し、一覧に出た行でまだ検査が無いものを選ぶ */
async function startNew(dev, id, { items: [lo, hi], maxSlots = 5, minSlots = 1 }) {
  const p = dev.page;
  const tpls = await sql(`select t.fhincd, t."resourceCd" as rc, count(i.id)::int as n from "PartMeasurementTemplate" t join "PartMeasurementTemplateItem" i on i."templateId" = t.id
    where t."isActive" and t."templateScope" = 'THREE_KEY' and t."selfInspectionMode" = 'FULL' and t.fhincd ~ '^[0-9A-Z-]{3,14}$' group by t.id
    having count(i.id) between $1 and $2 and bool_and(i."valueKind" = 'NUMERIC' and i."lowerLimit" is not null and i."upperLimit" > i."lowerLimit") order by t.id limit 30`, [lo, hi]);
  for (const t of tpls) {
    await p.getByRole('button', { name: 'クリア' }).click();
    await typeQuery(p, t.fhincd);
    await p.getByRole('button', { name: 'しまう' }).click();
    await p.getByLabel('資源CD', { exact: true }).fill(t.rc);
    await p.waitForTimeout(1200);
    await settle(p);
    const seen = await listRows(p);
    obs(id, { kind: 'probe', fhincd: t.fhincd, rc: t.rc, rows: seen.length, stages: [...new Set(seen.map((r) => r.stage))] });
    const found = (await listRows(p)).filter((r) => r.part === t.fhincd && r.resource === t.rc && r.order && !/再開|入力中|検査員|記録確認/.test(r.stage ?? ''));
    for (const f of found) {
      if ((await sessionsFor(f.order, t.rc)).length) continue;
      note(id, `候補: 点 ${t.n}、資源 ${t.rc}(品番・製造order は記録しない)`);
      await p.locator('.tsi-row').filter({ hasText: f.order }).filter({ has: p.locator('.tsi-row-resource b', { hasText: new RegExp(`^${t.rc}$`) }) }).first().click();
      const dlg = p.getByRole('dialog');
      await dlg.getByText('検査方法を選択').first().waitFor({ timeout: 15_000 });
      const sel = dlg.locator('select');
      if ((await sel.count()) && (await sel.first().isEnabled())) await sel.first().selectOption(t.rc);
      await shot(dev, id, 'method-dialog');
      await dlg.getByRole('button', { name: 'デジタル入力' }).click();
      await p.waitForURL(/self-inspection\/sessions\//, { timeout: 30_000 });
      const sid = p.url().match(/sessions\/([^/?]+)/)[1];
      await p.locator('.tsi-gate').waitFor({ timeout: 30_000 });
      const slots = await sql(`select count(*)::int as n from "SelfInspectionSession" where id = $1`, [sid]);
      const required = await until('入力件の数', async () => slotButtons(p).count().catch(() => 0), (n) => n >= 1, 15_000).catch(() => 0);
      if (required > maxSlots || required < minSlots) { note(id, `入力件が ${required} 件(${minSlots}〜${maxSlots} の外)なので別の候補を探す`); await dev.goto(TAB); await settle(p); break; }
      return { sid, order: f.order, rc: t.rc, fhincd: t.fhincd, slots: Math.max(required, slots.length ? 1 : 1) };
    }
  }
  throw new Error(`流せず: 条件(点 ${lo}〜${hi} 個の数値だけの全数検査テンプレで、入力件 ${maxSlots} 以下、まだ検査が無い製造order)に合う候補が一覧に見つからない(テンプレ ${tpls.length} 件を調べた)`);
}

// ================= V1 =================
// 期待: 何も絞らないと仕掛中の検査が出る。資源のボタンで絞れてもう一度押すと戻る。資源CDの入力と品番の検索で結果が変わり、0件のときは何かの案内が出る。縦・横のどちらでも崩れない。サーバーに断られたときは理由が出る。
await S('V1', '自主検査の一覧(検索・資源・0件・断られたとき・縦横)', async (id) => {
  const dev = await openTablet(TAB, id);
  const p = dev.page;
  await timed(id, '一覧を開いて行が出るまで', () => p.locator('.tsi-row').first().waitFor({ timeout: 60_000 }));
  await settle(p);
  const all = await listRows(p);
  note(id, `何も絞らない一覧: ${all.length} 行、段階 ${JSON.stringify([...new Set(all.map((r) => r.stage))])}`);
  const [{ n: wip }] = await sql(`select count(*)::int as n from "SelfInspectionSession" where "completedAt" is null and "invalidatedAt" is null and "supersededAt" is null`);
  note(id, `DB の仕掛中 ${wip} 件`);
  await shot(dev, id, 'list-portrait');
  note(id, `縦のはみ出し ${JSON.stringify(await overflowX(p))}`);
  await p.setViewportSize(LANDSCAPE);
  await p.waitForTimeout(500);
  await shot(dev, id, 'list-landscape');
  note(id, `横のはみ出し ${JSON.stringify(await overflowX(p))}`);
  await p.setViewportSize(PORTRAIT);
  // 資源のボタン
  const chips = p.locator('.tsi-resources button');
  const chipTexts = await chips.allInnerTexts();
  note(id, `資源のボタン ${JSON.stringify(chipTexts.map((t) => t.replace(/\s+/g, ' ')))}`);
  if (chipTexts.length > 1) {
    const code = chipTexts[1].trim().split(/\s+/)[0];
    await timed(id, '資源のボタンを押して行が絞れるまで', async () => {
      await chips.nth(1).click();
      await until('絞り込み', async () => (await listRows(p)).every((r) => r.resource === code), Boolean, 5_000);
    });
    const shown = await listRows(p);
    expect(shown.length > 0 && shown.every((r) => r.resource === code), `資源 ${code} のボタンで絞ったのに別の資源が混ざる、または0行`);
    await chips.nth(1).click();
    await until('戻す', async () => (await listRows(p)).length === all.length, Boolean, 5_000).catch(() => { throw new Error('期待外: もう一度押しても元の行数に戻らない'); });
  }
  // 資源CDの入力
  const rc = (all.find((r) => r.resource) ?? {}).resource;
  await timed(id, '資源CDを入れて結果が出るまで', async () => {
    await p.getByLabel('資源CD', { exact: true }).fill(rc);
    await settle(p);
    await p.waitForTimeout(800);
  });
  const byRc = await listRows(p);
  note(id, `資源CD ${rc} の結果 ${byRc.length} 行、ページ送り ${await p.getByRole('button', { name: '次のページ' }).count()}`);
  await shot(dev, id, 'list-resource');
  const next = p.getByRole('button', { name: '次のページ' });
  if ((await next.count()) && (await next.isEnabled())) {
    const first = byRc[0]?.text;
    await timed(id, '次のページを押して行が変わるまで', async () => { await next.click(); await until('2ページ目', async () => (await listRows(p))[0]?.text !== first, Boolean, 15_000); });
    await p.getByRole('button', { name: '前のページ' }).click();
    await until('1ページ目', async () => (await listRows(p))[0]?.text === first, Boolean, 15_000).catch(() => { throw new Error('期待外: 前のページを押しても1ページ目に戻らない'); });
  } else note(id, 'ページ送りが出る検索が見つからない(資源CDだけでは出ない)');
  // 0件
  await p.getByRole('button', { name: 'クリア' }).click();
  await typeQuery(p, 'ZZZZ99');
  await p.waitForTimeout(1500);
  await settle(p);
  const none = await listRows(p);
  const text = await bodyText(p);
  note(id, `0件の検索: ${none.length} 行。画面の文字(行の外)「${text.replace(/自主検査|三島|仙台|戻る|クリア|記録確認・承認|[0-9A-Z-]|すべて|しまう|1字消す/g, '').trim().slice(0, 120)}」`);
  await shot(dev, id, 'list-zero');
  softExpect(none.length > 0 || /ありません|見つかりません|0件|候補/.test(text), '検索結果が0件のとき、画面に何も案内が出ない');
  await p.getByRole('button', { name: 'しまう' }).click();
  // 断られたとき: 検索の要求を 409 で返す
  await p.getByRole('button', { name: 'クリア' }).click();
  await p.route('**/api/part-measurement/self-inspection/local-data', (route) => {
    if (route.request().postDataJSON()?.target?.kind === 'schedule') return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ message: '端末の拠点が設定されていません', code: 'SITE_REQUIRED' }) });
    return route.continue();
  });
  const rc2 = (chipTexts[chipTexts.length - 1] ?? '').trim().split(/\s+/)[0] || '588';
  await p.getByLabel('資源CD', { exact: true }).fill(rc2);
  await p.waitForTimeout(2500);
  const refused = await listRows(p);
  const refusedText = await bodyText(p);
  note(id, `検索を 409 で断られたとき: ${refused.length} 行、alert ${JSON.stringify(await p.locator('[role=alert]').allInnerTexts())}、文字に「断/失敗/エラー/できません」 ${/断|失敗|エラー|できません|設定/.test(refusedText)}`);
  await shot(dev, id, 'list-refused-409');
  await p.unroute('**/api/part-measurement/self-inspection/local-data');
  obs(id, { kind: 'net', requests: dev.net.slice(0, 40) });
});

// ================= V2 =================
// 期待: 一覧で製造orderを探し、検査方法の窓でデジタル入力→作業者の名前→公差内の値を全点に入れて保存→全件保存して完了。DB に確定が入り、完了で一覧に戻る。
await S('V2', '自主検査: 開始→作業者→入力→保存→完了', async (id) => {
  const dev = await openTablet(TAB, id);
  const p = dev.page;
  await p.locator('.tsi-row').first().waitFor({ timeout: 60_000 });
  const c = await timed(id, '新しい検査を一覧から始める(検索から測定画面まで)', () => startNew(dev, id, { items: [2, 4] }));
  await shot(dev, id, 'session-before-worker');
  const w = await pickWorker(dev, id);
  note(id, `作業者の選択肢 ${w.choices} 人`);
  const items = await itemsOf(c.sid);
  const n = await slotButtons(p).count();
  note(id, `点 ${items.length}、入力件 ${n}`);
  await shot(dev, id, 'session-after-worker');
  expect((await bodyText(p)).includes(w.name), '作業者の名前が見出しに出ない');
  for (let i = 0; i < n; i++) {
    await slotButtons(p).nth(i).click();
    await fillEntry(p, items);
    if (i === 0) await shot(dev, id, 'entry-filled');
    const t0 = Date.now();
    await saveBtn(p).click();
    await until(`${i + 1}件目の保存`, () => confirmed(c.sid), (k) => k >= i + 1, 15_000);
    timeObs(id, `${i + 1}件目を保存して DB に出るまで`, t0);
  }
  await p.waitForTimeout(800);
  await shot(dev, id, 'all-saved');
  expect(!(await completeBtn(p).isDisabled()), '全件保存後も完了ボタンが押せない');
  await timed(id, '完了ボタンを押して一覧へ戻るまで', async () => {
    await completeBtn(p).click();
    await p.waitForURL((u) => !u.pathname.includes('/sessions/'), { timeout: 15_000 });
  });
  await until('一覧に検査員待ち', async () => (await listRows(p)).find((r) => r.order === c.order)?.stage, (st) => /検査員/.test(st ?? ''), 20_000)
    .catch(async () => { throw new Error(`期待外: 完了後の一覧の段階が「検査員…」にならない(${JSON.stringify((await listRows(p)).find((r) => r.order === c.order))})`); });
  const [s] = await sql(`select "recordApprovalWorkflowStartedAt" as w, "decisionWorkflow" as d from "SelfInspectionSession" where id = $1`, [c.sid]);
  note(id, `完了後の DB: 工程の流れ ${s.d}、検査員測定の開始 ${s.w ? 'あり' : 'なし'}`);
  expect(s.w !== null, '完了を押したのに DB の検査が検査員測定の段階にならない');
});


/** 新しい検査を始めて作業者を選ぶ(どの番号も、自分の検査を自分で作る) */
async function begin(id, spec = { items: [2, 4] }) {
  const dev = await openTablet(TAB, id);
  const p = dev.page;
  await p.locator('.tsi-row').first().waitFor({ timeout: 60_000 });
  const c = await startNew(dev, id, spec);
  const w = await pickWorker(dev, id);
  const items = await itemsOf(c.sid);
  const n = await slotButtons(p).count();
  note(id, `新しく始めた検査: 点 ${items.length}、入力件 ${n}、作業者 ${w.name.length} 文字`);
  return { dev, p, sid: c.sid, c, items, n };
}
const saidOf = async (p) => ({
  alerts: await notices(p),
  badge: await p.getByTestId('self-inspection-autosave-badge').innerText({ timeout: 400 }).catch(() => '(札なし)')
});

// ================= V3 =================
// 期待: 公差外の値は確定すると「公差外の測定値です」が出て、「再入力」で取り消し、「公差外のまま進む」で確認済みになる。未入力の点があると保存が押せない。保存すると DB に確認の記録が残り、画面は次の入力件へ進む。
await S('V3', '自主検査: 公差外・未入力のときの保存', async (id) => {
  const { dev, p, sid, items, n } = await begin(id, { items: [2, 4] });
  const dlg = p.getByRole('dialog');
  await pointButtons(p).nth(0).click();
  await typeValue(p, ngValue(items[0]));
  await keypad(p).getByRole('button', { name: '次へ' }).click();
  await timed(id, '公差外の値を確定してから確認の窓が出るまで', () => dlg.getByText('公差外の測定値です').waitFor({ timeout: 5_000 }))
    .catch(() => { throw new Error('期待外: 公差外の値を確定しても「公差外の測定値です」が出ない'); });
  await shot(dev, id, 'ng-dialog');
  await dlg.getByRole('button', { name: '再入力' }).click();
  await dlg.waitFor({ state: 'detached', timeout: 5_000 });
  expect(await saveBtn(p).isDisabled(), '公差外が未確認のまま「入力を保存」が押せる');
  await typeValue(p, ngValue(items[0]));
  await keypad(p).getByRole('button', { name: '次へ' }).click();
  await dlg.getByRole('button', { name: '公差外のまま進む' }).click();
  // 未入力の点を残したまま
  for (let i = 1; i < items.length - 1; i++) await commitPoint(p, i, okValue(items[i]));
  if (items.length > 2) {
    await p.waitForTimeout(600);
    note(id, `1点を未入力のまま: 保存ボタン ${(await saveBtn(p).isDisabled()) ? '押せない' : '押せる'}、${JSON.stringify(await saidOf(p))}`);
    expect(await saveBtn(p).isDisabled(), '点が未入力のまま「入力を保存」が押せる');
  }
  await commitPoint(p, items.length - 1, okValue(items[items.length - 1]));
  await p.waitForTimeout(500);
  const t0 = Date.now();
  await saveBtn(p).click();
  await until('保存で確定', () => confirmed(sid), (k) => k >= 1, 15_000);
  timeObs(id, '入力を保存を押して DB が確定するまで', t0);
  expect((await sql(`select count(*)::int as n from "SelfInspectionMeasurementValue" v join "SelfInspectionLotEntry" e on e.id = v."entryId" where e."sessionId" = $1 and v."outOfToleranceAcknowledgedAt" is not null`, [sid]))[0].n >= 1, '公差外を確認して保存したのに、DB に確認の記録が無い');
  if (n > 1) await timed(id, '保存して次の入力件へ進むまで', () => until('次の入力件', async () => (await slotButtons(p).evaluateAll((bs) => bs.findIndex((b) => b.getAttribute('aria-pressed') === 'true'))), (i) => i === 1, 10_000));
  await shot(dev, id, 'after-ng-save');
});

// ================= V4 =================
// 期待: 通信が切れている間は保存が通らず、画面に何かの知らせが出て入力は残る。つながり直してから保存し直すと DB に1回だけ入る。サーバーには届いて返事だけが失われたあとに保存し直しても、DB には1回だけ入る。
await S('V4', '自主検査: 通信断と復帰(切れる・返事が来ない)', async (id) => {
  const { dev, p, sid, items, n } = await begin(id, { items: [2, 3], minSlots: 2 });
  await fillEntry(p, items);
  await p.waitForTimeout(1200);
  await dev.setLink('refuse');
  const t0 = Date.now();
  await saveBtn(p).click();
  await p.waitForTimeout(500); // 押した直後の、まだボタンが押せる一瞬を数えない
  const stuck = await until('切れたままの間に知らせが出る・押せるようになる', async () => (await saidOf(p)).alerts.length > 0 && !(await saveBtn(p).isDisabled()), Boolean, 30_000).then(() => true, () => false);
  const off = await saidOf(p);
  note(id, `切れたまま 30 秒待つ: 知らせと操作の復帰 ${stuck ? 'あり' : 'なし(30秒たっても全部押せないまま、知らせも無い)'}`);
  note(id, `切れている間に保存を押した: ${JSON.stringify(off)}、DB の確定 ${await confirmCount(sid, 0)}、ボタン ${(await saveBtn(p).isDisabled()) ? '押せない' : '押せる'}`);
  await shot(dev, id, 'refused-save');
  expect((await confirmCount(sid, 0)) === 0, '切れているのに確定が DB に入った');
  softExpect(off.alerts.length > 0 || (off.badge !== '(札なし)' && !/保存済/.test(off.badge)), `通信が切れている間に保存を押しても、画面に知らせが出ない(${JSON.stringify(off)})`);
  softExpect(stuck, '切れたまま30秒待っても、知らせが出て保存ボタンが押せる状態にならない');
  expect((await pointButtons(p).nth(0).innerText()).length > 0, '切れている間に入力した値が画面から消えた');
  await dev.setLink('ok');
  await p.waitForTimeout(2500);
  note(id, `つながり直して2.5秒後: ${JSON.stringify(await saidOf(p))}、ボタン ${(await saveBtn(p).isDisabled()) ? '押せない' : '押せる'}`);
  const t1 = Date.now();
  if (!(await saveBtn(p).isDisabled())) await saveBtn(p).click();
  await until('つなぎ直した後の保存', () => confirmCount(sid, 0), (k) => k >= 1, 30_000);
  timeObs(id, 'つなぎ直して保存を押して DB に出るまで', t1);
  await p.waitForTimeout(1500);
  expect((await confirmCount(sid, 0)) === 1, `つなぎ直して保存したら確定が ${await confirmCount(sid, 0)} 回入った(1回のはず)`);
  // 返事だけが失われる
  await slotButtons(p).nth(1).click();
  await fillEntry(p, items);
  await p.waitForTimeout(1200);
  await dev.setLink('drop');
  const th = Date.now();
  await saveBtn(p).click();
  await until('返事の無い保存が届く', () => confirmCount(sid, 1), (k) => k >= 1, 20_000);
  const freed = await until('返事が来ないまま、知らせが出る・押せるようになる', async () => (await saidOf(p)).alerts.length > 0 && !(await saveBtn(p).isDisabled()), Boolean, 60_000).then(() => true, () => false);
  note(id, `返事が来ないまま 60 秒まで待つ: 知らせと操作の復帰 ${freed ? 'あり' : 'なし'}(${Math.round((Date.now() - th) / 100) / 10} 秒時点)`);
  softExpect(freed, '返事が来ないまま60秒待っても、知らせが出て保存ボタンが押せる状態にならない');
  const lost = await saidOf(p);
  note(id, `返事が来ないまま ${Math.round((Date.now() - th) / 100) / 10} 秒: ${JSON.stringify(lost)}、ボタン ${(await saveBtn(p).isDisabled()) ? '押せない' : '押せる'}、DB の確定 ${await confirmCount(sid, 1)}`);
  await shot(dev, id, 'dropped-reply');
  await dev.setLink('ok');
  await p.waitForTimeout(3000);
  note(id, `つながり直して3秒後: ${JSON.stringify(await saidOf(p))}`);
  if (!(await saveBtn(p).isDisabled())) { await saveBtn(p).click(); await p.waitForTimeout(3000); }
  note(id, `保存し直した後: ${JSON.stringify(await saidOf(p))}、DB の確定 ${await confirmCount(sid, 1)}`);
  expect((await confirmCount(sid, 1)) === 1, `返事が失われた後に保存し直したら確定が ${await confirmCount(sid, 1)} 回(1回のはず)`);
  // 切れたまま一覧へ戻って、端末の中の写しで開けるか
  await dev.goto(TAB);
  await p.locator('.tsi-row').first().waitFor({ timeout: 30_000 });
  const q = dev.page;
  await q.route('**/api/**', (route) => route.abort());
  await q.reload();
  await timed(id, 'サーバーに届かない状態で一覧を開き直して行が出るまで', () => q.locator('.tsi-row').first().waitFor({ timeout: 20_000 })).catch(() => note(id, 'サーバーに届かない状態では、20秒待っても一覧の行が出ない'));
  note(id, `届かない状態の一覧: ${(await listRows(q)).length} 行`);
  await shot(dev, id, 'list-unreachable');
  await q.unroute('**/api/**');
  await timed(id, '届くようになってから、押さずに一覧が最新になるまで', () => until('最新', async () => (await listRows(q)).length, (k) => k >= 1, 45_000)).catch(() => {});
});

// ================= V5 =================
// 期待: 同じ検査を閲覧タブレットとキオスクで同時に開き、同じ入力件を保存すると、片方だけが通り、もう片方は理由が画面に出る(確定は1回だけ)。
await S('V5', '自主検査: キオスクと同時に同じ入力件を保存', async (id) => {
  const { dev, p, sid, items } = await begin(id, { items: [2, 3], minSlots: 2 });
  const kiosk = await openDevice('sessaku01', `${INSPECTIONS}/sessions/${sid}`);
  const k = kiosk.page;
  await k.getByText('測定者NFCタグをスキャン').waitFor({ timeout: 60_000 });
  const [emp] = await sql(`select "nfcTagUid" as uid from "Employee" where status = 'ACTIVE' and "nfcTagUid" is not null order by "employeeCode" limit 1 offset 1`);
  await kiosk.tap(emp.uid);
  await k.getByText('測定者NFCタグをスキャン').waitFor({ state: 'detached', timeout: 30_000 });
  const kioskFill = async (idx, first) => {
    await k.locator('[data-self-inspection-entry-slots] button').nth(idx).click();
    for (let i = 0; i < items.length; i++) {
      await pointButton(k, i + 1).click();
      await k.getByLabel('測定値（直接入力）').fill(String(i === 0 ? first : okValue(items[i])));
    }
  };
  const kioskSave = () => k.getByRole('button', { name: '入力を保存' });
  // 1) 先にキオスクが入力(下書きが自動で保存される)、あとからタブレットが同じ入力件を保存
  const [early, lateValue, kioskValue, tabletValue] = [0.3, 0.7, 0.2, 0.8].map((f) => okValue(items[0], f));
  if (early === lateValue || kioskValue === tabletValue) throw new Error('流せず: 丸め後の測定値で端末を区別できない');
  await kioskFill(0, early);
  await until('キオスクの下書き', () => entryValues(sid), (rows) => rows.some((r) => r.i === 0 && r.st === 'DRAFT' && r.v === early), 15_000);
  await fillEntry(p, items, { first: lateValue });
  await saveBtn(p).click();
  await until('期待外: タブレットの競合通知', () => notices(p), hasConflict, 15_000);
  const late = await saidOf(p);
  note(id, `キオスクが先に入力、あとからタブレットが保存: 確定 ${await confirmCount(sid, 0)} 回、タブレット ${JSON.stringify(late)}、ボタン ${(await saveBtn(p).isDisabled()) ? '押せない' : '押せる'}`);
  await shot(dev, id, 'tablet-late');
  softExpect((await confirmCount(sid, 0)) === 0, `あとからのタブレットの保存が断られて理由が出る形になっていない(確定 ${await confirmCount(sid, 0)} 回、${JSON.stringify(late)})`);
  const bodyNow = await bodyText(p);
  note(id, `タブレットの画面に「競合」の文字: ${bodyNow.includes('競合')}`);
  await kioskSave().click();
  await until('キオスクの保存', () => confirmCount(sid, 0), (x) => x >= 1, 15_000);
  expect((await confirmCount(sid, 0)) === 1 && (await dbValue(sid, 1, { saved: true })) === early, '1件目がキオスクの入力値で1回だけ確定されていない');
  // 2) 2件目を同時に保存
  await p.reload();
  await pickWorker(dev, id);
  await slotButtons(p).nth(1).click();
  await kioskFill(1, kioskValue);
  await fillEntry(p, items, { first: tabletValue });
  const readNotices = () => Promise.all([notices(p), kioskNotices(k)]);
  if ((await readNotices()).some(hasConflict)) throw new Error('流せず: 同時保存の前に競合が出ている');
  await Promise.all([saveBtn(p).click(), kioskSave().click()]);
  await until('期待外: 2件目の確定', () => confirmCount(sid, 1), (x) => x >= 1, 15_000);
  const [tablet, kioskMessages] = await until('期待外: 同時保存の競合通知', readNotices,
    ([a, b]) => hasConflict(a) || hasConflict(b), 15_000);
  const count = await confirmCount(sid, 1);
  const error = simultaneousSaveError({
    entries: await entryValues(sid), count,
    tablet: { value: tabletValue, messages: tablet },
    kiosk: { value: kioskValue, messages: kioskMessages }
  });
  note(id, `同時に保存(2件目): 確定 ${count} 回、タブレット ${JSON.stringify(tablet)}、キオスク ${JSON.stringify(kioskMessages)}`);
  await shot(dev, id, 'simul-tablet');
  await shot(kiosk, id, 'simul-kiosk');
  expect(!error, error);
});

// ================= 検査図面 =================
const strip = (p) => p.getByRole('group', { name: '測定点一覧' }).getByRole('button');
const saveD = (p) => p.getByRole('button', { name: /^保存/ }).filter({ hasNotText: '保存して' }).first();
const tplSection = (p) => p.locator('section[aria-label="テンプレート"]');
const tplRows = (p) => tplSection(p).locator('a', { hasText: '編集' });
async function openEditor(id, tid) {
  const dev = await openTablet(`${DRAW}/editor/${tid}`, id);
  await timed(id, '編集画面を開いて測定点が出るまで', () => strip(dev.page).first().waitFor({ timeout: 60_000 }));
  return dev;
}
/** 点1の上限公差を delta 足す(テンキーで)。type は打ち方(文字の列を受け取る) */
async function bumpUpper(p, delta = 0.01, type = (chars) => typeValue(p, chars)) {
  await strip(p).first().click();
  const u = p.getByLabel('上限公差');
  await until('上限公差', () => u.inputValue(), (v) => v !== '', 10_000);
  const next = String(Number((Number(await u.inputValue()) + delta).toFixed(3)));
  await u.click();
  await type('C');
  await type(next);
  return next;
}

// ================= V6 =================
// 期待: 一覧は品番・図面名・工程・資源CD で絞れて、0件は案内が出る。縦では「テンプレート」「図面ライブラリ」の切り替え、横では2つが並ぶ。縦横で崩れない。
await S('V6', '検査図面の一覧(絞り込み・並び・縦横)', async (id) => {
  const T = await pickEditable();
  const dev = await openTablet(DRAW, id);
  const p = dev.page;
  await timed(id, '一覧を開いて行が出るまで', () => until('行', () => tplRows(p).count(), (n) => n > 0, 60_000));
  await p.waitForTimeout(1500);
  const total = await tplRows(p).count();
  const parts = await tplSection(p).locator('b').allInnerTexts();
  const sorted = parts.every((x, i) => i === 0 || parts[i - 1].localeCompare(x) <= 0);
  note(id, `テンプレートの行 ${total}(描画済みの分)、品番の並び: 昇順 ${sorted}`);
  await shot(dev, id, 'library-portrait');
  note(id, `縦のはみ出し ${JSON.stringify(await overflowX(p))}`);
  await p.getByRole('button', { name: '図面ライブラリ', exact: true }).click();
  await p.waitForTimeout(800);
  const vis = await p.locator('section[aria-label="図面ライブラリ"]').innerText();
  const stamps = [...vis.matchAll(/登録 (\d{4}[/-]\d{1,2}[/-]\d{1,2}[^\n]*)/g)].map((m) => m[1]);
  note(id, `図面ライブラリ: 図面 ${stamps.length} 件(描画済み)、登録日の並び: 新しい順 ${stamps.every((x, i) => i === 0 || stamps[i - 1] >= x)}`);
  await shot(dev, id, 'library-visuals-portrait');
  await p.getByRole('button', { name: 'テンプレート', exact: true }).click();
  await p.setViewportSize(LANDSCAPE);
  await p.waitForTimeout(800);
  await shot(dev, id, 'library-landscape');
  note(id, `横のはみ出し ${JSON.stringify(await overflowX(p))}、図面ライブラリの窓 ${await p.locator('section[aria-label="図面ライブラリ"]').isVisible()}`);
  await p.setViewportSize(PORTRAIT);
  await p.waitForTimeout(500);
  await p.getByLabel('品番', { exact: true }).fill(T.fhincd);
  await timed(id, '品番で絞って行が変わるまで', () => until('品番', () => tplRows(p).count(), (n) => n < total && n >= 1, 10_000));
  const mine = await tplSection(p).locator('b').allInnerTexts();
  expect(mine.every((x) => x.includes(T.fhincd)), '品番で絞った行に別の品番が混ざる');
  await p.getByLabel('品番', { exact: true }).fill('ZZZZ9999');
  await until('0件の案内', () => bodyText(p), (t) => t.includes('条件に合う検査図面はありません。'), 10_000).catch(() => { throw new Error('期待外: 0件の案内が出ない'); });
  await p.getByLabel('品番', { exact: true }).fill('');
  await p.getByRole('group', { name: '工程' }).getByRole('button', { name: T.pg === 'GRINDING' ? '研削' : '切削', exact: true }).click();
  await until('工程', () => tplRows(p).count(), (n) => n >= 1, 10_000);
  await p.getByLabel('資源CD', { exact: true }).selectOption(T.rc);
  await p.waitForTimeout(800);
  note(id, `工程と資源CD で絞った行 ${await tplRows(p).count()}`);
  expect((await tplRows(p).count()) >= 1, '工程と資源CD で絞ると0行になる');
  await p.getByLabel('資源CD', { exact: true }).selectOption('');
  await p.getByRole('group', { name: '工程' }).getByRole('button', { name: 'すべて', exact: true }).click();
  await timed(id, '再読込を押して一覧が戻るまで', async () => { await p.getByRole('button', { name: '再読込' }).click(); await until('戻る', () => tplRows(p).count(), (n) => n >= 1, 15_000); });
  await p.getByRole('button', { name: '無効OFF' }).click();
  await p.waitForTimeout(1500);
  note(id, `無効ON の行 ${await tplRows(p).count()}`);
  await shot(dev, id, 'library-inactive-on');
});

// ================= V7 =================
// 期待: 点1の上限公差をテンキーで直して保存すると、新しい版が1つできて旧版は無効になる。「履歴」には有効な版と古い版が全部出る。
await S('V7', '検査図面: 編集→保存→履歴', async (id) => {
  const T = await pickEditable();
  const t = await activeOf(T);
  const total0 = await versionCount(T);
  const dev = await openEditor(id, t.id);
  const p = dev.page;
  await shot(dev, id, 'editor-portrait');
  note(id, `編集画面 縦のはみ出し ${JSON.stringify(await overflowX(p))}`);
  const next = await bumpUpper(p, 0.01);
  await shot(dev, id, 'editor-edited');
  const t0 = Date.now();
  await saveD(p).click();
  await until('新しい版', () => versionCount(T), (n) => n > total0, 20_000);
  timeObs(id, '保存を押して新しい版が DB に出るまで', t0);
  await p.waitForTimeout(1500);
  note(id, `保存後の知らせ ${JSON.stringify(await notices(p))}`);
  expect((await versionCount(T)) === total0 + 1, `版が ${(await versionCount(T)) - total0} つ増えた(1つのはず)`);
  const [old] = await sql(`select "isActive" as a from "PartMeasurementTemplate" where id = $1`, [t.id]);
  expect(old.a === false, '旧版が有効のまま');
  await p.setViewportSize(LANDSCAPE);
  await p.waitForTimeout(600);
  await shot(dev, id, 'editor-landscape');
  note(id, `編集画面 横のはみ出し ${JSON.stringify(await overflowX(p))}`);
  await p.setViewportSize(PORTRAIT);
  // 履歴
  await dev.goto(DRAW);
  await until('行', () => tplRows(p).count(), (n) => n > 0, 60_000);
  await p.getByLabel('品番', { exact: true }).fill(T.fhincd);
  await until('絞り込み', () => tplRows(p).count(), (n) => n >= 1, 10_000);
  await p.waitForTimeout(800);
  const versions = await sql(`select version, "isActive" as a from "PartMeasurementTemplate" where fhincd = $1 and "processGroup" = $2 and "resourceCd" = $3 order by version desc`, [T.fhincd, T.pg, T.rc]);
  await p.getByRole('button', { name: '履歴' }).first().click();
  const dlg = p.getByRole('dialog');
  await timed(id, '履歴を押して版の一覧が出るまで', () => dlg.waitFor({ timeout: 10_000 }));
  await p.waitForTimeout(1000);
  const shown = (await dlg.innerText()).replace(/\s+/g, ' ');
  await shot(dev, id, 'history');
  note(id, `履歴の窓: ${shown.slice(0, 160)} / DB の版 ${JSON.stringify(versions.map((v) => [v.version, v.a]))}`);
  expect(versions.every((v) => new RegExp(`v${v.version}\\b`).test(shown)), `履歴の窓に、DB にある ${versions.length} 版のうち出ていない版がある`);
});

// ================= V8 =================
// 期待: 保存の通信が切れていると画面に「未送信」などが出て、つながり直すと自動で送られ、版は1つだけ増える。サーバーには届いて返事だけが失われても、つなぎ直した後に版は1つだけ増える。
await S('V8', '検査図面: 通信が切れている間の保存と、戻った後の送信', async (id) => {
  const T = await pickEditable();
  for (const mode of ['refuse', 'drop']) {
    const t = await activeOf(T);
    const total0 = await versionCount(T);
    const dev = await openEditor(id, t.id);
    const p = dev.page;
    await bumpUpper(p, 0.01);
    await dev.setLink(mode);
    const t0 = Date.now();
    await saveD(p).click();
    await p.waitForTimeout(mode === 'drop' ? 8000 : 3000);
    const during = await notices(p);
    note(id, `${mode}: 保存を押して ${Math.round((Date.now() - t0) / 100) / 10} 秒後の知らせ ${JSON.stringify(during)}、保存ボタン ${(await saveD(p).isDisabled()) ? '押せない' : '押せる'}、DB の版 +${(await versionCount(T)) - total0}`);
    await shot(dev, id, `${mode}-during`);
    await dev.setLink('ok');
    const t1 = Date.now();
    await until(`${mode}: つなぎ直した後に版が増える`, () => versionCount(T), (n) => n >= total0 + 1, 90_000)
      .catch(() => { throw new Error(`期待外: ${mode}: つなぎ直して90秒待っても版が増えない(知らせ ${JSON.stringify(during)})`); });
    timeObs(id, `${mode}: つなぎ直してから版が DB に出るまで`, t1);
    await p.waitForTimeout(15_000);
    note(id, `${mode}: つなぎ直して15秒後の知らせ ${JSON.stringify(await notices(p))}、DB の版 +${(await versionCount(T)) - total0}`);
    await shot(dev, id, `${mode}-after`);
    expect((await versionCount(T)) === total0 + 1, `${mode}: 版が ${(await versionCount(T)) - total0} つ増えた(1つのはず)`);
    await dev.goto(DRAW);
    await p.waitForTimeout(3000);
    const local = await p.locator('section[aria-label="端末の下書きと送信状況"]').innerText().catch(() => '(欄なし)');
    note(id, `${mode}: 一覧の「端末の下書きと送信状況」 ${local.replace(/\s+/g, ' ').slice(0, 120)}`);
    await dev.close();
  }
});

// ================= V9 =================
// 期待: サーバーに届かない間に一覧を開いても、届くようになったら押さずに自分で読み直して行が出る(欠陥10の直し)。
await S('V9', '検査図面: 届かない間に一覧を開き、戻ったら自分で読み直すか', async (id) => {
  const T = await pickEditable();
  const t = await activeOf(T);
  const dev = await openEditor(id, t.id);
  const p = dev.page;
  await p.route('**/api/**', (route) => route.abort());
  await p.getByRole('link', { name: '一覧へ戻る' }).click();
  await p.waitForURL((u) => u.pathname === DRAW, { timeout: 15_000 });
  await p.waitForTimeout(6000);
  note(id, `届かない間の一覧: 行 ${await tplRows(p).count()}、知らせ ${JSON.stringify(await notices(p))}`);
  await shot(dev, id, 'library-unreachable');
  await p.unroute('**/api/**');
  const t0 = Date.now();
  const rows = await until('押さずに読み直す', () => tplRows(p).count(), (n) => n > 0, 75_000).catch(() => 0);
  note(id, `届くようになってから ${Math.round((Date.now() - t0) / 100) / 10} 秒: 行 ${rows}`);
  await shot(dev, id, 'library-recovered');
  if (!rows) {
    await p.getByRole('button', { name: '再読込' }).click();
    const after = await until('再読込で出る', () => tplRows(p).count(), (n) => n > 0, 20_000).catch(() => 0);
    note(id, `「再読込」を押すと行 ${after}`);
  }
  expect(rows > 0, '届くようになっても、押さないと一覧が読み直されない(75秒待った)');
});

// ================= V10a / V10b =================
// 承認の実行(S10)。いまの検査は必ず「検査員の最終判定」の流れになり、記録承認の対象にならない(record-approval.ts: 409)。
// 承認の実行を試せるのは古い流れ(decisionWorkflow が空)の検査だけで、それは画面からは作れない。
// V10a: 画面で検査を作って作業者の完了まで進める。V10b: (Mac から、検証場の DB だけを古い流れに書き換えたあとで)記録確認・承認の画面で承認する。
await S('V10a', '承認の実行の準備: 閲覧タブレットで検査を作って完了まで', async (id) => {
  const { dev, p, sid, items, n } = await begin(id, { items: [1, 3], maxSlots: 5 });
  for (let i = 0; i < n; i++) {
    await slotButtons(p).nth(i).click();
    await fillEntry(p, items);
    await saveBtn(p).click();
    await until(`${i + 1}件目の保存`, () => confirmed(sid), (k) => k >= i + 1, 15_000);
  }
  await p.waitForTimeout(800);
  await completeBtn(p).click();
  await p.waitForURL((u) => !u.pathname.includes('/sessions/'), { timeout: 15_000 });
  const [row] = await sql(`select "decisionWorkflow" as d, "recordApprovalRequiredAt" as r, "inspectorRemeasurementRequiredAt" as i, "recordApprovalWorkflowStartedAt" as w from "SelfInspectionSession" where id = $1`, [sid]);
  note(id, `完了後の DB: 工程の流れ ${row.d}、承認の要求 ${row.r ? 'あり' : 'なし'}、検査員再測定の要求 ${row.i ? 'あり' : 'なし'}、開始 ${row.w ? 'あり' : 'なし'}`);
  fs.writeFileSync(`${process.env.OUT_DIR ?? '/out'}/v10-session.txt`, sid);
});

await S('V10b', '記録確認・承認: 承認の実行(閲覧タブレット)', async (id) => {
  const [c] = await sql(`select id, "operatorEmployeeNameSnapshot" as op from "SelfInspectionSession" where "completedAt" is null and "invalidatedAt" is null and "supersededAt" is null and "recordApprovalRequiredAt" is not null and ("decisionWorkflow" is null or "decisionWorkflow" = '') order by "updatedAt" desc limit 1`);
  const dev = await openTablet(`${TAB}/record-approvals${c ? `?sessionId=${c.id}` : ''}`, id);
  const p = dev.page;
  await timed(id, '記録確認・承認を開いて一覧が出るまで', () => until('一覧', () => bodyText(p), (t) => t.includes('検査記録確認') && !t.includes('読込中'), 30_000));
  await shot(dev, id, 'approvals-portrait');
  note(id, `縦のはみ出し ${JSON.stringify(await overflowX(p))}`);
  await p.setViewportSize(LANDSCAPE);
  await p.waitForTimeout(600);
  await shot(dev, id, 'approvals-landscape');
  await p.setViewportSize(PORTRAIT);
  if (!c) throw new Error('流せず: 承認できる古い流れの検査が DB に無い(新しい検査はすべて検査員の最終判定の流れ)');
  await until('詳細', () => bodyText(p), (t) => t.includes('承認を開始'), 20_000).catch(() => { throw new Error(`期待外: 古い流れの検査を開いても「承認を開始」が出ない(${p.url()})`); });
  note(id, `承認を開始: ${(await p.getByRole('button', { name: '承認を開始' }).isDisabled()) ? '押せない' : '押せる'}`);
  await p.getByRole('button', { name: '承認を開始' }).click();
  const names = await until('承認者の選択肢', () => p.locator('button.tsi-btn').allInnerTexts(), (a) => a.length > 3, 20_000);
  const used = (await sql(`select e."displayName" as n from "SelfInspectionMeasurementActorAuthentication" a join "Employee" e on e.id = a."employeeId" where a."sessionId" = $1`, [c.id])).map((r) => r.n);
  const skip = /承認|閉じる|クリア|戻る|やめる/;
  const other = names.find((x) => x.trim() && !used.includes(x.trim()) && !skip.test(x));
  await shot(dev, id, 'approval-picker');
  // 作業者と同じ人は断られる
  const same = names.find((x) => x.trim() && used.includes(x.trim()) && !skip.test(x));
  if (same) {
    await p.getByRole('button', { name: same.trim(), exact: true }).first().click();
    await p.getByRole('button', { name: '承認して完了' }).click();
    await p.waitForTimeout(1500);
    note(id, `作業者と同じ人で承認: 画面の文字に「同じ人は承認できません」 ${(await bodyText(p)).includes('同じ人は承認できません')}`);
    await shot(dev, id, 'approval-same-person');
    await p.getByRole('button', { name: 'キャンセル' }).click();
    await p.getByRole('button', { name: '承認を開始' }).click();
    await until('承認者の選択肢', () => p.locator('button.tsi-btn').count(), (k) => k > 3, 15_000);
  }
  await p.getByRole('button', { name: other.trim(), exact: true }).first().click();
  const t0 = Date.now();
  await p.getByRole('button', { name: '承認して完了' }).click();
  await until('承認の記録', async () => (await sql(`select count(*)::int as n from "SelfInspectionRecordApproval" where "sessionId" = $1`, [c.id]))[0].n, (k) => k >= 1, 20_000);
  timeObs(id, '承認して完了を押して DB に出るまで', t0);
  await p.waitForTimeout(1500);
  note(id, `承認後の画面の文字に「承認し、自主検査を完了しました」 ${(await bodyText(p)).includes('承認し、自主検査を完了しました')}`);
  await shot(dev, id, 'approved');
  const [done] = await sql(`select "completedAt" as c from "SelfInspectionSession" where id = $1`, [c.id]);
  expect(done.c !== null, '承認したのに検査が完了にならない');
});

// ================= V11 =================
// 期待: 判定設定で「承認できる人」を操作時パスワードつきで足せる。足していない人の承認は断られ、足した人の承認は記録される。画面は縦横で崩れない。
await S('V11', '減らせる検査: 承認者の登録と承認の実行(閲覧タブレット)', async (id) => {
  // 操作時パスワードは、台本の引数 PW=<値> で受け取る(ファイルにも記録にも残さない)
  const pw = process.argv.slice(2).find((a) => a.startsWith('PW='))?.slice(3) ?? '';
  if (!pw) throw new Error('流せず: 操作時パスワードが引数(PW=)で渡されていない');
  const dev = await openTablet(`${TAB}/reduction`, id);
  const p = dev.page;
  await timed(id, '減らせる検査を開いて一覧が出るまで', () => until('一覧', () => bodyText(p), (t) => t.includes('品番 / 資源') && t.includes('ロット'), 60_000));
  await shot(dev, id, 'reduction-portrait');
  note(id, `縦のはみ出し ${JSON.stringify(await overflowX(p))}`);
  await p.setViewportSize(LANDSCAPE);
  await p.waitForTimeout(600);
  await shot(dev, id, 'reduction-landscape');
  note(id, `横のはみ出し ${JSON.stringify(await overflowX(p))}`);
  await p.setViewportSize(PORTRAIT);
  const before = (await sql(`select count(*)::int as n from "SelfInspectionReductionApprover"`))[0].n;
  await p.getByRole('button', { name: '判定設定' }).click();
  const dlg = p.getByRole('dialog');
  await dlg.getByLabel('操作時パスワード').fill('wrong-password');
  await dlg.getByRole('button', { name: '追加', exact: true }).click();
  const pick = () => dlg.locator('button.tsi-btn');
  await until('承認者の選択肢', () => pick().count(), (k) => k > 1, 15_000);
  const approverName = (await pick().nth(before).innerText()).trim();
  await pick().nth(before).click();
  await p.waitForTimeout(1500);
  note(id, `誤ったパスワードで追加: 知らせ ${JSON.stringify(await dlg.locator('[role=alert]').allInnerTexts())}、DB の承認者 ${(await sql(`select count(*)::int as n from "SelfInspectionReductionApprover"`))[0].n}(前 ${before})`);
  expect((await sql(`select count(*)::int as n from "SelfInspectionReductionApprover"`))[0].n === before, '誤ったパスワードで承認者が足された');
  await dlg.getByRole('button', { name: 'やめる' }).click();
  await dlg.getByLabel('操作時パスワード').fill(pw);
  await dlg.getByRole('button', { name: '追加', exact: true }).click();
  await until('承認者の選択肢', () => pick().count(), (k) => k > 1, 15_000);
  const t0 = Date.now();
  await pick().nth(before).click();
  await until('承認者が DB に出る', async () => (await sql(`select count(*)::int as n from "SelfInspectionReductionApprover"`))[0].n, (k) => k === before + 1, 15_000);
  timeObs(id, '承認者を足して DB に出るまで', t0);
  await shot(dev, id, 'reduction-settings');
  await dlg.getByRole('button', { name: '閉じる' }).click();
  // 1段減らす/増やす
  let decided = false;
  const options = p.getByRole('option');
  const total = await options.count();
  let seen = 0;
  for (let i = 0; i < total && !decided; i++) {
    await options.nth(i).click();
    await p.waitForTimeout(250);
    seen += 1;
    const act = p.getByRole('button', { name: /^1段(減らす|増やす)$/ }).first();
    if (!(await act.count())) continue;
    await act.click();
    const names = await until('承認者の選択肢', () => p.locator('button.tsi-btn').allInnerTexts(), (a) => a.length > 3, 15_000);
    const other = names.map((x) => x.trim()).reverse().find((x) => x && x !== approverName && !/判定設定|変化点|やめる|クリア|戻る|閉じる/.test(x));
    await p.getByRole('button', { name: other, exact: true }).first().click();
    await p.waitForTimeout(2000);
    note(id, `登録していない人で承認: 画面の文字に「承認できる人」「承認できません」 ${/承認できる人|承認できません|登録/.test(await bodyText(p))}、知らせ ${JSON.stringify(await notices(p))}`);
    await shot(dev, id, 'reduction-not-approver');
    await act.click().catch(() => {});
    await p.getByRole('button', { name: approverName, exact: true }).first().click();
    await p.waitForTimeout(2500);
    const said = await notices(p);
    note(id, `登録した人で承認: 知らせ ${JSON.stringify(said)}`);
    await shot(dev, id, 'reduction-approved');
    softExpect(said.some((x) => x.includes('承認を記録しました')), `登録した人で承認しても「承認を記録しました」が出ない(${JSON.stringify(said)})`);
    decided = true;
  }
  note(id, `品番 ${seen} 件を順に開いて、1段減らす/増やすの出る品番を探した`);
  if (!decided) throw new Error('流せず: 「1段減らす/増やす」が出る品番が見つからない');
});

// ================= V12 =================
// 期待: 検査図面の編集画面の「AI案」に、DB にある丸数字の案が出る。承認すると測定点に加わり、却下すると消え、保存すると記録が残る。
await S('V12', '丸数字の案の承認・見送り(閲覧タブレット)', async (id) => {
  // まだ有効なテンプレが無い図面で、承認待ちの案が一番多い物(新規作成の画面で、案がそのまま出る)
  const [v] = await sql(`select v.id, count(*)::int as n from "PartMeasurementVisualTemplate" v join "PartMeasurementDrawingPlacementProposal" p on p."visualTemplateId" = v.id and p.status = 'PROPOSED'
    where v."isActive" and not exists (select 1 from "PartMeasurementTemplate" t where t."visualTemplateId" = v.id and t."isActive") group by v.id order by 2 desc limit 1`);
  if (!v) throw new Error('流せず: まだ有効なテンプレが無く、承認待ちの案がある図面が DB に無い');
  const cnt = async () => ({
    st: Object.fromEntries((await sql(`select status, count(*)::int as n from "PartMeasurementDrawingPlacementProposal" where "visualTemplateId" = $1 group by 1`, [v.id])).map((r) => [r.status, r.n])),
    fb: Object.fromEntries((await sql(`select action, count(*)::int as n from "PartMeasurementDrawingPlacementFeedback" group by 1`)).map((r) => [r.action, r.n]))
  });
  const c0 = await cnt();
  note(id, `案がある図面: 案 ${JSON.stringify(c0.st)}`);
  const dev = await openTablet(`${DRAW}/editor?visualTemplateId=${v.id}&processGroup=grinding`, id);
  const p = dev.page;
  await p.getByRole('button', { name: '品番・工程・図面・資源を開く' }).waitFor({ timeout: 60_000 });
  const aiBtn = p.getByRole('button', { name: /^AI案/ });
  await until('AI案の数', async () => Number(((await aiBtn.innerText()).match(/\d+/) ?? ['0'])[0]), (n) => n > 0, 30_000).catch(() => {});
  note(id, `AI案のボタン: ${(await aiBtn.innerText()).trim()}`);
  for (const group of ['grinding', 'cutting']) {
    const r = await p.evaluate(async ({ vid, group, key }) => {
      const res = await fetch(`/api/part-measurement/visual-templates/${vid}/placement-proposals?processGroup=${group}`, { headers: { 'x-client-key': key } });
      const body = await res.json().catch(() => ({}));
      return { http: res.status, status: body.status, proposals: body.proposals?.length, unplaced: body.unplaced?.length };
    }, { vid: v.id, group, key: dev.key });
    note(id, `案の API(${group}): ${JSON.stringify(r)}`);
  }
  const closeMeta = p.getByRole('button', { name: '閉じる', exact: true });
  if (await closeMeta.count()) await closeMeta.first().click().catch(() => {});
  const pts0 = await strip(p).count();
  await aiBtn.click();
  await p.waitForTimeout(2500);
  await shot(dev, id, 'ai-list');
  const approve = p.getByRole('button', { name: '承認', exact: true });
  const reject = p.getByRole('button', { name: '却下', exact: true });
  note(id, `案の表示: 承認ボタン ${await approve.count()} 個、却下ボタン ${await reject.count()} 個、「すべて承認」 ${await p.getByRole('button', { name: 'すべて承認' }).count()}、「未配置」 ${await p.getByText('未配置').count()}`);
  expect((await approve.count()) > 0, 'AI案を開いても、承認できる案が出ない');
  const k0 = await reject.count();
  const tr = Date.now();
  await reject.first().click();
  await until('却下した案が消える', () => reject.count(), (m) => m < k0, 5_000).catch(() => { throw new Error('期待外: 却下しても案が消えない'); });
  timeObs(id, '案を却下して画面から消えるまで', tr);
  await p.waitForTimeout(1500);
  const ta = Date.now();
  await approve.first().click();
  await until('承認で測定点が増える', () => strip(p).count(), (m) => m > pts0, 5_000).catch(() => {});
  timeObs(id, '案を承認して測定点に加わるまで', ta);
  await shot(dev, id, 'ai-approved');
  await p.waitForTimeout(1500);
  const c1 = await cnt();
  note(id, `承認と却下を1つずつ押した後(まだ保存していない): 案の状態 ${JSON.stringify(c0.st)} → ${JSON.stringify(c1.st)}、記録 ${JSON.stringify(c0.fb)} → ${JSON.stringify(c1.fb)}、測定点の数 ${pts0} → ${await strip(p).count()}`);
  const sv = saveD(p);
  note(id, `保存ボタン ${(await sv.isDisabled()) ? '押せない' : '押せる'}、理由 ${await sv.getAttribute('title')}、${JSON.stringify(await notices(p))}`);
  await shot(dev, id, 'ai-before-save');
  // 品番と資源を入れて保存する(案の承認が保存で DB に残るか)
  await p.getByRole('button', { name: '品番・工程・図面・資源を開く' }).click();
  await p.locator('#tablet-inspection-part').fill(`KS${Date.now()}`);
  await p.getByRole('button', { name: '＋ 資源追加' }).click();
  const res = p.getByRole('dialog', { name: '資源追加' });
  const boxes = res.getByRole('checkbox');
  await until('選べる資源', async () => { for (let i = 0; i < (await boxes.count()); i++) if (await boxes.nth(i).isEnabled()) return i + 1; return 0; }, Boolean, 15_000);
  for (let i = 0; i < (await boxes.count()); i++) if (await boxes.nth(i).isEnabled()) { await boxes.nth(i).check(); break; }
  await res.getByRole('button', { name: '追加' }).click();
  await res.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
  await p.getByRole('button', { name: '閉じる', exact: true }).first().click();
  await p.waitForTimeout(800);
  note(id, `品番と資源を入れた後の保存ボタン ${(await sv.isDisabled()) ? '押せない' : '押せる'}、理由 ${await sv.getAttribute('title')}`);
  if (!(await sv.isDisabled())) {
    const ts = Date.now();
    await sv.click();
    await until('保存で案が決まる', async () => (await cnt()).st, (st) => (st.APPROVED ?? 0) > (c0.st.APPROVED ?? 0), 20_000).catch(() => {});
    timeObs(id, '保存を押して案の状態が DB に出るまで', ts);
    await p.waitForTimeout(1500);
    const c2 = await cnt();
    note(id, `保存後の案の状態 ${JSON.stringify(c2.st)}、記録 ${JSON.stringify(c2.fb)}、知らせ ${JSON.stringify(await notices(p))}`);
    await shot(dev, id, 'ai-saved');
  }
});

// ================= V13 =================
// 実機の閲覧タブレットは VPN が残るので、切れても navigator.onLine は true のまま。保存の要求だけ返事が来ない(stall 70秒)・失敗し続ける(abort 60秒)ときに、
// 画面のボタンと文字がどう変わるか、何秒で知らせが出るか、つないだ後に保存が1回だけ入るかを見る。
await S('V13', '自主検査: onLine が true のまま、保存の要求だけ止まる・失敗し続ける', async (id) => {
  for (const [mode, seconds] of (process.argv.includes('ONLYPLAIN') ? [['plain', 40]] : process.argv.includes('ONLYABORT') ? [['abort', 45]] : [['stall', 70], ['abort', 60]])) {
    const { dev, p, sid, items } = await begin(id, { items: [2, 3], minSlots: 1 });
    await fillEntry(p, items);
    await p.waitForTimeout(1500);
    const isSave = (route) => ['POST', 'PATCH', 'PUT'].includes(route.request().method()) && new RegExp(`/sessions/${sid}/entries(/[0-9a-f-]{36})?$`).test(new URL(route.request().url()).pathname);
    const held = [];
    const hits = [];
    if (mode !== 'plain') await p.route('**/api/part-measurement/self-inspection/sessions/**', (route) => {
      hits.push(`${route.request().method()} ${new URL(route.request().url()).pathname.replace(/[0-9a-f-]{36}/g, ':id')}${isSave(route) ? ' [止めた]' : ''}`);
      if (!isSave(route) || mode === 'plain') return route.continue();
      if (mode === 'abort') return route.abort();
      held.push(route); // 返事を返さない
    });
    const snap = async () => ({
      saveDisabled: await saveBtn(p).isDisabled(),
      saving: await p.locator('section.tsi-session[data-saving]').count() > 0,
      alerts: (await p.locator('[role=alert]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean),
      badge: await p.getByTestId('self-inspection-autosave-badge').innerText({ timeout: 400 }).catch(() => '(札なし)'),
      db: await confirmCount(sid, 0),
      conf: await confirmed(sid),
      ops: (await sql(`select "operationKind" as k, count(*)::int as n from "SelfInspectionMeasurementOperation" where "sessionId" = $1 group by 1 order by 1`, [sid])).map((r) => `${r.k}:${r.n}`).join(','),
      slotsDisabled: await slotButtons(p).first().isDisabled(),
      keysDisabled: await keypad(p).getByRole('button', { name: '5', exact: true }).isDisabled()
    });
    const t0 = Date.now();
    await saveBtn(p).click();
    const timeline = [];
    let last = '';
    let shots = 0;
    let busy = false;
    let recoveredAt = null; // 知らせが出て、操作が戻った秒(stall は保存ボタン・入力件・数字キーの全部が戻ること)
    while ((Date.now() - t0) / 1000 < seconds) {
      const sn = await snap();
      const key = JSON.stringify(sn);
      const at = Math.round((Date.now() - t0) / 100) / 10;
      if (key !== last) { timeline.push({ at, ...sn }); last = key; }
      busy ||= sn.saveDisabled;
      const back = !sn.saveDisabled && !sn.slotsDisabled && !sn.keysDisabled;
      if (recoveredAt === null && (mode === 'stall' ? sn.alerts.length > 0 && back : sn.alerts.length > 0 || (busy && back))) recoveredAt = at;
      if (shots === 0 && at >= 5) { await shot(dev, id, `${mode}-5s`); shots = 1; }
      if (shots === 1 && at >= 30) { await shot(dev, id, `${mode}-30s`); shots = 2; }
      await p.waitForTimeout(500);
    }
    await shot(dev, id, `${mode}-end`);
    note(id, `${mode}(${seconds}秒): 画面の変化 ${JSON.stringify(timeline)}`);
    obs(id, { kind: 'timeline', mode, timeline });
    if (mode === 'stall') softExpect(recoveredAt !== null && recoveredAt <= 60, `stall: 保存を押してから60秒以内に、知らせが出て保存ボタン・入力件・数字キーが押せる状態に戻らない(${recoveredAt === null ? '戻らず' : `${recoveredAt}秒`})`);
    if (mode === 'abort') softExpect(recoveredAt !== null, 'abort: 失敗し続けても、知らせが出ず保存ボタンも押せる状態に戻らない');
    if (mode !== 'plain') await p.unroute('**/api/part-measurement/self-inspection/sessions/**');
    for (const r of held) await r.abort().catch(() => {});
    note(id, `${mode}: 保存を押してからの通信(秒) ${JSON.stringify(dev.net.filter((n) => n.ms + dev.netT0 >= t0 - 3000).map((n) => [Math.round((n.ms + dev.netT0 - t0) / 100) / 10, n.method, n.status, n.path.replace(/[0-9a-f-]{36}/g, ':id').slice(-40)]))}`);
    note(id, `${mode}: 通った要求 ${JSON.stringify([...new Set(hits)])}`);
    note(id, `${mode}: つなぐ前の DB の確定 ${await confirmCount(sid, 0)} 回`);
    await p.waitForTimeout(4000);
    const after = await snap();
    note(id, `${mode}: つないで4秒後 ${JSON.stringify(after)}、DB の確定 ${await confirmCount(sid, 0)} 回`);
    if (!(await saveBtn(p).isDisabled()) && (await confirmCount(sid, 0)) === 0) { await saveBtn(p).click(); await p.waitForTimeout(3000); }
    await shot(dev, id, `${mode}-reconnected`);
    note(id, `${mode}: 最後の DB の確定 ${await confirmCount(sid, 0)} 回、${JSON.stringify(await snap())}`);
    softExpect((await confirmCount(sid, 0)) === 1, `${mode}: つないだ後の確定が ${await confirmCount(sid, 0)} 回(1回のはず)`);
    await dev.close();
  }
});

// ================= V14 =================
// 期待: 値を入れてから保存を押すまでの間隔(自動保存の下書きがもうある・まだ無い)にかかわらず、保存はすぐ(2秒以内に)DB に入る。
await S('V14', '自主検査: 保存を押すまでの間隔と、保存が DB に入るまでの秒', async (id) => {
  const { dev, p, sid, items, n } = await begin(id, { items: [2, 3], minSlots: 3 });
  const noSlot = process.argv.includes('NOSLOT');
  for (const [k, wait] of (noSlot ? [[0, 1500], [1, 1500]] : [[0, 200], [1, 1500], [2, 4000]])) {
    if (!(noSlot && k === 0)) await slotButtons(p).nth(k).click();
    await fillEntry(p, items);
    await p.waitForTimeout(wait);
    const t0 = Date.now();
    await saveBtn(p).click();
    const before = await confirmed(sid);
    let sec = null;
    while ((Date.now() - t0) < 45_000) {
      if ((await confirmed(sid)) > before) { sec = (Date.now() - t0) / 1000; break; }
      await p.waitForTimeout(200);
    }
    const ops = (await sql(`select "operationKind" as k, count(*)::int as n from "SelfInspectionMeasurementOperation" where "sessionId" = $1 and "entryIndex" = $2 group by 1 order by 1`, [sid, k])).map((r) => `${r.k}:${r.n}`).join(',');
    obs(id, { kind: 'time', label: `入力件 ${k + 1}: 入力から ${wait / 1000} 秒おいて保存を押し、DB に出るまで`, seconds: sec ?? 45, slow: (sec ?? 45) > 2 });
    note(id, `入力件 ${k + 1}: 入力から保存まで ${wait / 1000} 秒、保存を押して DB に出るまで ${sec === null ? '45秒たっても出ない' : sec + ' 秒'}、操作の種類 ${ops}`);
    await p.waitForTimeout(500);
  }
});

// ================= V15 =================
// 期待: 通信が切れている間に入れて元へ戻した値は、つながっても届かない。切れている間に入れて別の入力件へ移っても、つながると、押さずに前の件の下書きが届く。
await S('V15', '自主検査: 切れている間に入れた下書き(値を戻す・件を移る)', async (id) => {
  const { dev, p, sid, items } = await begin(id, { items: [2, 4], minSlots: 2 });
  const drafts = () => entryValues(sid);
  const autosaves = async () => (await sql(`select count(*)::int as n from "SelfInspectionMeasurementOperation" where "sessionId" = $1 and "operationKind" = 'DRAFT_AUTOSAVED'`, [sid]))[0].n;
  const [a, b, c] = [0.5, 0.25, 0.75].map((f) => okValue(items[0], f));
  await commitPoint(p, 0, a);
  await until('つながっている間の下書き', drafts, (r) => r.length === 1 && r[0].v === a, 15_000);
  const before = await autosaves();
  await dev.setLink('refuse');
  await commitPoint(p, 0, b);
  expect((await pointButtons(p).nth(0).innerText()).includes(String(b)), '流せず: 切れている間に入れた値が画面に入っていない');
  await p.waitForTimeout(1500); // 送っている間に、元の値へ戻す
  await commitPoint(p, 0, a);
  await p.waitForTimeout(9_000);
  await dev.setLink('ok');
  await p.waitForTimeout(20_000);
  note(id, `値を戻した後: 下書き ${(await drafts())[0].v === a ? '元の値' : '戻す前の値'}、自動保存の回数 ${before} → ${await autosaves()}`);
  expect((await drafts())[0].v === a && (await autosaves()) === before, '元に戻す前の値が届いた');
  await dev.setLink('refuse');
  await commitPoint(p, 0, c);
  await p.waitForTimeout(1500);
  await slotButtons(p).nth(1).click();
  expect((await slotButtons(p).nth(1).getAttribute('aria-pressed')) === 'true', '流せず: 2件目へ移っていない');
  await p.waitForTimeout(15_000);
  await shot(dev, id, 'second');
  expect((await drafts())[0].v === a, '切れているのに届いた');
  await dev.setLink('ok');
  const t0 = Date.now();
  await until('離れた件の下書きが届く', drafts, (r) => r[0].v === c, 40_000);
  timeObs(id, 'つなぎ直して、押さずに、離れた件の下書きが DB に出るまで', t0);
  const last = await drafts();
  expect(last.length === 1 && last[0].st === 'DRAFT', '保存を押していないのに確定になったか、別の件に入った');
});
// ---- テンキーを指で速く打つ ----
/** overlap は前の指を離す前に次のキーへ触れる(同じキーが続く所は一度離す)。戻り値は指が重なった回数 */
async function fingerType(dev, chars, { overlap = false } = {}) {
  const cdp = await dev.terminal.context.newCDPSession(dev.page);
  const send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  const keys = [...chars];
  let held = null, overlaps = 0;
  for (const [i, ch] of keys.entries()) {
    const box = await keypadKey(dev.page, ch).boundingBox();
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: i + 1 };
    if (!overlap) {
      await send('touchStart', [point]);
      await send('touchEnd', []);
      continue;
    }
    if (held && keys[i - 1] === ch) { await send('touchEnd', []); held = null; }
    if (held) {
      await send('touchStart', [held, point]);
      await send('touchMove', [point]); // 前の指を離す
      overlaps++;
    } else await send('touchStart', [point]);
    held = point;
  }
  if (held) await send('touchEnd', []);
  await cdp.detach();
  return overlaps;
}

// ================= V16(#4017) =================
// 期待: 前の指を離す前に次の数字へ触れても、1本ずつ速く打っても、打った順の文字が欄に入り、そのまま保存される。
await S('V16', '自主検査: テンキーを速く打つ(前の指を離す前に次の数字)', async (id) => {
  const { dev, p, sid, items } = await begin(id, { items: [2, 4] });
  const expected = [];
  let overlaps = 0;
  for (let i = 0; i < items.length; i++) {
    const value = String(okValue(items[i], [0.5, 0.25, 0.75, 0.4][i]));
    expected.push(process.argv.includes(`EXPECT_FAIL=${id}`) ? value.slice(0, -1) : value);
    await pointButtons(p).nth(i).click();
    overlaps += await fingerType(dev, i === 0 ? `${value}1` : value, { overlap: i % 2 === 0 }); // 1点目は数字を1つ余分に重ねて打つ
    if (i === 0) {
      await p.waitForTimeout(200);
      const extra = await p.getByLabel('測定値（直接入力）').inputValue();
      softExpect(extra === `${value}1`, `余分な数字まで打った欄が打った文字と違う(欄 ${extra.length} 文字、期待 ${value.length + 1} 文字)`);
      await fingerType(dev, '⌫');
    }
    await p.waitForTimeout(200);
    const got = await p.getByLabel('測定値（直接入力）').inputValue();
    softExpect(got === expected[i], `点${i + 1}の欄が打った文字と違う(欄 ${got.length} 文字、期待 ${expected[i].length} 文字)`);
    await keypad(p).getByRole('button', { name: '次へ' }).click();
    await p.waitForTimeout(150);
  }
  expect(overlaps > 0, '流せず: 指が重なる打ち方が1回も作れない');
  note(id, `指が重なった回数 ${overlaps}`);
  await saveBtn(p).click();
  await until('保存で確定', () => confirmed(sid), (k) => k >= 1, 15_000);
  for (let i = 0; i < items.length; i++) {
    softExpect((await dbValue(sid, i + 1, { saved: true })) === Number(expected[i]), `点${i + 1}の保存された値が打った値と違う`);
  }
});

// ================= V17(#4017) =================
// 期待: 上限公差を指を重ねて打っても、打った順の値が欄に入り、保存した新しい版の上限が同じだけ増える。
await S('V17', '検査図面の編集: テンキーを速く打つ', async (id) => {
  const T = await pickEditable();
  const t = await activeOf(T);
  const total0 = await versionCount(T);
  const upperOf = async (tid) => (await sql(`select "upperLimit"::float8 as hi from "PartMeasurementTemplateItem" where "templateId" = $1 order by "sortOrder" limit 1`, [tid]))[0].hi;
  const dev = await openEditor(id, t.id);
  const p = dev.page;
  let overlaps = 0;
  const next = await bumpUpper(p, 0.01, async (chars) => { overlaps += await fingerType(dev, chars, { overlap: true }); });
  expect(overlaps > 0, '流せず: 指が重なる打ち方が1回も作れない');
  await p.waitForTimeout(200);
  const got = await p.getByLabel('上限公差').inputValue();
  expect(got === next, `上限公差の欄 ${got} が打った ${next} と違う`);
  await saveD(p).click();
  await until('新しい版', () => versionCount(T), (n) => n > total0, 20_000);
  await p.waitForTimeout(1500);
  expect((await versionCount(T)) === total0 + 1, `版が ${(await versionCount(T)) - total0} つ増えた(1つのはず)`);
  const added = (await upperOf((await activeOf(T)).id)) - (await upperOf(t.id));
  const want = process.argv.includes(`EXPECT_FAIL=${id}`) ? 0.02 : 0.01;
  expect(Math.abs(added - want) < 1e-6, `上限の増え方が ${added.toFixed(4)}(期待 ${want})`);
});

await closeAll();
finish('viewer-tablet-review');
