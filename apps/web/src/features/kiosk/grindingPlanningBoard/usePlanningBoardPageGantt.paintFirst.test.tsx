import { PLANNING_BOARD_LOCAL_OPERATION_TYPES } from '@raspi-system/shared-types';
import { act, renderHook } from '@testing-library/react';
import * as fc from 'fast-check';
import { useMemo, useRef, useState, type useDeferredValue } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { productionFixture } from './__perf__/fixture';
import { alternatePartKey } from './gantt/planningBoardAlternateOrder';
import * as offline from './offline/planningBoardOfflineContext';
import { planningBoardLaneBars } from './sortGrindingPlanningBoardItems';
import { usePlanningBoardPageGantt } from './usePlanningBoardPageGantt';
import { usePlanningBoardPaintFirst } from './usePlanningBoardPaintFirst';
import { usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';

import type { ResourceOrderHistory } from './planningBoardPageModel';
import type { GrindingPlanningBoardResourceOrderBulkRequest, GrindingPlanningBoardResponse } from '@raspi-system/shared-types';

/** 'never' draws everything at once (the board before the split); 'stalled' never lets the later render finish. */
const deferral = vi.hoisted(() => ({ mode: 'never' as 'never' | 'normal' | 'stalled' }));
vi.mock('react', async (original) => {
  const react = await original<{ useDeferredValue: typeof useDeferredValue; useState: typeof useState }>();
  return { ...react, useDeferredValue: <T,>(value: T) => {
    const deferred = react.useDeferredValue(value);
    const [first, setFirst] = react.useState(value);
    const held = deferral.mode === 'stalled';
    if (!held && first !== deferred) setFirst(() => deferred);
    return deferral.mode === 'never' ? value : held ? first : deferred;
  } };
});
vi.mock('./offline/usePlanningBoardOfflineConfig', () => ({ supportsBoardPlacements: () => false }));
vi.mock('../../../api/hooks', () => ({
  useKioskGrindingPlanningBoardResourceMinutes: () => ({ data: { ownSourceResourceCds: [], values: [] } }),
  useUpdateKioskGrindingPlanningBoardResourceMinutesSource: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useKioskGrindingPlanningBoardResourceCapacity: () => ({ data: undefined }),
  useUpdateKioskGrindingPlanningBoardResourceCapacity: () => ({ mutate: vi.fn(), isPending: false, isError: false })
}));

const fixture = productionFixture(10, 2);
fixture.items = fixture.items.map(item => ({ ...item, specialDue: null }));
const data: GrindingPlanningBoardResponse = { siteKey: 'site', category: 'grinding', view: 'resource', sourceRevision: 'source-0',
  boardVersion: 1, registeredFseibans: fixture.seibans, uncheckedFseibans: [], seibanOrder: fixture.seibans,
  resources: fixture.resources, items: fixture.items, testBars: [], load: [], unknownRequiredMinutesCount: 0,
  seibanProgress: {}, snapshotId: 'snapshot-0', nextCursor: null };
const noop = () => {};
const emptyGroups = new Map();
const noParts: string[] = [];
const rankedParts = fixture.items.map(item => alternatePartKey(item, item.originalResourceCd!)).reverse();
const rows = {}, active = new Set<string>();

type Save = (request: GrindingPlanningBoardResourceOrderBulkRequest) => ReturnType<Parameters<typeof usePlanningBoardPageGantt>[0]['updateResourceOrderBulkAsync']>;

function useBoard(local: boolean, parts: string[], save: Save) {
  const localBase = useMemo(() => local ? { devicePartition: 'd', siteKey: 'site', category: 'grinding' as const,
    plant: 'mishima' as const, scheduleSource: 'both' as const, board: data } : undefined, [local]);
  const queue = usePlanningBoardWriteQueue({ scope: 'paint', items: fixture.items, order: fixture.seibans, sourceRevision: 'source-0',
    refresh: async () => ({ isError: false, data }), onStart: noop, onSuccess: noop, onError: noop, localBase });
  const currentItemsRef = useRef(queue.items);
  currentItemsRef.current = queue.items;
  const paint = usePlanningBoardPaintFirst({ scope: 'paint', items: queue.items });
  const [history, setHistory] = useState<ResourceOrderHistory[]>([]);
  const historyId = useRef(0);
  const page = usePlanningBoardPageGantt({
    focusedFseiban: null, sortedItemsBySeiban: emptyGroups, view: 'resource', visibleItems: paint.shown.items, ganttItems: paint.shown.items,
    arrivalFilterEnabled: false, nowMs: fixture.options.now!.getTime(), ganttEnabled: true, allocation: 'alternate', category: 'grinding', data, localBase,
    registeredFseibans: fixture.seibans, alternatePartKeys: parts, alternateRows: rows, activeFseibans: active,
    shown: { data, registeredFseibans: fixture.seibans, alternatePartKeys: parts, alternateRows: rows, activeFseibans: active,
      settled: paint.settled, settle: paint.settle },
    bulkReady: true, boardLoading: false, rankMutationReady: true, writeBlocked: false, writeQueue: queue, orderPreview: null,
    resourceOrderHistory: history, historyScope: 'paint', currentItemsRef, hasPendingSeiban: queue.hasPendingSeiban, enqueueWrite: queue.enqueue,
    updateResourceMoveAsync: async () => { throw new Error('unused'); }, updateResourceOrderBulkAsync: save,
    setColorBySeiban: noop, setFocusedFseiban: noop, setOpenFseibans: noop, setFocusedSeiban: noop, setScanFocusKey: noop,
    setScanNotice: noop, scopeReady: true, pinMode: false, canMoveResource: () => true, notify: noop,
    resourceOrderHistoryId: historyId, enqueueOverrides: () => false, setResourceOrderHistory: setHistory,
    rememberResourceOrder: (id, snapshot) => setHistory(previous => previous.some(entry => entry.id === id)
      ? previous.map(entry => entry.id === id ? { ...entry, orders: [...entry.orders, snapshot] } : entry)
      : [...previous, { id, scope: 'paint', orders: [snapshot] }]),
    setPinMode: noop, setOrderPreview: noop, sourceRevision: 'source-0',
    updatePinsAsync: async () => { throw new Error('unused'); }
  });
  return { page, queue, shownItems: paint.shown.items, settled: paint.settled };
}

type Step = { kind: 'reorder' | 'sort' | 'undo'; resource: string; from: number; to: number; placement: 'before' | 'after' };
const steps = fc.array(fc.record<Step>({
  kind: fc.constantFrom('reorder', 'reorder', 'reorder', 'sort', 'undo'), resource: fc.constantFrom(...fixture.resources),
  from: fc.nat(9), to: fc.nat(9), placement: fc.constantFrom('before', 'after')
}), { minLength: 3, maxLength: 6 });

async function play(local: boolean, parts: string[], mode: 'never' | 'stalled', sequence: Step[]) {
  deferral.mode = mode;
  const sent: unknown[] = [];
  const save: Save = async request => {
    sent.push(request.items.map(item => item.itemId));
    return { sourceRevision: 'source-0', items: request.items.map(({ itemId, overrideVersion }, rank) => ({
      ...fixture.items.find(item => item.itemId === itemId)!, alternateRank: rank + 1,
      itemRevision: `saved-${sent.length}-${itemId}`, version: (overrideVersion ?? 0) + 1 })) };
  };
  if (local) {
    const useOffline = offline.usePlanningBoardOffline;
    const outbox = { saving: false, operations: [], supportedOperations: [...PLANNING_BOARD_LOCAL_OPERATION_TYPES],
      enqueue: async ({ operationType, targetIds, payload }: Record<string, unknown>) => { sent.push({ operationType, targetIds, payload }); return 'id'; },
      movesSaved: async () => true };
    vi.spyOn(offline, 'usePlanningBoardOffline').mockImplementation(() => {
      const context = useOffline();
      return { ...context, localOperationEnabled: true, outbox: outbox as unknown as NonNullable<typeof context.outbox> };
    });
  }
  const hook = renderHook(() => useBoard(local, parts, save));
  let behind = false;
  for (const step of sequence) {
    const lane = planningBoardLaneBars(step.resource, hook.result.current.queue.items, [], fixture.seibans);
    // Like the screen, hand over the items as they are drawn, which may be older than the latest ones.
    const drawn = (index: number) => hook.result.current.shownItems.find(item => item.itemId === lane[index % lane.length]?.itemId)!;
    await act(async () => {
      const { page } = hook.result.current;
      if (step.kind === 'sort') page.sortResourceOrdersByDue();
      else if (step.kind === 'undo') page.undoResourceOrder();
      else if (lane.length > 1) page.gantt.testBarControls.reorder!(drawn(step.from), drawn(step.to), step.placement);
    });
    behind ||= !hook.result.current.settled;
  }
  deferral.mode = mode === 'never' ? 'never' : 'normal';
  await act(async () => hook.rerender());
  const result = { sent: JSON.parse(JSON.stringify(sent)), settled: hook.result.current.settled,
    layout: JSON.parse(JSON.stringify(hook.result.current.page.ganttLayout, (key, value) => key === 'item' ? value.itemId : value)),
    bars: JSON.parse(JSON.stringify(hook.result.current.page.gantt.testBarControls.bars)) };
  hook.unmount();
  vi.restoreAllMocks();
  return { result, behind };
}

afterEach(() => { vi.restoreAllMocks(); deferral.mode = 'never'; });

describe.each([['normal', false], ['local', true]] as const)('page gantt painting first on the %s board', (_name, local) => {
  it.each([['without', noParts], ['with', rankedParts]] as const)('saves and ends like the unsplit board (%s an alternate part order)', async (_parts, parts) => {
    let fellBehind = false, saved = 0;
    for (const sequence of fc.sample(steps, { numRuns: 6, seed: 20270101 })) {
      const expected = await play(local, parts, 'never', sequence);
      const actual = await play(local, parts, 'stalled', sequence);
      expect(actual.result).toEqual(expected.result);
      fellBehind ||= actual.behind;
      saved += actual.result.sent.length;
    }
    // The stand-in outbox projects nothing back, so the local items never change and there is nothing to hold.
    expect(fellBehind).toBe(!local);
    expect(saved).toBeGreaterThan(0);
  });
});
