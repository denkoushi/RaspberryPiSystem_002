// site.sh --site N run schedule-floor-review [F1 F2 F3] [EXPECT_FAIL=F1]
// 一覧・手動順番・負荷平準化。検索履歴と順位の保存はブラウザ内で受け、検証場のデータを変えない。
import { closeAll, finish, openDevice, until } from './lib.mjs';
import { expect, S } from './review-lib.mjs';

const schedule = '/kiosk/production-schedule';
const api = '**/api' + schedule;
const button = (root, name) => root.getByRole('button', { name, exact: true });

// ルートを設定してから対象画面の最初の読み込みを始める。
async function start() {
  const dev = await openDevice('stonebase01', '/kiosk/purchase-order-lookup');
  await button(dev.page, 'スキャン').waitFor();
  return dev;
}

async function scheduleRows(page) {
  const rows = [1, 2].map(n => ({
    id: '00000000-0000-4000-8000-00000000000' + n, occurredAt: '2026-12-01T00:00:00Z',
    updatedAt: null, processingOrder: n, note: n === 1 ? '確認' : null,
    rowData: { ProductNo: 'ORDER-' + n, FSEIBAN: 'TEST01', FHINCD: 'PART-' + n,
      FHINMEI: '部品' + n, FSIGENCD: '305', FKOJUN: '10', FKOJUNST: '未完了' }
  }));
  let state = { history: [] };
  await page.route(api + '/search-state', route => {
    if (route.request().method() === 'PUT') state = route.request().postDataJSON().state;
    return route.fulfill({ headers: { etag: '"1"' }, json: { state, updatedAt: null } });
  });
  await page.route(api + '/resources*', route => route.fulfill({ json: { resources: ['305'] } }));
  await page.route(api + '/order-usage*', route => route.fulfill({ json: { usage: { '305': rows.map(r => r.processingOrder) } } }));
  await page.route(api + '?*', route => {
    const params = new URL(route.request().url()).searchParams;
    const selected = rows.filter(row => (params.get('q') === row.rowData.FSEIBAN ||
      (!params.has('q') && params.get('resourceCds') === row.rowData.FSIGENCD)) &&
      (params.get('hasNoteOnly') !== 'true' || row.note));
    return route.fulfill({ json: { page: 1, pageSize: 400, total: selected.length, rows: selected } });
  });
  return rows;
}

await S('F1', '一覧で前後に空白のある製番を検索し、備考ありに絞ってからクリア', async id => {
  const dev = await start();
  const { page } = dev;
  await scheduleRows(page);
  await dev.goto(schedule + '?clientKey=' + encodeURIComponent(dev.key));
  await page.getByTitle('マウスを乗せて検索バーと資源フィルタを表示').hover();
  const input = page.getByPlaceholder('製造order番号 / 製番で検索');
  await input.fill('  TEST01  ');
  await button(page, '検索').click();
  expect(await input.inputValue() === 'TEST01', '検索後の製番に空白が残る');
  const table = page.getByRole('table');
  const order = n => table.getByText('ORDER-' + n, { exact: true });
  await order(1).waitFor();
  await order(2).waitFor();
  await button(page, '備考あり').click();
  await order(2).waitFor({ state: 'hidden' });
  await order(1).waitFor();
  const remaining = process.argv.includes('EXPECT_FAIL=' + id) ? 2 : 1;
  expect(await order(remaining).isVisible(), '備考ありの行が残らない');
  await button(page, 'クリア').click();
  await page.getByText('検索してください。', { exact: true }).waitFor();
  expect(await input.inputValue() === '' && !await table.isVisible(), 'クリア後も入力または結果が残る');
});

