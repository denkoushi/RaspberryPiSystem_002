import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { planningBoardLayoutState } from './planningBoardForwardChanges';
import { buildPlanningBoardGanttLayout } from './planningBoardGanttLayout';

import type { GanttLayoutOptions } from './planningBoardGanttLayout';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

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
      const options = { ...settings, items: next };
      const changed = planningBoardLayoutState(state, options);
      expect(changed.index!.slot).toBe(state.index!.slot);
      expect(changed.layout).toEqual(buildPlanningBoardGanttLayout(options));
      if (edit % 7 === 0) expect(changed.layout).toBe(state.layout);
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
  for (const overrides of [{ now: new Date(now.getTime() + 1) }, { items: items.slice().reverse() },
    { items: [{ ...items[0]!, requiredMinutes: 75 }, items[1]!] }, { laneOrder: { '305': ['i2', 'i1'] } },
    { mode: 'backward' as const }, { allocation: 'original' as const }, { view: 'seiban' as const }]) {
    const next = { ...options, ...overrides };
    const result = planningBoardLayoutState(base, next);
    expect(result.index?.slot).not.toBe(base.index!.slot);
    expect(result.layout).toEqual(buildPlanningBoardGanttLayout(next));
  }
});
