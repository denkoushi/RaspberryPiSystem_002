import { renderHook } from '@testing-library/react';
import fc from 'fast-check';
import { StrictMode } from 'react';
import { expect, it } from 'vitest';

import { projectPlacements as full } from './__tests__/legacy/projectPlacements';
import { projectDisplay, type Confirmed } from './offline/planningBoardProjection';
import { planningBoardItemChanges } from './planningBoardItemChanges';
import { projectPlacements } from './planningBoardPlacements';
import { usePlanningBoardItemFilters, usePlanningBoardPageItems } from './usePlanningBoardPageItems';
import { sharePlanningBoardItems } from './usePlanningBoardQueryData';

import type { GrindingPlanningBoardItem as Item, GrindingPlanningBoardPlacementsRequest as Request,
  GrindingPlanningBoardTestBar, PlanningBoardOperation } from '@raspi-system/shared-types';

const boards = fc.array(fc.record({
  effectiveResourceCd: fc.constantFrom('021', '023', 'M'),
  isCompleted: fc.boolean(), arrived: fc.boolean(), orderPinned: fc.boolean(), entered: fc.boolean(),
  alternateRank: fc.option(fc.integer({ min: 1, max: 40 })), kind: fc.constantFrom('row', 'piece')
}), { minLength: 5, maxLength: 30 }).map(rows => rows.map((row, i) => ({
  ...row, itemId: String(i), fseiban: String(i % 4), productNo: String(i), fhincd: 'P', processOrder: '1',
  originalResourceCd: row.effectiveResourceCd, itemRevision: 'r', version: 1
} as Item)));

it('matches full lane projection and reuses unchanged bars across preview, enqueue and acknowledgement', () => {
  fc.assert(fc.property(boards, fc.nat(), fc.nat(), fc.boolean(), fc.boolean(), (items, from, to, restore, test) => {
    const row = items[from % items.length]!, target = items[to % items.length]!;
    const resourceCd = target.effectiveResourceCd!;
    const tests = test ? [{ kind: 'test', itemId: 'test:t', resourceCd, alternateRank: 2 } as GrindingPlanningBoardTestBar] : [];
    const payload: Request = { ...(restore ? { restore: true as const } : {}), placements: [{
      resourceCd, after: target.itemId, before: null, items: [{ itemId: row.itemId, itemRevision: 'r', overrideVersion: 1,
        expectedMountedResourceCd: null, orderPinned: !row.orderPinned, restoreRank: restore ? row.alternateRank : undefined }]
    }] };
    const base = { board: { items, registeredFseibans: [], testBars: tests } } as unknown as Confirmed;
    const op = { operationType: 'placements', operationId: 'move', sequence: 2, payload } as unknown as PlanningBoardOperation;
    const preview = projectDisplay(base, [op]);
    const expected = full(items, [], payload, undefined, undefined, tests);
    expect(preview.board).toEqual({ ...base.board, ...expected });
    expected.items.forEach((item, i) => { if (items[i] === item) expect(preview.board.items[i]).toBe(item); });
    const saved = projectDisplay(structuredClone(base), [{ ...op, sequence: 1 }, op], preview);
    expect(saved.board).toBe(preview.board);
    const updated = items.slice();
    updated[from % items.length] = { ...row, version: 2, itemRevision: 'next' };
    const ack = projectDisplay({ ...base, board: { ...base.board, items: updated } }, [op], saved);
    expect(ack.board.items).toEqual(full(updated, [], payload, undefined, undefined, tests).items);
    expect(projectPlacements(items, [], payload, undefined, undefined, tests)).toEqual(expected);
  }), { seed: 721, numRuns: 300 });
});

