import { describe, expect, it } from 'vitest';

import { buildStocktakeItemSearchIndex, countStocktakeTargetsByShelf, findStocktakeTargetOf, hasStocktakePart } from './stocktakeItemTarget';

import type { HaizenOverviewRow } from '../../api/domains/mobile-placement';
import type { StocktakeTargetDto } from '@raspi-system/slip-match-core';

const row = { id: 'r1', shelfCodeRaw: 'a-1', fseiban: 'FS100', fhincd: 'hb-01', fhinmei: 'ベースプレート', machineName: 'MH-500' } as HaizenOverviewRow;
const target = (extra: Partial<StocktakeTargetDto>) => ({ id: 't1', fseiban: 'fs100', fhincd: 'HB-01', shelfCodeRaw: 'A-1', ...extra }) as StocktakeTargetDto;

describe('stocktake item target', () => {
  it('finds a numeric alias on the same shelf and prefers an exact match', () => {
    const base = target({ fhincd: 'HB' });
    expect(findStocktakeTargetOf([base], row)?.id).toBe('t1');
    expect(findStocktakeTargetOf([base, target({ id: 'exact' })], row)?.id).toBe('exact');
  });

  it('does not match another shelf, another part or a row without a part', () => {
    expect(findStocktakeTargetOf([target({ shelfCodeRaw: 'B-2' })], row)).toBeUndefined();
    expect(findStocktakeTargetOf([target({ fhincd: 'HB-SA' })], row)).toBeUndefined();
    expect(findStocktakeTargetOf([target({})], { ...row, fhincd: null })).toBeUndefined();
  });

  it('treats a record not linked to any shelf as the target on the shelf where its part is placed, preferring the linked one', () => {
    expect(findStocktakeTargetOf([target({ shelfCodeRaw: null })], row)?.id).toBe('t1');
    expect(findStocktakeTargetOf([target({ id: 'free', shelfCodeRaw: null }), target({ id: 'here' })], row)?.id).toBe('here');
    expect(findStocktakeTargetOf([target({ shelfCodeRaw: null, fhincd: 'XB-01' })], row)).toBeUndefined();
  });

  it('indexes only rows that have both numbers', () => {
    const rows = [row, { ...row, id: 'r2', fseiban: null }];
    expect(rows.map(hasStocktakePart)).toEqual([true, false]);
    expect(buildStocktakeItemSearchIndex(rows, () => '研削A-1').map(entry => entry.row.id)).toEqual(['r1']);
  });

  it('counts linked targets and unlinked ones whose part is placed on the shelf, ignoring a numeric branch suffix', () => {
    const rows = [
      { ...row, id: 'r1', shelfCodeRaw: 'a-1', fhincd: 'md005044132-002' },
      { ...row, id: 'r2', shelfCodeRaw: 'A-1', fhincd: 'MD005044132-002' },
      { ...row, id: 'r3', shelfCodeRaw: 'b-2', fhincd: 'MD005044132-003' },
      { ...row, id: 'r4', shelfCodeRaw: 'c-3', fhincd: 'MD005044132-SA' }
    ];
    const counts = countStocktakeTargetsByShelf([
      target({ id: 'linked', shelfCodeRaw: 'A-1', fhincd: 'ZZ-9' }),
      target({ id: 'listed', shelfCodeRaw: null, fhincd: 'MD005044132' }),
      target({ id: 'other', shelfCodeRaw: null, fhincd: 'MD005044421' }),
      target({ id: 'nopart', shelfCodeRaw: null, fseiban: null })
    ], rows);
    expect(Object.fromEntries(counts)).toEqual({ 'A-1': 2, 'B-2': 1 });
  });

  it('counts linked and unlinked numeric aliases once per shelf and counts a letter suffix separately', () => {
    const counts = countStocktakeTargetsByShelf([
      target({ fhincd: 'HB' }),
      target({ id: 'linked-alias', fhincd: 'HB-002' }),
      target({ id: 'unlinked-alias', fhincd: 'HB-003', shelfCodeRaw: null }),
      target({ id: 'letter', fhincd: 'HB-SA', shelfCodeRaw: null })
    ], [row, { ...row, fhincd: 'HB-SA' }, { ...row, shelfCodeRaw: 'B-2' }]);
    expect(Object.fromEntries(counts)).toEqual({ 'A-1': 2, 'B-2': 1 });
  });
});
