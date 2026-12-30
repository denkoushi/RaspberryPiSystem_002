import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { hasConflict, kioskNotices, simultaneousSaveError } from './scenarios/entry-conflict.mjs';

const conflict = ['他端末で更新されています。再読み込みしてください。'];
const saved = ['保存しました'];
const second = { i: 1, st: 'CONFIRMED', v: 2 };
const result = (overrides = {}) => simultaneousSaveError({
  entries: [second], count: 1,
  kiosk: { value: 2, messages: saved },
  tablet: { value: 8, messages: conflict },
  ...overrides
});

test('V5 通常の状態、未同期、無関係な警告を競合と数えない', () => {
  assert.equal(hasConflict([...saved, '下書き 未同期', '通信に失敗しました']), false);
  assert.equal(hasConflict(['他端末で既に登録された測定値と競合しています']), true);
  assert.equal(hasConflict(['他の端末でこの件数が保存されていたため、最新の値を表示しました。']), true);
});

test('V5 どちらが保存しても、もう一方だけに競合が出れば合格', () => {
  assert.equal(result(), null);
  assert.equal(result({
    entries: [{ ...second, v: 8 }],
    tablet: { value: 8, messages: saved },
    kiosk: { value: 2, messages: conflict }
  }), null);
});

test('V5 0回と二重確定を拒否', () => {
  for (const count of [0, 2]) assert.match(result({ count }), /確定が/);
});

test('V5 1件目だけの確定、2件目の下書き、入力にない値は合格しない', () => {
  const first = { ...second, i: 0 };
  assert.match(result({ entries: [first] }), /2件目/);
  assert.match(result({ entries: [first, { ...second, st: 'DRAFT' }] }), /確定されていない/);
  assert.match(result({ entries: [first, { ...second, v: 5 }] }), /入力とも違う/);
});

test('V5 競合通知の欠落、保存側だけの通知、両方への通知を拒否', () => {
  assert.match(result({ tablet: { value: 8, messages: saved } }), /理由が出ない/);
  assert.match(result({ entries: [{ ...second, v: 8 }] }), /理由が出ない/);
  assert.match(result({ kiosk: { value: 2, messages: conflict } }), /端末にも競合/);
});

test('V5 丸めで入力が一致した場合は保存元を推定しない', () => {
  assert.match(result({ tablet: { value: 2, messages: conflict } }), /区別できない/);
});

test('V5 キオスク上部の role がない通知と通常の通知を両方読む', async () => {
  const page = {
    getByTestId: (id) => id === 'self-inspection-session-notice' ? conflict : [],
    locator: (selector) => {
      assert.equal(selector, '[role=alert], [role=status]');
      return { or: (header) => ({ allInnerTexts: async () => [...saved, ...header] }) };
    }
  };
  const messages = await kioskNotices(page);
  assert.deepEqual(messages, [...saved, ...conflict]);
  assert.equal(hasConflict(messages), true);
});

test('V5 API と画面が返す競合理由を識別できる', () => {
  const api = 'api/src/services/part-measurement/self-inspection';
  const web = 'web/src/features/part-measurement';
  const source = (path) => readFileSync(new URL('../../apps/' + path, import.meta.url), 'utf8');
  const operator = source(api + '/use-cases/operator-entry.ts');
  const lockErrors = operator.matchAll(/if\s*\(locked\.count === 0\)\s*\{\s*throw new ApiError\(409,\s*['"]([^'"]+)['"]/g);
  assert.deepEqual(Array.from(lockErrors, (match) => match[1]), [conflict[0], conflict[0]], '確定保存と下書き保存の競合通知を確認してください');
  for (const [file, messages] of [
    [api + '/shared.ts', conflict],
    [api + '/mutation-guards.ts', ['入力', '判定', '測定値'].map((item) => `他端末で既に登録された${item}と競合しています`)],
    [web + '/useSelfInspectionEntryDrafts.ts', [...conflict, '他の端末でこの件数が保存されていたため、最新の値を表示しました。']]
  ]) {
    const code = source(file);
    for (const message of messages) {
      assert.ok(code.includes(message), `${file} の通知文と V5 の判定を確認してください`);
      assert.equal(hasConflict([message]), true);
    }
  }
  assert.match(source(web + '/SelfInspectionSessionHeader.tsx'), /data-testid="self-inspection-session-notice"/);
});
