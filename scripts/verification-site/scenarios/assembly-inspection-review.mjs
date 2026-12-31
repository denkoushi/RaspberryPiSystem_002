// site.sh --site N run assembly-inspection-review [K1 K2 …] [EXPECT_FAIL=K1]
// K1〜K3 は閲覧のみ。K4 は検証場の下書きを編集。K5・K6 は検索結果と詳細の一致を点検。
import { closeAll, finish, INSPECTIONS, openDevice, sql, until } from './lib.mjs';
import { expect, note, S } from './review-lib.mjs';

const assembly = '/kiosk/assembly';
const button = (page, name) => page.getByRole('button', { name, exact: true });

await S('K1', '訓練の設定を取り消し、入荷状況へ移る', async () => {
  const { page } = await openDevice('stonebase01', assembly + '/training');
  await page.getByTestId('torque-training-nfc-guide').waitFor();
  const input = page.getByLabel('操作時パスワード', { exact: true });
  await button(page, '設定').click();
  await input.fill('123');
  expect(await button(page, '認証する').isDisabled(), '3桁で送信可能');
  await page.keyboard.press('Escape');
  await input.waitFor({ state: 'hidden' });
  await button(page, '設定').click();
  expect(await input.inputValue() === '', '閉じた設定の入力が残る');
  await page.keyboard.press('Escape');
  await button(page, '入荷状況').click();
  await page.getByRole('heading', { name: '入荷状況' }).waitFor();
  const wanted = process.argv.includes('EXPECT_FAIL=K1') ? '/wrong' : assembly + '/arrival';
  expect(new URL(page.url()).pathname === wanted, '入荷状況の遷移先が違う');
});

await S('K2', '要領書の一覧を閉じて開き直し、工房へ移る', async () => {
  const { page } = await openDevice('stonebase01', assembly + '/manuals');
  const toggle = button(page, '一覧を開閉');
  const list = page.getByTestId('procedure-manuals-left');
  await list.waitFor();
  await toggle.click();
  await list.waitFor({ state: 'hidden' });
  await toggle.click();
  await list.waitFor();
  expect(await button(page, '2 ページ表示').isDisabled(), '一覧と見開きが同時に選べる');
  await page.getByRole('link', { name: '作る・直す' }).click();
  await page.getByTestId('procedure-manuals-workshop').waitFor();
  expect(new URL(page.url()).pathname === assembly + '/manuals/workshop', '工房の遷移先が違う');
  await page.getByRole('link', { name: '組立へ戻る' }).click();
  await page.waitForURL(url => url.pathname === assembly);
});

await S('K3', '配膳の足取りで10桁だけ照会し、全消去で結果を閉じる', async id => {
  const { page } = await openDevice('stonebase01', '/kiosk/inventory/haizen/trail');
  const orders = [];
  const isTrail = url => new URL(url).pathname.endsWith('/mobile-placement/order-trail');
  page.on('request', r => { if (isTrail(r.url())) orders.push(new URL(r.url()).searchParams.get('order')); });
  const field = page.getByLabel('製造オーダー', { exact: true });
  await field.fill('000000000');
  await page.waitForURL(url => url.searchParams.get('order') === '000000000');
  expect(orders.length === 0, '9桁で照会された');
  const response = page.waitForResponse(r => isTrail(r.url()), { timeout: 60_000 });
  await button(page, '0').click();
  const result = await response.finally(() => note(id, '10桁での照会', { requests: orders.length }));
  expect(result.ok(), '足取りの照会失敗');
  const { trail } = await result.json();
  const output = trail ? page.getByRole('group', { name: '記録元' }) : page.getByText('一致する品物はありません');
  await output.waitFor();
  await button(page, '1字消す').click();
  await output.waitFor({ state: 'hidden' });
  await button(page, '全部消す').click();
  expect(await field.inputValue() === '' && new URL(page.url()).searchParams.get('order') === '', '入力とURLが一致しない');
  expect(orders.length === 1 && orders[0] === '0000000000', '桁数または照会回数が違う');
});

