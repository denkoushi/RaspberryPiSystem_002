import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_ALTERNATE_RANK as max } from '@raspi-system/shared-types';
import { placementRanks } from './placements.js';

describe('placementRanks', () => {
  it.each([
    [10, 13, 2, [11, 12]], [11, 13, 2, null], [11, 11, 1, null], [12, 11, 1, null],
    [null, 13, 2, [11, 12]], [null, 12, 2, null], [null, null, 1, null],
    [9, 99, 1, null], [max - 1, null, 1, [max]], [max, null, 1, null]
  ] as const)('between %s and %s for %i', (after, before, count, expected) => {
    expect(placementRanks(after, before, count)).toEqual(expected);
  });

  it('fills exactly the requested prefix when it fits', () => {
    fc.assert(fc.property(fc.integer({ min: 10, max: max - 5000 }), fc.nat(4000), fc.integer({ min: 1, max: 2000 }),
      (after, gap, count) => {
        const ranks = placementRanks(after, after + gap, count);
        if (gap <= count) return ranks === null;
        return ranks?.length === count && ranks.every((rank, index) => rank === after + index + 1);
      }));
  });
});
