import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { insertSeibansByDate } from './seiban-order.js';

it('inserts each dated addition before the first later date, skips undated anchors, and appends undated additions', () => {
  const order = ['EARLY', 'UNDATED', 'LATE', 'MANUALLY-LAST'];
  const dates = new Map([
    ['EARLY', '2026-12-01'], ['LATE', '2026-12-20'], ['MANUALLY-LAST', '2026-12-05'],
    ['FIRST', '2026-11-30'], ['MIDDLE', '2026-12-10']
  ]);
  insertSeibansByDate(order, ['NO-DATE', 'MIDDLE', 'FIRST'], dates);
  expect(order).toEqual(['FIRST', 'EARLY', 'UNDATED', 'MIDDLE', 'LATE', 'MANUALLY-LAST', 'NO-DATE']);
});

it('preserves the relative order of existing entries and inserts every addition exactly once', () => {
  fc.assert(fc.property(
    fc.array(fc.option(fc.integer({ min: 1, max: 31 })), { maxLength: 30 }),
    fc.array(fc.option(fc.integer({ min: 1, max: 31 })), { maxLength: 30 }),
    (existingDays, addedDays) => {
      const existing = existingDays.map((_, index) => `existing-${index}`);
      const added = addedDays.map((_, index) => `added-${index}`);
      const days = [...existingDays, ...addedDays];
      const dates = new Map([...existing, ...added].map((fseiban, index) => {
        const day = days[index];
        return [fseiban, day == null ? null : `2026-12-${String(day).padStart(2, '0')}`];
      }));
      const order = [...existing];
      insertSeibansByDate(order, added, dates);
      expect(order.filter((fseiban) => fseiban.startsWith('existing-'))).toEqual(existing);
      expect(order).toHaveLength(existing.length + added.length);
      expect(new Set(order)).toEqual(new Set([...existing, ...added]));
    }
  ));
});
