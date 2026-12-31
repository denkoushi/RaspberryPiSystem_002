import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

import { group } from '../planningBoardSeibanGroups';

import { buildLaneIndex } from './laneIndex';
import { planningBoardLayoutState } from './planningBoardForwardChanges';
import { buildPlanningBoardGanttLayout, forwardPlanningBoardPredecessors } from './planningBoardGanttLayout';

import type { GanttBar, GanttLayoutOptions } from './planningBoardGanttLayout';
import type { GrindingPlanningBoardItem as Item } from '@raspi-system/shared-types';

vi.setConfig({ testTimeout: 30_000 });

const now = new Date('2026-12-26T09:00:00+09:00');
const row = (id: string, resource: string, processOrder: string, patch: Partial<Item> = {}): Item => ({
  itemId: id, kind: 'row', version: 1, itemRevision: 'v1', sourceRowId: id,
  fseiban: 'A', fhincd: 'P', productNo: 'N', processOrder, fhinmei: 'P', machineName: null,
  originalResourceCd: resource, effectiveResourceCd: null, originalDueDate: '2026-12-26', effectiveDueDate: null,
  originalRank: null, alternateRank: null, plannedQuantity: 1, requiredMinutes: 30, requiredMinutesKnown: true,
  originalRequiredMinutes: 30, ownRequiredMinutes: null, requiredMinutesSource: 'original',
  lslhSurface: false, isCompleted: false, progress: { completed: 0, total: 1, quantityKnown: true }, ...patch
} as Item);
const mark = (id: string, resource: string, processOrder: string, patch: Partial<Item> = {}) => row('missing-standard-hours:' + id, resource, processOrder, {
  standardHoursMissing: true, requiredMinutes: null, requiredMinutesKnown: false, ...patch });
const piece = (id: string, resource: string, processOrder: string) => row(id, resource, processOrder, {
  kind: 'piece', pieceId: id, parentItemId: 'lot' + processOrder, unitRequiredMinutes: 30 });
// Three ranked days of other parts put the unranked mark at the end of its lane.
const busy = Array.from({ length: 3 }, (_, i) => row('busy' + i, '305', '10', { fhincd: 'Q' + i, alternateRank: i + 1, requiredMinutes: 480 }));
const board = (items: Item[]) => ({
  items, resources: ['305', '407', '408'], seibanOrder: ['A'], view: 'resource', allocation: 'alternate', mode: 'forward',
  now, today: '2026-12-26', scale: 1, dailyHoursByResource: { '305': 8, '407': 24, '408': 24 }
}) satisfies GanttLayoutOptions;
const isMark = (item: GanttBar['item']) => item.kind !== 'test' && !!item.standardHoursMissing;
const barsOf = (options: GanttLayoutOptions) =>
  new Map(buildPlanningBoardGanttLayout(options).groups.flatMap(g => g.rows.flatMap(r => r.bars)).map(bar => [bar.item.itemId, bar]));

describe('processes after a mark without standard hours', () => {
  const before = row('before', '407', '10'), after = row('after', '408', '30');
  it.each<[string, Item[]]>([
    ['between two processes', [before, mark('m', '305', '20'), after]],
    ['at the start', [mark('m', '305', '5'), before, after]],
    ['without another process before', [mark('m', '305', '5'), after]],
    ['twice in a row', [before, mark('m', '305', '15'), mark('n', '305', '20'), after]],
    ['between units', [piece('u1', '407', '10'), piece('u2', '407', '10'), mark('m', '305', '20'), piece('u3', '408', '30'), piece('u4', '408', '30')]]
  ])('do not wait for a mark %s', (_name, part) => {
    for (const view of ['resource', 'seiban'] as const) {
      const placed = barsOf({ ...board([...busy, ...part]), view });
      const expected = barsOf({ ...board([...busy, ...part].filter(item => !isMark(item))), view });
      const orders = [...placed].filter(([, bar]) => !isMark(bar.item));
      expect(new Map(orders)).toEqual(expected);
    }
  });

  it('still wait for the process before the mark, as does the mark', () => {
    const idle = barsOf(board([before, mark('m', '305', '20'), after]));
    const end = idle.get('before')!.end!;
    expect(end).toBeGreaterThan(idle.get('before')!.start!);
    expect(idle.get('after')).toMatchObject({ start: end, predecessorEnd: end });
    expect(idle.get('missing-standard-hours:m')).toMatchObject({ start: end, predecessorEnd: end });
  });

  it('start without waiting once the process before the mark is completed and gone', () => {
    const options = board([before, mark('m', '305', '20'), after]);
    const state = planningBoardLayoutState(null, options);
    const changed = { ...options, items: options.items.map(item => item === before ? { ...item, isCompleted: true } : item) };
    const next = planningBoardLayoutState(state, changed);
    expect(next.layout).toEqual(buildPlanningBoardGanttLayout(changed));
    const bars = barsOf(changed);
    expect(bars.has('before')).toBe(false);
    expect(bars.get('after')!.start).toBe(barsOf(board([after])).get('after')!.start);
  });
});

