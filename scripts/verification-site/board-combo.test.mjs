import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MAX_SELECTABLE_RANK, REFUSAL, isOwnRequest, pairCountBase, pairSaved, reorderDropPoint, reorderUndone, scrub, selectReachableRankCandidate, selectReorderPair, selectReorderRef, shownReaction, undidFirst } from './scenarios/board-combo-helpers.mjs';

test('個別番号の拒否通知と既存の拒否を保存成功と区別する', () => {
  const source = readFileSync(new URL('../../apps/web/src/pages/kiosk/ProductionScheduleGrindingPlanningBoardPage.tsx', import.meta.url), 'utf8');
  assert.ok(source.includes('並びの決まりで${rank}番目には置けません。'), 'ProductionScheduleGrindingPlanningBoardPage.tsx の拒否通知文言と board-combo の REFUSAL を確認してください');
  for (const message of ['並びの決まりで3番目には置けません。', '保存できませんでした', '再読み込みしてください', '保存に失敗しました']) {
    assert.match(message, REFUSAL);
  }
  assert.doesNotMatch('保存しました', REFUSAL);
});

test('個別番号は対象行に一致する3種類のPUTだけを認識する', () => {
  const id = 'row:target', other = 'row:other';
  const own = (path, body, method = 'PUT') => isOwnRequest('個別番号', { id }, { method, path, body });
  assert.equal(own('/placements', { placements: [{ items: [{ itemId: id }] }] }), true);
  assert.equal(own('/placements', { placements: [{ items: [{ itemId: other }] }] }), false);
  assert.equal(own('/resource-order', { itemId: id }), true);
  assert.equal(own('/resource-order', { itemId: other }), false);
  assert.equal(own('/rank', { itemId: id }), true);
  assert.equal(own('/rank', { itemId: other }), false);
  assert.equal(own('/test-bars/rank', { itemId: id }), false);
  assert.equal(own('/placements', { placements: [{ items: [{ itemId: id }] }] }, 'GET'), false);
  assert.equal(own('/pins', { itemId: id }), false);
  assert.equal(own('/resource-order/bulk', { itemId: id }), false);
});

test('他操作では対象、意図、送信先を引き続き照合する', () => {
  const put = (path, intent) => ({ method: 'PUT', path, body: { intent } });
  const chip = (id, intent) => isOwnRequest('チップ完了', { rowId: 'a' }, put('/rows/' + id + '/completion', intent));
  assert.equal(chip('a', 'complete'), true);
  assert.equal(chip('a', 'undo'), false);
  assert.equal(chip('b', 'complete'), false);
  assert.equal(isOwnRequest('テスト棒の名前', { id: 'a' }, put('/test-bars/a/name')), true);
  assert.equal(isOwnRequest('テスト棒の名前', { id: 'a' }, put('/test-bars/b/name')), false);
  assert.equal(isOwnRequest('並べ替え', {}, put('/placements')), true);
  assert.equal(isOwnRequest('並べ替え', {}, put('/rank')), false);
});

const due = { specialDueKind: 'today', specialDueExpiresAt: '2026-12-31T00:00:00.000Z' };
const row = (id, shown, extra) => ({ id, shown, rank: shown * 100, res: 'M', ...extra });
const pick = (rows, taken = [], burn = [], used = []) =>
  selectReachableRankCandidate(rows, new Set(taken), new Set(burn), new Set(used));

test('通常・同期限・投入済みの各帯で別の表示順位へ動かす', () => {
  for (const extra of [{}, due, { specialDueKind: 'overnight', specialDueExpiresAt: due.specialDueExpiresAt }, { entered: true }]) {
    const rows = [row('single', 3, { res: 'L' }), row('a', 7, extra), row('b', 10, extra)];
    assert.deepEqual(pick(rows), { id: 'a', was: 700, shownWas: 7, n: 10 });
  }
  assert.equal(pick([row('a', 1, { entered: true, ...due }), row('b', 2, { entered: true })]).n, 2);
  // 特別納期の種類が無効で期限だけ残った行は通常帯として扱う
  assert.equal(pick([row('a', 1), row('b', 2, { specialDueExpiresAt: due.specialDueExpiresAt })]).n, 2);
});

test('個別番号の上限が共有定数 CONTIGUOUS_RANKS と一致する', () => {
  const source = readFileSync(new URL('../../packages/shared-types/src/resource-order-ranks.ts', import.meta.url), 'utf8');
  assert.match(source, new RegExp(`export const CONTIGUOUS_RANKS = ${MAX_SELECTABLE_RANK};`), 'packages/shared-types/src/resource-order-ranks.ts の CONTIGUOUS_RANKS と board-combo-helpers.mjs の MAX_SELECTABLE_RANK を揃えてください');
});

