import { describe, expect, it } from 'vitest';

import { planningBoardLayoutState } from './planningBoardForwardChanges';
import { buildPlanningBoardGanttLayout, dateToDay, nextWorkingStart, workingPeriods } from './planningBoardGanttLayout';
import { isMissingHoursMark, placeMissingHoursMarks } from './planningBoardMissingHoursMarks';
import { clipSingleResourceBar, foldSingleResourceRows } from './planningBoardSingleResourceWindows';
import { planningBoardTestBarInsertionSlots } from './planningBoardTestBarInsertion';

import type { GanttBar, GanttLayout, GanttLayoutOptions } from './planningBoardGanttLayout';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const today = '2026-12-30';
const day = dateToDay(today);
const working = (_resource: string, time: number) => nextWorkingStart(time, 8, true);
const item = (id: string, missing = false): GrindingPlanningBoardItem => ({
  itemId: id, kind: 'row', version: 1, itemRevision: 'v1', sourceRowId: id, standardHoursMissing: missing,
  fseiban: 'A', fhincd: id, productNo: 'N', processOrder: '710', fhinmei: 'P', machineName: null,
  originalResourceCd: '305', effectiveResourceCd: null, originalDueDate: today, effectiveDueDate: null,
  originalRank: null, alternateRank: null, plannedQuantity: 1, requiredMinutes: missing ? null : 30, requiredMinutesKnown: !missing,
  lslhSurface: false, isCompleted: false, progress: { completed: 0, total: 1, quantityKnown: true }
});
const bar = (id: string, start: number, due: string | null = today, missing = false): GanttBar => ({
  item: item(id, missing), partKey: id, resource: '305', due, start, end: missing ? start : start + 0.1,
  unknown: missing, tone: 'planned', overlaps: [], flagged: false, segments: missing ? [] : [{ start, end: start + 0.1 }]
});
const layout = (bars: GanttBar[]): GanttLayout => ({
  mode: 'forward', start: day, end: day + 5, today: day, overlapCount: 0, lateCount: 0,
  groups: [{ key: '305', label: '305', resource: '305', rows: [{ key: '305', label: '305', detail: '', bars, connectors: [], flagged: false }] }]
});
const row = (value: GanttLayout) => value.groups[0]!.rows[0]!;
const test: GanttBar = { ...bar('t', day), item: { kind: 'test', itemId: 't', name: 'test', partName: null, itemRevision: 't1',
  version: 1, sequence: 1, resourceCd: '305', minutes: 45, alternateRank: 1, isCompleted: false, completedAt: null, deletedAt: null } };

