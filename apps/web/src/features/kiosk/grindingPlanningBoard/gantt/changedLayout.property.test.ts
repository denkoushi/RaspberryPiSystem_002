import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { buildChangedLayout } from './changedLayout';
import { workClock } from './changedLayoutClock';
import { nextWorkingStart, placeForward } from './planningBoardGanttLayout';

import type { GanttLayoutOptions } from './planningBoardGanttLayout';

it('composes rounded working cursors across pauses and midnights', () => {
  fc.assert(fc.property(fc.constantFrom(8, 10, 24), fc.boolean(), fc.integer({ min: 0, max: 1439 }),
    fc.array(fc.integer({ min: 0, max: 1440 }), { minLength: 2, maxLength: 48 }), (hours, pauses, offset, durations) => {
      const clock = workClock(hours, pauses);
      const start = nextWorkingStart(20700 + offset / 1440, hours, pauses);
      const jump = durations.map(minutes => clock.single(minutes)!).reduce(clock.compose);
      const end = durations.reduce((at, minutes) =>
        nextWorkingStart(placeForward(at, minutes, hours, pauses).end, hours, pauses), start);
      expect(clock.advance(start, jump)).toBe(end);
    }), { seed: 476, numRuns: 500 });
});

it('keeps the exact incoming cursor for unknown work just after a break', () => {
  const clock = workClock(10, true);
  const start = 20825.423611111113;
  expect(clock.advance(start, clock.single(0)!)).toBe(start);
});

function edit(length: number) {
  const options: GanttLayoutOptions = {
    now: new Date('2026-12-26T08:00:00+09:00'), today: '2026-12-26', scale: 1, mode: 'forward',
    allocation: 'alternate', view: 'resource', resources: ['021'], seibanOrder: [], dailyHoursByResource: {},
    items: Array.from({ length }, (_, i) => ({
      itemId: String(i), kind: 'row', itemRevision: '1', version: 1, sourceRowId: String(i),
      fseiban: 'S', fhincd: String(i), fhinmei: null, machineName: null, productNo: '1', processOrder: '1',
      originalResourceCd: '021', effectiveResourceCd: null, originalDueDate: null, effectiveDueDate: null,
      originalRank: null, alternateRank: i + 1, plannedQuantity: 1, requiredMinutes: 1 + (i * 37 % 61),
      requiredMinutesKnown: true, originalRequiredMinutes: null, ownRequiredMinutes: null, requiredMinutesSource: 'original',
      lslhSurface: false, isCompleted: false, progress: { completed: 0, total: 1, quantityKnown: true }
    }))
  };
  const result = buildChangedLayout(options);
  if (!result.ok) throw Error(result.reason);
  const last = String(length - 1);
  const moved = result.index.move({ itemId: last, source: '021', target: '021', from: length - 1, to: 0 });
  if (!moved.ok) throw Error(moved.reason);
  const tail = moved.index.window('021', length - 1, 1);
  expect(tail.bars[0]?.itemId).toBe(String(length - 2));
  expect(moved.index.window('021', 0, 1).bars[0]?.itemId).toBe(last);
  expect(result.index.window('021', length - 1, 1).bars[0]?.itemId).toBe(last);
  expect(tail.stats.sequential).toBe(0);
  return [moved.touchedBars, moved.stats.nodes, tail.stats.nodes];
}

it('bounds the paths copied and read for a distant move by tree height', () => {
  const small = edit(2000);
  const large = edit(20000);
  large.forEach((n, i) => {
    expect(n).toBeLessThan(8 * Math.ceil(Math.log2(20000)));
    expect(n).toBeLessThan(2 * small[i]!);
  });
});
