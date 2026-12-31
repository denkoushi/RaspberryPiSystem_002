// site.sh --site N run haizen-record-review [H1 H2] [EXPECT_FAIL=H1]
// 期間や当日の照合件数に左右されないよう、照合の記録と足取りの応答を固定する。
import { closeAll, finish, openDevice } from './lib.mjs';
import { expect, S, softExpect } from './review-lib.mjs';

const haizen = '/kiosk/inventory/haizen';
const button = (root, name) => root.getByRole('button', { name, exact: true });
const first = '0000000001';
const second = '0000000002';
const records = [first, second].map((orderNo, i) => ({
  id: orderNo, verifiedAt: i ? '2026-12-29T01:00:00Z' : '2026-12-30T01:00:00Z',
  deviceName: '端末' + (i + 1), result: i ? 'not_found' : 'mismatch',
  recheckOutcome: i ? 'match' : null, recheckedAt: i ? '2026-12-29T01:05:00Z' : null,
  reason: null, recheckReason: null, mismatch: i ? null : 'part',
  transfer: { orderNo, partNo: 'P2', fseiban: 'TEST01' },
  actual: { slipNo: 'SLIP-' + (i + 1), partNo: i ? 'P2' : 'P1', fseiban: 'TEST01' },
  fhinmei: '点検部品', machineName: null, placedShelfCodeRaw: null, branchNo: null
}));

async function history() {
  const dev = await openDevice('stonebase01', '/kiosk/purchase-order-lookup');
  const { page } = dev;
  await button(page, 'スキャン').waitFor();
  await page.route(url => url.pathname === '/api/mobile-placement/verify-records', route => {
    softExpect(route.request().method() === 'GET', '閲覧中に照合の記録へGET以外の要求が出た');
    const days = new URL(route.request().url()).searchParams.get('days');
    return route.fulfill({ json: { records: days === '7' ? records : days === '1' ? records.slice(0, 1) : [] } });
  });
  await dev.goto(haizen + '/verify-history?clientKey=' + encodeURIComponent(dev.key));
  await button(page, '未登録 ' + second).waitFor();
  return page;
}

await S('H1', '照合の記録で再照合後の結果に絞り、期間を変えると選択中の明細も切り替わる', async id => {
  const page = await history();
  const table = page.getByRole('table', { name: '照合の記録' });
  const results = page.getByRole('group', { name: '結果' });
  const link = page.getByRole('link', { name: '足取り', exact: true });
  await button(table, '未登録 ' + second).click();
  expect(await link.getAttribute('href') === haizen + '/trail?order=' + second, '2件目を選んでも明細が切り替わらない');
  await button(results, '一致 1').click();
  await page.getByTestId('recheck-line').getByText('一致', { exact: true }).waitFor();
  expect(await table.getByRole('row').count() === 2 && await button(table, '未登録 ' + second).isVisible(),
    '一致に絞った後に再照合対象の1件だけが残らない');
  const expected = process.argv.includes('EXPECT_FAIL=' + id) ? first : second;
  expect(await link.getAttribute('href') === haizen + '/trail?order=' + expected, '再照合した行と足取りのリンクが違う');
  await button(page.getByRole('group', { name: '期間' }), '今日').click();
  await button(results, '全部 1').waitFor();
  await page.getByText('記録はありません', { exact: true }).waitFor();
  expect(!await link.isVisible() && !await page.getByTestId('recheck-line').isVisible(), '期間外の明細が残る');
  await button(results, '全部 1').click();
  await button(table, '不一致 ' + first).waitFor();
  expect(await link.getAttribute('href') === haizen + '/trail?order=' + first, '今日の行に明細が切り替わらない');
});

await S('H2', '2件目の足取りを開き、工順と記録元を組み合わせて絞り、解除する', async () => {
  const page = await history();
  const events = [
    ['10', '棚', '棚へ移動'],
    ['20', '工程', '次の工程を開始'],
    ['10', '照合', '照合を完了'],
    ['20', '棚', '別の棚へ移動']
  ].map(([processOrder, source, title], i) => ({
    id: String(i), processOrder, source, title, date: '2026-12-29', at: '2026-12-29T0' + i + ':00:00Z',
    detail: null, loose: false
  }));
  const trail = {
    orderNo: second, fhinmei: '点検部品', machineName: 'TEST', fseiban: 'TEST01', fhincd: 'P2',
    currentShelves: [], events, steps: [
      { processOrder: '10', resourceName: '切削', status: '完了', tone: 'done' },
      { processOrder: '20', resourceName: '研削', status: '進行中', tone: 'active' }
    ]
  };
  await page.route('**/api/mobile-placement/order-trail?*', route => {
    const order = new URL(route.request().url()).searchParams.get('order');
    return route.fulfill({ json: { trail: order === second ? trail : null } });
  });
  await button(page, '未登録 ' + second).click();
  await page.getByRole('link', { name: '足取り', exact: true }).click();
  const sources = page.getByRole('group', { name: '記録元' });
  await button(sources, '全部 4').waitFor();
  expect(await page.getByLabel('製造オーダー', { exact: true }).inputValue() === second, '選択した番号が引き継がれない');
  const titles = page.getByText(/^(棚へ移動|次の工程を開始|照合を完了|別の棚へ移動)$/);
  const step = page.getByRole('button', { name: /工順 10/ });
  await step.click();
  expect((await titles.allTextContents()).join(',') === '照合を完了,棚へ移動', '工順10の記録が新しい順に並ばない');
  await button(sources, '棚 1').click();
  expect((await titles.allTextContents()).join(',') === '棚へ移動', '棚以外の記録が混ざるか、棚が消える');
  await button(sources, '全部 2').click();
  await step.click();
  expect((await titles.allTextContents()).join(',') === '別の棚へ移動,照合を完了,次の工程を開始,棚へ移動', '絞り込み解除で全件に戻らない');
});

await closeAll();
finish('haizen-record-review');
