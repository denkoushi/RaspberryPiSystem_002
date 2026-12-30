// site.sh --site N run production-schedule-review [B1 B2 B3 P1 P2 Q1 Q2 D1 D2 D3 D4 L1 R1] [EXPECT_FAIL=P1]
// 端末を1台ずつ開く。B は実際のページの途中で1回だけ409を返す。P/Q/D/L は応答を固定し、検索履歴の PUT も外へ送らない。
// R1 は検証場の画面から同じ行の順位を2回変更し、復帰後の操作台帳とDBを読む。
import assert from 'node:assert/strict';

import {
  BOARD, band, closeAll, finish, ledgerCounts, openDevice, otherRank, outboxIds, overrideOf,
  pickRanked, rankText, setRank, showBoardList, siteOf, step, until, waitLocalReady
} from './lib.mjs';

const schedule = '/kiosk/production-schedule';
const lookup = '/kiosk/purchase-order-lookup';
const cases = {
  B1: ['mac', '通常端末で途中の409から再読込', board],
  B2: ['sendai01', 'ローカル運用で途中の409から再読込', board],
  B3: ['stonebase01', '圏外表示で途中の409から再読込', board],
  P1: ['mac', '進捗一覧の空表示から手動更新', progress],
  P2: ['mac', '進捗一覧の全てOFFを開き直して復元', progress],
  Q1: ['mac', '回線種別が不明で端末内にデータがなければ照会を送らない', purchase],
  Q2: ['mac', 'Wi-Fi復帰後の再スキャンで次の注文の照会中に前の明細が出ない', purchase],
  D1: ['mac', '納期管理で履歴に登録', history],
  D2: ['mac', '納期管理で履歴の競合を解消して登録', history],
  D3: ['mac', '履歴を読み直す前の連続登録で両製番が残る', history],
  D4: ['mac', '納期管理の資源CDを開き直して復元', resourceFilter],
  L1: ['mac', '順位ボードで製番照合の続きが期限切れでも2行を保持', leaderboard],
  R1: ['sendai01', '圏外で同じ行の順位を2回変更し、復帰後に最後の順位を保持', rankRecovery]
};
const args = process.argv.slice(2);
const selected = args.filter(arg => !arg.startsWith('EXPECT_FAIL='));
const fail = args.find(arg => arg.startsWith('EXPECT_FAIL='))?.slice('EXPECT_FAIL='.length);

async function board(dev, id) {
  let rejected = false;
  let restarted = false;
  let completed = false;
  let snapshot;
  let scope;
  let error;
  const seen = new Set();
  await dev.page.route(/\/api\/kiosk\/production-schedule\/grinding-planning-board\?/, async route => {
    const params = new URL(route.request().url()).searchParams;
    const key = ['plant', 'category', 'view', 'completionFilter', 'scheduleSource'].map(k => params.get(k)).join('|');
    scope ??= key;
    if (scope !== key || completed || error) return route.continue();
    const cursor = Number(params.get('cursor'));
    if (cursor > 0 && !rejected) {
      rejected = true;
      return route.fulfill({ status: 409, json: { errorCode: 'STALE_PLANNING_BOARD_SNAPSHOT' } });
    }
    try {
      const response = await route.fetch({ timeout: 60_000 });
      assert.equal(response.status(), 200);
      const data = await response.json();
      if (cursor === 0) {
        restarted = rejected;
        snapshot = data.snapshotId;
        assert.ok(snapshot);
        seen.clear();
      } else {
        assert.ok(restarted, '409の後に先頭ページを読んでいない');
        assert.equal(params.get('snapshotId'), snapshot);
        assert.equal(data.snapshotId, snapshot);
      }
      for (const item of data.items) {
        assert.ok(!seen.has(item.itemId), '品目の重複');
        seen.add(item.itemId);
      }
      await route.fulfill({ response });
      completed = restarted && data.nextCursor == null;
    } catch (e) {
      error = e;
      await route.abort().catch(() => {});
    }
  });
  await dev.goto(BOARD + '?clientKey=' + encodeURIComponent(dev.key));
  await until('409後に先頭から最終ページまで取得', () => completed || !!error, Boolean, 100_000);
  if (error) throw error;
  const flags = await dev.page.evaluate(key => ({
    local: localStorage.getItem('kiosk.local-operation.enabled:' + key),
    offline: localStorage.getItem('kiosk.planning-board.offline-enabled:' + key)
  }), dev.key);
  assert.equal(flags.local, String(id === 'B2'));
  if (id !== 'B2') assert.equal(flags.offline, String(id === 'B3'));
  await dev.page.locator('[data-gantt-bar-item], [data-planning-board-item-id]').first().waitFor({ timeout: 45_000 });
  console.log(`     再読込後 ${seen.size} 件`);
  assert.equal(seen.size > 0, fail !== id);
}

