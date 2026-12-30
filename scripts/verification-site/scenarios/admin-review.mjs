// 管理画面の総点検(A1〜A4)。見つけて証拠を残すだけで、アプリは直さない。
// 使い方: site.sh run <この台本の絶対パス> [A1 A3 …](番号を付けるとその番号だけ)。EXPECT_FAIL=A1 のように付けると、その番号の期待値を1つ変えて落ちることを見る。
// DB は読むだけ。A1(と、行が無いときの A2)の書き込みは画面から。A4 の PDF は admin-review.api.mjs が先に作る。
import fs from 'node:fs';
import { OUT, closeAll, finish, openDevice, sql, until } from './lib.mjs';
import { S, expect, note, shot, softExpect } from './review-lib.mjs';

const bad = (id) => process.argv.includes(`EXPECT_FAIL=${id}`);
const SUPPLEMENT = '8f0b8d6e-4b77-4e7e-8d9a-6c8b2f5d1a31'; // shared-types の PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID
const WRITE = (r) => /\/api\/imports\/schedule/.test(r.url()) && r.request().method() !== 'GET';

/** 管理画面を開く。ログインを求められたら admin で入って開き直す */
async function openAdmin(dev, path, ready) {
  await dev.goto(path);
  const user = dev.page.getByLabel('ユーザー名');
  await until('画面かログイン', async () => (await user.isVisible()) || (await ready.isVisible()), Boolean, 30_000);
  if (await user.isVisible()) {
    await user.fill('admin');
    try {
      await dev.page.getByLabel('パスワード').fill(process.env.ADMIN_PASSWORD);
      await dev.page.getByRole('checkbox').check(); // 「7日間…維持する」。付けないと、開き直すたびにログアウトする
      await dev.page.getByRole('button', { name: 'ログイン' }).click();
      await until('ログイン', () => dev.page.url(), (u) => !u.includes('/login'), 30_000);
    } catch { throw new Error('流せず: admin でログインできない'); } // 元のエラーには入力値が出ることがあるので捨てる
    // ログインすると、元の画面へ自動で戻る
  }
  await ready.waitFor({ timeout: 30_000 });
}

