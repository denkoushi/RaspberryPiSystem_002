import { describe, expect, it, vi } from 'vitest';

import { productionFixture } from './__perf__/fixture';
import { planningBoardEnteredOrderActions } from './planningBoardEnteredOrderActions';
import { applyOptimisticOverride } from './planningBoardPageModel';

import type { PlanningBoardTestBarControls } from './usePlanningBoardTestBars';
import type { PlanningBoardWrite } from './usePlanningBoardWriteQueue';

describe('planningBoardEnteredOrderActions', () => {
  it('sends the mount the user saw when taking a bar out of the entered set, not the one the queue shows when it saves', async () => {
    const fixture = productionFixture(2, 1);
    const items = fixture.items.map((item, index) => ({ ...item, entered: true, alternateRank: index + 1, mountedResourceCd: null, specialDue: null }));
    const writes: PlanningBoardWrite[] = [];
    const save = vi.fn().mockResolvedValue({ sourceRevision: 'next', items: [] });
    const actions = planningBoardEnteredOrderActions({ only: true, disabled: false, writing: false,
      tests: { bars: [], disabled: false } as unknown as PlanningBoardTestBarControls, savedTests: new Map(), currentItems: () => items,
      enqueue: ((write: PlanningBoardWrite) => { writes.push(write); return true; }) as never, save,
      seibanOrder: fixture.seibans, canMoveResource: () => true, hasPendingSeiban: () => false, remember: vi.fn(), notify: vi.fn() } as never);
    expect(actions.commit({ kind: 'remove', ids: [items[0]!.itemId] })).toBe(true);
    expect(writes).toHaveLength(1);
    // Another screen mounted the bar after this screen showed it unmounted.
    const queued = (original: typeof items[number]) => ({ ...original, mountedResourceCd: original.effectiveResourceCd, itemRevision: 'later', version: 9 });
    await writes[0]!.save({ item: queued, sourceRevision: 'board', laneGuard: () => ({}) } as never);
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]![0].items.find((item: { itemId: string }) => item.itemId === items[0]!.itemId))
      .toMatchObject({ entered: false, expectedMountedResourceCd: null, itemRevision: 'later', overrideVersion: 9 });
  });

  it('remembers no display-only rank of a bar whose return is still being saved', () => {
    const fixture = productionFixture(2, 1);
    const [first, second] = fixture.items.map((item, index) => ({ ...item, entered: index === 0, alternateRank: index + 1, mountedResourceCd: null, specialDue: null }));
    const resourceCd = first!.effectiveResourceCd ?? first!.originalResourceCd!;
    const returning = applyOptimisticOverride({ ...second!, originalResourceCd: resourceCd, effectiveResourceCd: 'other' },
      { itemId: second!.itemId, itemRevision: second!.itemRevision, resourceCd }, 20.5);
    const writes: PlanningBoardWrite[] = [];
    const remember = vi.fn();
    const actions = planningBoardEnteredOrderActions({ only: true, disabled: false,
      tests: { bars: [], disabled: false, accept: vi.fn() } as unknown as PlanningBoardTestBarControls, savedTests: new Map(), currentItems: () => [first!, returning],
      enqueue: ((write: PlanningBoardWrite) => { writes.push(write); return true; }) as never, save: vi.fn(),
      seibanOrder: fixture.seibans, canMoveResource: () => true, hasPendingSeiban: () => false, remember, notify: vi.fn() } as never);
    expect(actions.commit({ kind: 'drop', ids: [returning.itemId], drop: { resource: resourceCd, targetId: null, placement: 'after' } })).toBe(true);
    void writes[0]!.onSaved?.({} as never, new Map());
    expect(remember).toHaveBeenCalledOnce();
    expect(remember.mock.calls[0]![0]).toEqual([expect.objectContaining({ itemId: returning.itemId, alternateRank: null })]);
  });
});
