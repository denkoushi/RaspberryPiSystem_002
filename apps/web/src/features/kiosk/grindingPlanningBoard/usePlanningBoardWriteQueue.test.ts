import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { productionFixture } from './__perf__/fixture';
import { useDueSortHarness } from './__perf__/harness';
import { usePlanningBoardUnitOpMutation } from './gantt/usePlanningBoardUnitOpMutation';
import { passThroughPlanningBoardWriteGate } from './offline/planningBoardWriteGate';
import { planningBoardCheckWrite } from './planningBoardCheckWrite';
import { PLANNING_BOARD_REFRESH_TIMEOUT_MS } from './planningBoardWriteRecovery';
import { usePlanningBoardDueActions } from './usePlanningBoardDueActions';
import { usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';

import type { PlanningBoardWriteContext, PlanningBoardWriteResult } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

vi.mock('./gantt/usePlanningBoardGantt', () => ({ usePlanningBoardGantt: () => ({ mode: 'forward', capacityPending: true }) }));

const items = ['a', 'b'].map((itemId) => ({ itemId, itemRevision: `${itemId}-0`, version: 0,
  fseiban: itemId, effectiveResourceCd: '305', alternateRank: null, specialDue: null,
  machineName: '機種名' } as GrindingPlanningBoardItem));
const staleLane = { isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_LANE' } } };
const refetched = (overrides: Partial<{ items: GrindingPlanningBoardItem[]; sourceRevision: string; laneRevisions: Record<string, string>; snapshotId: string }> = {}) =>
  ({ isError: false, data: { items, sourceRevision: 'board-0', ...overrides } });

function setup(laneRevisions?: Record<string, string>) {
  const requests: { resolve: (value: PlanningBoardWriteResult) => void; reject: (error: unknown) => void }[] = [];
  const save = vi.fn((_context: PlanningBoardWriteContext) => new Promise<PlanningBoardWriteResult>((resolve, reject) => requests.push({ resolve, reject })));
  const refresh = vi.fn<(affectsLoad?: boolean) => Promise<unknown>>().mockResolvedValue(refetched({ laneRevisions }));
  const onError = vi.fn();
  const failed = vi.fn();
  const hook = renderHook(({ data, scope, order, sourceRevision, snapshotId }: { data: GrindingPlanningBoardItem[]; scope: string; order: string[]; sourceRevision: string; snapshotId?: string }) => usePlanningBoardWriteQueue({
    scope, items: data, order, sourceRevision, snapshotId, laneRevisions, refresh, onStart: vi.fn(), onSuccess: vi.fn(), onError
  }), { initialProps: { data: items, scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-0' } });
  const change = (id: string, rank: number, affectsLoad?: boolean, skipBoardRefresh?: boolean) => {
    const original = hook.result.current.items.find((item) => item.itemId === id)!;
    act(() => { hook.result.current.enqueue({ label: '順位', itemIds: [id], seibans: [id], affectsLoad, skipBoardRefresh, laneResources: [original.effectiveResourceCd],
      apply: (display) => ({ ...display, items: display.items.map((item) => item.itemId === id ? { ...item, alternateRank: rank } : item) }),
      save: (context) => {
        context.laneRevisions?.([original.effectiveResourceCd]);
        const sent = context.item(original);
        return save({ ...context, item: () => sent });
      }, onFailed: failed
    }); });
  };
  const saved = (id: string, rank: number, version: number): PlanningBoardWriteResult => ({ sourceRevision: 'board-0',
    items: [{ ...items.find((item) => item.itemId === id)!, alternateRank: rank, version, itemRevision: `${id}-${version}`, machineName: null }] });
  return { ...hook, save, requests, refresh, onError, failed, change, saved };
}
describe('planning board background writes', () => {
  it('queues scissors without wait behind an order and sends the acknowledged revision once', async () => {
    const h = setup(), target = items[0]!;
    const cut = vi.fn(async (context: PlanningBoardWriteContext) => context.item(target).itemRevision);
    let queued!: Promise<string>;
    act(() => {
      h.result.current.enqueue({ label: '順位', order: true, itemIds: ['a'], seibans: ['a'], apply: display => display,
        save: context => { context.item(target); return h.save(context); } });
      queued = h.result.current.runItemWrite(target, cut);
    });
    expect(cut).not.toHaveBeenCalled();
    await act(async () => { h.requests[0]!.resolve(h.saved('a', 2, 1)); await queued; });
    expect(cut).toHaveBeenCalledOnce();
    expect(await queued).toBe('a-1');
  });

  it.each(['p-1', 'remote'])('follows a completion reply for queued scissors only from the revision on screen (%s)', async previous => {
    const piece = (version: number) => ({ ...items[0]!, itemId: 'p', kind: 'piece', parentItemId: 'a', pieceId: 'p', itemRevision: `p-${version}`,
      pieceSetVersion: version, completedOpNos: version > 1 ? [10] : [] }) as unknown as GrindingPlanningBoardItem;
    const h = setup(), target = piece(1);
    let finish!: (value: object) => void;
    const cut = vi.fn(async (context: PlanningBoardWriteContext) => context.item(target).pieceSetVersion);
    let queued!: Promise<unknown>;
    act(() => {
      void h.result.current.runItemWrite(target, () => new Promise<object>(resolve => { finish = resolve; }), { wait: true, pieceCompletion: true, refreshLanes: true,
        pieceSet: () => ({ parentItemId: 'a', pieceSetVersion: 2, pieces: [piece(2)], previousItemRevisions: { p: previous } }) as never });
      queued = h.result.current.runItemWrite(target, cut).catch(error => error);
    });
    h.refresh.mockResolvedValue(refetched({ items: [piece(2), items[1]!] }));
    await act(async () => { finish({}); await queued; });
    if (previous === 'p-1') expect(await queued).toBe(2);
    else expect(await queued).toMatchObject({ failure: true });
    expect(cut).toHaveBeenCalledTimes(previous === 'p-1' ? 1 : 0);
  });

  it.each(['c-1', 'remote'])('follows a piece through an order save and a sibling completion (%s)', async previous => {
    const piece = (id: string, version: number, set: number) => ({ ...items[0]!, itemId: id, kind: 'piece', parentItemId: 'a', pieceId: id,
      itemRevision: `${id}-${version}`, version, pieceSetVersion: set }) as unknown as GrindingPlanningBoardItem;
    const h = setup(), target = piece('c', 0, 1), sibling = piece('b', 0, 1);
    h.rerender({ data: [target, sibling], scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-0' });
    let finish!: (value: object) => void;
    const complete = vi.fn(async (context: PlanningBoardWriteContext) => context.item(target).itemRevision);
    let queued!: Promise<unknown>;
    act(() => {
      h.result.current.enqueue({ label: '順位', order: true, itemIds: ['c'], seibans: ['a'], apply: display => display,
        save: context => { context.item(target); return h.save(context); } });
      void h.result.current.runItemWrite(sibling, () => new Promise<object>(resolve => { finish = resolve; }), { wait: true, pieceCompletion: true, refreshLanes: true,
        pieceSet: () => ({ parentItemId: 'a', pieceSetVersion: 2, pieces: [piece('b', 0, 2), piece('c', 2, 2)], previousItemRevisions: { b: 'b-0', c: previous } }) as never });
      queued = h.result.current.runItemWrite(target, complete, { wait: true, pieceCompletion: true }).catch(error => error);
    });
    h.refresh.mockResolvedValue(refetched({ items: [piece('b', 0, 2), piece('c', 2, 2)] }));
    await act(async () => { h.requests[0]!.resolve({ sourceRevision: 'board-0', items: [piece('c', 1, 1)] }); });
    await act(async () => { finish({}); await queued; });
    if (previous === 'c-1') expect(await queued).toBe('c-2');
    else expect(await queued).toMatchObject({ failure: true });
    expect(complete).toHaveBeenCalledTimes(previous === 'c-1' ? 1 : 0);
  });

  it('rereads a missing order row and refuses a changed item before sending', async () => {
    const h = setup(), target = items[0]!;
    const cut = vi.fn(async () => 'cut');
    h.refresh.mockResolvedValue(refetched({ items: [{ ...target, itemRevision: 'other', quantity: 3 }] }));
    let queued!: Promise<unknown>;
    act(() => {
      h.result.current.enqueue({ label: '順位', order: true, itemIds: ['a'], seibans: ['a'], apply: display => display, save: h.save });
      queued = h.result.current.runItemWrite(target, cut).catch(error => error);
    });
    await act(async () => { h.requests[0]!.resolve({}); await queued; });
    expect(h.refresh).toHaveBeenCalledOnce();
    expect(cut).not.toHaveBeenCalled();
    expect(await queued).toMatchObject({ failure: true, message: 'ほかの変更と重なったため保存しませんでした' });
  });

  it('reads both placed lanes before the queued guarded write even with a destination-only reply', async () => {
    const h = setup({ '305': 'old', '306': 'old2' });
    const moved = { ...h.saved('a', 1, 1).items![0]!, effectiveResourceCd: '306' };
    h.refresh.mockResolvedValue(refetched({ items: [moved, items[1]!], laneRevisions: { '305': 'fresh', '306': 'new' } }));
    act(() => { h.result.current.enqueue({ label: 'move', itemIds: ['a'], seibans: ['a'], laneResources: ['305', '306'],
      localRequest: { operationType: 'placements', payload: { placements: [{ resourceCd: '306', after: null, before: null,
        items: [{ itemId: 'a', itemRevision: 'a-0', overrideVersion: 0, expectedMountedResourceCd: null }] }] } },
      apply: display => display, save: h.save }); });
    h.change('b', 1);
    await act(async () => h.requests[0]!.resolve({ items: [moved], laneRevisions: { '306': 'new' } }));
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.save.mock.calls[1]![0].laneGuard('grinding', ['305']).laneRevisions).toEqual({ '305': 'fresh' });
    await act(async () => h.requests[1]!.resolve({ ...h.saved('b', 1, 1), laneRevisions: { '305': 'final' } }));
    expect(h.onError).not.toHaveBeenCalled();
  });

  it('previews and sends the complete visible alternate order', async () => {
    const key = (name: string) => JSON.stringify(['a', name, '1', '021']);
    const alternateOrder = { keys: [key('Z'), key('A')] };
    const saveChecks = vi.fn().mockResolvedValue({ sourceRevision: 'next' });
    const write = planningBoardCheckWrite({ process: 'cutting', uncheckedFseibans: [], nextUncheckedFseibans: [], alternateOrder, saveChecks, onChecked: vi.fn() });
    const display = { items: [], order: ['a'], uncheckedFseibans: [], alternatePartKeys: ['A', 'X', 'Z'].map(key) };
    expect(write.apply(display).alternatePartKeys).toEqual(['Z', 'X', 'A'].map(key));
    await write.save({ sourceRevision: 'current', order: ['a'], item: item => item, laneGuard: () => ({}) });
    expect(saveChecks).toHaveBeenCalledWith({ process: 'cutting', sourceRevision: 'current', uncheckedFseibans: [], alternateOrder });
  });

  it.each(['b-0', 'other'])('advances a neighbour renumbered by undo only from its proven revision %s', async before => {
    const h = setup();
    act(() => { h.result.current.enqueue({ label: '資源CDを戻す', itemIds: ['a'], seibans: ['a'],
      localRequest: { operationType: 'overrides', payload: { sourceRevision: 'board-0', items: [
        { itemId: 'a', itemRevision: 'a-0', resourceCd: '305', restorePosition: { before: 'b', after: null, sequence: 0 } }
      ] } }, apply: display => display, save: h.save }); });
    h.change('b', 3);
    await act(async () => h.requests[0].resolve({ ...h.saved('b', 2, 1), previousItemRevisions: { b: before } }));
    expect(h.save.mock.calls[1][0].item(items[1]).itemRevision).toBe(before === 'b-0' ? 'b-1' : 'b-0');
    await act(async () => h.requests[1].resolve(h.saved('b', 3, 2)));
  });

  it('keeps saved ranks and guards the next write with the acknowledged revisions without a read', async () => {
    const h = setup({ '305': 'old' });
    h.change('a', 2, false, true);
    await act(async () => {
      h.requests[0]!.resolve({ ...h.saved('a', 3, 1), sourceRevision: 'board-1', laneRevisions: { '305': 'new' } });
    });
    expect(h.result.current.pending).toBe(false);
    expect(h.result.current.items[0]).toMatchObject({ alternateRank: 3, itemRevision: 'a-1', version: 1 });
    expect(h.refresh).not.toHaveBeenCalled();
    h.change('a', 1, false, true);
    const context = h.save.mock.calls[1]![0];
    expect(context.sourceRevision).toBe('board-1');
    expect(context.laneRevisions?.(['305'])).toEqual({ '305': 'new' });
    expect(context.item(items[0]!)).toMatchObject({ itemRevision: 'a-1', version: 1 });
    await act(async () => { h.requests[1]!.resolve({ ...h.saved('a', 1, 2), sourceRevision: 'board-1', laneRevisions: { '305': 'last' } }); });
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('takes pin and due from the response rows and keeps read-only fields such as arrival without a read', async () => {
    const h = setup({ '305': 'old' });
    h.rerender({ data: items.map((item) => ({ ...item, arrived: false, effectiveDueDate: '2026-12-25', specialDue: null })), scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-0' });
    h.change('a', 2, false, true);
    await act(async () => {
      h.requests[0]!.resolve({ sourceRevision: 'board-0', laneRevisions: { '305': 'new' }, items: [
        { ...items[0]!, alternateRank: 2, version: 1, itemRevision: 'a-1', arrived: undefined },
        { ...items[1]!, alternateRank: 1, version: 3, itemRevision: 'b-3', orderPinned: true, arrived: undefined,
          effectiveDueDate: '2026-12-20', specialDue: '2026-12-20' } as GrindingPlanningBoardItem] });
    });
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.result.current.items.find((item) => item.itemId === 'b')).toMatchObject({ orderPinned: true, itemRevision: 'b-3', arrived: false,
      effectiveDueDate: '2026-12-20', specialDue: '2026-12-20' });
    expect(h.result.current.items.find((item) => item.itemId === 'a')).toMatchObject({ alternateRank: 2, arrived: false });
  });

  it('keeps an unread saved rank when the board turns read-only', async () => {
    const h = setup();
    h.change('a', 2, false, true);
    await act(async () => { h.requests[0]!.resolve(h.saved('a', 2, 1)); });
    act(() => passThroughPlanningBoardWriteGate.close());
    expect(h.result.current.items[0]).toMatchObject({ alternateRank: 2, version: 1 });
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('preserves the default refresh when a flagged save follows a regular write', async () => {
    const h = setup();
    h.change('a', 2, false);
    h.change('b', 1, false, true);
    await act(async () => { h.requests[0]!.resolve(h.saved('a', 2, 1)); });
    await act(async () => { h.requests[1]!.resolve(h.saved('b', 1, 1)); });
    expect(h.refresh).toHaveBeenCalledOnce();
  });

  it('still reads after a flagged save whose lane mixes test bars', async () => {
    const h = setup({ '305': 'old' });
    h.change('a', 2, false, true);
    await act(async () => { h.requests[0]!.resolve({ ...h.saved('a', 2, 1), laneRevisions: { '305': 'new' },
      testBars: [{ itemId: 'test:1', resourceCd: '305', alternateRank: 3 }] as unknown as PlanningBoardWriteResult['testBars'] }); });
    expect(h.refresh).toHaveBeenCalledOnce();
  });

  it('still recovers a flagged write on a lane conflict', async () => {
    const h = setup({ '305': 'old' });
    h.change('a', 2, false, true);
    await act(async () => { h.requests[0]!.reject(staleLane); });
    expect(h.refresh.mock.calls).toEqual([[false]]);
    expect(h.result.current.items[0]?.alternateRank).toBeNull();
    expect(h.result.current.blocked).toBe(false);
  });

  it('shows a new rank before the read and retains the acknowledged projection when the read catches up', async () => {
    const h = setup();
    const before = h.result.current.items;
    h.refresh.mockImplementation(() => new Promise(() => {}));
    h.change('a', 2, false);
    expect(h.result.current.items[0]?.alternateRank).toBe(2);
    expect(h.result.current.items[1]).toBe(before[1]);
    expect(h.refresh).not.toHaveBeenCalled();

    await act(async () => { h.requests[0]!.resolve(h.saved('a', 2, 1)); });
    const acknowledged = h.result.current.items;
    expect(acknowledged[0]).toMatchObject({ alternateRank: 2, version: 1, itemRevision: 'a-1' });
    expect(h.refresh).toHaveBeenCalledOnce();
    h.rerender({ data: structuredClone(acknowledged), scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-0' });
    expect(h.result.current.items).toBe(acknowledged);
  });

  it.each(['split', 'merge', 'complete'] as const)('ends overlapping operations after %s when another terminal changed their baseline', async (operation) => {
    const h = setup({ '305': 'old', '584': 'other' });
    const parent = items[0]!;
    let finish!: (result: PlanningBoardWriteResult['pieceSet']) => void;
    const savePiece = () => new Promise<PlanningBoardWriteResult['pieceSet']>((resolve) => { finish = resolve; });
    let saved!: Promise<unknown>;
    act(() => {
      saved = h.result.current.runItemWrite(parent, savePiece, { pieceSet: (result) => result, refreshLanes: true });
    });
    const sameLane = vi.fn(), otherLane = vi.fn(), rejected = vi.fn();
    const queueLane = (lane: string, save: typeof sameLane) => h.result.current.enqueue({
      label: '順位', order: true, laneResources: [lane], itemIds: [lane], seibans: [], apply: (display) => display,
      save: async (context) => { save(context.laneGuard('grinding', [lane])); return {}; }, onFailed: rejected
    });
    const dependentPiece = vi.fn();
    const independentItem = vi.fn(async () => 'item-saved');
    let completion!: Promise<unknown>;
    let independent!: Promise<unknown>;
    act(() => {
      expect(queueLane('305', sameLane)).toBe(true);
      expect(queueLane('584', otherLane)).toBe(true);
      completion = h.result.current.runItemWrite(parent, dependentPiece, { wait: true }).catch((error) => error);
      independent = h.result.current.runItemWrite(items[1]!, independentItem, { wait: true });
    });
    const updatedRow = { ...parent, effectiveResourceCd: '584', itemRevision: 'external-and-local', version: 2 };
    h.refresh.mockResolvedValue(refetched({ items: [updatedRow, items[1]!], laneRevisions: { '305': 'external-and-local', '584': 'other' } }));
    await act(async () => {
      finish(operation === 'complete' ? undefined : {
        parentItemId: parent.itemId, pieceSetVersion: 2, sourceRowId: 'source', parentIsCompleted: false,
        pieces: operation === 'merge' ? [] : [{ ...parent, itemId: 'piece:1', parentItemId: parent.itemId }]
      });
      await saved;
    });
    expect(sameLane).not.toHaveBeenCalled();
    expect(dependentPiece).not.toHaveBeenCalled();
    expect(rejected).toHaveBeenCalledOnce();
    expect(h.onError).toHaveBeenCalledOnce();
    expect(h.onError.mock.calls[0]![0]).toMatchObject({ failure: true, message: '前の変更を反映中のため保存しませんでした' });
    expect(await completion).toMatchObject({ message: 'ほかの変更と重なったため保存しませんでした' });
    expect(await independent).toBe('item-saved');
    expect(independentItem).toHaveBeenCalledOnce();
    expect(otherLane).toHaveBeenCalledExactlyOnceWith({ laneCategory: 'grinding', laneRevisions: { '584': 'other' } });
    expect(h.result.current.items[0]).toEqual(updatedRow);
    expect(h.result.current.pending).toBe(false);
    expect(h.result.current.blocked).toBe(false);
    h.change('a', 3);
    expect(h.save.mock.calls[0]![0].laneRevisions?.(['305'])).toEqual({ '305': 'external-and-local' });
  });

  it('reports a blocked due commit only on submit', () => {
    const notify = vi.fn(), enqueueWrite = vi.fn();
    const { result } = renderHook(() => usePlanningBoardDueActions({
      duePickerState: { fseiban: 'a' }, dueDetailIdentityRef: { current: 'a' }, dueDetailQuery: { data: { alternate: { fseiban: 'a' } } },
      allocation: 'alternate', writeBlocked: true, notify, enqueueWrite
    } as unknown as Parameters<typeof usePlanningBoardDueActions>[0]));
    expect(notify).not.toHaveBeenCalled();
    act(() => result.current.commitDueDate('2027-01-06'));
    expect(notify).toHaveBeenCalledOnce();
    expect(enqueueWrite).not.toHaveBeenCalled();
  });

  it.each(['pin', 'method', 'move'])('reports an unavailable gantt action only on input (%s)', action => {
    const f = productionFixture(2, 2), notify = vi.fn();
    const preview = { layout: {}, options: undefined, proposal: undefined };
    const { result } = renderHook(() => useDueSortHarness(f, vi.fn(), vi.fn(), undefined, {
      notify, pinMode: action === 'pin', orderPreview: action === 'method' ? preview as never : null,
      data: { resources: ['306'], items: f.items } as never
    }));
    expect(notify).not.toHaveBeenCalled();
    act(() => {
      if (action === 'pin') result.current.page.togglePin(f.items[0]!);
      else if (action === 'method') result.current.page.changeOrderMethod('group');
      else result.current.page.moveResourceInGantt(f.items[0]!, '306', { ...f.items[1]!, itemId: 'removed' }, 'after');
    });
    expect(notify).toHaveBeenCalledOnce();
  });

  it('sends scissors once with the revision read after completion', async () => {
    const h = setup({ '305': 'old' }), target = items[0]!;
    let finish!: (value: unknown) => void;
    h.refresh.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => { await h.result.current.runItemWrite(target, async () => {}, { refreshLanes: true, rowCompletion: true }); });
    const cut = vi.fn(async (context: PlanningBoardWriteContext) => context.item(target).itemRevision);
    let saved!: Promise<unknown>;
    act(() => { saved = h.result.current.runItemWrite(target, cut).catch(error => error); });
    expect(cut).not.toHaveBeenCalled();
    await act(async () => {
      finish(refetched({ items: [{ ...target, itemRevision: 'fresh', version: 1 }], laneRevisions: { '305': 'new' } }));
      await saved;
    });
    expect(await saved).toBe('fresh');
    expect(cut).toHaveBeenCalledOnce();
    expect(h.onError).not.toHaveBeenCalled();
  });

  it.each(['own', 'external', 'failed'])('checks a date override waiting for a piece reread (%s)', async mode => {
    const h = setup({ '305': 'old' });
    const target = { ...items[0]!, kind: 'piece' as const, parentItemId: 'parent', pieceId: 'a', pieceSetVersion: 1 };
    const piece = { ...target, itemRevision: 'saved', version: 1, pieceSetVersion: 2 };
    const set = { quantityWarning: null, parentItemId: 'parent', sourceRowId: 'source', parentIsCompleted: false, pieces: [piece],
      pieceSetVersion: 2, previousItemRevisions: { a: target.itemRevision } };
    let finish!: (value: unknown) => void;
    h.refresh.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => { await h.result.current.runItemWrite(target, async () => set, {
      refreshLanes: true, pieceCompletion: true, pieceSet: value => value
    }); });
    const sent = vi.fn(), date = '2027-01-06';
    act(() => {
      h.result.current.enqueue({ label: '納期', itemIds: ['a'], seibans: ['a'], laneResources: ['305'], targets: [target],
        localRequest: { operationType: 'overrides', payload: { sourceRevision: 'board-0', items: [
          { itemId: 'a', itemRevision: target.itemRevision, overrideVersion: 0, due: { kind: 'date', date } }
        ] } },
        apply: d => ({ ...d, items: [{ ...target, effectiveDueDate: date }] }), onFailed: h.failed,
        save: async context => { sent(context.item(target), context.laneRevisions?.(['305'])); return {}; } });
    });
    expect(h.result.current.items[0]?.effectiveDueDate).toBe(date);
    expect(sent).not.toHaveBeenCalled();
    const row = mode === 'external' ? { ...piece, itemRevision: 'remote', version: 2 } : piece;
    await act(async () => finish(mode === 'failed' ? { isError: true } : refetched({ items: [row], laneRevisions: { '305': 'new' } })));
    if (mode === 'own') {
      expect(sent).toHaveBeenCalledExactlyOnceWith(piece, { '305': 'new' });
      expect(h.onError).not.toHaveBeenCalled();
    } else {
      expect(sent).not.toHaveBeenCalled();
      expect(h.failed).toHaveBeenCalledOnce();
      expect(h.onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        message: mode === 'failed' ? '最新状態を取得できなかったため保存しませんでした' : 'ほかの変更と重なったため保存しませんでした' }));
      expect(h.result.current.items[0]?.effectiveDueDate).not.toBe(date);
    }
  });

  it.each([false, true])('checks a date override after undoing an ordinary completion (changed elsewhere=%s)', async changed => {
    const h = setup({ '305': 'old' }), target = items[0]!;
    let finish!: (value: unknown) => void;
    h.refresh.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => { await h.result.current.runItemWrite(target, async () => {}, { refreshLanes: true, rowCompletion: true }); });
    const sent = vi.fn();
    act(() => {
      h.result.current.enqueue({ label: '納期', itemIds: ['a'], seibans: ['a'], laneResources: ['305'], targets: [target], apply: d => d,
        onFailed: h.failed, save: async context => { sent(context.item(target).itemRevision, context.laneRevisions?.(['305'])); return {}; } });
    });
    await act(async () => finish(refetched({ items: [{ ...target, itemRevision: 'completion-undone',
      ...(changed ? { effectiveDueDate: '2027-02-01' } : {}) }], laneRevisions: { '305': 'new' } })));
    if (changed) {
      expect(sent).not.toHaveBeenCalled();
      expect(h.failed).toHaveBeenCalledOnce();
      expect(h.onError).toHaveBeenCalledOnce();
    } else {
      expect(sent).toHaveBeenCalledExactlyOnceWith('completion-undone', { '305': 'new' });
      expect(h.onError).not.toHaveBeenCalled();
    }
  });

  it('rereads for a waiting guarded write when the due scope save could not read the board', async () => {
    const h = setup({ '305': 'old' }), target = items[0]!, sent = vi.fn();
    h.refresh.mockResolvedValue(refetched({ items, laneRevisions: { '305': 'new' } }));
    let finish!: () => void;
    act(() => {
      h.result.current.enqueue({ label: '納期', itemIds: [], seibans: ['b'], wholeSeiban: true, apply: d => d,
        save: () => new Promise(resolve => { finish = () => resolve({ awaitItemRefresh: true }); }) });
      h.result.current.enqueue({ label: '納期', itemIds: ['a'], seibans: ['a'], laneResources: ['305'], targets: [target], apply: d => d,
        save: async context => { sent(context.laneRevisions?.(['305'])); return {}; } });
    });
    await act(async () => finish());
    expect(sent).toHaveBeenCalledExactlyOnceWith({ '305': 'new' });
    expect(h.onError).not.toHaveBeenCalled();
  });

  it('sends a date override with the revision reread after its own due scope save could not read the board', async () => {
    const h = setup({ '305': 'old' }), target = items[0]!, sent = vi.fn();
    let finish!: (value: unknown) => void;
    h.refresh.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => { h.result.current.enqueue({ label: '納期', itemIds: [], seibans: ['a'], wholeSeiban: true, apply: d => d,
      save: async () => ({ awaitItemRefresh: true }) }); });
    act(() => {
      h.result.current.enqueue({ label: '納期', itemIds: ['a'], seibans: ['a'], laneResources: ['305'], targets: [target], apply: d => d,
        save: async context => { sent(context.item(target).itemRevision, context.laneRevisions?.(['305'])); return {}; } });
    });
    const read = refetched({ items: [{ ...target, itemRevision: 'due', effectiveDueDate: '2027-02-01' }], laneRevisions: { '305': 'new' } });
    h.refresh.mockResolvedValue(read);
    await act(async () => finish(read));
    expect(sent).toHaveBeenCalledExactlyOnceWith('due', { '305': 'new' });
    expect(h.onError).not.toHaveBeenCalled();
  });

  it('tells a waiting bar write why it was dropped when another save and the reread both fail', async () => {
    const h = setup({ '305': 'old' });
    h.refresh.mockResolvedValue({ isError: true });
    let fail!: () => void, dropped!: Promise<unknown>;
    const error = new Error('network');
    act(() => {
      h.result.current.enqueue({ label: '納期', itemIds: ['b'], seibans: ['b'], apply: d => d,
        save: () => new Promise((_, reject) => { fail = () => reject(error); }) });
      dropped = h.result.current.runItemWrite(items[0]!, async () => {}).catch(reason => reason);
    });
    await act(async () => fail());
    expect(await dropped).toBe(error);
  });

  it('keeps an unrelated guarded write when the due scope save fails', async () => {
    const h = setup({ '305': 'old' }), target = items[0]!, sent = vi.fn();
    h.refresh.mockResolvedValue(refetched({ items, laneRevisions: { '305': 'old' } }));
    let fail!: () => void;
    act(() => {
      h.result.current.enqueue({ label: '納期', itemIds: [], seibans: ['b'], wholeSeiban: true, apply: d => d,
        save: () => new Promise((_, reject) => { fail = () => reject(new Error('due failed')); }) });
      h.result.current.enqueue({ label: '納期', itemIds: ['a'], seibans: ['a'], laneResources: ['305'], targets: [target], apply: d => d,
        save: async () => { sent(); return {}; } });
    });
    await act(async () => fail());
    expect(sent).toHaveBeenCalledOnce();
    expect(h.onError).toHaveBeenCalledOnce();
  });

  it('continues independent writes while rereading after completion', async () => {
    const h = setup({ '305': 'old', '584': 'other' });
    let finishRead!: (result: unknown) => void;
    h.refresh.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
    await act(async () => { await h.result.current.runItemWrite(items[0]!, async () => {}, { refreshLanes: true }); });
    expect(h.result.current).toMatchObject({ pending: true, blocked: false });
    expect(h.refresh).toHaveBeenCalledOnce();

    let finishSave!: (result: PlanningBoardWriteResult) => void;
    const save = vi.fn((context: PlanningBoardWriteContext) => {
      expect(context.laneGuard('grinding', ['584']).laneRevisions).toEqual({ '584': 'other' });
      return new Promise<PlanningBoardWriteResult>((resolve) => { finishSave = resolve; });
    });
    await act(async () => {
      expect(h.result.current.enqueue({ label: '順位', itemIds: ['b'], seibans: ['b'], laneResources: ['584'],
        apply: (display) => display, save })).toBe(true);
    });
    expect(save).toHaveBeenCalledOnce();
    expect(h.refresh).toHaveBeenCalledOnce();
    const updated = { ...items[1]!, effectiveResourceCd: '584', alternateRank: 1, itemRevision: 'b-saved', version: 1 };
    h.refresh.mockResolvedValue(refetched({ items: [items[0]!, updated], laneRevisions: { '305': 'fresh', '584': 'other-saved' } }));
    await act(async () => finishSave({ items: [updated], laneRevisions: { '584': 'other-saved' } }));
    await act(async () => finishRead(refetched({ laneRevisions: { '305': 'fresh', '584': 'other' } })));
    expect(h.result.current.items[1]).toEqual(updated);
    expect(h.result.current).toMatchObject({ pending: false, blocked: false });
    expect(h.onError).not.toHaveBeenCalled();
  });

  it.each(['while the completion is being saved', 'while the board is read after it'])('sends a reorder of another bar on the same machine %s', async (when) => {
    const h = setup({ '305': 'old' });
    let finishCompletion!: () => void;
    let finishRead!: (result: unknown) => void;
    h.refresh.mockImplementation(() => new Promise((resolve) => { finishRead = resolve; }));
    let completion!: Promise<void>;
    act(() => { completion = h.result.current.runItemWrite(items[0]!, () => new Promise<void>((resolve) => { finishCompletion = resolve; }),
      { refreshLanes: true, wait: true, rowCompletion: true }); });
    const complete = () => act(async () => { finishCompletion(); await completion; });
    if (when.includes('read')) await complete();
    let accepted!: boolean;
    act(() => { accepted = h.result.current.enqueue({ label: '順番', order: true, itemIds: ['b'], seibans: ['b'], laneResources: ['305'],
      localRequest: { operationType: 'placements', payload: { placements: [{ resourceCd: '305', after: null, before: null,
        items: [{ itemId: 'b', itemRevision: 'b-0', overrideVersion: 0, expectedMountedResourceCd: null }] }] } },
      apply: (display) => display, save: h.save, onFailed: h.failed }); });
    expect(accepted).toBe(true);
    if (!when.includes('read')) await complete();
    await act(async () => {});
    expect(h.save).toHaveBeenCalledOnce();
    await act(async () => h.requests[0]!.resolve(h.saved('b', 1, 1)));
    await act(async () => finishRead(refetched({ items: [h.saved('b', 1, 1).items![0]!], laneRevisions: { '305': 'fresh' } })));
    expect(h.result.current).toMatchObject({ pending: false, blocked: false });
    expect(h.result.current.items).toMatchObject([{ itemId: 'b', alternateRank: 1 }]);
    expect(h.failed).not.toHaveBeenCalled();
    expect(h.onError).not.toHaveBeenCalled();
  });

  it.each([['named in the reply', 'b-1', true], ['read before the completion', 'b-0', false]] as const)('accepts a sibling reorder and waits only for an unread revision (%s)', async (_, itemRevision, immediate) => {
    const h = setup({ '305': 'old' });
    h.refresh.mockImplementation(() => new Promise(() => {}));
    const sibling = { ...items[1]!, parentItemId: 'a', itemRevision: 'b-1' };
    h.rerender({ data: [items[0]!, { ...sibling, itemRevision: 'b-0' }], scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-0' });
    await act(async () => { await h.result.current.runItemWrite(items[0]!, async () => {}, { refreshLanes: true, wait: true, pieceCompletion: true,
      pieceSet: () => ({ parentItemId: 'a', sourceRowId: 'source', parentIsCompleted: false, pieces: [sibling], pieceSetVersion: 2, affectedItemIds: ['b'] }) }); });
    await act(async () => { expect(h.result.current.enqueue({ label: '順番', order: true, itemIds: ['b'], seibans: ['b'], laneResources: ['305'],
      localRequest: { operationType: 'placements', payload: { placements: [{ resourceCd: '305', after: null, before: null,
        items: [{ itemId: 'b', itemRevision, overrideVersion: 0, expectedMountedResourceCd: null }] }] } },
      apply: (display) => display, save: h.save })).toBe(true); });
    expect(h.save).toHaveBeenCalledTimes(Number(immediate));
    expect(h.onError).not.toHaveBeenCalled();
    h.unmount();
  });

  it('drops the later drag of a bar together with the one an external change dropped', async () => {
    const h = setup();
    const external = { ...items[1]!, version: 2, itemRevision: 'external', alternateRank: 8 };
    h.refresh.mockResolvedValue(refetched({ items: [items[0]!, external] }));
    const move = (row: (typeof items)[number], resourceCd: string) => h.result.current.enqueue({ label: 'move', itemIds: ['b'], seibans: ['b'], order: true,
      localRequest: { operationType: 'placements', payload: { placements: [{ resourceCd, after: null, before: null,
        items: [{ itemId: 'b', itemRevision: row.itemRevision, overrideVersion: row.version, expectedMountedResourceCd: null }] }] } },
      apply: d => ({ ...d, items: d.items.map(i => i.itemId === 'b' ? { ...i, effectiveResourceCd: resourceCd } : i) }), save: h.save, onFailed: h.failed });
    act(() => {
      h.result.current.enqueue({ label: 'split', itemIds: ['b'], seibans: ['b'], exclusive: true, refreshLanes: true, apply: d => d, save: h.save });
      expect(move(items[1]!, '307')).toBe(true);
    });
    // The other terminal's change is on screen before the bar is dragged again.
    h.rerender({ data: [items[0]!, external], scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-1' });
    act(() => { expect(move(external, '308')).toBe(true); });
    await act(async () => h.requests[0]!.resolve({}));
    expect(h.save).toHaveBeenCalledOnce();
    expect(h.onError).toHaveBeenCalledOnce();
    expect(h.failed).toHaveBeenCalledTimes(2);
    expect(h.result.current.items[1]).toEqual(external);
    h.unmount();
  });

  it.each(['rank', 'machine', 'completed', 'deleted', 'entered', 'special due'])('rolls back an external change of %s without sending', async change => {
    const h = setup();
    const row = items[1]!;
    const external = { ...row, version: 2, itemRevision: 'external',
      alternateRank: change === 'rank' ? 8 : null, isCompleted: change === 'completed', entered: change === 'entered',
      effectiveResourceCd: change === 'machine' ? '306' : '305',
      specialDue: change === 'special due' ? { kind: 'today' as const, expiresAt: '2026-12-28T08:00:00Z' } : null };
    const rows = change === 'deleted' ? [items[0]!] : [items[0]!, external];
    h.refresh.mockResolvedValue(refetched({ items: rows }));
    act(() => {
      h.result.current.enqueue({ label: 'split', itemIds: ['b'], seibans: ['b'], exclusive: true,
        refreshLanes: true, apply: d => d, save: h.save });
      expect(h.result.current.enqueue({ label: 'move', itemIds: ['b'], seibans: ['b'], order: true,
        localRequest: { operationType: 'placements', payload: { placements: [{ resourceCd: '307', after: null, before: null,
          items: [{ itemId: 'b', itemRevision: row.itemRevision, overrideVersion: row.version, expectedMountedResourceCd: null }] }] } },
        apply: d => ({ ...d, items: [items[0]!, { ...row, effectiveResourceCd: '307' }] }), save: h.save, onFailed: h.failed })).toBe(true);
    });
    expect(h.result.current.items[1]?.effectiveResourceCd).toBe('307');
    await act(async () => h.requests[0]!.resolve({}));
    expect(h.save).toHaveBeenCalledOnce();
    expect(h.onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'ほかの変更と重なったため保存しませんでした' }));
    expect(h.failed).toHaveBeenCalledOnce();
    expect(h.result.current.items).toEqual(rows);
    h.unmount();
  });

  it('ends a queued write for another lot when configuring their shared part cannot prove its old revision', async () => {
    const rows = items.map((item) => ({ ...item, fhincd: 'PART', pieceSetVersion: 1 }));
    const fresh = { ...rows[1]!, pieceSetVersion: 2, itemRevision: 'b-after-configure-and-external-change' };
    let finish!: (result: PlanningBoardWriteResult['pieceSet']) => void;
    const refresh = vi.fn().mockResolvedValue(refetched({ items: [rows[0]!, fresh] }));
    const h = renderHook(() => {
      const queue = usePlanningBoardWriteQueue({ scope: 'board', items: rows, order: [], sourceRevision: 'board-0',
        refresh, onStart: vi.fn(), onSuccess: vi.fn(), onError: vi.fn() });
      return { queue, editor: usePlanningBoardUnitOpMutation({ notify: vi.fn(), runItemWrite: queue.runItemWrite, blocked: false, refreshRequired: false }) };
    });
    const save = vi.fn(async () => '');
    let second!: Promise<unknown>;
    act(() => {
      void h.result.current.editor.run(rows[0]!, () => new Promise((resolve) => { finish = resolve; }), true);
      second = h.result.current.queue.runItemWrite(rows[1]!, save, { wait: true }).catch((error) => error);
    });
    await act(async () => finish({
      parentItemId: 'a', sourceRowId: 'source', parentIsCompleted: false, pieces: [], pieceSetVersion: 2
    }));
    expect(await second).toMatchObject({ failure: true });
    expect(save).not.toHaveBeenCalled();
    expect(h.result.current.queue.items[1]).toEqual(fresh);
  });

  it('keeps the acknowledged mount time through stale reads and releases it when counting stops', async () => {
    const h = setup();
    const timing = { itemId: 'a', expectedCountingStartedAt: '2026-10-14T01:00:00Z', countingStartedAt: '2026-10-14T01:10:02Z' };
    const renderStart = (countingStartedAt: string | null) => h.rerender({
      data: [{ ...items[0]!, countingStartedAt }, items[1]!], scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-0'
    });
    renderStart(timing.expectedCountingStartedAt);
    await act(async () => {
      h.result.current.enqueue({ label: '加工開始時刻', quiet: true, affectsLoad: false, itemIds: ['a'], seibans: ['a'],
        apply: (display) => display, save: async () => ({ mountTiming: timing }) });
    });
    renderStart(timing.expectedCountingStartedAt);
    expect(h.result.current.items[0]?.countingStartedAt).toBe(timing.countingStartedAt);
    expect(h.refresh).toHaveBeenCalledExactlyOnceWith(false, 'board-0');
    renderStart(null);
    expect(h.result.current.items[0]?.countingStartedAt).toBeNull();
    renderStart(timing.expectedCountingStartedAt);
    expect(h.result.current.items[0]?.countingStartedAt).toBe(timing.expectedCountingStartedAt);
  });

  it('keeps the latest of two quick mount time saves while a refresh still shows the first', async () => {
    const h = setup();
    const times = ['2026-10-14T01:00:00.000Z', '2026-10-14T01:10:00.000Z', '2026-10-14T01:20:00.000Z'] as const;
    const renderStart = (countingStartedAt: string) => h.rerender({
      data: [{ ...items[0]!, countingStartedAt }, items[1]!], scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-0'
    });
    renderStart(times[0]);
    for (const step of [0, 1]) {
      await act(async () => {
        h.result.current.enqueue({ label: '加工開始時刻', quiet: true, affectsLoad: false, itemIds: ['a'], seibans: ['a'], apply: (display) => display,
          save: async () => ({ mountTiming: { itemId: 'a', expectedCountingStartedAt: times[step]!, countingStartedAt: times[step + 1]! } }) });
      });
    }
    renderStart(times[1]);
    expect(h.result.current.items[0]?.countingStartedAt).toBe(times[2]);
    renderStart(times[2]);
    expect(h.result.current.items[0]?.countingStartedAt).toBe(times[2]);
  });

  it.each([false, true])('invalidates load once per drained batch only when affected: %s', async (withMove) => {
    const h = setup();
    const invalidateLoad = vi.fn();
    h.refresh.mockImplementation(async (affectsLoad = true) => { if (affectsLoad) invalidateLoad(); return { isError: false }; });
    h.change('a', 1, false); h.change('b', 2, withMove ? undefined : false); h.change('a', 3, false);
    for (const [index, id] of ['a', 'b', 'a'].entries()) {
      await act(async () => h.requests[index].resolve(h.saved(id, index + 1, index + 1)));
    }
    expect(h.refresh).toHaveBeenCalledExactlyOnceWith(withMove, 'board-0');
    expect(invalidateLoad).toHaveBeenCalledTimes(withMove ? 1 : 0);
    h.unmount();
  });

  it('passes the read list through unchanged while nothing is saved locally', async () => {
    const h = renderHook(() => usePlanningBoardWriteQueue({ scope: 'idle', items, order: [], sourceRevision: 'r',
      refresh: async () => {}, onStart: vi.fn(), onSuccess: vi.fn(), onError: vi.fn() }));
    expect(h.result.current.items).toBe(items);
    await act(async () => { h.result.current.enqueue({ label: '資源CD', itemIds: [], seibans: [],
      apply: (display) => display, save: async () => ({}) }); });
    expect(h.result.current.items).toBe(items);
    h.unmount();
  });

  it('keeps distinct start and success labels for an atomic move', async () => {
    const start = vi.fn(), success = vi.fn();
    const h = renderHook(() => usePlanningBoardWriteQueue({ scope: 'labels', items, order: [], sourceRevision: 'r',
      refresh: async () => {}, onStart: start, onSuccess: success, onError: vi.fn() }));
    await act(async () => { h.result.current.enqueue({ label: '資源CD', successLabel: '資源CDと順番', itemIds: [], seibans: [],
      apply: (display) => display, save: async () => ({}) }); });
    expect(start).toHaveBeenCalledExactlyOnceWith('資源CD');
    expect(success).toHaveBeenCalledExactlyOnceWith('資源CDと順番');
    h.unmount();
  });

  it('shows repeated input before saving and uses acknowledged revisions without losing hydrated fields', async () => {
    const h = setup(); h.change('a', 1); h.change('a', 2);
    expect(h.result.current.items[0].alternateRank).toBe(2);
    expect(h.save).toHaveBeenCalledTimes(1);
    await act(async () => h.requests[0].resolve(h.saved('a', 1, 1)));
    expect(h.save).toHaveBeenCalledTimes(2);
    expect(h.save.mock.calls[1][0].item(items[0])).toMatchObject({ itemRevision: 'a-1', version: 1 });
    h.rerender({ data: items, scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-0' });
    expect(h.result.current.items[0].alternateRank).toBe(2);
    await act(async () => h.requests[1].resolve(h.saved('a', 2, 2)));
    expect(h.result.current.items[0]).toMatchObject({ alternateRank: 2, machineName: '機種名' });
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.result.current.pending).toBe(false);
  });
  it('cancels dependent input but retains confirmed writes and continues independent input', async () => {
    const h = setup(); h.change('a', 1);
    await act(async () => h.requests[0].resolve(h.saved('a', 1, 1)));
    h.change('a', 2); h.change('a', 3); h.change('b', 4);
    h.refresh.mockResolvedValue(refetched({ items: [h.saved('a', 1, 1).items![0]!, items[1]!] }));
    await act(async () => h.requests[1].reject(new Error('conflict')));
    expect(h.failed).toHaveBeenCalledTimes(2);
    expect(h.save).toHaveBeenCalledTimes(3);
    expect(h.result.current.items.map((item) => item.alternateRank)).toEqual([1, 4]);
    await act(async () => h.requests[2].resolve(h.saved('b', 4, 1)));
    expect(h.result.current.items.map((item) => item.alternateRank)).toEqual([1, 4]);
  });
  it('keeps alternate keys through queued green saves and recovers server keys on conflict', async () => {
    const h = setup();
    const change = (alternatePartKeys: string[]) => act(() => {
      h.result.current.enqueue({ label: '交互', itemIds: [], seibans: [], order: true, guardOrder: true,
        apply: display => ({ ...display, alternatePartKeys }), save: h.save });
    });
    change(['first']);
    expect(h.result.current.alternatePartKeys).toEqual(['first']);
    act(() => { h.result.current.enqueue({ label: '製番チェック', itemIds: [], seibans: [], order: true, guardOrder: true,
      apply: display => ({ ...display, uncheckedFseibans: ['b'] }), save: h.save }); });
    await act(async () => h.requests[0].resolve({ alternatePartKeys: ['first'], uncheckedFseibans: [], sourceRevision: 'board-1' }));
    expect(h.save.mock.calls[1][0].sourceRevision).toBe('board-1');
    await act(async () => h.requests[1].resolve({ uncheckedFseibans: ['b'], sourceRevision: 'board-2' }));
    expect(h.result.current.alternatePartKeys).toEqual(['first']);
    h.refresh.mockResolvedValue({ isError: false, data: { items, sourceRevision: 'board-3', alternatePartKeys: ['remote'] } });
    change(['second']);
    change(['third']);
    await act(async () => h.requests[2].reject(staleLane));
    expect(h.result.current.alternatePartKeys).toEqual(['remote']);
    expect(h.save).toHaveBeenCalledTimes(3);
  });
  it('keeps optimistic checks above old responses and uses acknowledged revisions for queued checks', async () => {
    const h = setup();
    const check = (uncheckedFseibans: string[]) => act(() => { h.result.current.enqueue({
      label: '製番チェック', itemIds: [], seibans: ['a', 'b'], order: true,
      apply: (display) => ({ ...display, uncheckedFseibans }), save: h.save
    }); });
    check(['a']); check(['a', 'b']);
    expect(h.result.current.uncheckedFseibans).toEqual(['a', 'b']);
    await act(async () => h.requests[0].resolve({ uncheckedFseibans: ['a'], sourceRevision: 'board-1' }));
    expect(h.save.mock.calls[1][0].sourceRevision).toBe('board-1');
    await act(async () => h.requests[1].resolve({ uncheckedFseibans: ['a', 'b'], sourceRevision: 'board-2' }));
    h.rerender({ data: items, scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-0' });
    expect(h.result.current.uncheckedFseibans).toEqual(['a', 'b']);
    expect(h.result.current.order).toEqual(['a', 'b']);
  });
  it('cancels subsequent check intentions on conflict without changing the registered order', async () => {
    const h = setup();
    for (const uncheckedFseibans of [['a'], ['a', 'b']]) act(() => { h.result.current.enqueue({
      label: '製番チェック', itemIds: [], seibans: ['a', 'b'], order: true,
      apply: (display) => ({ ...display, uncheckedFseibans }), save: h.save, onFailed: h.failed
    }); });
    await act(async () => h.requests[0].reject(new Error('conflict')));
    expect(h.result.current.uncheckedFseibans).toEqual([]);
    expect(h.result.current.order).toEqual(['a', 'b']);
    expect(h.failed).toHaveBeenCalledTimes(2);
    expect(h.save).toHaveBeenCalledTimes(1);
  });
  it('blocks further writes after failed recovery without replaying cancelled input', async () => {
    const h = setup(); h.refresh.mockResolvedValue({ isError: true }); h.change('a', 1); h.change('b', 2);
    await act(async () => h.requests[0].reject(new Error('offline')));
    expect(h.result.current.blocked).toBe(true); h.change('a', 3);
    expect(h.save).toHaveBeenCalledTimes(1); expect(h.failed).toHaveBeenCalledTimes(2);
  });
  it('accepts writes after polling delivers a new revision following failed recovery', async () => {
    const h = setup(); h.refresh.mockResolvedValue({ isError: true }); h.change('a', 1);
    await act(async () => h.requests[0].reject(new Error('offline')));
    h.rerender({ data: items, scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-0' });
    expect(h.result.current.blocked).toBe(true);
    h.rerender({ data: items, scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-1' });
    expect(h.result.current.blocked).toBe(false); h.change('b', 2);
    expect(h.save).toHaveBeenCalledTimes(2);
  });
  it('uses recovery response revision before props render for independent queued order writes', async () => {
    const h = setup();
    h.refresh.mockResolvedValue(refetched({ sourceRevision: 'board-2' }));
    h.change('a', 1);
    act(() => { h.result.current.enqueue({ label: '製番順', itemIds: [], seibans: [], order: true,
      apply: (display) => display, save: h.save }); });
    await act(async () => h.requests[0].reject(new Error('conflict')));
    expect(h.save.mock.calls[1][0].sourceRevision).toBe('board-2');
    await act(async () => h.requests[1].resolve({ order: ['b', 'a'], sourceRevision: 'board-3' }));
    expect(h.result.current.order).toEqual(['b', 'a']);
    h.rerender({ data: items, scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-0' });
    expect(h.result.current.order).toEqual(['b', 'a']);
  });
  it('reports a stale lane once, rolls back, and fetches without resending', async () => {
    const h = setup();
    h.change('a', 1, false);
    h.refresh.mockResolvedValue(refetched({ sourceRevision: 'board-2' }));
    await act(async () => h.requests[0].reject(staleLane));
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.failed).toHaveBeenCalledExactlyOnceWith(staleLane);
    expect(h.onError).toHaveBeenCalledExactlyOnceWith(staleLane);
    expect(h.result.current.items[0]?.alternateRank).toBeNull();
    expect(h.result.current.blocked).toBe(false);
  });

  it('keeps the viewed board revision for a whole-list write queued behind a lane save', async () => {
    const h = setup({ '305': 'lane-0' });
    h.change('a', 1, false);
    act(() => { h.result.current.enqueue({ label: '製番チェック', itemIds: [], seibans: [], order: true, guardOrder: true,
      apply: display => display, save: h.save }); });
    await act(async () => h.requests[0].resolve({ ...h.saved('a', 1, 1), sourceRevision: 'board-2', laneRevisions: { '305': 'lane-1' } }));
    expect(h.save.mock.calls[1][0].sourceRevision).toBe('board-0');
    await act(async () => h.requests[1].reject(staleLane));
    expect(h.save).toHaveBeenCalledTimes(2);
  });
  it('uses a saved revision for a dependent lane only when the response proves its before and after hashes', async () => {
    const h = setup({ '305': 'lane-0', '584': 'other-0' });
    h.change('a', 1);
    const lane = vi.fn();
    act(() => { h.result.current.enqueue({ label: '順位', itemIds: ['b'], seibans: ['b'], laneResources: ['584'],
      apply: display => display, save: async (context) => { lane(context.laneRevisions?.(['584'])); return {}; } }); });
    await act(async () => h.requests[0].resolve({ ...h.saved('a', 1, 1), previousLaneRevisions: { '305': 'lane-0', '584': 'other-0' }, laneRevisions: { '305': 'lane-1', '584': 'other-1' } }));
    expect(lane).toHaveBeenCalledExactlyOnceWith({ '584': 'other-1' });
  });
  it('saves two queued reorders in the same lane without before hashes in the responses', async () => {
    const h = setup({ '305': 'lane-0' });
    const sent: unknown[] = [];
    const onSaved = vi.fn();
    const reorder = (itemId: string) => h.result.current.enqueue({
      label: '順位', itemIds: [itemId], seibans: [], order: true, laneResources: ['305'], apply: (display) => display,
      save: (context) => {
        sent.push(context.laneGuard('grinding', ['305']).laneRevisions);
        return h.save(context);
      }, onSaved
    });
    act(() => { expect(reorder('a')).toBe(true); expect(reorder('b')).toBe(true); });
    await act(async () => h.requests[0]!.resolve({ laneRevisions: { '305': 'lane-1' } }));
    expect(sent).toEqual([{ '305': 'lane-0' }, { '305': 'lane-1' }]);
    await act(async () => h.requests[1]!.resolve({ laneRevisions: { '305': 'lane-2' } }));
    expect(onSaved).toHaveBeenCalledTimes(2);
    expect(h.onError).not.toHaveBeenCalled();
  });
  it('keeps the original stale guard when a save also reports someone else’s change to a lane', async () => {
    const h = setup({ '305': 'lane-0', '584': 'other-0' });
    h.change('a', 1);
    const lane = vi.fn();
    act(() => { h.result.current.enqueue({ label: '順位', itemIds: ['b'], seibans: ['b'], laneResources: ['584'],
      apply: display => display, save: async (context) => { lane(context.laneRevisions?.(['584'])); return {}; } }); });
    await act(async () => h.requests[0].resolve({ ...h.saved('a', 1, 1),
      previousLaneRevisions: { '584': 'external-1' }, laneRevisions: { '584': 'other-2' } }));
    expect(lane).toHaveBeenCalledExactlyOnceWith({ '584': 'other-0' });
  });
  it('cancels a different item in the same lane after a conflict', async () => {
    const h = setup({ '305': 'lane-0' });
    h.change('a', 1); h.change('b', 2);
    await act(async () => h.requests[0].reject(staleLane));
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.failed).toHaveBeenCalledTimes(2);
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });
  it('shares a recovery and unlocks on the same successful snapshot and items', async () => {
    const hashes = { '305': 'lane-0' };
    const h = setup(hashes);
    h.rerender({ data: items, scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-0', snapshotId: 'same' });
    const same = refetched({ laneRevisions: hashes, snapshotId: 'same' });
    let finish!: (result: unknown) => void;
    h.refresh.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    h.change('a', 1);
    await act(async () => h.requests[0]!.reject(staleLane));
    expect(h.result.current.blocked).toBe(true);
    act(() => { void h.result.current.recoverConflict(); });
    expect(h.refresh).toHaveBeenCalledOnce();
    await act(async () => finish(same));
    expect(h.result.current.blocked).toBe(false);
    expect(h.result.current.pending).toBe(false);
    h.change('a', 2);
    expect(h.save).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, { '305': 'lane-0' }])('unlocks with one successful recovery for lanes absent from the viewed GET (%j)', async (hashes) => {
    const h = setup(hashes);
    h.refresh.mockResolvedValueOnce({ isError: true });
    await act(async () => { await h.result.current.recoverConflict(['未設定', 'UNKNOWN']); });
    expect(h.result.current.blocked).toBe(true);
    h.refresh.mockClear();
    await act(async () => { await h.result.current.recoverConflict(['未設定', 'UNKNOWN']); });
    expect(h.refresh).toHaveBeenCalledOnce();
    expect(h.result.current).toMatchObject({ pending: false, blocked: false });
    h.change('a', 1);
    expect(h.save.mock.calls[0]![0].laneRevisions?.(['305'])).toEqual(hashes);
  });

  it('unblocks on a new polled GET after recovery fails in a board without lane hashes', async () => {
    const h = setup();
    h.refresh.mockResolvedValue({ isError: true });
    await act(async () => { await h.result.current.recoverConflict(['305']); });
    expect(h.result.current.blocked).toBe(true);
    h.rerender({ data: items, scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-1' });
    expect(h.result.current.blocked).toBe(false);
  });

  it.each([
    { isError: true, data: { items, sourceRevision: 'board-0', laneRevisions: { '305': 'lane-0' } } },
    refetched({ laneRevisions: { '584': 'unrelated' } }),
    refetched({ items: [{ ...items[0]!, itemRevision: '' }], laneRevisions: { '305': 'lane-0' } })
  ])('requires one successful explicit reread after a failed or incomplete GET', async (result) => {
    const h = setup({ '305': 'lane-0' });
    h.refresh.mockResolvedValue(result);
    h.change('a', 1); h.change('b', 2);
    await act(async () => h.requests[0]!.reject(staleLane));
    expect(h.result.current).toMatchObject({ blocked: true, pending: false });
    expect(h.failed).toHaveBeenCalledTimes(2);
    expect(h.save).toHaveBeenCalledOnce();
    await act(async () => { expect(await h.result.current.acceptRefreshedState(async () => result)).toBe(false); });
    const rows = [{ ...items[0]!, itemRevision: 'after-read' }, items[1]!];
    h.refresh.mockResolvedValue(refetched({ items: rows, laneRevisions: { '305': 'fresh' } }));
    await act(async () => {
      expect(await h.result.current.acceptRefreshedState(h.refresh)).toBe(true);
    });
    expect(h.result.current.blocked).toBe(false);
    h.change('a', 3);
    expect(h.save.mock.calls[1]![0].item(items[0]!)).toMatchObject({ itemRevision: 'after-read' });
    expect(h.save.mock.calls[1]![0].laneRevisions?.(['305'])).toEqual({ '305': 'fresh' });
    expect(h.refresh).toHaveBeenCalledTimes(2);
  });

  it('stops waiting at the deadline and ignores a late response after explicit recovery', async () => {
    vi.useFakeTimers();
    try {
      const h = setup({ '305': 'lane-0' });
      let finish!: (result: unknown) => void;
      h.refresh.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
      h.change('a', 1);
      await act(async () => h.requests[0]!.reject(staleLane));
      await act(async () => vi.advanceTimersByTimeAsync(PLANNING_BOARD_REFRESH_TIMEOUT_MS));
      expect(h.result.current).toMatchObject({ blocked: true, pending: false });
      await act(async () => {
        expect(await h.result.current.acceptRefreshedState(async () => refetched({ laneRevisions: { '305': 'fresh' } }))).toBe(true);
      });
      await act(async () => finish(refetched({ laneRevisions: { '305': 'late' } })));
      h.change('a', 2);
      expect(h.save.mock.calls[1]![0].laneRevisions?.(['305'])).toEqual({ '305': 'fresh' });
      h.unmount();
    } finally { vi.useRealTimers(); }
  });

  it('ends the old wait on scope change and ignores the response in the new scope', async () => {
    const h = setup({ '305': 'lane-0' });
    let finish!: (result: unknown) => void;
    h.refresh.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    h.change('a', 1); h.change('b', 2);
    await act(async () => h.requests[0]!.reject(staleLane));
    expect(h.result.current.pending).toBe(true);
    h.rerender({ data: items, scope: 'new-site', order: ['b'], sourceRevision: 'new-board' });
    expect(h.result.current).toMatchObject({ blocked: false, pending: false, order: ['b'] });
    await act(async () => finish(refetched({ sourceRevision: 'old-board', laneRevisions: { '305': 'old-site' } })));
    h.change('a', 3);
    expect(h.save.mock.calls[1]![0].sourceRevision).toBe('new-board');
    expect(h.save.mock.calls[1]![0].laneRevisions?.(['305'])).toEqual({ '305': 'lane-0' });
    expect(h.failed).toHaveBeenCalledTimes(2);
  });

  it('fails only unsent writes on unmount and ignores the in-flight response', async () => {
    const h = setup(); h.change('a', 1); h.change('b', 2);
    h.unmount();
    expect(h.failed).toHaveBeenCalledTimes(1);
    await act(async () => h.requests[0].resolve(h.saved('a', 1, 1)));
    expect(h.failed).toHaveBeenCalledTimes(1); expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.refresh).not.toHaveBeenCalled();
  });
  it('holds a saved scope until item revisions are refreshed without blocking other seibans', async () => {
    const h = setup(); h.change('a', 1);
    await act(async () => h.requests[0].resolve({ awaitItemRefresh: true }));
    expect(h.result.current.hasPendingSeiban('a', true)).toBe(true);
    h.change('a', 2); h.change('b', 3);
    expect(h.save).toHaveBeenCalledTimes(2);
    await act(async () => h.requests[1].resolve(h.saved('b', 3, 1)));
    h.rerender({ data: [...items], scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-other' });
    expect(h.result.current.hasPendingSeiban('a', true)).toBe(true);
    h.rerender({ data: [{ ...items[0], itemRevision: 'a-1' }, items[1]], scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-new' });
    expect(h.result.current.hasPendingSeiban('a', true)).toBe(false);
    h.change('a', 4);
    expect(h.save).toHaveBeenCalledTimes(3);
  });
  it('keeps scope edits held when a delayed GET contains a previously confirmed item revision', async () => {
    const h = setup(); h.change('a', 1);
    await act(async () => h.requests[0].resolve(h.saved('a', 1, 1)));
    h.change('a', 2);
    await act(async () => h.requests[1].resolve({ awaitItemRefresh: true }));
    h.rerender({ data: [{ ...items[0], itemRevision: 'a-1' }, items[1]], scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-old' });
    expect(h.result.current.hasPendingSeiban('a', true)).toBe(true);
    h.rerender({ data: [{ ...items[0], itemRevision: 'a-2' }, items[1]], scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-new' });
    expect(h.result.current.hasPendingSeiban('a', true)).toBe(false);
  });
  it('releases a held seiban on an accepted refresh even when item revisions did not change', async () => {
    const h = setup(); h.change('a', 1);
    await act(async () => h.requests[0].resolve({ awaitItemRefresh: true }));
    h.rerender({ data: [...items], scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-0' });
    expect(h.result.current.hasPendingSeiban('a', true)).toBe(true);
    act(() => { h.result.current.acceptRefreshedState(); });
    expect(h.result.current.hasPendingSeiban('a', true)).toBe(false);
    h.change('a', 2);
    expect(h.save).toHaveBeenCalledTimes(2);
  });
  it('releases a seiban when a complete refresh changes only the affected items', async () => {
    const h = setup();
    const sameSeiban = items.map((item) => ({ ...item, fseiban: 'a' }));
    h.rerender({ data: sameSeiban, scope: 'site:grinding', order: ['a'], sourceRevision: 'board-0' });
    h.change('a', 1);
    await act(async () => h.requests[0].resolve({ awaitItemRefresh: true }));
    h.rerender({ data: [{ ...sameSeiban[0], itemRevision: 'a-1' }, sameSeiban[1]],
      scope: 'site:grinding', order: ['a'], sourceRevision: 'board-1' });
    expect(h.result.current.hasPendingSeiban('a', true)).toBe(false);
  });
  it('resumes an item write after a failed due refresh when only the board revision changes', async () => {
    const h = setup();
    const props = { data: [items[1]], scope: 'site:grinding', order: ['a', 'b'], sourceRevision: 'board-0' };
    h.rerender(props);
    let finish!: (result: unknown) => void;
    h.refresh.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    act(() => {
      h.result.current.enqueue({ label: '納期', itemIds: [], seibans: ['a'], wholeSeiban: true,
        apply: (display) => display, save: h.save });
    });
    await act(async () => h.requests[0].resolve({ awaitItemRefresh: true }));
    const saveItem = vi.fn(async () => 'saved');
    let queued!: Promise<string>;
    await act(async () => { queued = h.result.current.runItemWrite(items[0], saveItem, { wait: true }); });
    expect(saveItem).not.toHaveBeenCalled();
    await act(async () => finish(refetched({ items: props.data, sourceRevision: 'board-1' })));
    expect(saveItem).toHaveBeenCalledOnce();
    await expect(queued).resolves.toBe('saved');
  });
  it('ignores old responses and queued input after scope changes', async () => {
    const h = setup(); h.change('a', 1); h.change('a', 2);
    h.rerender({ data: items, scope: 'other', order: ['a', 'b'], sourceRevision: 'board-0' });
    await act(async () => h.requests[0].resolve(h.saved('a', 1, 1)));
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.result.current.items[0].alternateRank).toBeNull(); h.unmount();
  });
  it('reconciles a newer external order that arrived during the save', async () => {
    const h = setup();
    act(() => { h.result.current.enqueue({ label: '製番順', itemIds: [], seibans: [], order: true,
      apply: (display) => ({ ...display, order: ['b', 'a'] }), save: h.save }); });
    h.rerender({ data: items, scope: 'site:grinding', order: ['c', 'a'], sourceRevision: 'board-2' });
    await act(async () => h.requests[0].resolve({ order: ['b', 'a'], sourceRevision: 'board-1' }));
    expect(h.result.current.order).toEqual(['c', 'a']);
  });

  it('keeps the saved entered value until the refreshed board arrives', async () => {
    const test = setup();
    test.change('a', 1);
    const response = test.saved('a', 1, 1);
    response.items![0] = { ...response.items![0]!, entered: true };
    await act(async () => { test.requests[0].resolve(response); });
    expect(test.result.current.items[0]?.entered).toBe(true);
  });

  it('refreshes once more when a write saved after an earlier one failed', async () => {
    const h = setup();
    h.change('a', 1); h.change('b', 4);
    await act(async () => h.requests[0].reject(new Error('network')));
    const calls = h.refresh.mock.calls.length;
    await act(async () => h.requests[1].resolve(h.saved('b', 4, 1)));
    expect(h.refresh.mock.calls.length).toBe(calls + 1);
    h.unmount();
  });

  it('shows no saving or saved notice for quiet writes, but still reports failures', async () => {
    const onStart = vi.fn(); const onSuccess = vi.fn(); const onError = vi.fn();
    const refresh = async () => ({ isError: false });
    const { result } = renderHook(() => usePlanningBoardWriteQueue({ scope: 's', items, order: ['a', 'b'], sourceRevision: 'board-0', refresh, onStart, onSuccess, onError }));
    const write = (save: () => Promise<PlanningBoardWriteResult>) => act(async () => {
      result.current.enqueue({ label: '入れた分', itemIds: ['a'], seibans: ['a'], order: true, quiet: true, apply: (display) => display, save });
    });
    await write(async () => ({ sourceRevision: 'board-1' }));
    expect(onStart).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    await write(async () => { throw new Error('conflict'); });
    expect(onError).toHaveBeenCalledOnce();
  });

  describe('board version after a piece save', () => {
    const rev = (boardVersion: number) => JSON.stringify({ boardVersion, orderHash: 'hash' });
    const pieceSet = (previousSourceRevision: string, sourceRevision: string) => ({ parentItemId: 'a', pieceSetVersion: 2, sourceRowId: 'source', parentIsCompleted: false,
      pieces: [], previousSourceRevision, sourceRevision }) as unknown as NonNullable<PlanningBoardWriteResult['pieceSet']>;
    const splitThenCheck = async (previous: string) => {
      const h = setup();
      h.refresh.mockResolvedValue(refetched({ sourceRevision: rev(1) }));
      h.rerender({ data: items, scope: 'site:grinding', order: ['a', 'b'], sourceRevision: rev(1) });
      await act(async () => { await h.result.current.runItemWrite(items[0]!, async () => pieceSet(previous, rev(2)), { pieceSet: (saved) => saved, wait: true }); });
      act(() => { h.result.current.enqueue({ label: '製番チェック', itemIds: [], seibans: [], order: true, guardOrder: true,
        apply: (display) => display, save: h.save }); });
      return h.save.mock.calls[0]![0].sourceRevision;
    };
    it('sends the version after a split to the next guarded order write', async () => {
      expect(JSON.parse(await splitThenCheck(rev(1))).boardVersion).toBe(2);
    });
    it('keeps its own version when another terminal saved in between', async () => {
      expect(JSON.parse(await splitThenCheck(rev(5))).boardVersion).toBe(1);
    });
  });
});
