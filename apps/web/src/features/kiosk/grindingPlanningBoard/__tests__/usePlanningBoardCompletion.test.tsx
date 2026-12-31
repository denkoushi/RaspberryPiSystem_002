import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { memo } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { productionScheduleQueryKeys } from '../../../../api/queryKeys/productionSchedule';
import * as offline from '../offline/planningBoardOfflineContext';
import { planningBoardChainCompletedKey, planningBoardShelfCompletedKey } from '../usePlanningBoardChainItems';
import { usePlanningBoardCompletion } from '../usePlanningBoardCompletion';
import { usePlanningBoardWriteQueue } from '../usePlanningBoardWriteQueue';

import type { PlanningBoardWriteResult } from '../usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardItem, SessakuPiecesMutationResponse } from '@raspi-system/shared-types';
import type { ReactNode } from 'react';

const mocks = vi.hoisted(() => ({ rowCompletion: vi.fn() }));
vi.mock('../../../../api/hooks', () => ({
  useSetKioskProductionScheduleRowCompletion: () => ({ mutateAsync: mocks.rowCompletion })
}));

type Options = Parameters<typeof usePlanningBoardCompletion>[0];
const item = (id: string, extra: Partial<GrindingPlanningBoardItem> = {}): GrindingPlanningBoardItem => ({
  itemId: id, kind: 'row', itemRevision: `${id}-revision`, version: 1, sourceRowId: 'source-parent',
  fseiban: 'S1', fhincd: 'H1', fhinmei: '部品', machineName: '機械', productNo: 'P1', processOrder: '10',
  originalResourceCd: '305', effectiveResourceCd: '305', originalDueDate: null, effectiveDueDate: null,
  originalRank: null, alternateRank: null, plannedQuantity: 5, requiredMinutes: 100,
  lslhSurface: false, requiredMinutesKnown: true, isCompleted: false, completionSource: null,
  progress: { completed: 0, total: 1, quantityKnown: true }, ...extra
});
const piece = (id: string, extra: Partial<GrindingPlanningBoardItem> = {}) => item(`piece:${id}`, {
  kind: 'piece', parentItemId: 'parent', pieceId: id, piecePosition: id === 'a' ? 0 : 1,
  pieceSetVersion: 1, quantity: id === 'a' ? 2 : 3, parentPlannedQuantity: 5, ...extra
});
const initialPieces = () => [piece('a'), piece('b')];
const savedPieces = () => [piece('a', { pieceSetVersion: 2, itemRevision: 'saved-a', isCompleted: true, completionSource: 'manual' }),
  piece('b', { pieceSetVersion: 2, itemRevision: 'saved-b' })];
const response = (pieces = savedPieces()) => ({ pieces } as SessakuPiecesMutationResponse);
const board = (items: GrindingPlanningBoardItem[], snapshotId = 'initial', seibanOrder = ['S1']) => ({
  siteKey: 'site-1', snapshotId, seibanOrder, sourceRevision: 'board-revision', items, resourceCategories: { '305': 'cutting' }
} as NonNullable<Options['data']>);

function setup(items = initialPieces(), withLanes = false) {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue();
  const refetch = vi.fn().mockResolvedValue({});
  const onError = vi.fn();
  const laneRevisions = withLanes ? { '305': 'lane' } : undefined;
  const options: Options = {
    data: { ...board(items), laneRevisions }, boardQuery: { isPlaceholderData: false }, category: 'cutting',
    queuedItems: items, applyArrival: (item) => item, arrivalOverlayIds: new Set<string>(), status: 'incomplete',
    interactionLocked: false, bulkReady: true, writePending: false, runItemWrite: vi.fn(), hasPendingItem: () => false, exclusiveItemIds: new Set(),
    currentItemsRef: { current: items }, completePiece: vi.fn().mockResolvedValue(response()),
    notify: vi.fn(), onCompleted: vi.fn(), onIncomplete: vi.fn()
  };
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook((props: Options) => {
    const queue = usePlanningBoardWriteQueue({ scope: 'board', items: props.queuedItems as GrindingPlanningBoardItem[],
      order: [], laneRevisions, sourceRevision: 'board-revision', refresh: refetch, onStart: vi.fn(), onSuccess: vi.fn(), onError });
    const completion = usePlanningBoardCompletion({ ...props, runItemWrite: queue.runItemWrite,
      hasPendingItem: withLanes ? queue.hasPendingItem : props.hasPendingItem,
      exclusiveItemIds: withLanes ? queue.exclusiveItemIds : props.exclusiveItemIds });
    return { ...completion, enqueue: queue.enqueue };
  }, { initialProps: options, wrapper });
  return { ...hook, client, options, refetch, invalidate, wrapper, onError };
}

beforeEach(() => { mocks.rowCompletion.mockReset().mockResolvedValue({}); });

