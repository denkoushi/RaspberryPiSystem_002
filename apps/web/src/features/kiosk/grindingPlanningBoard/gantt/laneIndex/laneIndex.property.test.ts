import { GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS } from '@raspi-system/shared-types';
import { act, render, renderHook } from '@testing-library/react';
import * as fc from 'fast-check';
import { createElement } from 'react';
import { expect, it, vi } from 'vitest';

import { DScheduleMinutesContext } from '../../../productionSchedule/DScheduleMinutesContext';
import { PlanningBoardNonconformitiesContext } from '../../planningBoardNonconformities';
import { group } from '../../planningBoardSeibanGroups';
import { firstLaterBar, forwardLaterQueue } from '../forwardLaterQueue';
import { alternatePartKey } from '../planningBoardAlternateOrder';
import { CHIP_LINE_HEIGHT, countForwardChipLines, layoutForwardRowChips } from '../planningBoardChipStrips';
import { attachDayGoal, resolveDayGoal } from '../planningBoardDayGoal';
import { planningBoardLayoutState } from '../planningBoardForwardChanges';
import { forwardDropInLane, machineDragLane } from '../planningBoardForwardDrop';
import { PlanningBoardForwardGanttRow } from '../PlanningBoardForwardGanttRow';
import { canReorderForwardBars, forwardQueueWindow } from '../planningBoardForwardQueue';
import { buildPlanningBoardGanttLayout, jstDay, nextWorkingStart, placeForward, planningBoardVisibleBars } from '../planningBoardGanttLayout';
import { laneBars, nextCountedLate, nextLayoutLate, planningBoardGanttReads, planningBoardLateCount, sameSchedule, scanGanttOrder, shiftGanttReads, visitNextLate, type GanttReads } from '../planningBoardGanttReads';
import { projectGanttLayout, sharePlanningBoardGanttLayout } from '../planningBoardGanttSharing';
import { planningBoardIndexedLayout } from '../planningBoardIndexedLayout';
import { planningBoardSendOutRows } from '../planningBoardLateStars';
import { placeMissingHoursMarks } from '../planningBoardMissingHoursMarks';
import { PlanningBoardNonconformityMarksProvider } from '../planningBoardNonconformityMarks';
import { buildSingleResourceWindows, foldSingleResourceRows } from '../planningBoardSingleResourceWindows';
import { planningBoardTestBarInsertionSlots } from '../planningBoardTestBarInsertion';
import { usePlanningBoardBarLocations } from '../usePlanningBoardBarLocations';
import { usePlanningBoardEnteredGantt } from '../usePlanningBoardEnteredGantt';
import { previewHeadShift } from '../usePlanningBoardHeadShift';
import { usePlanningBoardRemovedChipHeight } from '../usePlanningBoardRemovedChipHeight';
import { planningBoardSeibanStarts } from '../usePlanningBoardSeibanShelf';
import { sendOutBars } from '../usePlanningBoardSendOut';
import { usePlanningBoardDragPreview } from '../usePlanningBoardSharedDrag';
import { foldedDragLane, foldedLane, foldedSelections, mountedFoldedRows, useMachineRows, useRowSelections, useSharedFoldedRows } from '../useSharedFoldedRows';

import { workClock } from './clock';
import { counts, entries } from './tree';

import { buildLaneIndex } from './index';

