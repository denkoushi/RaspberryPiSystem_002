// site.sh --site N run admin-signage-review [R1 R2 ...] [EXPECT_FAIL=R1]
// ログイン以外の更新操作はしない。R3 は手動取込、R4 は履歴、R6〜R8・R10 は配信内容をブラウザ内だけで差し替える。
import fs from 'node:fs';
import { OUT, closeAll, finish, openDevice } from './lib.mjs';
import { S, expect, note, softExpect } from './review-lib.mjs';

const bad = (id) => process.argv.includes(`EXPECT_FAIL=${id}`);
const button = (page, name) => page.getByRole('button', { name, exact: true });

async function admin() {
  const dev = await openDevice('mac', '/login');
  const p = dev.page;
  try {
    await p.getByLabel('ユーザー名').fill('admin');
    await p.getByLabel('パスワード').fill(process.env.ADMIN_PASSWORD);
    await p.getByRole('checkbox').check();
    await button(p, 'ログイン').click();
    await p.waitForURL((url) => url.pathname === '/admin');
  } catch {
    throw new Error('流せず: 検証場でログインできない');
  }
  return dev;
}

await S('R1', '管理ページを直接開くと該当する見出しが出る', async (id) => {
  const dev = await admin();
  const pages = [
    ['', '貸出中'], ['backup/targets', 'バックアップ対象管理'], ['backup/config-history', 'バックアップ設定変更履歴'],
    ['backup/history', 'バックアップ履歴'], ['gmail/config', 'Gmail設定'], ['jig-placement', '治具の種類'],
    ['pallet-machine-illustrations', 'パレット可視化・加工機イラスト'], ['pallet-tracking-cameras', 'パレット追跡カメラ'],
    ['photo-gallery-seed', '類似ギャラリー教師の登録'], ['photo-loan-label-reviews', '写真持出 VLM ラベル確認'],
    ['placement-photos', '配膳写真'], ['watch-camera', '監視カメラ'], ['local-llm', 'LocalLLM'],
    ['tools/dgx-resource', 'DGXリソース'],
    ['production-schedule-settings', '生産スケジュール設定（切削除外リスト）'], ['reports/loan-report', '貸出レポート'],
  ];
  for (const [path, name] of pages) {
    if (path) await dev.goto('/admin/' + path);
    const heading = dev.page.getByRole('heading', { name, exact: true }).first();
    const shown = await heading.waitFor({ timeout: 12_000 }).then(() => true, () => false);
    softExpect(shown, name + ' が表示されない');
    if (shown) note(id, name);
  }
  for (const name of ['Gmail 下書き作成', 'Gmail 即時送信']) {
    expect(await button(dev.page, name).isDisabled() === !bad(id), name + ' のプレビュー前の状態が違う');
  }
});

await S('R2', 'タブ順を入れ替えて保存せずに戻す', async (id) => {
  const dev = await admin();
  await dev.goto('/admin/kiosk-settings');
  const p = dev.page;
  const rows = p.getByRole('listitem').filter({ has: button(p, '下へ') });
  await rows.first().waitFor();
  const original = await rows.allInnerTexts();
  expect(original.length >= 2 && await button(p, '上へ').first().isDisabled(), '先頭の移動制限');
  await button(p, '下へ').first().click();
  expect(await rows.first().innerText() === original[bad(id) ? 0 : 1], '先頭が入れ替わらない');
  await button(rows.first().locator('xpath=ancestor::section[1]'), '変更を戻す').click();
  expect(JSON.stringify(await rows.allInnerTexts()) === JSON.stringify(original), '順序が戻らない');
});