describe('usePlanningBoardCompletion piece overlays', () => {
  function pendingOrder(entry: GrindingPlanningBoardItem, wholeSeiban = false) {
    const h = setup([entry], true);
    const saveMount = vi.fn().mockResolvedValue(undefined);
    h.rerender({ ...h.options, saveMount });
    const saved = { ...entry, version: 2, itemRevision: 'ordered' };
    h.refetch.mockResolvedValue({ isError: false, data: { ...board([saved]), laneRevisions: { '305': 'new' } } });
    let finish!: (result: PlanningBoardWriteResult) => void, fail!: (error: Error) => void;
    act(() => {
      h.result.current.enqueue({ label: '順位', order: !wholeSeiban, wholeSeiban,
        itemIds: wholeSeiban ? [] : [entry.itemId], seibans: [entry.fseiban], apply: display => display,
        save: context => {
          context.item(entry);
          return new Promise((resolve, reject) => { finish = resolve; fail = reject; });
        } });
    });
    return { ...h, finish, fail, saved, saveMount };
  }

  it.each([false, true])('queues piece completion behind a save and sends once (wholeSeiban=%s)', async whole => {
    const entry = piece('a'), h = pendingOrder(entry, whole);
    let completion!: Promise<void>;
    act(() => { completion = h.result.current.toggleCompletion(entry, 'complete'); });
    expect(h.result.current.hiddenCompletedItems.map(row => row.itemId)).toEqual([entry.itemId]);
    expect(h.options.completePiece).not.toHaveBeenCalled();
    await act(async () => { h.finish(whole ? { awaitItemRefresh: true } : { items: [h.saved] }); await completion; });
    expect(h.options.completePiece).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ itemRevision: 'ordered', expectedPieceSetVersion: 1 }));
  });

  it.each([null, '305'])('shows a queued mount toggle immediately and sends the saved revision once (mounted=%s)', async mountedResourceCd => {
    const entry = item('mount', { mountedResourceCd }), h = pendingOrder(entry);
    let toggle!: Promise<void>;
    act(() => { toggle = h.result.current.mountActions.toggle(entry, '305'); });
    const next = mountedResourceCd ? null : '305';
    expect(h.result.current.displayItems[0]?.mountedResourceCd).toBe(next);
    expect(h.saveMount).not.toHaveBeenCalled();
    await act(async () => { h.finish({ items: [h.saved] }); await toggle; });
    expect(h.saveMount).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      items: [expect.objectContaining({ mountedResourceCd: next, itemRevision: 'ordered', overrideVersion: 2 })]
    }));
  });

  it('restores a queued completion and reports only the failed order', async () => {
    const entry = item('parent'), h = pendingOrder(entry);
    let completion!: Promise<void>;
    act(() => { completion = h.result.current.toggleCompletion(entry, 'complete'); });
    expect(h.result.current.displayItems).toHaveLength(0);
    await act(async () => { h.fail(new Error('order failed')); await completion; });
    expect(mocks.rowCompletion).not.toHaveBeenCalled();
    expect(h.result.current.displayItems.map(row => row.itemId)).toEqual([entry.itemId]);
    expect(h.onError).toHaveBeenCalledOnce();
    expect(h.options.notify).not.toHaveBeenCalled();
  });

  it('restarts the first chain read after a piece completion', async () => {
    const h = setup();
    h.invalidate.mockRestore();
    const answers: ((value: ReturnType<typeof board>) => void)[] = [];
    const chain = new QueryObserver(h.client, { queryKey: [...planningBoardChainCompletedKey, 'S1'],
      queryFn: () => new Promise<ReturnType<typeof board>>(resolve => { answers.push(resolve); }) });
    const stop = chain.subscribe(() => undefined);
    try {
      expect(answers).toHaveLength(1);
      await act(async () => { await h.result.current.toggleCompletion(piece('a'), 'complete'); });
      await waitFor(() => expect(answers).toHaveLength(2));
      const done = savedPieces()[0]!;
      answers[1]!(board([done]));
      await waitFor(() => expect(chain.getCurrentResult().data?.items).toEqual([done]));
      answers[0]!(board([]));
      await Promise.resolve();
      expect(chain.getCurrentResult().data?.items).toEqual([done]);
    } finally { stop(); }
  });

  it('keeps the completion callback stable and captures the latest response snapshot', async () => {
    const rows = [item('ordinary')];
    const h = setup(rows);
    const toggle = h.result.current.toggleCompletion;
    h.rerender({ ...h.options, data: board(structuredClone(rows), 'latest') });
    expect(h.result.current.toggleCompletion).toBe(toggle);
    await act(async () => { await toggle(rows[0]!, 'complete'); });
    expect(h.result.current.completionOverlay.get('ordinary')?.snapshotId).toBe('latest');
  });

  it.each(['complete', 'all'] as const)('keeps instant undo in the selected schedule sources with status %s', async (status) => {
    const entry = item('ordinary');
    const h = setup([entry]);
    h.rerender({ ...h.options, scheduleSource: 'general' });
    await act(async () => { await h.result.current.toggleCompletion(entry, 'complete'); });
    const filtered = { ...h.options, status, queuedItems: [] };
    h.rerender({ ...filtered, scheduleSource: 'dCompany', boardQuery: { isPlaceholderData: true } });
    expect(h.result.current.displayItems).toEqual([]);
    h.rerender({ ...filtered, scheduleSource: 'dCompany', data: board([], 'd-only', ['D1']) });
    expect(h.result.current.displayItems).toEqual([]);
    h.rerender({ ...filtered, scheduleSource: 'both', data: board([], 'both', ['S1', 'D1']) });
    expect(h.result.current.displayItems).toMatchObject([{ itemId: entry.itemId, isCompleted: true }]);
    h.rerender({ ...filtered, scheduleSource: 'general', data: board([], 'general-only') });
    expect(h.result.current.displayItems).toMatchObject([{ itemId: entry.itemId, isCompleted: true }]);
    await act(async () => { await h.result.current.toggleCompletion(entry, 'incomplete'); });
    expect(mocks.rowCompletion).toHaveBeenLastCalledWith({ rowId: entry.sourceRowId, intent: 'incomplete', laneCategory: 'cutting' });
  });

  it('updates the shelf and invalidates both completed lists only after local completion and undo replies', async () => {
    const a = piece('a'), done = savedPieces()[0]!;
    const localBase = { board: board([a]), devicePartition: 'd', siteKey: 'site-1',
      category: 'cutting', plant: 'sendai', scheduleSource: 'both', dueSource: 'excel' } as const;
    const { result } = renderHook(offline.usePlanningBoardOffline);
    let saved!: (row: GrindingPlanningBoardItem, intent: 'complete' | 'incomplete') => void;
    const enqueue = vi.fn().mockResolvedValue('own');
    const outbox = { enqueue, savedCompletion: () => done, subscribeCompletion: (listener: typeof saved) => {
      saved = listener;
    } } as unknown as typeof result.current.outbox;
    const mock = vi.spyOn(offline, 'usePlanningBoardOffline').mockReturnValue({ ...result.current, localOperationEnabled: true, outbox });
    try {
      const h = setup([a]);
      h.rerender({ ...h.options, localBase });
      const key = [...planningBoardShelfCompletedKey, 'scope'];
      h.client.setQueryData(key, { ...board([]), category: 'cutting' });
      const grinding = { ...board([]), category: 'grinding' };
      h.client.setQueryData([...planningBoardShelfCompletedKey, 'grinding'], grinding);
      const rows = () => h.client.getQueryData<ReturnType<typeof board>>(key)?.items;
      const keys = () => h.invalidate.mock.calls.map(([filters]) => filters?.queryKey);
      const both = [planningBoardShelfCompletedKey, planningBoardChainCompletedKey];
      await act(async () => { await h.result.current.toggleCompletion(a, 'complete'); });
      expect(enqueue).toHaveBeenCalledOnce();
      expect(rows()).toEqual([]);
      expect(keys()).toEqual([]);
      act(() => saved(done, 'complete'));
      h.rerender({ ...h.options, localBase });
      expect(rows()).toEqual([done]);
      expect(h.client.getQueryData([...planningBoardShelfCompletedKey, 'grinding'])).toBe(grinding);
      expect(keys()).toEqual(both);
      expect(h.invalidate.mock.calls.map(([filters]) => filters?.refetchType)).toEqual(['none', undefined]);
      await act(async () => { await h.result.current.toggleCompletion(done, 'incomplete'); });
      expect(rows()).toEqual([done]);
      expect(keys()).toEqual(both);
      act(() => saved(a, 'incomplete'));
      expect(rows()).toEqual([]);
      expect(keys()).toEqual([...both, ...both]);
      // A read that started before the save must not bring the old list back.
      void h.client.fetchQuery({ queryKey: key, queryFn: () => new Promise(() => undefined) });
      act(() => saved(done, 'complete'));
      expect(h.invalidate.mock.calls.at(-2)![0]).toEqual({ queryKey: planningBoardShelfCompletedKey });
      // The first read of a new list has no data to add the row to.
      const answers: ((value: ReturnType<typeof board>) => void)[] = [];
      const first = new QueryObserver(h.client, { queryKey: [...planningBoardShelfCompletedKey, 'first'],
        queryFn: () => new Promise<ReturnType<typeof board>>(resolve => { answers.push(resolve); }) });
      const stop = first.subscribe(() => undefined);
      act(() => saved(done, 'complete'));
      await waitFor(() => expect(answers).toHaveLength(2));
      answers[0]!(board([]));
      answers[1]!(board([done]));
      await waitFor(() => expect(first.getCurrentResult().data?.items).toEqual([done]));
      stop();
    } finally { mock.mockRestore(); }
  });

  it('advances a stale piece outside the undo record using savedCompletion without an operation ID', async () => {
    const stale = savedPieces()[0]!;
    const localBase = { board: board([stale]), devicePartition: 'd', siteKey: 'site-1',
      category: 'cutting', plant: 'sendai', scheduleSource: 'both', dueSource: 'excel' } as const;
    const { result } = renderHook(offline.usePlanningBoardOffline);
    const enqueue = vi.fn().mockResolvedValue('undo');
    const savedCompletion = vi.fn(() => ({ ...stale, itemRevision: 'advanced', pieceSetVersion: 3 }));
    const outbox = { enqueue, savedCompletion } as unknown as typeof result.current.outbox;
    const mock = vi.spyOn(offline, 'usePlanningBoardOffline').mockReturnValue({ ...result.current, localOperationEnabled: true, outbox });
    try {
      const h = setup([stale]);
      h.rerender({ ...h.options, localBase });
      await act(async () => { await h.result.current.toggleCompletion(stale, 'incomplete'); });
      expect(savedCompletion).toHaveBeenCalledExactlyOnceWith(stale);
      expect(enqueue.mock.lastCall![0].payload).toMatchObject({ intent: 'incomplete', itemRevision: 'advanced', expectedPieceSetVersion: 3 });
    } finally { mock.mockRestore(); }
  });

  it('marks local row, piece and operation completions for omitted lane revisions', async () => {
    const row = item('ordinary');
    const part = piece('a', { ops: [{ opNo: 10, minutes: 20 }] });
    const localBase = { board: board([row, part]), devicePartition: 'd', siteKey: 'site-1',
      category: 'cutting', plant: 'sendai', scheduleSource: 'both', dueSource: 'excel' } as const;
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(offline.usePlanningBoardOffline);
    const outbox = { enqueue } as unknown as typeof result.current.outbox;
    const mock = vi.spyOn(offline, 'usePlanningBoardOffline').mockReturnValue({ ...result.current, localOperationEnabled: true, outbox });
    try {
      const h = setup([row, part]);
      h.rerender({ ...h.options, localBase, completePieceOp: vi.fn() });
      await act(async () => { await h.result.current.toggleCompletion(part, 'complete', 10); });
      await act(async () => { await h.result.current.toggleCompletion(part, 'complete'); });
      await act(async () => { await h.result.current.toggleCompletion(row, 'complete'); });
      expect(enqueue.mock.calls.map(([op]) => op)).toMatchObject([
        { operationType: 'piece/op-completion', payload: { omitLaneRevisions: true, opNo: 10 } },
        { operationType: 'piece/completion', payload: { omitLaneRevisions: true } },
        { operationType: 'completion', payload: { omitLaneRevisions: true, expectedCompleted: false } }
      ]);
      expect(h.refetch).not.toHaveBeenCalled();
    } finally { mock.mockRestore(); }
  });

  it.each(['row', 'piece', 'siblings', 'pending piece', 'pending row', 'rejected', 'newer chip'] as const)(
    'uses the matching local completion version for undo: %s', async kind => {
      const a = piece('a'), b = piece('b');
      const siblings = kind === 'siblings' || kind === 'pending piece';
      const entry = siblings ? b : kind === 'piece' ? a : item('ordinary');
      const rows = siblings ? [a, b] : [entry];
      const localBase = { board: board(rows), devicePartition: 'd', siteKey: 'site-1',
        category: 'cutting', plant: 'sendai', scheduleSource: 'both', dueSource: 'excel' } as const;
      const enqueue = vi.fn().mockResolvedValueOnce(siblings ? 'first' : 'own').mockResolvedValue('own');
      const saved = new Map<string, GrindingPlanningBoardItem>();
      const operations: object[] = [];
      const { result } = renderHook(offline.usePlanningBoardOffline);
      const outbox = { enqueue, operations, savedCompletion: (row: GrindingPlanningBoardItem, id?: string) => id === undefined ? row : saved.get(id) } as unknown as typeof result.current.outbox;
      const mock = vi.spyOn(offline, 'usePlanningBoardOffline').mockReturnValue({ ...result.current, localOperationEnabled: true, outbox });
      try {
        const h = setup(rows);
        h.rerender({ ...h.options, localBase });
        const toggle = h.result.current.toggleCompletion;
        if (siblings) await act(async () => { await toggle(a, 'complete'); });
        await act(async () => { await toggle(entry, 'complete'); });
        const done = { ...entry, isCompleted: true, completionSource: 'manual' as const };
        const newer = { ...done, itemRevision: 'other', version: 9 };
        const own = enqueue.mock.lastCall![0];
        if (kind === 'pending piece' || kind === 'pending row') {
          operations.push({ ...own, operationId: 'retry', originalOperationId: 'own', state: kind === 'pending row' ? 'failed' : 'sending',
            payload: { ...own.payload, itemRevision: 'advanced', overrideVersion: 2, expectedPieceSetVersion: 2 } });
        } else if (kind !== 'rejected') {
          saved.set('own', { ...done, itemRevision: 'saved', ...(entry.kind === 'piece' ? { pieceSetVersion: siblings ? 3 : 2 } : {}) });
        }
        h.rerender({ ...h.options, localBase, queuedItems: [newer], currentItemsRef: { current: [newer] } });
        await act(async () => { await toggle(kind === 'newer chip' ? newer : done, 'incomplete'); });
        const pending = kind.startsWith('pending');
        const itemRevision = pending ? 'advanced' : kind === 'rejected' ? entry.itemRevision : kind === 'newer chip' ? 'other' : 'saved';
        expect(enqueue.mock.lastCall![0].payload).toMatchObject({ intent: 'incomplete', itemRevision,
          ...(entry.kind === 'piece' ? { expectedPieceSetVersion: kind === 'siblings' ? 3 : 2 }
            : { expectedCompleted: true, overrideVersion: pending ? 2 : kind === 'newer chip' ? 9 : entry.version }) });
      } finally { mock.mockRestore(); }
    });

  it('keeps instant undo when a row belongs to both schedule sources', async () => {
    const entry = item('both-sources');
    const h = setup([entry]);
    h.rerender({ ...h.options, scheduleSource: 'both' });
    await act(async () => { await h.result.current.toggleCompletion(entry, 'complete'); });
    h.rerender({ ...h.options, scheduleSource: 'dCompany', status: 'complete', queuedItems: [], data: board([], 'd-only') });
    expect(h.result.current.displayItems).toMatchObject([{ itemId: entry.itemId, isCompleted: true }]);
  });

  it('returns completed rows that the status filter drops', () => {
    const rows = [item('open'), item('done', { isCompleted: true, completionSource: 'manual' })];
    const h = setup(rows);
    expect(h.result.current.displayItems.map(row => row.itemId)).toEqual(['open']);
    expect(h.result.current.hiddenCompletedItems.map(row => row.itemId)).toEqual(['done']);
  });

  it('reports a blocked ordinary completion only when tapped', async () => {
    const row = item('ordinary'), h = setup([row]);
    h.rerender({ ...h.options, writePending: true });
    expect(h.options.notify).not.toHaveBeenCalled();
    await act(async () => { await h.result.current.toggleCompletion(row, 'complete'); });
    expect(h.options.notify).toHaveBeenCalledOnce();
    expect(mocks.rowCompletion).not.toHaveBeenCalled();
  });

  it('blocks piece completion from any surface until bulkReady while keeping ordinary completion available', async () => {
    const rows = [...initialPieces(), item('ordinary')];
    const h = setup(rows);
    h.rerender({ ...h.options, bulkReady: false });
    await act(async () => { await h.result.current.toggleCompletion(rows[0]!, 'complete'); });
    expect(h.options.completePiece).not.toHaveBeenCalled();
    await act(async () => { await h.result.current.toggleCompletion(rows[2]!, 'complete'); });
    expect(mocks.rowCompletion).toHaveBeenCalledTimes(1);
  });

  it('keeps the changing parent disabled but accepts its completion when invoked', async () => {
    const rows = [item('parent'), item('unrelated')];
    const h = setup(rows);
    h.rerender({ ...h.options, exclusiveItemIds: new Set(['parent']), hasPendingItem: (entry) => entry.itemId === 'parent' });
    expect([...h.result.current.completionPendingItemIds]).toEqual(['parent']);
    await act(async () => { await h.result.current.toggleCompletion(rows[0]!, 'complete'); });
    expect(mocks.rowCompletion).toHaveBeenCalledOnce();
    mocks.rowCompletion.mockClear();
    await act(async () => { await h.result.current.toggleCompletion(rows[1]!, 'complete'); });
    expect(mocks.rowCompletion).toHaveBeenCalledExactlyOnceWith({ rowId: rows[1]!.sourceRowId, intent: 'complete', laneCategory: 'cutting' });
    h.rerender(h.options);
    expect(h.result.current.completionPendingItemIds.size).toBe(0);
  });

  it.each(['pieceId', 'pieceSetVersion', 'parentItemId'] as const)('disables malformed pieces missing %s', async (field) => {
    const invalid = piece('a', { [field]: undefined });
    const h = setup([invalid, piece('b'), item('ordinary')]);
    expect([...h.result.current.completionPendingItemIds]).toEqual([invalid.itemId]);
    await act(async () => { await h.result.current.toggleCompletion(invalid, 'complete'); });
    expect(h.options.completePiece).not.toHaveBeenCalled();
  });

  it('disables every parent’s pieces until bulk data is ready', () => {
    const entries = [...initialPieces(), piece('other', { parentItemId: 'other' }), item('ordinary')];
    const h = setup(entries);
    h.rerender({ ...h.options, bulkReady: false });
    expect([...h.result.current.completionPendingItemIds].sort()).toEqual(['piece:a', 'piece:b', 'piece:other']);
    h.rerender(h.options);
    expect(h.result.current.completionPendingItemIds.size).toBe(0);
  });
  it('keeps piece write pending props scoped to the affected parent; unrelated pieces stay enabled', () => {
    const h = setup([...initialPieces(), piece('other', { parentItemId: 'other' })]);
    h.rerender({ ...h.options, exclusiveItemIds: new Set(['parent', 'piece:a', 'piece:b']) });
    expect([...h.result.current.completionPendingItemIds].sort()).toEqual(['parent', 'piece:a', 'piece:b']);
    h.rerender(h.options);
    expect(h.result.current.completionPendingItemIds.size).toBe(0);
  });

  it.each(['piece', 'row'] as const)('matches HEAD incomplete filtering and keeps undo available for %s completion', async (kind) => {
    const entry = kind === 'piece' ? piece('a') : item('ordinary');
    const h = setup([entry]);
    await act(async () => { await h.result.current.toggleCompletion(entry, 'complete'); });
    expect(h.result.current.displayItems).toHaveLength(0);
    expect(h.options.onCompleted).toHaveBeenCalledTimes(1);
    await act(async () => { await h.result.current.toggleCompletion(entry, 'incomplete'); });
    expect(h.options.onIncomplete).toHaveBeenCalledTimes(1);
  });

  it('does not scan ordinary rows or change pending IDs when the write queue switches pending with zero pieces', () => {
    const readKind = vi.fn(() => 'row' as const);
    const items = Array.from({ length: 1000 }, (_, index) => ({ ...item(String(index)), get kind() { return readKind(); } }));
    const h = setup(items);
    const pendingIds = h.result.current.completionPendingItemIds;
    const displayed = h.result.current.displayItems;
    readKind.mockClear();
    h.rerender({ ...h.options, writePending: true });
    expect(h.result.current.completionPendingItemIds).toBe(pendingIds);
    expect(h.result.current.displayItems).toBe(displayed);
    expect(readKind).not.toHaveBeenCalled();
    h.rerender({ ...h.options, bulkReady: false });
    expect(h.result.current.completionPendingItemIds).toBe(pendingIds);
    expect(readKind).not.toHaveBeenCalled();
    h.rerender(h.options);
    expect(h.result.current.completionPendingItemIds).toBe(pendingIds);
    expect(readKind).not.toHaveBeenCalled();
  });

  it('matches overlays for several parents with one indexed scan of the refreshed pieces', async () => {
    const items = Array.from({ length: 4 }, (_, parent) => initialPieces().map((entry) => ({ ...entry,
      itemId: `${entry.itemId}:${parent}`, pieceId: `${entry.pieceId}:${parent}`, parentItemId: `parent:${parent}` }))).flat();
    const h = setup(items);
    const saved = items.map((entry) => ({ ...entry, pieceSetVersion: 2 }));
    vi.mocked(h.options.completePiece).mockImplementation(async ({ pieceId }) => ({ pieces: saved.filter((entry) =>
      entry.parentItemId === saved.find((candidate) => candidate.pieceId === pieceId)?.parentItemId) } as SessakuPiecesMutationResponse));
    for (let parent = 0; parent < 4; parent++) {
      await act(async () => { await h.result.current.toggleCompletion(items[parent * 2]!, 'complete'); });
    }
    expect(h.result.current.completionOverlay.size).toBe(8);
    const readKind = vi.fn(() => 'piece' as const);
    const refreshed = saved.map((entry) => ({ ...entry, get kind() { return readKind(); } }));
    h.rerender({ ...h.options, data: board(refreshed, 'acknowledged') });
    expect(h.result.current.completionOverlay.size).toBe(0);
    expect(readKind.mock.calls.length).toBeLessThanOrEqual(refreshed.length * 2);
  });

  it('drops saved overlays at an equal set version and uses a fresh parent-only revision on the next write', async () => {
    const h = setup();
    await act(async () => { await h.result.current.toggleCompletion(piece('a'), 'complete'); });
    expect(h.result.current.completionOverlay.size).toBe(2);
    const fresh = savedPieces().map((entry) => ({ ...entry, itemRevision: `csv-updated-${entry.pieceId}` }));
    h.options.currentItemsRef.current = fresh;
    h.rerender({ ...h.options, data: board(fresh, 'csv-update') });
    expect(h.result.current.completionOverlay.size).toBe(0);
    await act(async () => { await h.result.current.toggleCompletion(piece('a'), 'incomplete'); });
    expect(h.options.completePiece).toHaveBeenLastCalledWith(expect.objectContaining({ itemRevision: 'csv-updated-a', expectedPieceSetVersion: 2 }));
  });

  it('keeps saved overlays only while GET still has an older piece set', async () => {
    const h = setup();
    await act(async () => { await h.result.current.toggleCompletion(piece('a'), 'complete'); });
    h.rerender({ ...h.options, data: board(initialPieces(), 'older-get') });
    expect(h.result.current.completionOverlay.get('piece:a')?.item.itemRevision).toBe('saved-a');
    h.rerender({ ...h.options, data: board(savedPieces(), 'acknowledged') });
    expect(h.result.current.completionOverlay.size).toBe(0);
  });

  it.each(['missing-piece', 'newer-set', 'imported-parent', 'missing-parent'] as const)(
    'drops every sibling overlay after GET replaces the parent: %s', async (change) => {
      const h = setup();
      await act(async () => { await h.result.current.toggleCompletion(piece('a'), 'complete'); });
      const changed = change === 'missing-piece' ? [piece('b')]
        : change === 'newer-set' ? [piece('c', { pieceSetVersion: 3 }), piece('d', { pieceSetVersion: 3 })]
          : change === 'imported-parent' ? [item('parent', { isCompleted: true, completionSource: 'import' })] : [];
      h.rerender({ ...h.options, data: board(changed, 'other-client') });
      expect(h.result.current.completionOverlay.size).toBe(0);
    }
  );

  it.each(['success', 'first conflict', 'second conflict', 'moved elsewhere', 'unread'])('shows sibling completions immediately and saves in order: %s', async outcome => {
    const h = setup(initialPieces(), true);
    if (outcome === 'moved elsewhere') h.refetch.mockResolvedValue({ isError: false, data: { ...board([savedPieces()[0]!,
      { ...savedPieces()[1]!, itemRevision: 'moved', effectiveResourceCd: '584' }]), laneRevisions: { '305': 'new', '584': 'new' } } });
    const save = vi.mocked(h.options.completePiece);
    const conflict = { isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_SESSAKU_PIECES' } } };
    let finishFirst!: () => void, finishSecond!: () => void;
    save.mockImplementationOnce(() => new Promise((resolve, reject) => {
      finishFirst = () => outcome === 'first conflict' ? reject(conflict) : resolve({ ...response(), pieceSetVersion: 2,
        previousItemRevisions: { 'piece:a': 'piece:a-revision', 'piece:b': outcome === 'moved elsewhere' || outcome === 'unread' ? 'remote' : 'piece:b-revision' } });
    })).mockImplementationOnce(() => new Promise((resolve, reject) => {
      const both = savedPieces().map(entry => ({ ...entry, pieceSetVersion: 3, isCompleted: true, completionSource: 'manual' as const }));
      finishSecond = () => outcome === 'second conflict' ? reject(conflict) : resolve({ ...response(both), pieceSetVersion: 3 });
    }));
    let first!: Promise<void>, second!: Promise<void>;
    act(() => { first = h.result.current.toggleCompletion(piece('a'), 'complete'); });
    expect(h.result.current.completionBlockedItemIds.has('piece:a')).toBe(true);
    expect(h.result.current.completionBlockedItemIds.has('piece:b')).toBe(false);
    expect(h.result.current.completionPendingItemIds.has('piece:b')).toBe(true);
    h.options.currentItemsRef.current = [piece('b')];
    act(() => { second = h.result.current.toggleCompletion(piece('b'), 'complete'); });
    expect(h.result.current.hiddenCompletedItems.map(entry => entry.itemId)).toEqual(['piece:a', 'piece:b']);
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pieceId: 'a', expectedPieceSetVersion: 1 }));
    await act(async () => { finishFirst(); await first; });
    if (outcome === 'first conflict') {
      await act(async () => { await second; });
      expect(save).toHaveBeenCalledTimes(1);
      expect(h.result.current.displayItems.map(entry => entry.itemId)).toEqual(['piece:a', 'piece:b']);
    } else if (outcome === 'moved elsewhere' || outcome === 'unread') {
      await act(async () => { await second; });
      expect(save).toHaveBeenCalledTimes(1);
      expect(h.result.current.displayItems.map(entry => entry.itemId)).toEqual(['piece:b']);
      const [reported, silent] = outcome === 'unread' ? [h.onError, h.options.notify] : [h.options.notify, h.onError];
      expect(reported).toHaveBeenCalledOnce();
      expect(silent).not.toHaveBeenCalled();
      if (outcome === 'unread') expect(h.onError).toHaveBeenCalledWith(expect.objectContaining({ message: '最新状態を取得できなかったため保存しませんでした' }));
      else expect(h.options.notify).toHaveBeenCalledWith('ほかの変更と重なったため保存しませんでした', 'error');
    } else {
      expect(h.result.current.completionPendingParentIds.has('parent')).toBe(true);
      expect(h.result.current.hiddenCompletedItems.map(entry => entry.itemId)).toEqual(['piece:a', 'piece:b']);
      expect(save).toHaveBeenNthCalledWith(2, expect.objectContaining({ pieceId: 'b', expectedPieceSetVersion: 2, itemRevision: 'saved-b' }));
      await act(async () => { finishSecond(); await second; });
      expect(save).toHaveBeenCalledTimes(2);
      expect(h.result.current.displayItems.map(entry => entry.itemId)).toEqual(outcome === 'success' ? [] : ['piece:b']);
      expect(h.result.current.hiddenCompletedItems.map(entry => entry.itemId)).toEqual(outcome === 'success' ? ['piece:a', 'piece:b'] : ['piece:a']);
    }
    expect(h.result.current.completionPendingParentIds.size).toBe(0);
  });

  it('clears the parent row overlay as well as piece overlays after changing pieces', async () => {
    const h = setup([item('parent')]);
    await act(async () => { await h.result.current.toggleCompletion(item('parent'), 'complete'); });
    await act(async () => { await h.result.current.toggleCompletion(item('parent'), 'incomplete'); });
    expect(h.result.current.completionOverlay.has('parent')).toBe(true);
    act(() => { h.result.current.clearPieceCompletion('parent'); });
    expect(h.result.current.completionOverlay.size).toBe(0);
  });

  it.each([409, 403])('refreshes after a %i completion failure and removes the optimistic overlay', async (status) => {
    const h = setup();
    vi.mocked(h.options.completePiece).mockRejectedValueOnce({ isAxiosError: true, response: { status, data: { errorCode: status === 409 ? 'STALE_SESSAKU_PIECES' : undefined } } });
    await act(async () => { await h.result.current.toggleCompletion(piece('a'), 'complete'); });
    expect(h.refetch).toHaveBeenCalledTimes(1);
    expect(h.result.current.completionOverlay.size).toBe(0);
    if (status === 409) expect(h.options.notify).toHaveBeenCalledWith('ほかの変更と重なったため保存しませんでした', 'error');
  });

  it.each(['saved', 'failed'] as const)('shows a completion while an earlier save is still running, then follows its own result: %s', async (outcome) => {
    const rows = [item('ordinary'), piece('a'), piece('b')];
    const h = setup(rows);
    let finish: () => void = () => undefined;
    mocks.rowCompletion.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    if (outcome === 'failed') vi.mocked(h.options.completePiece).mockRejectedValueOnce(new Error('offline'));
    let first: Promise<void> = Promise.resolve(), second: Promise<void> = Promise.resolve();
    act(() => { first = h.result.current.toggleCompletion(rows[0]!, 'complete'); });
    act(() => { second = h.result.current.toggleCompletion(rows[1]!, 'complete'); });
    expect(h.options.completePiece).not.toHaveBeenCalled();
    expect(h.result.current.displayItems.map(row => row.itemId)).toEqual(['piece:b']);
    expect(h.result.current.hiddenCompletedItems.map(row => row.itemId)).toEqual(['ordinary', 'piece:a']);
    await act(async () => { finish(); await first; await second; });
    expect(h.options.completePiece).toHaveBeenCalledTimes(1);
    expect(h.result.current.displayItems.map(row => row.itemId)).toEqual(outcome === 'saved' ? ['piece:b'] : ['piece:a', 'piece:b']);
  });

  it('performs one explicit board GET on successful piece completion', async () => {
    const h = setup();
    await act(async () => { await h.result.current.toggleCompletion(piece('a'), 'complete'); });
    expect(h.refetch).toHaveBeenCalledTimes(1);
    expect(h.invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
      ['kiosk-grinding-planning-board-shelf-completed'], [...productionScheduleQueryKeys.grindingPlanningBoardAll, 'chain-completed']
    ]);
  });
});

