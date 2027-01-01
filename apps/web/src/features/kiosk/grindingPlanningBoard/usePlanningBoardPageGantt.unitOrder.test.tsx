import { planningBoardRankBand } from '@raspi-system/shared-types';
import { act, renderHook } from '@testing-library/react';
import { useRef, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { productionFixture } from './__perf__/fixture';
import { planningBoardLaneOrder, planningBoardOrderMetrics } from './gantt/planningBoardAutoOrder';
import { buildForwardPlanningBoardGanttLayout } from './gantt/planningBoardGanttLayout';
import * as offline from './offline/planningBoardOfflineContext';
import { createPlanningBoardWriteGate } from './offline/planningBoardWriteGate';
import { applyOptimisticOverride, planningBoardOverrideResources, restoreDisplayRanks } from './planningBoardPageModel';
import { planningBoardLaneBars, resolveGrindingPlanningBoardResource, sortGrindingPlanningBoardItems } from './sortGrindingPlanningBoardItems';
import { usePlanningBoardPageGantt } from './usePlanningBoardPageGantt';
import { usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';

import type { usePlanningBoardGantt } from './gantt/usePlanningBoardGantt';
import type { OrderPreview, ResourceOrderHistory } from './planningBoardPageModel';
import type { PlanningBoardWriteResult } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardBar, GrindingPlanningBoardLaneRevisions, GrindingPlanningBoardOverrideItemRequest, GrindingPlanningBoardResourceMoveRequest, GrindingPlanningBoardResourceOrderBulkRequest, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

type Options = Parameters<typeof usePlanningBoardPageGantt>[0];
const selection = vi.hoisted(() => ({ resource: '021' as string | null, scale: 14 }));
const api = vi.hoisted(() => ({ create: vi.fn(), mutate: vi.fn() }));
vi.mock('./offline/usePlanningBoardOfflineConfig', () => ({ supportsBoardPlacements: () => false }));
vi.mock('../../../api/domains/production-schedule/grinding-planning-board', () => ({
  createKioskGrindingPlanningBoardTestBar: api.create, mutateKioskGrindingPlanningBoardTestBar: api.mutate
}));
vi.mock('./gantt/planningBoardGanttLayout', { spy: true });
vi.mock('./gantt/usePlanningBoardGantt', async () => {
  const actual = await vi.importActual<typeof import('./gantt/planningBoardGanttLayout')>('./gantt/planningBoardGanttLayout');
  return { usePlanningBoardGantt: (options: Parameters<typeof usePlanningBoardGantt>[0]) => ({
  mode: 'forward', scale: selection.scale, capacityPending: false, dailyHoursByResource: {}, runsThroughBreaks: new Set(),
  singleResourceCd: selection.resource, singleResourceLanes: ['021', '022', '023'], resourceMinutes: undefined,
  layout: actual.buildForwardPlanningBoardGanttLayout({ alternatePartKeys: options.alternatePartKeys, items: options.items, testBars: options.testBars, seibanOrder: options.seibanOrder,
    resources: ['021', '022', '023'], allocation: 'alternate', view: 'resource', dailyHoursByResource: {}, today: '2026-11-11', scale: selection.scale })
}) }; });
const noop = () => {};
function fixture(count = 30) {
  const value = productionFixture(count, 1);
  value.resources = ['021', '022', '023'];
  value.items = value.items.map((item, index) => ({ ...item, kind: 'piece', parentItemId: `parent-${index % 10}`,
    fseiban: `S${index % 10}`, fhincd: `P${index % 10}`, originalResourceCd: '021', originalDueDate: '2026-11-20', effectiveDueDate: null,
    specialDue: null, processOrder: '10', unitRequiredMinutes: 30, requiredMinutes: 30, completedOpNos: [] }));
  value.seibans = [...new Set(value.items.map(item => item.fseiban))];
  return value;
}
const testBar = (resourceCd = '021'): GrindingPlanningBoardTestBar => ({
  kind: 'test', itemId: `test:00000000-0000-4000-8000-000000000${resourceCd}`, itemRevision: 'test-r1', version: 1,
  sequence: 1, name: 'テスト1', resourceCd, minutes: 30, alternateRank: 2, isCompleted: false, completedAt: null, deletedAt: null
});
function bandFixture() {
  const input = fixture(7);
  input.items = input.items.map((item, index) => ({ ...item, itemId: ['S1', 'S2', 'S3', 'A1', 'B1', 'A2', 'B2'][index]!,
    fhincd: index % 2 ? 'A' : 'B', alternateRank: [1, 2, 1, 1, 3, 4, 5][index]!,
    originalDueDate: index % 2 ? '2026-11-20' : '2026-11-12',
    specialDue: index < 3 ? { kind: 'today', expiresAt: index < 2 ? '2026-11-11T10:00:00Z' : '2026-11-12T10:00:00Z' } : null }));
  return { ...input, testBars: [testBar()] };
}
function setup(input: ReturnType<typeof fixture> & { testBars?: GrindingPlanningBoardTestBar[]; laneRevisions?: GrindingPlanningBoardLaneRevisions;
  arrivalFilterEnabled?: boolean; category?: Options['category']; alternatePartKeys?: string[]; scheduleSource?: Options['scheduleSource']; sourceRevision?: string } = fixture(), pending = new Set<string>()) {
  const calls: { kind: 'order' | 'override' | 'move'; move?: GrindingPlanningBoardResourceMoveRequest['move']; sourceRevision: string; resourceCd?: string; laneRevisions?: GrindingPlanningBoardLaneRevisions;
    items: (GrindingPlanningBoardOverrideItemRequest | GrindingPlanningBoardResourceOrderBulkRequest['items'][number])[];
    resolve: (value: PlanningBoardWriteResult) => void; reject: (error: Error) => void }[] = [];
  const saveOrder = vi.fn((request: GrindingPlanningBoardResourceOrderBulkRequest) => new Promise<PlanningBoardWriteResult>((resolve, reject) => {
    calls.push({ kind: 'order', ...request, resolve, reject });
  }));
  const saveMove = vi.fn((request: GrindingPlanningBoardResourceMoveRequest) => new Promise<PlanningBoardWriteResult>((resolve, reject) => {
    calls.push({ kind: 'move', ...request, resolve, reject });
  }));
  const saveOverrides = vi.fn((sourceRevision: string, items: GrindingPlanningBoardOverrideItemRequest[], laneRevisions?: GrindingPlanningBoardLaneRevisions) => new Promise<PlanningBoardWriteResult>((resolve, reject) => {
    calls.push({ kind: 'override', sourceRevision, items, laneRevisions, resolve, reject });
  }));
  const overrideRef: { current?: Options['enqueueOverrides'] } = {};
  const enqueueOverrides = vi.fn<Options['enqueueOverrides']>((...args) => overrideRef.current!(...args));
  const notify = vi.fn(), onSuccess = vi.fn();
  const restoredRanks = new Map<string, number>();
  const localRequests: Parameters<Options['enqueueWrite']>[0]['localRequest'][] = [];
  const refreshLoad = vi.fn().mockResolvedValue(undefined);
  const refresh = vi.fn().mockResolvedValue({ isError: false });
  const hook = renderHook((props?: { scope: string }) => {
    const queue = usePlanningBoardWriteQueue({ scope: props?.scope ?? 'unit', items: input.items, order: input.seibans,
      sourceRevision: 'source-0', laneRevisions: input.laneRevisions, refreshLoad, refresh, onStart: noop, onSuccess, onError: noop });
    const currentItemsRef = useRef(queue.items);
    currentItemsRef.current = queue.items;
    const [preview, setPreview] = useState<OrderPreview | null>(null);
    const [history, setHistory] = useState<ResourceOrderHistory[]>([]);
    const historyId = useRef(0);
    overrideRef.current = (originals, requests, label, onFailed, snapshot, orderAction, onSaved, onDiscarded) => {
      const byId = new Map(requests.map(request => [request.itemId, request]));
      return queue.enqueue({ label, itemIds: originals.map(item => item.itemId), seibans: [...new Set(originals.map(item => item.fseiban))],
        laneBaseline: snapshot?.laneRevisions, laneResources: planningBoardOverrideResources(originals, byId), order: Boolean(orderAction),
        onSaved: onSaved ?? orderAction?.onSaved, onFailed, onDiscarded,
        apply: display => {
          const ranks = restoreDisplayRanks(display.items, orderAction?.restoreRuns);
          return { ...display, items: display.items.map(item => byId.has(item.itemId) ? applyOptimisticOverride(item, byId.get(item.itemId)!, ranks.get(item.itemId)) : item) };
        },
        save: context => saveOverrides(snapshot?.sourceRevision ?? context.sourceRevision, requests.map((request, index) => {
          const item = context.item(originals[index]!);
          return { ...request, itemRevision: item.itemRevision, overrideVersion: item.version };
        }), context.laneGuard('cutting', planningBoardOverrideResources(originals, byId)).laneRevisions) });
    };
    const [pinMode, setPinMode] = useState(false);
    const page = usePlanningBoardPageGantt({
      focusedFseiban: null, sortedItemsBySeiban: new Map(), view: 'resource', visibleItems: queue.items, ganttItems: queue.items,
      arrivalFilterEnabled: input.arrivalFilterEnabled ?? true, nowMs: new Date('2026-11-11T08:00:00+09:00').getTime(), ganttEnabled: true, allocation: 'alternate', category: input.category ?? 'cutting',
      data: { resources: input.resources, siteKey: 'test', sourceRevision: input.sourceRevision ?? 'source-0', testBars: input.testBars, laneRevisions: input.laneRevisions } as Options['data'], registeredFseibans: input.seibans,
      alternatePartKeys: input.alternatePartKeys, bulkReady: true, boardLoading: false, rankMutationReady: true, writeBlocked: queue.blocked || Boolean(preview), writeQueue: queue, orderPreview: preview,
      resourceOrderHistory: history, historyScope: 'unit', currentItemsRef,
      hasPendingSeiban: (seiban, wholeOnly) => pending.has(seiban) || queue.hasPendingSeiban(seiban, wholeOnly),
      enqueueWrite: write => { localRequests.push(write.localRequest); return queue.enqueue(write); },
      updateResourceMoveAsync: saveMove as Options['updateResourceMoveAsync'],
      updateResourceOrderBulkAsync: saveOrder as Options['updateResourceOrderBulkAsync'], setColorBySeiban: noop,
      setFocusedFseiban: noop, setOpenFseibans: noop, setFocusedSeiban: noop, setScanFocusKey: noop, setScanNotice: noop,
      scopeReady: true, pinMode, canMoveResource: item => item.itemId !== 'blocked', notify,
      resourceOrderHistoryId: historyId, enqueueOverrides, setResourceOrderHistory: setHistory,
      rememberResourceOrder: (id, snapshot) => setHistory(previous => {
        const existing = previous.find(entry => entry.id === id);
        return existing ? previous.map(entry => entry === existing ? { ...entry, orders: [...entry.orders, snapshot] } : entry)
          : [...previous, { id, scope: 'unit', orders: [snapshot] }];
      }), setPinMode, setOrderPreview: setPreview, sourceRevision: 'source-0',
      updatePinsAsync: async ({ pinned, items }) => ({ sourceRevision: 'unpin',
        items: currentItemsRef.current.filter(item => items.some(ref => ref.itemId === item.itemId)).map(item => ({ ...item, alternateRank: restoredRanks.get(item.itemId) ?? item.alternateRank, orderPinned: pinned })) }), scheduleSource: input.scheduleSource
    });
    return { page, queue, preview, history, setPreview, setPinMode };
  });
  const acknowledge = async (index: number, laneRevisions?: GrindingPlanningBoardLaneRevisions,
    previousLaneRevisions?: GrindingPlanningBoardLaneRevisions) => {
    const call = calls[index]!;
    const testBars = hook.result.current.page.gantt.testBarControls.bars.map(item => {
      const rank = call.items.findIndex(request => request.itemId === item.itemId);
      return rank < 0 ? item : { ...item, alternateRank: rank + 1, itemRevision: `saved-${index}-${item.itemId}`, version: item.version + 1 };
    });
    await act(async () => call.resolve({ sourceRevision: `source-${index + 1}`, testBars, laneRevisions, previousLaneRevisions,
      restorePositions: Object.fromEntries(call.items.map(item => [item.itemId, { before: 'hidden', after: null, sequence: 0 }])), items: call.items.flatMap((request, rank) => {
      if (request.itemId.startsWith('test:')) return [];
      const item = hook.result.current.queue.items.find(item => item.itemId === request.itemId)!;
      if ('restorePosition' in request && request.restorePosition) restoredRanks.set(item.itemId, rank + 1);
      return [{ ...(call.kind === 'override' ? applyOptimisticOverride(item, request) : { ...item, ...(call.kind === 'move' && item.itemId === call.move!.itemId ? { effectiveResourceCd: call.move!.resourceCd } : {}), alternateRank: rank + 1 }),
        ...('restorePosition' in request && request.restorePosition ? { alternateRank: rank + 1 } : {}),
        itemRevision: `saved-${index}-${item.itemId}`, version: (request.overrideVersion ?? 0) + 1 }];
    }) }));
  };
  return { ...hook, calls, localRequests, saveOrder, saveMove, saveOverrides, enqueueOverrides, acknowledge, notify, refreshLoad, refresh, onSuccess };
}
beforeEach(() => { selection.resource = '021'; selection.scale = 14; vi.clearAllMocks(); });

describe('unit order preview and writes', () => {
  function alternatingFixture() {
    const input = fixture(5);
    input.seibans = ['A', 'B', 'X'];
    input.items = input.items.map((item, index) => {
      const part = ['A', 'A', 'B', 'B', 'X'][index]!;
      return { ...item, fseiban: part, fhincd: part, productNo: part, parentItemId: part,
        piecePosition: index % 2 + 1, itemId: part + (index % 2 + 1) };
    });
    return { ...input, alternatePartKeys: ['B', 'A'].map(id => JSON.stringify([id, id, id, '021'])) };
  }

  it('maps the displayed test insertion after B1 to the same stored slot after A2', async () => {
    const input = alternatingFixture();
    const h = setup(input);
    const made = { ...testBar(), alternateRank: 3 };
    api.create.mockResolvedValueOnce({ sourceRevision: 'created', testBar: made, testBars: [made], items: [] });
    const controls = h.result.current.page.gantt.testBarControls;
    expect(controls.insertionLane!('021').map(item => item.itemId)).toEqual(['A1', 'B1', 'A2', 'B2', 'X1']);
    await act(async () => { await controls.create('021', 30, input.items[2]!); });
    expect(api.create.mock.calls[0]![0].afterItem.itemId).toBe('A2');
    h.unmount();
  });

  it('uses the displayed alternating lane for the toolbar comparison, drop, save and undo', async () => {
    const input = alternatingFixture();
    const h = setup(input);
    const shown = () => h.result.current.page.ganttLayout.groups[0]!.rows[0]!.bars.map(bar => bar.item.itemId);
    const initial = ['A1', 'B1', 'A2', 'B2', 'X1'];
    expect(shown()).toEqual(initial);
    act(() => h.result.current.page.proposeResourceOrder());
    const preview = h.result.current.preview!;
    expect(preview.current['021']).toEqual(initial);
    expect(preview.proposal['021']).toEqual(shown());
    expect(preview.before).toEqual(preview.after);
    act(() => h.result.current.setPreview(null));
    act(() => { h.result.current.page.reorderAlternate!(input.items[4]!, input.items[0]!, 'before'); });
    const dropped = ['X1', 'A1', 'B1', 'A2', 'B2'];
    expect(shown()).toEqual(dropped);
    expect(h.calls[0]!.items.map(item => item.itemId)).toEqual(dropped);
    expect(h.calls[0]!.items[0]).toMatchObject({ itemId: 'X1', orderPinned: true });
    await h.acknowledge(0);
    expect(shown()).toEqual(dropped);
    act(() => h.result.current.page.undoResourceOrder());
    expect(h.calls[1]!.items.map(item => item.itemId)).toEqual(initial);
    expect(h.calls[1]!.items[4]).toMatchObject({ itemId: 'X1', orderPinned: false });
    await h.acknowledge(1);
    expect(shown()).toEqual(initial);
    h.unmount();
  });

  it('saves the displayed lane and pin when only one part is checked', async () => {
    const base = alternatingFixture();
    const input = { ...base, alternatePartKeys: [JSON.stringify(['B', 'B', 'B', '021'])] };
    const h = setup(input);
    const shown = () => h.result.current.page.ganttLayout.groups[0]!.rows[0]!.bars.map(bar => bar.item.itemId);
    const initial = ['B1', 'B2', 'A1', 'A2', 'X1'];
    expect(shown()).toEqual(initial);
    act(() => { h.result.current.page.reorderAlternate!(input.items[4]!, input.items[2]!, 'before'); });
    const dropped = ['X1', 'B1', 'B2', 'A1', 'A2'];
    expect(shown()).toEqual(dropped);
    expect(h.calls[0]!.items.map(item => item.itemId)).toEqual(dropped);
    expect(h.calls[0]!.items[0]).toMatchObject({ itemId: 'X1', orderPinned: true });
    await h.acknowledge(0);
    act(() => h.result.current.page.undoResourceOrder());
    expect(h.calls[1]!.items.map(item => item.itemId)).toEqual(initial);
    await h.acknowledge(1);
    expect(shown()).toEqual(initial);
    h.unmount();
  });

  it('pins a checked piece at its new index and restores both rank and pin on undo', async () => {
    const input = alternatingFixture();
    const h = setup(input);
    const shown = () => h.result.current.page.ganttLayout.groups[0]!.rows[0]!.bars.map(bar => bar.item.itemId);
    act(() => { h.result.current.page.reorderAlternate!(input.items[3]!, input.items[0]!, 'after'); });
    expect(shown()).toEqual(['A1', 'B2', 'B1', 'A2', 'X1']);
    expect(h.calls[0]!.items.map(item => item.itemId)).toEqual(shown());
    expect(h.calls[0]!.items[1]).toMatchObject({ itemId: 'B2', orderPinned: true });
    await h.acknowledge(0);
    act(() => h.result.current.page.undoResourceOrder());
    expect(h.calls[1]!.items[3]).toMatchObject({ itemId: 'B2', orderPinned: false });
    await h.acknowledge(1);
    expect(shown()).toEqual(['A1', 'B1', 'A2', 'B2', 'X1']);
    expect(h.result.current.queue.items.find(item => item.itemId === 'B2')?.orderPinned).toBe(false);
    h.unmount();
  });

  it.each([
    { name: 'checked', id: 'B2', away: ['A1', 'after'], pinnedLane: ['A1', 'B2', 'B1', 'A2', 'X1'], back: ['A2', 'after'] },
    { name: 'unchecked', id: 'X1', away: ['A1', 'before'], pinnedLane: ['X1', 'A1', 'B1', 'A2', 'B2'], back: ['B2', 'after'] }
  ] as const)('releases the pin when a $name piece is dragged back to its alternating place', async ({ id, away, pinnedLane, back }) => {
    const h = setup(alternatingFixture());
    const shown = () => h.result.current.page.ganttLayout.groups[0]!.rows[0]!.bars.map(bar => bar.item.itemId);
    const item = (itemId: string) => h.result.current.queue.items.find(entry => entry.itemId === itemId)!;
    const drop = ([target, placement]: typeof away | typeof back) =>
      act(() => { h.result.current.page.reorderAlternate!(item(id), item(target), placement); });
    const initial = ['A1', 'B1', 'A2', 'B2', 'X1'];
    drop(away);
    await h.acknowledge(0);
    expect(shown()).toEqual(pinnedLane);
    expect(item(id).orderPinned).toBe(true);
    drop(back);
    expect(shown()).toEqual(initial);
    expect(h.calls[1]!.items.map(entry => entry.itemId)).toEqual(initial);
    expect(h.calls[1]!.items.find(entry => entry.itemId === id)).toMatchObject({ orderPinned: false });
    expect(item(id).orderPinned).toBe(false);
    await h.acknowledge(1);
    act(() => h.result.current.page.undoResourceOrder());
    expect(shown()).toEqual(pinnedLane);
    expect(item(id).orderPinned).toBe(true);
    h.unmount();
  });

  it('keeps the pin when a pinned piece moves to another place alternation would not give it', () => {
    // Stored ranks differ from the displayed lane, so the drop is saved in bulk.
    const input = alternatingFixture();
    input.items = input.items.map(entry => entry.itemId === 'X1' ? { ...entry, orderPinned: true } : entry);
    const h = setup(input);
    const item = (itemId: string) => h.result.current.queue.items.find(entry => entry.itemId === itemId)!;
    act(() => { h.result.current.page.reorderAlternate!(item('X1'), item('B1'), 'after'); });
    expect(h.calls[0]!.items.map(entry => entry.itemId)).toEqual(['A1', 'B1', 'X1', 'A2', 'B2']);
    expect(item('X1').orderPinned).toBe(true);
    h.unmount();
  });

  it('keeps a manual pin on a lane without checked parts', () => {
    const input = { ...alternatingFixture(), alternatePartKeys: [JSON.stringify(['Z', 'Z', 'Z', '021'])] };
    input.items = input.items.map(entry => entry.itemId === 'X1' ? { ...entry, orderPinned: true } : entry);
    const h = setup(input);
    act(() => h.result.current.page.moveResourceInGantt(input.items[4]!, '022', null, 'after'));
    expect(h.calls[0]!.kind).toBe('move');
    expect(h.result.current.queue.items.find(entry => entry.itemId === 'X1')?.orderPinned).toBe(true);
    h.unmount();
  });

  it.each([true, false])('pins a drop from another resource (fromShelf=%s)', async fromShelf => {
    const input = alternatingFixture();
    const moved = input.items[4]!;
    moved.effectiveResourceCd = '022';
    const h = setup(input);
    act(() => h.result.current.page.moveResourceInGantt(moved, '021', input.items[2]!, 'after', fromShelf || undefined));
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.kind).toBe('move');
    expect(h.calls[0]!.items[2]).toMatchObject({ itemId: 'X1', orderPinned: true });
    await h.acknowledge(0);
    expect(h.result.current.page.ganttLayout.groups.find(group => group.resource === '021')!.rows[0]!.bars.map(bar => bar.item.itemId))
      .toEqual(['A1', 'B1', 'X1', 'A2', 'B2']);
    act(() => h.result.current.page.undoResourceOrder());
    await h.acknowledge(1);
    expect(h.calls[2]!.items[0]).toMatchObject({ itemId: 'X1', orderPinned: false });
    await h.acknowledge(2);
    await h.acknowledge(3);
    expect(h.result.current.queue.items.find(item => item.itemId === 'X1')).toMatchObject({
      effectiveResourceCd: '022', orderPinned: false
    });
    h.unmount();
  });

  it('undoes a move off an alternating lane without saving the lane order', async () => {
    const h = setup(alternatingFixture());
    const shown = () => h.result.current.page.ganttLayout.groups[0]!.rows[0]!.bars.map(bar => bar.item.itemId);
    const initial = shown();
    const moved = h.result.current.queue.items.find(item => item.itemId === 'A2')!;
    act(() => h.result.current.page.moveResourceInGantt(moved, '022', null, 'after'));
    await h.acknowledge(0);
    act(() => h.result.current.page.undoResourceOrder());
    await h.acknowledge(1);
    expect(h.saveOverrides).toHaveBeenCalledOnce();
    expect(h.saveOrder).not.toHaveBeenCalled();
    expect(h.result.current.history).toEqual([]);
    expect(h.result.current.queue.items.find(item => item.itemId === 'A2')!.effectiveResourceCd).toBe('021');
    expect(shown()).toEqual(initial);
    h.unmount();
  });

  it('releases the pin on a drop from another resource to its alternating place, and restores it on undo', async () => {
    const input = alternatingFixture();
    const moved = input.items[4]!;
    Object.assign(moved, { effectiveResourceCd: '022', orderPinned: true });
    const h = setup(input);
    act(() => h.result.current.page.moveResourceInGantt(moved, '021', input.items[3]!, 'after'));
    expect(h.calls[0]!.kind).toBe('move');
    expect(h.calls[0]!.items.map(item => item.itemId)).toEqual(['A1', 'B1', 'A2', 'B2', 'X1']);
    expect(h.calls[0]!.items[4]).toMatchObject({ itemId: 'X1', orderPinned: false });
    await h.acknowledge(0);
    act(() => h.result.current.page.undoResourceOrder());
    await h.acknowledge(1);
    expect(h.calls[2]!.items[0]).toMatchObject({ itemId: 'X1', orderPinned: true });
    await h.acknowledge(2);
    await h.acknowledge(3);
    expect(h.result.current.queue.items.find(item => item.itemId === 'X1')).toMatchObject({
      effectiveResourceCd: '022', orderPinned: true
    });
    h.unmount();
  });

  it('restores the pin on undo when the source lane is over the item limit and is restored by neighbour', async () => {
    const input = alternatingFixture();
    const bulk = fixture(2001).items.map((item, index) => ({ ...item, itemId: `C${index}`, fseiban: 'X', effectiveResourceCd: '022', alternateRank: index + 2 }));
    const moved = input.items[4]!;
    Object.assign(moved, { effectiveResourceCd: '022', orderPinned: true, alternateRank: 1 });
    input.items = [...input.items, ...bulk];
    const h = setup(input);
    act(() => h.result.current.page.moveResourceInGantt(moved, '021', input.items[3]!, 'after'));
    expect(h.calls[0]!.items.at(-1)).toMatchObject({ itemId: 'X1', orderPinned: false });
    await h.acknowledge(0);
    act(() => h.result.current.page.undoResourceOrder());
    expect(h.calls[1]!.items).toEqual([expect.objectContaining({ itemId: 'X1', resourceCd: '022', restorePosition: { before: 'hidden', after: null, sequence: 0 } })]);
    await h.acknowledge(1);
    await h.acknowledge(2);
    expect(h.calls.map(call => call.resourceCd)).toEqual([undefined, undefined, '021']);
    expect(h.localRequests.at(-2)).toMatchObject({ operationType: 'pins', payload: { pinned: true, items: [{ itemId: 'X1' }] } });
    expect(h.result.current.queue.items.find(item => item.itemId === 'X1')).toMatchObject({
      effectiveResourceCd: '022', alternateRank: 1, orderPinned: true
    });
    expect(h.result.current.history).toEqual([]);
    expect(h.notify).not.toHaveBeenCalled();
    h.unmount();
  });

  it('keeps the pin in the locally stored request for a drop from another resource to the front of the block', () => {
    const input = alternatingFixture();
    const moved = input.items[4]!;
    moved.effectiveResourceCd = '022';
    const h = setup(input);
    act(() => h.result.current.page.moveResourceInGantt(moved, '021', input.items[0]!, 'before'));
    expect(h.calls[0]!.items[0]).toMatchObject({ itemId: 'X1', orderPinned: true });
    expect(h.localRequests).toMatchObject([{ operationType: 'resource-move', payload: {
      items: [{ itemId: 'X1', orderPinned: true }, { itemId: 'A1' }, { itemId: 'B1' }, { itemId: 'A2' }, { itemId: 'B2' }] } }]);
    h.unmount();
  });

  it('pins a same-resource shelf drop even when ranks already alternate, then releases it via togglePin', async () => {
    const input = alternatingFixture();
    input.items.forEach((item, index) => { item.alternateRank = [1, 3, 2, 4, 5][index]!; });
    const h = setup(input);
    const shown = () => h.result.current.page.ganttLayout.groups[0]!.rows[0]!.bars.map(bar => bar.item.itemId);
    act(() => { h.result.current.page.reorderAlternate!(input.items[4]!, input.items[2]!, 'before', true); });
    expect(h.calls[0]!.items[1]).toMatchObject({ itemId: 'X1', orderPinned: true });
    await h.acknowledge(0);
    expect(shown()).toEqual(['A1', 'X1', 'B1', 'A2', 'B2']);
    act(() => h.result.current.setPinMode(true));
    await act(async () => h.result.current.page.togglePin(input.items[4]!));
    expect(shown()).toEqual(['A1', 'B1', 'A2', 'B2', 'X1']);
    h.unmount();
  });

  it('rolls back both rank and pin when the bulk write fails', async () => {
    const input = alternatingFixture();
    const h = setup(input);
    act(() => { h.result.current.page.reorderAlternate!(input.items[4]!, input.items[2]!, 'before'); });
    expect(h.result.current.queue.items.find(item => item.itemId === 'X1')?.orderPinned).toBe(true);
    await act(async () => h.calls[0]!.reject(new Error('409 conflict')));
    expect(h.result.current.queue.items.find(item => item.itemId === 'X1')?.orderPinned).toBeFalsy();
    expect(h.result.current.page.ganttLayout.groups[0]!.rows[0]!.bars.map(bar => bar.item.itemId))
      .toEqual(['A1', 'B1', 'A2', 'B2', 'X1']);
    expect(h.result.current.history).toHaveLength(0);
    h.unmount();
  });

  it('keeps an unsplit lot unpinned inside the alternating block', () => {
    const input = alternatingFixture();
    input.items[4]!.unitRequiredMinutes = undefined;
    const h = setup(input);
    act(() => { h.result.current.page.reorderAlternate!(input.items[4]!, input.items[2]!, 'before'); });
    expect(h.calls[0]!.items[1]!.itemId).toBe('X1');
    expect(h.calls[0]!.items[1]).not.toHaveProperty('orderPinned');
    h.unmount();
  });

  it.each(['round', 'balance'] as const)('shares the initial layout and metrics without a third build (%s)', method => {
    selection.resource = '021+022';
    const h = setup(bandFixture());
    vi.mocked(buildForwardPlanningBoardGanttLayout).mockClear();
    act(() => h.result.current.page.changeOrderMethod(method));
    expect(buildForwardPlanningBoardGanttLayout).toHaveBeenCalledTimes(2);
    const preview = h.result.current.preview!;
    const calls = vi.mocked(buildForwardPlanningBoardGanttLayout).mock.calls;
    const results = vi.mocked(buildForwardPlanningBoardGanttLayout).mock.results;
    expect(calls[0]![0]).toEqual({ ...preview.options, laneOrder: preview.proposal });
    expect(calls[1]![0].laneOrder).toBeUndefined();
    expect(preview.before).toEqual(planningBoardOrderMetrics(results[1]!.value, true));
    expect(preview.after).toEqual(planningBoardOrderMetrics(results[0]!.value, true));
    expect(h.result.current.page.ganttLayout).toBe(preview.layout.value);
    h.rerender();
    expect(buildForwardPlanningBoardGanttLayout).toHaveBeenCalledTimes(2);
    h.unmount();
  });

  it('rebuilds at the latest scale, keeps before on method switches, and cancels without writes', () => {
    selection.resource = '021+022';
    const h = setup();
    act(() => h.result.current.page.changeOrderMethod('round'));
    const preview = h.result.current.preview!;
    vi.mocked(buildForwardPlanningBoardGanttLayout).mockClear();
    selection.scale = 7;
    h.rerender();
    expect(buildForwardPlanningBoardGanttLayout).toHaveBeenCalledExactlyOnceWith({ ...preview.options, scale: 7, laneOrder: preview.proposal });
    expect(h.result.current.page.ganttLayout).not.toBe(preview.layout.value);
    vi.mocked(buildForwardPlanningBoardGanttLayout).mockClear();
    act(() => h.result.current.page.changeOrderMethod('balance'));
    expect(buildForwardPlanningBoardGanttLayout).toHaveBeenCalledTimes(1);
    expect(h.result.current.preview!.before).toBe(preview.before);
    expect(h.result.current.preview!.options.scale).toBe(7);
    expect(h.result.current.page.ganttLayout).toBe(h.result.current.preview!.layout.value);
    vi.mocked(buildForwardPlanningBoardGanttLayout).mockClear();
    act(() => h.result.current.setPreview(null));
    expect(h.result.current.page.ganttLayout).toBe(h.result.current.page.gantt.layout);
    expect(buildForwardPlanningBoardGanttLayout).not.toHaveBeenCalled();
    expect(h.saveOrder).not.toHaveBeenCalled();
    expect(h.saveOverrides).not.toHaveBeenCalled();
    h.unmount();
  });

  it.each(['options', 'proposal'] as const)('rebuilds when preview %s changes at the same scale', field => {
    const h = setup();
    act(() => h.result.current.page.changeOrderMethod('round'));
    const preview = h.result.current.preview!;
    vi.mocked(buildForwardPlanningBoardGanttLayout).mockClear();
    act(() => h.result.current.setPreview({ ...preview, ...(field === 'options'
      ? { options: { ...preview.options, dailyHoursByResource: { '021': 4 } } }
      : { proposal: { ...preview.proposal, '021': [...preview.proposal['021']!].reverse() } }) }));
    expect(buildForwardPlanningBoardGanttLayout).toHaveBeenCalledExactlyOnceWith({
      ...h.result.current.preview!.options, scale: selection.scale, laneOrder: h.result.current.preview!.proposal
    });
    expect(h.result.current.page.ganttLayout).toBe(vi.mocked(buildForwardPlanningBoardGanttLayout).mock.results[0]!.value);
    expect(h.result.current.page.ganttLayout).not.toEqual(preview.layout.value);
    h.unmount();
  });

  it.each(['group', 'round', 'balance'] as const)('keeps special-due bands and test slots in preview, saved orders and undo (%s)', async method => {
    const input = bandFixture();
    if (method === 'balance') {
      selection.resource = '021+022';
      input.items.push({ ...input.items[0]!, itemId: 'S4', originalResourceCd: '022' });
      input.testBars.push({ ...testBar('022'), alternateRank: 1 });
    }
    const initial = planningBoardLaneOrder({ ...input, allocation: 'alternate', seibanOrder: input.seibans });
    const byId = new Map<string, GrindingPlanningBoardBar>([...input.items, ...input.testBars].map(item => [item.itemId, item]));
    const expectBands = (ids: readonly string[], resource: string) => {
      const bands = ids.map(id => planningBoardRankBand(byId.get(id)!));
      const specialBands = initial[resource]!.map(id => planningBoardRankBand(byId.get(id)!)).filter(band => band !== null);
      expect(bands).toEqual([...specialBands, ...Array(ids.length - specialBands.length).fill(null)]);
      for (const test of input.testBars.filter(item => item.resourceCd === resource)) {
        expect(ids.indexOf(test.itemId)).toBe(initial[resource]!.indexOf(test.itemId));
      }
    };
    const h = setup(input);
    act(() => h.result.current.page.changeOrderMethod(method));
    const preview = h.result.current.preview!;
    expect(preview.method).toBe(method);
    for (const [resource, ids] of Object.entries(preview.proposal)) expectBands(ids, resource);
    if (method === 'balance') {
      expect(preview.resourceChanges!.length).toBeGreaterThan(0);
      expect(preview.resourceChanges!.every(change => !change.itemId.startsWith('test:'))).toBe(true);
      expect(preview.proposal['022']).toEqual(['S4', testBar('022').itemId, 'B1', 'B2']);
    } else {
      expect(preview.proposal['021']).toEqual(['S1', 'S2', 'S3', 'B1', testBar().itemId,
        ...(method === 'group' ? ['B2', 'A1', 'A2'] : ['A1', 'B2', 'A2'])]);
    }
    act(() => h.result.current.page.applyResourceOrder());
    let next = 0;
    while (next < h.calls.length) {
      const call = h.calls[next]!;
      if (call.kind === 'order') {
        const ids = call.items.map(item => item.itemId);
        expect(ids).toEqual(preview.proposal[call.resourceCd!]);
        expectBands(ids, call.resourceCd!);
      }
      await h.acknowledge(next++);
    }
    expect(h.result.current.preview).toBeNull();
    expect(h.result.current.history).toHaveLength(1);
    act(() => h.result.current.page.undoResourceOrder());
    while (next < h.calls.length) {
      const call = h.calls[next]!;
      if (call.kind === 'order') expect(call.items.map(item => item.itemId)).toEqual(initial[call.resourceCd!]);
      await h.acknowledge(next++);
    }
    expect(h.result.current.history).toEqual([]);
    expect(planningBoardLaneOrder({ items: h.result.current.queue.items, testBars: h.result.current.page.gantt.testBarControls.bars,
      allocation: 'alternate', seibanOrder: input.seibans })).toEqual(initial);
    h.unmount();
  });

  it('undoes test deletion, automatic ordering, then test insertion through the shared history', async () => {
    const input = bandFixture();
    const made = input.testBars[0]!;
    input.testBars = [];
    api.create.mockResolvedValue({ sourceRevision: 'created', testBar: made, testBars: [made], items: [] });
    api.mutate.mockImplementation(async (_id, action, request) => {
      const item = { ...made, version: request.expectedVersion + 1, deletedAt: action === 'restore' ? null : '2026-11-11' };
      return { sourceRevision: `test-${action}`, testBar: item, testBars: action === 'restore' ? [item] : [], items: [] };
    });
    const h = setup(input);
    await act(async () => { expect(await h.result.current.page.gantt.testBarControls.create('021', 30)).toBe(true); });
    expect(h.result.current.history[0]!.testBarUndo?.action).toBe('delete');
    act(() => h.result.current.page.proposeResourceOrder());
    act(() => h.result.current.page.applyResourceOrder());
    await h.acknowledge(0);
    await act(async () => h.result.current.page.gantt.testBarControls.remove(h.result.current.page.gantt.testBarControls.bars[0]!));
    expect(h.result.current.history.map(entry => entry.testBarUndo?.action ?? 'order')).toEqual(['delete', 'order', 'restore']);
    await act(async () => h.result.current.page.undoResourceOrder());
    expect(api.mutate).toHaveBeenLastCalledWith(made.itemId, 'restore', expect.objectContaining({ expectedVersion: 3 }));
    expect(h.result.current.page.gantt.testBarControls.selectedId).toBe(made.itemId);
    expect(h.result.current.history).toHaveLength(2);
    act(() => h.result.current.page.undoResourceOrder());
    expect(h.calls[1]!.items.map(item => item.itemId)).toEqual(['S1', 'S2', 'S3', 'A1', made.itemId, 'B1', 'A2', 'B2']);
    await h.acknowledge(1);
    expect(h.result.current.history).toHaveLength(1);
    await act(async () => h.result.current.page.undoResourceOrder());
    expect(api.mutate).toHaveBeenLastCalledWith(made.itemId, 'delete', expect.objectContaining({ expectedVersion: 5 }));
    expect(h.result.current.page.gantt.testBarControls.bars).toEqual([]);
    expect(h.result.current.history).toEqual([]);
    expect(h.enqueueOverrides).not.toHaveBeenCalled();
    h.unmount();
  });

  it('undoes test completion before insertion so the bar stays on the board', async () => {
    const input = bandFixture();
    const made = input.testBars[0]!;
    input.testBars = [];
    api.create.mockResolvedValue({ sourceRevision: 'created', testBar: made, testBars: [made], items: [] });
    api.mutate.mockImplementation(async (_id, action, request) => {
      const item = { ...made, version: request.expectedVersion + 1, isCompleted: action === 'complete' };
      return { sourceRevision: `test-${action}-${item.version}`, testBar: item, testBars: [item], items: [] };
    });
    const h = setup(input);
    const controls = () => h.result.current.page.gantt.testBarControls;
    await act(async () => { expect(await controls().create('021', 30)).toBe(true); });
    await act(async () => controls().complete(controls().bars[0]!, 'complete'));
    await act(async () => controls().complete(controls().bars[0]!, 'incomplete'));
    expect(h.result.current.history.map(entry => entry.testBarUndo?.action)).toEqual(['delete', 'incomplete', 'complete']);
    for (const [action, isCompleted] of [['complete', true], ['incomplete', false]] as const) {
      await act(async () => h.result.current.page.undoResourceOrder());
      expect(api.mutate).toHaveBeenLastCalledWith(made.itemId, action, expect.anything());
      expect(controls().bars).toEqual([expect.objectContaining({ itemId: made.itemId, isCompleted })]);
      expect(controls().selectedId).toBe(made.itemId);
    }
    expect(h.result.current.history.map(entry => entry.testBarUndo?.action)).toEqual(['delete']);
    h.unmount();
  });

  it.each(['delete', 'restore'] as const)('drops the test %s undo without sending it when another terminal already did it', async action => {
    const input: ReturnType<typeof bandFixture> & { sourceRevision?: string } = bandFixture();
    const made = input.testBars[0]!;
    input.testBars = [];
    api.create.mockResolvedValue({ sourceRevision: 'created', testBar: made, testBars: [made], items: [] });
    api.mutate.mockResolvedValue({ sourceRevision: 'removed', testBar: { ...made, version: 2, deletedAt: '2026-11-11' }, testBars: [], items: [] });
    const h = setup(input);
    const controls = () => h.result.current.page.gantt.testBarControls;
    const history = () => h.result.current.history.map(entry => entry.testBarUndo?.action ?? 'order');
    act(() => h.result.current.page.proposeResourceOrder());
    act(() => h.result.current.page.applyResourceOrder());
    await h.acknowledge(0);
    await act(async () => { expect(await controls().create('021', 30)).toBe(true); });
    if (action === 'restore') await act(async () => controls().remove(controls().bars[0]!));
    const sent = api.mutate.mock.calls.length;
    input.sourceRevision = 'other-terminal';
    input.testBars = action === 'restore' ? [{ ...made, version: 3 }] : [];
    h.rerender();
    expect(controls().bars).toEqual(input.testBars);
    await act(async () => h.result.current.page.undoResourceOrder());
    expect(api.mutate).toHaveBeenCalledTimes(sent);
    expect(history()).toEqual(action === 'restore' ? ['order', 'delete'] : ['order']);
    if (action === 'delete') {
      act(() => h.result.current.page.undoResourceOrder());
      expect(h.calls[1]!.kind).toBe('order');
      await h.acknowledge(1);
      expect(history()).toEqual([]);
    }
    h.unmount();
  });

  it('starts grouped, keeps before when switching, and submits one lane bulk for ten interleaved parts', async () => {
    const h = setup();
    act(() => h.result.current.page.proposeResourceOrder());
    expect(h.result.current.preview?.method).toBe('group');
    const before = h.result.current.preview!.before;
    act(() => h.result.current.page.changeOrderMethod('round'));
    expect(h.result.current.preview?.method).toBe('round');
    expect(h.result.current.preview?.before).toBe(before);
    act(() => h.result.current.page.changeOrderMethod('group'));
    const lane = h.result.current.preview!.current['021']!;
    act(() => h.result.current.page.applyResourceOrder());
    expect(h.saveOrder).toHaveBeenCalledOnce();
    expect(h.calls[0]!.items).toHaveLength(30);
    expect(h.calls[0]!.items.length).toBeLessThanOrEqual(lane.length);
    expect(h.result.current.preview).toBeNull();
    expect(h.enqueueOverrides).not.toHaveBeenCalled();
    await h.acknowledge(0);
    h.unmount();
  });

  it('previews destination bars, batches only changed pieces once, waits for acknowledgement, and undoes all moves', async () => {
    selection.resource = '021+022';
    const h = setup({ ...fixture(), scheduleSource: 'general' });
    act(() => h.result.current.page.proposeResourceOrder());
    act(() => h.result.current.page.changeOrderMethod('balance'));
    const preview = h.result.current.preview!;
    const changes = preview.resourceChanges!;
    expect(changes.length).toBeGreaterThan(1);
    expect(h.result.current.page.ganttLayout.groups.flatMap(group => group.rows.flatMap(row => row.bars))
      .filter(bar => changes.some(change => change.itemId === bar.item.itemId)).every(bar => bar.resource === '022')).toBe(true);
    act(() => h.result.current.page.applyResourceOrder());
    expect(h.enqueueOverrides).toHaveBeenCalledOnce();
    expect(h.saveOverrides).toHaveBeenCalledOnce();
    expect(h.calls[0]!.items).toHaveLength(changes.length);
    expect(h.calls[0]!.items.map(item => item.itemId)).toEqual(changes.map(change => change.itemId));
    expect(h.saveOrder).not.toHaveBeenCalled();
    await h.acknowledge(0);
    expect(h.calls[1]!.sourceRevision).toBe('source-1');
    await h.acknowledge(1);
    expect(h.calls[2]!.sourceRevision).toBe('source-2');
    expect(h.calls[2]!.items.every(item => item.itemRevision.startsWith('saved-0-'))).toBe(true);
    await h.acknowledge(2);
    expect(h.saveOrder).toHaveBeenCalledTimes(2);
    expect(h.result.current.history).toHaveLength(1);
    expect(h.result.current.history[0]!.restoreResources).toHaveLength(changes.length);
    act(() => h.result.current.page.undoResourceOrder());
    expect(h.enqueueOverrides).toHaveBeenCalledTimes(2);
    expect(h.calls[3]!.kind).toBe('override');
    const arrivedIds = changes.map(change => change.itemId);
    expect(h.saveOrder).toHaveBeenCalledWith(expect.objectContaining({ resourceCd: '022', arrivedIds }));
    expect(h.localRequests).toContainEqual(expect.objectContaining({ operationType: 'resource-order/bulk',
      payload: expect.objectContaining({ resourceCd: '022', arrivedIds }) }));
    expect(h.calls[3]!.items).toHaveLength(changes.length);
    expect(h.calls[3]!.items).toEqual(changes.map(() => expect.objectContaining({ restorePosition: { before: 'hidden', after: null, sequence: 0 } })));
    expect(h.calls[3]!.items.every(item => 'resourceCd' in item && item.resourceCd === '021')).toBe(true);
    await h.acknowledge(3);
    expect(h.calls[4]!.sourceRevision).toBe('source-4');
    await h.acknowledge(4);
    expect(h.result.current.history).toEqual([]);
    expect(h.result.current.queue.items.every(item => resolveGrindingPlanningBoardResource(item, 'alternate') === '021')).toBe(true);
    h.unmount();
  });

  it.each([false, true])('saves balanced lane orders only after proving the move revisions (external change=%s)', async (externalChange) => {
    selection.resource = '021+022';
    const before = { '021': 'source-before', '022': 'target-before' };
    const after = { '021': 'source-after', '022': 'target-after' };
    const h = setup({ ...fixture(), laneRevisions: before });
    act(() => h.result.current.page.changeOrderMethod('balance'));
    const proposal = h.result.current.preview!.proposal;
    act(() => h.result.current.page.applyResourceOrder());
    expect(h.calls[0]).toMatchObject({ kind: 'override', laneRevisions: before });
    expect(h.saveOrder).not.toHaveBeenCalled();

    if (externalChange) h.refresh.mockResolvedValue({ isError: false, data: {
      items: h.result.current.queue.items, sourceRevision: 'source-1', laneRevisions: after
    } });
    await h.acknowledge(0, after, externalChange ? { ...before, '022': 'target-external' } : before);

    if (externalChange) {
      expect(h.saveOrder).not.toHaveBeenCalled();
      expect(h.notify).toHaveBeenCalledWith('資源CDは変更済み、順番は未保存', 'error');
      expect(h.refresh).toHaveBeenCalledWith(undefined);
      expect(h.onSuccess).not.toHaveBeenCalled();
    } else {
      for (const index of [1, 2]) {
        const call = h.calls[index]!;
        const resource = call.resourceCd as keyof typeof after;
        expect(call).toMatchObject({ kind: 'order', laneRevisions: { [resource]: after[resource] } });
        expect(call.items.map(item => item.itemId)).toEqual(proposal[resource]);
        await h.acknowledge(index, { [resource]: `ordered-${resource}` });
      }
      expect(h.saveOrder).toHaveBeenCalledTimes(2);
      expect(h.onSuccess).toHaveBeenCalledWith('並べ替え');
    }
    expect(h.result.current.preview).toBeNull();
    expect(h.result.current.history[0]!.restoreResources!.length).toBeGreaterThan(0);
    h.unmount();
  });

  it('closes after the machine change is saved and sends a later save behind the lane orders', async () => {
    selection.resource = '021+022';
    const h = setup();
    act(() => h.result.current.page.changeOrderMethod('balance'));
    act(() => h.result.current.page.applyResourceOrder());
    expect(h.result.current.preview).not.toBeNull();
    await h.acknowledge(0);
    expect(h.result.current.preview).toBeNull();
    const lane = planningBoardLaneBars('021', h.result.current.queue.items, undefined, []);
    act(() => { h.result.current.page.gantt.testBarControls.reorder!(lane.at(-1)!, lane[0]!, 'before'); });
    expect(h.saveOrder).toHaveBeenCalledOnce();
    await h.acknowledge(1);
    await h.acknowledge(2);
    expect(h.calls.map(call => [call.kind, call.resourceCd])).toEqual([['override', undefined], ['order', '021'], ['order', '022'], ['order', '021']]);
    h.unmount();
  });

  it('switches back from balance without retaining resource overrides', () => {
    selection.resource = '021+022';
    const h = setup();
    act(() => h.result.current.page.proposeResourceOrder());
    const grouped = h.result.current.preview!;
    act(() => h.result.current.page.changeOrderMethod('balance'));
    act(() => h.result.current.page.changeOrderMethod('group'));
    expect(h.result.current.preview?.proposal).toEqual(grouped.proposal);
    expect(h.result.current.preview?.options.items).toEqual(grouped.options.items);
    expect(h.result.current.preview?.before).toBe(grouped.before);
    expect(h.result.current.preview?.resourceChanges).toEqual([]);
    h.unmount();
  });

  it('does not save lane orders or undo history when resource overrides fail', async () => {
    selection.resource = '021+022';
    const h = setup();
    act(() => h.result.current.page.proposeResourceOrder());
    act(() => h.result.current.page.changeOrderMethod('balance'));
    act(() => h.result.current.page.applyResourceOrder());
    await act(async () => h.calls[0]!.reject(new Error('409 conflict')));
    expect(h.saveOrder).not.toHaveBeenCalled();
    expect(h.result.current.history).toEqual([]);
    expect(h.result.current.preview).toBeNull();
    h.unmount();
  });

  it('retains restore history if ordering fails after acknowledged resource moves', async () => {
    selection.resource = '021+022';
    const h = setup();
    act(() => h.result.current.page.proposeResourceOrder());
    act(() => h.result.current.page.changeOrderMethod('balance'));
    act(() => h.result.current.page.applyResourceOrder());
    await h.acknowledge(0);
    await act(async () => h.calls[1]!.reject(new Error('409 conflict')));
    expect(h.saveOrder).toHaveBeenCalledOnce();
    expect(h.result.current.history[0]!.restoreResources!.length).toBeGreaterThan(0);
    expect(h.result.current.preview).toBeNull();
    h.unmount();
  });

  it.each(['all-resources', 'ordinary-row', 'completed-unit', 'other-lane-unit'])(
    'retains legacy preview for %s', variant => {
      const input = fixture(3);
      input.items = input.items.map((item, index) => ({ ...item, originalDueDate: `2026-11-${20 - index}`,
        ...(variant === 'ordinary-row' ? { kind: 'row' as const, unitRequiredMinutes: undefined } : {}),
        ...(variant === 'completed-unit' ? { isCompleted: true } : {}),
        ...(variant === 'other-lane-unit' ? { originalResourceCd: '023' } : {}) }));
      if (variant === 'all-resources') selection.resource = null;
      const h = setup(input);
      act(() => h.result.current.page.proposeResourceOrder());
      expect(h.result.current.preview?.method).toBeUndefined();
      h.unmount();
    }
  );

  it.each(['group', 'balance'] as const)('rejects a lane over 2000 items before saving, preserving undo capacity (%s)', method => {
    if (method === 'balance') selection.resource = '021+022';
    const h = setup(fixture(2001));
    act(() => h.result.current.page.proposeResourceOrder());
    if (method === 'balance') act(() => h.result.current.page.changeOrderMethod('balance'));
    expect(h.result.current.preview).toBeNull();
    expect(h.notify).toHaveBeenCalledWith(expect.stringContaining('2000件'), 'error');
    expect(h.saveOrder).not.toHaveBeenCalled();
    h.unmount();
  });

  it('shows methods even when grouping makes no change, and applies a no-op without writing', () => {
    const h = setup(fixture(10));
    act(() => h.result.current.page.proposeResourceOrder());
    expect(h.result.current.preview?.method).toBe('group');
    act(() => h.result.current.page.applyResourceOrder());
    expect(h.result.current.preview).toBeNull();
    expect(h.saveOrder).not.toHaveBeenCalled();
    h.unmount();
  });

  it.each([
    ['a test bar between other bars', 'test:t', 'b', ['a', 'b', 'test:t', 'c', 'test:u', 'd']],
    ['a test bar past another', 'test:t', 'd', ['a', 'b', 'c', 'test:u', 'd', 'test:t']],
    ['a bar past a test bar', 'a', 'test:t', ['test:t', 'a', 'b', 'c', 'test:u', 'd']]
  ])('shows the dropped order before the save answers and restores it after a failure: %s', async (_name, id, targetId, expected) => {
    const input = fixture(4);
    input.items = input.items.map((item, index) => ({ ...item, itemId: 'abcd'[index]!, alternateRank: [1, 3, 4, 6][index]! * 65_536 }));
    const testBars = [['test:t', 2], ['test:u', 5]].map(([itemId, slot]) => ({ ...testBar(), itemId: itemId as string, alternateRank: Number(slot) * 65_536 }));
    const h = setup({ ...input, testBars });
    const shown = () => planningBoardLaneBars('021', h.result.current.queue.items, h.result.current.page.gantt.testBarControls.bars, input.seibans).map(item => item.itemId);
    const before = shown();
    expect(before).toEqual(['a', 'test:t', 'b', 'c', 'test:u', 'd']);
    const bars = new Map<string, GrindingPlanningBoardBar>([...input.items, ...testBars].map(item => [item.itemId, item]));
    act(() => h.result.current.page.gantt.testBarControls.reorder(bars.get(id)!, bars.get(targetId)!, 'after'));
    expect(shown()).toEqual(expected);
    await act(async () => h.calls[0]!.reject(new Error('offline')));
    expect(shown()).toEqual(before);
  });

  it('restores hidden neighbours before merging a lane with a test bar', async () => {
    const input = fixture(4);
    input.items.forEach((item, i) => Object.assign(item, { arrived: i !== 2, alternateRank: (i + 1) * 10 }));
    const testBars = [{ ...testBar(), alternateRank: 35 }];
    const before = planningBoardLaneBars('021', input.items, testBars, input.seibans).map(item => item.itemId);
    const h = setup({ ...input, testBars });
    act(() => h.result.current.page.moveResourceInGantt(input.items[1]!, '022', null, 'after'));
    await h.acknowledge(0);
    act(() => h.result.current.page.undoResourceOrder());
    await h.acknowledge(1);
    expect(h.calls[2]!.items.map(item => item.itemId)).toEqual(before);
    await h.acknowledge(2);
    h.unmount();
  });

  it.each([true, false])('restores the second bar before acknowledgement with a readonly row (filter=%s)', async arrivalFilterEnabled => {
    const input = fixture(5);
    input.items = input.items.map((item, index) => ({ ...item, arrived: index !== 2, alternateRank: [10, 17, 31, 42, 1][index]!,
      originalResourceCd: index === 4 ? '022' : '021', standardHoursMissing: index === 3 }));
    const sourceIds = input.items.slice(0, 3).map(item => item.itemId);
    const moved = input.items[1]!;
    const h = setup({ ...input, arrivalFilterEnabled });
    act(() => h.result.current.page.moveResourceInGantt(moved, '022', null, 'after'));
    expect(h.saveMove).toHaveBeenCalledOnce();
    await h.acknowledge(0);
    expect(h.result.current.history).toHaveLength(1);
    expect(h.result.current.history[0]!.orders[0]!.itemIds).toEqual(sourceIds);
    act(() => h.result.current.page.undoResourceOrder());
    expect(h.calls[1]!.kind).toBe('override');
    expect(h.result.current.history).toHaveLength(1);
    const displayed = () => planningBoardLaneBars('021', h.result.current.queue.items, [], input.seibans);
    expect(displayed().map(item => item.itemId)).toEqual(sourceIds);
    expect(displayed()[1]).toMatchObject({ alternateRank: null, displayRank: 20.5 });
    expect(h.calls[1]!.items[0]).not.toHaveProperty('alternateRank');
    await act(async () => h.calls[1]!.resolve({ sourceRevision: 'source-2', items: [{ ...moved, itemRevision: 'restored', version: moved.version + 2 }] }));
    expect(displayed()[1]!.alternateRank).toBe(17);
    expect(h.saveOrder).not.toHaveBeenCalled();
    expect(sortGrindingPlanningBoardItems(h.result.current.queue.items.filter(item => !item.standardHoursMissing &&
      resolveGrindingPlanningBoardResource(item, 'alternate') === '021'), input.seibans, 'resource', 'alternate')
      .map(item => item.itemId)).toEqual(sourceIds);
    expect(h.result.current.history).toEqual([]);
    expect(h.result.current.page.lastResourceOrder).toBeUndefined();
    h.unmount();
  });

  it.each(['success', 'second-stage 409', 'external change', 'filtered'] as const)('runs a mixed-lane move through the queue (%s)', async (outcome) => {
    const filtered = outcome === 'filtered';
    const success = outcome === 'success' || filtered;
    const input = { ...fixture(2), laneRevisions: filtered ? undefined : { '021': 'source-before', '022': 'target-before' },
      testBars: [testBar('022')], scheduleSource: filtered ? 'general' as const : undefined };
    const h = setup(input);
    const moved = input.items[0]!;
    act(() => h.result.current.page.moveResourceInGantt(moved, '022', null, 'after'));
    expect(h.calls[0]).toMatchObject({ kind: 'override', laneRevisions: input.laneRevisions });
    expect(h.saveOrder).not.toHaveBeenCalled();
    expect(h.result.current.history).toHaveLength(0);

    const saved = { ...moved, effectiveResourceCd: '022', itemRevision: 'moved-row', version: moved.version + 1 };
    const read = { isError: false, data: { items: [saved, input.items[1]!], testBars: input.testBars,
      sourceRevision: 'source-1', laneRevisions: filtered ? undefined : { '021': 'source-after', '022': 'target-after' } } };
    h.refresh.mockResolvedValue(read);
    await act(async () => h.calls[0]!.resolve({ ...read.data, items: [saved],
      previousLaneRevisions: filtered ? undefined : { '021': 'source-before', '022': outcome === 'external change' ? 'target-external' : 'target-before' } }));
    if (outcome === 'external change') {
      expect(h.saveOrder).not.toHaveBeenCalled();
    } else {
      expect(h.saveOrder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        resourceCd: '022', sourceRevision: 'source-1',
        items: expect.arrayContaining([{ itemId: moved.itemId, itemRevision: 'moved-row', overrideVersion: saved.version },
          { itemId: input.testBars[0]!.itemId, itemRevision: 'test-r1', overrideVersion: 1 }])
      }));
      if (filtered) {
        expect(h.saveOrder.mock.calls[0]![0]).toMatchObject({ scheduleSource: 'general', arrivedIds: [moved.itemId] });
        expect(h.localRequests.at(-1)).toMatchObject({ payload: { arrivedIds: [moved.itemId] } });
        expect(h.saveOrder.mock.calls[0]![0]).not.toHaveProperty('laneRevisions');
      } else {
        expect(h.saveOrder.mock.calls[0]![0].laneRevisions).toEqual({ '022': 'target-after' });
      }
      expect(h.onSuccess).not.toHaveBeenCalled();
      if (success) {
        await h.acknowledge(1, filtered ? undefined : { '022': 'target-ordered' });
        expect(h.onSuccess).toHaveBeenCalledExactlyOnceWith('資源CDと順番');
        expect(h.result.current.history).toHaveLength(1);
      } else {
        const conflict = Object.assign(new Error('409'), { isAxiosError: true, response: { status: 409 } });
        await act(async () => h.calls[1]!.reject(conflict));
      }
    }
    if (!success) {
      expect(h.notify).toHaveBeenCalledExactlyOnceWith('資源CDは変更済み、順番は未保存', 'error');
      expect(h.onSuccess).not.toHaveBeenCalled();
      expect(h.result.current.history).toHaveLength(0);
      expect(h.result.current.queue.items[0]).toMatchObject({ effectiveResourceCd: '022', itemRevision: 'moved-row' });
    }
    expect(h.refresh).toHaveBeenCalledOnce();
    expect(h.result.current.queue.pending).toBe(false);
  });

  it('reports an unsaved second stage when switching sites during the first save', async () => {
    const input = { ...fixture(2), testBars: [testBar('022')] };
    const h = setup(input);
    act(() => h.result.current.page.moveResourceInGantt(input.items[0]!, '022', null, 'after'));
    expect(h.saveOverrides).toHaveBeenCalledOnce();
    h.rerender({ scope: 'another-site' });
    await h.acknowledge(0);
    expect(h.saveOrder).not.toHaveBeenCalled();
    expect(h.notify).toHaveBeenCalledExactlyOnceWith('資源CDは変更済み、順番は未保存', 'error');
    expect(h.onSuccess).not.toHaveBeenCalled();
  });

  it('refreshes only load on an online offline-enabled grinding terminal and blocks read-only moves', async () => {
    let online = true;
    const gate = createPlanningBoardWriteGate(() => online, () => 0, noop);
    const useOffline = offline.usePlanningBoardOffline;
    const spy = vi.spyOn(offline, 'usePlanningBoardOffline').mockImplementation(() => ({
      ...useOffline(), enabled: true, localOperationEnabled: false, gate
    }));
    try {
      const input = { ...fixture(2), category: 'grinding' as const, laneRevisions: { '021': 'a', '022': 'b' } };
      const h = setup(input);
      const [first, second] = input.items;
      act(() => h.result.current.page.moveResourceInGantt(first!, '022', null, 'after'));
      const moved = { ...first!, effectiveResourceCd: '022', version: first!.version + 1, itemRevision: 'moved' };
      await act(async () => h.calls[0]!.resolve({ sourceRevision: 'source-0', completeLaneItems: true,
        laneRevisions: { '021': 'a1', '022': 'b1' }, items: [moved, second!] }));
      expect(h.refresh).not.toHaveBeenCalled();
      expect(h.refreshLoad).toHaveBeenCalledOnce();
      online = false;
      act(() => gate.close());
      expect(h.result.current.queue.items[0]).toEqual(moved);
      act(() => h.result.current.page.moveResourceInGantt(second!, '022', null, 'after'));
      expect(h.saveMove).toHaveBeenCalledOnce();
    } finally { spy.mockRestore(); }
  });

  it('uses both full lanes, drops obsolete unit and mount fields and reads load once after two moves', async () => {
    const input = { ...fixture(3), laneRevisions: { '021': 'a', '022': 'b' } };
    input.items[0] = { ...input.items[0]!, mountedResourceCd: '021', mountedPalletNo: 4 };
    const [first, second, third] = input.items;
    const h = setup(input);
    act(() => h.result.current.page.moveResourceInGantt(first!, '022', null, 'after'));
    act(() => h.result.current.page.moveResourceInGantt(second!, '022', null, 'after'));
    const moved = { ...first!, version: first!.version + 1, itemRevision: 'first', effectiveResourceCd: '022', requiredMinutes: 75 };
    delete moved.unitRequiredMinutes;
    delete moved.mountedResourceCd;
    delete moved.mountedPalletNo;
    const origin = { ...third!, arrived: false, mountedResourceCd: '021', mountedPalletNo: 3 };
    const revisions = { '021': 'a1', '022': 'b1' };
    await act(async () => h.calls[0]!.resolve({ sourceRevision: 'source-0', completeLaneItems: true,
      laneRevisions: revisions, items: [moved, second!, origin] }));
    expect(h.refreshLoad).not.toHaveBeenCalled();
    expect(h.calls[1]!.laneRevisions).toEqual(revisions);
    expect(h.calls[1]!.items).toContainEqual(expect.objectContaining({ itemRevision: 'first', overrideVersion: moved.version }));
    const latest = { '021': 'a2', '022': 'b2' };
    const next = { ...second!, effectiveResourceCd: '022', itemRevision: 'second', version: second!.version + 1,
      unitRequiredMinutes: 60, requiredMinutes: 65, setupMinutes: 5 };
    await act(async () => h.calls[1]!.resolve({ sourceRevision: 'source-0', completeLaneItems: true,
      laneRevisions: latest, items: [moved, next, origin] }));
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.refreshLoad).toHaveBeenCalledOnce();
    expect(h.result.current.queue.viewedLaneRevisions()).toEqual(latest);
    expect(h.result.current.queue.items).toEqual([moved, next, origin]);
  });

  it.each(['legacy', 'test bars', 'conflict'] as const)('reads the board and load after a move with %s', async reason => {
    const input = { ...fixture(2), laneRevisions: { '021': 'a', '022': 'b' } };
    const h = setup({ ...input, testBars: reason === 'test bars' ? [testBar()] : [] });
    h.refresh.mockResolvedValue({ isError: false, data: { ...input, sourceRevision: 'source-0' } });
    act(() => h.result.current.page.moveResourceInGantt(input.items[0]!, '022', null, 'after'));
    await act(async () => {
      if (reason === 'conflict') h.calls[0]!.reject(Object.assign(new Error(), { isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_LANE' } } }));
      else h.calls[0]!.resolve({ sourceRevision: 'source-0', laneRevisions: { '021': 'a1', '022': 'b1' },
        items: [{ ...input.items[0]!, effectiveResourceCd: '022' }] });
    });
    expect(h.refresh).toHaveBeenCalledOnce();
    expect(h.refresh.mock.calls[0]![0]).toBe(true);
    expect(h.refreshLoad).not.toHaveBeenCalled();
  });

  it('uses the server neighbour when moving during an unacknowledged sort', async () => {
    const input = fixture(6);
    input.items.forEach((item, i) => Object.assign(item, { alternateRank: i + 1, originalDueDate: '2026-11-' + (20 - i) }));
    const h = setup(input);
    act(() => h.result.current.page.sortResourceOrdersByDue());
    expect(h.calls[0]!.kind).toBe('order');
    act(() => h.result.current.page.moveResourceInGantt(h.result.current.queue.items[0]!, '022', null, 'after'));
    expect(h.saveMove).not.toHaveBeenCalled();
    await h.acknowledge(0);
    expect(h.calls[1]!.move?.itemRevision).toBe(`saved-0-${input.items[0]!.itemId}`);
    await h.acknowledge(1);
    act(() => h.result.current.page.undoResourceOrder());
    expect(h.calls[2]!.items[0]).toMatchObject({ restorePosition: { before: 'hidden', after: null, sequence: 0 } });
  });

  it('saves two queued moves into the same lane with the previous save’s hashes', async () => {
    const input = { ...fixture(3), laneRevisions: { '021': 'source-0', '022': 'target-0' } };
    const h = setup(input);
    act(() => h.result.current.page.moveResourceInGantt(input.items[0]!, '022', null, 'after'));
    act(() => h.result.current.page.moveResourceInGantt(input.items[1]!, '022', null, 'after'));
    expect(h.saveMove).toHaveBeenCalledOnce();
    expect(h.calls[0]!.laneRevisions).toEqual(input.laneRevisions);
    const updated = { '021': 'source-1', '022': 'target-1' };
    await h.acknowledge(0, updated);
    expect(h.saveMove).toHaveBeenCalledTimes(2);
    expect(h.calls[1]!.laneRevisions).toEqual(updated);
    expect(h.calls[1]!.items).toContainEqual(expect.objectContaining({
      itemId: input.items[0]!.itemId, itemRevision: `saved-0-${input.items[0]!.itemId}`
    }));
    await h.acknowledge(1, { '021': 'source-2', '022': 'target-2' });
    expect(h.result.current.history).toHaveLength(2);
    expect(h.onSuccess).toHaveBeenCalledExactlyOnceWith('資源CDと順番');
  });

  it.each([false, true])('advances filtered undo only after the override succeeds (failure=%s)', async failure => {
    const input = fixture(6);
    input.items[2]!.arrived = false;
    const h = setup(input);
    for (const index of [0, 1]) {
      act(() => h.result.current.page.moveResourceInGantt(input.items[index]!, '022', null, 'after'));
      await h.acknowledge(index);
    }
    const history = h.result.current.history;
    expect(history).toHaveLength(2);
    act(() => h.result.current.page.undoResourceOrder());
    expect(h.result.current.history).toEqual(history);
    if (failure) {
      await act(async () => h.calls[2]!.reject(new Error('failed')));
      expect(h.result.current.history).toEqual(history);
      h.unmount();
      return;
    }
    await h.acknowledge(2);
    expect(h.result.current.history).toEqual(history.slice(0, 1));
    act(() => h.result.current.page.undoResourceOrder());
    expect(h.calls[3]!.items[0]).toMatchObject({ itemId: input.items[0]!.itemId, resourceCd: '021' });
    await h.acknowledge(3);
    expect(h.saveOrder).not.toHaveBeenCalled();
    expect(h.result.current.history).toEqual([]);
    h.unmount();
  });

  it('saves a single resource move atomically and undoes it through restoreResources', async () => {
    const input = fixture(2);
    const h = setup(input);
    act(() => h.result.current.page.moveResourceInGantt(h.result.current.queue.items[0]!, '022', null, 'after'));
    expect(h.saveMove).toHaveBeenCalledExactlyOnceWith({ sourceRevision: 'source-0',
      move: { itemId: input.items[0]!.itemId, itemRevision: input.items[0]!.itemRevision, overrideVersion: input.items[0]!.version, resourceCd: '022', expectedMountedResourceCd: null },
      items: [{ itemId: input.items[0]!.itemId, itemRevision: input.items[0]!.itemRevision, overrideVersion: input.items[0]!.version }] });
    expect(h.enqueueOverrides).not.toHaveBeenCalled();
    expect(h.saveOverrides).not.toHaveBeenCalled();
    expect(h.saveOrder).not.toHaveBeenCalled();
    expect(h.result.current.queue.items[0]).toMatchObject({ effectiveResourceCd: '022', alternateRank: 1 });
    expect(h.result.current.history).toEqual([]);
    await h.acknowledge(0);
    expect(h.result.current.history[0]!.restoreResources).toEqual([{ itemId: input.items[0]!.itemId, resourceCd: '021', restorePosition: { before: 'hidden', after: null, sequence: 0 } }]);
    act(() => h.result.current.page.undoResourceOrder());
    expect(h.enqueueOverrides).toHaveBeenCalledOnce();
    await h.acknowledge(1);
    expect(h.saveMove).toHaveBeenCalledOnce();
    expect(h.saveOverrides).toHaveBeenCalledOnce();
    expect(h.saveOrder).not.toHaveBeenCalled();
    expect(h.result.current.history).toEqual([]);
    expect(h.result.current.queue.items[0]!.effectiveResourceCd).toBe('021');
    h.unmount();
  });
});