await S('R3', 'CSVダッシュボードは手動取込を隠し、自動で予定を表示', async (id) => {
  const dev = await admin();
  const p = dev.page;
  await p.route('**/api/csv-import-configs/employees', route => route.fulfill({ json: { config: null } }));
  await p.route('**/api/imports/master/**', route => route.fulfill({ json: { summary: {} } }));
  await dev.goto('/admin/import');
  const file = { name: 'employees.csv', mimeType: 'text/csv', buffer: Buffer.from('employeeCode,lastName,firstName\n') };
  const input = p.locator('input[type=file]').first();
  await input.setInputFiles(file);
  const submit = button(p, '取り込み開始').first();
  await submit.click();
  await p.getByText('取り込み完了', { exact: true }).waitFor();
  expect(await input.inputValue() === '' && await submit.isDisabled(), '取込後にファイルが残った');
  await input.setInputFiles(file);
  expect(await submit.isEnabled(), '同じファイルを再選択できない');
  await p.locator('select:has(option[value="csvDashboards"])').first().selectOption('csvDashboards');
  await button(p, '手動').click();
  await p.getByText(/CSVダッシュボードは手動取り込み/).waitFor();
  expect(await button(p, '取り込み開始').count() === (bad(id) ? 1 : 0), '手動の取込ボタン数が違う');
  await button(p, '自動').click();
  await p.getByRole('heading', { name: '取込スケジュール' }).waitFor();
});

await S('R4', 'Dropbox存在確認済みが0件でも絞り込みを外せる', async (id) => {
  const dev = await admin();
  const p = dev.page;
  const row = { id: 'sample', operationType: 'BACKUP', status: 'COMPLETED', storageProvider: 'dropbox',
    targetKind: 'csv', targetSource: 'items', fileStatus: 'DELETED', backupPath: 'csv/sample', startedAt: '2026-01-01T00:00:00Z' };
  await p.route('**/api/backup/history?*', (route) => {
    const history = new URL(route.request().url()).searchParams.get('operationType') === 'BACKUP' ? [row] : [];
    return route.fulfill({ json: { history, total: history.length, offset: 0, limit: 200 } });
  });
  await dev.goto('/admin/backup/restore');
  const filter = p.getByLabel(/fileStatus=EXISTS/);
  await p.locator('select:has(option[value="sample"])').selectOption('sample');
  // 0件のとき欄自体が消える版でも、チェック後の表示を検査できるようにする。
  await filter.click();
  await p.getByText('該当するDropboxバックアップが見つかりません。').waitFor();
  softExpect(await filter.isVisible() === !bad(id), '絞り込みを解除できない');
  softExpect(await button(p, 'リストア実行').isDisabled(), '一覧が空なのに復元が有効');
  softExpect(await button(p, 'ドライラン').isDisabled(), '一覧が空なのにドライランが有効');
  if (await filter.isVisible()) {
    await filter.uncheck();
    const select = p.locator('select:has(option[value="sample"])');
    expect(await select.inputValue() === '', '絞り込み解除後に選択が復活した');
    for (const [width, height] of [[1440, 900], [1024, 768], [768, 1024], [375, 812]]) {
      await p.setViewportSize({ width, height });
      const box = await filter.boundingBox();
      softExpect(box && box.x >= 0 && box.x + box.width <= width, width + 'px でフィルターが画面外');
      note(id, width + 'px 横のはみ出し ' + await p.evaluate(() => document.documentElement.scrollWidth - innerWidth) + 'px');
    }
  }
});

await S('R5', 'サイネージの旧URLから指定のパネルを開く', async (id) => {
  const dev = await admin();
  for (const [path, name] of [['pdfs', 'ファイルの管理'], ['emergency', '緊急表示']]) {
    await dev.goto('/admin/signage/' + path);
    await dev.page.getByRole('dialog', { name, exact: true }).waitFor();
    expect(new URL(dev.page.url()).pathname === (bad(id) ? '/admin' : '/admin/signage'), '転送先が違う');
  }
});

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="blue"/></svg>';
async function signage(content) {
  const dev = await openDevice('mac', '/login');
  await dev.page.route('**/api/signage/content', (route) => route.fulfill({ json: content }));
  await dev.page.route('**/sample-*.svg', (route) => route.fulfill({ contentType: 'image/svg+xml', body: svg }));
  return dev;
}
const pdf = { id: 'one', name: '左', pages: ['/sample-1.svg', '/sample-2.svg'], slideInterval: 2 };
await S('R6', '通常のPDFが2ページ目に進む', async (id) => {
  const dev = await signage({ contentType: 'PDF', displayMode: 'SLIDESHOW', pdf });
  await dev.goto('/signage');
  await dev.page.getByAltText('PDF Page 1').waitFor();
  const second = dev.page.getByAltText('PDF Page 2');
  await second.waitFor({ timeout: 6000 });
  expect(await second.getAttribute('src') === pdf.pages[bad(id) ? 0 : 1], '2ページ目の画像が違う');
});