async function rankRecovery(dev, id) {
  const p = dev.page;
  const site = await siteOf(dev.key);
  await waitLocalReady(dev);
  await showBoardList(p);
  const row = await pickRanked(p, site);
  const first = otherRank(row.rank);
  const last = [3, 4, 5].find(n => n !== first && n !== Number(row.rank));
  assert.deepEqual(await outboxIds(p, dev.key), []);
  dev.setLink('refuse');
  let queued;
  try {
    await band(p).filter({ hasText: '圏外' }).waitFor({ timeout: 120_000 });
    await setRank(p, row.id, first);
    await setRank(p, row.id, last);
    queued = await until('同じ行の送信待ち2件', () => outboxIds(p, dev.key), ids => ids.length === 2);
    assert.equal(new Set(queued).size, 2);
    assert.deepEqual(await overrideOf(site, row.id), row.db);
  } finally { dev.setLink('ok'); }
  await until('復帰後の送信待ち0件', async () => (await outboxIds(p, dev.key)).length, n => n === 0, 180_000);
  assert.deepEqual(Object.values(await ledgerCounts(queued)), [1, 1]);
  const saved = await overrideOf(site, row.id);
  assert.ok(saved.version > row.db.version);
  // DB の alternateRank は間隔を空けた値。選択した番号は開き直した画面で照合する。
  assert.ok(saved.rank != null && saved.rank !== row.db.rank, '保存した並び順が変わっていない');
  await dev.reopen(BOARD + '?clientKey=' + encodeURIComponent(dev.key));
  await showBoardList(dev.page);
  await until('開き直した行の順位', () => rankText(dev.page, row.id), value => value === String(last));
  assert.equal(await rankText(dev.page, row.id), String(fail === id ? first : last));
}

async function progress(dev, id) {
  const path = schedule + '/progress-overview';
  const row = { fseiban: 'AUDIT01', seibanJoinKey: 'AUDIT01', machineName: 'TEST', parts: [], dueDate: null };
  let empty = id === 'P1';
  await dev.terminal.context.route('**/api' + path, route => route.fulfill({ json: { overview: {
    updatedAt: null, registeredFseibans: empty ? [] : [row.fseiban], scheduled: [], unscheduled: empty ? [] : [row]
  } } }));
  await dev.goto(path);
  const button = () => dev.page.getByRole('button', { name: /製番フィルタ/ });
  if (empty) {
    await dev.page.getByText('登録製番がありません', { exact: false }).waitFor();
    assert.ok(await button().isDisabled());
    empty = false;
    await dev.page.getByRole('button', { name: '手動更新' }).click();
  }
  await dev.page.getByRole('button', { name: '製番フィルタ (1/1)' }).waitFor();
  await button().click();
  await dev.page.getByRole('button', { name: '全てOFF' }).click();
  await dev.page.getByText('フィルタで非表示', { exact: false }).waitFor();
  if (id === 'P2') {
    await dev.reopen(path);
    await dev.page.getByRole('button', { name: /製番フィルタ \([01]\/1\)/ }).waitFor();
  }
  assert.equal(await button().innerText(), fail === id ? '製番フィルタ (1/1)' : '製番フィルタ (0/1)');
}