test('機械・帯が異なる行、同順位、範囲外の番号を選ばない', () => {
  const a = row('a', 1);
  for (const extra of [{ res: 'L' }, due, { entered: true }, { rank: null }]) {
    assert.equal(pick([a, row('b', 2, extra)]), null);
  }
  assert.equal(pick([a, row('b', 1)]), null);
  assert.equal(pick([row('a', 11), row('b', 12)]), null);
  assert.equal(pick([a, row('b', 11)]).n, 1);
});

test('連続操作で押し合う同一機械の区間を避け、別機械または独立区間を選ぶ', () => {
  const three = [row('a', 1), row('b', 2), row('c', 3)];
  // 1つ目で a(1)→2 (影響区間 1..2) を選んだ後、b(2)→3 は a を 1 へ押し戻すため選ばない
  assert.equal(pick(three, ['a'], [], [1, 2]), null);
  // 4本あれば、影響区間 1..2 と交わらない c(3)→4 を選ぶ
  const four = [...three, row('d', 4)];
  assert.deepEqual(pick(four, ['a'], [], [1, 2]), { id: 'c', was: 300, shownWas: 3, n: 4 });
  // 別の機械に動かせる帯があれば、そちらを優先する
  const withOtherLane = [...four, row('x', 1, { res: 'M2' }), row('y', 2, { res: 'M2' })];
  assert.deepEqual(pick(withOtherLane, ['a'], [], [1, 2]), { id: 'x', was: 100, shownWas: 1, n: 2 });
  // burn 済みやボタン無効の行は操作対象にしない(到達先順位の参照元としては残す)
  assert.deepEqual(pick([row('a', 1), row('b', 2)], [], ['a'], []), { id: 'b', was: 200, shownWas: 2, n: 1 });
  assert.deepEqual(pick([row('a', 1, { disabled: true }), row('b', 2)], [], [], []), { id: 'b', was: 200, shownWas: 2, n: 1 });
  assert.equal(pick([row('a', 1, { disabled: true }), row('b', 2, { disabled: true })], [], [], []), null);
});

test('別帯、順位未設定の相手、ドラッグ不可を外し、同じ帯の右の棒を左の棒の前へ置く', () => {
  const left = { key: 'L', x: 20, y: 30, w: 14, h: 70, rank: 100 };
  const right = { ...left, key: 'R', x: 50, rank: null };
  const next = { ...left, key: 'N', x: 80, ...due };
  for (const extra of [due, { entered: true }, { dragDisabled: true }]) {
    assert.equal(selectReorderPair([left, { ...right, ...extra }]), null);
  }
  assert.equal(selectReorderPair([{ ...left, rank: null }, right]), null);
  assert.deepEqual(selectReorderPair([{ ...left, key: 'U', x: 10, rank: null }, left, right, next]), { key: 'R', ref: 'L' });
  const point = reorderDropPoint(right, left);
  const centre = b => b.x + b.w / 2;
  assert.equal(point.after, false);
  assert.ok(point.x > left.x && point.x < centre(left));
  assert.equal([left, next].find(b => point.x < centre(b)), left);
  assert.deepEqual(reorderDropPoint(left, right), { after: true, x: 60, y: 65 });
});

test('選び直す相手は、画面と DB で前後が同じ一番近い棒だけにする', () => {
  const bar = (key, x, rank, extra) => ({ key, x, rank, ...extra });
  const ref = (...bars) => selectReorderRef(bars, 'K');
  assert.equal(ref(bar('A', 10, 1), bar('B', 20, 2), bar('K', 30, 3)), 'B');
  assert.equal(ref(bar('A', 10, 1), bar('B', 20, 9), bar('K', 30, 3)), 'A'); // B は動かす前から DB で後ろ
  assert.equal(ref(bar('B', 20, 9), bar('K', 30, 3), bar('C', 60, 5)), 'C');
  assert.equal(ref(bar('A', 10, 1), bar('K', 30, null), bar('C', 35, 5)), 'A');
  for (const extra of [due, { entered: true }, { dragDisabled: true }, { rank: null }]) assert.equal(ref(bar('A', 10, 1, extra), bar('K', 30, 3)), null);
  assert.equal(ref(bar('A', 10, 1)), null);
});