await S('K4', '部品測定の手動保存後に別の値を入れてすぐ一覧へ戻る', async id => {
  const [draft] = await sql(`SELECT s.id, s.quantity FROM "PartMeasurementSheet" s
    WHERE s.status = 'DRAFT' AND (s.quantity IS NULL OR s.quantity BETWEEN 1 AND 50)
    AND (s."editLockExpiresAt" IS NULL OR s."editLockExpiresAt" < now())
    AND EXISTS (SELECT 1 FROM "PartMeasurementTemplateItem" i WHERE i."templateId" = s."templateId")
    ORDER BY s.quantity IS NULL, s."updatedAt" DESC LIMIT 1`);
  if (!draft) throw new Error('流せず: 個数未設定または1〜50の表形式下書きなし');
  const { page } = await openDevice('stonebase01', '/kiosk/part-measurement/edit/' + draft.id);
  if (draft.quantity == null) await page.getByLabel('個数', { exact: true }).fill('2');
  const cell = page.locator('tbody input[inputmode=decimal]').first();
  await cell.waitFor();
  const first = Number(await cell.inputValue()) === 1 ? '2' : '1';
  const sent = [];
  const path = '/part-measurement/sheets/' + draft.id;
  page.on('request', r => {
    if (r.method() === 'PATCH' && new URL(r.url()).pathname.endsWith(path)) sent.push(r.postDataJSON());
  });
  await cell.fill(first);
  await button(page, '手動保存').click();
  await page.getByText('保存しました。', { exact: true }).waitFor();
  const point = sent.flatMap(body => body.results ?? [])[0];
  expect(point?.pieceIndex === 0 && Number(point.value) === Number(first), '対照の手動保存に測定値がない');
  const read = async () => Number((await sql(`SELECT value FROM "PartMeasurementResult"
    WHERE "sheetId"=$1 AND "templateItemId"=$2 AND "pieceIndex"=0`, [draft.id, point.templateItemId]))[0]?.value);
  expect(await read() === Number(first), '対照の手動保存とDBが不一致');
  const start = Date.now();
  await cell.fill('3');
  await button(page, '一覧へ').click();
  const elapsed = Date.now() - start;
  if (elapsed >= 600) throw new Error('流せず: 入力から離脱まで600ms以上');
  await page.waitForURL(url => url.pathname === '/kiosk/part-measurement');
  try {
    await until('離脱直前の値', read, value => value === 3, 5000);
  } catch (error) {
    if (sent.every(body => !body.results?.some(row => Number(row.value) === 3)) && await read() === Number(first)) {
      throw new Error('期待外: 離脱直前の値が送信されず、手動保存した値のまま');
    }
    throw error;
  } finally {
    note(id, '一覧へ戻った後の記録', { elapsed, patches: sent.length, latestSaved: await read() === 3 });
  }
});

await S('K5', '入荷の検索が0件なら別製番の詳細を出さない', async () => {
  const { page } = await openDevice('stonebase01', assembly + '/arrival');
  const detail = page.getByRole('region', { name: '詳細' });
  await detail.waitFor();
  const keys = page.getByRole('group', { name: '数字テンキー' });
  for (let n = 0; n < 16; n++) await button(keys, '9').click();
  await until('両方とも0件', () => page.getByText('該当なし', { exact: true }).count(), n => n === 2);
  expect(!await detail.isVisible(), '該当なしでも製番の詳細が残る');
});

await S('K6', '減らせる検査の検索が0件なら変化点の操作を残さない', async () => {
  const { page } = await openDevice('stonebase01', INSPECTIONS + '/reduction');
  const action = button(page, '変化点');
  await action.waitFor();
  const input = page.getByLabel('品番・資源CDで探す');
  if (!await input.isVisible()) await button(page, '品番・資源CDの検索を開く').click();
  await input.fill('NO-MATCH-KENSHOBA-000000');
  await page.getByText('該当する記録がありません').waitFor();
  expect(!await action.isVisible() || await action.isDisabled(), '該当なしでも変化点を記録できる状態');
});

await closeAll();
finish('assembly-inspection-review');
