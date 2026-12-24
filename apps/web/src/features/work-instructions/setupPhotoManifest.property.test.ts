import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { photoIndex, photoMatches, setupPhotoPages } from './setupPhotoManifest';

import type { SetupPhotoRow } from '../../api/domains/work-instructions';

const row: SetupPhotoRow = {
  id: '1', partNumber: 'KT10', partsName: 'ﾍﾞｰｽ_1%', machine: 'ｍＨ－１',
  shootingTarget: null, target: '研削', process: null, section: null, date: '2026/12/19', photos: []
};

describe('setup photo manifest filters', () => {
  it('matches normalized words in their own fields and keeps manifest order', () => {
    const other = { ...row, id: '2', machine: 'MH2' };
    const index = photoIndex([row, other, { ...row, partNumber: null }, { ...row, partsName: null }]);
    const words = { part: 'ｋｔ', name: 'ベース', machine: 'mh' };
    expect(photoMatches(index, words)).toEqual([row, other]);
    expect(photoMatches(index, { ...words, machine: 'ＭＨ１' })).toEqual([row]);
    expect(photoMatches(index, { ...words, name: 'KT' })).toEqual([]);
  });

  it('indexes machine names beyond the 36-character display limit', () => {
    const long = { ...row, machine: 'A'.repeat(36) + 'ＭＨ２' };
    expect(photoMatches(photoIndex([row, long]), { part: '', name: '', machine: 'mh2' })).toEqual([long]);
  });

  const page = { limit: 20, offset: 0 };

  it.each(['ｋＴ１', 'ベース', 'mh-1', '_1%'])('normalizes each searchable field for %s', q => {
    expect(setupPhotoPages([row], { q })(page).rows).toEqual([row]);
  });

  it('matches literal search characters and preserves rows without part numbers', () => {
    const other = { ...row, id: '2', partNumber: null, partsName: 'ベースA12', target: null };
    expect(setupPhotoPages([row, other], { q: '_1%' })(page).rows).toEqual([row]);
    expect(setupPhotoPages([row, other], { q: 'ベース' })(page).rows).toEqual([row, other]);
    expect(setupPhotoPages([row, other], { q: 'ベース', target: '研削' })(page).rows).toEqual([row]);
    expect(setupPhotoPages([row], { partNumber: ' ｋｔ１０ ' })(page).rows).toEqual([row]);
    expect(setupPhotoPages([row], { partNumber: 'KT1' })(page).rows).toEqual([]);
  });

  it('reconstructs filtered manifest order across page sizes without duplicates or gaps', () => {
    fc.assert(fc.property(fc.array(fc.boolean(), { maxLength: 80 }), fc.integer({ min: 1, max: 20 }), (flags, limit) => {
      const rows = flags.map((match, index) => ({ ...row, id: String(index), target: match ? row.target : null }));
      const expected = rows.filter(item => item.target === '研削');
      const getPage = setupPhotoPages(rows, { target: '研削' });
      const seen: SetupPhotoRow[] = [];
      for (let offset = 0; offset <= rows.length; offset += limit) {
        const result = getPage({ limit, offset });
        seen.push(...result.rows);
        expect(result.hasMore).toBe(seen.length < expected.length);
        if (!result.hasMore) break;
      }
      expect(seen).toEqual(expected);
    }));
  });
});
