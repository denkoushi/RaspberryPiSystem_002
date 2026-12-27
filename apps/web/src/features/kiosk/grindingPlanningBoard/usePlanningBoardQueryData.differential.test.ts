import fc from 'fast-check';
import { expect, it } from 'vitest';

import { sharePlanningBoardItems as legacy } from './__tests__/legacy/usePlanningBoardQueryData';
import { sharePlanningBoard, sharePlanningBoardItems } from './usePlanningBoardQueryData';

it('matches legacy values, order and reference reuse across repeated reads', () => {
  const row = fc.record({ itemId: fc.constantFrom('a', 'b', 'c', 'd'), rank: fc.integer({ min: 0, max: 2 }),
    progress: fc.record({ completed: fc.boolean() }), copy: fc.boolean() });
  const read = fc.uniqueArray(row, { selector: item => item.itemId, maxLength: 4 });
  fc.assert(fc.property(fc.array(read, { minLength: 4, maxLength: 24 }), reads => {
    type Item = Omit<(typeof reads)[number][number], 'copy'>;
    const pool = new Map<string, Item>();
    let previous: Item[] | undefined;
    for (const rows of reads) {
      const incoming: Item[] = rows.map(({ copy, ...item }) => {
        const key = JSON.stringify(item);
        if (!pool.has(key)) pool.set(key, item);
        return copy ? structuredClone(item) : pool.get(key)!;
      });
      const expected = legacy(previous, incoming);
      const actual = sharePlanningBoardItems(previous, incoming);
      expect(actual).toStrictEqual(expected);
      expect(actual === previous).toBe(expected === previous);
      expect(actual === incoming).toBe(expected === incoming);
      actual.forEach((item, index) => {
        const old = previous?.find(other => other.itemId === item.itemId);
        for (const source of [old, incoming[index]]) {
          expect(item === source).toBe(expected[index] === source);
          expect(item.progress === source?.progress).toBe(expected[index].progress === source?.progress);
        }
      });
      previous = actual;
    }
  }));
});

it('keeps an equal board, and otherwise only the rows and contents that did not change', () => {
  const before = { snapshotId: 's1', registeredFseibans: ['F1'], items: [{ itemId: 'a', n: 1 }, { itemId: 'b', n: 1 }] };
  expect(sharePlanningBoard(undefined, before)).toBe(before);
  expect(sharePlanningBoard(before, structuredClone(before))).toBe(before);
  const next = { ...structuredClone(before), items: [{ itemId: 'a', n: 1 }, { itemId: 'b', n: 2 }] };
  const shared = sharePlanningBoard(before, next) as typeof before;
  expect(shared).toStrictEqual(next);
  expect(shared.registeredFseibans).toBe(before.registeredFseibans);
  expect(shared.items[0]).toBe(before.items[0]);
  const moved = sharePlanningBoard(before, { ...structuredClone(before), snapshotId: 's2' }) as typeof before;
  expect(moved.snapshotId).toBe('s2');
  expect(moved.items).toBe(before.items);
});
