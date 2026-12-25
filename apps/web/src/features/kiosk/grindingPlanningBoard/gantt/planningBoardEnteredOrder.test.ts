import { describe, expect, it, vi } from 'vitest';

import { planningBoardEnteredOrderActions } from '../planningBoardEnteredOrderActions';
import { applyOptimisticOverride } from '../planningBoardPageModel';
import { sortGrindingPlanningBoardItems, sortMixedPlanningBoardLane } from '../sortGrindingPlanningBoardItems';

import { planningBoardLaneOrder } from './planningBoardAutoOrder';
import { planEnteredOrder } from './planningBoardEnteredOrder';
import { forwardDropInLane } from './planningBoardForwardDrop';

import type { EnteredOrderAction , EnteredOrderPatch } from './planningBoardEnteredOrder';
import type { GanttBar } from './planningBoardGanttLayout';
import type { PlanningBoardWrite } from '../usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardOverridesRequest, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

const piece = (itemId: string, alternateRank: number | null, extra: Partial<GrindingPlanningBoardItem> = {}): GrindingPlanningBoardItem => ({
  itemId, kind: 'piece', itemRevision: 'v1', version: 1, sourceRowId: 'source',
  fseiban: 'S1', fhincd: 'P1', fhinmei: '部品', machineName: null, productNo: '1', processOrder: '10',
  originalResourceCd: '021', effectiveResourceCd: '021', originalDueDate: '2026-12-01', effectiveDueDate: '2026-12-01',
  originalRank: null, alternateRank, plannedQuantity: 1, requiredMinutes: 60, lslhSurface: false, requiredMinutesKnown: true,
  isCompleted: false, progress: { completed: 0, total: 1, quantityKnown: true }, ...extra
});
const special = { kind: 'today' as const, expiresAt: '2026-12-31T00:00:00Z' };
const testBar: GrindingPlanningBoardTestBar = { itemId: 'test:t', kind: 'test', itemRevision: 'v1', version: 1, isCompleted: false,
  name: 'テスト', sequence: 1, resourceCd: '021', minutes: 30, alternateRank: 2, completedAt: null, deletedAt: null };
const laneOrder = (items: readonly GrindingPlanningBoardBar[]) => planningBoardLaneOrder({
  items: items.filter(item => item.kind !== 'test'), testBars: items.filter(item => item.kind === 'test'),
  seibanOrder: ['S1'], allocation: 'alternate'
});
function apply(items: readonly GrindingPlanningBoardBar[], action: EnteredOrderAction, only = true) {
  const patches = planEnteredOrder(items, laneOrder(items), action, only);
  expect(patches).not.toBeNull();
  return items.map(item => {
    const change = patches?.find(patch => patch.itemId === item.itemId);
    if (!change) return item;
    return item.kind === 'test' ? { ...item, alternateRank: change.alternateRank ?? item.alternateRank }
      : applyOptimisticOverride(item, { ...change, itemRevision: item.itemRevision });
  });
}

