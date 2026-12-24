import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { buildLoadSource } from '../grinding-planning-board/load-source.js';

it('matches a fresh source after every seiban insertion, change or removal', () => {
  const edit = fc.record({
    seiban: fc.constantFrom('A', 'B', 'C', 'D'),
    quantities: fc.array(fc.integer({ min: 1, max: 3 }), { maxLength: 4 })
  });
  fc.assert(fc.property(fc.array(edit, { minLength: 1, maxLength: 20 }), edits => {
    const rows = new Map<string, Parameters<typeof buildLoadSource>[0][number]>();
    let source = buildLoadSource([]);
    for (const { seiban, quantities } of edits) {
      if (quantities.length) rows.set(seiban, {
        seiban, fseiban: seiban, productNo: '', fhincd: 'P', processOrder: '1', originalResourceCd: '761',
        resourceSwapCd: null, plantCode: '761', normalized: '761',
        children: quantities.map((q, i) => [seiban + i, q, q / 3, true, null, null, null, null])
      });
      else rows.delete(seiban);
      const row = rows.get(seiban);
      source = buildLoadSource(row ? [row] : [], { source, seibans: new Set([seiban]) });
      const expected = buildLoadSource([...rows.values()]);
      expect(source).toEqual(expected);
      const groups = new Set(source.groups.values());
      expect(groups.size).toBe(expected.totals.size);
      for (const group of source.totals.keys()) expect(groups.has(group)).toBe(true);
      for (const counts of source.bySeiban.values()) {
        for (const group of counts.keys()) expect(groups.has(group)).toBe(true);
      }
      for (const items of source.byParent.values()) {
        for (const item of items) {
          expect(groups.has(item.group)).toBe(true);
          expect(source.byChild.get(item.childKey!)).toBe(item);
        }
      }
    }
  }));
});
