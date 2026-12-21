import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { alternateLane, alternatePartRanks } from './planningBoardAlternateOrder';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const names = ['A', 'B', 'C', 'D', 'E'];
const lane = fc.array(fc.record({
  name: fc.constantFrom(...names),
  fixed: fc.constantFrom('none', 'none', 'none', 'none', 'entered', 'mounted', 'pinned', 'due', 'hidden', 'row'),
  position: fc.integer({ min: 1, max: 20 })
}), { maxLength: 80 });

it('preserves the permutation, unchecked order, fixed slots, input and idempotence for varying selection and registration order', () => {
  fc.assert(fc.property(lane, fc.subarray(names), fc.shuffledSubarray(names, { minLength: names.length }),
    (input, checked, order) => {
      const items = input.map(({ name, fixed, position }, index) => Object.freeze({
        itemId: String(index), fseiban: name, productNo: name, fhincd: 'P', processOrder: '1',
        kind: fixed === 'row' ? 'row' : 'piece', unitRequiredMinutes: 10, piecePosition: position,
        entered: fixed === 'entered', mountedResourceCd: fixed === 'mounted' ? '099' : null, orderPinned: fixed === 'pinned', arrived: fixed !== 'hidden',
        specialDue: fixed === 'due' ? { kind: 'today', expiresAt: '2026-12-21' } : null
      } as GrindingPlanningBoardItem));
      const ranks = new Map(order.map((name, index) => [name, index]));
      const keys = alternatePartRanks(checked.map(name => JSON.stringify([name, 'P', name, '099'])));
      const apply = (bars: Parameters<typeof alternateLane>[0]) =>
        alternateLane(bars, '099', ranks, keys, item => item.arrived !== false);
      const result = apply(Object.freeze(items));
      expect(result.map(item => item.itemId).sort()).toEqual(items.map(item => item.itemId).sort());
      const unchecked = (item: (typeof result)[number]) => item.kind !== 'test' && !checked.includes(item.fseiban) &&
        input[Number(item.itemId)]!.fixed === 'none';
      expect(result.filter(unchecked)).toEqual(items.filter(unchecked));
      input.forEach(({ fixed }, index) => {
        if (fixed !== 'none') expect(result[index]).toBe(items[index]);
      });
      const movable = result.filter((item, index) => input[index]!.fixed === 'none');
      const block = movable.flatMap((item, index) => checked.includes(item.fseiban) ? [index] : []);
      if (checked.length >= 2 && new Set(block.map(index => movable[index]!.fseiban)).size >= 2)
        expect(block.at(-1)! - block[0]! + 1).toBe(block.length);
      expect(apply(result)).toBe(result);
      if (checked.length < 2) expect(result).toEqual(items);
    }), { numRuns: 250 });
});

it.each([1, 2])('keeps serial rounds after the first part completes %i units', completed => {
  fc.assert(fc.property(fc.shuffledSubarray(names, { minLength: 2 }), fc.integer({ min: 3, max: 12 }), (order, count) => {
    const positions = Array.from({ length: count }, (_, i) => i + 1);
    const ranks = new Map(order.map((name, i) => [name, i]));
    const keys = alternatePartRanks(order.map(name => JSON.stringify([name, 'P', name, '099'])));
    const remaining = (name: string, position: number) => name !== order[0] || position > completed;
    const items = [...order].reverse().flatMap(name => positions.filter(pos => remaining(name, pos)).map(piecePosition => ({
      itemId: name + piecePosition, fseiban: name, productNo: name, fhincd: 'P', processOrder: '1',
      kind: 'piece', unitRequiredMinutes: 10, piecePosition
    } as GrindingPlanningBoardItem)));
    const result = alternateLane(items, '099', ranks, keys, () => true);
    expect(result.map(item => item.itemId)).toEqual(positions.flatMap(pos =>
      order.filter(name => remaining(name, pos)).map(name => name + pos)));
  }));
});
