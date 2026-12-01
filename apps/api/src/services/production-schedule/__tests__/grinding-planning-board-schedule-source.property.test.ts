import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { mergeScheduleSourceOrder } from '../grinding-planning-board/schedule-source.js';

const full = fc.uniqueArray(fc.integer({ min: 0, max: 40 }), { maxLength: 15 }).map((list) => list.map((n) => `i${n}`));
const fullAndRequested = full.chain((ids) => fc.tuple(fc.constant(ids), fc.shuffledSubarray(ids)));

describe('mergeScheduleSourceOrder properties', () => {
  it('keeps every item exactly once, leaves unrequested items at their index and fills requested slots in the requested order', () => {
    fc.assert(fc.property(fullAndRequested, ([order, requested]) => {
      const result = mergeScheduleSourceOrder(order, requested);
      expect([...result].sort()).toEqual([...order].sort());
      const slots = new Set(requested);
      order.forEach((id, index) => { if (!slots.has(id)) expect(result[index]).toBe(id); });
      expect(order.flatMap((id, index) => slots.has(id) ? [result[index]] : [])).toEqual(requested);
    }), { numRuns: 200 });
  });

  it('is idempotent, and requesting the current relative order changes nothing', () => {
    fc.assert(fc.property(fullAndRequested, ([order, requested]) => {
      const once = mergeScheduleSourceOrder(order, requested);
      expect(mergeScheduleSourceOrder(once, requested)).toEqual(once);
      const slots = new Set(requested);
      expect(mergeScheduleSourceOrder(order, order.filter((id) => slots.has(id)))).toEqual(order);
    }), { numRuns: 200 });
  });
});
