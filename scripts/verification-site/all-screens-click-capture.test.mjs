import assert from 'node:assert/strict';
import test from 'node:test';
import { SCREENS } from './all-screens.mjs';
import {
  assertSafeTargetOrigin,
  createSanitizer,
  DEFAULT_OPTIONS,
  formatUsage,
  parseCliArgs,
  pickClickTargets,
  selectTargetScreens,
  slugifySegment,
  summarizeCapture,
} from './all-screens-click-capture.mjs';

test('安全ガードは検証場とローカル開発環境(loopback)だけを許可する', () => {
  assert.equal(assertSafeTargetOrigin('http://127.0.0.1:4511'), 'http://127.0.0.1:4511');
  assert.equal(assertSafeTargetOrigin('http://localhost:5173/kiosk'), 'http://localhost:5173');
  assert.equal(assertSafeTargetOrigin('https://[::1]:8443/admin'), 'https://[::1]:8443');
});

test('安全ガードは本番 Pi5 や外部ホスト・不正 URL を拒否する', () => {
  const forbidden = [
    '',
    'not-a-url',
    'file:///etc/passwd',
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

test('CLI オプションの解釈・絞り込み・上限指定と異常入力の拒否', () => {
  const opts = parseCliArgs([
    '--only', '/admin/clients,/kiosk/portal',
    '--max-clicks=5',
    '--max-screens', '2',
    '--click-timeout-ms', '3000',
    '--base-url', 'http://localhost:5173',
    '--out', '/tmp/capture-out',
    'planning-board',
  ]);
  assert.deepEqual(opts.only, ['/admin/clients', '/kiosk/portal', 'planning-board']);
  assert.equal(opts.maxClicks, 5);
  assert.equal(opts.maxScreens, 2);
  assert.equal(opts.clickTimeoutMs, 3000);
  assert.equal(opts.baseUrl, 'http://localhost:5173');
  assert.equal(opts.outDir, '/tmp/capture-out');

  assert.throws(() => parseCliArgs(['--base-url', 'http://192.168.1.10']), /安全ガード/);
  assert.throws(() => parseCliArgs(['--max-clicks', '-1']), /整数/);
  assert.throws(() => parseCliArgs(['--max-screens', '0']), /1 以上/);
  assert.throws(() => parseCliArgs(['--unknown-flag']), /不明なオプション/);
});

test('対象画面の絞り込みと maxScreens の上限が効く', () => {
  const matched = selectTargetScreens(SCREENS, { only: ['/admin/backup'], maxScreens: 2 });
  assert.equal(matched.length, 2);
  assert.ok(matched.every((s) => s.path.includes('/admin/backup')));

  const allDefault = selectTargetScreens(SCREENS, DEFAULT_OPTIONS);
  assert.equal(allDefault.length, SCREENS.length);
});

test('サニタイザは秘密の値と個人名を伏字化する', () => {
  const sanitize = createSanitizer({
    names: ['山田 太郎', '佐藤花子'],
    secrets: ['super-secret-pass', 'client-key-kenshoba-sendai01'],
  });

  const secretText = sanitize('GET /api/x?clientKey=client-key-kenshoba-sendai01&token=abc123 Bearer my.secret.tok super-secret-pass');
  assert.ok(!secretText.includes('client-key-kenshoba-sendai01'));
  assert.ok(!secretText.includes('super-secret-pass'));
  assert.ok(!secretText.includes('abc123'));
  assert.ok(!secretText.includes('my.secret.tok'));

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
    { candidateIndex: 3, tag: 'a', role: 'link', label: 'メール', visible: true, disabled: false, href: 'mailto:a@example.com' },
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
  ];
  assert.deepEqual(
    summarizeCapture(entries, { screensTargeted: 1, screensOpened: 1, screensSkippedNoData: 0 }),
    {
      screensTargeted: 1,
      screensOpened: 1,
      screensSkippedNoData: 0,
      clicksAttempted: 2,
      clicksWithErrors: 1,
      imagesSaved: 3,
    },
  );
  assert.match(formatUsage(), /--max-clicks/);
  assert.match(formatUsage(), /--max-screens/);
});
