import fc from 'fast-check';
import { expect, it } from 'vitest';

import { bucketDiff } from '../../../../api/src/lib/bucket-diff';
import { applyBucketDiff, type Snapshot } from '../bucketDiff';

it('reconstructs every full list across random insertions, removals, edits and reordering', () => {
  const row = fc.record({ id: fc.integer({ min: 0, max: 9 }), value: fc.integer() });
  fc.assert(fc.property(fc.array(fc.uniqueArray(row, { selector: item => item.id }), { minLength: 3, maxLength: 12 }), lists => {
    let previous: Snapshot<(typeof lists)[number][number]> | undefined;
    for (const rows of lists) {
      const diff = bucketDiff(rows, item => String(item.id % 4), { versions: previous?.versions });
      previous = applyBucketDiff(previous, JSON.parse(JSON.stringify(diff)));
      expect(previous.items).toEqual(rows);
    }
  }));
});
