import { describe, expect, it } from 'vitest';

import { addAlternatePart, alternateLane, alternatePartRanks, compareAlternateParts, type AlternatePart } from './planningBoardAlternateOrder';
import { planningBoardAutoOrder, planningBoardLaneOrder, planningBoardOrderMetrics } from './planningBoardAutoOrder';
import { buildForwardPlanningBoardGanttLayout, buildPlanningBoardGanttLayout } from './planningBoardGanttLayout';
import { mergeUnitOrderLane, planningBoardUnitOrder } from './planningBoardUnitOrder';

import type { GanttLayoutOptions } from './planningBoardGanttLayout';
import type { UnitOrderMethod } from './planningBoardUnitOrder';
import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const piece = (id: string, part: string, extra: Partial<GrindingPlanningBoardItem> = {}): GrindingPlanningBoardItem => ({
  itemId: id, kind: 'piece', itemRevision: id, version: 1, sourceRowId: id, parentItemId: `parent-${part}`,
  fseiban: id, fhincd: part, fhinmei: part, machineName: null, productNo: id, processOrder: '10',
  originalResourceCd: '021', effectiveResourceCd: null, originalDueDate: '2026-11-20', effectiveDueDate: null,
  originalRank: null, alternateRank: null, plannedQuantity: 1, requiredMinutes: 100, unitRequiredMinutes: 100,
  requiredMinutesKnown: true, lslhSurface: false, isCompleted: false, completedOpNos: [],
  progress: { completed: 0, total: 1, quantityKnown: true }, ...extra
});
const options = (items: GrindingPlanningBoardItem[]): GanttLayoutOptions => ({
  items: items.map((item, index) => ({ ...item, alternateRank: index + 1 })), resources: ['021', '022', '023'],
  allocation: 'alternate', view: 'resource', seibanOrder: items.map(item => item.fseiban),
  dailyHoursByResource: {}, today: '2026-11-11', now: new Date('2026-11-11T08:00:00+09:00'), scale: 14
});
const run = (input: GanttLayoutOptions, method: UnitOrderMethod, resources = ['021', '022'],
  overrides: Partial<Parameters<typeof planningBoardUnitOrder>[3]> = {}) => planningBoardUnitOrder(input, resources, method, {
  visibleItemIds: new Set(input.items.map(item => item.itemId)), canMoveResource: () => true, hasPendingSeiban: () => false, ...overrides
});

