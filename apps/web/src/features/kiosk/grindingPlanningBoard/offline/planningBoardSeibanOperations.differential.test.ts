import fc from 'fast-check';
import { expect, it } from 'vitest';

import { group, grouped, planningBoardItemGroups } from '../planningBoardSeibanGroups';

import { project, type Confirmed } from './planningBoardProjection';

import type { GrindingPlanningBoardItem as Item, GrindingPlanningBoardResponse as Board, PlanningBoardOperation } from '@raspi-system/shared-types';

const rows = fc.array(fc.record({
  fseiban: fc.constantFrom('S1', 'S2', ' S1', 'S1 ', ''), fhincd: fc.constantFrom('A', 'B'), pair: fc.constantFrom('A', 'B', null),
  piece: fc.boolean(), split: fc.boolean(), arrived: fc.boolean(), isCompleted: fc.boolean()
}), { minLength: 1, maxLength: 14 }).map(list => list.map(({ pair, piece, split, ...row }, i) => ({
  ...row, itemId: piece ? (split ? `pieceops:${i >> 1}:${i}` : `piece:${i}`) : String(i), sourceRowId: 'row' + (i % 4),
  ...(piece ? { kind: 'piece', pieceId: String(split ? i >> 1 : i), ops: [{ opNo: 1 }, { opNo: 2 }] } : {}),
  ...(pair ? { pairPartCode: pair } : {}), processOrder: '1', orderPinned: false
}) as unknown as Item));

const operations = fc.array(fc.record({
  type: fc.constantFrom('completion', 'arrival', 'first-process-arrival', 'mount-timing', 'pins', 'due-scope',
    'piece/completion', 'piece/op-completion'),
  at: fc.nat(), flag: fc.boolean(), seiban: fc.constantFrom('S1', ' S1', '')
}), { maxLength: 8 });

const attach = (items: Item[]) => {
  grouped.set(items, { parts: [new Map([...group(items)].map(([key, list]) => [key, [...list].reverse()]))] });
  return items;
};
const apply = (board: Board, op: PlanningBoardOperation) => project({ board } as Confirmed, [op]);

it('applies operations to a grouped board like the whole-board path', () => {
  fc.assert(fc.property(rows, operations, (items, list) => {
    let actual = { items: attach(items.slice()) } as Board, expected = { items: items.slice() } as Board;
    list.forEach(({ type, at, flag, seiban }, sequence) => {
      const target = expected.items[at % expected.items.length]!;
      const itemId = target.itemId, intent = flag ? 'complete' : 'incomplete';
      const payload = {
        completion: { itemId, intent }, arrival: { itemId, recorded: flag },
        'first-process-arrival': { itemId, state: flag ? 'arrived' : null },
        'mount-timing': { itemId, countingStartedAt: flag ? 'now' : null },
        pins: { pinned: flag, items: [{ itemId }, { itemId: expected.items[0]!.itemId }] },
        'due-scope': { fseiban: flag ? target.fseiban : seiban, dueDate: '2027-01-01', scope: { kind: 'seiban' } },
        'piece/completion': { itemId, pieceId: target.pieceId, fhincd: 'A', intent },
        'piece/op-completion': { itemId, pieceId: target.pieceId, fhincd: 'A', opNo: 1, intent }
      }[type];
      const op = { operationType: type, operationId: String(sequence), sequence, createdAt: 0, payload,
        targetIds: ['row0', target.sourceRowId] } as unknown as PlanningBoardOperation;
      const before = actual, plain = expected, old = planningBoardItemGroups(before.items)!;
      actual = apply(before, op);
      expected = apply(plain, op);
      expect(actual.items).toEqual(expected.items);
      expect(actual.items.map((row, i) => row === before.items[i])).toEqual(expected.items.map((row, i) => row === plain.items[i]));
      const groups = planningBoardItemGroups(actual.items)!;
      for (const [key, members] of group(actual.items)) {
        expect(groups.get(key)!.length).toBe(members.length);
        expect(members.every(row => groups.get(key)!.includes(row))).toBe(true);
        if (members.every(row => old.get(key)!.includes(row))) expect(groups.get(key)).toBe(old.get(key));
      }
      expect(groups.size).toBe(group(actual.items).size);
    });
  }), { seed: 721, numRuns: 500 });
});
