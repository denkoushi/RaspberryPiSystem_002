import * as fc from 'fast-check';
import { expect, it, vi } from 'vitest';

import { planningBoardLayoutState } from './planningBoardForwardChanges';
import { buildPlanningBoardGanttLayout } from './planningBoardGanttLayout';

import type { GanttLayoutOptions } from './planningBoardGanttLayout';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

// Hundreds of full layouts take longer than the default limit on a slow CI machine.
vi.setConfig({ testTimeout: 30_000 });

const now = new Date('2026-12-26T09:55:00+09:00');
const item = (i: number, resource = '305'): GrindingPlanningBoardItem => ({
  itemId: 'i' + i, kind: 'row', version: 1, itemRevision: 'v1', sourceRowId: 's' + i,
  fseiban: 'A', fhincd: 'P' + i, productNo: 'N', processOrder: '10', fhinmei: 'P', machineName: null,
  originalResourceCd: resource, effectiveResourceCd: null, originalDueDate: '2026-12-26', effectiveDueDate: null,
  originalRank: null, alternateRank: i * 10, plannedQuantity: 1, requiredMinutes: 30, requiredMinutesKnown: true,
  originalRequiredMinutes: 30, ownRequiredMinutes: null, requiredMinutesSource: 'original',
  lslhSurface: false, isCompleted: false, progress: { completed: 0, total: 1, quantityKnown: true }
});
const board = (items: GrindingPlanningBoardItem[]): GanttLayoutOptions => ({
  items, resources: ['305', '407'], seibanOrder: ['A', 'B'], view: 'resource', allocation: 'alternate', mode: 'forward',
  now, today: '2026-12-26', scale: 1, dailyHoursByResource: { '305': 8, '407': 24 }
});

it('matches a fresh schedule after seeded moves, pins, acknowledgements and response permutations', () => {
  fc.assert(fc.property(fc.integer(), fc.array(fc.nat(), { minLength: 3, maxLength: 6 }), (seed, edits) => {
    const pick = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
    const resources = ['305', '407', '021', '022'].slice(0, 1 + pick(4));
    const items = Array.from({ length: 5 + pick(28) }, (_, i): GrindingPlanningBoardItem => {
      const resource = resources[pick(resources.length)]!, piece = pick(3) > 0, mounted = !pick(12);
      const part = 'P' + pick(3), processOrder = String(10 * (1 + pick(3)));
      return { ...item(i, resource), kind: piece ? 'piece' : 'row', fhincd: part, processOrder, fseiban: pick(3) ? 'A' : 'B',
        alternateRank: pick(4) ? pick(15) : null, requiredMinutes: pick(5) ? pick(180) : null,
        entered: !pick(8), orderPinned: !pick(5), arrived: !!pick(4), isCompleted: !pick(12),
        ...(mounted ? { mountedResourceCd: resource, countingStartedAt: new Date(now.getTime() - pick(3600000)).toISOString() } : {}),
        ...(piece ? { pieceId: 'u' + i, parentItemId: part + processOrder, piecePosition: i + 1, unitRequiredMinutes: 10 + pick(80),
          ...(!pick(3) ? { opRange: { fromOpNo: 1, toOpNo: 2 }, setupMinutes: 5, ops: [{ opNo: 1, minutes: 10 }] } : {}) } : {}) };
    });
    const alternatePartKeys = pick(2) ? resources.flatMap(key => ['P0', 'P1'].map(part => JSON.stringify(['A', part, 'N', key]))) : [];
    const settings: GanttLayoutOptions = { ...board(items), resources: resources.slice(pick(2)), alternatePartKeys,
      arrivalFilterEnabled: !!pick(2), runsThroughBreaks: new Set(pick(2) ? ['305'] : []),
      resourceMinutes: { ownSourceResourceCds: ['305'], values: [{ resourceCd: '305', fhincd: 'P0', setupMinutes: 10, perUnitMinutes: 20 }] },
      testBars: pick(2) ? [] : [{ kind: 'test', itemId: 't', name: 'test', partName: null, itemRevision: 't1', version: 1, sequence: 1,
        resourceCd: resources[0]!, minutes: 45, alternateRank: pick(15), isCompleted: false, completedAt: null, deletedAt: null }] };
    if (pick(2)) {
      settings.category = 'all';
      settings.resourceCategories = { '305': 'cutting', '407': 'grinding' };
      settings.processStates = {
        cutting: { registeredFseibans: ['B', 'A'], uncheckedFseibans: [], alternatePartKeys },
        grinding: { registeredFseibans: ['A', 'B'], uncheckedFseibans: ['B'], alternatePartKeys }
      };
    }
    let state = planningBoardLayoutState(null, settings);
    for (const edit of edits) {
      const next = state.options.items.slice(), at = edit % next.length, before = next[at]!;
      if (edit % 7 === 0) [next[0], next[1]] = [next[1]!, next[0]!];
      else next[at] = edit % 5 === 0 ? { ...before, version: before.version + 1, itemRevision: String(edit) } :
        { ...before, alternateRank: pick(20), orderPinned: !!pick(2) };
      const tick = edit % 11 === 0 ? 30000 * pick(600) : 0;
      const options = { ...settings, now: new Date(state.options.now!.getTime() + tick), items: next };
      const changed = planningBoardLayoutState(state, options);
      if (options.now.getTime() < Date.parse('2026-12-27T00:00:00+09:00')) expect(changed.index!.slot).toBe(state.index!.slot);
      expect(changed.layout).toEqual(buildPlanningBoardGanttLayout(options));
      if (edit % 7 === 0 && !tick) expect(changed.layout).toBe(state.layout);
      state = changed;
    }
  }), { seed: 27122026, numRuns: 300 });
});

