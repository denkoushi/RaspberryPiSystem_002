import * as fc from 'fast-check';
import { expect, it, vi } from 'vitest';

import { planningBoardEnteredOrderActions } from '../../planningBoardEnteredOrderActions';
import { resolveGrindingPlanningBoardResource } from '../../sortGrindingPlanningBoardItems';
import * as autoOrder from '../planningBoardAutoOrder';
import { planEnteredOrder } from '../planningBoardEnteredOrder';

import type { EnteredOrderAction } from '../planningBoardEnteredOrder';
import type { GrindingPlanningBoardItem, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

const random = (seed: number) => { let state = seed >>> 0; return (n: number) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 8) % n; }; };

function board(seed: number) {
  const r = random(seed);
  const pick = <T,>(values: readonly T[]): T => values[r(values.length)]!;
  const resources = ['021', '022', '023'];
  const seibans = ['A', 'B', 'C'];
  const count = 1 + r(14);
  const items = Array.from({ length: count }, (_, i): GrindingPlanningBoardItem => ({
    kind: pick(['piece', 'row']), itemId: `i${i}`, version: 1, itemRevision: '1', sourceRowId: `s${i}`, productNo: `P${r(2)}`, fhincd: `H${r(3)}`,
    fseiban: pick(seibans), fhinmei: 'x', processOrder: String(10 * (1 + r(3))), machineName: null, piecePosition: 1 + r(3),
    originalResourceCd: pick(resources), effectiveResourceCd: pick([...resources, null]), originalDueDate: pick([null, '2026-12-20', '2027-01-05']),
    effectiveDueDate: pick([null, '2026-12-27']), alternateRank: r(3) ? 1 + r(count) : null, originalRank: null, plannedQuantity: 1, requiredMinutes: 60,
    requiredMinutesKnown: true, isCompleted: r(8) === 0, entered: r(3) === 0, orderPinned: r(5) === 0, standardHoursMissing: r(10) === 0,
    specialDue: r(8) === 0 ? { kind: 'today', expiresAt: '2026-12-30T00:00:00Z' } : null, lslhSurface: false, arrived: pick([true, false]),
    progress: { completed: 0, total: 1, quantityKnown: true }
  } as unknown as GrindingPlanningBoardItem));
  const testBars = Array.from({ length: r(3) }, (_, i): GrindingPlanningBoardTestBar => ({ kind: 'test', itemId: `t${i}`, itemRevision: '1', version: 1,
    resourceCd: pick(resources), sequence: i, name: 'test', minutes: 30, alternateRank: r(count), isCompleted: false, completedAt: null, deletedAt: null } as GrindingPlanningBoardTestBar));
  const all = [...items, ...testBars];
  const ids = () => Array.from({ length: 1 + r(3) }, () => r(12) === 0 ? 'unknown' : pick(all).itemId);
  const lane = (resource: string) => all.filter(bar => (bar.kind === 'test' ? bar.resourceCd : bar.effectiveResourceCd ?? bar.originalResourceCd) === resource).map(bar => bar.itemId);
  const kind = r(10);
  const resource = pick(resources);
  const action: EnteredOrderAction = kind === 0 ? { kind: 'remove', ids: ids() } : kind === 1 ? { kind: 'again', ids: ids() } : { kind: 'drop', ids: ids(), drop: {
    resource, targetId: r(4) === 0 ? null : r(12) === 0 ? 'unknown' : pick(all).itemId, placement: pick(['before', 'after'] as const),
    ...(r(2) ? { visibleIds: lane(resource).filter(() => r(4) > 0).concat(r(6) === 0 ? ['unknown'] : []) } : {}) } };
  const selection = r(4) === 0 ? { category: 'all' as const, resourceCategories: { '021': 'grinding', '022': 'cutting', '023': 'grinding' } as never,
    processStates: { grinding: { registeredFseibans: ['C', 'A', 'B'].slice(r(2)), uncheckedFseibans: r(3) ? [] : ['B'], alternatePartKeys: [], alternateRows: {} },
      cutting: { registeredFseibans: ['B', 'A'], uncheckedFseibans: [], alternatePartKeys: [], alternateRows: {} } } as never }
    : { alternatePartKeys: r(2) ? [] : seibans.flatMap(s => ['P0', 'P1'].flatMap(p => ['H0', 'H1', 'H2'].flatMap(h => resources.map(cd => JSON.stringify([s, h, p, cd]))))) };
  return { items, testBars, action, only: r(3) === 0, selection: { seibanOrder: seibans.slice(r(2)), allocation: 'alternate' as const, ...selection } };
}

it('ends an ordinary drop exactly when the ordered planner returns null, ordering only the target lane', () => {
  let nulls = 0;
  fc.assert(fc.property(fc.integer(), (seed) => {
    const { items, testBars, action, only, selection } = board(seed);
    const active = items.filter(item => !item.standardHoursMissing && !item.isCompleted);
    const live = testBars.filter(bar => !bar.isCompleted && !bar.deletedAt);
    const expected = planEnteredOrder([...active, ...live],
      autoOrder.planningBoardLaneOrder({ ...selection, items: active, testBars: live, allocation: 'alternate' }), action, only) === null;
    const lane = action.kind !== 'drop' ? [] : [...active, ...live].filter(bar =>
      (bar.kind === 'test' ? bar.resourceCd : resolveGrindingPlanningBoardResource(bar, 'alternate') ?? '未設定') === action.drop.resource);
    const order = vi.spyOn(autoOrder, 'planningBoardLaneOrder');
    const actions = planningBoardEnteredOrderActions({ only, disabled: false, tests: { bars: testBars, disabled: false } as never, savedTests: new Map(),
      currentItems: () => items, enqueue: (() => true) as never, save: vi.fn(), seibanOrder: selection.seibanOrder, selection,
      canMoveResource: () => true, hasPendingSeiban: () => false, remember: vi.fn(), notify: vi.fn() });
    const committed = actions.commit(action);
    const calls = order.mock.calls.map(([options]) => options.items.length + (options.testBars?.length ?? 0));
    order.mockRestore();
    expect(committed).toBe(!expected);
    if (expected) { nulls += 1; expect(calls).toEqual([lane.length]); }
  }), { numRuns: 1500 });
  expect(nulls).toBeGreaterThan(50);
});