await S('F2', '手動順番で使用中の順位を除き、空き順位を保存して再読込する', async () => {
  const dev = await start();
  const { page } = dev;
  const rows = await scheduleRows(page);
  const deviceScopeKey = 'audit';
  const resourceCd = '305';
  const resource = { resourceCd, assignedCount: 2, maxOrderNumber: 2, rows: [] };
  await page.route(api + '/manual-order/site-devices?*', route =>
    route.fulfill({ json: { deviceScopeKeys: [deviceScopeKey] } }));
  await page.route(api + '/manual-order-resource-assignments*', route =>
    route.fulfill({ json: { assignments: [{ deviceScopeKey, resourceCds: [resourceCd] }] } }));
  await page.route(api + '/due-management/manual-order-overview?*', route =>
    route.fulfill({ json: { devices: [{ deviceScopeKey, label: '点検端末', resources: [resource] }] } }));
  const writes = [];
  await page.route(api + '/*/order', route => {
    const req = route.request();
    const data = req.postDataJSON();
    writes.push({ method: req.method(), path: new URL(req.url()).pathname, data });
    rows[0].processingOrder = data.orderNumber;
    return route.fulfill({ json: { success: true, orderNumber: data.orderNumber } });
  });
  await dev.goto(schedule + '/manual-order?clientKey=' + encodeURIComponent(dev.key));
  await button(page, '点検端末 を編集').click();
  const rank = n => button(page, '資源内の順位 ' + n + '、タップで変更');
  await rank(1).click();
  const picker = page.getByRole('dialog', { name: '順位を選択' });
  await button(picker, '3').waitFor();
  await button(picker, '2').waitFor({ state: 'detached' });
  await button(picker, '3').click();
  await until('順位の保存要求', () => writes.length);
  const [write] = writes;
  expect(write.method === 'PUT' && write.path === '/api' + schedule + '/' + rows[0].id + '/order' &&
    write.data.resourceCd === resourceCd && write.data.orderNumber === 3, '保存先の行・資源・順位が違う');
  await rank(3).waitFor();
  await page.reload();
  await button(page, '点検端末 を編集').click();
  await rank(3).waitFor();
  // 横に2件並ぶ場合もあるので、行単位ではなく表示順に番号と順位を組にする。
  const table = page.getByRole('table');
  const orders = await table.getByText(/^ORDER-\d+$/).allTextContents();
  const ranks = await table.getByRole('button', { name: /^資源内の順位/ }).allTextContents();
  const pairs = orders.map((order, i) => order + '=' + ranks[i]?.trim()).sort();
  expect(pairs.join(',') === 'ORDER-1=3,ORDER-2=2' && writes.length === 1, '再読込後の行と順位が違うか二重に保存された');
});

await S('F3', '負荷平準化で超過分を別の資源に移管し、1つ戻す', async () => {
  const dev = await start();
  const { page } = dev;
  // 033 の負荷は 110 時間、能力は 100 時間。034 へ 30 時間の行を移せる。
  const month = '2026-10';
  const resources = ['033', '034'].map(resourceCd => ({
    resourceCd, classCode: 'H', workCalendarMode: 'weekdays', baseCapacityMinutes: 6000, capacityByMonth: { [month]: 6000 }
  }));
  const rows = [80, 30, 40].map((hours, i) => ({
    rowId: 'r' + i, resourceCd: i === 2 ? '034' : '033', fseiban: 'TEST01', productNo: String(i),
    fhincd: 'P-' + i, fhinmei: '部品' + i, machineName: 'TEST', totalMinutes: hours * 60,
    plannedStartDate: '2026-10-05', effectiveDueDate: '2026-10-20', late: false,
    allocations: [{ bucket: month, minutes: hours * 60 }]
  }));
  await page.route(api + '/load-balancing/workspace?*', route => route.fulfill({ json: {
    siteKey: '点検', today: '2026-10-01', fromMonth: month, toMonth: month, months: [month],
    rows, resources, unallocatedRows: [], transferRules: [{ fromClassCode: 'H', toClassCode: 'H', priority: 1, efficiencyRatio: 1 }]
  } }));
  await dev.goto(schedule + '/load-balancing?clientKey=' + encodeURIComponent(dev.key));
  const bar = page.getByTestId('load-balancing-scenario-bar');
  const auto = button(page, '自動選定');
  const undo = button(page, '1つ戻す');
  const transfer = page.getByTestId('load-balancing-cell-detail').getByText(/→ 034/);
  await auto.click();
  await transfer.waitFor();
  expect(await bar.getByText('移管 1 · 30H', { exact: true }).isVisible(), '移管の件数か時間が違う');
  expect(await bar.getByText('10 → 0H', { exact: true }).isVisible(), '移管前後の超過計が違う');
  await undo.click();
  await bar.getByText('—', { exact: true }).waitFor();
  expect(!await transfer.isVisible(), '取り消した移管先が明細に残る');
  expect(await undo.isDisabled() && await auto.isEnabled(), '取り消しても超過または履歴が元に戻らない');
});

await closeAll();
finish('schedule-floor-review');
