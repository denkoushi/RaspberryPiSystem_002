import { describe, expect, it } from 'vitest';

import { judgeStale, type Refusal, type Save } from './planning-board-operation-sequences.stale.js';

const save = (sequence: number, item: string, from: string, to: string, extra: Partial<Save> = {}): Save => ({
  operationId: 'op' + sequence, originalId: 'op' + sequence, operationType: 'placements', type: '移動', sequence,
  moved: ['m' + sequence], anchors: [], lost: false, steps: { [item]: { from, to } }, waiting: [], ...extra });
const refusal = (saves: Save[]): Refusal => ({
  op: { operationId: 'op5', originalId: 'op5', operationType: 'arrival', type: 'arrival', sequence: 5, moved: ['x'], anchors: ['a'] },
  kind: '品', refs: [{ itemId: 'x', revision: 'r1', current: 'r3' }, { itemId: 'same', revision: 's', current: 's' }],
  saves, later: { succeeded: true, refusedIds: 1, dropped: false } });

const afterLost = () => refusal([save(2, 'x', 'r1', 'r2', { lost: true }), save(3, 'x', 'r2', 'r3')]);
const laneAfterLost = (): Refusal => ({ ...refusal([save(2, 'lane', 'l1', 'l2', { lost: true }), save(3, 'lane', 'l2', 'l3')]),
  kind: '列', refs: [{ itemId: 'lane', revision: 'l1', current: 'l3' }] });
const waited = [{ operationId: 'op5', waitsForLost: true }];
const overtaken = () => refusal([save(6, 'x', 'r1', 'r2', { waiting: waited }), save(7, 'x', 'r2', 'r3', { waiting: waited })]);

type Break = [string, (r: Refusal) => void];
const common: Break[] = [
  ['後で成功していない', r => { r.later.succeeded = false; }],
  ['上限超え', r => { r.later.refusedIds = 2; }],
  ['取りやめ等がある', r => { r.later.dropped = true; }]
];
const lostBreaks: Break[] = [
  ['応答を失っていない', r => { r.saves[0]!.lost = false; }],
  ['原因が後の操作', r => { r.saves[0]!.sequence = 6; }],
  ['原因が見つからない', r => { r.saves = []; }],
  ['列が今の版に届かない', r => { r.saves.pop(); }],
  ...common
];
const overtakeBreaks: Break[] = [
  ['列に先の操作が混じる', r => { r.saves[1]!.sequence = 4; }],
  ['列が今の版に届かない', r => { r.saves.pop(); }],
  ['moved どうしが重なる', r => { r.saves[1]!.moved = ['x']; }],
  ['断られた側の目印を追い越した側が動かした', r => { r.saves[1]!.moved = ['a']; }],
  ['追い越した側の目印を断られた側が動かした', r => { r.saves[1]!.anchors = ['x']; }],
  ['待っていた記録が無い', r => { r.saves[1]!.waiting = []; }],
  ['待っていたのは応答を失った操作ではない', r => { r.saves[1]!.waiting = [{ operationId: 'op5', waitsForLost: false }]; }],
  ...common
];

describe('版の古さの断りの判定', () => {
  describe.each([['応答を失った先の操作', afterLost, lostBreaks], ['応答を失った先の操作(列の版)', laneAfterLost, lostBreaks], ['追い越し', overtaken, overtakeBreaks]] as const)('%s', (known, make, breaks) => {
    it('条件がそろえば既知', () => {
      expect(judgeStale(make())).toMatchObject({ known, reasons: [] });
    });
    it.each(breaks)('%s → 既知にしない', (_, change) => {
      const record = make();
      change(record);
      const result = judgeStale(record);
      expect(result.known).toBeNull();
      expect(result.reasons).not.toEqual([]);
    });
  });

  it('列の版では、追い越しの条件がそろっても既知にしない', () => {
    expect(judgeStale({ ...overtaken(), kind: '列' })).toMatchObject({ known: null, reasons: expect.arrayContaining(['列の版の追い越しは既知にしない']) });
  });

  it('列の版を最初に変えた保存の応答が届いていれば、後の保存の応答を失っていても既知にしない', () => {
    const record = laneAfterLost();
    record.saves[0]!.lost = false;
    record.saves[1]!.lost = true;
    expect(judgeStale(record)).toMatchObject({ known: null, reasons: expect.arrayContaining(['1つ目の原因の応答は届いた']) });
  });

  it('目印どうしが共通なだけなら、追い越しは既知のまま', () => {
    const record = overtaken();
    record.saves[0]!.anchors = ['a'];
    expect(judgeStale(record)).toEqual({ shape: 'arrival ← 移動(追い越し)', known: '追い越し', reasons: [] });
  });
});
