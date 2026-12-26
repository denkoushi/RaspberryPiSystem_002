import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { usePlanningBoardWriteQueue } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardWriteQueue';
import { productionScheduleQueryKeys } from '../queryKeys/productionSchedule';

import {
  useUpdateKioskGrindingPlanningBoardArrival,
  useUpdateKioskGrindingPlanningBoardFirstProcessArrival,
  useKioskGrindingPlanningBoardProgressive,
  useKioskGrindingPlanningBoardLoad,
  useUpdateKioskGrindingPlanningBoardSeibanOrder
} from './production-schedule';

import type { GrindingPlanningBoardItem, GrindingPlanningBoardResponse } from '@raspi-system/shared-types';
import type { ReactNode } from 'react';

const mocks = vi.hoisted(() => ({ getBoard: vi.fn(), getLoad: vi.fn(), updateOrder: vi.fn(), updateArrival: vi.fn(), updateFirstArrival: vi.fn() }));

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return {
    ...original,
    getKioskGrindingPlanningBoard: mocks.getBoard,
    getKioskGrindingPlanningBoardLoad: mocks.getLoad,
    updateKioskGrindingPlanningBoardArrival: mocks.updateArrival,
    updateKioskGrindingPlanningBoardFirstProcessArrival: mocks.updateFirstArrival,
    updateKioskGrindingPlanningBoardSeibanOrder: mocks.updateOrder
  };
});

function item(id: string): GrindingPlanningBoardItem {
  return {
    itemId: id,
    kind: 'row',
    itemRevision: `revision-${id}`,
    version: 1,
    sourceRowId: `source-${id}`,
    fseiban: '26-1041',
    fhincd: `PART-${id}`,
    fhinmei: `部品${id}`,
    machineName: '自動組立機 AX-200',
    productNo: `PRODUCT-${id}`,
    processOrder: id,
    originalResourceCd: '305',
    effectiveResourceCd: null,
    originalDueDate: '2026-09-12',
    effectiveDueDate: null,
    originalRank: null,
    alternateRank: null,
    plannedQuantity: 5,
    requiredMinutes: 20,
    lslhSurface: false, requiredMinutesKnown: true,
    isCompleted: false,
    progress: { completed: 0, total: 1, quantityKnown: false }
  };
}

