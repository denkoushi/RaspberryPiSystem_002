import {
  GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE,
  type GrindingPlanningBoardChangesRequest, type GrindingPlanningBoardItem, type GrindingPlanningBoardResponse
} from '@raspi-system/shared-types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { planningBoardSeibanGroups } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardChanges';
import { changesFixture } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardChangesFixture';
import { setPlanningBoardRefreshPhaseForTest } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardRefreshPhase';
import { usePlanningBoardPageData } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardPageData';
import { usePlanningBoardWriteQueue } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardWriteQueue';
import { usePalletShelfColumns } from '../../features/pallet-tracking/usePalletShelfColumns';
import { getKioskGrindingPlanningBoardChanges } from '../domains/production-schedule/grinding-planning-board';
import { api } from '../http';
import { productionScheduleQueryKeys } from '../queryKeys/productionSchedule';

import {
  useUpdateKioskGrindingPlanningBoardArrival,
  useUpdateKioskGrindingPlanningBoardFirstProcessArrival,
  useKioskGrindingPlanningBoardProgressive,
  useKioskGrindingPlanningBoardLoad,
  useUpdateKioskGrindingPlanningBoardSeibanOrder
} from './production-schedule';

import type { ReactNode } from 'react';

const mocks = vi.hoisted(() => ({
  changes: vi.fn(), signals: [] as AbortSignal[], identity: vi.fn(), getBoard: vi.fn(), getLoad: vi.fn(), updateOrder: vi.fn(), updateArrival: vi.fn(), updateFirstArrival: vi.fn() }));

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return {
    ...original,
    getResolvedClientKey: mocks.identity,
    getKioskGrindingPlanningBoard: mocks.getBoard,
    getKioskGrindingPlanningBoardChanges: (params: unknown, body: unknown, signal: AbortSignal) => {
      mocks.signals.push(signal);
      return mocks.changes(params, body);
    },
    getKioskGrindingPlanningBoardResourceCapacity: async () => ({ dailyHoursByResource: {} }),
    getKioskGrindingPlanningBoardResourceMinutes: async () => ({ ownSourceResourceCds: [], values: [] }),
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

const resource = { category: 'grinding', view: 'resource', completionFilter: 'incomplete' } as const;
const resourceBoard = (ids: string[], overrides: Partial<GrindingPlanningBoardResponse> = {}) =>
  response(ids.map(item), null, { view: 'resource', ...overrides });
const reply = (board: GrindingPlanningBoardResponse) =>
  async (_params: unknown, body: GrindingPlanningBoardChangesRequest) => changesFixture(board, body);
const maxItems = GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE;
// The background read starts on a timer; let it land before the next refresh.
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

describe('useKioskGrindingPlanningBoardProgressive', () => {
  beforeEach(() => {
    mocks.getBoard.mockReset();
    mocks.changes.mockReset();
    setPlanningBoardRefreshPhaseForTest(0);
    mocks.signals.length = 0;
    mocks.identity.mockReset().mockReturnValue('device-a');
    mocks.getLoad.mockReset();
    mocks.updateOrder.mockReset();
  });

  afterEach(() => setPlanningBoardRefreshPhaseForTest());

  it('changesにはGETと同じ絞り込みだけを送る', async () => {
    const filters = { ...resource, plant: 'sendai', scheduleSource: 'both', dueSource: 'scaw', includePieces: true } as const;
    const { signal } = new AbortController();
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: changesFixture(resourceBoard([])) });
    try {
      await getKioskGrindingPlanningBoardChanges({ ...filters, cursor: 160, pageSize: 160, snapshotId: 'old' }, { maxItems }, signal);
      expect(post).toHaveBeenCalledWith('/kiosk/production-schedule/grinding-planning-board/changes',
        { maxItems }, { params: { ...filters, includeLoad: false }, signal });
    } finally {
      post.mockRestore();
    }
  });

  it('GET全件表示後に一度だけ描画なしで版をそろえる', async () => {
    const tail = deferred<GrindingPlanningBoardResponse>();
    const prime = deferred<ReturnType<typeof changesFixture>>();
    mocks.getBoard.mockResolvedValueOnce(resourceBoard(['1'], { nextCursor: '160' })).mockReturnValueOnce(tail.promise);
    mocks.changes.mockReturnValueOnce(prime.promise);
    const render = vi.fn();
    const hook = renderHook(() => {
      const board = useKioskGrindingPlanningBoardProgressive(resource);
      render(board);
      return board;
    }, { wrapper: wrapper(), reactStrictMode: true });
    await waitFor(() => expect(hook.result.current.isAppending).toBe(true));
    expect(hook.result.current.data?.items).toEqual([item('1')]);
    expect(mocks.changes).not.toHaveBeenCalled();
    await act(async () => { tail.resolve(resourceBoard(['2'])); });
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(1));
    expect(mocks.getBoard).toHaveBeenCalledTimes(2);
    expect(mocks.changes).toHaveBeenCalledWith(resource, { maxItems });
    const shown = hook.result.current;
    expect(shown).toMatchObject({ isComplete: true, isAppending: false, isFetching: false, isError: false,
      appendError: null, data: { items: [item('1'), item('2')] } });
    render.mockClear();
    await act(async () => { prime.resolve(changesFixture(resourceBoard(['3']))); });
    expect(render).not.toHaveBeenCalled();
    expect(hook.result.current).toBe(shown);
    expect(mocks.changes).toHaveBeenCalledTimes(1);
  });

  it('版がそろうまでの再取得はGETで読み、版をそろえる読みは間を置いて1回だけする', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setPlanningBoardRefreshPhaseForTest(30_000);
    try {
      mocks.getBoard.mockResolvedValueOnce(resourceBoard(['1'])).mockResolvedValueOnce(resourceBoard(['2']));
      mocks.changes.mockImplementation(reply(resourceBoard(['2'])));
      const hook = renderHook(() => useKioskGrindingPlanningBoardProgressive(resource), { wrapper: wrapper() });
      await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(mocks.changes).not.toHaveBeenCalled();
      await hook.result.current.refetch();
      expect(mocks.getBoard).toHaveBeenCalledTimes(2);
      expect(mocks.changes).not.toHaveBeenCalled();
      expect(hook.result.current.data?.items).toEqual([item('2')]);
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(mocks.changes).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      expect(mocks.changes).toHaveBeenCalledTimes(1);
      expect(mocks.changes).toHaveBeenCalledWith(resource, { maxItems });
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(mocks.changes).toHaveBeenCalledTimes(1);
      await hook.result.current.refetch();
      expect(mocks.changes).toHaveBeenCalledTimes(2);
      expect(mocks.changes).toHaveBeenLastCalledWith(resource, expect.objectContaining({
        chunkVersions: [changesFixture(resourceBoard(['2'])).chunks[0]!.version] }));
      expect(mocks.getBoard).toHaveBeenCalledTimes(2);
      hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('裏読みの途中で再取得が来たら裏読みを止め、再取得はGETで読み、裏読みは改めて1回走る', async () => {
    const prime = deferred<ReturnType<typeof changesFixture>>();
    mocks.getBoard.mockResolvedValueOnce(resourceBoard(['1'])).mockResolvedValueOnce(resourceBoard(['2']));
    mocks.changes.mockReturnValueOnce(prime.promise).mockImplementation(reply(resourceBoard(['2'])));
    const hook = renderHook(() => useKioskGrindingPlanningBoardProgressive(resource), { wrapper: wrapper() });
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(1));
    expect(await hook.result.current.refetch()).toMatchObject({ isError: false, data: { items: [item('2')] } });
    expect(mocks.signals[0]!.aborted).toBe(true);
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(2));
    expect(mocks.changes).toHaveBeenNthCalledWith(2, resource, { maxItems });
    expect(mocks.signals[1]!.aborted).toBe(false);
    await act(async () => { prime.resolve(changesFixture(resourceBoard(['1']))); });
    await settle();
    expect(mocks.getBoard).toHaveBeenCalledTimes(2);
    expect(mocks.changes).toHaveBeenCalledTimes(2);
    await hook.result.current.refetch();
    expect(mocks.changes).toHaveBeenLastCalledWith(resource, expect.objectContaining({
      chunkVersions: [changesFixture(resourceBoard(['2'])).chunks[0]!.version] }));
    expect(mocks.getBoard).toHaveBeenCalledTimes(2);
    hook.unmount();
  });

  it.each(['refetch', 'invalidate', 'interval'])('%sは版つきで読み、行と製番の組を画面へ渡す', async trigger => {
    const initial = resourceBoard(['1', '2']);
    const updated = resourceBoard(['1', '3']);
    mocks.getBoard.mockResolvedValue(initial);
    mocks.changes.mockImplementationOnce(reply(initial)).mockImplementation(reply(updated));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const queryKey = productionScheduleQueryKeys.grindingPlanningBoard(resource);
    const hook = renderHook(({ interval }: { interval: number | false }) => {
      const board = useKioskGrindingPlanningBoardProgressive(resource, { refetchIntervalMs: interval });
      const page = usePlanningBoardPageData(board.data && { ...board.data }, 'resource');
      return { board, page };
    }, { initialProps: { interval: false }, wrapper: wrapper(client) });
    await waitFor(() => expect(hook.result.current.board.isComplete).toBe(true));
    const before = hook.result.current.board.data!;
    if (trigger === 'interval') {
      vi.useFakeTimers();
      try {
        hook.rerender({ interval: 30000 });
        await act(async () => { await vi.advanceTimersByTimeAsync(30001); });
      } finally {
        vi.useRealTimers();
      }
    } else if (trigger === 'invalidate') {
      await client.invalidateQueries({ queryKey });
    } else {
      await hook.result.current.board.refetch();
    }
    await waitFor(() => expect(hook.result.current.board.data?.items[1]?.itemId).toBe('3'));
    const next = hook.result.current.board.data!;
    expect(next.items[0]).toBe(before.items[0]);
    expect(next.snapshotId).not.toBe(before.snapshotId);
    expect(next.nextCursor).toBeNull();
    expect(client.getQueryData(queryKey)).toBe(next);
    expect(hook.result.current.page.data?.items).toBe(next.items);
    expect(planningBoardSeibanGroups(next)?.get('26-1041')).toEqual(next.items);
    const { chunks, fieldVersions } = changesFixture(initial);
    expect(mocks.changes).toHaveBeenNthCalledWith(2, resource, { maxItems, chunkVersions: [chunks[0]!.version], fieldVersions });
    expect(mocks.getBoard).toHaveBeenCalledTimes(1);
    expect(mocks.changes).toHaveBeenCalledTimes(2);
    hook.unmount();
  });

  it('completeまで表示とrefetchの完了を待つ', async () => {
    const initial = resourceBoard(['1']);
    const partial = changesFixture(resourceBoard(['2']));
    const last = deferred<ReturnType<typeof changesFixture>>();
    mocks.getBoard.mockResolvedValue(initial);
    mocks.changes.mockImplementationOnce(reply(initial))
      .mockResolvedValueOnce({ ...partial, complete: false }).mockReturnValueOnce(last.promise);
    const hook = renderHook(() => useKioskGrindingPlanningBoardProgressive(resource), { wrapper: wrapper() });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    const previous = hook.result.current.data;
    const finished = vi.fn();
    const refresh = hook.result.current.refetch().then(finished);
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(3));
    expect(mocks.changes).toHaveBeenLastCalledWith(resource, {
      maxItems, chunkVersions: [partial.chunks[0]!.version], fieldVersions: partial.fieldVersions
    });
    expect(hook.result.current.data).toBe(previous);
    expect(finished).not.toHaveBeenCalled();
    await act(async () => { last.resolve(changesFixture(resourceBoard(['3']))); });
    await refresh;
    expect(finished).toHaveBeenCalledWith(expect.objectContaining({ isError: false, data: hook.result.current.data }));
    expect(hook.result.current.data?.items).toEqual([item('3')]);
  });

  it('裏読み失敗後の再取得はGETで読み、裏読みが改めて走る。成功後の再取得が失敗したら前の盤面を残す', async () => {
    const failure = new Error('refresh');
    mocks.getBoard.mockResolvedValueOnce(resourceBoard(['1'])).mockResolvedValueOnce(resourceBoard(['2']));
    mocks.changes.mockRejectedValueOnce(new Error('prime')).mockImplementationOnce(reply(resourceBoard(['2'])))
      .mockRejectedValueOnce(failure);
    const hook = renderHook(() => useKioskGrindingPlanningBoardProgressive(resource), { wrapper: wrapper() });
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(hook.result.current).toMatchObject({ isComplete: true, isError: false, isFetching: false, appendError: null }));
    await hook.result.current.refetch();
    expect(mocks.getBoard).toHaveBeenCalledTimes(2);
    expect(hook.result.current.data?.items).toEqual([item('2')]);
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(2));
    expect(mocks.changes).toHaveBeenNthCalledWith(2, resource, { maxItems });
    await settle();
    const previous = hook.result.current.data;
    expect(await hook.result.current.refetch()).toMatchObject({ isError: true, error: failure });
    expect(mocks.changes).toHaveBeenNthCalledWith(3, resource, expect.objectContaining({
      chunkVersions: [changesFixture(resourceBoard(['2'])).chunks[0]!.version] }));
    await waitFor(() => expect(hook.result.current.isError).toBe(true));
    expect(hook.result.current.data).toBe(previous);
    expect(hook.result.current.appendError).toBeNull();
    expect(mocks.getBoard).toHaveBeenCalledTimes(2);
  });

  it('版つきの先行refetchを追い越しても最新の版だけを残す', async () => {
    const slow = deferred<ReturnType<typeof changesFixture>>();
    const latest = resourceBoard(['3']);
    mocks.getBoard.mockResolvedValue(resourceBoard(['1']));
    mocks.changes.mockImplementationOnce(reply(resourceBoard(['1']))).mockReturnValueOnce(slow.promise).mockImplementation(reply(latest));
    const client = new QueryClient({ defaultOptions: { queries: { retry: 3, retryDelay: 0 } } });
    const hook = renderHook(() => useKioskGrindingPlanningBoardProgressive(resource), { wrapper: wrapper(client) });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(1));
    await settle();
    const first = hook.result.current.refetch();
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(2));
    await hook.result.current.refetch();
    await act(async () => {
      slow.resolve(changesFixture(resourceBoard(['2'])));
    });
    await first;
    const shown = hook.result.current.data!;
    expect(shown.items).toEqual(latest.items);
    await hook.result.current.refetch();
    expect(mocks.changes).toHaveBeenCalledTimes(4);
    expect(mocks.changes).toHaveBeenLastCalledWith(resource, expect.objectContaining({
      chunkVersions: [changesFixture(latest).chunks[0]!.version]
    }));
    expect(hook.result.current.data?.items).toBe(shown.items);
    expect(hook.result.current.data?.snapshotId).not.toBe(shown.snapshotId);
    expect(hook.result.current.isError).toBe(false);
  });

  it('A→B→Aで古い裏読みを破棄し条件ごとに版を分ける', async () => {
    const a = resourceBoard(['1']);
    const a2 = resourceBoard(['3']);
    const b = resourceBoard(['2'], { category: 'cutting' });
    const prime = deferred<ReturnType<typeof changesFixture>>();
    mocks.getBoard.mockResolvedValueOnce(a).mockResolvedValueOnce(b).mockResolvedValueOnce(a2);
    mocks.changes.mockReturnValueOnce(prime.promise).mockImplementationOnce(reply(b))
      .mockReturnValueOnce(new Promise(() => {})).mockImplementationOnce(reply(a2))
      .mockImplementationOnce(reply(a2)).mockImplementationOnce(reply(b));
    const hook = renderHook(({ category }: { category: 'grinding' | 'cutting' }) =>
      useKioskGrindingPlanningBoardProgressive({ ...resource, category }),
    { wrapper: wrapper(), initialProps: { category: 'grinding' } });
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(1));
    hook.rerender({ category: 'cutting' });
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(2));
    await settle();
    hook.rerender({ category: 'grinding' });
    await waitFor(() => expect(hook.result.current.data?.items).toEqual(a.items));
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(3));
    await act(async () => { prime.resolve(changesFixture(a)); });
    await hook.result.current.refetch();
    expect(mocks.getBoard).toHaveBeenCalledTimes(3);
    expect(hook.result.current.data?.items).toEqual([item('3')]);
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(4));
    expect(mocks.changes).toHaveBeenNthCalledWith(4, resource, { maxItems });
    await settle();
    await hook.result.current.refetch();
    expect(mocks.changes).toHaveBeenNthCalledWith(5, resource,
      expect.objectContaining({ chunkVersions: [changesFixture(a2).chunks[0]!.version] }));
    hook.rerender({ category: 'cutting' });
    await waitFor(() => expect(hook.result.current.data?.items).toEqual(b.items));
    await hook.result.current.refetch();
    expect(mocks.changes).toHaveBeenLastCalledWith({ ...resource, category: 'cutting' },
      expect.objectContaining({ chunkVersions: [changesFixture(b).chunks[0]!.version] }));
    expect(mocks.changes).toHaveBeenCalledTimes(6);
    expect(mocks.getBoard).toHaveBeenCalledTimes(3);
  });

  it('別条件の同時再取得が互いを再試行させない', async () => {
    const cutting = { ...resource, category: 'cutting' } as const;
    const a = resourceBoard(['1']);
    const b = resourceBoard(['2'], { category: 'cutting' });
    mocks.getBoard.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    mocks.changes.mockImplementation(async ({ category }) => changesFixture(category === 'cutting' ? b : a));
    const hook = renderHook(() => ({
      a: useKioskGrindingPlanningBoardProgressive(resource),
      b: useKioskGrindingPlanningBoardProgressive(cutting)
    }), { wrapper: wrapper() });
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(2));
    const slow = deferred<ReturnType<typeof changesFixture>>();
    mocks.changes.mockReturnValueOnce(slow.promise)
      .mockImplementationOnce(reply(resourceBoard(['4'], { category: 'cutting' })));
    const first = hook.result.current.a.refetch();
    await hook.result.current.b.refetch();
    await act(async () => { slow.resolve(changesFixture(resourceBoard(['3']))); });
    await first;
    expect(hook.result.current.a.data?.items).toEqual([item('3')]);
    expect(hook.result.current.b.data?.items).toEqual([item('4')]);
    expect(mocks.changes).toHaveBeenCalledTimes(4);
  });

  it('版つきの再取得中の端末識別変更をエラーにせず版なしで取り直す', async () => {
    const slow = deferred<ReturnType<typeof changesFixture>>();
    mocks.getBoard.mockResolvedValue(resourceBoard(['1']));
    mocks.changes.mockImplementationOnce(reply(resourceBoard(['1']))).mockReturnValueOnce(slow.promise)
      .mockImplementation(reply(resourceBoard(['3'])));
    const hook = renderHook(() => useKioskGrindingPlanningBoardProgressive(resource), { wrapper: wrapper() });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(1));
    await settle();
    const refresh = hook.result.current.refetch();
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(2));
    mocks.identity.mockReturnValue('device-b');
    await act(async () => { slow.resolve(changesFixture(resourceBoard(['2']))); });
    expect(await refresh).toMatchObject({ isError: false, data: { items: [item('3')] } });
    expect(hook.result.current.isError).toBe(false);
    expect(mocks.changes.mock.calls.map(([, body]) => body)).toEqual([
      { maxItems }, expect.objectContaining({ chunkVersions: expect.any(Array) }), { maxItems }]);
  });

  it('再取得中に端末識別が続けて変わったら前の盤面を成功として返さない', async () => {
    mocks.getBoard.mockResolvedValue(resourceBoard(['1']));
    mocks.changes.mockImplementation(reply(resourceBoard(['1'])));
    const hook = renderHook(() => useKioskGrindingPlanningBoardProgressive(resource), { wrapper: wrapper() });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(1));
    const first = deferred<ReturnType<typeof changesFixture>>();
    const second = deferred<ReturnType<typeof changesFixture>>();
    mocks.changes.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const refresh = hook.result.current.refetch();
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(2));
    mocks.identity.mockReturnValue('device-b');
    await act(async () => { first.resolve(changesFixture(resourceBoard(['2']))); });
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(3));
    mocks.identity.mockReturnValue('device-c');
    await act(async () => { second.resolve(changesFixture(resourceBoard(['3']))); });
    expect(await refresh).toMatchObject({ isError: true });
    expect(hook.result.current.data?.items).toEqual([item('1')]);
  });

  it('条件の切り替えと新しい再取得は前の読みの通信を止める', async () => {
    mocks.getBoard.mockResolvedValue(resourceBoard(['1']));
    mocks.changes.mockReturnValue(new Promise(() => {}));
    const hook = renderHook(({ params }) => useKioskGrindingPlanningBoardProgressive(params),
      { wrapper: wrapper(), initialProps: { params: resource } });
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(1));
    void hook.result.current.refetch();
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(2));
    void hook.result.current.refetch();
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(3));
    expect([mocks.signals[1]!.aborted, mocks.signals[2]!.aborted]).toEqual([true, false]);
    hook.rerender({ params: { ...resource, dueSource: 'scaw' } });
    expect(mocks.signals[0]!.aborted).toBe(true);
  });

  it('追補失敗とSTALEの後はGETの先頭から読む', async () => {
    const first = resourceBoard(['1'], { nextCursor: '160' });
    const stale = { isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_SNAPSHOT' } } };
    mocks.getBoard.mockResolvedValueOnce(first).mockRejectedValueOnce(new Error('append'))
      .mockResolvedValueOnce({ ...first, snapshotId: 'second' }).mockRejectedValueOnce(stale)
      .mockResolvedValueOnce(resourceBoard(['3'], { snapshotId: 'third' }));
    mocks.changes.mockImplementation(reply(resourceBoard(['3'])));
    const hook = renderHook(() => useKioskGrindingPlanningBoardProgressive(resource), { wrapper: wrapper() });
    await waitFor(() => expect(hook.result.current.appendError).toBeTruthy());
    expect(mocks.changes).not.toHaveBeenCalled();
    await hook.result.current.refetch();
    expect(mocks.getBoard.mock.calls.map(([params]) => params.cursor)).toEqual([undefined, 160, undefined, 160, undefined]);
    expect(hook.result.current.data?.items).toEqual([item('3')]);
    await waitFor(() => expect(mocks.changes).toHaveBeenCalledTimes(1));
  });

  it.each([
    { ...resource, completionFilter: 'complete' }, { ...resource, includeMountedSeibans: true },
    { ...resource, fseibans: ['26-1041'] }, { ...resource, view: 'seiban' }
  ] as const)('対象外の条件はGETだけで読む %j', async params => {
    mocks.getBoard.mockResolvedValueOnce(resourceBoard(['1']))
      .mockResolvedValueOnce(resourceBoard(['2'], { snapshotId: 'second' }));
    const hook = renderHook(() => useKioskGrindingPlanningBoardProgressive(params), { wrapper: wrapper() });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    await hook.result.current.refetch();
    expect(hook.result.current.data?.items).toEqual([item('2')]);
    expect(mocks.getBoard).toHaveBeenCalledTimes(2);
    expect(mocks.changes).not.toHaveBeenCalled();
  });

  it('changesのrevision変更時だけ保存側の指定を尊重して負荷を取り直す', async () => {
    const initial = resourceBoard(['1']);
    mocks.getBoard.mockResolvedValue(initial);
    mocks.getLoad.mockResolvedValue({ load: [], unknownRequiredMinutesCount: 0 });
    mocks.changes.mockImplementation(reply(initial));
    const hook = renderHook(() => {
      const board = useKioskGrindingPlanningBoardProgressive(resource);
      useKioskGrindingPlanningBoardLoad('grinding');
      return board;
    }, { wrapper: wrapper() });
    await waitFor(() => expect(hook.result.current.isComplete).toBe(true));
    await hook.result.current.refetch();
    expect(mocks.getLoad).toHaveBeenCalledTimes(1);
    mocks.changes.mockImplementation(reply(resourceBoard(['2'], { sourceRevision: 'r2' })));
    await hook.result.current.refetch({ loadAlreadyInvalidated: true });
    mocks.changes.mockImplementation(reply(resourceBoard(['3'], { sourceRevision: 'r3' })));
    await hook.result.current.refetch({ loadUnaffectedRevision: 'r3' });
    expect(mocks.getLoad).toHaveBeenCalledTimes(1);
    mocks.changes.mockImplementation(reply(resourceBoard(['4'], { sourceRevision: 'r4' })));
    await hook.result.current.refetch({ loadUnaffectedRevision: 'r3' });
    expect(mocks.getLoad).toHaveBeenCalledTimes(2);
    expect(mocks.getBoard).toHaveBeenCalledTimes(1);
  });

  it('パレット棚の列を維持し、読み直し失敗を伝える', async () => {
    const initial = resourceBoard(['1']);
    const updated = resourceBoard(['2']);
    mocks.getBoard.mockResolvedValue(initial);
    mocks.changes.mockImplementationOnce(reply(initial)).mockImplementationOnce(reply(updated))
      .mockRejectedValueOnce(new Error('refresh'));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const hook = renderHook(() => usePalletShelfColumns('grinding'), { wrapper: wrapper(client) });
    const columns = () => hook.result.current.columns.map(column => [column.seiban, column.parts[0]?.code]);
    await waitFor(() => expect(columns()).toEqual([['26-1041', 'PART-1']]));
    const refresh = () => client.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardAll });
    await refresh();
    await waitFor(() => expect(columns()).toEqual([['26-1041', 'PART-2']]));
    expect(hook.result.current.failed).toBe(false);
    expect(mocks.changes).toHaveBeenLastCalledWith(expect.objectContaining({ ...resource, includePieces: true }),
      expect.objectContaining({ chunkVersions: [changesFixture(initial).chunks[0]!.version] }));
    await refresh();
    await waitFor(() => expect(hook.result.current.failed).toBe(true));
    expect(columns()).toEqual([['26-1041', 'PART-2']]);
    expect(mocks.getBoard).toHaveBeenCalledTimes(1);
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