it('shares untouched bars, rows and groups and keeps the latest item after a discarded render', () => {
  const items = [item(1), item(2), item(3), item(4), item(5, '407')];
  const options = { ...board(items), arrivalFilterEnabled: true };
  const base = planningBoardLayoutState(null, options);
  const original = base.layout.groups[0]!.rows[0]!.bars;
  const move = (alternateRank: number) => ({ ...options, items: items.map((bar, i) => i === 1 ? { ...bar, alternateRank, orderPinned: true } : bar) });
  planningBoardLayoutState(base, move(60));
  const moved = planningBoardLayoutState(base, move(35));
  expect(base.layout).toEqual(buildPlanningBoardGanttLayout(options));
  expect(moved.layout).toEqual(buildPlanningBoardGanttLayout(move(35)));
  const bars = moved.layout.groups[0]!.rows[0]!.bars;
  expect(bars[0]).toBe(original[0]);
  expect(bars[3]).toBe(original[3]);
  expect(moved.layout.groups[1]).toBe(base.layout.groups[1]);
  expect(moved.layout.groups[1]!.rows[0]).toBe(base.layout.groups[1]!.rows[0]);
  let state = moved;
  for (const update of [{ alternateRank: 36 }, { itemRevision: 'v2', version: 2 }]) {
    const current = { ...state.options.items[1]!, ...update };
    const next = { ...options, items: items.map((bar, i) => i === 1 ? current : bar) };
    state = planningBoardLayoutState(state, next);
    expect(state.layout).toEqual(buildPlanningBoardGanttLayout(next));
    expect(state.layout.forwardQueue![2]!.item).toBe(current);
    state.layout.groups[0]!.rows[0]!.bars.forEach((bar, i) => {
      if (i === 2) expect(bar.item).toBe(current);
      else expect(bar).toBe(bars[i]);
    });
  }
});