function response(items: GrindingPlanningBoardItem[], nextCursor: string | null, overrides: Partial<GrindingPlanningBoardResponse> = {}): GrindingPlanningBoardResponse {
  return {
    siteKey: 'site-1',
    category: 'grinding',
    view: 'seiban',
    sourceRevision: 'revision-1',
    boardVersion: 1,
    registeredFseibans: ['26-1041'],
    seibanOrder: ['26-1041'],
    resources: ['305'],
    items,
    load: [],
    unknownRequiredMinutesCount: 0,
    seibanProgress: { '26-1041': { completed: 0, total: items.length } },
    snapshotId: 'snapshot-1',
    nextCursor,
    ...overrides
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function wrapper(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  function QueryClientWrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  QueryClientWrapper.displayName = 'QueryClientWrapper';
  return QueryClientWrapper;
}

describe('useKioskGrindingPlanningBoardProgressive', () => {
  beforeEach(() => {
    mocks.getBoard.mockReset();
    mocks.getLoad.mockReset();
    mocks.updateOrder.mockReset();
  });

  it('負荷未着でも一覧を表示し、revision変更と書き込み後だけ負荷を取り直す', async () => {
    let releaseLoad: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { releaseLoad = resolve; });
    mocks.getBoard.mockResolvedValue(response([item('1')], null, { loadDeferred: true }));
    mocks.getLoad.mockImplementationOnce(async () => {
      await gate;
      return { load: [], unknownRequiredMinutesCount: 1 };
    }).mockResolvedValue({ load: [], unknownRequiredMinutesCount: 2 });
    mocks.updateOrder.mockResolvedValue({ sourceRevision: 'revision-2', seibanOrder: ['26-1041'] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const hook = renderHook(() => ({
      board: useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban', plant: 'sendai' }),
      load: useKioskGrindingPlanningBoardLoad('grinding', undefined, true, 'sendai'),
      mutation: useUpdateKioskGrindingPlanningBoardSeibanOrder()
    }), { wrapper: wrapper(client) });
    await waitFor(() => expect(hook.result.current.board.scopeReady).toBe(true));
    expect(hook.result.current.board.data?.items).toHaveLength(1);
    expect(hook.result.current.load.data).toBeUndefined();
    await act(async () => { releaseLoad?.(); });
    await waitFor(() => expect(hook.result.current.load.data?.unknownRequiredMinutesCount).toBe(1));
    expect(mocks.getLoad).toHaveBeenCalledTimes(1);
    mocks.getBoard.mockResolvedValue(response([item('1')], null, { snapshotId: 'snapshot-2', loadDeferred: true }));
    await hook.result.current.board.refetch();
    await waitFor(() => expect(hook.result.current.board.data?.snapshotId).toBe('snapshot-2'));
    expect(mocks.getLoad).toHaveBeenCalledTimes(1);
    mocks.getBoard.mockResolvedValue(response([item('1')], null, { snapshotId: 'snapshot-3', sourceRevision: 'revision-2', loadDeferred: true }));
    await hook.result.current.board.refetch();
    await waitFor(() => expect(hook.result.current.load.data?.unknownRequiredMinutesCount).toBe(2));
    expect(mocks.getLoad).toHaveBeenCalledTimes(2);
    const beforeMutation = mocks.getLoad.mock.calls.length;
    await act(async () => { await hook.result.current.mutation.mutateAsync({ process: 'grinding', sourceRevision: 'revision-1', fseibans: ['26-1041'] }); });
    await waitFor(() => expect(mocks.getLoad.mock.calls.length).toBeGreaterThan(beforeMutation));
    expect(mocks.getLoad).toHaveBeenCalledWith('grinding', undefined, 'sendai');
  });

  it('初回ページを先にreadyにし、続きは640件ずつ順次要求する', async () => {
    const first = response([item('1')], '160');
    const second = response([item('2')], '320');
    const third = response([item('3')], null);
    let releaseContinue: (() => void) | undefined;
    const continueGate = new Promise<void>((resolve) => { releaseContinue = resolve; });
    mocks.getBoard
      .mockResolvedValueOnce(first)
      .mockImplementationOnce(async () => { await continueGate; return second; })
      .mockResolvedValueOnce(third);
    const result = renderHook(
      () => useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban', completionFilter: 'incomplete' }),
      { wrapper: wrapper() }
    );

    await waitFor(() => expect(result.result.current.scopeReady).toBe(true));
    expect(result.result.current.data?.items).toHaveLength(1);
    expect(result.result.current.isComplete).toBe(false);
    expect(mocks.getBoard).toHaveBeenCalledTimes(2);
    releaseContinue?.();
    await waitFor(() => expect(result.result.current.isComplete).toBe(true));
    expect(result.result.current.data?.items.map((entry) => entry.itemId)).toEqual(['1', '2', '3']);
    expect(mocks.getBoard).toHaveBeenCalledTimes(3);
    expect(mocks.getBoard.mock.calls[0][0].pageSize ?? 160).toBe(160);
    expect(mocks.getBoard.mock.calls.slice(1).map(([params]) => params.pageSize)).toEqual([3840, 3840]);
  });

  it.each(['refetch', 'invalidate'])('%s中は前の全件とready状態を保持し、最後に一度だけ差し替える', async (trigger) => {
    const second = deferred<GrindingPlanningBoardResponse>();
    const third = deferred<GrindingPlanningBoardResponse>();
    const old = response([item('1')], '160');
    const fresh = { snapshotId: 'snapshot-2', sourceRevision: 'revision-2' };
    mocks.getBoard.mockResolvedValueOnce(old)
      .mockResolvedValueOnce(response([item('2')], null))
      .mockResolvedValueOnce(response([item('3')], '160', fresh))
      .mockReturnValueOnce(second.promise).mockReturnValueOnce(third.promise);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const displays: (GrindingPlanningBoardResponse | undefined)[] = [];
    const hook = renderHook(() => {
      const board = useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban' });
      displays.push(board.data);
      return board;
    }, { wrapper: wrapper(client) });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    const previous = hook.result.current.data;
    let finished = false;
    const refresh = trigger === 'refetch'
      ? hook.result.current.refetch().then((result) => { finished = true; return result; })
      : client.invalidateQueries({ queryKey: ['kiosk-grinding-planning-board'] });
    await waitFor(() => expect(mocks.getBoard).toHaveBeenCalledTimes(4));
    const expectPrevious = () => {
      expect(hook.result.current.data).toBe(previous);
      expect(hook.result.current.isComplete).toBe(true);
      expect(hook.result.current.scopeReady).toBe(true);
      expect(hook.result.current.hasStableData).toBe(true);
      expect(hook.result.current.isAppending).toBe(false);
      expect(hook.result.current.isPlaceholderData).toBe(false);
      expect(hook.result.current.isLoading).toBe(false);
      expect(hook.result.current.isError).toBe(false);
    };
    expectPrevious();
    expect(finished).toBe(false);
    await act(async () => { second.resolve(response([item('4')], '800', fresh)); });
    await waitFor(() => expect(mocks.getBoard).toHaveBeenCalledTimes(5));
    expectPrevious();
    await act(async () => { third.resolve(response([item('5')], null, fresh)); });
    await waitFor(() => expect(hook.result.current.data?.snapshotId).toBe('snapshot-2'));
    const result = await refresh;
    if (trigger === 'refetch') expect(result).toMatchObject({ isError: false, data: { items: [item('3'), item('4'), item('5')] } });
    expect(hook.result.current.data?.items.map((entry) => entry.itemId)).toEqual(['3', '4', '5']);
    expect(hook.result.current.isComplete).toBe(true);
    expect(displays.filter((data) => data?.snapshotId === 'snapshot-2').every((data) => data?.items.length === 3)).toBe(true);
  });

  it('定期再取得でも新しい全件がそろうまで表示を維持する', async () => {
    const tail = deferred<GrindingPlanningBoardResponse>();
    const fresh = { snapshotId: 'snapshot-2', sourceRevision: 'revision-2' };
    mocks.getBoard.mockResolvedValueOnce(response([item('1')], '160'))
      .mockResolvedValueOnce(response([item('2')], null))
      .mockResolvedValueOnce(response([item('3')], '160', fresh)).mockReturnValueOnce(tail.promise);
    const hook = renderHook(({ interval }: { interval: number | false }) =>
      useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban' }, { refetchIntervalMs: interval }),
    { initialProps: { interval: false }, wrapper: wrapper() });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    const previous = hook.result.current.data;
    vi.useFakeTimers();
    try {
      hook.rerender({ interval: 300000 });
      await act(async () => { await vi.advanceTimersByTimeAsync(300000); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(mocks.getBoard).toHaveBeenCalledTimes(4);
      expect(hook.result.current.data).toBe(previous);
      expect(hook.result.current.scopeReady).toBe(true);
      expect(hook.result.current.isComplete).toBe(true);
      expect(hook.result.current.isAppending).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    await act(async () => { tail.resolve(response([item('4')], null, fresh)); });
    await waitFor(() => expect(hook.result.current.data?.items.map((entry) => entry.itemId)).toEqual(['3', '4']));
    hook.unmount();
  });

  it.each([false, true])('全件再取得のSTALE再試行でも前の全件を保持する（上限到達=%s）', async (exhausted) => {
    const staleError = { isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_SNAPSHOT' } } };
    const tail = deferred<GrindingPlanningBoardResponse>();
    mocks.getBoard.mockResolvedValueOnce(response([item('1')], '160'))
      .mockResolvedValueOnce(response([item('2')], null));
    const hook = renderHook(() => useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban' }), { wrapper: wrapper() });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    const previous = hook.result.current.data;
    let firstPages = 0;
    mocks.getBoard.mockImplementation((params: { cursor?: number; snapshotId?: string }) => {
      if (params.cursor != null) {
        if (exhausted || firstPages < 3) return Promise.reject(staleError);
        return tail.promise;
      }
      firstPages += 1;
      return Promise.resolve(response([item('3')], '160', { snapshotId: `new-${firstPages}`, sourceRevision: 'revision-2' }));
    });
    const refresh = hook.result.current.refetch();
    await waitFor(() => expect(firstPages).toBe(3));
    expect(hook.result.current.data).toBe(previous);
    expect(hook.result.current.isComplete).toBe(true);
    expect(hook.result.current.scopeReady).toBe(true);
    expect(hook.result.current.isAppending).toBe(false);
    if (exhausted) {
      await waitFor(() => expect(hook.result.current.appendError).toBeTruthy());
      expect(await refresh).toMatchObject({ isError: true, data: previous });
      expect(hook.result.current.hasStableData).toBe(true);
      expect(hook.result.current.isError).toBe(false);
    } else {
      expect(hook.result.current.appendError).toBeNull();
      await act(async () => { tail.resolve(response([item('4')], null, { snapshotId: 'new-3', sourceRevision: 'revision-2' })); });
      expect(await refresh).toMatchObject({ isError: false });
      await waitFor(() => expect(hook.result.current.data?.items.map((entry) => entry.itemId)).toEqual(['3', '4']));
    }
    expect(firstPages).toBe(3);
  });

  it('paramsKey切替では新しい先頭ページを先に出して追補する', async () => {
    const tail = deferred<GrindingPlanningBoardResponse>();
    mocks.getBoard.mockResolvedValueOnce(response([item('1')], '160'))
      .mockResolvedValueOnce(response([item('2')], null))
      .mockResolvedValueOnce(response([item('3')], '160', { snapshotId: 'snapshot-2' }))
      .mockReturnValueOnce(tail.promise);
    const hook = renderHook(({ completionFilter }: { completionFilter: 'all' | 'incomplete' }) =>
      useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban', completionFilter }),
    { initialProps: { completionFilter: 'incomplete' }, wrapper: wrapper() });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    hook.rerender({ completionFilter: 'all' });
    await waitFor(() => expect(hook.result.current.data?.items.map((entry) => entry.itemId)).toEqual(['3']));
    expect(hook.result.current.scopeReady).toBe(true);
    expect(hook.result.current.isComplete).toBe(false);
    expect(hook.result.current.isAppending).toBe(true);
    await act(async () => { tail.resolve(response([item('4')], null, { snapshotId: 'snapshot-2' })); });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    expect(hook.result.current.data?.items.map((entry) => entry.itemId)).toEqual(['3', '4']);
  });

  it('A→B→Aではfreshな先頭ページに対応する全件をすぐ復元し、続きを要求しない', async () => {
    mocks.getBoard.mockResolvedValueOnce(response([item('2')], '160'))
      .mockResolvedValueOnce(response([item('1'), item('3')], null))
      .mockResolvedValueOnce(response([item('4')], '160', { category: 'cutting' }))
      .mockResolvedValueOnce(response([item('5')], null, { category: 'cutting' }));
    const hook = renderHook(({ category }: { category: 'grinding' | 'cutting' }) =>
      useKioskGrindingPlanningBoardProgressive({ category, view: 'seiban' }),
    { initialProps: { category: 'grinding' }, wrapper: wrapper() });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    const completeA = hook.result.current.data;
    expect(completeA?.items).toEqual([item('2'), item('1'), item('3')]);
    hook.rerender({ category: 'cutting' });
    await waitFor(() => expect(hook.result.current.data?.items).toEqual([item('4'), item('5')]));
    expect(hook.result.current.isComplete).toBe(true);

    hook.rerender({ category: 'grinding' });
    expect(hook.result.current.data).toBe(completeA);
    expect(hook.result.current.isComplete).toBe(true);
    expect(hook.result.current.isAppending).toBe(false);
    expect(hook.result.current.scopeReady).toBe(true);
    expect(hook.result.current.appendError).toBeNull();
    expect(mocks.getBoard).toHaveBeenCalledTimes(4);
    expect(mocks.getBoard.mock.calls.filter(([params]) => params.category === 'grinding' && params.cursor != null)).toHaveLength(1);
  });

  it('区分のA→B→Aではfreshな先頭ページに対応する全件をすぐ復元し、続きを要求しない', async () => {
    mocks.getBoard.mockResolvedValueOnce(response([item('2')], '160'))
      .mockResolvedValueOnce(response([item('1'), item('3')], null))
      .mockResolvedValueOnce(response([item('4')], '160', {}))
      .mockResolvedValueOnce(response([item('5')], null, {}));
    const hook = renderHook(({ scheduleSource }: { scheduleSource: 'general' | 'dCompany' }) =>
      useKioskGrindingPlanningBoardProgressive({ category: 'grinding', scheduleSource, view: 'seiban' }),
    { initialProps: { scheduleSource: 'general' }, wrapper: wrapper() });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    const completeA = hook.result.current.data;
    expect(completeA?.items).toEqual([item('2'), item('1'), item('3')]);
    hook.rerender({ scheduleSource: 'dCompany' });
    await waitFor(() => expect(hook.result.current.data?.items).toEqual([item('4'), item('5')]));
    expect(hook.result.current.isComplete).toBe(true);

    hook.rerender({ scheduleSource: 'general' });
    expect(hook.result.current.data).toBe(completeA);
    expect(hook.result.current.isComplete).toBe(true);
    expect(hook.result.current.isAppending).toBe(false);
    expect(hook.result.current.scopeReady).toBe(true);
    expect(hook.result.current.appendError).toBeNull();
    expect(mocks.getBoard).toHaveBeenCalledTimes(4);
    expect(mocks.getBoard.mock.calls.filter(([params]) => params.scheduleSource === 'general' && params.cursor != null)).toHaveLength(1);
  });

  it.each(['updatedAt', 'snapshotId', 'sourceRevision'] as const)('Aの先頭ページ再取得で%sが変わると、Aへ戻った際に続きを要求する', async (changed) => {
    const tail = deferred<GrindingPlanningBoardResponse>();
    const fresh = changed === 'snapshotId' ? { snapshotId: 'snapshot-2' }
      : changed === 'sourceRevision' ? { sourceRevision: 'revision-2' } : {};
    mocks.getBoard.mockResolvedValueOnce(response([item('1')], '160'))
      .mockResolvedValueOnce(response([item('2')], null))
      .mockResolvedValueOnce(response([item('3')], null, { category: 'cutting' }))
      .mockResolvedValueOnce(response([item('4')], '160', fresh))
      .mockReturnValueOnce(tail.promise);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const hook = renderHook(({ category }: { category: 'grinding' | 'cutting' }) =>
      useKioskGrindingPlanningBoardProgressive({ category, view: 'seiban' }),
    { initialProps: { category: 'grinding' }, wrapper: wrapper(client) });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    const params = { category: 'grinding', view: 'seiban' } as const;
    const queryKey = productionScheduleQueryKeys.grindingPlanningBoard(params);
    const previousUpdatedAt = client.getQueryState(queryKey)!.dataUpdatedAt;
    hook.rerender({ category: 'cutting' });
    await waitFor(() => expect(hook.result.current.data?.items).toEqual([item('3')]));
    await act(async () => {
      await client.fetchQuery({ queryKey, queryFn: () => mocks.getBoard(params) });
    });
    expect(client.getQueryState(queryKey)!.dataUpdatedAt).toBeGreaterThan(previousUpdatedAt);

    hook.rerender({ category: 'grinding' });
    await waitFor(() => expect(mocks.getBoard).toHaveBeenCalledTimes(5));
    expect(mocks.getBoard).toHaveBeenLastCalledWith({ ...params, cursor: 160, pageSize: 3840, snapshotId: fresh.snapshotId ?? 'snapshot-1' });
    expect(hook.result.current.data?.items).toEqual([item('4')]);
    expect(hook.result.current.isComplete).toBe(false);
    expect(hook.result.current.isAppending).toBe(true);
    await act(async () => { tail.resolve(response([item('5')], null, fresh)); });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    expect(hook.result.current.data?.items).toEqual([item('4'), item('5')]);
  });

  it('保存後は全件差し替えまで確定済みの値と順番を保持し、次の保存へrevisionを渡す', async () => {
    const tail = deferred<GrindingPlanningBoardResponse>();
    const first = item('1');
    const saved = { ...first, itemRevision: 'saved-1', alternateRank: 2 };
    const fresh = { snapshotId: 'snapshot-2', sourceRevision: 'revision-2', registeredFseibans: ['b', 'a'] };
    mocks.getBoard.mockResolvedValueOnce(response([first], '160', { registeredFseibans: ['a', 'b'] }))
      .mockResolvedValueOnce(response([item('2')], null))
      .mockResolvedValueOnce(response([saved], '160', fresh)).mockReturnValueOnce(tail.promise);
    let refreshed = false;
    const hook = renderHook(() => {
      const board = useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban' });
      const queue = usePlanningBoardWriteQueue({ scope: 'grinding', items: board.data?.items ?? [],
        order: board.data?.registeredFseibans ?? [], sourceRevision: board.data?.sourceRevision ?? '',
        refresh: async () => { const result = await board.refetch(); refreshed = true; return result; },
        onStart: vi.fn(), onSuccess: vi.fn(), onError: vi.fn() });
      return { board, queue };
    }, { wrapper: wrapper() });
    await waitFor(() => expect(hook.result.current.board.isComplete).toBe(true));
    await act(async () => {
      hook.result.current.queue.enqueue({ label: '保存', itemIds: ['1'], seibans: [], order: true,
        apply: (display) => ({ ...display, order: ['b', 'a'] }),
        save: async () => ({ items: [saved], order: ['b', 'a'], sourceRevision: 'revision-2' }) });
    });
    await waitFor(() => expect(mocks.getBoard).toHaveBeenCalledTimes(4));
    expect(refreshed).toBe(false);
    expect(hook.result.current.queue.items[0]).toMatchObject(saved);
    expect(hook.result.current.queue.order).toEqual(['b', 'a']);
    const nextGate = deferred<void>();
    const nextSave = vi.fn(async (context: { sourceRevision: string }) => {
      expect(context.sourceRevision).toBe('revision-2');
      return {};
    });
    await act(async () => {
      // Hold the next save open until reconciliation to avoid another batch refresh.
      hook.result.current.queue.enqueue({ label: '次の保存', itemIds: [], seibans: [], apply: (display) => display,
        save: async (context) => { await nextSave(context); await nextGate.promise; return {}; } });
    });
    expect(nextSave).toHaveBeenCalledTimes(1);
    await act(async () => { tail.resolve(response([item('2')], null, fresh)); });
    await waitFor(() => expect(refreshed).toBe(true));
    expect(hook.result.current.board.data?.snapshotId).toBe('snapshot-2');
    expect(hook.result.current.queue.items[0]).toMatchObject(saved);
    expect(hook.result.current.queue.order).toEqual(['b', 'a']);
    hook.unmount();
    nextGate.resolve();
  });

  it('2ページ目以降が snapshotId と items だけでも、1ページ目の盤面情報でつなぐ', async () => {
    mocks.getBoard.mockResolvedValueOnce(response([item('1')], '160')).mockResolvedValueOnce(
      { snapshotId: 'snapshot-1', items: [item('2')], nextCursor: null } as unknown as GrindingPlanningBoardResponse);
    const result = renderHook(
      () => useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban' }),
      { wrapper: wrapper() }
    );
    await waitFor(() => expect(result.result.current.isComplete).toBe(true));
    expect(result.result.current.data).toMatchObject({ siteKey: 'site-1', sourceRevision: 'revision-1', seibanOrder: ['26-1041'], nextCursor: null });
    expect(result.result.current.data?.items.map((entry) => entry.itemId)).toEqual(['1', '2']);
  });

  it('追補の重複cursor/itemとscope不一致を表示データへ混ぜない', async () => {
    const first = response([item('1')], '160');
    mocks.getBoard.mockResolvedValueOnce(first).mockResolvedValueOnce(response([item('1')], null));
    const result = renderHook(
      () => useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban' }),
      { wrapper: wrapper() }
    );
    await waitFor(() => expect(result.result.current.appendError).toBeTruthy());
    expect(result.result.current.data?.items).toHaveLength(1);

    mocks.getBoard.mockReset();
    mocks.getBoard.mockResolvedValueOnce(first).mockResolvedValueOnce(response([item('2')], null, { snapshotId: 'other-snapshot' }));
    const other = renderHook(
      () => useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban' }),
      { wrapper: wrapper() }
    );
    await waitFor(() => expect(other.result.current.appendError).toBeTruthy());
    expect(other.result.current.data?.items).toHaveLength(1);
  });

  it('STALEの409は初回ページを再取得し、エラー表示なしで追補を完了する', async () => {
    const staleError = { isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_SNAPSHOT' } } };
    const refreshed = { snapshotId: 'snapshot-2', sourceRevision: 'revision-2' };
    let releaseRefetch: (() => void) | undefined;
    const refetchGate = new Promise<void>((resolve) => { releaseRefetch = resolve; });
    mocks.getBoard
      .mockResolvedValueOnce(response([item('1')], '160'))
      .mockRejectedValueOnce(staleError)
      .mockImplementationOnce(async () => {
        await refetchGate;
        return response([item('2')], '160', refreshed);
      })
      .mockResolvedValueOnce(response([item('3')], null, refreshed));
    const errors: unknown[] = [];
    const hook = renderHook(() => {
      const result = useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban' });
      errors.push(result.appendError);
      return result;
    }, { wrapper: wrapper() });

    await waitFor(() => expect(mocks.getBoard).toHaveBeenCalledTimes(3));
    expect(mocks.getBoard).toHaveBeenNthCalledWith(3, { category: 'grinding', view: 'seiban' });
    expect(hook.result.current.appendError).toBeNull();
    await act(async () => { releaseRefetch?.(); });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    expect(hook.result.current.data?.items.map((entry) => entry.itemId)).toEqual(['2', '3']);
    expect(hook.result.current.isAppending).toBe(false);
    expect(errors.every((error) => error === null)).toBe(true);
    expect(mocks.getBoard).toHaveBeenNthCalledWith(4, {
      category: 'grinding', view: 'seiban', cursor: 160, pageSize: 3840, snapshotId: 'snapshot-2'
    });
    expect(mocks.getBoard).toHaveBeenCalledTimes(4);
  });

  it('STALEが続く場合は自動再取得を2回までに制限する', async () => {
    const staleError = { isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_SNAPSHOT' } } };
    let firstPageCount = 0;
    mocks.getBoard.mockImplementation(async (params: { cursor?: number }) => {
      if (params.cursor != null) throw staleError;
      firstPageCount += 1;
      return response([item('1')], '160', { snapshotId: `snapshot-${firstPageCount}` });
    });
    const hook = renderHook(
      () => useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban' }),
      { wrapper: wrapper() }
    );

    await waitFor(() => expect(hook.result.current.appendError).toBeTruthy());
    expect(firstPageCount).toBe(3);
    expect(mocks.getBoard).toHaveBeenCalledTimes(6);
    expect(hook.result.current.isAppending).toBe(false);
    expect(hook.result.current.isComplete).toBe(false);
  });

  it.each(['append complete', 'first page complete', 'params change'])('%s resets the automatic refetch limit', async (reset) => {
    const staleError = { isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_SNAPSHOT' } } };
    let firstPageCount = 0;
    mocks.getBoard.mockImplementation(async (params: { cursor?: number; snapshotId?: string }) => {
      if (params.cursor != null) {
        if (reset !== 'params change' && firstPageCount % 3 === 0) {
          return response([item('2')], null, { snapshotId: params.snapshotId });
        }
        throw staleError;
      }
      firstPageCount += 1;
      return response([item('1')], reset === 'first page complete' && firstPageCount % 3 === 0 ? null : '160', {
        snapshotId: `snapshot-${firstPageCount}`
      });
    });
    const hook = renderHook(
      ({ completionFilter }: { completionFilter: 'all' | 'incomplete' }) =>
        useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban', completionFilter }),
      { initialProps: { completionFilter: 'incomplete' }, wrapper: wrapper() }
    );
    if (reset === 'params change') {
      await waitFor(() => expect(hook.result.current.appendError).toBeTruthy());
      hook.rerender({ completionFilter: 'all' });
      await waitFor(() => expect(firstPageCount).toBe(6));
      await waitFor(() => expect(hook.result.current.appendError).toBeTruthy());
    } else {
      await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
      await hook.result.current.refetch();
      await waitFor(() => expect(firstPageCount).toBe(6));
      await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
      expect(hook.result.current.appendError).toBeNull();
    }
    expect(firstPageCount).toBe(6);
    expect(hook.result.current.isAppending).toBe(false);
  });

  it('STALE以外の409は再取得せず追補エラーを表示する', async () => {
    mocks.getBoard
      .mockResolvedValueOnce(response([item('1')], '160'))
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { errorCode: 'OTHER_CONFLICT' } } });
    const hook = renderHook(
      () => useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban' }),
      { wrapper: wrapper() }
    );

    await waitFor(() => expect(hook.result.current.appendError).toBeTruthy());
    expect(mocks.getBoard).toHaveBeenCalledTimes(2);
    expect(hook.result.current.isAppending).toBe(false);
    expect(hook.result.current.isComplete).toBe(false);
  });

  it('同一scopeの再取得中は現在のsnapshotをreadyのまま保持する', async () => {
    const first = response([item('1')], null);
    const refreshed = response([item('2')], null, { snapshotId: 'snapshot-2', sourceRevision: 'revision-2' });
    let releaseRefetch: (() => void) | undefined;
    const refetchGate = new Promise<void>((resolve) => { releaseRefetch = resolve; });
    mocks.getBoard.mockResolvedValueOnce(first).mockImplementationOnce(async () => {
      await refetchGate;
      return refreshed;
    });
    const result = renderHook(
      () => useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban' }),
      { wrapper: wrapper() }
    );

    await waitFor(() => expect(result.result.current.scopeReady).toBe(true));
    const refetch = result.result.current.refetch();
    await waitFor(() => expect(result.result.current.isFetching).toBe(true));
    expect(result.result.current.scopeReady).toBe(true);
    expect(result.result.current.data?.items.map((entry) => entry.itemId)).toEqual(['1']);
    releaseRefetch?.();
    await refetch;
    await waitFor(() => expect(result.result.current.data?.items.map((entry) => entry.itemId)).toEqual(['2']));
  });

  it('scope切替のplaceholderと初回取得はreadyにしない', async () => {
    const first = response([item('1')], null, { sourceRevision: 'revision-1', snapshotId: 'snapshot-1' });
    let releaseNext: (() => void) | undefined;
    const nextGate = new Promise<void>((resolve) => { releaseNext = resolve; });
    mocks.getBoard.mockResolvedValueOnce(first).mockImplementationOnce(async () => {
      await nextGate;
      return response([item('2')], null, { sourceRevision: 'revision-2', snapshotId: 'snapshot-2' });
    });
    const result = renderHook(
      ({ completionFilter }: { completionFilter: 'all' | 'incomplete' }) => useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban', completionFilter }),
      { initialProps: { completionFilter: 'incomplete' }, wrapper: wrapper() }
    );

    await waitFor(() => expect(result.result.current.scopeReady).toBe(true));
    result.rerender({ completionFilter: 'all' });
    await waitFor(() => expect(result.result.current.isPlaceholderData).toBe(true));
    expect(result.result.current.scopeReady).toBe(false);
    releaseNext?.();
  });

  it('続きのページが1秒以内に続けて届くときは途中を出さず、最後に全件を一度に出す', async () => {
    const pages = [deferred<GrindingPlanningBoardResponse>(), deferred<GrindingPlanningBoardResponse>(), deferred<GrindingPlanningBoardResponse>()];
    mocks.getBoard
      .mockResolvedValueOnce(response([item('1')], '160'))
      .mockReturnValueOnce(pages[0].promise)
      .mockReturnValueOnce(pages[1].promise)
      .mockReturnValueOnce(pages[2].promise);
    const shown: string[] = [];
    const hook = renderHook(() => {
      const board = useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban' });
      const ids = board.data?.items.map((entry) => entry.itemId).join(',');
      if (ids && shown.at(-1) !== ids) shown.push(ids);
      return board;
    }, { wrapper: wrapper() });
    await waitFor(() => expect(mocks.getBoard).toHaveBeenCalledTimes(2));
    await act(async () => { pages[0].resolve(response([item('2')], '800')); });
    await act(async () => { pages[1].resolve(response([item('3')], '1440')); });
    await act(async () => { pages[2].resolve(response([item('4')], null)); });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    expect(mocks.getBoard).toHaveBeenCalledTimes(4);
    expect(shown).toEqual(['1', '1,2,3,4']);
  });

  it('続きのページが前の表示から1秒以上あとに届くときは、届いた分をその都度出す', async () => {
    let clock = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 2000));
    const pages = [deferred<GrindingPlanningBoardResponse>(), deferred<GrindingPlanningBoardResponse>(), deferred<GrindingPlanningBoardResponse>()];
    mocks.getBoard
      .mockResolvedValueOnce(response([item('1')], '160'))
      .mockReturnValueOnce(pages[0].promise)
      .mockReturnValueOnce(pages[1].promise)
      .mockReturnValueOnce(pages[2].promise);
    const shown: string[] = [];
    const hook = renderHook(() => {
      const board = useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban' });
      const ids = board.data?.items.map((entry) => entry.itemId).join(',');
      if (ids && shown.at(-1) !== ids) shown.push(ids);
      return board;
    }, { wrapper: wrapper() });
    try {
      await waitFor(() => expect(mocks.getBoard).toHaveBeenCalledTimes(2));
      await act(async () => { pages[0].resolve(response([item('2')], '800')); });
      await act(async () => { pages[1].resolve(response([item('3')], '1440')); });
      await act(async () => { pages[2].resolve(response([item('4')], null)); });
      await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    } finally {
      now.mockRestore();
    }
    expect(shown).toEqual(['1', '1,2', '1,2,3', '1,2,3,4']);
  });

  it('飛ばしたページは、次のページが遅れても1秒たてば出す', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    const slow = deferred<GrindingPlanningBoardResponse>();
    mocks.getBoard
      .mockResolvedValueOnce(response([item('1')], '160'))
      .mockResolvedValueOnce(response([item('2')], '800'))
      .mockReturnValueOnce(slow.promise);
    try {
      const hook = renderHook(
        () => useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban' }),
        { wrapper: wrapper() }
      );
      await waitFor(() => expect(mocks.getBoard).toHaveBeenCalledTimes(3));
      expect(hook.result.current.data?.items.map((entry) => entry.itemId)).toEqual(['1']);
      await waitFor(() => expect(hook.result.current.data?.items.map((entry) => entry.itemId)).toEqual(['1', '2']), { timeout: 3000 });
      expect(hook.result.current.isComplete).toBe(false);
      await act(async () => { slow.resolve(response([item('3')], null)); });
      await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    } finally {
      now.mockRestore();
    }
  });

  it('続きの取得が途中で失敗したときは、まだ出していない取れた分を出してから失敗を示す', async () => {
    mocks.getBoard
      .mockResolvedValueOnce(response([item('1')], '160'))
      .mockResolvedValueOnce(response([item('2')], '800'))
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { errorCode: 'OTHER_CONFLICT' } } });
    const hook = renderHook(
      () => useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban' }),
      { wrapper: wrapper() }
    );
    await waitFor(() => expect(hook.result.current.appendError).toBeTruthy());
    expect(hook.result.current.data?.items.map((entry) => entry.itemId)).toEqual(['1', '2']);
    expect(hook.result.current.isComplete).toBe(false);
  });

  it('keeps every appended row visible while a new scope is loading and ignores the cancelled append', async () => {
    let resolveAppend!: (value: GrindingPlanningBoardResponse) => void;
    let resolveScope!: (value: GrindingPlanningBoardResponse) => void;
    mocks.getBoard
      .mockResolvedValueOnce(response([item('1')], '160'))
      .mockResolvedValueOnce(response([item('2')], '320'))
      .mockImplementationOnce(() => new Promise<GrindingPlanningBoardResponse>((resolve) => { resolveAppend = resolve; }))
      .mockImplementationOnce(() => new Promise<GrindingPlanningBoardResponse>((resolve) => { resolveScope = resolve; }));
    let clock = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 2000));
    const hook = renderHook(
      ({ completionFilter }: { completionFilter: 'all' | 'incomplete' }) => useKioskGrindingPlanningBoardProgressive({ category: 'grinding', view: 'seiban', completionFilter }),
      { initialProps: { completionFilter: 'incomplete' }, wrapper: wrapper() }
    );
    try {
      await waitFor(() => expect(hook.result.current.data?.items).toHaveLength(2));
    } finally {
      now.mockRestore();
    }
    hook.rerender({ completionFilter: 'all' });
    await waitFor(() => expect(hook.result.current.isPlaceholderData).toBe(true));
    expect(hook.result.current.data?.items.map((entry) => entry.itemId)).toEqual(['1', '2']);
    expect(hook.result.current.scopeReady).toBe(false);
    expect(hook.result.current.isComplete).toBe(false);
    await act(async () => { resolveAppend(response([item('3')], null)); });
    expect(hook.result.current.data?.items.map((entry) => entry.itemId)).toEqual(['1', '2']);
    await act(async () => { resolveScope(response([item('4')], null, { snapshotId: 'snapshot-2' })); });
    await waitFor(() => expect(hook.result.current.scopeReady).toBe(true));
    expect(hook.result.current.data?.items.map((entry) => entry.itemId)).toEqual(['4']);
  });

  it('製番順mutationはinvalidate完了をmutateAsyncの完了条件にしない', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let releaseInvalidate: (() => void) | undefined;
    const invalidateGate = new Promise<void>((resolve) => { releaseInvalidate = resolve; });
    vi.spyOn(client, 'invalidateQueries').mockImplementation(() => invalidateGate as Promise<void>);
    mocks.updateOrder.mockResolvedValue({ sourceRevision: 'revision-2', seibanOrder: ['26-1041'] });
    const result = renderHook(() => useUpdateKioskGrindingPlanningBoardSeibanOrder(), { wrapper: wrapper(client) });
    let settled = false;
    const mutation = result.result.current.mutateAsync({ process: 'grinding', sourceRevision: 'revision-1', fseibans: ['26-1041'] }).then(() => { settled = true; });

    await waitFor(() => expect(mocks.updateOrder).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(settled).toBe(true));
    releaseInvalidate?.();
    await mutation;
  });
});

