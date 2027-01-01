import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { earlyCompletion, earlyHiddenBarStyle } from './planningBoardEarlyCompletion';

const ids = ['a', 'b', 'c', 'd'];
const state = fc.array(fc.record({ itemId: fc.constantFrom(...ids), isCompleted: fc.boolean() }), { maxLength: 4 })
  .map(list => [...new Map(list.map(item => [item.itemId, item])).values()]);
const board = fc.record({ items: state, hidden: state });
const completion = (value: { items: { itemId: string; isCompleted: boolean }[]; hidden: { itemId: string; isCompleted: boolean }[] }) =>
  new Map([...value.hidden, ...value.items].map(item => [item.itemId, item.isCompleted]));

describe('earlyCompletion properties', () => {
  it('turns the drawn states into the latest ones for every piece known to both', () => {
    fc.assert(fc.property(board, board, (shown, live) => {
      const early = earlyCompletion(shown, live);
      const latest = completion(live);
      for (const [itemId, was] of completion(shown)) expect(early.get(itemId)?.isCompleted ?? was).toBe(latest.get(itemId) ?? was);
      for (const itemId of early.keys()) expect(completion(shown).has(itemId)).toBe(true);
    }), { seed: 20270101 });
  });

  it('never hides a bar of a piece that stays on the board or was uncompleted', () => {
    fc.assert(fc.property(board, board, (shown, live) => {
      const early = earlyCompletion(shown, live);
      const style = earlyHiddenBarStyle(early, live.items) ?? '';
      for (const itemId of ids) {
        expect(style.includes(`="${itemId}"`)).toBe(early.get(itemId)?.isCompleted === true && !live.items.some(item => item.itemId === itemId));
      }
    }), { seed: 20270101 });
  });
});