it('moves a bar after equal rows arrive as new objects', () => {
  const options = board([item(1), item(2), item(3)]);
  const copied = { ...options, items: options.items.map(bar => ({ ...bar })) };
  const base = planningBoardLayoutState(null, options), same = planningBoardLayoutState(base, copied);
  expect(same.layout).toBe(base.layout);
  let state = same;
  for (const [at, alternateRank] of [[0, 25], [2, 5], [0, 40]] as const) {
    const next = { ...options, items: copied.items.map((bar, i) => i === at ? { ...bar, alternateRank } : bar) };
    state = planningBoardLayoutState(state, next);
    expect(state.layout).toEqual(buildPlanningBoardGanttLayout(next));
  }
});

it('keeps split flags and alternate indices immutable across pin and undo', () => {
  const items = [item(1), item(2), item(3), item(4)].map((bar, i) => ({
    ...bar, kind: 'piece' as const, pieceId: 'u' + Math.floor(i / 2), piecePosition: 2 - Math.floor(i / 2),
    fhincd: 'P', parentItemId: 'p', unitRequiredMinutes: 15, opRange: { fromOpNo: i % 2 + 1, toOpNo: i % 2 + 1 }
  }));
  const options = { ...board(items), alternatePartKeys: [JSON.stringify(['A', 'P', 'N', '305'])] };
  const base = planningBoardLayoutState(null, options);
  const pin = { ...options, items: [{ ...items[0]!, orderPinned: true, alternateRank: 50 }, ...items.slice(1)] };
  const moved = planningBoardLayoutState(base, pin);
  expect(moved.layout).toEqual(buildPlanningBoardGanttLayout(pin));
  expect(planningBoardLayoutState(moved, options).layout).toEqual(buildPlanningBoardGanttLayout(options));
  expect(base.layout).toEqual(buildPlanningBoardGanttLayout(options));
});

it('rebuilds for changed settings, timing, ambiguous split ties, previews and backward mode', () => {
  const items = [item(1), item(2)].map(bar => ({ ...bar, kind: 'piece' as const, pieceId: 'x', opRange: { fromOpNo: 1, toOpNo: 2 } }));
  const options = board(items), base = planningBoardLayoutState(null, options);
  for (const overrides of [{ now: new Date(now.getTime() + 86400000), today: '2026-12-27' }, { items: items.slice().reverse() },
    { items: [{ ...items[0]!, requiredMinutes: 75 }, items[1]!] }, { laneOrder: { '305': ['i2', 'i1'] } },
    { mode: 'backward' as const }, { allocation: 'original' as const }, { view: 'seiban' as const }]) {
    const next = { ...options, ...overrides };
    const result = planningBoardLayoutState(base, next);
    expect(result.index?.slot).not.toBe(base.index!.slot);
    expect(result.layout).toEqual(buildPlanningBoardGanttLayout(next));
  }
});

