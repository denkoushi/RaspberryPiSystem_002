import * as fc from 'fast-check';
import { expect, it, vi } from 'vitest';

import { createPlanningBoardSeibanActions, mergeDrawerSeibanOrder, plantDrawerFseibans } from './createPlanningBoardSeibanActions';
import { applySeibanOrder } from './offline/planningBoardSeibanEdits';

import type { PlanningBoardWrite } from './usePlanningBoardWriteQueue';

const order = ['S1', 'M1', 'M2', 'S2', 'M3', 'S3'];
const drawer = ['S1', 'S2', 'S3'];

it.each([
  ['S1', 'down'],
  ['S2', 'up']
] as const)('moves %s %s past hidden entries in both preview and save', async (value, direction) => {
  const writes: PlanningBoardWrite[] = [];
  const mutateAsync = vi.fn().mockResolvedValue({ sourceRevision: 'new', alternatePartKeys: [] });
  const actions = createPlanningBoardSeibanActions({
    data: { category: 'grinding' }, scopeReady: true, allocation: 'alternate', writeBlocked: false,
    registeredFseibans: order, drawerFseibans: drawer, setOrderRegistrationError: vi.fn(),
    enqueueWrite: (write: PlanningBoardWrite) => { writes.push(write); return true; },
    updateOrder: { mutateAsync }
  } as unknown as Parameters<typeof createPlanningBoardSeibanActions>[0]);
  actions.moveSeiban(value, direction);
  const expected = ['S2', 'M1', 'M2', 'S1', 'M3', 'S3'];
  expect(writes[0].apply({ order, items: [], uncheckedFseibans: [] }).order).toEqual(expected);
  const result = await writes[0].save({ order, sourceRevision: 'old', item: (item) => item, laneGuard: () => ({}) });
  expect(result).toMatchObject({ alternatePartKeys: [] });
  expect(mutateAsync).toHaveBeenCalledWith({ process: 'grinding', sourceRevision: 'old', movedIds: ['S2', 'S1'], fseibans: expected });
  expect(applySeibanOrder(order, { fseibans: expected, movedIds: ['S2', 'S1'] } as Parameters<typeof applySeibanOrder>[1])).toEqual(expected);
});

it.each([
  [undefined, ['S3', 'M1', 'M2', 'S1', 'M3', 'S2']],
  ['S1', ['S1', 'M1', 'M2', 'S3', 'M3', 'S2']]
] as const)('drops a dragged seiban after %s among the shown ones in one save', (previous, expected) => {
  const writes: PlanningBoardWrite[] = [];
  const actions = createPlanningBoardSeibanActions({
    data: { category: 'grinding' }, scopeReady: true, allocation: 'alternate', writeBlocked: false,
    registeredFseibans: order, drawerFseibans: drawer, setOrderRegistrationError: vi.fn(),
    enqueueWrite: (write: PlanningBoardWrite) => { writes.push(write); return true; }
  } as unknown as Parameters<typeof createPlanningBoardSeibanActions>[0]);
  actions.placeSeiban('S3', previous);
  expect(writes).toHaveLength(1);
  expect(writes[0].apply({ order, items: [], uncheckedFseibans: [] }).order).toEqual(expected);
  // The queue on the terminal replays only the moves; hidden seibans must not make it land elsewhere.
  const { payload } = writes[0].localRequest as { payload: Parameters<typeof applySeibanOrder>[1] };
  expect(payload.movedIds).toContain('S3');
  expect(applySeibanOrder(order, payload)).toEqual(expected);
});

it('removes only the deleted seiban without moving the remaining entries across plants', () => {
  expect(mergeDrawerSeibanOrder(order, new Set(drawer), ['S1', 'S3']))
    .toEqual(['S1', 'M1', 'M2', 'M3', 'S3']);
});

it('preserves every hidden position on reorder and every surviving entry on deletion', () => {
  fc.assert(fc.property(fc.array(fc.boolean()), (flags) => {
    const all = flags.map((_, index) => String(index));
    const shown = all.filter((_, index) => flags[index]);
    const visible = new Set(shown);
    const moved = mergeDrawerSeibanOrder(all, visible, [...shown].reverse());
    expect(moved.filter((value) => visible.has(value))).toEqual([...shown].reverse());
    all.forEach((value, index) => {
      if (!visible.has(value)) expect(moved[index]).toBe(value);
    });
    expect(mergeDrawerSeibanOrder(all, visible, shown.slice(1))).toEqual(all.filter((value) => value !== shown[0]));
  }));
});

it('shows the plant seibans and a pending registration the server has not classified yet', () => {
  expect(plantDrawerFseibans([...order, 'NEW'], drawer, order)).toEqual([...drawer, 'NEW']);
  expect(plantDrawerFseibans(order, undefined, order)).toEqual(order);
});

it('moves to the global top in a single guarded write, projecting again on the confirmed order', async () => {
  const writes: PlanningBoardWrite[] = [];
  const mutateAsync = vi.fn().mockResolvedValue({ sourceRevision: 'new' });
  const actions = createPlanningBoardSeibanActions({
    data: { category: 'grinding' }, scopeReady: true, allocation: 'alternate', writeBlocked: false,
    registeredFseibans: order, drawerFseibans: drawer, setOrderRegistrationError: vi.fn(),
    enqueueWrite: (write: PlanningBoardWrite) => { writes.push(write); return true; },
    updateOrder: { mutateAsync }
  } as unknown as Parameters<typeof createPlanningBoardSeibanActions>[0]);
  actions.moveSeiban('S1', 'top');
  actions.moveSeiban('missing', 'top');
  actions.moveSeiban('S3', 'top', ['S3']);
  expect(writes).toHaveLength(1);
  const [write] = writes;
  expect(write).toMatchObject({ order: true, guardOrder: true, localRequest: { payload: { movedIds: ['S3'] } } });
  const apply = (order: string[]) => write.apply({ order, items: [], uncheckedFseibans: [] }).order;
  expect(apply(order)).toEqual(['S3', 'S1', 'M1', 'M2', 'S2', 'M3']);
  await write.save({ order: ['NEW', ...order], sourceRevision: 'old', expectedUncheckedFseibans: ['S3'],
    item: item => item, laneGuard: () => ({}) });
  expect(mutateAsync).toHaveBeenCalledTimes(1);
  expect(mutateAsync).toHaveBeenCalledWith({ process: 'grinding', sourceRevision: 'old', expectedUncheckedFseibans: ['S3'],
    movedIds: ['S3'], fseibans: ['S3', 'NEW', 'S1', 'M1', 'M2', 'S2', 'M3'] });
  fc.assert(fc.property(fc.shuffledSubarray(order), current => {
    const moved = apply(current);
    expect(moved).toEqual(current.includes('S3') ? ['S3', ...current.filter(value => value !== 'S3')] : current);
    expect(apply(moved)).toEqual(moved);
  }));
});
