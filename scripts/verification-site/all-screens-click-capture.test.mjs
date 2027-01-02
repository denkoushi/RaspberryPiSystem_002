import assert from 'node:assert/strict';
import test from 'node:test';
import { isNavigationDeviation, judge, SCREENS } from './all-screens.mjs';
import {
  assertSafeTargetOrigin,
  assertSameSafeOrigin,
  createSanitizer,
  DEFAULT_OPTIONS,
  formatUsage,
  isSafeHref,
  matchClickTarget,
  parseCliArgs,
  pickClickTargets,
  REDACTION_RULES,
  selectTargetScreens,
  slugifySegment,
  summarizeCapture,
} from './all-screens-click-capture.mjs';

test('安全ガードは検証場とローカル開発環境(loopback)だけを許可する', () => {
  assert.equal(assertSafeTargetOrigin('http://127.0.0.1:4511'), 'http://127.0.0.1:4511');
  assert.equal(assertSafeTargetOrigin('http://localhost:5173/kiosk'), 'http://localhost:5173');
  assert.equal(assertSafeTargetOrigin('https://[::1]:8443/admin'), 'https://[::1]:8443');
});

test('安全ガードは本番 Pi5・外部ホスト・認証情報付き URL・不正 URL を拒否する', () => {
  const forbidden = [
    '',
    'not-a-url',
    'file:///etc/passwd',
    'http://user:pass@127.0.0.1:4511',
    'http://192.168.128.131',
    'https://100.106.158.2/admin',
    'http://pi5.local/kiosk',
    'https://example.com',
    'http://0.0.0.0:3000',
  ];
  for (const target of forbidden) {
    assert.throws(() => assertSafeTargetOrigin(target), /安全ガード/, `拒否すべき接続先: ${target}`);
  }
});

test('isSafeHref は同一 origin のローカル遷移のみ許可し、別ポート・プロトコル相対・外部リンク・危険スキームを拒否する', () => {
  assert.equal(isSafeHref('/admin/clients', 'http://127.0.0.1:4511'), true);
  assert.equal(isSafeHref('#section', 'http://127.0.0.1:4511'), true);
  assert.equal(isSafeHref('http://127.0.0.1:4511/kiosk', 'http://127.0.0.1:4511'), true);
  assert.equal(assertSameSafeOrigin('http://127.0.0.1:4511/a', 'http://127.0.0.1:4511'), 'http://127.0.0.1:4511');
  assert.throws(() => assertSameSafeOrigin('http://127.0.0.1:9999/a', 'http://127.0.0.1:4511'), /安全ガード/);
  for (const bad of ['http://127.0.0.1:9999/kiosk', 'http://localhost:4511/kiosk', '//example.com/x', '//192.168.1.10/x', '\\\\example.com', 'https://example.com', 'mailto:a@b.com', 'javascript:alert(1)', 'data:text/html,x']) {
    assert.equal(isSafeHref(bad, 'http://127.0.0.1:4511'), false, `拒否すべき href: ${bad}`);
  }
});

test('CLI オプションの解釈・絞り込み・分割実行・上限指定と異常入力の拒否', () => {
  const opts = parseCliArgs([
    '--only', '/admin/clients,/kiosk/portal',
    '--start-screen', '3',
    '--max-clicks=5',
    '--max-screens', '2',
    '--click-timeout-ms', '3000',
    '--base-url', 'http://localhost:5173',
    'planning-board',
  ]);
  assert.deepEqual(opts.only, ['/admin/clients', '/kiosk/portal', 'planning-board']);
  assert.equal(opts.startScreen, 3);
  assert.equal(opts.maxClicks, 5);
  assert.equal(opts.maxScreens, 2);
  assert.equal(opts.clickTimeoutMs, 3000);
  assert.equal(opts.baseUrl, 'http://localhost:5173');

  assert.throws(() => parseCliArgs(['--base-url', 'http://192.168.1.10']), /安全ガード/);
  assert.throws(() => parseCliArgs(['--start-screen', '0']), /1 以上/);
  assert.throws(() => parseCliArgs(['--max-clicks', '-1']), /整数/);
  assert.throws(() => parseCliArgs(['--max-screens', '0']), /1 以上/);
  assert.throws(() => parseCliArgs(['--out', '/tmp/x']), /不明なオプション/);
  assert.throws(() => parseCliArgs(['--unknown-flag']), /不明なオプション/);
});

test('対象画面の絞り込みと startScreen / maxScreens による分割が効く', () => {
  const allBackup = selectTargetScreens(SCREENS, { only: ['/admin/backup'] });
  const firstTwo = selectTargetScreens(SCREENS, { only: ['/admin/backup'], startScreen: 1, maxScreens: 2 });
  const nextTwo = selectTargetScreens(SCREENS, { only: ['/admin/backup'], startScreen: 3, maxScreens: 2 });
  assert.equal(firstTwo.length, 2);
  assert.deepEqual([...firstTwo, ...nextTwo], allBackup.slice(0, 4));

  const allDefault = selectTargetScreens(SCREENS, DEFAULT_OPTIONS);
  assert.equal(allDefault.length, SCREENS.length);
});