// ---- 取込スケジュール ----
/** 「自動」の画面を開き直して、API が返したスケジュールの一覧を返す */
async function openSchedules(dev, again = true) {
  const res = dev.page.waitForResponse((r) => /\/api\/imports\/schedule$/.test(r.url()) && r.request().method() === 'GET' && r.ok(), { timeout: 60_000 });
  res.catch(() => {});
  const auto = dev.page.getByRole('button', { name: '自動', exact: true });
  await openAdmin(dev, '/admin/import', auto);
  await auto.click();
  await dev.page.getByRole('heading', { name: '取込スケジュール' }).waitFor({ timeout: 30_000 });
  // 返事の本文の読み取りには時間の上限が無いので、15秒で開き直す(1回だけ)
  let timer;
  const body = await Promise.race([res.then((r) => r.json()), new Promise((done) => { timer = setTimeout(done, 15_000, null); })]).finally(() => clearTimeout(timer));
  if (body) return body.schedules;
  if (!again) throw new Error('流せず: 取込スケジュールの返事の本文を読めない');
  return openSchedules(dev, false);
}
const aside = (p) => p.locator('aside').filter({ has: p.locator('h3') }).last();
async function selectRow(p, scheduleId) {
  const rows = p.locator('button[aria-pressed]:has(> span.truncate)');
  await rows.first().waitFor({ timeout: 30_000 });
  for (let i = 0; i < (await rows.count()); i++) {
    await rows.nth(i).click();
    if ((await aside(p).locator('small').innerText()) === scheduleId) return (await aside(p).locator('h3').innerText()).trim();
  }
  throw new Error(`流せず: 一覧に ${scheduleId} の行が無い`);
}
const press = (p, group, name) => aside(p).getByRole('group', { name: group, exact: true }).getByRole('button', { name, exact: true }).click();
const pressed = (p, group) => aside(p).getByRole('group', { name: group, exact: true }).locator('[aria-pressed="true"]').innerText();
const stepBtn = (p, label, dir = '遅く') => aside(p).getByRole('button', { name: `${label}を1つ${dir}`, exact: true });
const output = (p, label) => stepBtn(p, label).locator('xpath=../output').innerText();
const saveButton = (p) => aside(p).getByRole('button', { name: /^(保存( \d+)?|重なりあり・保存)$/ });
/** 保存して書き込みの返事を待つ。重なりの確認が出たら「このまま保存する」まで押して true */
async function save(p) {
  const button = saveButton(p);
  if (await button.isDisabled()) return false;
  const res = p.waitForResponse(WRITE, { timeout: 30_000 });
  res.catch(() => {});
  const overlap = (await button.innerText()).includes('重なり');
  await button.click();
  if (overlap) await aside(p).getByRole('button', { name: 'このまま保存する' }).click();
  const r = await res;
  expect(r.ok(), `保存が ${r.status()} で断られた`);
  return overlap;
}
/** 曜日 day の hour 時の枠を押して、その行の印の数を返す(画面が計算した時間軸) */
async function marks(p, name, day, hour, atNight) {
  await p.getByRole('group', { name: '曜日' }).first().getByRole('button').nth(day).click(); // 並びは 日〜土
  const button = p.getByRole('group', { name: '時間帯' }).getByRole('button', { name: new RegExp(`^${hour}時( |$)`) });
  await button.click();
  const label = await button.getAttribute('aria-label');
  softExpect(/ 夜/.test(label) === atNight, `${hour}時の枠の「夜」の表示が違う(${label})`);
  return p.locator('[data-marker]').evaluateAll((els, name) => els.filter((e) => e.getAttribute('aria-label').startsWith(`${name} `) && /^\d/.test(e.getAttribute('aria-label').slice(name.length + 1))).length, name);
}
/** cron の曜日欄から、その曜日と前の曜日の両方で動く曜日(0=日)を選ぶ */
function runDay(cron) {
  const field = String(cron).trim().split(/\s+/)[4] ?? '*';
  const days = new Set(field === '*' ? [0, 1, 2, 3, 4, 5, 6] : field.split(',').flatMap((part) => { const [a, b = a] = part.split('-').map(Number); return Array.from({ length: b - a + 1 }, (_, i) => (a + i) % 7); }));
  const day = [1, 2, 3, 4, 5, 6, 0].find((d) => days.has(d) && days.has((d + 6) % 7));
  if (day === undefined) throw new Error(`流せず: 連続する曜日が無い(${cron})`);
  return day;
}

