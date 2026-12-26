import { describe, expect, it } from 'vitest';

import { planningBoardDisplayRanks } from './planningBoardDisplayRanks';

import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

function bar(itemId: string, alternateRank: number | null, extra: Partial<GrindingPlanningBoardItem> = {}): GrindingPlanningBoardItem {
  return {
    itemId, kind: 'row', itemRevision: itemId, version: 1, sourceRowId: itemId, fseiban: 'S', fhincd: itemId, fhinmei: itemId,
    machineName: null, productNo: itemId, processOrder: '10', originalResourceCd: '305', effectiveResourceCd: null,
    originalDueDate: '2026-09-12', effectiveDueDate: null, originalRank: null, alternateRank, plannedQuantity: 1,
    requiredMinutes: 5, lslhSurface: false, requiredMinutesKnown: true, isCompleted: false,
    progress: { completed: 0, total: 1, quantityKnown: false }, ...extra
  };
}

function testBar(itemId: string, alternateRank: number, resourceCd = '305'): GrindingPlanningBoardTestBar {
  return { kind: 'test', itemId, itemRevision: itemId, version: 1, sequence: 1, partName: null, name: itemId, resourceCd, minutes: 5,
    alternateRank, isCompleted: false, completedAt: null, deletedAt: null };
}

const ranks = (bars: GrindingPlanningBoardBar[]) => Object.fromEntries(planningBoardDisplayRanks(bars));

describe('planningBoardDisplayRanks', () => {
  it('counts ranked bars in lane order including ties, skipping unranked and completed bars', () => {
    expect(ranks([bar('a', 10), bar('b', 1_000_000), bar('c', null), bar('d', 10), bar('e', 2, { isCompleted: true })]))
      .toEqual({ a: 1, d: 2, b: 3 });
  });

  it('counts through bands and test bars, restarting only on another machine', () => {
    expect(ranks([bar('z', 1), bar('a', 500, { entered: true }), testBar('t', 400),
      bar('b', 300, { effectiveResourceCd: '584' }), bar('c', 200, { effectiveResourceCd: '584' })]))
      .toEqual({ t: 1, a: 2, z: 3, c: 1, b: 2 });
  });
});