import type { LaneIndex, Options } from './index';
import type { SeibanGroups } from '../../planningBoardSeibanGroups';
import type { GanttBar, GanttLayout } from '../planningBoardGanttLayout';
import type { GrindingPlanningBoardItem as Item, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

vi.setConfig({ testTimeout: 60_000 });

const now = new Date('2026-12-26T09:55:00+09:00');
const machines = ['021', '022', '305', '407'];
const testBar = (resourceCd: string, id = 'test'): GrindingPlanningBoardTestBar => ({
  itemId: id, kind: 'test', resourceCd, alternateRank: 3, itemRevision: '1', version: 1, sequence: 1,
  name: 'test', partName: null, minutes: 23, completedAt: null, isCompleted: false, deletedAt: null
});

const row = (i: number, machine = '021'): Item => ({
  itemId: 'i' + i, kind: 'row', itemRevision: '1', version: 1, sourceRowId: 's' + i,
  fseiban: 'A', fhincd: 'P' + i, productNo: 'N', processOrder: '10', machineName: null, fhinmei: null,
  originalResourceCd: machine, effectiveResourceCd: null, originalDueDate: '2026-12-27', effectiveDueDate: null,
  originalRank: null, alternateRank: i + 1, plannedQuantity: 1, requiredMinutes: 30, requiredMinutesKnown: true,
  originalRequiredMinutes: null, ownRequiredMinutes: null, requiredMinutesSource: 'original', lslhSurface: false,
  isCompleted: false, progress: { completed: 0, total: 1, quantityKnown: true }
});
const piece = (i: number, machine = '021'): Item => ({
  ...row(i, machine), kind: 'piece', parentItemId: 'lot' + i, pieceId: 'u' + i, piecePosition: i + 1,
  unitRequiredMinutes: 31, ops: [{ opNo: 1, minutes: 10 }, { opNo: 2, minutes: 21 }], completedOpNos: [1]
});
const board = (items: Item[]): Options => ({
  items, resources: machines, seibanOrder: ['A', 'B', 'C'], allocation: 'alternate', view: 'resource', mode: 'forward',
  now, today: '2026-12-26', scale: 1, dailyHoursByResource: { '021': 8, '022': 10, '305': 24 }
});

function create(options: Options, previous?: { index: LaneIndex; groups: SeibanGroups }) {
  const groups = group([...options.items], previous?.groups);
  const index = previous ? previous.index.update(options, groups) : buildLaneIndex(options, groups);
  return { options, groups, index };
}

function check({ options, index }: ReturnType<typeof create>, n = 0) {
  const placed: GanttBar[] = [];
  const layout = buildPlanningBoardGanttLayout(options, capture => placed.push(...capture.scheduled.values()));
  const start = jstDay(options.now!);
  function first(key: string) {
    const starts = placed.flatMap(bar => bar.item.kind !== 'test' && bar.item.fseiban === key ? [bar.start!] : []);
    expect(index.firstStart(key).start).toBe(starts.length ? Math.min(...starts) : undefined);
  }
  for (const { key, rows } of layout.groups) {
    const lane = placed.filter(bar => bar.resource === key);
    const expected = lane.map(({ alternateIndex: _alternate, ...bar }, position) => ({ ...bar, position }));
    expect(index.size(key)).toBe(expected.length);
    const i = n % Math.max(1, expected.length);
    const from = n % 2 && lane[i] ? lane[i]!.start! : start + n % 8 / 4;
    const to = from + 0.375;
    const screen = () => expect(index.window(key, from, to).bars).toStrictEqual(expected.filter(bar =>
      bar.start! < to && (bar.end! > from || bar.start! >= from)));
    const tail = () => expect(index.slice(key, Math.max(0, expected.length - 1), 1).bars).toStrictEqual(expected.slice(-1));
    if (n % 2) tail();
    screen();
    tail();
    const item = lane[i]?.item;
    if (item && item.kind !== 'test') first(item.fseiban);
    expect(index.slice(key, 0, 1).bars).toStrictEqual(expected.slice(0, 1));
    screen();
    expect(index.slice(key, i, 3).bars).toStrictEqual(expected.slice(i, i + 3));
    const actual = index.slice(key, 0, expected.length + 1).bars;
    expect(actual).toStrictEqual(expected);
    expect(actual.map(bar => bar.item.itemId).sort()).toEqual(rows[0]!.bars.map(bar => bar.item.itemId).sort());
    if (lane[i]) expect(index.position(key, lane[i]!.item.itemId).position).toBe(i);
  }
  for (const key of [...options.seibanOrder, 'missing']) first(key);
}

function seeded(seed: number, category: Options['category'], count: number): Options {
  const pick = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
  const resources = (category === 'grinding' ? [...machines].reverse() : machines).slice(0, count);
  const items = Array.from({ length: 18 + pick(16) }, (_, i): Item => {
    const machine = resources[pick(count)]!;
    const unit = machine.startsWith('02') && !!pick(4);
    const part = 'P' + pick(4), processOrder = String(10 + pick(3));
    const known = !!pick(6);
    return {
      ...(unit ? piece(i, machine) : row(i, machine)), fhincd: part, fseiban: pick(3) ? 'A' : 'B', processOrder,
      alternateRank: pick(5) ? pick(20) : null, orderPinned: !pick(7), entered: !pick(7), arrived: !!pick(4),
      requiredMinutesKnown: known, requiredMinutes: known ? pick(2) ? 1 + pick(600) : pick(3000) + 0.125 : null,
      ...(unit ? { parentItemId: part + processOrder, unitRequiredMinutes: 1 + pick(90) } : {}),
      ...(!pick(11) ? { mountedResourceCd: machine, countingStartedAt: '2026-12-26T09:33:00+09:00' } : {})
    };
  });
  const keys = resources.flatMap(cd => ['P0', 'P1'].map(part => JSON.stringify(['A', part, 'N', cd])));
  const alternatePartKeys = pick(2) ? keys : [];
  const options: Options = {
    ...board(items), resources, category, alternatePartKeys, arrivalFilterEnabled: !!pick(2),
    testBars: pick(2) ? resources.map(cd => testBar(cd, 'test' + cd)) : [],
    runsThroughBreaks: new Set([resources[pick(count)]!]),
    resourceMinutes: { ownSourceResourceCds: resources, values: resources.map(resourceCd =>
      ({ resourceCd, fhincd: 'P0', perUnitMinutes: 10, setupMinutes: 25 })) }
  };
  if (category === 'all') {
    options.resourceCategories = { '021': 'cutting', '022': 'cutting', '305': 'grinding', '407': 'grinding' };
    options.processStates = {
      cutting: { registeredFseibans: ['A', 'B', 'C'], uncheckedFseibans: [], alternatePartKeys },
      grinding: { registeredFseibans: ['B', 'A', 'C'], uncheckedFseibans: ['B'], alternatePartKeys: [] }
    };
  }
  return options;
}

function modify(options: Options, action: number, n: number): Options {
  const { items, resources, alternatePartKeys: keys = [], testBars = [] } = options;
  const i = n % items.length, item = items[i]!;
  const resource = item.effectiveResourceCd ?? item.originalResourceCd!;
  const next = resources[(resources.indexOf(resource) + 1) % resources.length]!;
  const change = (patch: Partial<Item>) => ({ ...options, items: items.map(value => value === item ? { ...value, ...patch } : value) });
  const key = alternatePartKey(item, resource);
  switch (action) {
    case 0: return change({ isCompleted: !item.isCompleted });
    case 1: return change({ alternateRank: n % 23 - 2 });
    case 2: return change({ effectiveResourceCd: next, alternateRank: n % 7 });
    case 3: return change({ orderPinned: !item.orderPinned });
    case 4: return change({ effectiveDueDate: n % 2 ? '2026-12-20' : '2027-01-01' });
    case 5: return change({ arrived: !item.arrived });
    case 6: return change({ entered: !item.entered });
    case 7: return change({ mountedResourceCd: resource, countingStartedAt: options.now!.toISOString() });
    case 8: return change({ mountedResourceCd: null, countingStartedAt: null });
    case 9: return { ...options, items: [...items].reverse().map(value => ({ ...value })) };
    case 10: return { ...options, alternatePartKeys: keys.includes(key) ? keys.filter(k => k !== key) : [key, ...keys] };
    case 11: return { ...options, alternateRows: { B: [...keys].reverse() } };
    case 12: return { ...options, arrivalFilterEnabled: !options.arrivalFilterEnabled };
    case 13: return { ...options, seibanOrder: [...options.seibanOrder].reverse() };
    case 14: return { ...options, activeFseibans: options.activeFseibans ? undefined : new Set(['A', 'C']) };
    case 15: return { ...options, testBars: [...testBars.filter(bar => bar.itemId !== 'test'), testBar(resource)] };
    case 16: return { ...options, testBars: testBars.map(bar => ({ ...bar, minutes: 17, alternateRank: n % 20 })) };
    case 17: return { ...options, testBars: testBars.slice(1) };
    case 18: return { ...options, now: new Date(options.now!.getTime() + [30000, 1200000, 86400000][n % 3]!) };
    case 19: return { ...options, items: [...items.filter(value => value.fseiban !== 'C'), { ...piece(90, next), fseiban: 'C' }] };
    case 20: return { ...options, items: items.filter(value => value.fseiban !== 'C') };
    case 21: return { ...options, runsThroughBreaks: new Set([next]), dailyHoursByResource: { ...options.dailyHoursByResource, [resource]: 24 } };
    case 22: return { ...options, resourceMinutes: { ownSourceResourceCds: [resource],
      values: [{ resourceCd: resource, fhincd: item.fhincd, setupMinutes: n % 60, perUnitMinutes: 10 }] } };
    case 23: return change({ requiredMinutes: n % 2000 + 0.25, unitRequiredMinutes: n % 300 + 1, setupMinutes: n % 10 });
    case 24: return { ...options, items: [...items.slice(2), { ...row(75, resource), itemId: 'replacement-' + items[0]!.itemId }] };
    case 25: return change({ specialDue: { kind: 'today', expiresAt: '2026-12-28' } });
    case 29: {
      const unit = piece(100, resource);
      const halves = [1, 2].map(opNo => ({ ...unit, itemId: 'pieceops:random' + opNo,
        opRange: { fromOpNo: opNo, toOpNo: opNo }, effectiveResourceCd: opNo === 1 ? resource : next }));
      return { ...options, items: [...items.filter(value => value.pieceId !== unit.pieceId), ...halves] };
    }
    case 30: return { ...options, items: [...items.filter(value => value.pieceId !== 'u100'), piece(100, resource)] };
    default: return options.processStates ? { ...options, processStates: { ...options.processStates,
      cutting: { ...options.processStates.cutting, uncheckedFseibans: ['A'] } } } : change({ orderPinned: false });
  }
}

it.each(['cutting', 'grinding', 'all'] as const)('matches all placements after successive edits in %s', category => {
  fc.assert(fc.property(fc.integer(), fc.constantFrom(1, 2, 4),
    fc.array(fc.nat(100000), { minLength: 32, maxLength: 32 }), (seed, count, edits) => {
      let state = create(seeded(seed, category, count));
      check(state);
      const history = [state];
      for (const [step, n] of edits.entries()) {
        const previous = state;
        const action = seed % 2 ? n % 31 : (step + (seed >>> 0)) % 31;
        if (action === 27) state = history[n % history.length]!;
        else state = create(action === 28 ? history[n % history.length]!.options : modify(state.options, action, n), state);
        check(state, n);
        history.push(previous);
      }
    }), { seed: 476, numRuns: 14 });
});

it('keeps hidden counting heads ahead of alternation and follows split flags through merge and undo', () => {
  const hidden = { ...piece(0), arrived: false, entered: true, mountedResourceCd: '021', countingStartedAt: now.toISOString() };
  const mounted = { ...piece(1), entered: true, mountedResourceCd: '021', countingStartedAt: now.toISOString() };
  const unit = piece(3);
  const keys = [alternatePartKey(unit, '021'), alternatePartKey(piece(2), '021')];
  const options = { ...board([hidden, mounted, piece(2), unit, piece(4)]), alternatePartKeys: keys, arrivalFilterEnabled: true };
  const initial = create(options);
  check(initial);
  expect(initial.index.slice('021', 0, 1).bars[0]!.mountedHead).toBeUndefined();
  const halves = [1, 2].map(opNo => ({ ...unit, itemId: 'pieceops:' + opNo, opRange: { fromOpNo: opNo, toOpNo: opNo },
    setupMinutes: 11, effectiveResourceCd: opNo === 2 ? '022' : '021' }));
  let state = create({ ...options, items: [mounted, piece(2), ...halves, piece(4)] }, initial);
  check(state);
  expect(state.index.slice('021', 0, 1).bars[0]!.mountedHeadMinutes).toBe(31);
  for (const ms of [30000, 1200000, 86400000]) {
    state = create({ ...state.options, now: new Date(now.getTime() + ms) }, state);
    expect(state.index.stats.rebuilt).toBe(0);
    check(state);
  }
  check(create(options, state));
  check(initial);
});

it('fills waiting gaps only before the next test slot and reads a single upstream signal', () => {
  const first = { ...row(0), requiredMinutes: 180 };
  const successor = { ...row(1, '022'), processOrder: '20', fhincd: first.fhincd };
  const trailing = Array.from({ length: 30 }, (_, i) => {
    const source = row(i + 10);
    return [source, { ...source, itemId: 'next' + i, processOrder: '20', effectiveResourceCd: '022' }];
  });
  const state = create({ ...board([first, successor, row(2, '022'), row(3, '022'), ...trailing.flat()]),
    testBars: [{ ...testBar('022'), alternateRank: 3.5 }] });
  const fill = state.index.slice('022', 0, 1);
  expect(fill.bars[0]!.item.itemId).toBe('i2');
  expect(fill.stats.dependencies).toBeLessThan(5);
  expect(fill.stats.candidates).toBeGreaterThan(0);
  check(state);
});

it('isolates a stalled component and escapes reversed processes on a single machine', () => {
  const a = { ...row(0), processOrder: '20' }, b = { ...row(1, '022'), processOrder: '20' };
  const beforeA = { ...row(2, '022'), fhincd: a.fhincd }, beforeB = { ...row(3), fhincd: b.fhincd };
  const state = create(board([a, b, beforeA, beforeB, row(4, '305')]));
  check(state);
  const reversed = create(board([a, { ...beforeA, effectiveResourceCd: '021' }]));
  check(reversed);
  expect(reversed.index.slice('021', 0, 2).bars[0]!.item.itemId).toBe(beforeA.itemId);
});

it('escapes three stalled lanes in stored order even with an earlier downstream escape', () => {
  const a = { ...row(1), processOrder: '20' };
  const b = { ...row(2, '022'), processOrder: '20' };
  const c = { ...row(3, '305'), processOrder: '20' };
  const downstream = { ...row(0, '407'), fhincd: a.fhincd, processOrder: '30' };
  const cycle = [a, b, c, { ...row(4, '022'), fhincd: a.fhincd },
    { ...row(5, '305'), fhincd: b.fhincd }, { ...row(6), fhincd: c.fhincd }];
  for (const extra of [[], [downstream, row(7, '407')]]) {
    const state = create(board([...cycle, ...extra]));
    const first = state.index.slice('305', 0, 1);
    expect(first.bars[0]!.item.itemId).toBe('i5');
    expect(state.index.slice('021', 0, 1).bars[0]!.item.itemId).toBe('i6');
    if (extra.length) expect(state.index.slice('407', 0, 1).bars[0]!.item.itemId).toBe('i7');
    check(state);
  }
});

it('rejects unsupported layout modes at construction', () => {
  const options = board([]);
  for (const patch of [{ mode: 'backward' }, { allocation: 'original' }, { view: 'seiban' }, { laneOrder: {} }] as const) {
    expect(() => buildLaneIndex({ ...options, ...patch }, new Map())).toThrow(RangeError);
  }
});

it('composes long and fractional durations with the exact working clock', () => {
  fc.assert(fc.property(fc.constantFrom(8, 10, 24), fc.boolean(), fc.integer({ min: 0, max: 86399999 }),
    fc.array(fc.integer({ min: 0, max: 50000 }), { minLength: 2, maxLength: 30 }), (hours, pauses, offset, values) => {
      const clock = workClock(hours, pauses);
      const start = nextWorkingStart(20700 + offset / 86400000, hours, pauses);
      const durations = values.map(n => n / 10);
      const jumps = durations.map(minutes => clock.single(minutes));
      if (jumps.some(jump => !jump)) return;
      const jump = jumps.reduce((left, right) => clock.compose(left!, right!))!;
      const expected = durations.reduce((at, minutes) =>
        nextWorkingStart(placeForward(at, minutes, hours, pauses).end, hours, pauses), start);
      expect(clock.advance(start, jump)).toBe(expected);
    }), { seed: 348, numRuns: 500 });
});

it('only steps over the half-tick tie sequentially', () => {
  const durations = [3000, 12.75, (2 ** 34 + 0.5) * 1440 / 2 ** 38, 5.5, 20];
  const state = create(board(durations.map((requiredMinutes, i) => ({ ...row(i), requiredMinutes }))));
  // The first pass steps over every row. A later start can jump all but the tie.
  state.index.slice('021', 4, 1);
  const later = create({ ...state.options, now: new Date(now.getTime() + 30000) }, state);
  expect(later.index.slice('021', 4, 1).stats.sequential).toBe(1);
  check(state);
});

it.each([
  ['breaks and the end of a shift', '021', false, [90, 150, 30, 0, 135, 105, 0, 510, 15, 0]],
  ['no breaks', '021', true, [90, 150, 30, 0, 135, 105, 0, 510, 15, 0]],
  ['the end of a due day around the clock', '305', false, [720, 0, 720, 1440, 0, 30, 0, 690, 1440, 0]]
] as const)('counts late bars as drawn at %s', (_name, resource, runsThrough, minutes) => {
  const items = Array.from({ length: 120 }, (_, i) => ({ ...row(i, resource), requiredMinutes: minutes[i % minutes.length]!,
    originalDueDate: `2026-12-${26 + Math.floor(i / 24)}` }));
  const counts = new Set<number>();
  for (let quarter = 0; quarter < 96; quarter++) {
    const { index } = create({ ...board(items), now: new Date(now.getTime() + quarter * 900000),
      runsThroughBreaks: new Set(runsThrough ? [resource] : []) });
    const { count } = index.lateCount(resource);
    expect(count).toBe(index.slice(resource, 0, items.length).bars.filter(bar => bar.tone === 'late').length);
    counts.add(count);
  }
  expect(counts.size).toBeGreaterThan(1);
});

function measure(length: number, alternate: boolean) {
  const items = Array.from({ length }, (_, i): Item => ({
    ...piece(i), fseiban: 'S' + i, unitRequiredMinutes: 15, orderPinned: alternate && i % 17 === 0
  }));
  const second = row(length, '022');
  const options: Options = {
    ...board([...items, second]), dailyHoursByResource: { '021': 24, '022': 10 },
    alternatePartKeys: alternate ? [1, 2, 3, 4].map(i => alternatePartKey(items[length - i]!, '021')) : []
  };
  let state = create(options);
  const samples: number[][] = [];
  function move(i: number, patch: Partial<Item>, sample = true) {
    const before = state.options.items[i]!;
    const rows = state.options.items.slice();
    rows[i] = { ...before, ...patch };
    const groups = new Map(state.groups);
    groups.set(before.fseiban, [rows[i]!]);
    const options = { ...state.options, items: rows };
    state = { options, groups, index: state.index.update(options, groups) };
    if (sample) record();
  }
  function record() {
    const { index } = state;
    const from = jstDay(state.options.now!) + (length / 2 + 0.5) / 96;
    const screen = index.window('021', from, from + 0.25);
    const tail = index.slice('021', index.size('021') - 1, 1);
    expect(screen.bars).toHaveLength(25);
    expect(tail.bars).toHaveLength(1);
    const costs = [index.stats, screen.stats, tail.stats];
    for (const cost of costs) {
      expect(cost).toMatchObject({ dependencies: 0, candidates: 0 });
      // Only a row that was just put in has no record to jump from.
      expect(cost.sequential).toBeLessThanOrEqual(2);
    }
    samples.push([index.stats.nodes, index.stats.rebuilt, index.stats.stops, screen.stats.nodes, screen.stats.stops,
      screen.bars.length, tail.stats.nodes, tail.stats.stops]);
  }
  // The first read and the operation after it warm the index.
  state.index.window('021', jstDay(now) + (length / 2 + 0.5) / 96, jstDay(now) + (length / 2 + 0.5) / 96 + 0.25);
  state.index.slice('021', length - 1, 1);
  move(20, { effectiveResourceCd: '022' }, false);
  state.index.window('021', jstDay(now) + (length / 2 + 0.5) / 96, jstDay(now) + (length / 2 + 0.5) / 96 + 0.25);
  state.index.slice('021', state.index.size('021') - 1, 1);
  move(40, { alternateRank: 100.5 });
  move(80, { alternateRank: -1 });
  move(120, { effectiveResourceCd: '022' });
  move(160, { isCompleted: true });
  const tick = { ...state.options, now: new Date(now.getTime() + 30000) };
  state = { ...state, options: tick, index: state.index.update(tick, state.groups) };
  record();
  expect(state.index.stats.nodes).toBe(0);
  for (let i = 0; i < 500; i++) {
    const index = (i * 137 + 200) % (length - 8);
    move(index, { alternateRank: -i - 2 }, false);
  }
  // The read after the unread moves steps over their new rows once.
  state.index.window('021', jstDay(now) + (length / 2 + 0.5) / 96, jstDay(now) + (length / 2 + 0.5) / 96 + 0.25);
  state.index.slice('021', state.index.size('021') - 1, 1);
  move(170, { alternateRank: -1000 });
  const last = state.index.slice('021', state.index.size('021') - 1, 1).bars[0]!;
  const pos = state.index.position('021', last.item.itemId);
  expect(pos.position).toBe(state.index.size('021') - 1);
  samples.push([pos.stats.nodes, state.index.firstStart(last.item.kind === 'test' ? '' : last.item.fseiban).stats.nodes]);
  return samples;
}

it.each([false, true])('bounds edits and reads after 500 moves (alternation and pins %s)', alternate => {
  const small = measure(2000, alternate);
  const large = measure(8000, alternate);
  large.forEach((sample, i) => sample.forEach((value, j) => {
    const baseline = small[i]![j]!;
    if (baseline === 0) expect(value).toBe(0);
    else expect(value).toBeLessThan(2 * baseline);
  }));
});

function waitingBoard(length: number) {
  const items = Array.from({ length }, (_, i) => {
    const source = { ...row(i), fseiban: 'S' + i, requiredMinutes: 61 + i % 13 };
    return [source, { ...source, itemId: 'next' + i, processOrder: '20', effectiveResourceCd: '022',
      requiredMinutes: 15 + i % 7 }];
  }).flat();
  return board(items);
}

function waitingCosts(length: number) {
  const initial = create(waitingBoard(length));
  const items = initial.options.items.slice();
  items[81] = { ...items[81]!, alternateRank: 70.5 };
  const from = jstDay(now);
  // The first read and the operation after it warm the index.
  initial.index.slice('022', 0, length);
  const warmed = initial.options.items.slice();
  warmed[41] = { ...warmed[41]!, alternateRank: 30.5 };
  const before = create({ ...initial.options, items: warmed }, initial);
  before.index.slice('022', 0, length);
  items[41] = warmed[41]!;
  const { index } = create({ ...initial.options, items }, before);
  const screen = index.window('022', from, from + 2);
  expect(screen.bars.length).toBeGreaterThan(0);
  expect(screen.stats.candidates).toBeGreaterThan(0);
  // An edit builds no summaries. Reads make them.
  expect(index.stats.stops).toBe(0);
  let nodes = screen.stats.nodes, stops = screen.stats.stops;
  for (let offset = screen.bars.length; offset < length; offset += 100) {
    const page = index.slice('022', offset, 100);
    expect(page.bars).toHaveLength(Math.min(100, length - offset));
    nodes += page.stats.nodes;
    stops += page.stats.stops;
  }
  const tail = index.slice('022', length - 1, 1);
  const first = index.firstStart('S' + (length - 1));
  const again = index.window('022', from, from + 2);
  expect(again.bars).toStrictEqual(screen.bars);
  expect(first.start).toBeDefined();
  for (const read of [tail, first, again]) expect(read.stats).toMatchObject({ dependencies: 0, candidates: 0 });
  return {
    local: [index.stats.nodes, index.stats.rebuilt, index.stats.stops, screen.stats.nodes, screen.stats.stops,
      screen.stats.dependencies, screen.stats.candidates, screen.bars.length, tail.stats.nodes, first.stats.nodes],
    full: [nodes, stops]
  };
}

it('bounds a waiting lane edit, two-day window and traversal through the tail', () => {
  const small = waitingCosts(2000), large = waitingCosts(8000);
  for (const key of ['local', 'full'] as const) {
    large[key].forEach((value, i) => {
      const baseline = small[key][i]!;
      if (!baseline) expect(value).toBe(0);
      else expect(value).toBeLessThan((key === 'local' ? 2 : 5) * baseline);
    });
  }
});

it('walks an upstream shared by two waiting lanes only once', () => {
  const options = waitingBoard(400);
  const items = options.items.map((item, i) => i % 4 === 3 ? { ...item, effectiveResourceCd: '305' } : item);
  const { index } = create({ ...options, items });
  const read = (key: string) => index.slice(key, 0, index.size(key)).stats.dependencies;
  const first = read('022');
  expect(first).toBeGreaterThan(399);
  expect(read('305')).toBeLessThan(first / 2);
});

it('rebuilds replaced lanes and ids within twice the node count of a fresh index', () => {
  const initial = create(waitingBoard(2000));
  const options = { ...initial.options, items: initial.options.items.map(item => ({ ...item })) };
  const replaced = create(options, initial);
  expect(replaced.index.stats.nodes).toBeLessThanOrEqual(initial.index.stats.nodes * 2);
  const first = replaced.index.slice('021', 0, 1).bars[0]!;
  expect(first.item).toBe(options.items[0]);
  expect(initial.index.slice('021', 0, 1).bars[0]!.item).toBe(initial.options.items[0]);
  const small = create(waitingBoard(24));
  const items = small.options.items.map(item => ({ ...item }));
  items[3]!.alternateRank = 0;
  items[12]!.effectiveResourceCd = '305';
  check(create({ ...small.options, items }, small));
});

it.each([1, 2, 4])('matches full rows, heights, selection, continuations, links and drop targets at scale %i', scale => {
  fc.assert(fc.property(fc.nat(), fc.integer({ min: 200, max: 1350 }), (seed, width) => {
    const options = seeded(seed, 'cutting', 2);
    const pauses = (key: string) => !options.runsThroughBreaks?.has(key);
    const hours = (key: string) => options.dailyHoursByResource[key] ?? 8;
    const layout = placeMissingHoursMarks(buildPlanningBoardGanttLayout(options), (key, time) => nextWorkingStart(time, hours(key), pauses(key)));
    const reads = planningBoardGanttReads(layout)!;
    const group = layout.groups[seed % 2]!, resource = group.resource!, source = group.rows[0]!;
    const start = nextWorkingStart(layout.now!, hours(resource), pauses(resource));
    const windows = buildSingleResourceWindows(start, start + 12, scale, hours(resource), pauses(resource));
    const dayWidth = width / (scale === 1 ? 0.25 : scale);
    const expected = foldSingleResourceRows(source, windows, dayWidth);
    const lane = foldedLane(reads, resource, windows, dayWidth);
    const chipsByPart = new Map(source.bars.map(bar => [bar.partKey, [{ resourceCd: resource, rowId: 'r', isCompleted: false }]]));
    const placementByPart = new Map();
    const linkBars = source.bars.filter((_, i) => i % 4 === 0);
    const selected = new Set([...linkBars.map(bar => bar.item.itemId), 'absent']);
    const hook = renderHook(() => {
      const foldedRows = useSharedFoldedRows(group.rows, windows, [], dayWidth, lane);
      const groups = [{ ...group, rows: [...foldedRows.values()].map(entry => entry.members) }];
      const common = { groups, foldedRows, layoutStart: start, dayWidth };
      const { lines } = usePlanningBoardRemovedChipHeight({ ...common, forward: true, chipsByPart, placementByPart, shelfShown: false });
      const links = usePlanningBoardBarLocations({ ...common, lane, linkBars, needAllLocations: false, pieceLinks: true });
      return { foldedRows, lines, ...links };
    });
    const { foldedRows, lines, barRows, barLocations, firstLocation } = hook.result.current;
    const keys = foldedSelections(lane, selected);
    const nearby = new Set([expected[seed % expected.length]!.key]);
    const ids = new Set(expected.filter(row => nearby.has(row.key)).flatMap(row => row.bars.map(bar => bar.item.itemId)));
    expect(mountedFoldedRows(foldedRows, nearby, lane)).toEqual(new Set([...nearby,
      ...expected.filter(row => row.bars.some(bar => ids.has(bar.item.itemId))).map(row => row.key)]));
    const drag = [...foldedRows.values()].map(entry => foldedDragLane(resource, entry));
    const old = expected.map(row => row.bars.filter(bar => bar.item.kind === 'test' || !bar.item.standardHoursMissing));
    const moving = new Set(selected);
    const from = source.bars[0];
    const firstRows = new Map<string, string>();
    const arrivals = new Set<string>();
    for (const [i, row] of expected.entries()) {
      const entry = foldedRows.get(row.key)!;
      expect(entry.row).toEqual(row);
      expect(lines.get(entry.members)).toBe(layoutForwardRowChips(row.bars, chipsByPart, placementByPart, windows[i]!.start, dayWidth).lines);
      expect(keys.get(row.key) ?? new Set()).toEqual(new Set(row.bars.map(b => b.item.itemId).filter(id => selected.has(id))));
      for (const { item } of row.bars) if (!firstRows.has(item.itemId)) {
        firstRows.set(item.itemId, row.key);
        arrivals.add(row.key);
      }
      expect(drag[i]!.bars).toEqual(old[i]);
      if (!from) continue;
      const eligible = (bar: GanttBar) => bar !== from && bar.item.itemId !== from.item.itemId && !moving.has(bar.item.itemId);
      const drop = forwardDropInLane(0, from, drag[i]!, drag, start, dayWidth, moving);
      if (old[i]!.some(eligible)) {
        const lanes = old.map((bars, j) => ({ ...drag[j]!, bars }));
        expect(drop).toEqual(forwardDropInLane(0, from, lanes[i]!, lanes, start, dayWidth, moving));
      } else {
        const next = old.slice(i + 1).flat().find(eligible);
        const target = next ?? old.slice(0, i).flat().filter(eligible).at(-1);
        expect(drop).toEqual(target && canReorderForwardBars(from, target) ? { rowKey: row.key, resource, bar: target,
          placement: next ? 'before' : 'after', left: 0, otherRow: true } : null);
      }
    }
    expect([...new Set([...barLocations.values()].map(value => value.first.rowKey))]).toEqual([...arrivals]);
    for (const bar of source.bars) {
      const id = bar.item.itemId;
      const locations = expected.flatMap((row, i) => row.bars.filter(b => b.item.itemId === id)
        .map(b => ({ rowKey: row.key, start: windows[i]!.start, bar: b })));
      expect(barRows.get(id)).toBe(firstRows.get(id));
      expect(firstLocation(id)).toEqual(locations[0]);
      if (locations.length && (bar.item.kind === 'piece' || selected.has(id))) {
        expect(barLocations.get(id)).toEqual({ first: locations[0], last: locations.at(-1) });
      }
    }
    hook.unmount();
  }), { seed: 20261231, numRuns: 30 });
});

it('matches full machine rows, tags, stars, triangles, chip heights, selections, locations, drops and later queues', () => {
  fc.assert(fc.property(fc.nat(), fc.integer({ min: 40, max: 1200 }), (seed, dayWidth) => {
    const first = { ...row(100, '305'), requiredMinutes: 3000, lslhSurface: true };
    const missing = (i: number) => ({ ...row(i, '407'), requiredMinutesKnown: false, requiredMinutes: null,
      standardHoursMissing: true, lslhSurface: true });
    const options = board([...seeded(seed, 'cutting', 2).items, first,
      { ...row(101, '407'), fhincd: first.fhincd, processOrder: '20', lslhSurface: true },
      row(102, '407'), missing(103), missing(104), { ...row(105, '305'), requiredMinutesKnown: false, requiredMinutes: null }]);
    const layout = placeMissingHoursMarks(buildPlanningBoardGanttLayout(options),
      (key, time) => nextWorkingStart(time, options.dailyHoursByResource[key] ?? 8, true));
    const start = layout.start;
    const filler = layout.groups.find(group => group.resource === '407')!.rows[0]!;
    const early = filler.bars.find(bar => bar.item.itemId === 'i102')!;
    const later = filler.bars.find(bar => bar.item.itemId === 'i101')!;
    expect(early.start!).toBeLessThan(later.start!);
    filler.bars = [...filler.bars.filter(bar => bar !== early), early];
    expect(filler.bars.slice(-3, -1).map(bar => bar.item.itemId)).toEqual(['i103', 'i104']);
    for (const group of layout.groups) group.rows[0]!.key = 'row-' + group.resource;
    const reads = planningBoardGanttReads(layout)!;
    const all = layout.groups.flatMap(group => group.rows[0]!.bars);
    const chipsByPart = new Map(all.map(bar => [bar.partKey, [{ resourceCd: bar.resource, rowId: 'r', isCompleted: false }]]));
    const placementByPart = new Map();
    const linkBars = all.filter((_, i) => i % 3 === 0);
    const selected = new Set([...linkBars.map(bar => bar.item.itemId), 'absent', 'i101']);
    const hook = renderHook(() => {
      const machines = useMachineRows(layout.groups, reads)!;
      const common = { groups: machines.groups, foldedRows: new Map(), layoutStart: start, dayWidth };
      const heights = usePlanningBoardRemovedChipHeight({ ...common, forward: true, chipsByPart, placementByPart, shelfShown: true });
      const locations = (pieceLinks: boolean) => ({ ...common, machines, linkBars, needAllLocations: false, pieceLinks });
      return { machines, heights, selections: useRowSelections(machines.groups, selected, undefined, machines),
        links: usePlanningBoardBarLocations(locations(false)), pieces: usePlanningBoardBarLocations(locations(true)),
        dragStore: usePlanningBoardDragPreview().store };
    });
    const { machines, heights, selections, links, pieces, dragStore } = hook.result.current;
    const dates = new Map([['A', { fseiban: 'A', outsourceMarks: [], memo: null,
      surfaceSendOutDates: [{ date: '2026-12-25', note: null }, { date: '2026-12-26', note: null }] }]]);
    const nc = { id: 'n', discoveredOn: null, originDepartmentName: null, remarks: null, nonconformityContent: null,
      dispositionContent: null, correctiveContent1: null, correctiveContent2: null, partName: null, machineName: null };
    const marks = new Map(['P0', 'P100', 'P103'].map(key => [key, [nc]] as const));
    const pixel = (time: number) => (time - start) * dayWidth;
    let total = 0;
    for (const group of layout.groups) {
      const resource = group.resource!, source = group.rows[0]!, machine = machines.lanes.get(resource)!;
      expect(machine.row).toEqual(source);
      const bars = source.bars, selectedItemIds = new Set(bars.map(b => b.item.itemId).filter(id => selected.has(id)));
      expect(selections.get(source.key) ?? new Set()).toEqual(selectedItemIds);
      const lines = layoutForwardRowChips(bars, chipsByPart, placementByPart, start, dayWidth).lines;
      if (!heights.showResourceChips) expect(heights.lines.get(machine.row)).toBe(lines);
      total += lines;
      for (const bar of bars) {
        const id = bar.item.itemId, first = { rowKey: source.key, start, bar };
        for (const result of [links, pieces]) {
          expect(result.barRows.get(id)).toBe(source.key);
          expect(result.firstLocation(id)).toEqual(first);
          if (linkBars.includes(bar)) expect(result.barLocations.get(id)).toEqual({ first, last: first });
        }
      }
      const drag = machineDragLane(machine);
      const old = { resource, bars: bars.filter(bar => bar.item.kind === 'test' || !bar.item.standardHoursMissing) };
      const moving = seed % 2 ? new Set([early.item.itemId, ...selectedItemIds]) : undefined;
      const edge = bars[seed % bars.length];
      for (const time of [start, early.end!, later.start!, edge?.start ?? start, edge?.end ?? start, start + 100]) {
        expect(firstLaterBar(drag, time)).toEqual(forwardLaterQueue(old.bars, time).bars[0]);
        for (const mode of [undefined, 'only', 'all'] as const) for (const x of [pixel(time), Infinity]) {
          expect(forwardDropInLane(x, early, drag, [drag], start, dayWidth, moving, mode))
            .toEqual(forwardDropInLane(x, early, old, [old], start, dayWidth, moving, mode));
        }
      }
      const long = all.find(bar => bar.item.itemId === 'i100')!;
      for (const left of [pixel(early.end!), pixel(later.start!) - 70, pixel(long.start!) + 1, pixel(edge?.start ?? start)]) {
        const window = { left, right: left + 70 };
        const connectors = source.connectors.filter(c => pixel(c.start) <= window.right && pixel(c.end) >= window.left);
        const draw = (indexed: boolean) => {
          const child = createElement(PlanningBoardForwardGanttRow, {
            row: indexed ? machine.row : { ...source, connectors }, machine: indexed ? machine : undefined, window,
            showResourceChips: true, chipsByPart, placementByPart, start, end: layout.end, now: layout.now!, dayWidth,
            width: pixel(layout.end), scale: 1, hours: options.dailyHoursByResource[resource] ?? 8,
            onShowQueue: vi.fn(), onLeaveQueue: vi.fn(), onCloseQueue: vi.fn(), selectedItemIds, disabled: false,
            dragDisabled: false, resourceView: true, onToggleItem: vi.fn(), lanes: { current: [] }, draggedItemId: edge?.item.itemId ?? null,
            dragStore, selectionPreview: null, laneResource: resource, onDragPreview: vi.fn(), focusedPartKey: null,
            chainPositions: new Map(), pieceRanges: new Map(), onFocusChain: vi.fn()
          });
          const provider = { groups: indexed ? machines.groups : layout.groups, machines: indexed ? machines : undefined, children: child };
          const view = render(createElement(DScheduleMinutesContext.Provider, { value: { dueSource: 'excel', rows: dates } },
            createElement(PlanningBoardNonconformitiesContext.Provider, { value: marks },
              createElement(PlanningBoardNonconformityMarksProvider, provider))));
          const html = view.container.innerHTML;
          view.unmount();
          return html;
        };
        expect(draw(true)).toBe(draw(false));
      }
    }
    expect(heights.removedChipHeight).toBe(heights.showResourceChips ? 0 : total * CHIP_LINE_HEIGHT);
    hook.unmount();
  }), { seed: 20261231, numRuns: 12 });
});

function compareQueries({ index, options }: ReturnType<typeof create>) {
  const layout = placeMissingHoursMarks(buildPlanningBoardGanttLayout(options), (key, time) => nextWorkingStart(time,
    options.dailyHoursByResource[key] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS, !options.runsThroughBreaks?.has(key)));
  checkReads(index, options, layout, true);
  const original = planningBoardGanttReads(layout)!;
  expect(index.lanes()).toBe(index.lanes());
  expect(index.shelfItems()).toStrictEqual(original.shelfItems());
  const bars = layout.groups.flatMap(group => group.rows[0]!.bars);
  for (const [i, bar] of bars.entries()) {
    const other = bars[bars.length - 1 - i]!;
    expect(index.compare(bar, other)).toBe(original.compare(bar, other));
  }
}

function checkReads(index: GanttReads, options: Options, layout: ReturnType<typeof buildPlanningBoardGanttLayout>, laneLocal: boolean) {
  const { start, end, completedOnly } = layout;
  expect(index.lanes()).toStrictEqual(layout.groups.map(({ key, label, resource, category }) => ({ key, label, resource, category })));
  expect(index.bounds()).toMatchObject({ start, end, completedOnly });
  const shown = planningBoardVisibleBars(layout);
  const all = layout.groups.flatMap(group => group.rows.flatMap(row => row.bars));
  const saved = layout.forwardQueue ?? all;
  const local = (bar: GanttBar) => !laneLocal || bar.alternateIndex == null ? bar : { ...bar, alternateIndex:
    saved.filter(other => other.resource === bar.resource && other.alternateIndex! < bar.alternateIndex!).length };
  for (const resource of new Set([...options.resources, ...saved.map(bar => bar.resource)])) {
    const row = layout.groups.find(g => g.resource === resource)?.rows[0];
    const bars = row?.bars ?? [], members = saved.filter(bar => bar.resource === resource);
    const late = bars.filter(bar => bar.tone === 'late');
    expect(index.lastEnd(resource).end).toBe(bars.length ? Math.max(...bars.map(bar => bar.end!)) : undefined);
    expect(index.lateCount(resource).count).toBe(late.length);
    let after = -1;
    for (const expected of late) {
      const result = index.nextLate(resource, after);
      after = bars.indexOf(expected);
      expect(result.position).toBe(after);
      expect(result.bar).toStrictEqual(local(expected));
    }
    expect(index.nextLate(resource, after).bar).toBeUndefined();
    const window = (from: number, to: number) => {
      const result = index.markedWindow(resource, from, to);
      expect(result.bars).toStrictEqual(bars.filter(b => from < to && b.start! < to && (b.end! > from || b.start! >= from)).map(local));
      expect(result.connectors).toStrictEqual((row?.connectors ?? []).filter(c => from < to && c.start < to && c.end > from));
    };
    window(-Infinity, Infinity);
    window(start, start);
    for (const b of bars) {
      window(b.start!, b.start! + 1e-6);
      window(b.end! - 1e-6, b.end!);
      window(b.end!, b.end! + 1e-6);
      window(b.start!, b.start!);
    }
    for (const c of row?.connectors ?? []) window(c.start, c.end);
    const queue = members.length ? forwardQueueWindow(layout, members[0]!).map(({ bar, position }) => ({ bar: local(bar), position })) : [];
    expect(index.queueSize(resource)).toBe(queue.length);
    expect(index.queueSlice(resource, 0, queue.length + 1).entries).toStrictEqual(queue);
    expect(index.queueSlice(resource, 1, 3).entries).toStrictEqual(queue.slice(1, 4));
    for (const { bar, position } of queue) {
      expect(index.queuePosition(resource, bar.item.itemId).position).toBe(position);
      expect(index.item(bar.item.itemId).bar).toStrictEqual(bar);
    }
    expect(index.queuePosition(resource, 'absent').position).toBeUndefined();
  }
  expect(index.item('absent').bar).toBeUndefined();
  expect(index.lateCount().count).toBe(layout.lateCount);
  for (const key of new Set([...options.items.map(item => item.fseiban), 'absent'])) {
    const seiban = index.seiban(key);
    const match = (bar: GanttBar) => bar.item.kind !== 'test' && bar.item.fseiban.trim() === key.trim();
    expect(seiban.bars).toStrictEqual(all.filter(match).map(local));
    expect(seiban.forwardQueue).toStrictEqual(layout.forwardQueue?.filter(match).map(local));
  }
  for (const resource of [undefined, '021+022', ...machines]) {
    expect(index.seibanStarts(resource).starts).toEqual(planningBoardSeibanStarts(shown, resource));
  }
}

it.each([false, true])('matches copied head previews at exact window edges (arrival=%s)', arrivalFilterEnabled => {
  fc.assert(fc.property(fc.integer(), seed => {
    const options = seeded(seed, 'all', 4);
    options.arrivalFilterEnabled = arrivalFilterEnabled;
    options.items = options.items.map((item, i) => i % 4 ? item :
      { ...item, standardHoursMissing: true, requiredMinutesKnown: false, requiredMinutes: null });
    const layout = placeMissingHoursMarks(buildPlanningBoardGanttLayout(options), (key, time) =>
      nextWorkingStart(time, options.dailyHoursByResource[key] ?? 8, !options.runsThroughBreaks?.has(key)));
    const reads = planningBoardGanttReads(layout)!;
    const resource = layout.groups[Math.abs(seed) % layout.groups.length]!.resource!;
    for (const delta of [0, 2, -3, 5 / 1440, -0.1, 401]) {
      const preview = previewHeadShift(layout, resource, delta);
      const expected = planningBoardGanttReads(preview)!;
      const actual = shiftGanttReads(reads, resource, delta, layout.today);
      if (!delta) expect(actual).toBe(reads);
      checkReads(actual, options, preview, false);
      expect(actual.bounds()).toStrictEqual(expected.bounds());
      for (const selection of [null, '021+022', resource]) {
        expect([...actual.seibanStarts(selection).starts]).toStrictEqual([...expected.seibanStarts(selection).starts]);
      }
      for (const key of ['A', 'B', 'absent']) expect(actual.seiban(key)).toStrictEqual(expected.seiban(key));
      for (const { resource: key } of reads.lanes()) {
        const bars = laneBars(actual, key);
        expect(bars).toStrictEqual(laneBars(expected, key));
        expect(actual.lastEnd(key)).toStrictEqual(expected.lastEnd(key));
        expect(actual.queueSlice(key, 0, 100)).toStrictEqual(expected.queueSlice(key, 0, 100));
        for (const bar of bars) {
          const id = bar.item.itemId;
          expect(actual.item(id).bar).toBe(bar);
          expect(actual.compare(bars[0]!, bar)).toBe(expected.compare(bars[0]!, bar));
          for (const edge of [bar.start!, bar.end!]) {
            expect(actual.markedWindow(key, edge - 1e-8, edge)).toStrictEqual(expected.markedWindow(key, edge - 1e-8, edge));
            expect(actual.markedWindow(key, edge, edge + 1e-8)).toStrictEqual(expected.markedWindow(key, edge, edge + 1e-8));
          }
        }
      }
    }
  }), { numRuns: 8 });
});

it('matches row-based insertion markers and first/last locations across folds and machines', () => {
  fc.assert(fc.property(fc.nat(), fc.integer({ min: 200, max: 1200 }), (seed, dayWidth) => {
    const options = seeded(seed, 'cutting', 2);
    const layout = buildPlanningBoardGanttLayout(options);
    const reads = planningBoardGanttReads(layout)!;
    const group = layout.groups[seed % 2]!, resource = group.resource!;
    const windows = buildSingleResourceWindows(layout.now!, layout.now! + 10, 1, 8, true);
    const lane = foldedLane(reads, resource, windows, dayWidth, group.rows[0]!.key);
    const hook = renderHook(() => {
      const foldedRows = useSharedFoldedRows(group.rows, windows, [], dayWidth, lane);
      const machines = useMachineRows(layout.groups, reads)!;
      const common = { layoutStart: layout.start, dayWidth, linkBars: [], pieceLinks: true, needAllLocations: true };
      const folded = { ...common, foldedRows, groups: [{ ...group, rows: [...foldedRows.values()].map(entry => entry.members) }] };
      const all = { ...common, foldedRows: new Map(), groups: layout.groups };
      return [
        { groups: folded.groups, singleGroup: group, old: usePlanningBoardBarLocations(folded),
          next: usePlanningBoardBarLocations({ ...folded, reads, lane }) },
        { groups: all.groups, singleGroup: undefined, old: usePlanningBoardBarLocations(all),
          next: usePlanningBoardBarLocations({ ...all, reads, machines, groups: machines.groups }) }
      ];
    });
    for (const { groups, singleGroup, old, next } of hook.result.current) {
      const args = { groups, singleGroup, resources: options.resources, dayWidth, nowLeft: 100 };
      expect([...next.barLocations]).toEqual([...old.barLocations]);
      expect(planningBoardTestBarInsertionSlots({ ...args, reads, barLocations: next.barLocations }))
        .toStrictEqual(planningBoardTestBarInsertionSlots({ ...args, barLocations: old.barLocations }));
    }
    hook.unmount();
  }), { numRuns: 30 });
});

it('reads the same marked layout and counts chip lines like the full strip layout', () => {
  fc.assert(fc.property(fc.integer(), fc.constantFrom('cutting' as const, 'grinding' as const, 'all' as const), fc.constantFrom(1, 2, 4),
    fc.integer({ min: 1, max: 4000 }), (seed, category, count, width) => {
      const options = seeded(seed, category, count);
      options.items = options.items.map((item, i) => i % 4 ? item :
        { ...item, standardHoursMissing: true, requiredMinutesKnown: false, requiredMinutes: null });
      const layout = placeMissingHoursMarks(buildPlanningBoardGanttLayout(options), (key, time) => nextWorkingStart(time,
        options.dailyHoursByResource[key] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS, !options.runsThroughBreaks?.has(key)));
      const reads = planningBoardGanttReads(layout)!;
      expect(planningBoardGanttReads(layout)).toBe(reads);
      checkReads(reads, options, layout, false);
      for (const selection of [null, '021+022', ...machines]) {
        expect(planningBoardLateCount(layout, reads, selection)).toBe(planningBoardLateCount(layout, undefined, selection));
      }
      for (const group of layout.groups) for (const { bars } of group.rows) {
        const chips = new Map(bars.map(({ partKey }, i) => [partKey, machines.slice(0, i % 5).map((resourceCd, j) =>
          ({ rowId: String(j), resourceCd, isCompleted: j < i % 3 }))] as const));
        const placements = new Map<string, NonNullable<Item['placement']>>();
        for (const [i, bar] of bars.entries()) if (i % 3 === 0) placements.set(bar.partKey, {
          shelves: [{ shelfCodeRaw: 'A', label: '棚A', placedAt: '2026-10-24T06:20:00Z' }]
        });
        for (const start of [undefined, (bar: GanttBar) => bar.end == null || bar.end < layout.today + 1 ? null : Math.max(layout.today + 1, bar.start!)]) {
          expect(countForwardChipLines(bars, chips, placements, layout.start, width, start))
            .toBe(layoutForwardRowChips(bars, chips, placements, layout.start, width, start).lines);
        }
      }
    }), { seed: 507, numRuns: 60 });
});

it.each(['cutting', 'grinding', 'all'] as const)('matches marked rows and queries through edits and undo in %s', category => {
  fc.assert(fc.property(fc.integer(), fc.constantFrom(1, 2, 4), fc.array(fc.nat(100000), { minLength: 16, maxLength: 16 }),
    (seed, count, edits) => {
      const options = seeded(seed, category, count);
      const items = options.items.map((item, i) => ({
        ...item, originalDueDate: i % 4 ? item.originalDueDate : null,
        ...(i % 5 === 0 ? { standardHoursMissing: true, requiredMinutesKnown: false, requiredMinutes: null } : {})
      }));
      let state = create({ ...options, items, now: new Date('2026-12-26T23:59:45+09:00') });
      const first = state;
      compareQueries(first);
      state = create(modify(state.options, 18, 0), state);
      compareQueries(state);
      for (const n of edits) {
        state = create(modify(state.options, n % 31, n), state);
        compareQueries(state);
      }
      compareQueries(first);
    }), { seed: 621, numRuns: 8 });
});

it('handles mark-only rows, pending slots, mounted heads, exact breaks and empty boards', () => {
  const missing = { ...row(0), requiredMinutesKnown: false, requiredMinutes: null, standardHoursMissing: true };
  const mounted = { ...piece(1), mountedResourceCd: '021', entered: true, countingStartedAt: '2026-12-25T17:50:00+09:00' };
  const waiting = { ...row(2, '022'), fhincd: mounted.fhincd, processOrder: '20', originalDueDate: null };
  const pending = { ...row(3), arrived: false };
  for (const arrivalFilterEnabled of [false, true]) {
    for (const items of [[missing, { ...missing, itemId: 'other', originalDueDate: null }], [missing, mounted, waiting, pending], [pending]]) {
      compareQueries(create({ ...board(items), arrivalFilterEnabled, testBars: [testBar('021')] }));
    }
  }
  const mixed = Array.from({ length: 50 }, (_, i) => i % 7 === 6 ? { ...row(i), originalDueDate: null } :
    { ...missing, itemId: 'missing' + i, fhincd: 'M' + i, alternateRank: i, originalDueDate: i % 2 ? '2026-12-21' : '2027-01-03' });
  compareQueries(create(board(mixed)));
  compareQueries(create(board([])));
  compareQueries(create({ ...board([{ ...row(0, '305'), arrived: false }, row(1, '407'), row(2, '305')]),
    resources: [], arrivalFilterEnabled: true }));
  const spaced = board([{ ...row(0), fseiban: ' S ' }, { ...row(1), fseiban: 'S' }]);
  compareQueries(create(spaced));
  expect(planningBoardGanttReads(buildPlanningBoardGanttLayout(spaced))!.seiban('S').bars).toHaveLength(2);
  compareQueries(create({ ...board([pending, { ...row(4, '022'), arrived: false }, row(5, '305')]), arrivalFilterEnabled: true }));
  compareQueries(create(board([{ ...row(0), isCompleted: true }])));
  const items = Array.from({ length: 128 }, (_, i) => ({ ...row(i), requiredMinutes: 15 + i % 3,
    originalDueDate: i % 3 ? '2026-12-27' : '2026-12-26' }));
  compareQueries(create({ ...board(items), now: new Date('2026-12-26T08:00:00+09:00') }));
});

function queryCosts(length: number) {
  const items = Array.from({ length }, (_, i) => ({
    ...piece(i), fseiban: 'S' + i, unitRequiredMinutes: 15, orderPinned: i % 17 === 0,
    originalDueDate: i % 2 ? '2026-12-26' : '2027-01-10'
  }));
  const options = { ...board([...items, row(length, '022')]), dailyHoursByResource: { '021': 24 as const },
    alternatePartKeys: [1, 2, 3, 4].map(i => alternatePartKey(items[length - i]!, '021')) };
  let state = create(options);
  function sample() {
    const { index } = state;
    const from = jstDay(state.options.now!) + (length / 2 + 0.5) / 96;
    const key = '021', id = items[length / 2]!.itemId;
    const costs = [index.lateCount(key), index.lateCount(), index.nextLate(key, length / 2), index.bounds(),
      index.lastEnd(key), index.markedWindow(key, from, from + 0.25), index.queuePosition(key, id),
      index.queueSlice(key, length / 2, 6), index.item(id)];
    expect(index.queueSize(key)).toBe(index.size(key));
    return costs.reduce(([nodes, bars], { stats }) => [nodes + stats.nodes, bars + stats.bars], [0, 0]);
  }
  sample();
  // The first read and the operation after it warm the index.
  const warmed = state.options.items.slice();
  warmed[20] = { ...warmed[20]!, alternateRank: 50.5 };
  state = create({ ...state.options, items: warmed }, state);
  sample();
  const samples = [];
  for (const [i, patch] of [[40, { alternateRank: 100.5 }], [80, { alternateRank: -1 }],
    [120, { effectiveResourceCd: '022' }], [160, { isCompleted: true }]] as const) {
    const next = state.options.items.slice();
    next[i] = { ...next[i]!, ...patch };
    state = create({ ...state.options, items: next }, state);
    samples.push(sample());
  }
  state = create(modify(state.options, 18, 0), state);
  samples.push(sample());
  return samples;
}

it('keeps query node and bar costs below 2.5x after each edit and clock tick at 4x length', () => {
  const small = queryCosts(2000), large = queryCosts(8000);
  large.forEach((sample, i) => sample.forEach((value, j) => expect(value).toBeLessThan(2.5 * small[i]![j]!)));
});

function signature(layout: GanttLayout) {
  return JSON.stringify([layout.forwardQueue?.map(bar => bar.item.itemId), layout.groups.flatMap(group =>
    group.rows.flatMap(row => row.bars.map(bar => [bar.item.itemId, bar.resource, bar.start, bar.end])))]);
}

it('matches the visible rows for late navigation, entry, send-out, day goals, scans and move flashes', () => {
  fc.assert(fc.property(fc.integer(), fc.boolean(), (seed, arrivalFilterEnabled) => {
    const options = seeded(seed, 'all', 4);
    options.arrivalFilterEnabled = arrivalFilterEnabled;
    options.items = options.items.map((item, i) => ({ ...item, lslhSurface: true,
      productNo: i % 3 ? 'N' : 'split', originalDueDate: '2026-12-20',
      ...(i % 4 ? {} : { standardHoursMissing: true, requiredMinutesKnown: false, requiredMinutes: null }) }));
    const layout = placeMissingHoursMarks(buildPlanningBoardGanttLayout(options), (key, time) => nextWorkingStart(time,
      options.dailyHoursByResource[key] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS, !options.runsThroughBreaks?.has(key)));
    const reads = planningBoardGanttReads(layout)!;
    const shown = planningBoardVisibleBars(layout);
    const resources = layout.groups.map(group => group.resource!);
    const late = shown.filter(bar => bar.tone === 'late');
    const cursor = { lane: 0, after: -1 };
    const visible = late.filter((_, i) => i % 3 === 1);
    for (const expected of [...visible, ...visible]) {
      let found;
      visitNextLate(reads, resources, cursor, bar => {
        if (!visible.includes(bar)) return false;
        found = bar;
        return true;
      });
      expect(found).toBe(expected);
    }
    const counted = { current: -1 }, listed = { current: -1 };
    const other = planningBoardGanttReads({ ...layout, groups: layout.groups.slice(1) })!;
    for (const [from, source] of [[reads, layout], [other, { ...layout, groups: layout.groups.slice(1) }], [reads, layout]] as const) {
      for (let press = 0; press < 3; press++) {
        expect(nextCountedLate(from, from.lanes().map(lane => lane.resource), counted, bar => visible.includes(bar)))
          .toBe(nextLayoutLate(source, listed, bar => visible.includes(bar)));
        expect(counted).toEqual(listed);
      }
    }
    const skipped = vi.fn(() => false);
    visitNextLate(reads, resources, cursor, skipped);
    expect(skipped).toHaveBeenCalledTimes(late.length);

    const pair = resources.slice(0, 2).reverse();
    const panes = pair.map(resource => shown.filter(bar => bar.resource === resource));
    const ids = shown.filter((_, i) => i % 3 !== 0).map(bar => bar.item.itemId).reverse().concat('absent');
    const entry = (point: boolean) => {
      const window = vi.spyOn(reads, 'markedWindow');
      const item = vi.spyOn(reads, 'item');
      const commit = vi.fn((_action: unknown) => true);
      const hook = renderHook(() => usePlanningBoardEnteredGantt({ enteredOrder: { only: true, change: vi.fn(), commit } },
        point ? [] : panes, null, vi.fn(), point ? reads : undefined, pair));
      expect(item).not.toHaveBeenCalled();
      act(() => ids.forEach(id => hook.result.current.toggle(id)));
      expect(item).toHaveBeenCalledTimes(point ? ids.length : 0);
      const result = hook.result.current;
      result.again();
      expect(window).not.toHaveBeenCalled();
      for (const resource of pair) result.place(ids, { resource, bar: null, placement: 'after', left: 0 });
      expect(window).toHaveBeenCalledTimes(point ? pair.length : 0);
      window.mockRestore();
      item.mockRestore();
      const drag = ids.map(id => [...(result.drag!.idsFor(id) ?? [])]);
      hook.unmount();
      return { selected: [...result.selectedIds], drag, actions: commit.mock.calls.map(([action]) => action) };
    };
    expect(entry(true)).toStrictEqual(entry(false));

    const dates = new Map(['B', 'A', 'C'].map(key => [key, { surfaceSendOutDates: key === 'C' ? [] : [{ date: '2026-12-26' }] }]));
    const seiban = vi.spyOn(reads, 'seiban');
    const dated = sendOutBars(reads, dates);
    expect(seiban.mock.calls).toEqual([['B'], ['A']]);
    seiban.mockRestore();
    const rows = layout.groups.flatMap(group => group.rows);
    for (const row of rows) {
      expect(planningBoardSendOutRows(dated.get(row.key) ?? [], dates))
        .toStrictEqual(planningBoardSendOutRows(shown.filter(bar => bar.resource === row.key), dates));
      for (const time of [layout.start - 1, layout.end + 10, ...row.bars.flatMap(b => [b.start!, b.end!, b.end! + 0.05])]) {
        const goal = attachDayGoal(row, time);
        expect(attachDayGoal(row, time, reads)).toEqual(goal);
        expect(resolveDayGoal(goal, rows, [reads])).toEqual(resolveDayGoal(goal, rows));
        const preview = previewHeadShift(layout, row.key, 0.5);
        const previewRows = preview.groups.flatMap(group => group.rows);
        expect(resolveDayGoal(goal, previewRows, [planningBoardGanttReads(preview)!])).toEqual(resolveDayGoal(goal, previewRows));
        expect(resolveDayGoal(goal, [rows[0]!], [reads])).toEqual(resolveDayGoal(goal, [rows[0]!]));
      }
    }
    for (const number of ['split', 'N', 'absent']) {
      for (const groups of [layout.groups, layout.groups.filter(group => pair.includes(group.resource!)), layout.groups.slice(-1), []]) {
        expect(scanGanttOrder(layout, groups, reads, options.items, number))
          .toStrictEqual(scanGanttOrder(layout, groups, undefined, options.items, number));
      }
    }

    const copy = structuredClone(layout);
    const check = (other: GanttLayout) => expect(sameSchedule(layout, other)).toBe(signature(layout) === signature(other));
    check(copy);
    check({ ...layout, groups: [...layout.groups].reverse() });
    check({ ...layout, forwardQueue: layout.forwardQueue?.slice().reverse() ?? [] });
    check({ ...layout, groups: [{ ...layout.groups[0]!, rows }] });
    const last = copy.groups.flatMap(group => group.rows.flatMap(row => row.bars)).at(-1);
    if (last) { last.end = null; check(copy); }
  }), { seed: 707, numRuns: 40 });
});

it('skips shared rows and stops before touching a later bar', () => {
  const layout = buildPlanningBoardGanttLayout(board([row(1), row(2)]));
  const source = layout.groups[0]!.rows[0]!;
  const copy = structuredClone(layout);
  const changed = copy.groups[0]!.rows[0]!;
  changed.bars[0]!.start = null;
  Object.defineProperty(source.bars[1]!, 'start', { get() { throw Error('unneeded bar'); } });
  expect(sameSchedule(layout, { ...layout, groups: [...layout.groups] })).toBe(true);
  expect(sameSchedule(layout, copy)).toBe(false);
  Object.defineProperty(source.bars[0]!, 'start', { value: undefined });
  changed.bars[1] = source.bars[1]!;
  expect(sameSchedule(layout, copy)).toBe(true);
});

it('matches the marked layout, global slots and sharing decisions after edits and discarded renders', () => {
  fc.assert(fc.property(fc.integer(), fc.array(fc.nat(5000), { minLength: 8, maxLength: 8 }), (seed, edits) => {
    const base = seeded(seed, 'cutting', 4);
    const alternate = piece(92, '022');
    const missing = { ...row(93, '305'), standardHoursMissing: true, requiredMinutesKnown: false, requiredMinutes: null };
    let options: Options = { ...base, arrivalFilterEnabled: false,
      alternatePartKeys: [alternatePartKey(alternate, '022'), ...base.alternatePartKeys!],
      items: [...base.items, piece(91, '022'), alternate, missing, { ...row(94, '407'), entered: true }],
      testBars: [testBar('022'), testBar('305', 'another')] };
    let state: ReturnType<typeof planningBoardIndexedLayout> | undefined;
    let old: ReturnType<typeof planningBoardLayoutState> | null = null;
    let shown: GanttLayout | null = null, original: GanttLayout | null = null;
    function check(next: Options) {
      const prior = state, previous = old;
      old = planningBoardLayoutState(old, next);
      const expected = placeMissingHoursMarks(old.layout, (key, time) => nextWorkingStart(time,
        next.dailyHoursByResource[key] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS, !next.runsThroughBreaks?.has(key)));
      state = planningBoardIndexedLayout(next, group([...next.items], state?.groups), state);
      const { layout } = state;
      const shared = sharePlanningBoardGanttLayout(shown, layout);
      const baseline = sharePlanningBoardGanttLayout(original, expected);
      expect(shared === shown).toBe(baseline === original);
      if (prior && previous) expect(sameSchedule(prior.layout, layout)).toBe(signature(prior.layout) === signature(expected));
      expect(layout).toStrictEqual(expected);
      expect(layout.forwardQueue).toBe(layout.forwardQueue);
      const reads = planningBoardGanttReads(layout)!;
      for (const group of expected.groups) {
        const key = group.resource!, row = group.rows[0]!;
        expect(laneBars(reads, key)).toStrictEqual(row.bars);
        for (const bar of row.bars) expect(reads.item(bar.item.itemId).bar).toStrictEqual(bar);
      }
      shown = shared;
      original = baseline;
      options = next;
    }
    check(options);
    check({ ...options, items: options.items.map(item => ({ ...item, version: 2, itemRevision: 'ack' })) });
    check(modify(options, 29, 1));
    check({ ...options, arrivalFilterEnabled: true });
    check({ ...options, resources: [...machines].reverse(), now: new Date(now.getTime() + 60_000) });
    check(modify(options, 17, 0));
    check(modify(options, 15, 1));
    check(modify(options, 21, 1));
    const abandoned = modify(options, 2, 1);
    const draft = planningBoardIndexedLayout(abandoned, group([...abandoned.items], state!.groups), state);
    const before = signature(draft.layout);
    for (const n of edits) check(modify(options, n % 31, n));
    expect(signature(draft.layout)).toBe(before);
    const pair = ['021', '022'];
    check({ ...options, arrivalFilterEnabled: false, items: options.items.filter(item => item.entered && !item.isCompleted &&
      pair.includes(item.effectiveResourceCd ?? item.originalResourceCd ?? '')), testBars: options.testBars?.filter(test => pair.includes(test.resourceCd)) });
  }), { seed: 264, numRuns: 8 });
});

it('compares the saved queue by ids in its own order without building its bars', () => {
  const seen = { moved: 0, alternate: 0, hidden: 0 };
  for (let seed = 1; seed <= 20; seed++) {
    let options: Options = { ...seeded(seed * 7919, 'cutting', 2), arrivalFilterEnabled: true };
    let state = planningBoardIndexedLayout(options, group([...options.items]));
    for (const action of [1, 2, 3, 5, 23, 10]) {
      options = { ...modify(options, action, seed * 31 + action), arrivalFilterEnabled: true };
      const next = planningBoardIndexedLayout(options, group([...options.items], state.groups), state);
      const queues = [state.index, next.index].map(index => vi.spyOn(index, 'savedQueue'));
      const same = sameSchedule(state.layout, next.layout);
      for (const queue of queues) { expect(queue).not.toHaveBeenCalled(); queue.mockRestore(); }
      expect(same).toBe(signature(state.layout) === signature(next.layout));
      for (const key of next.index.resources()) {
        const lane = next.index.lane(key), rows = entries(lane?.raw, counts());
        const ids = next.index.savedQueue(key).map(bar => bar.item.itemId);
        expect(next.index.savedIds(key)).toEqual(ids);
        if (!lane?.checked.length && ids.join() !== rows.map(({ item }) => item.itemId).join()) seen.moved++;
        if (lane?.turns.reordered) seen.alternate++;
        if (rows.some(({ visible }) => visible) && rows.some(({ visible }) => !visible)) seen.hidden++;
      }
      state = next;
    }
  }
  expect(Math.min(...Object.values(seen))).toBeGreaterThan(0);
});

it('shares unchanged lanes, chip counts and bars without another full read', () => {
  const options = board([row(0), row(1), row(2, '022'), row(3, '305')]);
  const initial = planningBoardIndexedLayout(options, group([...options.items]));
  const chipsByPart = new Map(), placementByPart = new Map(), foldedRows = new Map();
  const hook = renderHook((layout: GanttLayout) => {
    const reads = planningBoardGanttReads(layout)!;
    const machines = useMachineRows(layout.groups, reads)!;
    const { lines } = usePlanningBoardRemovedChipHeight({ groups: machines.groups, forward: true, foldedRows,
      layoutStart: layout.start, dayWidth: 400, chipsByPart, placementByPart, shelfShown: true });
    return { machines, lines, reads };
  }, { initialProps: initial.layout });
  const before = hook.result.current;
  const items = options.items.map((item, i) => i === 1 ? { ...item, requiredMinutes: 90 } : item);
  const next = planningBoardIndexedLayout({ ...options, items }, group(items, initial.groups), initial);
  const read = vi.spyOn(next.index, 'markedWindow');
  const shared = sharePlanningBoardGanttLayout(initial.layout, next.layout);
  hook.rerender(shared);
  const after = hook.result.current;
  expect(sameSchedule(initial.layout, next.layout)).toBe(false);
  for (const key of machines.slice(1)) {
    const row = before.machines.lanes.get(key)!.row;
    expect(next.layout.groups.find(group => group.key === key)!.rows[0]).toBe(initial.layout.groups.find(group => group.key === key)!.rows[0]);
    expect(after.machines.lanes.get(key)!.row).toBe(row);
    expect(laneBars(after.reads, key)).toBe(laneBars(before.reads, key));
    expect(after.lines.get(row)).toBeDefined();
    expect(after.lines.get(row)).toBe(before.lines.get(row));
  }
  expect(after.reads.item('i0').bar).toBe(before.reads.item('i0').bar);
  expect(after.reads.item('i1').bar).not.toBe(before.reads.item('i1').bar);
  expect(read.mock.calls.map(([key]) => key)).toEqual(['021']);
  hook.unmount();
});

it('rechecks an unchanged waiting lane, keeps pane lookups local and respects reordered headers', () => {
  const first = row(0), upstream = row(1);
  const items = [first, upstream, { ...row(2, '022'), fhincd: first.fhincd, processOrder: '20' }, row(3, '305')];
  const base = planningBoardIndexedLayout(board(items), group(items));
  const start = laneBars(planningBoardGanttReads(base.layout)!, '022')[0]!.start;
  const changed = items.map(item => item === upstream ? { ...item, alternateRank: 0 } : item);
  const next = planningBoardIndexedLayout(board(changed), group(changed, base.groups), base);
  expect(next.index.lane('022')).toBe(base.index.lane('022'));
  const { layout } = next;
  const pane = planningBoardGanttReads(projectGanttLayout(layout, [layout.groups[1]!], true))!;
  expect(pane.item('i3').bar).toBeUndefined();
  expect(pane.seiban('A').bars.map(bar => bar.resource)).toEqual(['022']);
  expect(laneBars(pane, '022')[0]!.start).not.toBe(start);
  const ordered = planningBoardGanttReads(projectGanttLayout(layout, [...layout.groups].reverse()))!;
  expect(ordered.seiban('A').bars.map(bar => bar.resource)).toEqual(['305', '022', '021', '021']);
  expect(ordered.compare(ordered.item('i3').bar!, ordered.item('i0').bar!)).toBe(-3);
});

it('hands unchanged bars to the next version', () => {
  const rows = (length: number, from: number, machine: string) => Array.from({ length }, (_, i) => row(from + i, machine));
  const free = [...rows(40, 0, '021'), ...rows(4, 100, '305')];
  const waiting = [...rows(20, 0, '021'),
    ...rows(20, 40, '022').map((item, i) => ({ ...item, fhincd: 'P' + i, processOrder: '20' })), ...rows(4, 100, '305')];
  for (const [items, moved, untouched, kept] of [
    [free, 'i39', ['305'], '021'], [waiting, 'i59', ['305'], '022'], [waiting, 'i103', ['021', '022'], '305']
  ] as const) {
    const before = create(board([...items]));
    const read = (index: LaneIndex, key: string) => index.markedWindow(key, -Infinity, Infinity).bars;
    const old = new Map(['021', '022', '305'].map(key => [key, read(before.index, key)]));
    const next = items.map(item => item.itemId === moved ? { ...item, requiredMinutes: 45 } : item);
    const after = create(board(next), before);
    const fresh = create(board(next));
    for (const key of old.keys()) expect(read(after.index, key)).toStrictEqual(read(fresh.index, key));
    for (const key of untouched) read(after.index, key).forEach((bar, i) => expect(bar).toBe(old.get(key)![i]));
    read(after.index, kept).slice(0, 2).forEach((bar, i) => expect(bar).toBe(old.get(kept)![i]));
  }
});
