// site.sh --site N run kiosk-assets-review [K1 K2 …]。K6 EXPECT_FAIL=K6 で判定の反転を確認。
// 準備で試験用工具・社員を作り、画面でのみ貸出操作を行う。K5 は貸出を送信前に遮断する。
// K2・K3 は持出拒否を仮定した調査用。運用判断が未確定のため、番号を明示したときだけ検査する。
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { OUT, closeAll, finish, openDevice, sql, until } from './lib.mjs';
import { S, expect, obs, softExpect } from './review-lib.mjs';

const button = (p, name) => p.getByRole('button', { name, exact: true });
const heading = (p, name) => p.getByRole('heading', { name, exact: true }).waitFor();
const loanPost = (p, action) => p.waitForResponse(r =>
  r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/tools/loans/' + action));
const fixture = id => JSON.parse(readFileSync(OUT + '/prepare/assets.json', 'utf8'))[id];
async function borrow(id) {
  const f = fixture(id);
  const dev = await openDevice('sessaku01', '/kiosk/tag');
  await dev.reopen('/kiosk/tag'); // 偽 NFC を取り付けてから開く
  const p = dev.page;
  await heading(p, '持出フロー');
  await dev.tap(f.itemUid);
  await p.getByText(f.itemUid, { exact: true }).waitFor();
  const [response] = await Promise.all([loanPost(p, 'borrow'), dev.tap(f.employeeUid)]);
  const state = async () => (await sql(`select i.status, count(l.id)::int as total,
    count(l.id) filter (where l."returnedAt" is null and l."cancelledAt" is null)::int as active,
    count(l."returnedAt")::int as returned, count(l."cancelledAt")::int as cancelled,
    count(l.id) filter (where l."employeeId" = $2)::int as matched
    from "Item" i left join "Loan" l on i.id = l."itemId" where i.id = $1 group by i.status`, [f.itemId, f.employeeId]))[0];
  const row = await state();
  obs(id, { http: response.status(), ...row });
  const card = p.getByTestId('kiosk-active-loan-card').filter({ has: p.getByText(f.name, { exact: true }) });
  return { p, response, row, state, card };
}

for (const [id, action] of [['K1', '返却'], ['K4', '取消']]) {
  await S(id, '工具の持出と' + action, async () => {
    const { p, response, row, state, card } = await borrow(id);
    expect(response.ok() && row.status === 'IN_USE' && row.total === 1 && row.active === 1 && row.matched === 1, '持出が1件成立しない');
    softExpect(await p.getByText('登録完了', { exact: true }).waitFor({ timeout: 2500 }).then(() => true, () => false), '持出成立後に登録完了が出ない');
    await card.waitFor();
    const cancel = action === '取消';
    if (cancel) {
      await button(card, '取消').click();
      await button(p, 'キャンセル').click();
      expect((await state()).active === 1, '確認を閉じると取消された');
      await button(card, '取消').click();
    }
    const [result] = await Promise.all([loanPost(p, cancel ? 'cancel' : 'return'),
      button(cancel ? p : card, cancel ? '取り消す' : '返却').click()]);
    expect(result.ok(), action + 'に失敗');
    await card.waitFor({ state: 'detached' });
    const after = await state();
    obs(id, after);
    expect(after.status === 'AVAILABLE' && after.total === 1 && after.active === 0 &&
      after.cancelled === Number(cancel) && after.returned === Number(!cancel), action + '後の状態が不整合');
  });
}

for (const [id, title] of [['K2', '整備中工具'], ['K3', '利用停止社員']]) {
  if (!process.argv.slice(2).includes(id)) continue;
  await S(id, '仮説検査：' + title + 'の持出を拒否', async () => {
    const { response, row } = await borrow(id);
    expect([400, 403, 409, 422].includes(response.status()) && row.total === 0 &&
      row.status === (id === 'K2' ? 'MAINTENANCE' : 'AVAILABLE'), title + 'の持出を拒否して状態を維持できない');
  });
}

await S('K5', '吊具の1枚目だけでは社員欄を埋めない', async () => {
  const dev = await openDevice('sessaku01', '/kiosk/rigging/borrow');
  let posts = 0;
  await dev.terminal.context.route('**/rigging-gears/by-tag/ABCD1234', route =>
    route.fulfill({ json: { riggingGear: { name: '検証用吊具' } } }));
  await dev.terminal.context.route('**/rigging-gears/borrow', route => {
    posts++;
    return route.fulfill({ status: 409, json: { message: '検証用遮断' } });
  });
  await dev.reopen('/kiosk/rigging/borrow');
  const p = dev.page;
  await heading(p, '吊具 持出');
  await dev.tap('ABCD1234');
  await p.getByText('検証用吊具', { exact: true }).waitFor();
  expect(await p.getByText('ABCD1234', { exact: true }).count() === 1 && posts === 0, '吊具タグを社員タグとしても処理した');
});

await S('K6', 'パレットの時間帯変更で再生を停止し、軌跡を切替', async () => {
  const { page: p } = await openDevice('sessaku01', '/kiosk/pallet-tracking');
  await button(p, '再生').click();
  await button(p, '停止').waitFor();
  const [r] = await Promise.all([p.waitForResponse(r => r.url().includes('/pallet-tracking/timeline?') &&
    r.request().method() === 'GET' && Date.parse(new URL(r.url()).searchParams.get('from')) < Date.now() - 3 * 3600000), button(p, '4時間').click()]);
  const range = new URL(r.url()).searchParams;
  const hours = (Date.parse(range.get('to')) - Date.parse(range.get('from'))) / 3600000;
  expect(r.ok() && hours === (process.argv.includes('EXPECT_FAIL=K6') ? 1 : 4), '追跡の取得範囲が違う');
  await button(p, '再生').waitFor();
  await button(p, '軌跡').click();
  expect(await button(p, '軌跡').getAttribute('aria-pressed') === 'false', '軌跡が消えない');
});

await S('K7', 'パレット可視化から治具配置へ', async () => {
  const { page: p } = await openDevice('sessaku01', '/kiosk/pallet-visualization');
  await heading(p, 'パレット可視化');
  await p.getByRole('link', { name: '治具配置', exact: true }).click();
  await heading(p, '治具配置');
  expect(new URL(p.url()).pathname === '/kiosk/pallet-visualization/jig-placement', '治具配置の遷移先が違う');
});

await S('K8', '要領書の検索で空白を除き、該当なしを表示', async () => {
  const { page: p } = await openDevice('sessaku01', '/kiosk/documents');
  const q = '検証台本' + Date.now();
  const [r] = await Promise.all([p.waitForResponse(r => r.url().includes('/kiosk-documents?') &&
    new URL(r.url()).searchParams.get('q') === q), p.getByPlaceholder('ファイル名・タイトルで検索').fill('  ' + q + '  ')]);
  expect(r.ok() && (await r.json()).documents.length === 0, '要領書検索の結果が違う');
  await p.getByText('表示する要領書がありません').waitFor();
});

await S('K9', '旧Zero2W割当と棚登録の入口は棚マスタに合流', async () => {
  const dev = await openDevice('sessaku01', '/kiosk/mobile-placement/zero2w-assignment');
  for (const path of ['zero2w-assignment', 'shelf-register']) {
    if (path === 'shelf-register') await dev.goto('/kiosk/mobile-placement/' + path);
    await heading(dev.page, '棚マスタ');
    expect(new URL(dev.page.url()).pathname === '/kiosk/mobile-placement/shelf-master', path + 'の遷移先が違う');
    await button(dev.page, '配膳へ戻る').click();
    await until('配膳に戻る', () => new URL(dev.page.url()).pathname, v => v === '/kiosk/mobile-placement');
  }
});

await S('K10', '写真持出を別端末で返却後、同一キー・同一画像の再送で貸出を増やさない', async id => {
  const f = fixture(id);
  const dev = await openDevice('sessaku01', '/kiosk/photo');
  const context = dev.terminal.context;
  // 実カメラの代わりに無地の映像を渡す。撮影・圧縮・送信は画面の処理を通す。
  await context.addInitScript(() => {
    if (location.pathname !== '/kiosk/photo') return; // 開き直す途中の空ページにはカメラがない
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 240;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#7492bd';
      const stream = canvas.captureStream(10);
      const paint = () => {
        if (stream.getVideoTracks()[0].readyState === 'ended') return;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        requestAnimationFrame(paint);
      };
      paint();
      return stream;
    };
  });
  let body;
  const key = randomUUID();
  await context.route('**/tools/loans/photo-borrow', route => {
    // 初回の応答を取り損ねた端末が、保存済みリクエストをそのまま再送する状況を作る。
    body ??= route.request().postDataBuffer();
    return route.continue({ headers: { ...route.request().headers(), 'idempotency-key': key }, postData: body });
  });
  const sendPhoto = async () => {
    await dev.reopen('/kiosk/photo');
    await dev.page.getByText('従業員タグをスキャンしてください', { exact: true }).waitFor();
    // ページがマウントから500msの間だけNFCを捨てるため、受付開始を待つ。
    await dev.page.waitForTimeout(550);
    const [r] = await Promise.all([loanPost(dev.page, 'photo-borrow'), dev.tap(f.employeeUid)]);
    expect(r.ok(), '写真持出の応答 ' + r.status());
    return (await r.json()).loan;
  };
  const first = await sendPhoto();
  const other = await openDevice('sendai01', '/kiosk/tag');
  const card = other.page.getByTestId('kiosk-active-loan-card').filter({ hasText: '検証台本' + f.employeeUid });
  const [r] = await Promise.all([loanPost(other.page, 'return'), button(card, '返却').click()]);
  expect(r.ok() && (await r.json()).loan.clientId === first.clientId, '返却時に写真の持出端末が変わった');
  const [closed] = await sql(`select "clientId" from "Transaction" where "loanId" = $1 and action = 'RETURN'`, [first.id]);
  expect(closed?.clientId && closed.clientId !== first.clientId, '別端末での返却履歴が残らない');
  const replay = await sendPhoto();
  const [counts] = await sql(`select count(*)::int as total, count("returnedAt")::int as returned
    from "Loan" where "employeeId" = $1 and "photoBorrowIdempotencyKey" = $2::uuid`, [f.employeeId, key]);
  obs(id, { ...counts, sameId: first.id === replay.id });
  expect(first.id === replay.id && counts.total === 1 && counts.returned === 1, '返却済み写真の再送が新しい持出になった');
});

