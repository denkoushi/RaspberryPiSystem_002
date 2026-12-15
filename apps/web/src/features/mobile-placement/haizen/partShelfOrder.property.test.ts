import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { prioritizeShelves, rankPartShelves } from './partShelfOrder';

const shelves = (codes: string[]) => codes.map((shelfCodeRaw) => ({ shelfCodeRaw }));
const usage = (shelfCodeRaw: string, count: number, day: number) =>
  ({ shelfCodeRaw, count, lastPlacedAt: new Date(Date.UTC(2026, 10, day)).toISOString() });

describe('part shelf order', () => {
  it('pins the latest, then ranks by count and recency without disturbing the remaining order', () => {
    const base = shelves(['Z', 'B', 'A', 'Y', 'C', 'D', 'X']);
    const history = [usage('A', 2, 1), usage('B', 2, 2), usage('C', 9, 1), usage('D', 1, 3)];
    const priority = rankPartShelves(history, base);
    expect(priority).toEqual(['D', 'C', 'B', 'A']);
    expect(prioritizeShelves(base, priority)).toEqual(shelves(['D', 'C', 'B', 'A', 'Z', 'Y', 'X']));
  });

  it('ignores hidden shelves and keeps all suggestions beyond the five recorded', () => {
    const codes = ['F', 'E', 'D', 'C', 'B', 'A'];
    const history = [...codes, 'hidden'].map((code, i) => usage(code, 1, i + 1));
    expect(rankPartShelves(history, shelves(codes))).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
  });

  it('keeps the original sequence without history', () => {
    const base = shelves(['Z', 'A']);
    expect(rankPartShelves(undefined, base)).toEqual([]);
    expect(prioritizeShelves(base, [])).toEqual(base);
  });

  it('never loses or adds shelves and is idempotent', () => {
    fc.assert(fc.property(fc.uniqueArray(fc.string()), (codes) => {
      const base = shelves(codes);
      const priority = codes.filter((_, i) => i % 2 === 0).reverse();
      const result = prioritizeShelves(base, priority);
      expect(result).toEqual(shelves([...priority, ...codes.filter((_, i) => i % 2 === 1)]));
      expect(prioritizeShelves(result, priority)).toEqual(result);
    }));
  });
});