describe('planning board arrival mutation', () => {
  it.each([true, false])('refreshes board queries after recording=%s', async (recorded) => {
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue();
    const response = { itemId: 'a', manualArrivalDate: recorded ? '2026-11-06' : null };
    mocks.updateArrival.mockResolvedValue(response);
    const { result } = renderHook(() => useUpdateKioskGrindingPlanningBoardArrival(), { wrapper: wrapper(client) });
    const payload = { itemId: 'a', itemRevision: 'r1', recorded };
    await act(async () => { await result.current.mutateAsync(payload); });
    expect(mocks.updateArrival).toHaveBeenLastCalledWith(payload);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['kiosk-grinding-planning-board'] });
  });
});

describe('planning board first-process arrival mutation', () => {
  it.each(['arrived', 'excluded', null] as const)('refreshes board queries after state=%s', async (state) => {
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue();
    const response = { itemId: 'a', firstProcessState: state };
    mocks.updateFirstArrival.mockResolvedValue(response);
    const { result } = renderHook(() => useUpdateKioskGrindingPlanningBoardFirstProcessArrival(), { wrapper: wrapper(client) });
    const payload = { itemId: 'a', itemRevision: 'r1', state };
    await act(async () => { await result.current.mutateAsync(payload); });
    expect(mocks.updateFirstArrival).toHaveBeenLastCalledWith(payload);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['kiosk-grinding-planning-board'] });
  });
});
