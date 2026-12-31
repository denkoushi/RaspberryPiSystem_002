// site.sh --site N run measurement-record-review [M1 M2] [EXPECT_FAIL=M1]
// 部品測定の単独画面。照会と記録表を開く要求はブラウザ内で受け、下書きやロックを作らない。
import { closeAll, finish, openDevice } from './lib.mjs';
import { expect, S } from './review-lib.mjs';

const top = '/kiosk/part-measurement';
const api = '**/api/part-measurement';
const button = (page, name) => page.getByRole('button', { name, exact: true });

await S('M1', '同じ移動票の2候補から工順20を選び、テンプレートの照会まで工順を引き継ぐ', async id => {
  const { page } = await openDevice('stonebase01', top);
  const productNo = '0000000123';
  const candidates = [10, 20].map(fkojun => ({
    scheduleRowId: 'row-' + fkojun, fkojun, productNo, resourceCd: '305',
    fseiban: 'TEST01', fhincd: 'PART01', fhinmei: '点検部品', machineName: 'TEST'
  }));
  let ticket;
  let template;
  const opens = [];
  await page.route(api + '/resolve-ticket', route => {
    ticket = route.request().postDataJSON();
    return route.fulfill({ json: { ambiguous: true, processGroup: 'grinding', candidates, selected: null } });
  });
  await page.route(api + '/sheets/find-or-open', route => {
    const header = route.request().postDataJSON();
    opens.push(header);
    return route.fulfill({ json: { mode: 'needs_template', header } });
  });
  await page.route(api + '/templates/candidates?*', route => {
    template = new URL(route.request().url()).searchParams;
    return route.fulfill({ json: { candidates: [] } });
  });
  await button(page, '研削').click();
  await page.getByLabel('製造order番号', { exact: true }).fill(productNo);
  await page.getByLabel('資源CD絞込（任意）').fill(' 305 ');
  await button(page, '日程を照会').click();
  await page.getByRole('button', { name: /工順 10 / }).waitFor();
  expect(ticket.productNo === productNo && ticket.processGroup === 'grinding' && ticket.resourceCd === '305',
    '日程照会の番号・工程・資源が入力と違う');
  expect(opens.length === 0, '選択する前に記録表を開いた');
  await page.getByRole('button', { name: /工順 20 / }).click();
  await page.getByText('候補がありません。新規テンプレを作成してください。', { exact: true }).waitFor();
  const selected = process.argv.includes('EXPECT_FAIL=' + id) ? 'row-10' : 'row-20';
  expect(opens.length === 1 && opens[0].scheduleRowId === selected && opens[0].fkojun === '20' &&
    opens[0].scannedBarcodeRaw === productNo, '選んだ日程行・工順・移動票と開いた記録表の要求が違う');
  expect(template.get('fkojun') === '20' && template.get('fhincd') === 'PART01' &&
    template.get('resourceCd') === '305' && template.get('processGroup') === 'grinding',
    'テンプレートの照会に選択した工順・品番・資源・工程が引き継がれない');
});

await S('M2', '確定記録の続きは検索時の条件で取得し、再検索では新条件の先頭に戻る', async () => {
  const { page } = await openDevice('stonebase01', top);
  const requests = [];
  await page.route(api + '/sheets/finalized?*', route => {
    const params = new URL(route.request().url()).searchParams;
    requests.push([params.get('fseiban'), params.get('includeCancelled'), params.get('cursor')]);
    const n = requests.length;
    const sheet = {
      id: 'sheet-' + n, productNo: '000000000' + n, fhincd: 'PART-' + n, resourceCdSnapshot: '305',
      quantity: n === 2 ? 1 : 2, status: n === 3 ? 'CANCELLED' : 'FINALIZED',
      template: { fhincd: 'PART-' + n, visualTemplate: { drawingImageRelativePath: 'test.png' },
        items: [{ markerXRatio: 0.5, markerYRatio: 0.5, lowerLimit: 1, upperLimit: 2 }] }
    };
    return route.fulfill({ json: { sheets: [sheet], nextCursor: n === 1 ? 'next' : null } });
  });
  await button(page, '確定記録の閲覧').click();
  const field = page.getByLabel('製番', { exact: true });
  const search = button(page, '検索');
  const more = button(page, 'さらに読み込む');
  const links = page.getByRole('link', { name: '開く', exact: true });
  const paths = () => links.evaluateAll(nodes => nodes.map(a => a.pathname));
  await field.fill(' TEST01 ');
  await search.click();
  await more.waitFor();
  await field.fill('TEST02');
  await page.getByLabel('取消済みを含む').check();
  await more.click();
  await more.waitFor({ state: 'hidden' });
  const both = await paths();
  expect(both.length === 2 && both[0] === top + '/edit/sheet-1' && both[1] === top + '/inspection/edit/sheet-2',
    '追加読込で表形式・図面付きの記録の順番か開き先が違う');
  await search.click();
  await page.getByText('CANCELLED', { exact: true }).waitFor();
  const latest = await paths();
  expect(latest.length === 1 && latest[0] === top + '/edit/sheet-3', '再検索で前の記録が残るか開き先が違う');
  expect(JSON.stringify(requests) === JSON.stringify([
    ['TEST01', 'false', null], ['TEST01', 'false', 'next'], ['TEST02', 'true', null]
  ]), '検索条件・取消済みの指定・続きの位置が違う');
});

await closeAll();
finish('measurement-record-review');