const machines = ['305', '407', '408'];
function seeded(seed: number) {
  const pick = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
  const items = Array.from({ length: 6 + pick(20) }, (_, i): Item => {
    const machine = machines[pick(3)]!, order = String(10 + pick(5)), patch = { fhincd: 'P' + pick(3), originalDueDate: `2026-12-2${5 + pick(4)}` };
    if (!pick(3)) return mark('m' + i, machine, order, patch);
    const base = pick(2) ? row('i' + i, machine, order) : piece('u' + i, machine, order);
    return { ...base, ...patch, ...(base.kind === 'piece' ? { parentItemId: patch.fhincd + order, unitRequiredMinutes: 1 + pick(200) } : {}),
      requiredMinutes: 1 + pick(400), alternateRank: pick(4) ? pick(20) : null, arrived: !!pick(4) } as Item;
  });
  return { items, pick };
}

it('gives every order the same predecessors as a board without marks', () => {
  fc.assert(fc.property(fc.integer(), seed => {
    const { items } = seeded(seed);
    const { predecessors } = forwardPlanningBoardPredecessors(items);
    const expected = forwardPlanningBoardPredecessors(items.filter(item => !isMark(item))).predecessors;
    expect(new Map([...predecessors].filter(([id]) => !id.startsWith('missing-')))).toEqual(expected);
    // Readiness counts a predecessor for one waiting group only.
    const groups = new Map<string, readonly string[]>();
    for (const ids of predecessors.values()) for (const id of ids) {
      expect(groups.get(id) ?? ids).toBe(ids);
      groups.set(id, ids);
    }
  }), { seed: 31122026, numRuns: 300 });
});

it('matches a fresh schedule while marks come, go and their neighbours change', () => {
  fc.assert(fc.property(fc.integer(), fc.array(fc.nat(100000), { minLength: 6, maxLength: 10 }), (seed, edits) => {
    const { items, pick } = seeded(seed);
    let options = { ...board(items), arrivalFilterEnabled: !!pick(2) };
    let state = planningBoardLayoutState(null, options), groups = group([...items]);
    let index = buildLaneIndex(options, groups);
    for (const n of edits) {
      const marks = items.filter(isMark), target = n % 2 && marks.length ? marks[n % marks.length]! : items[n % items.length]!;
      const current = options.items;
      const changed = n % 3 === 0 ? current.map(item => item.itemId === target.itemId && !isMark(item)
        ? { ...item, effectiveResourceCd: machines[(n / 3) % 3]!, alternateRank: n % 20 } : item)
        : current.some(item => item.itemId === target.itemId) ? current.filter(item => item.itemId !== target.itemId)
          : items.flatMap(item => current.find(value => value.itemId === item.itemId) ?? (item.itemId === target.itemId ? item : []));
      options = { ...options, items: changed };
      state = planningBoardLayoutState(state, options);
      const fresh = buildPlanningBoardGanttLayout(options);
      expect(state.layout).toEqual(fresh);
      groups = group([...changed], groups);
      index = index.update(options, groups);
      for (const { key, rows } of fresh.groups) {
        const actual = index.slice(key, 0, changed.length + 1).bars;
        const byId = new Map(rows[0]!.bars.map(bar => [bar.item.itemId, bar]));
        expect(actual).toHaveLength(byId.size);
        for (const bar of actual) expect(bar).toMatchObject({ start: byId.get(bar.item.itemId)!.start, end: byId.get(bar.item.itemId)!.end });
      }
    }
  }), { seed: 20261231, numRuns: 150 });
});
