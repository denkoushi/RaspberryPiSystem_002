import { describe, expect, it } from 'vitest';

import { judgeOrder, type History } from './planning-board-operation-sequences.reverted-completion.js';

const completion = (value: boolean, itemId = 'a'): History => ({ kind: '完了', itemId, resourceCd: '021', value });
const order = (resourceCd = '021'): History => ({ kind: '並び', resourceCd });
const board = (first: string[]) => ({
  lanes: { '021': first, '022': ['d'] } as Record<string, string[]>,
  items: Object.fromEntries(['a', 'b', 'c', 'd'].map(id => [id,
    { itemRevision: 'r1', version: 1, alternateRank: 1, isCompleted: false, dueDate: '2026-11-10', progress: { completed: 0, total: 1 }, detail: { minutes: 30 } } as Record<string, unknown>]))
});
const record = () => ({ history: [completion(true), order(), completion(false)], before: board(['a', 'b', 'c']),
  after: board(['b', 'a', 'c']), missing: [] as string[] });

type Break = [string, string, (r: ReturnType<typeof record>) => void];
const NO_ITEM = '順の棒が無い';
const breaks: Break[] = [
  ['完了が無い', NO_ITEM, r => { r.history = [order(), completion(false)]; }],
  ['並びの変更が別の機械', NO_ITEM, r => { r.history = [completion(true), order('022'), completion(false)]; }],
  ['並びの変更が戻しの後', NO_ITEM, r => { r.history = [completion(true), completion(false), order()]; }],
  ['戻しが無い', NO_ITEM, r => { r.history.pop(); }],
  ['戻しが別の棒', NO_ITEM, r => { r.history = [completion(true), order(), completion(false, 'b')]; }],
  ['並びの変更の前に一度戻した', NO_ITEM, r => { r.history = [completion(true), completion(false), order(), completion(false)]; }],
  ['完了の状態が違う', '値が違う: a.isCompleted', r => { r.after.items.a!.isCompleted = true; }],
  ['期日が違う', '値が違う: b.dueDate', r => { r.after.items.b!.dueDate = '2026-11-11'; }],
  ['ネストした値が違う', '値が違う: b.detail', r => { r.after.items.b!.detail = { minutes: 31 }; }],
  ['片方にだけ値がある', '値が違う: b.arrived', r => { r.after.items.b!.arrived = true; }],
  ['棒が消えた', '値が違う: d', r => { delete r.after.items.d; }],
  ['消えた操作がある', '取り下げられた操作', r => { r.missing = ['op1']; }],
  ['ほかの棒の並びも違う', '戻した棒を除いても', r => { r.after.lanes['021'] = ['c', 'a', 'b']; }]
];

describe('完了の戻しによる並びのずれの判定', () => {
  it('条件がそろえば既知', () => {
    expect(judgeOrder(record())).toEqual({ known: true, itemIds: ['a'], reasons: [], progressItemIds: [] });
  });

  it.each(breaks)('%s → 既知にしない', (_, reason, change) => {
    const changed = record();
    change(changed);
    const result = judgeOrder(changed);
    expect(result.known).toBe(false);
    expect(result.reasons).toEqual([expect.stringContaining(reason)]);
  });

  it('列に入っている棒が変わる → 既知にしない', () => {
    const changed = record();
    changed.after.lanes = { '021': ['b', 'a'], '022': ['d', 'c'] };
    const result = judgeOrder(changed);
    expect(result.known).toBe(false);
    expect(result.reasons).toContain('列に入っている棒が違う');
  });

  it('版と並びの番号、無い値と null、orderPinned の無しと false の違いは既知のまま', () => {
    const changed = record();
    Object.assign(changed.after.items.a!, { itemRevision: 'r2', version: 2, alternateRank: 9, arrived: null, orderPinned: false });
    expect(judgeOrder(changed)).toMatchObject({ known: true, reasons: [] });
  });

  it('両側とも完了で画面側にだけ completedAt が無い → 既知のまま', () => {
    const changed = record();
    changed.before.items.d!.isCompleted = true;
    Object.assign(changed.after.items.d!, { isCompleted: true, completedAt: '2027-01-01T00:00:00.000Z' });
    expect(judgeOrder(changed)).toMatchObject({ known: true, reasons: [] });
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['両側の時刻が違う', { isCompleted: true, completedAt: '2027-01-01T00:00:00.000Z' }, { isCompleted: true, completedAt: '2027-01-01T00:00:01.000Z' }],
    ['サーバー側にだけ時刻が無い', { isCompleted: true, completedAt: '2027-01-01T00:00:00.000Z' }, { isCompleted: true }],
    ['画面側が未完了', { isCompleted: false }, { isCompleted: true, completedAt: '2027-01-01T00:00:00.000Z' }],
    ['サーバー側が未完了', { isCompleted: true }, { isCompleted: false, completedAt: '2027-01-01T00:00:00.000Z' }]
  ])('completedAt の違い: %s → 既知にしない', (_, screen, server) => {
    const changed = record();
    Object.assign(changed.before.items.d!, screen);
    Object.assign(changed.after.items.d!, server);
    const result = judgeOrder(changed);
    expect(result.known).toBe(false);
    expect(result.reasons).toEqual([expect.stringContaining('d.completedAt')]);
  });

  it('工程の数だけの違いは既知のまま、違った棒を返す', () => {
    const changed = record();
    changed.after.items.b!.progress = { completed: 0, total: 2 };
    expect(judgeOrder(changed)).toMatchObject({ known: true, reasons: [], progressItemIds: ['b'] });
    changed.after.items.c!.dueDate = '2026-11-11';
    expect(judgeOrder(changed)).toMatchObject({ known: false, reasons: [expect.stringContaining('値が違う: c.dueDate')] });
  });
});
