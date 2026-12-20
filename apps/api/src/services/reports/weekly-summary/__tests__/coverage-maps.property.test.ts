import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { coverageMaps, type CoverageMachine } from '../page-data.js';

const column = (pg: string, nm = '軸', h = '') => ({ pg, nm, h, dr: true });

describe('coverageMaps', () => {
  it('両工場の研削をまとめ、機械は資源CD、同名の部品は番号で区別する', () => {
    const machine: CoverageMachine = {
      m: 'ＡＢＣ－１２',
      cols: [
        column('A', '軸', '01'), column('A', '軸', '02'), column('B', '軸', '01'),
        column('305', '歯車'), column('BKPL', '歯車'), column('C', '板'),
      ],
      rows: [
        { s: '1', cells: ['done', 'wip', 'miss', 'nd', 'nt', 'none'] },
        { s: '2', cells: ['missm', 'none', 'todo', 'before', 'done', 'none'] },
        { s: '3', cells: ['none', 'none', 'none', 'todo', 'none', 'none'] },
      ],
    };
    const maps = coverageMaps([machine], { A: '旋盤', B: '旋盤', '305': '研削盤' });
    expect(maps).toMatchObject([
      {
        category: '切削', serials: 2, total: 5, counts: { done: 2, miss: 2, nd: 0, todo: 1 },
        groups: [{
          name: 'ABC', total: 5,
          resources: [
            { name: '旋盤', total: 3, counts: { done: 2, miss: 1 } },
            { name: '旋盤', total: 2, counts: { miss: 1, todo: 1 } },
          ],
          parts: [
            { name: '軸 01', total: 4, counts: { done: 1, miss: 2, nd: 0, todo: 1 } },
            { name: '軸 02', total: 1, counts: { done: 1 } },
          ],
        }],
      },
      {
        category: '研削', serials: 3, total: 5, counts: { done: 1, miss: 0, nd: 3, todo: 1 },
        groups: [{
          resources: [{ name: '研削盤', total: 3 }, { name: 'BKPL', total: 2 }],
          parts: [{ name: '歯車', total: 5 }],
        }],
      },
    ]);
  });

  it('空の側は省き、表示名が同じ機種も別の枠にする', () => {
    const machine = {
      m: 'A-1', cols: [column('305'), column('B')], rows: [{ s: '1', cells: ['none', 'todo'] }],
    };
    expect(coverageMaps([], {})).toEqual([]);
    expect(coverageMaps([{ ...machine, rows: [{ s: '1', cells: ['none', 'none'] }] }], {})).toEqual([]);
    expect(coverageMaps([machine, { ...machine, m: 'A-2' }], {})).toMatchObject([
      { category: '切削', groups: [{ name: 'A' }, { name: 'A' }] },
    ]);
  });

  it('どちらの図でも全区画のマス数は none 以外のセル数と一致する', () => {
    const state = fc.constantFrom('done', 'wip', 'miss', 'missm', 'nd', 'nt', 'before', 'todo', 'none');
    fc.assert(fc.property(fc.array(fc.tuple(state, state, state)), (cells) => {
      const maps = coverageMaps([{
        m: 'A', cols: [column('A'), column('305'), column('A', '板')],
        rows: cells.map((row, i) => ({ s: String(i), cells: row })),
      }], {});
      for (const key of ['resources', 'parts'] as const) {
        const areas = maps.flatMap((map) => map.groups.flatMap((group) => group[key]));
        const sum = areas.flatMap((area) => Object.values(area.counts)).reduce((a, b) => a + b, 0);
        expect(sum).toBe(cells.flat().filter((cell) => cell !== 'none').length);
      }
    }));
  });
});