it('matches full layouts through seeded completions, transfers, sibling revisions and undo', () => {
  fc.assert(fc.property(fc.integer(), fc.array(fc.nat(), { minLength: 3, maxLength: 5 }), (seed, edits) => {
    const pick = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
    const machines = ['021', '022', '305', '407'].slice(0, 1 + pick(4));
    const fixed = item(900, '901');
    const items = Array.from({ length: 4 + pick(21) }, (_, i): GrindingPlanningBoardItem => {
      const machine = machines[pick(machines.length)]!, unit = Math.floor(i / 2), part = 'P' + unit % 3;
      const op = i % 2 + 1, piece = unit % 4 !== 3;
      return { ...item(i, machine), fhincd: part, processOrder: String(10 + unit % 5), alternateRank: pick(20),
        arrived: !!pick(3), entered: !pick(9), orderPinned: !pick(6), requiredMinutes: pick(150),
        ...(!pick(12) ? { mountedResourceCd: machine, countingStartedAt: '2026-12-26T08:00:00+09:00' } : {}),
        ...(piece ? { kind: 'piece' as const, parentItemId: part, pieceId: 'p' + unit, piecePosition: unit + 1,
          unitRequiredMinutes: 20, setupMinutes: 10, opRange: { fromOpNo: op, toOpNo: op } } : {}) };
    });
    const settings: GanttLayoutOptions = { ...board([...items, fixed]), resources: machines.slice(pick(2)),
      arrivalFilterEnabled: !!pick(2), alternatePartKeys: pick(2) ? machines.flatMap(key =>
        ['P0', 'P1'].map(part => JSON.stringify(['A', part, 'N', key]))) : [],
      testBars: pick(2) ? [] : [{ kind: 'test', itemId: 'test', resourceCd: machines[0]!, alternateRank: 5,
        minutes: 20, name: 'test', partName: null, sequence: 1, itemRevision: 'v1', version: 1,
        isCompleted: false, completedAt: null, deletedAt: null }] };
    if (pick(2)) {
      settings.category = 'all';
      settings.resourceCategories = { '021': 'cutting', '022': 'grinding' };
      settings.processStates = {
        cutting: { registeredFseibans: ['A'], uncheckedFseibans: [], alternatePartKeys: [] },
        grinding: { registeredFseibans: ['A'], uncheckedFseibans: ['A'], alternatePartKeys: [] }
      };
    }
    let state = planningBoardLayoutState(null, settings);
    const check = (next: readonly GrindingPlanningBoardItem[]) => {
      const previous = state, options = { ...settings, items: next };
      state = planningBoardLayoutState(previous, options);
      expect(state.layout).toEqual(buildPlanningBoardGanttLayout(options));
      expect(state.index!.lanes.get('901')!.stored).toBe(previous.index!.lanes.get('901')!.stored);
      const group = state.layout.groups.find(entry => entry.key === '901')!;
      const prior = previous.layout.groups.find(entry => entry.key === '901')!;
      expect(group).toBe(prior);
      expect(group.rows[0]).toBe(prior.rows[0]);
      expect(group.rows[0]!.bars[0]).toBe(prior.rows[0]!.bars[0]);
      for (const bar of state.layout.forwardQueue ?? state.layout.groups.flatMap(entry => entry.rows[0]!.bars)) {
        if (bar.item.kind !== 'test') expect(bar.item).toEqual(next.find(value => value.itemId === bar.item.itemId));
      }
    };
    for (const edit of edits) {
      const prior = state.options.items, at = edit % (prior.length - 1), before = prior[at]!;
      const next = prior.slice();
      if (edit % 3 === 0) next.splice(at, 1);
      else if (edit % 3 === 1) next[at] = { ...before, requiredMinutes: pick(90), alternateRank: pick(20),
        effectiveResourceCd: before.originalResourceCd === '021' ? '022' : '021', orderPinned: !!pick(2) };
      else next[at] = { ...before, alternateRank: pick(20), orderPinned: true };
      check(next);
      check(next.map(value => value === fixed ? value : { ...value, version: 2, itemRevision: 'v2', pieceSetVersion: 2,
        progress: { ...value.progress, completed: 1 } }));
      check(prior);
    }
  }), { seed: 27122027, numRuns: 300 });
});

it('refreshes 256 siblings without scheduling and rebuilds above the limit', () => {
  const items = Array.from({ length: 257 }, (_, i) => ({ ...item(i), kind: 'piece' as const,
    parentItemId: 'p', pieceId: 'p' + i, piecePosition: i + 1, unitRequiredMinutes: 10 }));
  const base = planningBoardLayoutState(null, board(items));
  for (const count of [256, 257]) {
    const options = board(items.map((bar, i) => i < count ? { ...bar, version: 3, itemRevision: 'v3', pieceSetVersion: 3 } : bar));
    const state = planningBoardLayoutState(base, options);
    expect(state.layout).toEqual(buildPlanningBoardGanttLayout(options));
    expect(state.index!.slot === base.index!.slot).toBe(count === 256);
    if (count === 256) expect(state.layout.groups[0]!.rows[0]!.bars[256]).toBe(base.layout.groups[0]!.rows[0]!.bars[256]);
  }
});

