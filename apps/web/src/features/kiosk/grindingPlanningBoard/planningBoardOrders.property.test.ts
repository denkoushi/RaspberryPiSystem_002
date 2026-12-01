import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { planEnteredOrder } from './gantt/planningBoardEnteredOrder';
import { mergeUnitOrderLane } from './gantt/planningBoardUnitOrder';
import { mergeVisibleResourceOrder } from './mergeVisibleResourceOrder';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const runs = { numRuns: 200 };
const ids = (max: number) => fc.uniqueArray(fc.integer({ min: 0, max: 40 }), { maxLength: max }).map(list => list.map(n => `i${n}`));
const fullAndVisible = ids(15).chain(full => fc.tuple(fc.constant(full), fc.shuffledSubarray(full)));

describe('mergeVisibleResourceOrder の性質', () => {
  it('並べ替えても要素は増減せず、見えない行は元の位置のまま、見える行の枠には渡した順で入る', () => {
    fc.assert(fc.property(fullAndVisible, ([full, visible]) => {
      const result = mergeVisibleResourceOrder(full, visible);
      expect([...result].sort()).toEqual([...full].sort());
      const shown = new Set(visible);
      full.forEach((id, index) => { if (!shown.has(id)) expect(result[index]).toBe(id); });
      expect(result.filter(id => shown.has(id))).toEqual(visible);
      expect(full.map((id, index) => shown.has(id) ? index : -1).filter(index => index >= 0).map(index => result[index])).toEqual(visible);
    }), runs);
  });

  it('同じ並べ替えを2回しても同じ。現在の見える順を渡すと何も変わらない', () => {
    fc.assert(fc.property(fullAndVisible, ([full, visible]) => {
      const once = mergeVisibleResourceOrder(full, visible);
      expect(mergeVisibleResourceOrder(once, visible)).toEqual(once);
      const shown = new Set(visible);
      expect(mergeVisibleResourceOrder(full, full.filter(id => shown.has(id)))).toEqual(full);
    }), runs);
  });
});

describe('mergeUnitOrderLane の性質', () => {
  const lane = ids(15).chain(full => fc.tuple(fc.constant(full), fc.shuffledSubarray(full),
    fc.shuffledSubarray(full), fc.uniqueArray(fc.integer({ min: 0, max: 5 }), { maxLength: 3 })))
    .map(([full, visibleCurrent, fromFull, extra]) => ({ full, visibleCurrent, proposal: [...fromFull, ...extra.map(n => `new${n}`)] }));

  it('重複せず、提案した行は渡した順で全部入り、提案にも見える行にも無い行は元の相対順で残る', () => {
    fc.assert(fc.property(lane, ({ full, visibleCurrent, proposal }) => {
      const result = mergeUnitOrderLane(full, visibleCurrent, proposal);
      expect(new Set(result).size).toBe(result.length);
      const placed = new Set(proposal), visible = new Set(visibleCurrent);
      expect(result.filter(id => placed.has(id))).toEqual(proposal);
      const untouched = (id: string) => !placed.has(id) && !visible.has(id);
      expect(result.filter(untouched)).toEqual(full.filter(untouched));
      expect(new Set(result)).toEqual(new Set([...full.filter(id => !visible.has(id) || placed.has(id)), ...proposal]));
    }), runs);
  });

  it('見える行の並べ替えだけなら、見えない行は同じ位置のまま全体の長さも変わらない', () => {
    fc.assert(fc.property(fullAndVisible, ([full, visible]) => {
      const result = mergeUnitOrderLane(full, [...visible].sort(), visible);
      expect(result).toHaveLength(full.length);
      const shown = new Set(visible);
      full.forEach((id, index) => { if (!shown.has(id)) expect(result[index]).toBe(id); });
      expect(mergeUnitOrderLane(full, visible, full.filter(id => shown.has(id)))).toEqual(full);
    }), runs);
  });
});