await S('K11', '同じ工具への2端末同時持出は1件だけ成立', async id => {
  const f = fixture(id);
  const devices = [];
  for (const name of ['sessaku01', 'sendai01']) {
    const dev = await openDevice(name, '/kiosk/tag');
    await dev.reopen('/kiosk/tag');
    await heading(dev.page, '持出フロー');
    await dev.tap(f.itemUid);
    await dev.page.getByText(f.itemUid, { exact: true }).waitFor();
    devices.push(dev);
  }
  const results = await Promise.all(devices.map(async dev => {
    const [r] = await Promise.all([loanPost(dev.page, 'borrow'), dev.tap(f.employeeUid)]);
    return r.status();
  }));
  const rows = await sql(`select id from "Loan" where "itemId" = $1 and "returnedAt" is null and "cancelledAt" is null`, [f.itemId]);
  obs(id, { results, active: rows.length });
  expect(results.sort().join() === '200,409' && rows.length === 1, '持出の応答または貸出件数が不整合');
});

await S('K12', '同じ工具の返却と取消を競合させ、片方だけ確定', async id => {
  const { p, card, state, response } = await borrow(id);
  expect(response.ok(), '前提となる持出が失敗');
  await card.waitFor();
  const other = await openDevice('sendai01', '/kiosk/tag');
  const second = other.page.getByTestId('kiosk-active-loan-card').filter({ hasText: fixture(id).name });
  await button(second, '取消').click();
  for (const page of [p, other.page]) page.on('dialog', dialog => dialog.dismiss());
  const [ret, cancel] = await Promise.all([loanPost(p, 'return'), loanPost(other.page, 'cancel'),
    button(card, '返却').click(), button(other.page, '取り消す').click()]);
  const row = await state();
  obs(id, { ...row, returnStatus: ret.status(), cancelStatus: cancel.status() });
  expect([ret.status(), cancel.status()].sort().join() === '200,409' && row.active === 0 && row.total === 1 &&
    row.status === 'AVAILABLE' && row.returned === Number(ret.ok()) && row.cancelled === Number(cancel.ok()), '終端状態が不整合');
});