it('preserves the committed layout when the last bar leaves or returns to an unlisted machine', () => {
  const options = board([item(1, '021')]), base = planningBoardLayoutState(null, options);
  const empty = planningBoardLayoutState(base, board([]));
  expect(empty.layout).toEqual(buildPlanningBoardGanttLayout(board([])));
  expect(planningBoardLayoutState(empty, options).layout).toEqual(base.layout);
  const moved = board([{ ...options.items[0]!, effectiveResourceCd: '407', requiredMinutes: 90 }]);
  expect(planningBoardLayoutState(base, moved).layout).toEqual(buildPlanningBoardGanttLayout(moved));
  expect(base.layout).toEqual(buildPlanningBoardGanttLayout(options));
});

it('matches full layouts through seeded clock ticks and keeps bars of machines that are off work', () => {
  const at = (time: string) => new Date(`2026-12-26T${time}+09:00`);
  fc.assert(fc.property(fc.integer(), seed => {
    const pick = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
    const machines = ['021', '022', '305', '407'].slice(0, 1 + pick(4));
    const items = Array.from({ length: 4 + pick(30) }, (_, i): GrindingPlanningBoardItem => {
      const machine = machines[pick(machines.length)]!;
      return { ...item(i, machine), fhincd: 'P' + pick(6), processOrder: String(10 + pick(4)), alternateRank: pick(20),
        arrived: !!pick(3), requiredMinutes: pick(6) ? pick(400) : null,
        ...(!pick(8) ? { mountedResourceCd: machine, countingStartedAt: at('07:50:00').toISOString() } : {}) };
    });
    const settings: GanttLayoutOptions = { ...board(items), resources: machines, arrivalFilterEnabled: !!pick(2),
      runsThroughBreaks: new Set(pick(2) ? ['305'] : []),
      dailyHoursByResource: Object.fromEntries(machines.map(key => [key, ([8, 10, 24] as const)[pick(3)]!])),
      alternatePartKeys: pick(2) ? machines.flatMap(key => ['P0', 'P1'].map(part => JSON.stringify(['A', part, 'N', key]))) : [] };
    let state = planningBoardLayoutState(null, { ...settings, now: at('07:40:00') });
    const { slot } = state.index!;
    for (const time of ['07:40:30', '08:00:00', '08:00:30', '10:01:00', '12:20:00', '12:20:30', '11:59:30', '16:59:45', '17:00:15', '21:00:00', '23:59:30']) {
      const options = { ...settings, now: at(time) };
      state = planningBoardLayoutState(state, options);
      expect(state.index!.slot).toBe(slot);
      expect(state.layout).toEqual(buildPlanningBoardGanttLayout(options));
    }
  }), { seed: 27122028, numRuns: 300 });

  const options = { ...board([item(1), item(2), item(3, '407')]), now: at('22:00:00') };
  const night = planningBoardLayoutState(null, options), later = planningBoardLayoutState(night, { ...options, now: at('22:00:30') });
  expect(later.layout.now).toBeGreaterThan(night.layout.now!);
  expect(later.layout.groups.find(group => group.key === '305')).toBe(night.layout.groups.find(group => group.key === '305'));
  expect(later.layout.groups.find(group => group.key === '407')).not.toBe(night.layout.groups.find(group => group.key === '407'));
});

