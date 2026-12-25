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
  it('抜けが無ければ番号と同じで、1〜10は入れない', () => {
    expect(ranks([bar('a', 10), bar('b', 11), bar('c', 12), bar('d', 3)])).toEqual({ b: 11, c: 12 });
  });

  it('10の次が511なら11、512なら12で、同じ番号は同じ数になる', () => {
    expect(ranks([bar('a', 10), bar('b', 511), bar('c', 512), bar('d', 511)])).toEqual({ b: 11, c: 12, d: 11 });
  });

  it('完了済みは数えない', () => {
    expect(ranks([bar('a', 511, { isCompleted: true }), bar('b', 512)])).toEqual({ b: 11 });
  });

  it('機械と組を混ぜない', () => {
    const entered = { entered: true };
    const urgent = { specialDue: { kind: 'today' as const, expiresAt: '2026-09-12T08:00:00.000Z' } };
    expect(ranks([
      bar('a', 511), bar('b', 600, { effectiveResourceCd: '584' }), bar('c', 700, { effectiveResourceCd: '584' }),
      bar('d', 511, entered), bar('e', 800, urgent), bar('f', 900, entered)
    ])).toEqual({ a: 11, b: 11, c: 12, d: 11, e: 11, f: 12 });
  });

  it('組をまたぐ通しの番号は、抜けが無ければそのまま出す', () => {
    const lane = (from: number, to: number, entered: boolean) => Array.from({ length: to - from + 1 }, (_, i) => bar(`${from + i}`, from + i, { entered }));
    const bars = [...lane(16, 30, false), ...lane(1, 15, true)];
    expect(ranks(bars)).toEqual(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`${i + 11}`, i + 11])));
    expect(ranks([...lane(6, 12, false), ...lane(1, 5, true)])).toEqual({ 11: 11, 12: 12 });
    expect(ranks([...lane(601, 602, false), ...lane(1, 10, true), ...lane(511, 512, true)])).toEqual({ 511: 11, 512: 12, 601: 13, 602: 14 });
  });

  it('テスト加工も数える', () => {
    expect(ranks([bar('a', 11, { entered: true }), testBar('t', 400), bar('b', 500, { entered: true })])).toEqual({ a: 11, t: 12, b: 13 });
  });
});
