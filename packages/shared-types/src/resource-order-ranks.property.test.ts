import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { resourceOrderRanks, MAX_ALTERNATE_RANK as max } from './resource-order-ranks.js';

it.each([
  ['unchanged', [1, 2, 3], [1, 2, 3]],
  ['holes', [2, 5, 8], [2, 5, 8]],
  ['forward', [1, 8, 4, 6, 9], [1, 2, 4, 6, 9]],
  ['backward', [1, 4, 6, 2, 9], [1, 4, 6, 7, 9]],
  ['first', [9, 2, 4, 6], [1, 2, 4, 6]],
  ['last', [2, 4, 6, 1], [2, 4, 6, 7]],
  ['duplicates and null', [null, 4, 4, null, 8], [1, 2, 4, 5, 8]],
  ['all null', [null, null, null], [1, 2, 3]],
  ['swap', [2, 1], [2, 3]],
  ['at limit', [max - 1, null], [max - 1, max]],
  ['overflow', [max, null], [1, 2]]
] as const)('%s', (_, input, expected) => {
  expect(resourceOrderRanks(input)).toEqual(expected);
});

it('numbers the leading rows from one and keeps the gaps after them', () => {
  expect(resourceOrderRanks([4, 5, 9, 11, 12], 2)).toEqual([1, 2, 9, 11, 12]);
  expect(resourceOrderRanks([12, 1, 2, 3, 20], 2)).toEqual([1, 2, 3, 4, 20]);
  expect(resourceOrderRanks([7, 9], 10)).toEqual([1, 2]);
});

it('keeps as many ranks as exhaustive search over every subset', () => {
  const inputs = fc.array(fc.option(fc.integer({ min: -1, max: 15 })), { maxLength: 8 });
  fc.assert(fc.property(inputs, input => {
    let best = 0;
    for (let mask = 0; mask < 1 << input.length; mask++) {
      let last = 0, kept = 0;
      for (const [i, rank] of input.entries()) {
        if (mask & (1 << i)) {
          if (rank == null || rank <= last) { kept = -1; break; }
          last = rank;
          kept++;
        } else last++;
      }
      best = Math.max(best, kept);
    }
    const result = resourceOrderRanks(input);
    expect(result).toHaveLength(input.length);
    expect(result.every((r, i) => Number.isInteger(r) && r > (result[i - 1] ?? 0) && r <= max)).toBe(true);
    expect(result.filter((r, i) => r === input[i])).toHaveLength(best);
  }), { numRuns: 1000 });
});