it.each(['mishima', 'sendai'] as const)('patches checks, order and scoped dates between moves at %s', plant => {
  // The layout receives the plant's lanes, not the plant name.
  const [first, second] = plant === 'mishima' ? ['305', '407'] as const : ['021', '022'] as const;
  for (const alternate of [false, true]) for (const arrivalFilterEnabled of [false, true]) {
    fc.assert(fc.property(fc.array(fc.nat(20), { minLength: 8, maxLength: 8 }), ranks => {
      const fixed = { ...item(900, '901'), fseiban: 'C' };
      const members = ranks.map((rank, i): GrindingPlanningBoardItem => ({
        ...item(i, i % 2 ? second : first), kind: 'piece', pieceId: 'unit' + i, piecePosition: 1 + Math.floor(i / 4),
        parentItemId: 'parent' + i % 4, unitRequiredMinutes: 15, fseiban: i % 4 < 2 ? 'A' : 'B',
        processOrder: i % 2 ? '20' : '10', fhincd: 'P', alternateRank: i < 4 ? 10 : rank,
        arrived: i !== 5, orderPinned: i === 6
      }));
      const settings: GanttLayoutOptions = { ...board([...members, fixed]), resources: [first, second, '901'],
        arrivalFilterEnabled, alternatePartKeys: alternate ? [first, second].flatMap(resource =>
          ['A', 'B'].map(id => JSON.stringify([id, 'P', 'N', resource]))) : [],
        testBars: [{ kind: 'test', itemId: 't', resourceCd: first, alternateRank: 5, minutes: 20, name: 'test',
          partName: null, sequence: 1, itemRevision: 'v1', version: 1, isCompleted: false, completedAt: null, deletedAt: null }] };
      let state = planningBoardLayoutState(null, settings);
      const check = (changes: Partial<GanttLayoutOptions>) => {
        const previous = state, options = { ...state.options, ...changes };
        state = planningBoardLayoutState(previous, options);
        expect(state.index!.lanes.get('901')!.stored).toBe(previous.index!.lanes.get('901')!.stored);
        expect(state.layout).toEqual(buildPlanningBoardGanttLayout(options));
        expect(previous.layout).toEqual(buildPlanningBoardGanttLayout(previous.options));
      };
      check({ items: settings.items.filter(row => row.fseiban !== 'B') });
      check({ items: state.options.items.map(row => row.itemId === 'i0' ? { ...row, alternateRank: 42, orderPinned: true } : row) });
      check({ items: members.map(row => row.itemId === 'i0' ? state.options.items[0]! : row).concat(fixed) });
      check({ seibanOrder: ['B', 'A'] });
      check({ items: state.options.items.map(row => row.fseiban === 'B' ? { ...row, effectiveDueDate: '2026-12-24' } : row) });
      check({ now: new Date(now.getTime() + 30000) });
      check({ items: state.options.items.map(row => row.fseiban === 'B' && row.originalResourceCd === first
        ? { ...row, effectiveDueDate: '2027-01-02' } : row) });
      check({ seibanOrder: ['A', 'B'] });
    }), { seed: 28122026, numRuns: 12 });
  }
});