await S('A1', '#3601 毎時の取込の「夜」の保存と次回の予定', async (id) => {
  const dev = await openDevice('mac', '/login');
  let list = await openSchedules(dev);
  const p = dev.page;
  const hourly = (s) => /^(\*(\/\d+)?|\d+(-\d+)?\/\d+|\d+(,\d+)*) \* /.test(s.schedule);
  const gated = (s) => s.provider === 'gmail' && s.targets?.some((t) => t.type === 'csvDashboards');
  const usable = list.filter((s) => s.enabled).sort((a, b) => Number(!!a.night) - Number(!!b.night) || Number(!!gated(b)) - Number(!!gated(a)));
  let target = usable.find((s) => hourly(s) && gated(s)); // 順番待ちの対象でない取込は「別枠で動くため重なりません」になる
  const converted = !target;
  target ??= usable.find((s) => /^\d+ \d+ \* /.test(s.schedule));
  if (!target) throw new Error('流せず: 有効な毎時・1日1回の取込が無い');
  if (target.night) note(id, `${target.id} に前の夜の設定が残っていた(最後に「なし」へ戻す)`);
  let name = await selectRow(p, target.id);
  const daily = converted ? { hour: parseInt(await output(p, '時'), 10), minute: parseInt(await output(p, '分'), 10) } : null;
  let minute0 = null, overlapSeen = false;
  const reload = async () => { list = await openSchedules(dev); name = await selectRow(p, target.id); return list.find((s) => s.id === target.id); };
  try {
    if (converted) { await press(p, '周期', '毎時').catch(() => aside(p).getByRole('button', { name: '毎時', exact: true }).click()); note(id, `順番待ちの対象(CSV ダッシュボード)に有効な毎時の取込が無いので、1日1回の ${target.id} を毎時に変えて流した`); }
    const day = runDay(target.schedule);
    for (const [label, interval] of [['止める', null], ['60', 60]]) {
      await press(p, '夜', 'あり');
      await press(p, '夜の間隔（分）', label);
      const shown = { start: await output(p, '夜の始まり'), end: await output(p, '夜の終わり') };
      overlapSeen = (await save(p)) || overlapSeen;
      const stored = await reload();
      const night = stored.night;
      const want = bad(id) && interval === 60 ? 30 : interval;
      expect(night && night.intervalMinutes === want, `API の夜の間隔が ${JSON.stringify(night?.intervalMinutes)}(期待 ${want})`);
      expect(`${String(night.startHour).padStart(2, '0')}:00` === shown.start && `${String(night.endHour).padStart(2, '0')}:00` === shown.end, `API の夜の時刻が画面と違う(${JSON.stringify(night)})`);
      expect((await pressed(p, '夜')) === 'あり' && (await pressed(p, '夜の間隔（分）')) === label, `開き直した画面の「夜」「夜の間隔」が保存した値でない`);
      expect((await output(p, '夜の始まり')) === shown.start && (await output(p, '夜の終わり')) === shown.end, '開き直した画面の「夜の始まり」「夜の終わり」が違う');
      if (interval) expect((await output(p, '夜の開始の分')) === `:${String(night.startMinute).padStart(2, '0')}`, '画面と API の夜の開始の分が違う');
      const perNight = interval ? 1 : 0;
      for (const hour of [(night.startHour + 2) % 24, (night.startHour + 6) % 24]) {
        const n = await marks(p, name, day, hour, true);
        softExpect(n === perNight, `夜の間隔「${label}」: ${hour}時の予定が ${n} 件(期待 ${perNight} 件)`);
      }
      const noon = await marks(p, name, day, (night.endHour + 4) % 24, false);
      softExpect(noon >= 1, `夜の間隔「${label}」: 昼の予定が無い`);
      note(id, `夜の間隔「${label}」: 保存 ${JSON.stringify(night)}、昼の1時間の予定 ${noon} 件`);
      await shot(dev, id, `night-${label}`);
    }
    // 重なりの確認がまだ出ていなければ、開始の分をずらして出す
    if (!overlapSeen) {
      minute0 = await output(p, '開始の分').catch(() => null);
      for (let i = 0; minute0 && i < 60 && !overlapSeen; i++) {
        await stepBtn(p, '開始の分').click();
        overlapSeen = (await saveButton(p).innerText()).includes('重なり');
      }
      if (overlapSeen) await save(p);
    }
  } finally {
    await reload(); // 保存していない下書きは捨てる
    for (let i = 0; minute0 && i < 60 && (await output(p, '開始の分')) !== minute0; i++) await stepBtn(p, '開始の分', '早く').click();
    await press(p, '夜', 'なし');
    if (converted) {
      await aside(p).getByRole('button', { name: '1日1回', exact: true }).click();
      for (const [label, want] of [['時', daily.hour], ['分', daily.minute]]) for (let i = 0; i < 60 && parseInt(await output(p, label), 10) !== want; i++) await stepBtn(p, label).click();
    }
    await save(p);
    const restored = await reload();
    softExpect(!restored.night, '「なし」で保存したのに、夜の設定が残っている');
    if (!target.night) softExpect(restored.schedule === target.schedule, `取込の時刻が元に戻っていない(${target.schedule} → ${restored.schedule})`);
  }
  note(id, '次回の予定はサーバーの API に無く、画面が計算した時間軸で見た。夜に実際に止まる所は見ていない');
  if (!overlapSeen) throw new Error('流せず: 「重なりあり・保存」が出る条件を作れなかった(夜の確認と復元は済んでいる)');
});

