// 自主検査の総点検(S1〜S15)。見つけて証拠を残すだけで、アプリは直さない。
// 使い方: site.sh run <この台本の絶対パス> [S1 S5 …](番号を付けるとその番号だけ。どの番号も単独で流せる)。
// 使う製造order・図面・社員・計測機器は、すべて条件で DB と一覧から選ぶ。選べない番号は「流せず」(理由つきで落とす)。
import { INSPECTIONS, closeAll, confirmed, dbValue, finish, itemsOf, ngValue, okValue, openDevice, pointButton, sql, until } from './lib.mjs';
import { S, bodyText, expect, note, obs, shot, softExpect, timed, timeObs } from './review-lib.mjs';

const LABEL_ORDER = '製造order / 製番 / 品番';
const field = (p, label) => p.getByLabel(label, { exact: true });
const statusText = async (p) => (await p.locator('div[role=status][aria-live=polite]').first().innerText()).trim();
const noticeOf = (p) => p.getByTestId('self-inspection-session-notice').innerText();
const slotButtons = (p) => p.locator('[data-self-inspection-entry-slots] button');
const slotLabel = async (p) => (await p.getByText(/^\d+ \/ \d+$/).first().innerText()).trim();
const summaryOf = async (p, no) => (await pointButton(p, no).innerText()).replace(/\s+/g, ' ');
const saveButton = (p) => p.getByRole('button', { name: '入力を保存' });
const rowsOf = async (p) => {
  const primary = await p.locator('tr[data-testid=self-inspection-item-primary-row]').allInnerTexts();
  const secondary = await p.locator('tr[data-testid=self-inspection-item-secondary-row]').allInnerTexts();
  return secondary.map((s, i) => `${(primary[i] ?? '').replace(/\s+/g, ' ')} ## ${s.replace(/\s+/g, ' ')}`);
};

// ---- 値と DB ----
const employee = async (nth = 0) => (await sql(`select "nfcTagUid" as uid, "displayName" as name from "Employee" where status = 'ACTIVE' and "nfcTagUid" is not null order by "employeeCode" limit 1 offset $1`, [nth]))[0];
const instrument = async () => (await sql(`select t."rfidTagUid" as uid, i."managementNumber" as mn from "MeasuringInstrumentTag" t join "MeasuringInstrument" i on i.id = t."measuringInstrumentId" where i.status = 'AVAILABLE' order by i."managementNumber" limit 1`))[0];
const inspectorCount = async (sid) => (await sql(`select count(*)::int as n from "SelfInspectionInspectorEntry" where "sessionId" = $1`, [sid]))[0].n;
const UNREGISTERED_UID = 'FFFF0000FFFF00';

// ---- 端末と一覧 ----
/** 「圏外」の間は入力が止まるので、消えるまで待って秒を残す */
async function awaitOnline(dev, id) {
  const t0 = Date.now();
  await until('圏外が消える', () => bodyText(dev.page), (t) => !t.includes('圏外'), 60_000);
  obs(id, { kind: 'time', label: '圏外の帯が消えるまで', seconds: (Date.now() - t0) / 1000, slow: false });
}
async function openList(id) {
  const dev = await openDevice('sessaku01', INSPECTIONS);
  await timed(id, '一覧を開いて仕掛中の行が出るまで', () => dev.page.locator('[data-testid=self-inspection-item-primary-row]').first().waitFor({ timeout: 60_000 }));
  await awaitOnline(dev, id);
  return dev;
}
async function search(dev, id, { order, resource }, label) {
  const p = dev.page;
  await p.getByRole('button', { name: 'クリア' }).click();
  if (resource) await field(p, '資源CD').fill(resource);
  if (order) await field(p, LABEL_ORDER).fill(order);
  await timed(id, label, () => until('検索結果', () => bodyText(p), (t) => /検索結果|候補がありません/.test(t) && !t.includes('読込中'), 30_000));
}
const rowFor = (p, c) => p.locator('tr[data-testid=self-inspection-item-secondary-row]').filter({ hasText: c.order }).filter({ hasText: `/ ${c.resource} /` }).first();

/**
 * 条件に合う、まだ検査を始めていない製造orderを一覧から選ぶ。
 * 条件: 有効なテンプレ(3つの鍵・全数検査・点が items の範囲・点は数値で上下限あり)の資源と品番で一覧に出て、指示数が qty の範囲で、その製造order+資源に検査が無い。
 */
