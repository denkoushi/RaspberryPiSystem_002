import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_ALTERNATE_RANK as max } from '@raspi-system/shared-types';
import { placementRanks } from './lane-ranks.js';

describe('placementRanks', () => {
  it.each([
    [10, 13, 2, [11, 12]], [11, 13, 2, null], [11, 11, 1, null], [12, 11, 1, null],
    [null, 8203, 2, [11, 4107]], [null, 12, 2, null], [null, null, 1, null],
    [9, 99, 1, [54]], [max - 4096, null, 1, [max]], [max - 1, null, 1, null], [max, null, 1, null]
  ] as const)('between %s and %s for %i', (after, before, count, expected) => {
    expect(placementRanks(after, before, count)).toEqual(expected);
  });

  it('spaces a group evenly inside the gap', () => {
    fc.assert(fc.property(fc.integer({ min: 10, max: max - 100000 }), fc.nat(100000), fc.integer({ min: 1, max: 2000 }),
      (after, gap, count) => {
        const ranks = placementRanks(after, after + gap, count);
        if (gap <= count) return ranks === null;
        return ranks?.length === count && ranks.every((rank, index) => rank === after + (index + 1) * Math.min(4096, Math.floor(gap / (count + 1))));
      }));
  });
});