async function purchase(dev, id) {
  const p = dev.page;
  // 回線種別・映像・読取値を代替する。モーダルと照会処理は本物を通す。
  await p.evaluate(() => {
    Object.defineProperty(navigator, 'connection', { value: Object.assign(new EventTarget(), { type: 'unknown' }) });
    navigator.mediaDevices.getUserMedia = async () => new MediaStream();
    // 映像のフレーム待ちを省き、読取結果を渡す。
    HTMLVideoElement.prototype.play = async function () {
      Object.defineProperty(this, 'readyState', { configurable: true, value: 4 });
    };
    window.BarcodeDetector = class {
      static async getSupportedFormats() { return ['code_128', 'code_39', 'itf', 'ean_13', 'ean_8']; }
      async detect() { return [{ rawValue: window.testOrder, format: 'code_128' }]; }
    };
  });
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  let pending = false;
  const requests = [];
  await p.route('**/api' + lookup + '/*', async route => {
    const purchaseOrderNo = new URL(route.request().url()).pathname.split('/').at(-1);
    requests.push(purchaseOrderNo);
    const second = purchaseOrderNo === '0000000002';
    if (second) { pending = true; await hold; }
    return route.fulfill({ json: { purchaseOrderNo, rows: second ? [] : [{
      machineName: 'TEST', seiban: 'AUDIT01', purchasePartName: 'TEST-A', masterPartName: 'TEST-A',
      purchasePartCodeRaw: 'A', purchasePartCodeNormalized: 'A', acceptedQuantity: 1, plannedStartDate: null
    }] } });
  });
  const scan = async value => {
    await p.evaluate(order => { window.testOrder = order; }, value);
    await p.getByRole('button', { name: 'スキャン', exact: true }).click();
  };
  await scan('0000000001');
  await p.getByText('Mobile local data unavailable offline', { exact: true }).waitFor();
  assert.deepEqual(requests, fail === id && id === 'Q1' ? ['0000000001'] : []);
  if (id === 'Q1') return;
  await p.evaluate(() => {
    navigator.connection.type = 'wifi';
    navigator.connection.dispatchEvent(new Event('change'));
  });
  let stale;
  try {
    await scan('0000000001');
    await p.getByText('AUDIT01', { exact: true }).waitFor();
    await scan('0000000002');
    await until('次の照会が到着', () => pending);
    await p.getByText('照会中…').waitFor();
    assert.equal(await p.getByLabel('注文番号10桁（スキャンで入力）').inputValue(), '0000000002');
    stale = await p.getByText('AUDIT01', { exact: true }).isVisible();
  } finally { release(); }
  await p.getByText('データがありません').waitFor();
  assert.deepEqual(requests, ['0000000001', '0000000002']);
  assert.equal(stale, fail === id, '次の照会中の前注文の明細表示');
}

async function leaderboard(dev, id) {
  const p = dev.page;
  const deviceScopeKey = 'AUDIT';
  const resourceCd = '305';
  const fseiban = 'AUDIT01';
  const api = '**/api' + schedule;
  await p.evaluate(value => localStorage.setItem('leader-order-board-search-conditions', JSON.stringify({
    schemaVersion: 1, conditions: { activeQueries: [value], showGrindingResources: true }
  })), fseiban);
  await p.route(api + '/manual-order/site-devices?*', route =>
    route.fulfill({ json: { deviceScopeKeys: [deviceScopeKey] } }));
  await p.route(api + '/manual-order-resource-assignments*', route =>
    route.fulfill({ json: { assignments: [{ deviceScopeKey, resourceCds: [resourceCd] }] } }));
  await p.route(api + '/search-state', route =>
    route.fulfill({ headers: { etag: '"1"' }, json: { state: { history: [fseiban] }, updatedAt: null } }));
  // 架空の端末と行の補助情報も固定し、実データの順位・検査情報を混ぜない。
  await p.route(api + '/order-usage?*', route => route.fulfill({ json: { usage: { [resourceCd]: [1, 2, 3] } } }));
  await p.route(api + '/leaderboard-decorations', route => route.fulfill({ json: { rowDecorations: [] } }));
  const rows = [1, 2, 3].map(n => ({
    id: '00000000-0000-4000-8000-00000000000' + n, occurredAt: '2026-12-30T01:00:00Z', updatedAt: null,
    processingOrder: n,
    rowData: { FSIGENCD: resourceCd, FSEIBAN: n === 3 ? 'OTHER' : fseiban, ProductNo: 'PO' + n, FHINCD: 'PART' + n }
  }));
  await p.route(api + '/leaderboard-board?*', route => {
    const filtered = new URL(route.request().url()).searchParams.get('q') === fseiban;
    const total = filtered ? 2 : 3;
    return route.fulfill({ json: {
      page: 1, pageSize: 80, total, rows: filtered ? rows.slice(0, 1) : rows,
      resources: [{ resourceCd, pageSize: 80, total, hasMore: filtered, nextCursor: filtered ? 1 : 3,
        snapshotId: '00000000-0000-4000-8000-000000000004' }]
    } });
  });
  await p.route(api + '/leaderboard-board/continue', route => route.fulfill({ json: { snapshotExpired: true } }));
  const continued = p.waitForResponse(response => response.url().endsWith('/leaderboard-board/continue'));
  await dev.goto(schedule + '/leader-order-board?clientKey=' + encodeURIComponent(dev.key));
  await (await continued).finished();
  await p.getByLabel('資源内の順位 1、タップで変更').waitFor();
  await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const ranks = await p.getByRole('button', { name: /^資源内の順位/ }).allTextContents();
  assert.deepEqual(ranks, fail === id ? ['1'] : ['1', '2']);
}