it('matches full projection for two groups, a before anchor and neighbours hidden by the source filter', () => {
  fc.assert(fc.property(boards, fc.array(fc.nat(), { minLength: 6, maxLength: 6 }), fc.boolean(), fc.boolean(), fc.boolean(),
    (items, picks, restore, hidden, sameLane) => {
      const at = (n: number) => items[picks[n]! % items.length]!;
      const cd = at(2).effectiveResourceCd!, other = sameLane ? cd : at(3).effectiveResourceCd!;
      const ref = (item: Item) => ({ itemId: item.itemId, itemRevision: 'r', overrideVersion: 1, expectedMountedResourceCd: null,
        restoreRank: restore ? item.alternateRank : undefined });
      const payload: Request = { ...(restore ? { restore: true as const } : {}), placements: [
        { resourceCd: cd, after: hidden ? 'gone' : null, before: hidden ? 'gone too' : at(2).itemId, items: [ref(at(0))] },
        ...(at(0) === at(1) ? [] : [{ resourceCd: other, after: at(3).itemId, before: at(4).itemId, items: [ref(at(1))] }])
      ] };
      const runs = [{ itemIds: [at(0).itemId], after: at(4).itemId, before: at(5).itemId }];
      const order = ['2', '0', '1'];
      expect(projectPlacements(items, order, payload, runs)).toEqual(full(items, order, payload, runs));
    }), { seed: 723, numRuns: 500 });
});

const active = new Set(['0', '1', '2']);
const selected = { grinding: new Set(['1', '2']) };
function usePage({ items, arrival, focus }: { items: Item[]; arrival: boolean; focus: string | null }) {
  const filters = usePlanningBoardItemFilters(items, undefined, 'alternate', active, arrival, focus);
  const { sortedItemsBySeiban, ...page } = usePlanningBoardPageItems({ displayItems: filters.arrivalItems, view: 'resource',
    allocation: 'alternate', data: undefined, activeFseibans: active, selectedItemIdsByCategory: selected, category: 'grinding' });
  return { ...filters, ...page, sorted: [...page.itemsBySeiban.keys()].map(key => sortedItemsBySeiban.get(key)) };
}

it('matches fresh page passes and keeps untouched seiban groups and sorted rows', () => {
  fc.assert(fc.property(boards, fc.array(fc.nat(), { minLength: 6, maxLength: 6 }), fc.boolean(), fc.constantFrom(null, '1'), (initial, steps, arrival, focus) => {
    let items = initial;
    const hook = renderHook(usePage, { initialProps: { items, arrival, focus }, wrapper: StrictMode });
    for (const step of steps) {
      const before = hook.result.current;
      const index = step % items.length, row = items[index]!;
      const next = items.slice();
      next[index] = { ...row, alternateRank: step, version: row.version + 1, itemRevision: String(step) };
      items = sharePlanningBoardItems(items, next);
      hook.rerender({ items, arrival, focus });
      const fresh = renderHook(usePage, { initialProps: { items, arrival, focus } });
      const after = hook.result.current;
      expect(after).toEqual(fresh.result.current);
      expect(after.machineNames).toBe(before.machineNames);
      expect(after.specialDueCounts).toBe(before.specialDueCounts);
      [...before.itemsBySeiban.keys()].forEach((key, i) => {
        if (key === row.fseiban) return;
        expect(after.itemsBySeiban.get(key)).toBe(before.itemsBySeiban.get(key));
        expect(after.sorted[i]).toBe(before.sorted[i]);
      });
      fresh.unmount();
    }
    hook.unmount();
  }), { seed: 722, numRuns: 50 });
});

it('shares a pair diff and falls back for reordered, resized or widely replaced boards', () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ itemId: String(i) }));
  const next = rows.slice();
  next[2] = { ...rows[2]! };
  expect(planningBoardItemChanges(rows, next)).toBe(planningBoardItemChanges(rows, next));
  expect(planningBoardItemChanges(rows, next.slice().reverse())).toBe(null);
  expect(planningBoardItemChanges(rows, rows.slice(1))).toBe(null);
  expect(planningBoardItemChanges(rows, structuredClone(rows))).toBe(null);
});