describe('entered rank band', () => {
  it('sorts entered pieces by rank ahead of special due, and keeps the previous mixed order without marks', () => {
    const a = piece('a', 1, { entered: true });
    const b = piece('b', 3, { entered: true, specialDue: special });
    const c = piece('c', 1, { specialDue: special });
    const d = piece('d', 4);
    expect(sortGrindingPlanningBoardItems([d, c, b, a], ['S1'], 'resource', 'alternate').map(item => item.itemId)).toEqual(['a', 'b', 'c', 'd']);
    expect(sortMixedPlanningBoardLane([c, a, b, d, testBar]).map(item => item.itemId)).toEqual(['a', 'test:t', 'b', 'c', 'd']);
    expect(sortMixedPlanningBoardLane([c, piece('old', 1), d, testBar]).map(item => item.itemId)).toEqual(['c', 'old', 'test:t', 'd']);
  });

  it('places, removes and swaps single pieces without changing an unrelated ranked lane', () => {
    const a = piece('a', 1, { entered: true });
    const b = piece('b', 1, { entered: true, effectiveResourceCd: '022' });
    const c = piece('c', 3);
    const items = [a, b, c, testBar];
    const replace = { resource: '022', targetId: 'b', placement: 'before' as const, replace: true };
    const swapped = apply(items, { kind: 'drop', ids: ['a'], drop: replace });
    expect(laneOrder(swapped)).toEqual({ '021': ['b', 'test:t', 'c'], '022': ['a'] });
    const replaced = apply(items, { kind: 'drop', ids: ['c'], drop: replace });
    expect(replaced.find(item => item.itemId === 'b')).toMatchObject({ entered: false, effectiveResourceCd: '022', alternateRank: null });
    expect(laneOrder(replaced)).toEqual({ '021': ['a', 'test:t'], '022': ['c', 'b'] });
    expect(apply(items, { kind: 'remove', ids: ['a', 'test:t'] })[0]).toMatchObject({ entered: false, effectiveResourceCd: '021', alternateRank: null });
    expect(planEnteredOrder(items, laneOrder(items), { kind: 'remove', ids: ['test:t'] }, true)).toEqual([]);
  });

  it('appends a batch to an empty lane and repeats same-lot pieces before earlier due dates in other lots', () => {
    const a = piece('a', 1, { entered: true });
    const b = piece('b', 2, { entered: true });
    const same = piece('same', 3);
    const other = piece('other', 5, { fseiban: 'S2', effectiveDueDate: '2026-11-01' });
    const items = [a, b, same, other];
    const again = apply(items, { kind: 'again', ids: ['b', 'a'] });
    expect(laneOrder(again)['021']).toEqual(['a', 'b', 'same', 'other']);
    expect(again.slice(2).map(item => item.kind === 'piece' && item.entered)).toEqual([true, true]);
    const moved = apply(items, { kind: 'drop', ids: ['same', 'other'], drop: { resource: '022', targetId: null, placement: 'after' } });
    expect(laneOrder(moved)['022']).toEqual(['same', 'other']);
  });

  it('uses the visible neighbours for the 「全部」 boundary and the saved lane for the inserted rank', () => {
    const a = piece('a', 1, { entered: true });
    const b = piece('b', 2, { entered: true });
    const c = piece('c', 3);
    const d = piece('d', 4);
    const items = [a, b, c, d];
    const drop = (id: string, targetId: string, placement: 'before' | 'after', visibleIds?: string[]) =>
      ({ kind: 'drop' as const, ids: [id], drop: { resource: '021', targetId, placement, visibleIds } });
    const intoEntered = apply(items, drop('c', 'b', 'before', ['d', 'a', 'b', 'c']), false);
    expect(intoEntered[2]).toMatchObject({ entered: true, alternateRank: 2 });
    expect(laneOrder(intoEntered)['021']).toEqual(['a', 'c', 'b', 'd']);
    const intoRest = apply(items, drop('a', 'd', 'after'), false);
    expect(intoRest[0]).toMatchObject({ entered: false });
    expect(laneOrder(intoRest)['021']).toEqual(['b', 'c', 'd', 'a']);
    expect(planEnteredOrder(items, laneOrder(items), drop('d', 'b', 'after'), false)).toBeNull();
    expect(apply(items, drop('a', 'b', 'after'), false)[0]).toMatchObject({ entered: true });
  });

  it('enters an undivided row and repeats it like a piece', () => {
    const items = [piece('row', 1, { kind: 'row', entered: true }), piece('next', 2, { kind: 'row' })];
    expect(apply(items, { kind: 'drop', ids: ['next'], drop: { resource: '021', targetId: 'row', placement: 'before' } })[1])
      .toMatchObject({ entered: true, alternateRank: 1 });
    expect(apply(items, { kind: 'again', ids: ['row'] })[1]).toMatchObject({ entered: true });
  });

  it('clamps a test dropped into the remaining queue to the end of the entered queue', () => {
    const items = [piece('a', 1, { entered: true }), { ...testBar, alternateRank: 1 }, piece('b', 2, { entered: true }), piece('c', 3), piece('d', 4)];
    const moved = apply(items, { kind: 'drop', ids: ['test:t'], drop: { resource: '021', targetId: 'd', placement: 'after' } }, false);
    expect(laneOrder(moved)['021']).toEqual(['a', 'b', 'test:t', 'c', 'd']);
  });

  it('only chooses replacement in the middle 30–70% for one piece in 「入れた分」', () => {
    const source = { item: piece('source', null), start: 0, end: 1, resource: '021' } as GanttBar;
    const bar = { item: piece('target', 1, { entered: true }), start: 0, end: 1, resource: '022' } as GanttBar;
    const lane = { resource: '022', bars: [bar] };
    const drop = (x: number, ids = ['source'], mode: 'all' | 'only' = 'only') =>
      forwardDropInLane(x, source, lane, [lane], 0, 102, new Set(ids), mode);
    expect(drop(50)).toMatchObject({ bar, replace: true });
    expect(drop(20)).toMatchObject({ bar, placement: 'before' });
    expect(drop(80)).toMatchObject({ bar, placement: 'after' });
    expect(drop(50, ['source', 'other'])?.replace).toBeUndefined();
    expect(drop(50, ['source'], 'all')?.replace).toBeUndefined();
  });

  it('drops an entered piece into a 6,000-bar lane with a missing first rank using only a few patches', () => {
    const rest = Array.from({ length: 5999 }, (_, i) => piece(String(i), i + 2));
    const items = [piece('entered', 1, { entered: true }), ...rest];
    const order = { '021': items.map(item => item.itemId) };
    const patches = planEnteredOrder(items, order, { kind: 'drop', ids: ['entered'],
      drop: { resource: '021', targetId: '4', placement: 'after' } }, false)!;
    expect(patches.length).toBeLessThanOrEqual(30);
    expect(patches).toContainEqual(expect.objectContaining({ itemId: 'entered', entered: false }));
    const changes = new Map(patches.map(patch => [patch.itemId, patch]));
    const updated = items.map(item => {
      const patch = changes.get(item.itemId);
      return patch ? applyOptimisticOverride(item, { ...patch, itemRevision: item.itemRevision }) : item;
    });
    const expected = rest.map(item => item.itemId);
    expected.splice(5, 0, 'entered');
    expect(laneOrder(updated)['021']).toEqual(expected);
  });

  it('does not rerank the 1,060 unentered neighbours when entering the first piece', () => {
    const items = Array.from({ length: 1061 }, (_, index) => piece(String(index), index + 1));
    expect(planEnteredOrder(items, laneOrder(items), { kind: 'drop', ids: ['1060'],
      drop: { resource: '021', targetId: null, placement: 'after' } }, true))
      .toEqual([{ itemId: '1060', entered: true, alternateRank: 1 }]);
  });

  it('submits a two-machine replacement and its undo in one request each', async () => {
    let items = [piece('a', 7), piece('b', 1, { entered: true, effectiveResourceCd: '022' })];
    const writes: PlanningBoardWrite[] = [];
    let previous: EnteredOrderPatch[] = [];
    const save = vi.fn(async (request: GrindingPlanningBoardOverridesRequest) => {
      items = items.map(item => {
        const change = request.items.find(entry => entry.itemId === item.itemId);
        return change ? applyOptimisticOverride(item, change) : item;
      });
      return { sourceRevision: 'next', items };
    });
    const actions = planningBoardEnteredOrderActions({
      only: true, disabled: false, tests: { bars: [], accept: vi.fn() } as never,
      currentItems: () => items, save, enqueue: write => { writes.push(write); return true; }, seibanOrder: ['S1'],
      canMoveResource: () => true, hasPendingSeiban: () => false, remember: patches => { previous = patches; }, notify: vi.fn()
    });
    actions.commit({ kind: 'drop', ids: ['a'], drop: { resource: '022', targetId: 'b', placement: 'before', replace: true } });
    expect(writes).toHaveLength(1);
    expect(writes[0]!.apply({ items, order: [], uncheckedFseibans: [] }).items).toMatchObject([
      { itemId: 'a', entered: true, effectiveResourceCd: '022', alternateRank: 1 },
      { itemId: 'b', entered: false, effectiveResourceCd: '022', alternateRank: null }
    ]);
    const context = { item: (item: GrindingPlanningBoardItem) => item, sourceRevision: 'board', laneGuard: () => ({}) };
    const saved = await writes[0]!.save(context);
    writes[0]!.onSaved?.(saved);
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]?.[0]).toMatchObject({ entryOrder: true, items: [{ overrideVersion: 1 }, { overrideVersion: 1 }] });
    actions.undo(previous, vi.fn());
    await writes[1]!.save({ ...context, sourceRevision: 'next' });
    expect(save).toHaveBeenCalledTimes(2);
    expect(items).toMatchObject([
      { itemId: 'a', entered: false, effectiveResourceCd: '021', alternateRank: 7 },
      { itemId: 'b', entered: true, effectiveResourceCd: '022', alternateRank: 1 }
    ]);
  });
});