async function pickCandidate(dev, id, { items: [lo, hi], qty: [qlo, qhi] = [1, 999] }) {
  const tpls = await sql(`select t.fhincd, t."resourceCd" as rc, count(i.id)::int as n from "PartMeasurementTemplate" t join "PartMeasurementTemplateItem" i on i."templateId" = t.id
    where t."isActive" and t."templateScope" = 'THREE_KEY' and t."selfInspectionMode" = 'FULL' group by t.id
    having count(i.id) between $1 and $2 and bool_and(i."valueKind" = 'NUMERIC' and i."lowerLimit" is not null and i."upperLimit" > i."lowerLimit") order by t.id limit 12`, [lo, hi]);
  for (const t of tpls) {
    await search(dev, id, { order: t.fhincd, resource: t.rc }, `候補の検索(点${t.n})`);
    const found = (await rowsOf(dev.page)).map((r) => r.match(new RegExp(`製造order (\\d{10}) / ${t.rc} / .*?指示数 (\\d+)`))).filter(Boolean).map((m) => ({ order: m[1], qty: Number(m[2]) }));
    for (const f of found.filter((x) => x.qty >= qlo && x.qty <= qhi)) {
      if (!(await sql(`select 1 from "SelfInspectionSession" where "productNo" = $1 and "resourceCd" = $2 limit 1`, [f.order, t.rc])).length) return { ...f, resource: t.rc, fhincd: t.fhincd };
    }
  }
  throw new Error(`流せず: 条件(点 ${lo}〜${hi} 個の数値だけの全数検査テンプレで、指示数 ${qlo}〜${qhi}、まだ検査が無い製造order)に合う候補が一覧に見つからない(テンプレ ${tpls.length} 件を調べた)`);
}
async function openDialog(dev, id, c) {
  await search(dev, id, c, '検索');
  await rowFor(dev.page, c).getByText('検査方法を選択').click();
  const dlg = dev.page.getByRole('dialog');
  await dlg.getByText('検査方法を選択').first().waitFor();
  return dlg;
}
async function startSession(dev, id, c, pick = 'デジタル入力') {
  const dlg = await openDialog(dev, id, c);
  const sel = dlg.locator('select');
  if ((await sel.count()) && (await sel.first().isEnabled())) await sel.first().selectOption(c.resource);
  await until('ボタン', () => dlg.getByRole('button', { name: pick }).isEnabled(), Boolean, 5_000);
  await dlg.getByRole('button', { name: pick }).click();
}
async function authenticate(dev, id, nth = 0) {
  const e = await employee(nth);
  await dev.tap(e.uid);
  await timed(id, '社員証を読んで入力できるまで', () => dev.page.getByText(/(測定者|検査員)NFCタグをスキャン/).waitFor({ state: 'detached', timeout: 30_000 }));
  return e;
}
/** 新しい検査を一覧から始める(どの番号も、自分の検査を自分で作る) */
async function newSession(id, spec, { auth = true } = {}) {
  const dev = await openList(id);
  const c = await pickCandidate(dev, id, spec);
  await startSession(dev, id, c);
  await dev.page.waitForURL(/self-inspection\/sessions\//, { timeout: 30_000 });
  const sid = dev.page.url().match(/sessions\/([^/?]+)/)[1];
  await dev.page.getByText('測定者NFCタグをスキャン').waitFor({ timeout: 30_000 });
  await awaitOnline(dev, id);
  if (auth) await authenticate(dev, id);
  const items = await itemsOf(sid);
  note(id, `新しく始めた検査: 点 ${items.length} 個、指示数 ${c.qty}、条件 ${JSON.stringify(spec)}`);
  return { dev, sid, c, items };
}
async function typeValue(p, no, value) {
  await pointButton(p, no).click();
  await field(p, '測定値（直接入力）').fill(String(value));
  await field(p, '測定値（直接入力）').press('Enter');
}
/** 1件分の全部の点に値を入れる。ngFirst なら1つ目を公差外にして「公差外のまま進む」まで */
async function fillAll(p, items, { ngFirst = false } = {}) {
  for (let i = 0; i < items.length; i++) {
    await typeValue(p, i + 1, ngFirst && i === 0 ? ngValue(items[i]) : okValue(items[i]));
    if (ngFirst && i === 0) await p.getByRole('dialog').getByRole('button', { name: '公差外のまま進む' }).click();
  }
}
/** 全部の入力件に値を入れて保存する(saved は「n件目まで保存済み」を数える DB の関数) */
async function fillSlots(id, p, items, saved, { ngFirst = false } = {}) {
  const slots = await slotButtons(p).count();
  for (let i = 0; i < slots; i++) {
    await slotButtons(p).nth(i).click();
    await fillAll(p, items, { ngFirst: ngFirst && i === 0 });
    const t0 = Date.now();
    await saveButton(p).click();
    await until(`${i + 1}件目の保存`, () => saved(), (n) => n >= i + 1, 15_000);
    timeObs(id, `${i + 1}件目を保存して DB に出るまで`, t0);
  }
  await p.waitForTimeout(800);
}
const completeButton = (p) => p.getByRole('button', { name: /^(自主検査を完了|測定を終了)$/ });

// ================= S1 =================
// 期待: 製造order・資源CD で探すと、その条件の行だけが出る。1文字は案内、0件は案内。クリアで空欄と仕掛中の一覧に戻る。
await S('S1', '一覧: 検索・0件・クリア', async (id) => {
  const dev = await openList(id);
  const p = dev.page;
  if ((await sql(`select 1 from "SelfInspectionSession" where "completedAt" is null and "invalidatedAt" is null and "supersededAt" is null limit 1`)).length) expect((await bodyText(p)).includes('再開'), '何も絞らない一覧に、仕掛中の「再開」が出ない');
  await field(p, LABEL_ORDER).fill('0');
  await until('1文字の案内', () => bodyText(p), (t) => t.includes('2 文字以上で検索してください'), 5_000).catch(() => { throw new Error('期待外: 1文字では「2 文字以上で検索してください」が出ない'); });
  const c = await pickCandidate(dev, id, { items: [1, 40] });
  await search(dev, id, { order: c.order }, '製造orderで検索→結果');
  let rows = await rowsOf(p);
  expect(rows.length >= 1 && rows.every((r) => r.includes(c.order)), `製造order検索の行が全部その番号ではない(${rows.length}行)`);
  await search(dev, id, { order: 'ZZZZ9999' }, '存在しない文字→0件の案内');
  expect((await bodyText(p)).includes('自主検査対象の候補がありません。'), '0件の案内が出ない');
  await search(dev, id, { resource: c.resource }, '資源CDだけで検索→結果');
  rows = await rowsOf(p);
  expect(rows.length > 0 && rows.every((r) => r.includes(`/ ${c.resource} /`)), '資源CD検索の行に別の資源が混ざる');
  const next = p.getByRole('button', { name: '次のページ' });
  if ((await next.count()) && (await next.isEnabled())) {
    await next.click();
    await until('2ページ目', () => bodyText(p), (t) => t.includes('2 ページ目'), 15_000);
    expect((await rowsOf(p))[0] !== rows[0], '2ページ目が1ページ目と同じ');
  }
  await timed(id, 'クリア→仕掛中の一覧に戻る', async () => { await p.getByRole('button', { name: 'クリア' }).click(); await until('戻る', () => bodyText(p), (t) => !t.includes('検索結果'), 15_000); });
  expect((await field(p, LABEL_ORDER).inputValue()) === '' && (await field(p, '資源CD').inputValue()) === '', 'クリアしても入力欄が空にならない');
});

// ================= S2 =================
// 期待: 移動票・部品番号は読み取り機(キーを速く打つ形、間隔35ms以内・4文字以上・Enter)で入り、氏名はタグで絞れる。不正な番号・未登録タグ・計測機器タグは案内が出る。
await S('S2', '一覧: 移動票・氏名・部品番号のスキャン', async (id) => {
  const dev = await openList(id);
  const p = dev.page;
  const c = await pickCandidate(dev, id, { items: [1, 40] });
  await p.getByRole('button', { name: 'クリア' }).click();
  await p.getByRole('button', { name: '移動票スキャン' }).click();
  expect((await statusText(p)).includes('読み取ってください'), `移動票スキャン待ちの文字が出ない(${await statusText(p)})`);
  await p.keyboard.type(c.order, { delay: 5 });
  await p.keyboard.press('Enter');
  await timed(id, '移動票を読んで結果が出るまで', () => until('移動票', () => statusText(p), (t) => t.includes(`移動票: ${c.order}`), 10_000));
  await until('移動票の結果', () => rowsOf(p), (r) => r.length > 0, 20_000);
  expect((await rowsOf(p)).every((r) => r.includes(c.order)), '移動票で絞った行に別の製造orderが混ざる');
  await p.getByRole('button', { name: 'クリア' }).click();
  await p.getByRole('button', { name: '移動票スキャン' }).click();
  await p.keyboard.type('12345678', { delay: 5 });
  await p.keyboard.press('Enter');
  await until('不正な移動票', () => statusText(p), (t) => t.includes('数字10桁'), 10_000);
  const [emp] = await sql(`select e."displayName" as name, e."nfcTagUid" as uid from "Employee" e where e.status = 'ACTIVE' and e."nfcTagUid" is not null and exists (select 1 from "SelfInspectionLotEntry" x join "SelfInspectionSession" s on s.id = x."sessionId" where x."createdByEmployeeId" = e.id and s."completedAt" is null and s."invalidatedAt" is null and s."supersededAt" is null) order by e."employeeCode" limit 1`);
  const tags = [[emp?.uid, `氏名: ${emp?.name}`], [UNREGISTERED_UID, '未登録'], [(await instrument())?.uid, '計測機器']];
  for (const [uid, word] of tags) {
    if (!uid) { note(id, `流せず(${word}): 条件に合う社員またはタグが DB に無い`); continue; }
    await p.getByRole('button', { name: 'クリア' }).click();
    await p.getByRole('button', { name: '氏名スキャン' }).click();
    await dev.tap(uid);
    await timed(id, `氏名スキャンで「${word.slice(0, 2)}」の知らせが出るまで`, () => until(word, () => statusText(p), (t) => t.includes(word), 10_000));
    if (uid === emp?.uid) expect((await rowsOf(p)).length > 0, '氏名で絞ると0行になる');
  }
  await p.getByRole('button', { name: 'クリア' }).click();
  await p.getByRole('button', { name: '部品番号スキャン' }).click();
  await p.keyboard.type(c.fhincd, { delay: 5 });
  await p.keyboard.press('Enter');
  await until('部品番号', () => statusText(p), (t) => t.includes(c.fhincd), 15_000);
});

// ================= S3 =================
// 期待: 検査資源が複数なら選ぶまでボタンが押せない。「帳票紙印刷」で印刷画面が出て紙帳票が1件増え、戻るボタンは「自主検査へ」で自主検査の一覧へ戻る。「デジタル入力」で選んだ資源の検査ができる。
await S('S3', '検査方法の選択(帳票紙印刷・デジタル入力、検査資源)', async (id) => {
  const dev = await openList(id);
  const p = dev.page;
  const c = await pickCandidate(dev, id, { items: [1, 40] });
  const dlg = await openDialog(dev, id, c);
  const digital = dlg.getByRole('button', { name: 'デジタル入力' });
  const paper = dlg.getByRole('button', { name: '帳票紙印刷' });
  if (await dlg.locator('select').count()) {
    expect((await digital.isDisabled()) && (await paper.isDisabled()), '検査資源が2つあるのに、選ぶ前からボタンが押せる');
    await dlg.locator('select').selectOption(c.resource);
  } else note(id, '検査資源の選択欄が出ない(資源が1つ)。選ぶ前の押せない確認は飛ばす');
  await timed(id, '窓が開いてから2つのボタンが押せるまで', () => until('ボタン', async () => (await digital.isEnabled()) && (await paper.isEnabled()), Boolean, 5_000));
  const [{ n: before }] = await sql(`select count(*)::int as n from "SelfInspectionPaperReport"`);
  await paper.click();
  await timed(id, '帳票紙印刷を押して印刷画面が出るまで', async () => {
    await p.waitForURL(/paper-reports\/.+\/print/, { timeout: 30_000 });
    await until('印刷画面', () => bodyText(p), (t) => t.includes('印刷プレビュー') && !t.includes('図面読込中'), 30_000);
  });
  expect((await sql(`select count(*)::int as n from "SelfInspectionPaperReport"`))[0].n === before + 1, '紙帳票が1件増えていない');
  const back = p.getByRole('button', { name: /自主検査へ|に戻る/ }).or(p.getByRole('link', { name: /自主検査へ|に戻る/ })).first();
  const label = (await back.innerText()).trim();
  const printUrl = p.url();
  await back.click();
  await p.waitForURL((u) => u.href !== printUrl, { timeout: 15_000 });
  note(id, `印刷画面の URL ${printUrl}、戻るボタン「${label}」の行き先 ${new URL(p.url()).pathname}`);
  softExpect(label === '自主検査へ', `印刷画面の戻るボタンが「自主検査へ」ではなく「${label}」`);
  softExpect(new URL(p.url()).pathname.startsWith(INSPECTIONS), `戻るボタンが自主検査の一覧ではなく ${new URL(p.url()).pathname} へ行く`);
  await dev.goto(INSPECTIONS);
  await p.locator('[data-testid=self-inspection-item-primary-row]').first().waitFor({ timeout: 60_000 });
  await startSession(dev, id, c);
  await timed(id, 'デジタル入力を押して測定画面が出るまで', () => p.getByText('測定者NFCタグをスキャン').waitFor({ timeout: 30_000 }));
  const [s] = await sql(`select "productNo", "resourceCd" from "SelfInspectionSession" where id = $1`, [p.url().match(/sessions\/([^/?]+)/)[1]]);
  expect(s.productNo === c.order && s.resourceCd === c.resource, `選んだ製造order・資源と違う検査ができた ${JSON.stringify(s)}`);
});

// ================= S4 =================
// 期待: 社員証を読む前は入力できず案内が出る。社員でないタグ(未登録・計測機器)は「最初に測定者の社員NFCタグをスキャンしてください。」。社員証で入力できる。
await S('S4', '測定者の社員証(読む前は入力できない・未登録タグ)', async (id) => {
  const { dev, sid } = await newSession(id, { items: [1, 40] }, { auth: false });
  const p = dev.page;
  note(id, `読む前の知らせ: 「${await noticeOf(p)}」`);
  expect(await saveButton(p).isDisabled(), '社員証を読む前に「入力を保存」が押せる');
  await pointButton(p, 1).click({ timeout: 3_000 }).catch(() => {});
  expect(await p.getByText('測定者NFCタグをスキャン').isVisible(), '測定点を押したら、社員証の案内が消えた');
  for (const [label, uid] of [['未登録タグ', UNREGISTERED_UID], ['計測機器タグ', (await instrument())?.uid]]) {
    if (!uid) { note(id, `流せず(${label}): DB に無い`); continue; }
    await p.reload(); // 前のタグの知らせを消してから試す
    await p.getByText('測定者NFCタグをスキャン').waitFor({ timeout: 30_000 });
    await awaitOnline(dev, id);
    expect(!(await noticeOf(p)).includes('最初に測定者の社員NFCタグ'), 'かざす前から案内が出ている');
    const resolved = p.waitForResponse((r) => /nfc-tags\/resolve/.test(r.url()), { timeout: 15_000 });
    await dev.tap(uid);
    await resolved;
    await until(`${label}の知らせ`, () => noticeOf(p), (t) => t.includes('最初に測定者の社員NFCタグ'), 10_000).catch(async () => { throw new Error(`期待外: ${label}を読んでも「最初に測定者の社員NFCタグをスキャンしてください。」が出ない(「${await noticeOf(p)}」)`); });
    expect(await p.getByText('測定者NFCタグをスキャン').isVisible(), `${label}で入力できる状態になった`);
  }
  const e = await authenticate(dev, id);
  expect((await bodyText(p)).includes(`現在の測定者: ${e.name}`), '読んだ人の名前が出ない');
  expect((await sql(`select 1 from "SelfInspectionMeasurementActorAuthentication" where "sessionId" = $1`, [sid])).length > 0, '社員証の認証が DB に残らない');
  await dev.tap((await employee(1)).uid);
  await p.waitForTimeout(1500);
  note(id, `読んだ後に別の人のタグ: 知らせ「${await noticeOf(p)}」、${(await bodyText(p)).match(/現在の測定者: \S+/)?.[0]}(確認なしで切り替わるかの記録)`);
});

// ================= S5 =================
// 期待: 点を選んで値を入れると点一覧に値が出て、約0.4秒後に下書きが自動保存され(札と DB)、開き直しても残る。「次の測定点」で次の点へ移り、選択肢でも入れられる。
await S('S5', '測定値の入力(直接入力・選択・次の測定点・下書きの自動保存)', async (id) => {
  const { dev, sid, items } = await newSession(id, { items: [2, 3], qty: [2, 3] });
  const p = dev.page;
  const badge = () => p.getByTestId('self-inspection-autosave-badge').innerText().catch(() => '');
  expect(await saveButton(p).isDisabled(), '何も入れていないのに「入力を保存」が押せる');
  const v1 = okValue(items[0], 0.3);
  await pointButton(p, 1).click();
  await field(p, '測定値（直接入力）').fill(String(v1));
  await timed(id, '値を入れてから下書きの札(自動保存済)が出るまで', () => until('札', badge, (t) => t.includes('自動保存済'), 15_000));
  expect(Math.abs((await dbValue(sid, 1)) - v1) < 1e-9, '自動保存の値が DB に無い');
  await p.getByRole('button', { name: '次の測定点' }).click();
  await timed(id, '「次の測定点」を押して点2の入力欄が出るまで', () => until('点2', () => p.getByTestId('inspection-drawing-value-panel').innerText(), (t) => t.includes('No.2'), 10_000));
  const sel = p.getByLabel('測定値選択');
  if (await sel.count()) {
    const options = (await sel.locator('option').allInnerTexts()).filter((t) => t.trim());
    await sel.selectOption(options[0]);
    await timed(id, '選択肢を選んで点一覧に出るまで', () => until('選択肢', () => summaryOf(p, 2), (t) => t.includes(options[0]), 5_000));
  } else note(id, '点2に選択肢が出ない(直接入力のみ)');
  await dev.reopen(`${INSPECTIONS}/sessions/${sid}`);
  await dev.page.getByText('測定者NFCタグをスキャン').waitFor({ timeout: 60_000 });
  await awaitOnline(dev, id);
  await authenticate(dev, id);
  await timed(id, '開き直して下書きの値が点一覧に戻るまで', () => until('開き直した値', () => summaryOf(dev.page, 1), (t) => t.includes(String(v1)), 20_000));
});

// ================= S6 =================
// 期待: 公差外の値は確定で「公差外の測定値です」が出て、「再入力」で取り消し、「公差外のまま進む」で確認済みになる。確認前と未入力のときは保存できず理由が出る。 保存すると DB が CONFIRMED になり確認の記録が残り、画面は次の入力件へ進む。
await S('S6', '公差外の値・未入力のときの保存', async (id) => {
  const { dev, sid, items } = await newSession(id, { items: [2, 3], qty: [2, 3] });
  const p = dev.page;
  const dlg = p.getByRole('dialog');
  await typeValue(p, 1, ngValue(items[0]));
  await timed(id, '公差外の値を確定してから確認の窓が出るまで', () => dlg.getByText('公差外の測定値です').waitFor({ timeout: 5_000 })).catch(() => { throw new Error('期待外: 公差外の値を確定しても「公差外の測定値です」が出ない'); });
  await dlg.getByRole('button', { name: '再入力' }).click();
  await dlg.waitFor({ state: 'detached', timeout: 5_000 });
  expect(await saveButton(p).isDisabled(), '公差外が未確認のまま「入力を保存」が押せる');
  await field(p, '測定値（直接入力）').press('Enter');
  await dlg.getByRole('button', { name: '公差外のまま進む' }).click();
  for (let i = 1; i < items.length; i++) await typeValue(p, i + 1, okValue(items[i]));
  const t0 = Date.now();
  await saveButton(p).click();
  await until('保存で確定', () => confirmed(sid), (n) => n >= 1, 15_000);
  timeObs(id, '入力を保存を押して DB が確定するまで', t0);
  await timed(id, '保存を押して画面が次の入力件へ進むまで', () => until('次の入力件', () => slotLabel(p), (t) => t.startsWith('2 /'), 10_000));
  expect((await sql(`select count(*)::int as n from "SelfInspectionMeasurementValue" v join "SelfInspectionLotEntry" e on e.id = v."entryId" where e."sessionId" = $1 and v."outOfToleranceAcknowledgedAt" is not null`, [sid]))[0].n >= 1, '公差外を確認して保存したのに、DB に確認の記録が無い');
  await typeValue(p, 1, okValue(items[0]));
  await p.waitForTimeout(600);
  expect((await saveButton(p).isDisabled()) && (await noticeOf(p)).includes('未入力の測定点があります'), `点が未入力のまま保存できる、または案内が出ない(「${await noticeOf(p)}」)`);
});

// ================= S7 =================
// 期待: 全部の入力件を保存すると完了の操作が出る。操作すると(検査員の再測定・記録承認の流れのため)一覧へ戻り、一覧に「検査員測定」「記録確認」が出る。
await S('S7', '複数の入力件を順に保存して完了', async (id) => {
  const { dev, sid, items, c } = await newSession(id, { items: [2, 3], qty: [2, 3] });
  const p = dev.page;
  await fillSlots(id, p, items, () => confirmed(sid));
  const done = completeButton(p);
  expect(!(await done.isDisabled()), `全件保存後も完了ボタンが押せない(知らせ「${await noticeOf(p)}」)`);
  await done.click();
  await timed(id, '完了ボタンを押して一覧へ戻るまで', () => p.waitForURL((u) => !u.pathname.includes('/sessions/'), { timeout: 15_000 }));
  await until('一覧', () => rowsOf(p), (r) => r.some((x) => x.includes(c.order)), 30_000);
  const row = (await rowsOf(p)).find((x) => x.includes(c.order) && x.includes(`/ ${c.resource} /`));
  expect(/検査員測定/.test(row) && /記録確認/.test(row), '完了後の行に「検査員測定」「記録確認」が出ない');
});

// ================= S8 =================
// 期待: 保存した値は、その入力件を選んで直して保存し直せる(変更履歴が残る)。「初期化」は確認のあと新しい検査に作り替え、古い検査は置き換え済みになる。
await S('S8', '保存した値の直し・初期化', async (id) => {
  const { dev, sid, items } = await newSession(id, { items: [1, 3], qty: [2, 3] });
  const p = dev.page;
  const [first, second] = [0.5, 0.25].map((f) => okValue(items[0], f));
  await typeValue(p, 1, first);
  for (let i = 1; i < items.length; i++) await typeValue(p, i + 1, okValue(items[i]));
  await saveButton(p).click();
  await until('保存', () => dbValue(sid, 1, { saved: true }), (v) => v !== undefined && Math.abs(v - first) < 1e-9, 15_000);
  await timed(id, '保存して次の入力件へ進むまで', () => until('次の入力件', () => slotLabel(p), (t) => t.startsWith('2 /'), 10_000));
  await slotButtons(p).first().click();
  await until('保存した値の表示', () => summaryOf(p, 1), (t) => t.includes(String(first)), 10_000);
  await typeValue(p, 1, second);
  const t0 = Date.now();
  await saveButton(p).click();
  await until('直した値', () => dbValue(sid, 1, { saved: true }), (v) => v !== undefined && Math.abs(v - second) < 1e-9, 15_000);
  timeObs(id, '保存した値を直して DB に出るまで', t0);
  expect((await sql(`select count(*)::int as n from "SelfInspectionMeasurementValueRevision" where "sessionId" = $1`, [sid]))[0].n >= 1, '値を直したのに変更履歴が残らない');
  await p.getByRole('button', { name: '初期化' }).click();
  const dlg = p.getByRole('dialog');
  await dlg.getByText('自主検査を初期化しますか？').waitFor();
  const t1 = Date.now();
  await dlg.getByRole('button', { name: '初期化する' }).click();
  await p.waitForURL((u) => !u.pathname.endsWith(sid) && /sessions\//.test(u.pathname), { timeout: 30_000 });
  timeObs(id, '初期化して新しい検査が開くまで', t1);
  const newId = p.url().match(/sessions\/([^/?]+)/)[1];
  const [old] = await sql(`select "supersededAt" as sup from "SelfInspectionSession" where id = $1`, [sid]);
  expect(old.sup !== null && (await confirmed(newId)) === 0, '初期化後、古い検査が置き換え済みでない、または新しい検査が空でない');
});

// ================= S9 =================
// 期待: 検査員が自分の社員証で入り、作業者が確定した入力件ごとに再測定を保存できる。全件を保存した後、完了できない理由 「測定者側でNGだった全測定点に最終OK／NGを入力してください。」が画面の知らせに見える。NGだった点は「最終OK/最終NG」を保存でき、そろうと完了できる(DB の completedAt)。
await S('S9', '検査員の再測定と最終判定', async (id) => {
  const { dev, sid, items } = await newSession(id, { items: [1, 3], qty: [1, 3] });
  await fillSlots(id, dev.page, items, () => confirmed(sid), { ngFirst: true });
  await completeButton(dev.page).click();
  await timed(id, '完了ボタンを押して一覧へ戻るまで', () => dev.page.waitForURL((u) => !u.pathname.includes('/sessions/'), { timeout: 15_000 }));
  await dev.goto(`${INSPECTIONS}/sessions/${sid}/inspector`);
  const p = dev.page;
  await p.getByText('検査員NFCタグをスキャン').waitFor({ timeout: 60_000 });
  await awaitOnline(dev, id);
  await authenticate(dev, id, 1);
  const done = p.getByRole('button', { name: '最終判定を確定して完了' });
  expect(await done.isDisabled(), '再測定をしていないのに「最終判定を確定して完了」が押せる');
  await fillSlots(id, p, items, () => inspectorCount(sid));
  const hint = '測定者側でNGだった全測定点に最終OK／NGを入力してください。';
  note(id, `全件のあと: 完了ボタン ${(await done.isDisabled()) ? '押せない' : '押せる'}、画面の知らせ「${await noticeOf(p)}」、完了ボタンの title「${await done.getAttribute('title')}」`);
  await shot(dev, id, 'all-saved-before-judgement');
  softExpect((await noticeOf(p)).includes(hint), `全件を保存した後、完了できない理由が画面の知らせに出ない(出ている知らせ「${await noticeOf(p)}」)`);
  await slotButtons(p).first().click();
  await p.getByText('測定者NGの最終判定').waitFor({ timeout: 5_000 }).catch(() => { throw new Error('期待外: 1件目を選んでも最終判定の欄が出ない'); });
  await timed(id, '最終判定を保存して DB に出るまで', async () => {
    await p.getByRole('button', { name: '最終OK' }).first().click();
    await p.getByRole('button', { name: '最終判定を保存' }).click();
    await until('最終判定', async () => (await sql(`select count(*)::int as n from "SelfInspectionMeasurementValue" v join "SelfInspectionLotEntry" e on e.id = v."entryId" where e."sessionId" = $1 and v."finalReviewStatus" is not null`, [sid]))[0].n, (n) => n >= 1, 15_000);
  });
  await p.waitForTimeout(800);
  expect(!(await done.isDisabled()), `最終判定のあとも完了が押せない(知らせ「${await noticeOf(p)}」)`);
  await done.click();
  await until('検査の完了', async () => (await sql(`select "completedAt" as c from "SelfInspectionSession" where id = $1`, [sid]))[0].c, Boolean, 15_000);
});

// ================= S10 =================
// 期待: 「未完了」「完了記録」「削除履歴」を切り替えられ、製造orderで絞れる。完了した検査は完了記録に出て、詳細に作業者の値が出る。 削除履歴は DB の削除記録と同じ。使用前点検の切り替えは操作時パスワードが要り、誤りなら変わらず理由が出る。承認の実行は、承認できる記録が無ければ流せず。
await S('S10', '記録確認・承認', async (id) => {
  const [rec] = await sql(`select s."productNo" as p, (select v.value::float8 from "SelfInspectionLotEntry" e join "SelfInspectionMeasurementValue" v on v."entryId" = e.id join "PartMeasurementTemplateItem" i on i.id = v."templateItemId" where e."sessionId" = s.id and v.value is not null order by e."entryIndex", i."sortOrder" limit 1) as v from "SelfInspectionSession" s
    where s."completedAt" is not null and s."invalidatedAt" is null and s."supersededAt" is null order by s."completedAt" desc limit 1`);
  if (!rec) throw new Error('流せず: 完了した検査が DB に無い');
  const dev = await openDevice('sessaku01', `${INSPECTIONS}/record-approvals`);
  const p = dev.page;
  await timed(id, '記録確認を開いて一覧が出るまで', () => until('一覧', () => bodyText(p), (t) => t.includes('検査記録確認') && !t.includes('読込中') && /入力途中|承認|検査員|ありません/.test(t), 30_000));
  await awaitOnline(dev, id);
  const filter = p.getByRole('group', { name: '検査記録の表示フィルター' });
  await filter.getByRole('button', { name: '完了記録' }).click();
  await field(p, '製造order').fill(rec.p);
  await timed(id, '完了記録を製造orderで絞って出るまで', () => until('絞り込み', () => p.getByRole('button').filter({ hasText: rec.p }).count(), (n) => n >= 1, 15_000));
  await p.getByRole('button').filter({ hasText: rec.p }).first().click();
  await timed(id, '詳細が出るまで', () => until('詳細', () => bodyText(p), (t) => t.includes(String(rec.v)), 15_000)).catch(() => { throw new Error(`期待外: 完了した検査の詳細に作業者の値 ${rec.v} が出ない`); });
  await p.getByRole('button', { name: 'クリア' }).click();
  await filter.getByRole('button', { name: '削除履歴' }).click();
  const inv = await sql(`select "productNoSnapshot" as p from "SelfInspectionItemInvalidation"`);
  if (!inv.length) note(id, '流せず(削除履歴): DB に削除記録が無い');
  else await until('削除履歴', () => bodyText(p), (t) => inv.every((r) => t.includes(r.p)), 10_000).catch(() => { throw new Error('期待外: 削除履歴に DB の削除記録が全部出ない'); });
  await filter.getByRole('button', { name: '未完了' }).click();
  const policy = async () => (await sql(`select "requireMeasuringInstrumentTag" as r from "SelfInspectionRegistrationPolicyConfig" where key = 'shared'`))[0]?.r;
  const before = await policy();
  await p.getByRole('button', { name: /計測機器の使用前点検必須/ }).click();
  const dlg = p.getByRole('dialog');
  await dlg.getByLabel('操作時パスワード').fill('wrong-password');
  const denied = p.waitForResponse((r) => r.request().method() === 'PUT' && /registration-policy/.test(r.url()), { timeout: 15_000 });
  await dlg.locator('button[type=submit]').click();
  expect((await denied).status() === 403, '誤ったパスワードなのに断られない');
  await until('パスワード誤りの結果', () => dlg.innerText().catch(() => ''), (t) => !t.includes('変更中') && t.includes('パスワードが違います'), 10_000).catch(() => { throw new Error('期待外: 誤ったパスワードで断られた理由が窓に出ない'); });
  note(id, `誤ったパスワードの窓: ${(await dlg.innerText().catch(() => '(窓なし)')).replace(/\s+/g, ' ')}(403 は期待した断り)`);
  expect((await policy()) === before, '誤ったパスワードで使用前点検必須が変わった');
  note(id, '流せず(承認の実行): 承認できる記録(承認可の状態)を、画面の操作だけで作る手順が無い');
});

// ================= S11 =================
// 期待: 期間を長くしても品番の数は減らず、工程で絞るとその工程の行だけになり、判定の札の数が合い、品番で探せる。 「1段増やす/減らす」は承認者の社員タグが要り、結果の知らせが出る。変化点は種類を選び社員タグで記録でき DB に残る。
await S('S11', '減らせる検査(期間・工程・判定・変化点)', async (id) => {
  const parts = (await sql(`select distinct fhincd from "SelfInspectionSession" where "completedAt" is not null order by 1 limit 8`)).map((r) => r.fhincd);
  if (!parts.length) throw new Error('流せず: 完了した検査が DB に無い');
  const dev = await openDevice('sessaku01', `${INSPECTIONS}/reduction`);
  const p = dev.page;
  const chip = async (name) => Number(((await p.getByRole('button', { name: new RegExp(`^${name}\\s*\\d+$`) }).first().innerText()).match(/\d+/) ?? ['0'])[0]);
  await timed(id, '減らせる検査を開いて一覧が出るまで', () => until('一覧', () => bodyText(p), (t) => t.includes('品番 / 資源') && t.includes('ロット'), 60_000));
  await awaitOnline(dev, id);
  const counts = {};
  for (const days of ['30日', '90日', '180日', 'すべて']) {
    await p.getByRole('button', { name: days, exact: true }).click();
    await p.waitForTimeout(600);
    await until(days, () => bodyText(p), (t) => !t.includes('読込中'), 20_000);
    counts[days] = await chip('すべて');
  }
  note(id, `期間ごとの品番の数 ${JSON.stringify(counts)}`);
  expect(counts['30日'] <= counts['90日'] && counts['90日'] <= counts['180日'], `期間を長くしたのに品番の数が減る ${JSON.stringify(counts)}`);
  for (const [name, other] of [['切削', '・研削・'], ['研削', '・切削・']]) {
    await p.getByRole('button', { name, exact: true }).click();
    await p.waitForTimeout(800);
    expect(!(((await bodyText(p)).split('公差の中での位置')[1] ?? '').split('判定を決めている項目')[0]).includes(other), `工程 ${name} で絞ったのに他の工程の行が残る`);
  }
  await p.getByRole('button', { name: 'すべて', exact: true }).first().click();
  const total = { すべて: await chip('すべて') };
  for (const v of ['増やす', '減らせる', 'もう少し', 'このまま']) total[v] = await chip(v);
  expect(total['増やす'] + total['減らせる'] + total['もう少し'] + total['このまま'] === total['すべて'], `判定の札の数が合わない ${JSON.stringify(total)}`);
  const decided = [];
  for (const f of parts) {
    await field(p, '品番・資源CDで探す').fill(f);
    await p.waitForTimeout(700);
    if (!(await p.getByText(f, { exact: true }).count())) continue;
    await p.getByText(f, { exact: true }).first().click();
    await p.waitForTimeout(500);
    const up = p.getByRole('button', { name: /^1段(増やす|減らす)$/ });
    if (!(await up.count())) continue;
    await up.first().click();
    await p.getByText('承認者の社員タグをタッチ').waitFor({ timeout: 5_000 });
    await dev.tap((await employee()).uid);
    await until('承認の結果', () => p.locator('p[role=status]').allInnerTexts(), (t) => t.length > 0, 15_000).catch(() => {});
    decided.push(await p.locator('p[role=status]').allInnerTexts());
    break;
  }
  note(id, decided.length ? `承認の結果: ${JSON.stringify(decided[0])}` : '流せず(承認の実行): 「1段増やす/減らす」が出る品番が見つからない');
  if (decided.length) softExpect(decided[0].length > 0, '承認の操作の後に、結果の知らせが出ない');
  await field(p, '品番・資源CDで探す').fill(parts[0]);
  await p.waitForTimeout(700);
  await p.getByText(parts[0], { exact: true }).first().click();
  const [{ n: cp0 }] = await sql(`select count(*)::int as n from "SelfInspectionChangePoint"`);
  await p.getByRole('button', { name: '変化点' }).last().click();
  const dlg = p.getByRole('dialog');
  await dlg.getByText('変化点を記録').waitFor({ timeout: 5_000 });
  await dlg.getByRole('group', { name: '変化点の種類' }).getByRole('button').first().click();
  await dlg.getByText('記録する人の社員タグをタッチ').waitFor({ timeout: 5_000 });
  await dev.tap((await employee()).uid);
  await timed(id, '変化点を記録して DB に出るまで', () => until('変化点', async () => (await sql(`select count(*)::int as n from "SelfInspectionChangePoint"`))[0].n, (n) => n > cp0, 15_000));
});

// ================= S13 =================
// 期待: 社員証の後に計測機器のタグをかざすと使用前点検の画面へ移り、社員証をかざすと測定画面へ戻る。点検した人が測定者と同じなら、かざし直さずに続く。点検は画面と DB に残り、測定値を保存できる。
await S('S13', '計測機器の使用前点検', async (id) => {
  const a = await instrument();
  if (!a) throw new Error('流せず: 使える計測機器のタグが DB に無い');
  const { dev, sid, items } = await newSession(id, { items: [1, 3], qty: [2, 3] });
  const p = dev.page;
  const panel = () => p.getByTestId('self-inspection-nfc-registration-panel').innerText().then((t) => t.replace(/\s+/g, ' '));
  await dev.tap(a.uid);
  await timed(id, '計測機器のタグをかざして使用前点検の画面が出るまで', async () => {
    await p.waitForURL(/instruments\/borrow/, { timeout: 15_000 });
    await until('点検項目', () => bodyText(p), (t) => t.includes('点検項目') && t.includes('目視'), 20_000);
  }).catch(() => { throw new Error(`期待外: 計測機器をかざしても使用前点検の画面が出ない(${p.url()})`); });
  await p.waitForTimeout(1500);
  await dev.tap((await employee()).uid);
  await timed(id, '社員タグをかざして測定画面へ戻るまで', () => p.waitForURL(/self-inspection\/sessions\//, { timeout: 20_000 })).catch(async () => { throw new Error(`期待外: 社員タグをかざしても測定画面へ戻らない(${(await bodyText(p)).slice(0, 200)})`); });
  // 点検でかざした人が測定者と同じなら、もう一度かざさずに続く
  await until('測定者', () => bodyText(p), (t) => t.includes('現在の測定者: '), 15_000).catch(() => { throw new Error('期待外: 同じ人が点検したのに、戻った後に社員証を求められる'); });
  await p.waitForTimeout(800);
  expect((await panel()).includes(a.mn), `使用前点検を済ませたのに「計測機器」欄に ${a.mn} が出ない(${await panel()})`);
  expect((await sql(`select count(*)::int as n from "SelfInspectionLotEntryInstrumentUsage" u join "SelfInspectionLotEntry" e on e.id = u."entryId" where e."sessionId" = $1`, [sid]))[0].n >= 1, 'DB の入力件に使用前点検が残らない');
  for (let i = 0; i < items.length; i++) await typeValue(p, i + 1, okValue(items[i]));
  await saveButton(p).click();
  await until('保存', () => confirmed(sid), (n) => n >= 1, 15_000);
  await slotButtons(p).first().click();
  await p.waitForTimeout(800);
  expect((await panel()).includes('使用前点検済') || (await panel()).includes(a.mn), '保存した入力件に使用前点検の表示が無い');
});

// ================= S14 =================
// 期待: 確認済みの公差外を別の公差外へ変更し、再入力を選んで別の件を往復しても確認は復活しない。
await S('S14', '確定済み公差外の修正と入力件の往復', async id => {
  const { dev, sid, items } = await newSession(id, { items: [1, 3], qty: [2, 10] });
  const p = dev.page;
  const first = ngValue(items[0]);
  const changed = Number((first + 1).toFixed(3));
  const saved = () => dbValue(sid, 1, { saved: true });
  await fillAll(p, items, { ngFirst: true });
  await saveButton(p).click();
  await until('確認した値を確定', saved, value => value === first);
  await until('次の入力件', () => slotLabel(p), t => t.startsWith('2 /'), 10_000);
  const select = async index => {
    const slot = slotButtons(p).nth(index);
    await slot.click();
    await until('入力件を選択', () => slot.getAttribute('aria-pressed'), pressed => pressed === 'true');
  };
  await select(0);
  const input = field(p, '測定値（直接入力）');
  await pointButton(p, 1).click();
  await until('確定値を表示', () => input.inputValue(), value => Number(value) === first);
  await typeValue(p, 1, changed);
  await p.getByRole('dialog').getByRole('button', { name: '再入力' }).click();
  expect(await saveButton(p).isDisabled(), '再入力を選んだのに保存できる');
  await select(1);
  await until('2件目の表示', () => input.inputValue(), value => value === '');
  await select(0);
  await pointButton(p, 1).click();
  await until('修正値を表示', () => input.inputValue(), value => Number(value) === changed);
  await until('公差外の状態', () => summaryOf(p, 1), text => /NG・(未確認|確認済み)/.test(text));
  const acknowledged = (await summaryOf(p, 1)).includes('NG・確認済み');
  const enabled = await saveButton(p).isEnabled();
  note(id, '別件から戻った時の状態', { acknowledged, enabled, originalUnchanged: await saved() === first });
  expect(!acknowledged && !enabled, '変更後の値に旧値の確認が復活した');
});

// ================= S15 =================
// 期待: 確定済みの値の未同期修正を破棄する前に確認する。確認が出たら取り消す。
await S('S15', '確定済みの測定値を修正して保存前に一覧へ戻る', async id => {
  const { dev, sid, items } = await newSession(id, { items: [1, 3], qty: [2, 10] });
  const p = dev.page;
  const first = okValue(items[0]);
  const changed = okValue(items[0], 0.75);
  if (first === changed) throw new Error('流せず: 2つの異なる公差内の値が必要');
  const saved = () => dbValue(sid, 1, { saved: true });
  await fillAll(p, items);
  await saveButton(p).click();
  await until('1件目の確定', saved, value => value === first);
  await until('次の入力件', () => slotLabel(p), t => t.startsWith('2 /'), 10_000);
  await slotButtons(p).first().click();
  await pointButton(p, 1).click();
  const input = field(p, '測定値（直接入力）');
  await until('確定値を表示', () => input.inputValue(), value => Number(value) === first);
  await input.fill(String(changed));
  await p.getByText('下書き 未同期', { exact: true }).waitFor({ timeout: 5000 });
  let prompted = false;
  p.once('dialog', async dialog => { prompted = true; await dialog.dismiss(); });
  await p.getByRole('button', { name: '一覧へ', exact: true }).click();
  await until('確認または一覧', async () => prompted || await p.getByRole('dialog').isVisible() || new URL(p.url()).pathname === INSPECTIONS);
  const left = new URL(p.url()).pathname === INSPECTIONS;
  const originalUnchanged = await saved() === first;
  note(id, '未同期修正後の離脱', { left, originalUnchanged, prompted: prompted || await p.getByRole('dialog').isVisible() });
  expect(!left, '未同期の修正を確認せず一覧へ移った');
  expect(originalUnchanged, '確認せずに確定値が書き換わった');
});

await closeAll();
finish('self-inspection-review');