const piece = (itemId: string, alternateRank: number | null, entered: boolean): GrindingPlanningBoardItem => ({
  itemId, kind: 'piece', itemRevision: 'v1', version: 1, sourceRowId: 'source',
  fseiban: 'S1', fhincd: 'P1', fhinmei: '部品', machineName: null, productNo: '1', processOrder: '10',
  originalResourceCd: '021', effectiveResourceCd: '021', originalDueDate: '2026-12-01', effectiveDueDate: '2026-12-01',
  originalRank: null, alternateRank, plannedQuantity: 1, requiredMinutes: 60, lslhSurface: false, requiredMinutesKnown: true,
  isCompleted: false, progress: { completed: 0, total: 1, quantityKnown: true }, entered
} as GrindingPlanningBoardItem);

describe('planEnteredOrder の性質', () => {
  // 入れた分は順位1..m の並び、残りは未入力。1つの資源「021」だけ。
  const board = fc.record({ entered: fc.integer({ min: 1, max: 8 }), rest: fc.integer({ min: 1, max: 6 }) }).map(({ entered, rest }) => {
    const enteredItems = Array.from({ length: entered }, (_, index) => piece(`e${index}`, index + 1, true));
    const restItems = Array.from({ length: rest }, (_, index) => piece(`r${index}`, null, false));
    const items = [...restItems, ...enteredItems];
    return { items, enteredItems, restItems, order: { '021': [...enteredItems, ...restItems].map(item => item.itemId) } };
  });
  const placement = fc.constantFrom('before' as const, 'after' as const);

  it('1つを入れた分の対象の前後へ入れると、順位は1から詰まり、他の入れた分の並びは変わらず、資源は動かない', () => {
    fc.assert(fc.property(board, fc.nat(), fc.nat(), placement, ({ items, enteredItems, restItems, order }, a, b, where) => {
      const moved = restItems[a % restItems.length]!, target = enteredItems[b % enteredItems.length]!;
      const patches = planEnteredOrder(items, order, { kind: 'drop', ids: [moved.itemId],
        drop: { resource: '021', targetId: target.itemId, placement: where } }, true)!;
      expect(patches).not.toBeNull();
      expect(new Set(patches.map(patch => patch.itemId)).size).toBe(patches.length);
      expect(patches.some(patch => patch.resourceCd !== undefined)).toBe(false);
      const after = new Map(items.map(item => {
        const patch = patches.find(candidate => candidate.itemId === item.itemId);
        return [item.itemId, { entered: patch?.entered ?? item.entered, rank: patch?.alternateRank !== undefined ? patch.alternateRank : item.alternateRank }] as const;
      }));
      expect(after.get(moved.itemId)?.entered).toBe(true);
      const lane = [...after].filter(([, state]) => state.entered).sort((x, y) => x[1].rank! - y[1].rank!).map(([id]) => id);
      expect(lane.map(id => after.get(id)!.rank)).toEqual(lane.map((_, index) => index + 1));
      expect(lane.filter(id => id !== moved.itemId)).toEqual(enteredItems.map(item => item.itemId));
      const at = lane.indexOf(target.itemId);
      expect(lane.indexOf(moved.itemId)).toBe(where === 'before' ? at - 1 : at + 1);
      for (const item of restItems) if (item !== moved) expect(after.get(item.itemId)?.entered).toBe(false);
    }), runs);
  });

  it('入れた分を外すと、選んだ行だけが未入力に戻る。知らない行を含む指定は何も変えない', () => {
    fc.assert(fc.property(board, fc.infiniteStream(fc.boolean()), ({ items, enteredItems, order }, flags) => {
      const chosen = enteredItems.filter(() => flags.next().value).map(item => item.itemId);
      const patches = planEnteredOrder(items, order, { kind: 'remove', ids: chosen }, true)!;
      expect(patches.map(patch => patch.itemId).sort()).toEqual([...chosen].sort());
      for (const patch of patches) expect(patch).toEqual({ itemId: patch.itemId, entered: false, alternateRank: null });
      expect(planEnteredOrder(items, order, { kind: 'remove', ids: [...chosen, 'unknown'] }, true)).toEqual([]);
    }), runs);
  });
});