it('repeats only the same process of the part', () => {
  const items = [piece('a', 1, { entered: true }), piece('other', null, { processOrder: '20', effectiveDueDate: '2026-11-01' })];
  expect(planEnteredOrder(items, laneOrder(items), { kind: 'again', ids: ['a'] }, true)).toEqual([]);
});

it('keeps an ordinary drop before a test bar ordinary while the lane has no entered piece', () => {
  const items = [piece('a', 1), testBar, piece('b', 3)];
  expect(planEnteredOrder(items, laneOrder(items), { kind: 'drop', ids: ['b'],
    drop: { resource: '021', targetId: testBar.itemId, placement: 'before' } }, false)).toBeNull();
});

describe('moving a test bar to the other machine', () => {
  const items = [piece('a', 1, { entered: true }), piece('b', 1, { entered: true, effectiveResourceCd: '022' }), { ...testBar, alternateRank: 2 }];
  const drop = { resource: '022', targetId: 'b', placement: 'before' as const };
  it.each([true, false])('patches the resource and rank (only=%s)', only => {
    expect(planEnteredOrder(items, laneOrder(items), { kind: 'drop', ids: ['test:t'], drop }, only)).toEqual(expect.arrayContaining([
      { itemId: 'test:t', resourceCd: '022', alternateRank: 1 }, { itemId: 'b', alternateRank: 2 }]));
  });
  it('previews the resource and remembers the old one for undo', () => {
    const writes: PlanningBoardWrite[] = [];
    const remember = vi.fn();
    const previewRanks = vi.fn(() => vi.fn());
    const actions = planningBoardEnteredOrderActions({
      only: true, disabled: false, tests: { bars: [testBar], accept: vi.fn(), previewRanks } as never,
      currentItems: () => items.filter(item => item.kind !== 'test'), savedTests: new Map(),
      save: vi.fn(), enqueue: write => { writes.push(write); return true; }, seibanOrder: ['S1'],
      canMoveResource: () => true, hasPendingSeiban: () => false, remember, notify: vi.fn()
    });
    actions.commit({ kind: 'drop', ids: ['test:t'], drop });
    expect(previewRanks).toHaveBeenCalledWith(new Map([['test:t', { alternateRank: 1, resourceCd: '022' }]]));
    writes[0]!.onSaved?.({ sourceRevision: 'x', items: [] } as never);
    expect(remember).toHaveBeenCalledWith(expect.arrayContaining([{ itemId: 'test:t', alternateRank: 2, resourceCd: '021' }]));
  });
});