await S('A2', '#3824 「生産日程 注文補足」の件名', async (id) => {
  const dev = await openDevice('mac', '/login');
  const list = await openSchedules(dev);
  const p = dev.page;
  const isSupplement = (s) => s.targets?.some((t) => t.source === SUPPLEMENT);
  let row = list.find(isSupplement);
  if (!row) {
    await p.getByRole('button', { name: '＋ 新規' }).click();
    const form = p.getByRole('dialog', { name: '新規スケジュール作成' });
    const select = (value) => form.locator('select').filter({ has: p.locator(`option[value="${value}"]`) }).last();
    await select('gmail').selectOption('gmail');
    if (!(await select('csvDashboards').count())) await form.getByRole('button', { name: '+ 対象を追加' }).click();
    await select('csvDashboards').selectOption('csvDashboards');
    await select(SUPPLEMENT).selectOption(SUPPLEMENT, { timeout: 15_000 }).catch(() => { throw new Error('流せず: 画面の一覧に注文補足のダッシュボードが無い'); });
    await form.locator('#enabled').uncheck(); // 外の通信が無いので無効のまま
    const res = p.waitForResponse(WRITE);
    await form.getByRole('button', { name: '作成' }).click();
    expect((await res).ok(), '注文補足のスケジュールを作れない');
    row = (await openSchedules(dev)).find(isSupplement);
    note(id, `設定に無かったので、画面から無効のスケジュール ${row.id} を足した`);
  }
  const name = await selectRow(p, row.id);
  const subjects = aside(p).locator('h3 + div > span');
  const want = bad(id) ? '部品納期' : '部品納期個数';
  const texts = await subjects.allInnerTexts();
  await shot(dev, id, 'supplement');
  expect(texts.includes(want), `${name} の詳細の名前の下が ${JSON.stringify(texts)}(期待 ${want})`);
  const [h, s] = [await aside(p).locator('h3').boundingBox(), await subjects.first().boundingBox()];
  expect(s.y >= h.y + h.height - 1, '件名が名前の下に無い');
  const other = list.find((x) => x.provider === 'dropbox');
  if (!other) return note(id, 'Gmail でない取込の行が無いので、件名が出ないことは見ていない');
  await selectRow(p, other.id);
  expect((await subjects.count()) === 0, `Gmail でない ${other.id} に件名が出ている`);
});

// ---- クライアント端末 ----
await S('A3', '#3751 端末の右の欄の本体・CPU・メモリ・ストレージ・種類・容量', async (id) => {
  const rows = await sql(`select d.name, i.body, i.cpu, i.memory, i.storage, i."storageType", i.capacity from "ClientInventory" i
    join "ClientDevice" d on i."clientId"::text = coalesce(d."statusClientId"::text, d.id::text)
    join "ClientStatus" s on s."clientId"::text = i."clientId"::text
    where coalesce(i.body, '') <> '' and coalesce(i.storage, '') <> '' and (select count(*) from "ClientDevice" x where x.name = d.name) = 1 order by d.name`);
  const columns = [['本体', 'body'], ['CPU', 'cpu'], ['メモリ', 'memory'], ['ストレージ', 'storage'], ['種類', 'storageType'], ['容量', 'capacity']];
  const values = (r) => Object.fromEntries(columns.map(([label, col]) => [label, r[col] || '-']));
  const second = rows.find((r) => JSON.stringify(values(r)) !== JSON.stringify(values(rows[0])));
  if (!second) throw new Error('流せず: 本体とストレージがあり値の違う端末が2台そろわない');
  const dev = await openDevice('mac', '/login');
  const p = dev.page;
  const search = p.getByLabel('端末を検索');
  await openAdmin(dev, '/admin/clients', p.getByRole('heading', { name: 'クライアント端末' }));
  await p.getByRole('tab', { name: '端末' }).click();
  for (const [n, row] of [rows[0], second].entries()) {
    await search.fill(row.name);
    await p.locator('tr button').filter({ has: p.getByText(row.name, { exact: true }) }).first().click();
    await until('右の欄の名前', () => p.getByLabel('クライアント名').inputValue(), (v) => v === row.name, 15_000);
    const want = values(row);
    if (bad(id) && n === 0) want['本体'] += 'x';
    const read = () => p.locator('dl').filter({ has: p.locator('dt', { hasText: /^本体$/ }) }).first()
      .evaluate((dl) => Object.fromEntries([...dl.querySelectorAll('dt')].map((dt) => [dt.textContent.trim(), dt.nextElementSibling.textContent.trim()])), null, { timeout: 2_000 }).catch(() => ({}));
    const got = await until('右の欄の値', read, (g) => columns.every(([label]) => g[label] === want[label]), 15_000).catch(read);
    await shot(dev, id, `device${n + 1}`);
    for (const [label] of columns) expect(got[label] === want[label], `${row.name} の「${label}」が ${got[label]}(DB は ${want[label]})`);
  }
});