await S('R7', '左が固定でも右のPDFは2秒ごとに進む', async (id) => {
  const right = { ...pdf, id: 'two', name: '右', pages: ['/sample-3.svg', '/sample-4.svg'] };
  const dev = await signage({ contentType: 'SPLIT', displayMode: 'SINGLE', pdf, pdfsById: { one: pdf, two: right },
    layoutConfig: { layout: 'SPLIT', slots: [
      { position: 'LEFT', kind: 'pdf', config: { pdfId: 'one', displayMode: 'SINGLE' } },
      { position: 'RIGHT', kind: 'pdf', config: { pdfId: 'two', displayMode: 'SLIDESHOW', slideInterval: 2 } },
    ] } });
  await dev.goto('/signage');
  const p = dev.page;
  await p.getByAltText('PDF Page 1').waitFor();
  const advanced = await p.getByAltText('PDF Page 2').waitFor({ timeout: 6000 }).then(() => true, () => false);
  expect(advanced === !bad(id), '右が2ページ目に進まない');
});

await S('R8', 'PDFと代替画像が共に読めない時に再要求を繰り返さない', async (id) => {
  const dev = await signage({ contentType: 'PDF', displayMode: 'SINGLE', pdf: { ...pdf, pages: ['/broken.png'] } });
  let attempts = 0;
  const invalid = { contentType: 'image/png', body: 'invalid' };
  await dev.page.route('**/broken.png', (route) => route.fulfill(invalid));
  // 再要求が止まらない版でも、2回目には画像を返して終了する。
  await dev.page.route('**/placeholder-pdf.png', (route) => route.fulfill(++attempts === 1 ? invalid : { contentType: 'image/svg+xml', body: svg }));
  await dev.goto('/signage');
  await dev.page.getByAltText('PDF').waitFor({ state: 'attached' });
  await dev.page.waitForFunction(() => document.querySelector('img[alt="PDF"]')?.src.endsWith('/placeholder-pdf.png'));
  await dev.page.waitForLoadState('networkidle');
  note(id, '代替画像の要求 ' + attempts + ' 回');
  expect(attempts === (bad(id) ? 0 : 1), '代替画像の再要求');
});

await S('R9', 'バックアップCSVを全件照合し、非定型の工具番号を復元前に検知する', async (id) => {
  const results = JSON.parse(fs.readFileSync(OUT + '/prepare/csv-check.json', 'utf8'));
  expect(results.length === 2, '準備結果が不足');
  for (const { type, count, parsed, invalid = 0, status, columns, reason } of results) {
    note(id, type + ' 元の件数 ' + count + '、読取 ' + (parsed ?? ('失敗 ' + status + ' ' + reason + ' ' + columns.join(','))));
    if (!count) throw new Error('流せず: ' + type + ' が空');
    if (invalid) note(id, '工具の管理番号形式不一致を検知 ' + invalid + ' 件、元の番号を保持');
    softExpect(parsed !== null && parsed + invalid === count + Number(bad(id)), type + ' の読取件数が一致しない');
  }
});

await S('R10', '軽量表示の画像エラーが次回の正常応答で消える', async (id) => {
  const dev = await openDevice('mac', '/login', { clock: true });
  const p = dev.page;
  let requests = 0;
  await p.route('**/api/signage/current-image?*', route => route.fulfill(++requests === 1
    ? { contentType: 'image/jpeg', body: 'invalid' }
    : { contentType: 'image/svg+xml', body: svg }));
  await dev.goto('/signage-lite?clientKey=client-key-review');
  const warning = p.getByRole('alert').filter({ hasText: '画像を取得できません' });
  await warning.waitFor();
  await p.clock.fastForward(30_000);
  await warning.waitFor({ state: 'hidden' });
  expect(requests === (bad(id) ? 1 : 2), '画像要求数が違う');
  const fits = await p.locator('img[src*="current-image"]').evaluate(img =>
    img.naturalWidth > 0 && img.clientWidth <= innerWidth && img.clientHeight <= innerHeight);
  expect(fits, '画像が読み込めないか画面からはみ出している');
});

await closeAll();
finish('admin-signage-review');
