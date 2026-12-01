import { describe, expect, it } from 'vitest';

import { dateToDay, nextWorkingStart } from './planningBoardGanttLayout';
import { buildSingleResourceTicks } from './planningBoardSingleResourceTicks';
import { buildSingleResourceWindows } from './planningBoardSingleResourceWindows';

const day = dateToDay('2026-11-10');
const build = (hours: number, at: number, width = 1000, reserve = 0, scale = 1, pauses = true) => {
  const origin = nextWorkingStart(day + at, hours, pauses);
  const windows = buildSingleResourceWindows(origin, origin + 3, scale, hours, pauses);
  return buildSingleResourceTicks(windows, hours, pauses, width / (scale === 1 ? 0.25 : 1), width, reserve, scale);
};

describe('single resource ticks', () => {
  it('8H: a day line and its date appear where the evening row crosses into the next day', () => {
    const rows = build(8, 14 / 24);
    const row = rows.find((entry) => entry.ticks.some((tick) => tick.kind === 'day'))!;
    const line = row.ticks.find((tick) => tick.kind === 'day')!;
    expect(line.label).toBe('8時');
    expect(row.dates.some((date) => date.x === line.x + 5)).toBe(true);
  });
  it('drops the left date when a day line date starts within 64px of it', () => {
    const rows = build(8, 14 / 24);
    const row = rows.find((entry) => entry.ticks.some((tick) => tick.kind === 'day' && tick.x < 64))
      ?? rows.find((entry) => entry.dates.length === 1 && entry.dates[0]!.x > 5);
    if (row) expect(row.dates.filter((date) => date.x < 64)).toHaveLength(row.dates[0]!.x < 64 ? 1 : 0);
    expect(rows[0]!.dates[0]!.x).toBeLessThan(70);
  });
  it('carries a date that does not fit to the left edge of the next row', () => {
    const rows = build(8, 14 / 24, 300);
    const index = rows.findIndex((entry) => entry.ticks.some((tick) => tick.kind === 'day' && !entry.dates.some((date) => date.x === tick.x + 5)));
    expect(index).toBeGreaterThanOrEqual(0);
    expect(rows[index + 1]!.dates[0]!.x).toBe(5);
  });
  it('24H: no break dashes, only hour and day lines', () => {
    const rows = build(24, 0.3);
    expect(rows.flatMap((entry) => entry.ticks).some((tick) => tick.kind === 'break')).toBe(false);
  });
  it('scale 2: the first row gets a left date and a calendar line for each day', () => {
    const rows = build(8, 0, 1000, 0, 2);
    expect(rows[0]!.dates).toEqual([{ x: 6, label: expect.stringMatching(/\(.\)$/) }]);
    expect(rows[0]!.ticks.every((tick) => tick.kind === 'calendar')).toBe(true);
    expect(rows[1]!.dates).toEqual([]);
  });
  it.each([14, 28, 56])('scale %i: every row names its first day at the left edge', (scale) => {
    for (const at of [9 / 24, 16 / 24]) {
      const origin = day + at;
      const windows = buildSingleResourceWindows(origin, origin + scale * 2, scale, 8);
      const rows = buildSingleResourceTicks(windows, 8, true, 1900 / scale, 1900, 0, scale);
      for (const row of rows) {
        expect(row.dates).toHaveLength(1);
        expect(row.ticks.filter((tick) => tick.label).every((tick) => tick.x >= 74)).toBe(true);
      }
    }
  });
});