// ---- 週次サマリー ----
/** 1本の PDF の大きさ・台帳の中身・続きのページの見出し・ページ全体の画像 */
function checkPdf(id, label, d, limit) {
  note(id, `${label}: ${d.bytes} バイト、${d.pageCount} ページ`);
  if (limit) softExpect(d.bytes < limit, `${label}: ${d.bytes} バイトで、斜線を直す前の ${limit} バイトより小さくない`);
  const squash = (t) => t.replace(/\s+/g, '');
  const linesOf = (t) => t.split('\n').map(squash).filter(Boolean);
  let first = d.pages.length;
  while (first > 0 && linesOf(d.pages[first - 1])[0] === '機器台帳') first--; // 台帳は末尾にまとまる(表紙の目次の文字は数えない)
  const ledger = d.pages.slice(first);
  expect(ledger.length > 0, `${label}: 機器台帳のページが無い`);
  const all = squash(ledger.join(''));
  const names = [...d.clients, ...d.network.flatMap((n) => [n.role, n.model])].filter(Boolean);
  const missing = names.filter((n) => !all.includes(squash(n)));
  softExpect(!missing.length, `${label}: 台帳に出ていない ${missing.length} 件(${missing.slice(0, 5).join(', ')})`);
  for (const [i, page] of ledger.slice(1).entries()) {
    const lines = linesOf(page).slice(1);
    const head = /^(端末本体|役割メーカー)/.test(lines[0]) ? lines[1] : lines[0];
    softExpect(['サーバー', 'キオスク', 'サイネージ', 'ネットワーク機器'].includes(head), `${label}: 台帳の ${i + 2} ページ目の先頭が分類の見出しでない(${head})`);
  }
  const [w, h] = d.pageSize;
  const full = d.images.filter((m) => (m.width / m.xppi) * 72 >= w * 0.9 && (m.height / m.yppi) * 72 >= h * 0.9);
  softExpect(!full.length, `${label}: ページ全体の大きさの画像がある(ページ ${full.map((m) => m.page).join(',')})`);
  return ledger.length;
}
await S('A4', '#3754 週次サマリーの PDF と送信のカード', async (id) => {
  const file = `${OUT}/prepare/weekly.json`;
  if (!fs.existsSync(file)) throw new Error('流せず: 準備(admin-review.api.mjs)の結果が無い');
  const { weekly, many, before, error } = JSON.parse(fs.readFileSync(file, 'utf8'));
  expect(!error, `PDF の生成でエラー: ${error}`);
  // 大きさは週のデータとページの数で変わるので、同じデータを直す前の斜線で描いた PDF と比べる
  note(id, `同じデータを直す前の斜線で描くと ${before.bytes} バイト、画像 ${before.images.length} 枚`);
  checkPdf(id, '写しの台帳', weekly, bad(id) ? 1000 : before.bytes);
  expect(checkPdf(id, '約80台の台帳', many) >= 2, '約80台でも台帳が続きのページにならない');
  const dev = await openDevice('mac', '/login');
  const p = dev.page;
  const title = p.getByText('週次サマリー(検査点検記録)の送信');
  await openAdmin(dev, '/admin/gmail/config', title);
  await until('カードの中身', () => p.getByText('送る日時').first().isVisible(), Boolean, 30_000);
  expect((await p.getByText('送信設定を読み込めませんでした').count()) === 0, '週次サマリーのカードがエラーになっている');
  await title.scrollIntoViewIfNeeded();
  await shot(dev, id, 'weekly-card');
});

await closeAll();
finish('admin-review');