describe('planningBoardUnitOrder', () => {
  it('groups parts by earliest due, then first current occurrence; sorts pieces by due and current order', () => {
    const input = options([piece('a-late', 'A'), piece('b-first', 'B'), piece('a-early', 'A', { effectiveDueDate: '2026-11-12' }),
      piece('b-second', 'B'), piece('none', 'C', { originalDueDate: null })]);
    expect(run(input, 'group').proposal['021']).toEqual(['a-early', 'a-late', 'b-first', 'b-second', 'none']);
    const ties = options([piece('b', 'B'), piece('a', 'A'), piece('b2', 'B')]);
    expect(run(ties, 'group').proposal['021']).toEqual(['b', 'b2', 'a']);
  });

  it('takes one piece per part on each round and skips exhausted parts', () => {
    const input = options([piece('a1', 'A'), piece('a2', 'A'), piece('a3', 'A'), piece('b1', 'B'), piece('b2', 'B'), piece('c', 'C')]);
    expect(run(input, 'round').proposal['021']).toEqual(['a1', 'b1', 'c', 'a2', 'b2', 'a3']);
  });

  it.each(['group', 'round', 'balance'] as const)('keeps rows, ordinary split pieces, pins, special due and hidden bars at the same indices (%s)', method => {
    const input = options([piece('a1', 'A'), piece('row', 'R', { kind: 'row' }), piece('b1', 'B'),
      piece('pin', 'P', { orderPinned: true }), piece('a2', 'A'),
      piece('special', 'S', { specialDue: { kind: 'today', expiresAt: '2026-11-11T10:00:00Z' } }),
      piece('split', 'T', { unitRequiredMinutes: undefined }), piece('hidden', 'H'), piece('b2', 'B'),
      piece('other', 'X', { originalResourceCd: '023' }), piece('done', 'D', { isCompleted: true })]);
    const result = run(input, method, ['021', '022'], { visibleItemIds: new Set(input.items.filter(item => item.itemId !== 'hidden').map(item => item.itemId)) });
    // Special-due sorting is part of the current lane order.
    const current = run(input, 'group', [] as string[]).proposal['021']!;
    for (const id of ['row', 'pin', 'special', 'split', 'hidden']) expect(result.proposal['021']!.indexOf(id)).toBe(current.indexOf(id));
    expect(result.proposal['023']).toEqual(['other']);
    expect(Object.values(result.proposal).flat()).not.toContain('done');
    expect(Object.values(result.proposal).flat().sort()).toEqual(input.items.filter(item => !item.isCompleted).map(item => item.itemId).sort());
  });

  it('assigns whole parts by due then total minutes, balancing fixed load and breaking ties toward the upper machine', () => {
    const input = options([piece('small', 'S', { unitRequiredMinutes: 20 }), piece('large1', 'L', { unitRequiredMinutes: 60 }),
      piece('large2', 'L', { unitRequiredMinutes: 60 }), piece('urgent', 'U', { originalDueDate: '2026-11-12', unitRequiredMinutes: 30 }),
      piece('fixed', 'F', { kind: 'row', originalResourceCd: '022', requiredMinutes: 50 })]);
    const result = run(input, 'balance');
    expect(result.proposal).toMatchObject({ '021': ['urgent', 'large1', 'large2'], '022': ['fixed', 'small'] });
    expect(result.resourceChanges).toEqual([{ itemId: 'small', resourceCd: '022', previousResourceCd: '021' }]);
  });

  it('includes setup once per assigned part and uses the destination machine setup time', () => {
    const input = options([piece('a', 'A', { unitRequiredMinutes: 10 }), piece('b', 'B', { unitRequiredMinutes: 20 }), piece('c', 'C', { unitRequiredMinutes: 5 })]);
    input.resourceMinutes = { ownSourceResourceCds: ['021', '022'], values: [
      { resourceCd: '021', fhincd: 'A', setupMinutes: 100 }, { resourceCd: '022', fhincd: 'A', setupMinutes: 100 }
    ] } as GanttLayoutOptions['resourceMinutes'];
    expect(run(input, 'balance').proposal).toMatchObject({ '021': ['a'], '022': ['b', 'c'] });
  });

  it('charges the setup of the chosen destination rather than the other machine', () => {
    const input = options([piece('fixed', 'F', { kind: 'row', requiredMinutes: 50 }), piece('a', 'A', { unitRequiredMinutes: 10 }),
      piece('b', 'B', { unitRequiredMinutes: 30 }), piece('c', 'C', { unitRequiredMinutes: 5 })]);
    input.resourceMinutes = { ownSourceResourceCds: ['021', '022'], values: [
      { resourceCd: '021', fhincd: 'A', setupMinutes: 100 }, { resourceCd: '022', fhincd: 'A', setupMinutes: 0 }
    ] } as GanttLayoutOptions['resourceMinutes'];
    expect(run(input, 'balance').proposal).toMatchObject({ '021': ['fixed'], '022': ['a', 'b', 'c'] });
  });

  it('includes the current setup duration of fixed unit bars in initial machine load', () => {
    const input = options([piece('fixed', 'F', { orderPinned: true, unitRequiredMinutes: 5 }),
      piece('a', 'A', { unitRequiredMinutes: 60 }), piece('b', 'B', { unitRequiredMinutes: 10 })]);
    input.resourceMinutes = { ownSourceResourceCds: ['021'], values: [{ resourceCd: '021', fhincd: 'F', setupMinutes: 100 }] } as GanttLayoutOptions['resourceMinutes'];
    expect(run(input, 'balance').proposal).toMatchObject({ '021': ['fixed'], '022': ['a', 'b'] });
  });

  it.each(['fixed', 'movable'] as const)('counts per-interval setup for %s operation-split pieces when balancing', (kind) => {
    const fixed = kind === 'fixed';
    const input = options([
      piece('piece:p', 'P', { pieceId: 'p', orderPinned: fixed, unitRequiredMinutes: 1,
        opRange: { fromOpNo: 1, toOpNo: 1 }, setupMinutes: 50 }),
      piece('pieceops:p:2', 'P', { pieceId: 'p', orderPinned: fixed, unitRequiredMinutes: 1,
        opRange: { fromOpNo: 2, toOpNo: 2 }, setupMinutes: 60 }),
      piece('candidate', 'C', { unitRequiredMinutes: 20 }),
      piece('fixed-other', 'F', { originalResourceCd: '022', kind: 'row', requiredMinutes: 30 })
    ]);
    // No own part values: split intervals use their projected setup, on either machine.
    expect(run(input, 'balance').proposal).toMatchObject({ '021': ['piece:p', 'pieceops:p:2'], '022': ['fixed-other', 'candidate'] });
  });

  it('omits setup between same-product lots but includes each consecutive interval in the fixed load', () => {
    const input = options([
      piece('piece:p', 'P', { pieceId: 'p', orderPinned: true, unitRequiredMinutes: 1,
        opRange: { fromOpNo: 1, toOpNo: 1 }, setupMinutes: 5 }),
      piece('piece:q', 'P', { pieceId: 'q', orderPinned: true, unitRequiredMinutes: 1,
        opRange: { fromOpNo: 1, toOpNo: 1 }, setupMinutes: 500 }),
      piece('candidate', 'C', { unitRequiredMinutes: 10 }),
      piece('fixed-other', 'F', { originalResourceCd: '022', kind: 'row', requiredMinutes: 20 })
    ]);
    expect(run(input, 'balance').proposal).toMatchObject({ '021': ['piece:p', 'piece:q', 'candidate'], '022': ['fixed-other'] });
  });

  it('combines movable siblings from both machines into the same part assignment', () => {
    const input = options([piece('a1', 'A'), piece('b', 'B', { unitRequiredMinutes: 20 }), piece('a2', 'A', { originalResourceCd: '022' })]);
    expect(run(input, 'balance').proposal).toMatchObject({ '021': ['a1', 'a2'], '022': ['b'] });
  });

  it('keeps forbidden and pending-seiban pieces on their machines and counts their processing load', () => {
    const input = options([piece('blocked', 'A', { unitRequiredMinutes: 150 }), piece('pending', 'B', { unitRequiredMinutes: 150 }), piece('move', 'C')]);
    const result = run(input, 'balance', ['021', '022'], {
      canMoveResource: item => item.itemId !== 'blocked', hasPendingSeiban: fseiban => fseiban === 'pending'
    });
    expect(result.proposal).toMatchObject({ '021': ['blocked', 'pending'], '022': ['move'] });
    expect(result.resourceChanges.map(change => change.itemId)).toEqual(['move']);
  });

  it('can receive a part on an initially empty machine without duplicating or dropping pieces', () => {
    const input = options([piece('a1', 'A'), piece('b1', 'B'), piece('a2', 'A'), piece('b2', 'B')]);
    const result = run(input, 'balance');
    expect(result.proposal).toMatchObject({ '021': ['a1', 'a2'], '022': ['b1', 'b2'] });
    expect(result.resourceChanges).toHaveLength(2);
    expect(run(input, 'group', ['021']).resourceChanges).toEqual([]);
  });

  it('retains enough pieces above a fixed bar to preserve its index when balancing would drain that lane', () => {
    const input = options([piece('a', 'A'), piece('row', 'R', { kind: 'row', requiredMinutes: 1000 })]);
    expect(run(input, 'balance').proposal).toMatchObject({ '021': ['a', 'row'], '022': [] });
  });

  it.each(['group', 'round', 'balance'] as const)('is deterministic and does not mutate inputs (%s)', method => {
    const input = options([piece('b1', 'B'), piece('a1', 'A'), piece('b2', 'B'), piece('a2', 'A')]);
    const original = structuredClone(input);
    expect(run(input, method)).toEqual(run(input, method));
    expect(input).toEqual(original);
  });

  it('counts bars with positive setup segments rather than fragments, and grouping reduces setups', () => {
    const input = options([piece('a1', 'A'), piece('b', 'B'), piece('a2', 'A')]);
    input.resourceMinutes = { ownSourceResourceCds: ['021'], values: [
      { resourceCd: '021', fhincd: 'A', setupMinutes: 15 }, { resourceCd: '021', fhincd: 'B', setupMinutes: 20 }
    ] } as GanttLayoutOptions['resourceMinutes'];
    expect(planningBoardOrderMetrics(buildForwardPlanningBoardGanttLayout(input), true).setupCount).toBe(3);
    expect(planningBoardOrderMetrics(buildForwardPlanningBoardGanttLayout({ ...input, laneOrder: run(input, 'group').proposal }), true).setupCount).toBe(2);
    expect(planningBoardOrderMetrics({ groups: [{ rows: [{ bars: [{ tone: 'planned', setupSegments: [{ start: 0, end: 1 }, { start: 2, end: 3 }] },
      { tone: 'planned', setupSegments: [{ start: 0, end: 0 }] }] }] }] } as Parameters<typeof planningBoardOrderMetrics>[0], true).setupCount).toBe(1);
  });
});