describe('usePlanningBoardCompletion without pieces', () => {
  it('optimistically mounts and restores the previous state when removing the mount fails', async () => {
    const entry = item('mount');
    const h = setup([entry]);
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const saveMount = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((done) => { resolve = done; }))
      .mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
    h.rerender({ ...h.options, saveMount });
    let write!: Promise<void>;
    act(() => { write = h.result.current.mountActions.toggle(entry, '305'); });
    expect(h.result.current.displayItems[0]?.mountedResourceCd).toBe('305');
    expect(h.result.current.completionPendingItemIds.has(entry.itemId)).toBe(true);
    expect(saveMount).toHaveBeenCalledExactlyOnceWith({ sourceRevision: 'board-revision', items: [{
      itemId: entry.itemId, itemRevision: entry.itemRevision, overrideVersion: entry.version, mountedResourceCd: '305', expectedMountedResourceCd: null
    }] });
    await act(async () => { resolve(); await write; });
    const mounted = { ...entry, mountedResourceCd: '305' };
    h.options.currentItemsRef.current = [mounted];
    h.rerender({ ...h.options, saveMount, queuedItems: [mounted], data: board([mounted], 'mounted') });
    act(() => { write = h.result.current.mountActions.toggle(mounted, '305'); });
    expect(h.result.current.displayItems[0]?.mountedResourceCd).toBeNull();
    await act(async () => { reject(new Error('save failed')); await write; });
    expect(h.result.current.displayItems[0]?.mountedResourceCd).toBe('305');
    expect(h.options.notify).toHaveBeenCalledWith(expect.stringContaining('取り付け'), 'error');
  });

  it('saves a pallet number only for an item mounted on that machine, and shows it optimistically', async () => {
    const unmounted = item('mount');
    const entry = { ...unmounted, mountedResourceCd: '305' };
    const h = setup([unmounted]);
    const saveMount = vi.fn().mockResolvedValue(undefined);
    h.rerender({ ...h.options, saveMount });
    await act(async () => { await h.result.current.mountActions.setPallet(unmounted, '305', 12); });
    expect(saveMount).not.toHaveBeenCalled();
    h.options.currentItemsRef.current = [entry];
    h.rerender({ ...h.options, saveMount, queuedItems: [entry], data: board([entry], 'mounted') });
    let write!: Promise<void>;
    act(() => { write = h.result.current.mountActions.setPallet(entry, '305', 12); });
    expect(h.result.current.displayItems[0]).toMatchObject({ mountedResourceCd: '305', mountedPalletNo: 12 });
    expect(saveMount).toHaveBeenCalledExactlyOnceWith({ sourceRevision: 'board-revision', items: [{
      itemId: entry.itemId, itemRevision: entry.itemRevision, overrideVersion: entry.version, mountedResourceCd: '305', mountedPalletNo: 12, expectedMountedResourceCd: '305'
    }] });
    await act(async () => { await write; });
  });

  it('keeps a mount cleared when undoing a row completion before the GET catches up', async () => {
    const entry = item('mount', { mountedResourceCd: '305' });
    const h = setup([entry]);
    await act(async () => { await h.result.current.toggleCompletion(entry, 'complete'); });
    expect(h.result.current.displayItems).toHaveLength(0);
    await act(async () => { await h.result.current.toggleCompletion(entry, 'incomplete'); });
    expect(h.result.current.displayItems[0]).toMatchObject({ isCompleted: false, mountedResourceCd: null });
  });

  it('keeps the toggle and all memoized rows stable as the write queue pending flag changes', () => {
    const rows = [item('row-a'), item('row-b')];
    const h = setup(rows);
    const renderRow = vi.fn();
    const Row = memo(function CompletionRow({ entry, toggle }: { entry: GrindingPlanningBoardItem; toggle: ReturnType<typeof usePlanningBoardCompletion>['toggleCompletion'] }) {
      renderRow(entry.itemId);
      return <button onClick={() => void toggle(entry, 'complete')}>{entry.itemId}</button>;
    });
    const Harness = (props: Options) => {
      const completion = usePlanningBoardCompletion(props);
      return <>{['table', 'seiban', 'focus'].map((pane) => <div key={pane}>
        {rows.map((entry) => <Row key={entry.itemId} entry={entry} toggle={completion.toggleCompletion} />)}
      </div>)}</>;
    };
    const view = render(<Harness {...h.options} />, { wrapper: h.wrapper });
    expect(renderRow).toHaveBeenCalledTimes(6);
    const originalToggle = h.result.current.toggleCompletion;
    for (const writePending of [true, false, true, false]) {
      h.rerender({ ...h.options, writePending });
      expect(h.result.current.toggleCompletion).toBe(originalToggle);
      view.rerender(<Harness {...h.options} writePending={writePending} />);
    }
    expect(renderRow).toHaveBeenCalledTimes(6);
  });
});

