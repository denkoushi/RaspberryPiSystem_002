import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { dateToDay, nextWorkingStart, placeForward } from './planningBoardGanttLayout';
import { buildSingleResourceWindows, foldSingleResourceRow, singleResourceWindowTime } from './planningBoardSingleResourceWindows';

import type { GanttBar, GanttRow } from './planningBoardGanttLayout';

const runs = { numRuns: 200 };
const day = dateToDay('2026-11-09');
const setup = fc.record({ hours: fc.constantFrom(8, 10, 24), pauses: fc.boolean(), minute: fc.integer({ min: 0, max: 14 * 1440 }) });
const minutes = (periods: { start: number; end: number }[]) => periods.reduce((sum, period) => sum + (period.end - period.start) * 1440, 0);

describe('buildSingleResourceWindows の性質', () => {
  it('どの行も稼働360分で、前の行の終わりの次の稼働時刻が次の行の始まり', () => {
    fc.assert(fc.property(setup, ({ hours, pauses, minute }) => {
      const origin = nextWorkingStart(day + minute / 1440, hours, pauses);
      const windows = buildSingleResourceWindows(origin, origin + 3, 1, hours, pauses);
      windows.forEach((window, index) => {
        expect(minutes(window.periods)).toBeCloseTo(360, 4);
        if (index > 0) expect(nextWorkingStart(windows[index - 1]!.end, hours, pauses)).toBeCloseTo(window.start, 8);
      });
    }), runs);
  });

  it('最初の行は今から数えた次の稼働の始まりで、行の数は3日分以上、最後の行は終わりを覆う', () => {
    fc.assert(fc.property(setup, ({ hours, pauses, minute }) => {
      const now = day + minute / 1440;
      const origin = nextWorkingStart(now, hours, pauses);
      const windows = buildSingleResourceWindows(origin, origin + 3, 1, hours, pauses);
      expect(windows[0]!.start).toBe(origin);
      expect(windows.length).toBeGreaterThanOrEqual(Math.ceil(hours * 3 / 6));
      expect(windows[windows.length - 1]!.end).toBeGreaterThanOrEqual(origin + 3);
    }), runs);
  });

  it('key は行番号で、今の時刻に依らない', () => {
    fc.assert(fc.property(setup, fc.integer({ min: 0, max: 14 * 1440 }), ({ hours, pauses, minute }, other) => {
      const keys = (at: number) => {
        const origin = nextWorkingStart(day + at / 1440, hours, pauses);
        return buildSingleResourceWindows(origin, origin + 3, 1, hours, pauses).map((window) => window.key);
      };
      const first = keys(minute);
      const second = keys(other);
      const common = Math.min(first.length, second.length);
      expect(first.slice(0, common)).toEqual(second.slice(0, common));
      expect(first.slice(0, common)).toEqual(Array.from({ length: common }, (_, index) => `${index}`));
    }), runs);
  });

  it('棒を全部の行で折り返した長さの合計が、元の稼働時間と等しい', () => {
    fc.assert(fc.property(setup, fc.integer({ min: 1, max: 3000 }), ({ hours, pauses, minute }, required) => {
      const now = day + minute / 1440;
      const placed = placeForward(now, required, hours, pauses);
      const origin = nextWorkingStart(now, hours, pauses);
      const windows = buildSingleResourceWindows(origin, Math.ceil(placed.end) + 1, 1, hours, pauses);
      const bar = { item: { itemId: 'a', kind: 'row' }, start: placed.start, end: placed.end, segments: placed.segments } as unknown as GanttBar;
      const row = { key: 'r', label: '', detail: '', bars: [bar], connectors: [] } as unknown as GanttRow;
      const folded = windows.flatMap((window) => foldSingleResourceRow(row, window, 1440).bars.flatMap((entry) => entry.segments!));
      expect(minutes(folded)).toBeCloseTo(minutes(placed.segments), 4);
      for (const window of windows) expect(singleResourceWindowTime(window, window.end) - window.start).toBeCloseTo(minutes(window.periods) / 1440, 8);
    }), runs);
  });
});
