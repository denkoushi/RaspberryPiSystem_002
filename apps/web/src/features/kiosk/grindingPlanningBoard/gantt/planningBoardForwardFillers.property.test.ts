import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { createForwardReadiness } from './planningBoardForwardFillers';
import { buildForwardPlanningBoardGanttLayout, forwardPlanningBoardPredecessors } from './planningBoardGanttLayout';

import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

const random = (seed: number) => { let state = seed >>> 0; return (n: number) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 8) % n; }; };

const item = (r: (n: number) => number, i: number, resources: string[]): GrindingPlanningBoardItem => ({
  itemId: `i${i}`, kind: r(3) ? 'piece' : 'row', itemRevision: '1', version: 1, sourceRowId: `s${i}`, fseiban: ['A', 'B', 'C'][r(3)]!, fhincd: `P${r(3)}`, fhinmei: 'x',
  machineName: null, productNo: `N${r(3)}`, processOrder: String(100 * (1 + r(3))), pieceId: `u${r(4)}`, piecePosition: 1 + r(4), parentItemId: `row:${r(3)}`,
  originalResourceCd: resources[r(resources.length)]!, effectiveResourceCd: r(3) ? null : resources[r(resources.length)]!, originalDueDate: `2026-12-${20 + r(10)}`, effectiveDueDate: null,
  originalRank: r(2) ? r(20) : null, alternateRank: r(3) ? 1 + r(20) : null, plannedQuantity: 1, requiredMinutes: r(8) ? 10 + r(400) : null, requiredMinutesKnown: true,
  orderPinned: r(5) === 0, lslhSurface: false, isCompleted: r(10) === 0, progress: { completed: 0, total: 1, quantityKnown: true }
} as GrindingPlanningBoardItem);

it('places every bar once, after its predecessors, for random lanes crossing machines with test bars, times and pins', () => {
  fc.assert(fc.property(fc.integer(), fc.integer({ min: 1, max: 40 }), (seed, count) => {
    const r = random(seed);
    const resources = ['021', '022', '023'].slice(0, 1 + r(3));
    const items = Array.from({ length: count }, (_, i) => item(r, i, resources));
    const testBars = r(2) ? [] : [0, 1].map((n): GrindingPlanningBoardTestBar => ({ kind: 'test', itemId: `t${n}`, itemRevision: '1', version: 1, resourceCd: resources[r(resources.length)]!,
      sequence: n, partName: null, name: 'test', minutes: 30, alternateRank: 1 + r(20), isCompleted: false, completedAt: null, deletedAt: null }));
    const now = new Date(Date.parse('2026-12-26T09:00:00+09:00') + r(48) * 3.6e6);
    const layout = buildForwardPlanningBoardGanttLayout({ items, testBars, resources, seibanOrder: ['A', 'B'], allocation: 'alternate', view: 'resource', today: '2026-12-26',
      scale: 1, dailyHoursByResource: { [resources[0]!]: [8, 10, 24][r(3)]! }, mode: 'forward', now });
    const bars = layout.groups.flatMap((group) => group.rows.flatMap((row) => row.bars));
    const expected = [...items.filter((value) => !value.isCompleted), ...testBars].map((value) => value.itemId).sort();
    expect(bars.map((bar) => bar.item.itemId).sort()).toEqual(expected);
    const end = new Map(bars.map((bar) => [bar.item.itemId, bar.end!]));
    for (const [id, previous] of forwardPlanningBoardPredecessors(items.filter((value) => !value.isCompleted)).predecessors) {
      const start = bars.find((bar) => bar.item.itemId === id)!.start!;
      for (const before of previous) expect(start).toBeGreaterThanOrEqual(end.get(before)! - 1e-9);
    }
  }), { numRuns: 300 });
});

it('picks the lowest-ranked ready bar before the next test bar, like scanning the whole lane', () => {
  fc.assert(fc.property(fc.integer(), (seed) => {
    const r = random(seed);
    const now = 10;
    const bars = (lane: number) => Array.from({ length: 1 + r(12) }, (_, i) => ({ itemId: `${lane}:${i}`, kind: r(6) ? 'row' : 'test' }) as GrindingPlanningBoardBar);
    const lanes = new Map([['a', bars(0)], ['b', bars(1)]]);
    const all = [...lanes.values()].flat();
    // Each bar counts toward at most one shared predecessor list; bars wait on any list, even their own.
    const lists: string[][] = [[], [], [], []];
    const waiting = all.filter((bar) => bar.kind !== 'test');
    for (const bar of waiting) if (r(5) < 4) lists[r(4)]!.push(bar.itemId);
    const predecessors = new Map(waiting.filter(() => r(3)).map((bar) => [bar.itemId, lists[r(4)]!]));
    const scheduled = new Map<string, number>();
    const readiness = createForwardReadiness(predecessors, lanes, now, (bar) => scheduled.has(bar.itemId));
    const naiveReady = (bar: GrindingPlanningBoardBar) => (predecessors.get(bar.itemId) ?? []).every((id) => scheduled.has(id));
    const naiveAt = (bar: GrindingPlanningBoardBar) => Math.max(now, ...(predecessors.get(bar.itemId) ?? []).map((id) => scheduled.get(id) ?? now));
    const cursors = new Map([['a', now], ['b', now]]);
    for (let step = 0; step < 60; step++) {
      const [resource, queue] = [...lanes][r(2)]!;
      const head = queue.findIndex((bar) => !scheduled.has(bar.itemId));
      const cursor = cursors.get(resource)! + r(2);
      if (head >= 0 && r(2)) {
        cursors.set(resource, cursor);
        expect(readiness.isReady(queue[head]!)).toBe(naiveReady(queue[head]!));
        expect(readiness.readyAt(queue[head]!)).toBe(naiveAt(queue[head]!));
        if (naiveReady(queue[head]!) && naiveAt(queue[head]!) > cursor + 1e-10) {
          let expected: GrindingPlanningBoardBar | undefined;
          for (let index = head + 1; index < queue.length && !expected; index++) {
            if (queue[index]!.kind === 'test') break;
            if (!scheduled.has(queue[index]!.itemId) && naiveReady(queue[index]!) && naiveAt(queue[index]!) <= cursor + 1e-10) expected = queue[index];
          }
          expect(readiness.filler(resource, head, cursor)).toBe(expected);
        }
      }
      const unplaced = all.filter((bar) => !scheduled.has(bar.itemId));
      const bar = unplaced[r(unplaced.length)];
      if (bar) { const end = now + r(6); readiness.placed(bar, end); scheduled.set(bar.itemId, end); }
    }
  }), { numRuns: 1000 });
});