describe('piece operation completion', () => {
  const unit = () => piece('a', { unitRequiredMinutes: 40, ops: [{ opNo: 20, minutes: 30 }, { opNo: 10, minutes: 10 }], completedOpNos: [] });
  it('optimistically completes one operation, keeps the piece visible, and uses the op request with current revisions', async () => {
    const entry = unit(); const h = setup([entry]);
    let finish!: (response: SessakuPiecesMutationResponse) => void;
    const completePieceOp = vi.fn(() => new Promise<SessakuPiecesMutationResponse>(resolve => { finish = resolve; }));
    h.rerender({ ...h.options, completePieceOp });
    let pending!: Promise<void>;
    act(() => { pending = h.result.current.toggleCompletion(entry, 'complete', 10); });
    expect(completePieceOp).toHaveBeenCalledExactlyOnceWith({ pieceId: 'a', opNo: 10, intent: 'complete', laneCategory: 'cutting', expectedPieceSetVersion: 1, itemRevision: entry.itemRevision });
    expect(h.options.completePiece).not.toHaveBeenCalled();
    expect(h.result.current.displayItems[0]).toMatchObject({ isCompleted: false, completedOpNos: [10] });
    expect(h.result.current.completionPendingParentIds.has('parent')).toBe(true);
    await act(async () => { await h.result.current.toggleCompletion(entry, 'complete', 20); });
    expect(completePieceOp).toHaveBeenCalledTimes(1);
    const saved = { ...entry, completedOpNos: [10], pieceSetVersion: 2, itemRevision: 'op-saved' };
    await act(async () => { finish(response([saved])); await pending; });
    expect(h.result.current.displayItems[0]).toMatchObject({ completedOpNos: [10], pieceSetVersion: 2, itemRevision: 'op-saved' });
    expect(h.options.onCompleted).not.toHaveBeenCalled(); expect(h.refetch).toHaveBeenCalledTimes(1);
  });
  it('completes a piece after its final operation and reopens it when one operation is undone', async () => {
    const entry = { ...unit(), completedOpNos: [10] }; const h = setup([entry]);
    const done = { ...entry, completedOpNos: [10, 20], isCompleted: true, completionSource: 'manual' as const, pieceSetVersion: 2 };
    const undone = { ...done, completedOpNos: [20], isCompleted: false, completionSource: null, pieceSetVersion: 3 };
    const completePieceOp = vi.fn().mockResolvedValueOnce(response([done])).mockResolvedValueOnce(response([undone]));
    h.rerender({ ...h.options, completePieceOp });
    await act(async () => { await h.result.current.toggleCompletion(entry, 'complete', 20); });
    expect(h.result.current.displayItems).toHaveLength(0); expect(h.options.onCompleted).toHaveBeenCalledWith(done, 20);
    await act(async () => { await h.result.current.toggleCompletion(done, 'incomplete', 10); });
    expect(completePieceOp).toHaveBeenLastCalledWith(expect.objectContaining({ opNo: 10, expectedPieceSetVersion: 2, intent: 'incomplete' }));
    expect(h.result.current.displayItems[0]).toMatchObject({ isCompleted: false, completedOpNos: [20] });
    expect(h.options.onIncomplete).toHaveBeenCalledOnce();
  });
  it('keeps an already saved operation when a subsequent write fails before GET acknowledges it', async () => {
    const entry = unit(); const h = setup([entry]);
    const saved = { ...entry, completedOpNos: [10], pieceSetVersion: 2, itemRevision: 'saved-op' };
    const completePieceOp = vi.fn().mockResolvedValueOnce(response([saved])).mockRejectedValueOnce({ isAxiosError: true, response: { status: 500 } });
    h.rerender({ ...h.options, completePieceOp });
    await act(async () => { await h.result.current.toggleCompletion(entry, 'complete', 10); });
    await act(async () => { await h.result.current.toggleCompletion(entry, 'complete', 20); });
    expect(h.result.current.displayItems[0]).toMatchObject({ completedOpNos: [10], itemRevision: 'saved-op', pieceSetVersion: 2 });
  });
  it.each([409, 403, 500])('rolls back operation changes after %i and refreshes conflicts', async status => {
    const entry = unit(); const h = setup([entry]);
    const completePieceOp = vi.fn().mockRejectedValue({ isAxiosError: true, response: { status, data: { errorCode: status === 409 ? 'STALE_SESSAKU_PIECES' : undefined } } });
    h.rerender({ ...h.options, completePieceOp });
    await act(async () => { await h.result.current.toggleCompletion(entry, 'complete', 10); });
    expect(h.result.current.displayItems[0]?.completedOpNos).toEqual([]);
    expect(h.result.current.completionOverlay.size).toBe(0); expect(h.result.current.completionPendingParentIds.size).toBe(0);
    expect(h.refetch).toHaveBeenCalledTimes(status === 500 ? 0 : 1);
    expect(h.options.notify).toHaveBeenCalledWith(status === 409 ? 'ほかの変更と重なったため保存しませんでした' : '完了状態を保存できませんでした。時間をおいて再試行してください。', 'error');
  });
  it.each([{ writePending: true }, { bulkReady: false }, { interactionLocked: true }])('honors existing write gates: %j', async gates => {
    const entry = unit(); const h = setup([entry]); const completePieceOp = vi.fn();
    h.rerender({ ...h.options, completePieceOp, ...gates });
    await act(async () => { await h.result.current.toggleCompletion(entry, 'complete', 10); });
    expect(completePieceOp).not.toHaveBeenCalled();
  });
});

it.each([false, true])('sends the suffix itemId for completion (whole interval=%s)', async whole => {
  const entry = piece('a', { itemId: 'pieceops:a:20', opRange: { fromOpNo: 20, toOpNo: 30 },
    unitRequiredMinutes: 30, ops: [{ opNo: 20, minutes: 10 }, { opNo: 30, minutes: 20 }], completedOpNos: [] });
  const h = setup([entry]); const completePieceOp = vi.fn().mockResolvedValue(response([entry]));
  h.rerender({ ...h.options, completePieceOp });
  await act(async () => { await h.result.current.toggleCompletion(entry, 'complete', whole ? undefined : 20); });
  expect(whole ? h.options.completePiece : completePieceOp).toHaveBeenCalledWith(expect.objectContaining({
    itemId: entry.itemId, pieceId: 'a', intent: 'complete', expectedPieceSetVersion: 1, itemRevision: entry.itemRevision,
    ...(whole ? {} : { opNo: 20 })
  }));
  await act(async () => { await h.result.current.toggleCompletion(entry, 'complete', 10); });
  expect(completePieceOp).toHaveBeenCalledTimes(whole ? 0 : 1);
});
