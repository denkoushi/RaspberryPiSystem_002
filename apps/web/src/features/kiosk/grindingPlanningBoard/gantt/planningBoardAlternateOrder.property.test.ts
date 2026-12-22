import { alternateRowGroups, alternateTurnOrder, moveAlternateRow } from '@raspi-system/shared-types';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { alternateLane, alternatePartRanks, laneAlternation, stepAlternatePart } from './planningBoardAlternateOrder';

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
      // No stored row order: exactly the order from before rows could cross seibans.
      const current = laneAlternation({ seibanOrder: order, allocation: 'alternate', category: 'grinding', arrivalFilterEnabled: true,
        alternatePartKeys: [...keys.keys()], alternateRows: {} });
      expect(current?.(items, '099') ?? items).toEqual(result);
      expect(result.map(item => item.itemId).sort()).toEqual(items.map(item => item.itemId).sort());
      const unchecked = (item: (typeof result)[number]) => item.kind !== 'test' && !checked.includes(item.fseiban) &&
        input[Number(item.itemId)]!.fixed === 'none';
      expect(result.filter(unchecked)).toEqual(items.filter(unchecked));
      input.forEach(({ fixed }, index) => {
        if (fixed !== 'none') expect(result[index]).toBe(items[index]);
      });
      const movable = result.filter((item, index) => input[index]!.fixed === 'none');
      const block = movable.flatMap((item, index) => checked.includes(item.fseiban) ? [index] : []);
      expect(block).toEqual(block.map((_, index) => index));
      expect(apply(result)).toBe(result);
      if (!checked.length) expect(result).toEqual(items);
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

it('moves one visible row per arrow press, back with the opposite arrow, and keeps the turn order of the pane', () => {
  const key = (seiban: string, part: number) => JSON.stringify([seiban, `p${part}`]);
  const scenario = fc.record({
    parts: fc.array(fc.integer({ min: 1, max: 4 }), { minLength: 2, maxLength: 5 }),
    checked: fc.array(fc.boolean(), { minLength: 20, maxLength: 20 }),
    visible: fc.array(fc.boolean(), { minLength: 20, maxLength: 20 }),
    filtered: fc.boolean(),
    moves: fc.array(fc.record({ pick: fc.nat(), step: fc.constantFrom(-1 as const, 1 as const) }), { minLength: 1, maxLength: 12 })
  });
  fc.assert(fc.property(scenario, ({ parts, checked, visible, filtered, moves }) => {
    const seibans = parts.map((_, index) => `S${index}`);
    const all = parts.flatMap((count, index) => Array.from({ length: count }, (__, part) => key(seibans[index]!, part)));
    const checkedKeys = all.filter((_, index) => checked[index]);
    const shownKeys = new Set(all.filter((_, index) => !filtered || visible[index]));
    const defaults = new Map(seibans.map(seiban => [seiban, [...checkedKeys, ...all.filter(id => !checkedKeys.includes(id))]
      .filter(id => JSON.parse(id)[0] === seiban)]));
    let rows = {};
    const view = () => {
      const groups = alternateRowGroups(seibans, rows, defaults);
      const shown = groups.filter(group => [...group.keys, ...defaults.get(group.seiban)!].some(id => shownKeys.has(id))).map(group => group.seiban);
      const sequence = groups.filter(group => shown.includes(group.seiban))
        .flatMap(group => [group.seiban, ...group.keys.filter(id => shownKeys.has(id))]);
      return { groups, shown, sequence, all: groups.flatMap(group => group.keys) };
    };
    const move = (id: string, step: -1 | 1) => {
      const before = view();
      const next = stepAlternatePart(before.groups, before.shown, value => shownKeys.has(value), id, step);
      if (next) rows = moveAlternateRow(rows, next);
      return Boolean(next);
    };
    for (const { pick, step } of moves) {
      const movable = checkedKeys.filter(id => shownKeys.has(id));
      if (!movable.length) return;
      const id = movable[pick % movable.length]!, before = view(), at = before.sequence.indexOf(id);
      const moved = move(id, step), after = view();
      expect([...after.all].sort()).toEqual([...all].sort());
      expect(after.sequence.filter(value => value.startsWith('[') && checkedKeys.includes(value)))
        .toEqual(alternateTurnOrder(seibans, checkedKeys, rows).filter(value => shownKeys.has(value)));
      if (!moved) {
        expect(step < 0 ? at === 1 : at === before.sequence.length - 1).toBe(true);
        continue;
      }
      // A filtered seiban that only held this row leaves the pane with it; there is then no way back into it.
      if (after.shown.join() !== before.shown.join()) continue;
      const expected = before.sequence.filter(value => value !== id);
      expected.splice(at + step, 0, id);
      expect(after.sequence).toEqual(expected);
      const hidden = (list: string[]) => list.filter(value => !shownKeys.has(value) && value !== id);
      expect(hidden(after.all)).toEqual(hidden(before.all));
      const kept = rows;
      expect(move(id, -step as -1 | 1)).toBe(true);
      expect(view().sequence).toEqual(before.sequence);
      rows = kept;
    }
  }), { numRuns: 300, seed: 20261223 });
});