describe('placeMissingHoursMarks', () => {
  it('keeps orders and tests by identity, moves marks before the earliest later due order and updates only their queue entries', () => {
    const a = bar('a', day + 0.4);
    const b = bar('b', day + 0.5);
    const c = { ...bar('c', day + 1.4, null), waitFrom: day + 0.6 };
    const d = bar('d', day + 2, '2026-12-31');
    const m = { ...bar('m', day, today, true), alternateIndex: 4, waitFrom: day, predecessorEnd: day };
    const n = bar('n', day, today, true);
    const pending = { ...bar('pending', day, today, true), arrivalPending: true };
    const input = layout([m, a, test, b, d, c, n]);
    input.forwardQueue = [m, pending, a, n];
    const snapshot = structuredClone(input);
    const result = placeMissingHoursMarks(input, working);
    const bars = row(result).bars;
    [a, test, b, d].forEach((order, i) => expect(bars[i]).toBe(order));
    expect(bars[6]).toBe(c);
    expect(bars[4]).toMatchObject({ missingHoursMark: true, start: c.start, end: c.start, segments: [], alternateIndex: 4, tone: 'late', lateDays: 1 });
    expect(bars[4]).not.toHaveProperty('waitFrom');
    expect(bars[4]).not.toHaveProperty('predecessorEnd');
    expect(bars[5]?.item).toBe(n.item);
    expect(row(result).connectors).toEqual([{ start: c.waitFrom, end: c.start }]);
    expect(result.lateCount).toBe(2);
    [bars[4], pending, a, bars[5]].forEach((entry, i) => expect(result.forwardQueue?.[i]).toBe(entry));
    expect(input).toEqual(snapshot);
    expect(placeMissingHoursMarks(result, working)).toEqual(result);
    expect(row(placeMissingHoursMarks({ ...input }, working))).toBe(row(result));
  });

  it('advances equal and absent dues past shift end and invalidates cached tails when capacity changes', () => {
    const end = day + workingPeriods(8).at(-1)!.end;
    const order = { ...bar('a', day + 0.4), end };
    const input = layout([bar('m', day, today, true), order, bar('n', day, null, true), test]);
    const result = placeMissingHoursMarks(input, working);
    const marks = row(result).bars.filter(isMissingHoursMark);
    expect(marks.map(m => [m.item.itemId, m.start, m.lateDays])).toEqual([['m', day + 1 + 8 / 24, 1], ['n', day + 1 + 8 / 24, 0]]);
    expect(result.lateCount).toBe(1);
    expect(row(placeMissingHoursMarks(input, working)).bars.at(-1)).toBe(marks[1]);
    expect(row(placeMissingHoursMarks(input, (_, time) => time)).bars.at(-1)?.start).toBe(end);
  });

  it('leaves pending, backward and seiban lanes unchanged', () => {
    const m = bar('m', day, null, true);
    const a = bar('a', day);
    const seiban = layout([m, a]);
    seiban.groups[0]!.resource = null;
    const backward: GanttLayout = { ...layout([m, a]), mode: 'backward' };
    for (const input of [seiban, backward, layout([{ ...m, arrivalPending: true }, a]), layout([a])]) {
      expect(placeMissingHoursMarks(input, working)).toBe(input);
    }
  });

  it('turns the marks of a lane without orders into tags where they are', () => {
    const m = bar('m', day + 0.4, null, true), n = bar('n', day + 0.4, today, true);
    const marks = row(placeMissingHoursMarks(layout([m, test, n]), () => day + 3)).bars.filter(isMissingHoursMark);
    expect(marks.map(mark => [mark.item.itemId, mark.start])).toEqual([['m', day + 0.4], ['n', day + 0.4]]);
  });

  it('keeps the tag of a head that started before the first folded row', () => {
    const windows = [0, 1].map(i => ({ key: `${i}`, day, start: day + 0.5 + i, end: day + 1.5 + i, working: false, periods: [{ start: day + 0.5 + i, end: day + 1.5 + i }] }));
    const placed = row(placeMissingHoursMarks(layout([bar('m', day, today, true), { ...bar('a', day + 0.1, null), end: day + 0.6 }]), working));
    expect(foldSingleResourceRows(placed, windows, 500).map(r => r.bars.filter(isMissingHoursMark).map(mark => mark.start))).toEqual([[day + 0.5], []]);
  });

  it('matches a fresh schedule after reordering and restoring the lane', () => {
    const options: GanttLayoutOptions = { items: [item('a'), item('m', true), item('b')].map((entry, i) => ({ ...entry, alternateRank: i + 1 })),
      mode: 'forward', allocation: 'alternate', view: 'resource', resources: ['305'], seibanOrder: ['A'], dailyHoursByResource: {},
      now: new Date('2026-12-30T09:00:00+09:00'), today, scale: 2 };
    let state = planningBoardLayoutState(null, options);
    for (const next of [{ ...options, items: options.items.map((entry, i) => ({ ...entry, alternateRank: 3 - i })) }, options]) {
      state = planningBoardLayoutState(state, next);
      const result = placeMissingHoursMarks(state.layout, working);
      expect(row(result).bars.some(isMissingHoursMark)).toBe(true);
      expect(result).toEqual(placeMissingHoursMarks(buildPlanningBoardGanttLayout(next), working));
    }
  });

  it('keeps insertion slots identical with or without a leading tag', () => {
    const a = bar('a', day + 0.4, null);
    const slots = (input: GanttLayout) => planningBoardTestBarInsertionSlots({ groups: input.groups, resources: ['305'], dayWidth: 500, nowLeft: 0,
      barLocations: new Map(row(input).bars.map(entry => {
        const location = { bar: entry, rowKey: '305', start: day };
        return [entry.item.itemId, { first: location, last: location }];
      })) });
    expect(slots(placeMissingHoursMarks(layout([a, bar('m', day, today, true)]), working))).toEqual(slots(layout([a])));
  });

  it('clips a point to one window even within epsilon of the boundary', () => {
    const window = (start: number) => ({ key: 'w', day, start, end: start + 1, working: false, periods: [{ start, end: start + 1 }] });
    for (const start of [day + 0.999, day + 1 - 1e-10, day + 1, day + 1 + 1e-10]) {
      const input = layout([bar('m', day, today, true), bar('a', start, null)]);
      const mark = row(placeMissingHoursMarks(input, working)).bars[0]!;
      const clipped = [day, day + 1].flatMap(t => clipSingleResourceBar(mark, window(t), 500) ?? []);
      expect(clipped.map(entry => entry.start)).toEqual([start]);
    }
  });
});