it('matches a fresh schedule after seeded seiban checks, orders and due dates', () => {
  let patched = 0, total = 0;
  fc.assert(fc.property(fc.integer(), fc.array(fc.nat(), { minLength: 4, maxLength: 8 }), (seed, edits) => {
    const pick = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
    const resources = ['305', '407', '021', '022'].slice(0, 1 + pick(4)), seibans = ['A', 'B', 'C', 'D', 'E'];
    let all = Array.from({ length: 6 + pick(30) }, (_, i): GrindingPlanningBoardItem => {
      const resource = resources[pick(resources.length)]!, piece = pick(3) > 0, part = 'P' + pick(3), processOrder = String(10 * (1 + pick(3)));
      return { ...item(i, resource), kind: piece ? 'piece' : 'row', fhincd: part, processOrder, fseiban: seibans[pick(5)]!,
        alternateRank: pick(2) ? pick(6) : null, requiredMinutes: pick(5) ? pick(180) : null, effectiveDueDate: pick(2) ? `2026-12-2${pick(9)}` : null,
        entered: !pick(8), orderPinned: !pick(5), arrived: !!pick(4), isCompleted: !pick(12),
        ...(!pick(12) ? { mountedResourceCd: resource, countingStartedAt: new Date(now.getTime() - pick(3600000)).toISOString() } : {}),
        ...(piece ? { pieceId: 'u' + pick(20), parentItemId: part + processOrder, piecePosition: 1 + pick(4), unitRequiredMinutes: 10 + pick(80),
          ...(!pick(3) ? { opRange: { fromOpNo: 1 + pick(3), toOpNo: 4 }, setupMinutes: 5, ops: [{ opNo: 1, minutes: 10 }] } : {}) } : {}) };
    });
    const alternatePartKeys = pick(2) ? resources.flatMap(key => ['A', 'B', 'C'].map(id => JSON.stringify([id, 'P0', 'N', key]))) : [];
    const settings: GanttLayoutOptions = { ...board(all), resources: resources.slice(pick(2)), seibanOrder: seibans, alternatePartKeys,
      ...(alternatePartKeys.length && pick(2) ? { alternateRows: { B: [alternatePartKeys[0]!] } } : {}), arrivalFilterEnabled: !!pick(2),
      testBars: pick(2) ? [] : [{ kind: 'test', itemId: 't', name: 'test', partName: null, itemRevision: 't1', version: 1, sequence: 1,
        resourceCd: resources[0]!, minutes: 45, alternateRank: pick(15), isCompleted: false, completedAt: null, deletedAt: null }] };
    if (pick(2)) {
      settings.category = 'all';
      settings.resourceCategories = { '305': 'cutting', '407': 'grinding' };
      settings.processStates = {
        cutting: { registeredFseibans: ['B', 'A', 'D'], uncheckedFseibans: [], alternatePartKeys },
        grinding: { registeredFseibans: ['A', 'C', 'B'], uncheckedFseibans: ['B'], alternatePartKeys }
      };
    }
    const hidden = new Set<string>();
    let state = planningBoardLayoutState(null, settings), { now: at, seibanOrder } = settings;
    for (const edit of edits) {
      const id = seibans[pick(5)]!, kind = edit % 5;
      if (kind === 0) { if (!hidden.delete(id)) hidden.add(id); }
      else if (kind === 1) { seibanOrder = seibanOrder.filter(value => value !== id); seibanOrder = seibanOrder.toSpliced(pick(5), 0, id); }
      else if (kind === 4) { const i = pick(all.length); all = all.with(i, { ...all[i]!, alternateRank: pick(8), orderPinned: !!pick(2) }); }
      else { const due = pick(3) ? `2026-12-${10 + pick(20)}` : null; all = all.map(row => row.fseiban === id && (kind === 2 || row.fhincd === 'P0') ? { ...row, effectiveDueDate: due, version: row.version + 1 } : row); }
      if (!pick(6)) at = new Date(at!.getTime() + 30000);
      const options = { ...settings, now: at, seibanOrder, items: all.filter(row => !hidden.has(row.fseiban)) };
      const changed = planningBoardLayoutState(state, options);
      expect(changed.layout).toEqual(buildPlanningBoardGanttLayout(options));
      total++;
      if ([...changed.index!.lanes].some(([key, lane]) => lane.stored === state.index!.lanes.get(key)?.stored)) patched++;
      state = changed;
    }
  }), { seed: 28122027, numRuns: 400 });
  expect(patched / total).toBeGreaterThan(0.3);
});

it('rebuilds at JST midnight even before the today label changes', () => {
  const options = board([item(1), item(2, '407')]);
  const previous = planningBoardLayoutState(null, { ...options, now: new Date('2026-12-26T23:59:59+09:00') });
  const next = { ...options, now: new Date('2026-12-27T00:00:00+09:00') };
  const state = planningBoardLayoutState(previous, next);
  expect(state.index!.slot).not.toBe(previous.index!.slot);
  expect(state.layout).toEqual(buildPlanningBoardGanttLayout(next));
});
