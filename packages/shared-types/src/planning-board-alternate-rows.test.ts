import { describe, expect, it } from 'vitest';

import { alternateRowGroups, alternateTurnOrder, checkAlternateRows, moveAlternateRow, pruneAlternateRows, reorderAlternateRows, sameAlternateRows } from './planning-board-alternate-rows.js';

const part = (seiban: string, hinban: string) => JSON.stringify([seiban, hinban, '1', '021']);
const [a1, a2, a3, b1, b2] = [part('A', '1'), part('A', '2'), part('A', '3'), part('B', '1'), part('B', '2')];
const all = new Map([['A', [a1, a2, a3]], ['B', [b1, b2]]]);

describe('左ペインの部品の行の順', () => {
  it('別の製番の、見ていた行の次へ入る', () => {
    const rows = moveAlternateRow({}, { key: b1, host: 'A', keys: [a1, b1, a2, a3] });
    expect(rows).toEqual({ A: [a1, b1, a2, a3] });
    expect(alternateRowGroups(['A', 'B'], rows, all)).toEqual([{ seiban: 'A', keys: [a1, b1, a2, a3] }, { seiban: 'B', keys: [b2] }]);
    expect(alternateTurnOrder(['A', 'B'], [a1, a2, b1, b2], rows)).toEqual([a1, b1, a2, b2]);
  });

  it('別の端末が先に動かした行を戻さない', () => {
    const other = moveAlternateRow({}, { key: a2, host: 'B', keys: [a2, b1, b2] });
    expect(moveAlternateRow(other, { key: b2, host: 'A', keys: [a1, a2, b2, a3] })).toEqual({ B: [a2, b1], A: [a1, b2, a3] });
    expect(moveAlternateRow({ A: [a3, a1, a2] }, { key: b1, host: 'A', keys: [a1, b1, a2, a3] })).toEqual({ A: [a3, a1, b1, a2] });
  });

  it('チェックを外すと自分の製番の末尾、入れると最後のチェック済みの次へ動く', () => {
    const rows = { A: [a1, b1, a2, a3], B: [b2] };
    expect(checkAlternateRows(rows, [a1, b1, b2], { keys: [b1], checked: false })).toEqual({ A: [a1, a2, a3], B: [b2, b1] });
    expect(checkAlternateRows(rows, [a1, b1], { keys: [a3], checked: true })).toEqual({ A: [a1, b1, a3, a2], B: [b2] });
    expect(checkAlternateRows({}, [a1, a2], { keys: [a1], checked: false, rows: { A: [a1, a2, a3] } })).toEqual({ A: [a2, a3, a1] });
    expect(checkAlternateRows({ B: [b2, a1] }, [a1], { keys: [a2], checked: true, rows: { A: [a2, a3] } })).toEqual({ B: [b2, a1], A: [a2, a3] });
    expect(checkAlternateRows({ A: [a1, a2] }, [a1, a2], { keys: [a1], checked: false, rows: { A: [a1, a2, a3] } })).toEqual({ A: [a2, a3, a1] });
  });

  it('古い画面の並べ替えは同じ製番の下だけに効く', () => {
    expect(reorderAlternateRows({ A: [a1, a3, a2], B: [b1] }, [b1, a2, a1])).toEqual({ A: [a2, a3, a1], B: [b1] });
    expect(reorderAlternateRows({ A: [a2, a1, a3], B: [b1, b2] }, [a1, a3, a2, b2, b1], [a1, a2, a3, b1, b2])).toEqual({ A: [a2, a1, a3], B: [b2, b1] });
  });

  it('登録を外した製番の下にいた部品は自分の製番へ戻る', () => {
    const rows = pruneAlternateRows({ A: [a1, b1], B: [b2, a2] }, new Set(['B']));
    expect(rows).toEqual({ B: [b2] });
    expect(alternateRowGroups(['B'], rows, new Map([['B', [b1, b2]]]))).toEqual([{ seiban: 'B', keys: [b2, b1] }]);
  });

  it('保存された行が無ければ、製番の順とチェックの順のまま', () => {
    expect(alternateTurnOrder(['B', 'A'], [a2, b2, a1, b1], {})).toEqual([b2, b1, a2, a1]);
    expect(sameAlternateRows({ A: [a1], B: [] }, { B: [], A: [a1] })).toBe(true);
    expect(sameAlternateRows({ A: [a1] }, { A: [a1], B: [] })).toBe(false);
  });
});
