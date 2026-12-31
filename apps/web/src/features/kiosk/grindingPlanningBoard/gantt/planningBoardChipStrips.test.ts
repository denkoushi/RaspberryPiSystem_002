import { describe, expect, it } from 'vitest';

import { CHIP_STRIP_FIT, chipCodes, countForwardChipLines, layoutChipStrips, layoutForwardRowChips } from './planningBoardChipStrips';

import type { GanttBar } from './planningBoardGanttLayout';

const chip = (resourceCd: string, isCompleted = false) => ({ rowId: `${resourceCd}-${isCompleted}`, resourceCd, isCompleted });
const route = [chip('011', true), chip('102', true), chip('305'), chip('581'), chip('701')];

describe('layoutChipStrips', () => {
  it('keeps every chip when strips do not touch', () => {
    const result = layoutChipStrips([{ id: 'a', left: 0, chips: route }, { id: 'b', left: 400, chips: route }], { maxLines: 1, collapseDone: false });
    expect(result.lines).toBe(1);
    expect(result.strips.map((strip) => [strip.id, strip.shown.length, strip.hidden.length])).toEqual([['a', 5, 0], ['b', 5, 0]]);
  });

  it('cuts the earlier strip back with +N instead of adding a line when only one line is allowed', () => {
    const result = layoutChipStrips([{ id: 'a', left: 0, chips: route }, { id: 'b', left: 80, chips: route }], { maxLines: 1, collapseDone: false });
    const [a, b] = result.strips;
    expect(result.lines).toBe(1);
    expect(a!.shown.length + a!.hidden.length).toBe(5);
    expect(a!.hidden.length).toBeGreaterThan(0);
    expect(a!.left + a!.width).toBeLessThanOrEqual(b!.left);
  });

  it('uses a second line before cutting when two lines are allowed', () => {
    const result = layoutChipStrips([{ id: 'a', left: 0, chips: route }, { id: 'b', left: 80, chips: route }], { maxLines: 2, collapseDone: false });
    expect(result.lines).toBe(2);
    expect(result.strips.map((strip) => strip.hidden.length)).toEqual([0, 0]);
  });

  it('folds completed chips into one done chip', () => {
    const [strip] = layoutChipStrips([{ id: 'a', left: 0, chips: route }], { maxLines: 1, collapseDone: true }).strips;
    expect(strip!.done.length).toBe(2);
    expect(strip!.shown.map((item) => item.resourceCd)).toEqual(['305', '581', '701']);
  });

  it('board fit: two lines, done folded, and the cut chips are kept for the +N tip', () => {
    const result = layoutChipStrips([0, 60, 120].map((left, index) => ({ id: String(index), left, chips: route })), CHIP_STRIP_FIT);
    const [first] = result.strips;
    expect(result.lines).toBe(2);
    expect(chipCodes(first!.done)).toBe('011 102');
    expect([...first!.shown, ...first!.hidden].map((item) => item.resourceCd)).toEqual(['305', '581', '701']);
    expect(first!.hidden.length).toBeGreaterThan(0);
    expect(first!.left + first!.width).toBeLessThanOrEqual(result.strips[2]!.left);
  });

  it('reserves badge widths while folding chips, and shifts strips when badges cannot fit', () => {
    const result = layoutChipStrips([0, 20, 40, 60].map((left, index) => ({
      id: String(index), left, chips: route, badgeWidth: index === 0 ? 300 : 100
    })), CHIP_STRIP_FIT);
    expect(result.lines).toBe(2);
    for (let line = 0; line < result.lines; line += 1) {
      const strips = result.strips.filter((strip) => strip.line === line);
      strips.forEach((strip, index) => {
        expect(strip.width).toBeGreaterThanOrEqual(strip.badgeWidth);
        expect(strip.done.length + strip.shown.length + strip.hidden.length).toBe(route.length);
        if (index > 0) expect(strips[index - 1]!.left + strips[index - 1]!.width).toBeLessThan(strip.left);
      });
    }
  });

  it('keeps badge-only strips apart', () => {
    const result = layoutChipStrips([{ left: 0, chips: [], badgeWidth: 90 }, { left: 10, chips: [], badgeWidth: 70 }],
      { maxLines: 1, collapseDone: true });
    expect(result.strips[0]!.width).toBe(90);
    expect(result.strips[1]!.left).toBe(98);
  });

  it('returns no lines when there are no strips', () => {
    expect(layoutChipStrips([], { maxLines: 1, collapseDone: false })).toEqual({ strips: [], lines: 0 });
  });
});

it('uses the ordinary bar for a part even when its missing-hours tag is earlier', () => {
  const bar = (partKey: string, start: number, mark = {}) =>
    ({ partKey, item: { kind: 'row' }, start, segments: [{ start, end: start + 1 }], ...mark }) as unknown as GanttBar;
  const bars = [bar('a', 0, { missingHoursMark: true, unknown: true, segments: [] }), bar('b', 0), bar('a', 1)];
  const chips = new Map(['a', 'b'].map(part => [part, [chip('021')]] as const));
  expect(layoutForwardRowChips(bars, chips, new Map(), 0, 100).lines).toBe(1);
  expect(countForwardChipLines(bars, chips, new Map(), 0, 100)).toBe(1);
  expect(countForwardChipLines([bar('a', 0), bar('b', 0)], chips, new Map(), 0, 100)).toBe(2);
});