await S('K13', 'Zero2W配膳の状態を更新し一覧へ戻る', async () => {
  const { page: p } = await openDevice('sessaku01', '/kiosk/mobile-placement/zero2w-status');
  await p.getByRole('region', { name: 'Zero2W 棚番配膳の状態' }).waitFor();
  const [r] = await Promise.all([p.waitForResponse(r => new URL(r.url()).pathname.endsWith('/mobile-placement/haizen-current')),
    button(p, '更新').click()]);
  expect(r.ok() && Array.isArray((await r.json()).rows), 'Zero2Wの配膳一覧を取得できない');
  await button(p, '戻る').click();
  await p.waitForURL('**/kiosk/mobile-placement');
});

await S('K14', '在庫の番号上限と消去、集計からの復帰、準備画面のロック', async () => {
  const { page: p } = await openDevice('sessaku01', '/kiosk/inventory');
  await button(p, '番号で開く').click();
  const pad = p.getByRole('region', { name: '番号入力' });
  const value = pad.getByLabel('入力した番号');
  for (const key of '2147483648') await button(pad, key).click();
  expect(await value.innerText() === '214748364', '上限を超える数字が入った');
  await button(pad, '7').click();
  expect(await value.innerText() === '2147483647', '最大値を入力できない');
  await button(pad, '消').click();
  expect(await button(pad, '開く').isDisabled(), '空の番号で検索できる');
  await button(pad, '閉じる').click();
  await p.getByRole('link', { name: '集計' }).click();
  await p.getByRole('link', { name: '在庫操作に戻る' }).click();
  await p.getByRole('link', { name: '在庫の準備' }).click();
  await p.getByRole('region', { name: '在庫の準備を開く' }).waitFor();
  expect(await p.getByLabel('0桁入力済み').isVisible(), '初期状態で入力済みの桁がある');
});

await S('K15', '通話一覧は自端末と期限切れ端末を除外する（発信なし）', async () => {
  const dev = await openDevice('sessaku01', '/kiosk/call');
  await dev.terminal.context.route('**/kiosk/call/targets', route => route.fulfill({ json: {
    selfClientId: 'self', targets: [
      { clientId: 'self', name: '検証自端末' }, { clientId: 'old', name: '検証期限切れ', stale: true },
      { clientId: 'target', name: '検証発信先', location: '試験室' }
    ]
  } }));
  await dev.reopen('/kiosk/call');
  await dev.page.getByText('試験室 - 検証発信先', { exact: true }).waitFor();
  expect(await dev.page.getByRole('button', { name: /発信/ }).count() === 1, '発信先が1件に絞られない');
});

await closeAll();
finish('kiosk-assets-review');
