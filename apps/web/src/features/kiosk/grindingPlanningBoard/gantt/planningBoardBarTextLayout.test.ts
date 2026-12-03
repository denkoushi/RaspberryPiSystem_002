import { describe, expect, it } from 'vitest';

import { layoutBarText, textUnits } from './planningBoardBarTextLayout';
import { GANTT_FONT_STEPS } from './usePersistedPlanningBoardGanttFontStep';

import type { BarTextDetails } from './planningBoardBarTextLayout';

const item: BarTextDetails = { kind: 'item', seiban: 'ABC-1234', partNumber: 'HN-0001-22', quantity: '12個', machine: 'MX520' };
const lineUnits = (line: string) => line.split(' · ').reduce((sum, token, index) => sum + textUnits(token) + (index ? 1.2 : 0), 0);
const name = '段付きフランジ本体カバー';

describe('layoutBarText', () => {
  it('never exceeds the bar lines or the line width', () => {
    for (const width of [30, 48, 80, 150, 300, 600]) for (const step of GANTT_FONT_STEPS) for (const textScale of [1, 1.4]) {
      const fontSize = step * textScale;
      const barHeight = 70 * textScale;
      const result = layoutBarText({ name, details: item, width, fontSize, barHeight });
      if (!result) continue;
      const lines = Math.floor((barHeight - 4) / result.lineHeight);
      const per = Math.floor((width - 8) / fontSize * 10) / 10;
      expect(result.nameLines + result.details.length).toBeLessThanOrEqual(lines);
      expect(result.nameLines).toBeGreaterThanOrEqual(1);
      for (const line of result.details) expect(lineUnits(line)).toBeLessThanOrEqual(per);
    }
  });

  it('drops the machine first and keeps the seiban to the end', () => {
    const roomy = layoutBarText({ name, details: item, width: 600, fontSize: 11, barHeight: 70 })!;
    expect(roomy.details.join(' ')).toContain('MX520');
    const tight = layoutBarText({ name, details: item, width: 110, fontSize: 11, barHeight: 70 })!;
    expect(tight.details.join(' ')).not.toContain('MX520');
    expect(tight.details.join(' ')).toContain('ABC-1234');
    const tiny = layoutBarText({ name, details: item, width: 150, fontSize: 18, barHeight: 70 })!;
    expect(tiny.details.join(' ')).toContain('ABC-1234');
    expect(tiny.details.join(' ')).not.toContain('HN-0001-22');
  });

  it('returns null when the bar is too narrow or too short', () => {
    expect(layoutBarText({ name, details: item, width: 40, fontSize: 11, barHeight: 70 })).toBeNull();
    expect(layoutBarText({ name, details: item, width: 48, fontSize: 22, barHeight: 70 })).toBeNull();
    expect(layoutBarText({ name, details: item, width: 300, fontSize: 70, barHeight: 70 })).toBeNull();
  });

  it('gives a name-only bar every line', () => {
    const result = layoutBarText({ name: name.repeat(3), details: { kind: 'fixed', tokens: [] }, width: 150, fontSize: 11, barHeight: 70 })!;
    expect(result.details).toEqual([]);
    expect(result.nameLines).toBeGreaterThan(2);
  });
});