test('サニタイザは秘密の値と個人名を伏字化する', () => {
  const sanitize = createSanitizer({
    names: ['山田 太郎', '佐藤花子'],
    secrets: ['super-secret-pass', 'client-key-kenshoba-sendai01'],
  });

  const secretText = sanitize('GET /api/x?clientKey=client-key-kenshoba-sendai01&token=abc123 authorization: Bearer tok:with!sym Basic dXNlcjpwYXNz cookie=sid123 x-client-key: mykey123 password="quoted\\"pass" password=\'single\\\'pass\' token: "spacedtok" {"password":"esc\\"jsonpass","token":"jsontok","secret":987654} client-key-other super-secret-pass', 500);
  assert.ok(REDACTION_RULES.length > 0);
  for (const leaked of [
    'client-key-kenshoba-sendai01',
    'client-key-other',
    'super-secret-pass',
    'abc123',
    'tok:with!sym',
    'dXNlcjpwYXNz',
    'sid123',
    'mykey123',
    'quoted',
    'single',
    'spacedtok',
    'jsonpass',
    'jsontok',
    '987654',
  ]) {
    assert.ok(!secretText.includes(leaked), `伏字にすべき値が残っている: ${leaked} in ${secretText}`);
  }

  assert.equal(isNavigationDeviation(judge({ expected: '/admin', actual: '/login', text: 'x', mainBlank: false, media: 1, alerts: [], problems: [] })), true);
  assert.equal(isNavigationDeviation(judge({ expected: '/admin', actual: '/admin', text: 'x', mainBlank: false, media: 1, alerts: ['保存失敗'], problems: [] })), false);

  const piiText = sanitize('担当者: 鈴木 一郎 / 作業者:山田太郎 / 佐藤花子 / user@example.com');
  assert.ok(!piiText.includes('鈴木'));
  assert.ok(!piiText.includes('山田'));
  assert.ok(!piiText.includes('佐藤'));
  assert.ok(!piiText.includes('user@example.com'));
  assert.ok(piiText.includes('<person>'));
  assert.ok(piiText.includes('<email>'));
});

test('押下対象の選定は非表示・無効・外部リンクと同一ラベル重複を除き上限以内に収める', () => {
  const candidates = [
    { candidateIndex: 0, tag: 'button', role: 'button', label: '非表示', visible: false, disabled: false, href: '' },
    { candidateIndex: 1, tag: 'button', role: 'button', label: '無効', visible: true, disabled: true, href: '' },
    { candidateIndex: 2, tag: 'a', role: 'link', label: '外部', visible: true, disabled: false, href: 'https://example.com' },
    { candidateIndex: 3, tag: 'a', role: 'link', label: '相対外部', visible: true, disabled: false, href: '//evil.example/path' },
    { candidateIndex: 4, tag: 'button', role: 'button', label: '編集', visible: true, disabled: false, href: '' },
    { candidateIndex: 5, tag: 'button', role: 'button', label: '編集', visible: true, disabled: false, href: '' },
    { candidateIndex: 6, tag: 'a', role: 'link', label: '詳細', visible: true, disabled: false, href: '/admin/clients' },
    { candidateIndex: 7, tag: 'button', role: 'button', label: '更新', visible: true, disabled: false, href: '' },
  ];
  const picked = pickClickTargets(candidates, 2);
  assert.deepEqual(
    picked.map((p) => ({ idx: p.candidateIndex, label: p.label })),
    [
      { idx: 4, label: '編集' },
      { idx: 6, label: '詳細' },
    ],
  );
  assert.deepEqual(pickClickTargets(candidates, 0), []);
});

test('matchClickTarget は開き直し後の順番ずれを追従し、無効化・消滅・外部リンク化は拒否する', () => {
  const target = { candidateIndex: 2, tag: 'button', role: 'button', label: '保存', href: '' };
  // 順番がずれても同一要素なら追従
  const shifted = [
    { candidateIndex: 0, tag: 'button', role: 'button', label: '別のボタン', visible: true, disabled: false, href: '' },
    { candidateIndex: 3, tag: 'button', role: 'button', label: '保存', visible: true, disabled: false, href: '' },
  ];
  assert.equal(matchClickTarget(shifted, target), 3);

  // 無効化・非表示・消滅なら null
  assert.equal(matchClickTarget([{ candidateIndex: 2, tag: 'button', role: 'button', label: '保存', visible: true, disabled: true, href: '' }], target), null);
  assert.equal(matchClickTarget([{ candidateIndex: 2, tag: 'button', role: 'button', label: '削除', visible: true, disabled: false, href: '' }], target), null);

  // ラベル無し要素は順番がずれたら誤押下防止のため null
  const unlabeled = { candidateIndex: 1, tag: 'button', role: 'button', label: '', href: '' };
  assert.equal(matchClickTarget([{ candidateIndex: 2, tag: 'button', role: 'button', label: '', visible: true, disabled: false, href: '' }], unlabeled), null);
});

test('ファイル名スラッグは ASCII 安全文字列になり個人名を含めない', () => {
  assert.equal(slugifySegment('/admin/clients'), 'admin-clients');
  const jpSlug = slugifySegment('山田太郎', 'el');
  assert.match(jpSlug, /^el-[0-9a-f]{6}$/);
  assert.ok(!jpSlug.includes('山田'));
});

test('サマリ集計とヘルプ文字列が正しく生成される', () => {
  const entries = [
    { kind: 'initial', image: 'click-capture/001/00-initial.png', hasError: false },
    { kind: 'click', image: 'click-capture/001/01-button-1.png', hasError: false },
    { kind: 'click', image: 'click-capture/001/02-button-2.png', hasError: true },
    { kind: 'click', image: null, skipped: true, hasError: false },
  ];
  assert.deepEqual(
    summarizeCapture(entries, { screensTargeted: 1, screensOpened: 1, screensSkippedNoData: 0 }),
    {
      screensTargeted: 1,
      screensOpened: 1,
      screensSkippedNoData: 0,
      clicksAttempted: 2,
      clicksSkipped: 1,
      clicksWithErrors: 1,
      imagesSaved: 3,
    },
  );
  assert.match(formatUsage(), /--start-screen/);
  assert.match(formatUsage(), /--max-clicks/);
  assert.match(formatUsage(), /--max-screens/);
  assert.match(formatUsage(), /OUT_DIR/);
});
