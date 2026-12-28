import fc from 'fast-check';
import { expect, it } from 'vitest';

import { applyBucketDiff, type BucketDiff } from './bucketDiff';

it('restores full order and content while retaining unchanged objects across moves and deletions', () => {
  fc.assert(fc.property(fc.array(fc.boolean()), flags => {
    const kept = { id: 'keep' };
    const previous = applyBucketDiff(undefined, {
      changes: [
        { index: 0, version: 'a', items: [{ id: 'remove' }] },
        { index: 1, version: 'b', items: [kept] }
      ],
      order: [[0, 1], [1, 1]], orderVersion: 'first'
    });
    const added = flags.map((_, i) => ({ id: String(i) }));
    const before = added.filter((_, i) => flags[i]);
    const after = added.filter((_, i) => !flags[i]);
    const diff: BucketDiff<typeof kept> = {
      changes: [{ index: 0, version: 'c', items: [...before, ...after] }],
      order: [[0, before.length], [1, 1], [0, after.length]], orderVersion: 'second'
    };
    const next = applyBucketDiff(previous, diff);
    expect(next.items).toEqual([...before, kept, ...after]);
    expect(next.items[before.length]).toBe(kept);
    expect(next.versions).toEqual(['c', 'b', 'second']);
    expect(applyBucketDiff(next, { changes: [] })).toBe(next);
  }));
});
