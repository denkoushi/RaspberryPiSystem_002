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

  it('inserts consecutive arrivals without moving existing bars across hidden ones', () => {
    fc.assert(fc.property(fullAndRequested, ([order, requested]) => {
      const visible = order.filter(id => requested.includes(id));
      const wanted = [...visible];
      wanted.splice(Math.floor(visible.length / 2), 0, 'b', 'a');
      const result = mergeScheduleSourceOrder([...order, 'a', 'b'], wanted, ['a', 'b']);
      expect(result.filter(id => wanted.includes(id))).toEqual(wanted);
      expect(result.filter(id => order.includes(id))).toEqual(order);
    }));
  });

  it('prefers the next neighbour, then the previous one, then the existing slot within the band', () => {
    const order = ['p', 'hidden', 'a', 'hidden2', 'n'];
    const merge = (same: string[]) => mergeScheduleSourceOrder(order, ['p', 'a', 'n'], ['a'], id => same.includes(id) ? null : id);
    expect(merge(['a', 'p', 'n'])).toEqual(['p', 'hidden', 'hidden2', 'a', 'n']);
    expect(merge(['a', 'p'])).toEqual(['p', 'a', 'hidden', 'hidden2', 'n']);
    expect(merge(['a'])).toEqual(order);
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
