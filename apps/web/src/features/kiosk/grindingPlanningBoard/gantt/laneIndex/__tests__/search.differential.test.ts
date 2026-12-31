import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { lower } from '../search';

import { legacyFirstRun, legacyLowerBound, legacyRequested, legacyUpperBound } from './legacy/search';

// A narrow range, so that equal values and both ends come up often.
const value = fc.integer({ min: -5, max: 25 });
const sorted = fc.array(fc.integer({ min: 0, max: 20 }), { maxLength: 40 }).map(rows => rows.sort((a, b) => a - b));

describe('lower() and the loops it replaced', () => {
  it('finds the same position by comparison (lane)', () => {
    fc.assert(fc.property(sorted, value, (rows, entry) => {
      const compare = (a: number, b: number) => a - b;
      expect(lower(0, rows.length, i => compare(rows[i]!, entry) < 0)).toBe(legacyLowerBound(rows, entry, compare));
    }));
  });

  it('finds the same position after equal keys (clock)', () => {
    fc.assert(fc.property(sorted, value, (rows, at) => {
      const items = rows.map(key => ({ key }));
      const key = (row: { key: number }) => row.key;
      expect(lower(0, items.length, i => key(items[i]!) <= at)).toBe(legacyUpperBound(items, at, key));
    }));
  });

  it('answers the same for a requested range of ranks (window)', () => {
    fc.assert(fc.property(sorted, value, fc.nat(8), (rows, rank, size) => {
      const lo = lower(0, rows.length, i => rows[i]! < rank);
      expect(lo < rows.length && rows[lo]! < rank + size).toBe(legacyRequested(rows, rank, size));
    }));
  });

  it('starts at the same run for both kinds of query (wait)', () => {
    fc.assert(fc.property(fc.array(fc.nat(4), { maxLength: 20 }), value, (sizes, at) => {
      let offset = 0;
      const runs = sizes.map(size => {
        const run = { offset, through: offset + size, tree: { size } };
        offset += size;
        return run;
      });
      for (const query of [{ offset: at }, { from: at }]) {
        const first = lower(0, runs.length, i => {
          const run = runs[i]!;
          return 'offset' in query ? run.offset + run.tree.size <= query.offset : run.through < query.from;
        });
        expect(first).toBe(legacyFirstRun(runs, query));
      }
    }));
  });
});
