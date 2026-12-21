import * as fc from 'fast-check';
import { expect, it, vi } from 'vitest';

import { createPlanningBoardSeibanActions, mergeDrawerSeibanOrder, plantDrawerFseibans } from './createPlanningBoardSeibanActions';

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
    data: {}, scopeReady: true, allocation: 'alternate', writeBlocked: false,
    registeredFseibans: order, drawerFseibans: drawer, setOrderRegistrationError: vi.fn(),
    enqueueWrite: (write: PlanningBoardWrite) => { writes.push(write); return true; },
    updateOrder: { mutateAsync }
  } as unknown as Parameters<typeof createPlanningBoardSeibanActions>[0]);
  actions.moveSeiban(value, direction);
  const expected = ['S2', 'M1', 'M2', 'S1', 'M3', 'S3'];
  expect(writes[0].apply({ order, items: [], uncheckedFseibans: [] }).order).toEqual(expected);
  const result = await writes[0].save({ order, sourceRevision: 'old', item: (item) => item, laneGuard: () => ({}) });
  expect(result).toMatchObject({ alternatePartKeys: [] });
  expect(mutateAsync).toHaveBeenCalledWith({ sourceRevision: 'old', fseibans: expected });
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