async function history(dev, id) {
  const p = dev.page;
  const conflict = id === 'D2';
  const writes = [];
  let state = { history: ['BASE'] };
  const updatedAt = '2026-12-30T03:00:00Z';
  await p.route('**/api' + schedule + '/search-state', route => {
    const request = route.request();
    if (request.method() === 'PUT') {
      writes.push([request.headers()['if-match'], request.postDataJSON().state.history]);
      if (conflict && writes.length === 1) return route.fulfill({ status: 409, json: {
        errorCode: 'SEARCH_STATE_CONFLICT', details: { state: { history: ['OTHER', 'BASE'] }, updatedAt, etag: '"2"' }
      } });
      state = request.postDataJSON().state;
    }
    return route.fulfill({ headers: { etag: writes.length ? '"3"' : '"1"' }, json: { state, updatedAt } });
  });
  await dev.goto(schedule + '/due-management');
  const input = p.getByPlaceholder('製番を検索');
  await p.getByText('BASE', { exact: true }).first().waitFor();
  await input.fill('AUDIT01');
  await input.press('Enter');
  await until('登録要求', () => writes.length, n => n >= (conflict ? 2 : 1));
  const expected = [['"1"', ['AUDIT01', 'BASE']]];
  if (conflict) expected.push(['"2"', ['AUDIT01', 'OTHER', 'BASE']]);
  assert.deepEqual(writes, expected);
  await until('登録成功後の入力欄', () => input.inputValue(), value => value === '', 5000);
  if (id === 'D3') {
    await input.fill('AUDIT02');
    await input.press('Enter');
    await until('2件目の登録要求', () => writes.length, n => n >= 2);
    expected.push(['"3"', ['AUDIT02', 'AUDIT01', 'BASE']]);
    assert.deepEqual(writes[1], expected[1], `2件目の If-Match と履歴 ${JSON.stringify(writes[1])}`);
  }
  assert.deepEqual(writes, fail === id ? [] : expected);
}

async function resourceFilter(dev, id) {
  const path = schedule + '/due-management';
  await dev.terminal.context.route(/\/api\/kiosk\/production-schedule\/resources(?:\?|$)/,
    route => route.fulfill({ json: { resources: ['305', '033'] } }));
  const filter = () => dev.page.getByLabel('資源CDフィルタ');
  const loaded = () => filter().locator('option[value="305"]').waitFor({ state: 'attached' });
  await dev.goto(path);
  await loaded();
  await filter().selectOption('305');
  await until('資源選択の保存', () => dev.page.evaluate(() =>
    JSON.parse(localStorage.getItem('due-management-resource-filters'))?.selectedResourceCd), value => value === '305');
  await dev.reopen(path);
  await loaded();
  assert.equal(await filter().inputValue(), fail === id ? '033' : '305');
}

for (const id of selected.length ? selected : Object.keys(cases)) {
  const [name, label, run] = cases[id] ?? [];
  await step(`${id} ${label ?? '番号が不正'}`, async () => {
    assert.ok(run);
    const dev = await openDevice(name, run === rankRecovery ? BOARD : lookup);
    if (run !== rankRecovery) await dev.page.getByRole('button', { name: 'スキャン', exact: true }).waitFor();
    await run(dev, id);
  });
  await closeAll();
}
finish('production-schedule-review');
