import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { setupPhotoPage } from './setupPhotoManifest';

import type { SetupPhotoRow } from '../../api/domains/work-instructions';

const row: SetupPhotoRow = {
  id: '1', partNumber: 'KT10', partsName: 'ﾍﾞｰｽ_1%', machine: 'ｍＨ－１',
  shootingTarget: null, target: '研削', process: null, section: null, date: '2026/12/19', photos: []
};

describe('setup photo manifest filters', () => {
  const page = { limit: 20, offset: 0 };

  it.each(['ｋＴ１', 'ベース', 'mh-1', '_1%'])('normalizes each searchable field for %s', q => {
    expect(setupPhotoPage([row], { ...page, q }).rows).toEqual([row]);
  });

  it('matches literal search characters and preserves rows without part numbers', () => {
    const other = { ...row, id: '2', partNumber: null, partsName: 'ベースA12', target: null };
    expect(setupPhotoPage([row, other], { ...page, q: '_1%' }).rows).toEqual([row]);
    expect(setupPhotoPage([row, other], { ...page, q: 'ベース' }).rows).toEqual([row, other]);
    expect(setupPhotoPage([row, other], { ...page, q: 'ベース', target: '研削' }).rows).toEqual([row]);
    expect(setupPhotoPage([row], { ...page, partNumber: ' ｋｔ１０ ' }).rows).toEqual([row]);
    expect(setupPhotoPage([row], { ...page, partNumber: 'KT1' }).rows).toEqual([]);
  });

  it('reconstructs filtered manifest order across page sizes without duplicates or gaps', () => {
    fc.assert(fc.property(fc.array(fc.boolean(), { maxLength: 80 }), fc.integer({ min: 1, max: 20 }), (flags, limit) => {
      const rows = flags.map((match, index) => ({ ...row, id: String(index), target: match ? row.target : null }));
      const expected = rows.filter(item => item.target === '研削');
      const seen: SetupPhotoRow[] = [];
      for (let offset = 0; offset <= rows.length; offset += limit) {
        const result = setupPhotoPage(rows, { target: '研削', limit, offset });
        seen.push(...result.rows);
        expect(result.hasMore).toBe(seen.length < expected.length);
        if (!result.hasMore) break;
      }
      expect(seen).toEqual(expected);
    }));
  });
});