describe('mergeUnitOrderLane', () => {
  it('keeps hidden items in place, drops moved-out pieces and appends moved-in pieces', () => {
    expect(mergeUnitOrderLane(['a', 'h1', 'b', 'c', 'h2'], ['a', 'b', 'c'], ['c', 'a'])).toEqual(['c', 'h1', 'a', 'h2']);
    expect(mergeUnitOrderLane(['h1', 'a', 'h2'], ['a'], ['x', 'a', 'y'])).toEqual(['h1', 'x', 'h2', 'a', 'y']);
  });
});

describe('cutting alternate selection', () => {
  const unit = (name: string, position: number, resource = '021', extra: Partial<GrindingPlanningBoardItem> = {}) =>
    piece(name + position + resource, name, {
      fseiban: name, productNo: name, piecePosition: position, originalResourceCd: resource, ...extra
    });
  const key = (name: string, resource = '021') => JSON.stringify([name, name, name, resource]);

  it('omits unchecked and unregistered grinding bars from all layouts and automatic orders', () => {
    const items = ['021', '305'].flatMap(cd => ['A', 'B', 'C'].map(name => unit(name, 1, cd)));
    const input: GanttLayoutOptions = {
      ...options(items), category: 'all', resourceCategories: { '021': 'cutting', '305': 'grinding' },
      processStates: {
        grinding: { registeredFseibans: ['A', 'C'], uncheckedFseibans: ['A'], alternatePartKeys: [] },
        cutting: { registeredFseibans: ['A', 'B'], uncheckedFseibans: [], alternatePartKeys: [] }
      }
    };
    const expected = { '021': ['A1021', 'B1021'], '305': ['C1305'] };
    expect(planningBoardLaneOrder(input)).toEqual(expected);
    expect(planningBoardAutoOrder(input, new Set())).toEqual(expected);
    for (const mode of ['forward', 'backward'] as const) {
      const { groups } = buildPlanningBoardGanttLayout({ ...input, mode });
      for (const [cd, order] of Object.entries(expected)) {
        expect(groups.find(group => group.resource === cd)!.rows.flatMap(row => row.bars.map(bar => bar.item.itemId))).toEqual(order);
      }
    }
  });

  it('uses the order and alternate selection of each machine in all views', () => {
    const items = ['021', '305'].flatMap(cd => [unit('A', 1, cd), unit('A', 2, cd), unit('B', 1, cd), unit('B', 2, cd)]);
    const input: GanttLayoutOptions = {
      ...options(items), items, category: 'all', resourceCategories: { '021': 'cutting', '305': 'grinding' }, seibanOrder: ['A', 'B'],
      processStates: {
        grinding: { registeredFseibans: ['A', 'B'], uncheckedFseibans: [], alternatePartKeys: [] },
        cutting: { registeredFseibans: ['B', 'A'], uncheckedFseibans: [], alternatePartKeys: [key('A'), key('B')] }
      }
    };
    const expected = { '021': ['B1021', 'A1021', 'B2021', 'A2021'], '305': ['A1305', 'A2305', 'B1305', 'B2305'] };
    expect(planningBoardLaneOrder(input)).toEqual(expected);
    for (const mode of ['forward', 'backward'] as const) {
      const { groups } = buildPlanningBoardGanttLayout({ ...input, mode });
      for (const [cd, order] of Object.entries(expected)) {
        expect(groups.find(group => group.resource === cd)!.rows.flatMap(row => row.bars.map(bar => bar.item.itemId))).toEqual(order);
      }
    }
  });

  it('sorts checked parts by saved position then unchecked parts by product', () => {
    const parts = new Map<string, AlternatePart>();
    for (const name of ['C', 'A', 'B', 'D']) addAlternatePart(parts, unit(name, 1, '021', { fseiban: 'A' }), '021');
    const ranks = alternatePartRanks(['D', 'B'].map(name => JSON.stringify(['A', name, name, '021'])));
    expect([...parts.values()].sort((a, b) => compareAlternateParts(a, b, ranks)).map(part => part.item.fhincd))
      .toEqual(['D', 'B', 'A', 'C']);
  });

  it('applies the saved part order within each seiban in every round', () => {
    const items = [1, 2].flatMap(pos => [unit('A', pos), unit('B', pos, '021', { fseiban: 'A' }), unit('C', pos)]);
    const ranks = new Map([['A', 0], ['C', 1]]);
    const b = JSON.stringify(['A', 'B', 'B', '021']);
    const ids = (keys: string[]) => alternateLane(items, '021', ranks, alternatePartRanks(keys), () => true)
      .map(item => item.itemId.slice(0, 2));
    expect(ids([key('C'), key('A'), b])).toEqual(['A1', 'B1', 'C1', 'A2', 'B2', 'C2']);
    expect(ids([key('C'), b, key('A')])).toEqual(['B1', 'A1', 'C1', 'B2', 'A2', 'C2']);
  });

  it('moves manually ranked unchecked pieces behind the checked parts', () => {
    const input = options([unit('A', 1), unit('A', 2), unit('B', 1), unit('B', 2), unit('X', 1), unit('Y', 1)]);
    input.items = input.items.map((item, i) => ({ ...item, alternateRank: [2, 3, 5, 6, 1, 4][i]! }));
    input.seibanOrder = ['A', 'B', 'X', 'Y'];
    input.category = 'cutting';
    input.alternatePartKeys = [key('B'), key('A')];
    const current = planningBoardLaneOrder(input)['021']!;
    expect(current.map(id => id.slice(0, 2))).toEqual(['A1', 'B1', 'A2', 'B2', 'X1', 'Y1']);
    expect(buildForwardPlanningBoardGanttLayout(input).groups[0]!.rows[0]!.bars.map(bar => bar.item.itemId)).toEqual(current);
  });

  it.each([
    [['A1'], ['B1', 'C1', 'A2', 'B2', 'C2', 'A3', 'B3', 'C3']],
    [['A1', 'A2'], ['B1', 'C1', 'B2', 'C2', 'A3', 'B3', 'C3']],
    [['A1', 'B1', 'C1', 'A2'], ['B2', 'C2', 'A3', 'B3', 'C3']]
  ])('uses the remaining serial numbers after completing %j', (done, expected) => {
    const seibanOrder = ['A', 'B', 'C'];
    const input = options(seibanOrder.flatMap(name => [1, 2, 3].map(position =>
      unit(name, position, '021', { isCompleted: done.includes(name + position) }))));
    const layout = buildForwardPlanningBoardGanttLayout({ ...input, category: 'cutting',
      seibanOrder, alternatePartKeys: seibanOrder.map(name => key(name)) });
    expect(layout.groups[0]!.rows[0]!.bars.map(bar => bar.item.itemId.slice(0, 2))).toEqual(expected);
  });

  it('falls back to the current unit order when positions are missing', () => {
    const items = [unit('A', 2), unit('A', 1), unit('B', 2), unit('B', 1)].map(item => ({ ...item, piecePosition: undefined }));
    const result = alternateLane(items, '021', new Map(), alternatePartRanks([key('A'), key('B')]), () => true);
    expect(result).toEqual([items[0], items[2], items[1], items[3]]);
  });

  it('keeps a setup mark in its slot while the other pieces alternate', () => {
    const input = options([unit('B', 1, '021', { mountedResourceCd: '021' }), unit('A', 1), unit('A', 2),
      unit('B', 2), unit('C', 1, '021', { mountedResourceCd: '022' })]);
    const layout = buildForwardPlanningBoardGanttLayout({ ...input, category: 'cutting',
      seibanOrder: ['A', 'B', 'C'], alternatePartKeys: [key('A'), key('B'), key('C')] });
    const bars = layout.groups[0]!.rows[0]!.bars;
    expect(bars.map(bar => bar.item.itemId.slice(0, 2))).toEqual(['B1', 'A1', 'C1', 'A2', 'B2']);
    expect(bars.find(bar => bar.mountedHead)?.item.itemId).toBe('B1021');
  });

  it('keeps ranked rows on an unchanged lane even when process precedence changes placement', () => {
    const input = options([unit('B', 1), unit('A', 1), unit('X', 2, '022', { processOrder: '20', parentItemId: 'later' }),
      unit('X', 1, '022'), unit('Y', 1, '022')]);
    const layout = buildForwardPlanningBoardGanttLayout({ ...input, category: 'cutting',
      seibanOrder: ['A', 'B', 'X', 'Y'], alternatePartKeys: [key('A'), key('B')] });
    const [changed, unchanged] = layout.groups.map(group => group.rows[0]!.bars);
    expect(changed!.map(bar => bar.item.fseiban)).toEqual(['A', 'B']);
    expect(unchanged!.map(bar => bar.item.itemId)).toEqual(['X2022', 'X1022', 'Y1022']);
    expect(unchanged![0]!.start!).toBeGreaterThan(unchanged![1]!.start!);
    expect(unchanged!.every(bar => bar.alternateIndex == null)).toBe(true);
  });

  it('uses the preview setup head when checked units are already in order', () => {
    const mounted = { mountedResourceCd: '021' };
    const input = options([unit('X', 1, '021', mounted), unit('Y', 1, '021', mounted), unit('A', 1), unit('B', 1)]);
    const layout = buildForwardPlanningBoardGanttLayout({ ...input, category: 'cutting',
      laneOrder: { '021': ['Y1021', 'X1021', 'A1021', 'B1021'] }, alternatePartKeys: [key('A'), key('B')] });
    const bars = layout.groups[0]!.rows[0]!.bars;
    expect(bars.find(bar => bar.mountedHead)?.item.itemId).toBe('Y1021');
    expect(bars.every(bar => bar.alternateIndex == null)).toBe(true);
  });

  it('cycles unequal units in drawer order across selected slots on each lane', () => {
    const input = options([
      unit('C', 2), unit('B', 1), unit('A', 3), unit('X', 1), unit('C', 1), unit('A', 1),
      unit('Y', 1), unit('A', 2), unit('D', 1), unit('B', 2, '022'), unit('A', 1, '022')
    ]);
    const layout = buildForwardPlanningBoardGanttLayout({
      ...input, category: 'cutting', seibanOrder: ['X', 'A', 'Y', 'B', 'C', 'D'],
      alternatePartKeys: [key('C'), key('B'), key('A'), key('A', '022')]
    });
    const ids = (resource: string) => layout.groups.find(group => group.resource === resource)!.rows[0]!.bars
      .map(bar => bar.item.itemId.slice(0, 2));
    expect(ids('021')).toEqual(['A1', 'B1', 'C1', 'A2', 'C2', 'A3', 'X1', 'Y1', 'D1']);
    expect(ids('022')).toEqual(['A1', 'B2']);
  });

  it('places the checked parts at the front of the lane and keeps unchecked units in order', () => {
    const items = [unit('A', 1), unit('A', 2), unit('X', 1), unit('B', 1), unit('B', 2), unit('Y', 1)];
    const ranks = new Map([['A', 0], ['X', 1], ['B', 2], ['Y', 3]]);
    const ids = (lane: readonly GrindingPlanningBoardBar[]) => lane.map(item => item.itemId.slice(0, 2));
    expect(ids(alternateLane(items, '021', ranks, alternatePartRanks([key('A'), key('B')]), () => true)))
      .toEqual(['A1', 'B1', 'A2', 'B2', 'X1', 'Y1']);
    const dragged = [items[5]!, ...items.slice(0, 5)];
    expect(ids(alternateLane(dragged, '021', ranks, alternatePartRanks([key('A'), key('B')]), () => true)))
      .toEqual(['A1', 'B1', 'A2', 'B2', 'Y1', 'X1']);
  });

  it('continues the checked block past a pinned unchecked unit', () => {
    const items = [unit('X', 1), unit('Y', 1, '021', { orderPinned: true }), unit('A', 1), unit('A', 2), unit('B', 1), unit('B', 2)];
    const result = alternateLane(items, '021', new Map([['A', 0], ['B', 1]]), alternatePartRanks([key('A'), key('B')]), () => true);
    expect(result.map(item => item.itemId.slice(0, 2))).toEqual(['A1', 'Y1', 'B1', 'A2', 'B2', 'X1']);
  });

  it('keeps operation ranges together and separates identical part codes by product and seiban', () => {
    const items = [
      unit('A', 2), unit('C', 1, '021', { fhincd: 'A' }),
      unit('B', 1, '021', { fseiban: 'A', fhincd: 'A' }),
      ...[2, 1].map(op => unit('A', 1, '021', { itemId: 'op' + op, pieceId: 'a', opRange: { fromOpNo: op, toOpNo: op } }))
    ];
    const selected = alternatePartRanks(items.map(item => JSON.stringify([item.fseiban, item.fhincd, item.productNo, '021'])));
    const result = alternateLane(items, '021', new Map([['A', 0], ['C', 1]]), selected, () => true);
    expect(result.map(item => item.itemId)).toEqual(['op1', 'op2', 'B1021', 'C1021', 'A2021']);
  });

  it('keeps all fixed, hidden, non-unit and test slots while cycling the remaining pieces', () => {
    const items = [
      unit('A', 1), unit('X', 1, '021', { orderPinned: true }), unit('Y', 1, '021', { entered: true }),
      unit('A', 2), unit('Z', 1, '021', { specialDue: { kind: 'today', expiresAt: '2026-12-21' } }),
      unit('H', 1), unit('N', 1, '021', { unitRequiredMinutes: undefined }),
      { itemId: 'test', kind: 'test' } as GrindingPlanningBoardBar, unit('B', 1)
    ];
    const result = alternateLane(items, '021', new Map([['A', 0], ['B', 1]]),
      alternatePartRanks([key('A'), key('B')]), item => item.fseiban !== 'H');
    expect(result).toEqual([items[0], items[1], items[2], items[8], ...items.slice(4, 8), items[3]]);
  });
});