test('「↶ 戻す」が保存済みの1つ目を戻したと確かめられた時だけ意味が変わる組とする', () => {
  const w = (at, method, path, body = {}, status = 200) => ({ at, end: at + 5, method, path, body, status });
  const undid = (name, ...writes) => undidFirst(name, { id: 'a', key: 'row:a' }, { id: 'b', undoAt: 100 }, writes);
  const place = (itemId, restore, resourceCd = 'M') => ({ restore, placements: [{ resourceCd, items: [{ itemId }] }] });
  const done = w(10, 'PUT', '/test-bars/a/completion', { intent: 'complete' }), undone = w(110, 'PUT', '/test-bars/a/completion', { intent: 'incomplete' });
  const gone = w(10, 'DELETE', '/test-bars/a'), back = w(110, 'POST', '/test-bars/a/restore');
  assert.equal(undid('テスト棒の完了', done, undone), true);
  assert.equal(undid('テスト棒の消去', gone, back), true);
  assert.equal(undid('テスト棒の復元', w(10, 'POST', '/test-bars/a/restore'), w(110, 'DELETE', '/test-bars/a')), true);
  assert.equal(undid('機械の移動', w(10, 'PUT', '/placements', place('row:a')), w(110, 'PUT', '/placements', place('row:a', true))), true);
  assert.equal(undid('機械の移動', w(10, 'PUT', '/placements', place('row:a')), w(110, 'PUT', '/placements', place('row:x', true))), false);
  assert.equal(undid('テスト棒の消去', gone, w(110, 'POST', '/test-bars/b/restore')), false);
  assert.equal(undid('テスト棒の消去', gone, back, w(120, 'POST', '/test-bars/b/restore')), false);
  assert.equal(undid('テスト棒の完了', done), false);
  assert.equal(undid('テスト棒の完了', undone), false);
  assert.equal(undid('テスト棒の完了', { ...done, end: 111 }, undone), false);
  assert.equal(undid('テスト棒の完了', done, { ...undone, status: 409 }), false);
  assert.equal(undid('テスト棒の時間', done, undone), false);
  const save = w(10, 'PUT', '/placements', place('row:a')), revert = w(110, 'PUT', '/placements', place('row:a', true));
  assert.equal(undid('並べ替え', save, revert), true);
  assert.equal(undid('並べ替え', save, { ...revert, at: 5000, end: 5005 }), true); // ローカル運用は後から送る
  for (const writes of [[save], [save, { ...revert, status: 409 }], [save, w(110, 'PUT', '/placements', place('row:x', true))], [save, w(110, 'PUT', '/placements', place('row:a', true, 'L'))], [revert]]) {
    assert.equal(undid('並べ替え', ...writes), false);
  }
  // 押し直した後(undoAt が進み、戻す要求はその前)
  assert.equal(undidFirst('並べ替え', { id: 'a', key: 'row:a' }, { id: 'b', undoAt: 200 }, [save, revert]), false);
});

test('並べ替えが元の順に戻ったかを個別順位で見る', () => {
  assert.equal(reorderUndone(false, 200, 100), true);
  assert.equal(reorderUndone(false, null, 100), true);
  assert.equal(reorderUndone(false, 100, 200), false);
  assert.equal(reorderUndone(false, 100, null), false);
  assert.equal(reorderUndone(true, 100, 200), true);
  assert.equal(reorderUndone(true, 100, undefined), true);
  assert.equal(reorderUndone(true, 200, 100), false);
  assert.equal(reorderUndone(true, undefined, 100), false);
});

test('組の登録・解除を2つ続けたときは、2組とも保存された件数だけを合格にする', () => {
  const start = 10;
  for (const [name, sign] of [['組の登録', 1], ['組の解除', -1]]) {
    const both = pairCountBase(name, name, start);
    for (const moved of [0, 1, 2, 3]) assert.equal(pairSaved(name, both, start + sign * moved), moved === 2);
    assert.equal(pairSaved(name, start, start + sign), true); // 2つ目が受け付けられないときは1組分
  }
  for (const [a, b] of [['組の登録', '組の解除'], ['個別番号', '個別番号']]) assert.equal(pairCountBase(a, b, start), null);
});

test('記録の文は番号らしい並びを伏せ、上限を外すと機械ごとの結果を全部残す', () => {
  const tried = Array.from({ length: 40 }, (_, i) => `${String(i).padStart(3, '0')}:線なし`).join(' ');
  assert.equal(scrub(tried).length, 160);
  assert.equal(scrub(tried, Infinity), tried);
  assert.equal(scrub(`品番 ABC-12345 ${tried}`, Infinity), `品番 … ${tried}`);
});

test('押した行の表示がねらいの値に変わったときだけ、反応として数える', () => {
  const row = (rank = '', special = '', id = 'row:a') => ({ id, rank, special });
  const react = (name, before, after) => shownReaction(name, { id: 'row:a', n: 5 }, before, after);
  assert.equal(react('個別番号', [row('2')], [row('5')]), '押した行の表示「2」→「5」');
  assert.equal(react('特別納期の今日中', [row()], [row('', '今日中')]), '押した行の表示「なし」→「今日中」');
  assert.equal(react('特別納期の朝まで', [row()], [row('', '朝まで')]), '押した行の表示「なし」→「朝まで」');
  assert.equal(react('特別納期の解除', [row('', '今日中')], [row()]), '押した行の表示「今日中」→「なし」');
  assert.equal(react('個別番号', [row('2')], [row('2')]), null);
  assert.equal(react('個別番号', [row('2'), row('3', '', 'row:b')], [row('2'), row('5', '', 'row:b')]), null);
  assert.equal(react('個別番号', [row('2')], [row('4')]), null);
  assert.equal(react('個別番号', [row('5')], [row('5')]), null);
  assert.equal(react('特別納期の解除', [row('', '今日中')], []), null);
  assert.equal(react('固定', [row('2')], [row('5')]), null);
});
