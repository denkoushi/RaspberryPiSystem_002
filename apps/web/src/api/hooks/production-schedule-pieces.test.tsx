import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { planningBoardDataQueries, productionScheduleQueryKeys } from '../queryKeys/productionSchedule';

import { useKioskGrindingPlanningBoardLoad, useKioskGrindingPlanningBoardProgressive } from './production-schedule/grinding-planning-board';
import { useUpdateKioskGrindingPlanningBoardDueScope, useUpdateKioskGrindingPlanningBoardOverrides, useKioskSessakuPieceMutations } from './production-schedule/grinding-planning-board-mutations';

import type { GrindingPlanningBoardResponse } from '@raspi-system/shared-types';
import type { ReactNode } from 'react';

const mocks = vi.hoisted(() => ({ split: vi.fn(), merge: vi.fn(), completion: vi.fn(), opCompletion: vi.fn(), overrides: vi.fn(), dueScope: vi.fn(), board: vi.fn(), load: vi.fn() }));
vi.mock('../client', () => ({ updateKioskGrindingPlanningBoardOverrides: mocks.overrides, updateKioskGrindingPlanningBoardDueScope: mocks.dueScope, splitKioskSessakuPieces: mocks.split, mergeKioskSessakuPieces: mocks.merge, setKioskSessakuPieceCompletion: mocks.completion, setKioskSessakuPieceOpCompletion: mocks.opCompletion, getKioskGrindingPlanningBoard: mocks.board, getKioskGrindingPlanningBoardLoad: mocks.load }));

function setup() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: 3, retryDelay: 0 } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue();
  const hook = renderHook(useKioskSessakuPieceMutations, { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  return { ...hook, invalidate, client };
}

function boardResponse(version: number): GrindingPlanningBoardResponse {
  return {
    siteKey: 'site', category: 'cutting', view: 'seiban', boardVersion: version,
    sourceRevision: JSON.stringify({ boardVersion: version, orderHash: 'same-order' }),
    registeredFseibans: [], seibanOrder: [], resources: [], items: [], load: [],
    unknownRequiredMinutesCount: 0, seibanProgress: {}, snapshotId: `snapshot-${version}`, nextCursor: null
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function setupProgressive() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const loadKey = productionScheduleQueryKeys.grindingPlanningBoardLoad('cutting');
  mocks.board.mockResolvedValue(boardResponse(1));
  mocks.load.mockResolvedValue({ load: [], unknownRequiredMinutesCount: 0 });
  const hook = renderHook(() => ({
    board: useKioskGrindingPlanningBoardProgressive({ category: 'cutting', view: 'seiban', includePieces: true }),
    load: useKioskGrindingPlanningBoardLoad('cutting'),
    mutations: useKioskSessakuPieceMutations()
  }), { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  return { ...hook, client, loadKey };
}

describe('piece mutations', () => {
  beforeEach(() => { vi.resetAllMocks(); });
  it('keeps piece requests unchanged outside the planning board', async () => {
    const client = new QueryClient();
    const h = renderHook(() => useKioskSessakuPieceMutations('scaw'), {
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    });
    const completion = { intent: 'complete' as const, expectedPieceSetVersion: 1, itemRevision: 'r1' };
    const split = { parentItemId: 'p', quantities: [1, 2], expectedPieceSetVersion: 1, itemRevision: 'r1' };
    const merge = { parentItemId: 'p', pieceIds: ['a', 'b'], expectedPieceSetVersion: 2, itemRevisions: { a: 'r2', b: 'r3' } };
    await act(async () => {
      await h.result.current.completion.mutateAsync({ ...completion, pieceId: 'a' });
      await h.result.current.opCompletion.mutateAsync({ ...completion, pieceId: 'a', opNo: 1 });
      await h.result.current.split.mutateAsync(split);
      await h.result.current.merge.mutateAsync(merge);
    });
    const fields = { dueSource: 'scaw' };
    expect(mocks.completion).toHaveBeenCalledWith('a', { ...completion, ...fields });
    expect(mocks.opCompletion).toHaveBeenCalledWith('a', 1, { ...completion, dueSource: 'scaw' });
    expect(mocks.split).toHaveBeenCalledWith({ ...split, ...fields });
    expect(mocks.merge).toHaveBeenCalledWith({ ...merge, ...fields });
  });

  it('sends the displayed due source on overrides, piece and operation completion', async () => {
    const client = new QueryClient();
    const h = renderHook(() => ({ overrides: useUpdateKioskGrindingPlanningBoardOverrides({ invalidateOnSuccess: false, dueSource: 'scaw' }),
      pieces: useKioskSessakuPieceMutations('scaw') }), {
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    });
    mocks.overrides.mockResolvedValue({ items: [] }); mocks.completion.mockResolvedValue({ pieces: [] }); mocks.opCompletion.mockResolvedValue({ pieces: [] });
    const overrides = { sourceRevision: 'r', items: [{ itemId: 'row:a', itemRevision: 'r1', resourceCd: '305' }] };
    const completion = { pieceId: 'a', intent: 'complete' as const, expectedPieceSetVersion: 1, itemRevision: 'r2' };
    await act(async () => { await h.result.current.overrides.mutateAsync(overrides); await h.result.current.pieces.completion.mutateAsync(completion);
      await h.result.current.pieces.opCompletion.mutateAsync({ ...completion, opNo: 20 }); });
    expect(mocks.overrides).toHaveBeenCalledWith({ ...overrides, dueSource: 'scaw' });
    const { pieceId, ...payload } = completion;
    expect(mocks.completion).toHaveBeenCalledWith(pieceId, { ...payload, dueSource: 'scaw' });
    expect(mocks.opCompletion).toHaveBeenCalledWith(pieceId, 20, { ...payload, dueSource: 'scaw' });
  });

  it('sends the displayed due source on the seiban due scope write', async () => {
    const client = new QueryClient();
    const h = renderHook(() => useUpdateKioskGrindingPlanningBoardDueScope({ invalidateOnSuccess: false, dueSource: 'scaw' }), {
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    });
    mocks.dueScope.mockResolvedValue({ success: true });
    const payload = { sourceGenerationToken: 'g', scopeRevision: 'r', scope: { kind: 'seiban' as const }, dueDate: '2026-11-02' };
    await act(async () => { await h.result.current.mutateAsync({ fseiban: 'S', payload }); });
    expect(mocks.dueScope).toHaveBeenCalledWith('S', { ...payload, dueSource: 'scaw' });
  });

  it('invalidates board and load after completion', async () => {
    const h = setup(); mocks.completion.mockResolvedValue({ pieces: [] });
    const payload = { pieceId: 'id', intent: 'complete' as const, expectedPieceSetVersion: 4, itemRevision: 'r' };
    await act(async () => { await h.result.current.completion.mutateAsync(payload); });
    expect(mocks.completion).toHaveBeenCalledWith('id', { intent: 'complete', expectedPieceSetVersion: 4, itemRevision: 'r' });
    expect(h.invalidate).toHaveBeenCalledWith({ ...planningBoardDataQueries, refetchType: 'none' });
    expect(h.invalidate).toHaveBeenCalledWith({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardLoadAll });
    expect(h.invalidate).toHaveBeenCalledTimes(2);
  });
  it('saves operation completion through the same invalidation path without automatic retries', async () => {
    const h = setup(); mocks.opCompletion.mockResolvedValue({ pieces: [] });
    await act(async () => { await h.result.current.opCompletion.mutateAsync({ pieceId: 'piece/id', opNo: 20, intent: 'complete', expectedPieceSetVersion: 4, itemRevision: 'r' }); });
    expect(mocks.opCompletion).toHaveBeenCalledExactlyOnceWith('piece/id', 20, { intent: 'complete', expectedPieceSetVersion: 4, itemRevision: 'r' });
    expect(h.invalidate).toHaveBeenCalledTimes(2);
    mocks.opCompletion.mockRejectedValueOnce(new Error('conflict'));
    await act(async () => { await expect(h.result.current.opCompletion.mutateAsync({ pieceId: 'piece/id', opNo: 20, intent: 'incomplete', expectedPieceSetVersion: 4, itemRevision: 'r' })).rejects.toThrow('conflict'); });
    expect(mocks.opCompletion).toHaveBeenCalledTimes(2);
  });
  it('marks board consumers stale without fetching, leaving exactly one board GET to the caller', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const board = vi.fn().mockResolvedValue({ items: [] });
    const load = vi.fn().mockResolvedValue({ items: [] });
    const keys = [productionScheduleQueryKeys.grindingPlanningBoard({ includePieces: true }),
      productionScheduleQueryKeys.grindingPlanningBoardLoad('cutting'),
      productionScheduleQueryKeys.grindingPlanningBoardSeibanCandidates(),
      productionScheduleQueryKeys.grindingPlanningBoardProcessChips([])];
    for (const key of keys) client.setQueryData(key, { items: [] });
    const hook = renderHook(() => ({ query: useQuery({ queryKey: keys[0], queryFn: board }), load: useQuery({ queryKey: keys[1], queryFn: load }), mutations: useKioskSessakuPieceMutations() }), {
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    });
    mocks.split.mockResolvedValue({ pieces: [] });
    await act(async () => { await hook.result.current.mutations.split.mutateAsync({ parentItemId: 'parent', quantities: [2, 3], expectedPieceSetVersion: 0, itemRevision: 'r' }); });
    expect(board).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(1);
    expect(client.getQueryState(keys[0])?.isInvalidated).toBe(true);
    for (const key of keys.slice(2)) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    await act(async () => { await hook.result.current.query.refetch(); });
    await waitFor(() => expect(board).toHaveBeenCalledTimes(1));
  });
  it.each(['split', 'merge'] as const)('%s refreshes load once, independently of board, when load finishes first', async (operation) => {
    const h = setupProgressive();
    await waitFor(() => expect(h.result.current.board.isComplete).toBe(true));
    await waitFor(() => expect(h.result.current.load.isSuccess).toBe(true));
    mocks[operation].mockResolvedValue({ pieces: [] });
    const board = deferred<GrindingPlanningBoardResponse>();
    mocks.board.mockReturnValue(board.promise);
    let refresh!: ReturnType<typeof h.result.current.board.refetch>;
    await act(async () => {
      if (operation === 'split') await h.result.current.mutations.split.mutateAsync({ parentItemId: 'parent', quantities: [2, 3], expectedPieceSetVersion: 0, itemRevision: 'r' });
      else await h.result.current.mutations.merge.mutateAsync({ parentItemId: 'parent', pieceIds: ['a', 'b'], expectedPieceSetVersion: 1, itemRevisions: { a: 'a', b: 'b' } });
      refresh = h.result.current.board.refetch({ loadAlreadyInvalidated: true });
    });
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(2));
    expect(mocks.board).toHaveBeenCalledTimes(2);
    await act(async () => { board.resolve(boardResponse(2)); });
    await refresh;
    expect(h.result.current.board.data?.boardVersion).toBe(2);
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });
  it('starts board before load completes and does not refresh load again when board finishes first', async () => {
    const h = setupProgressive();
    await waitFor(() => expect(h.result.current.board.isComplete).toBe(true));
    await waitFor(() => expect(h.result.current.load.isSuccess).toBe(true));
    const load = deferred<{ load: []; unknownRequiredMinutesCount: number }>();
    mocks.load.mockReturnValue(load.promise);
    mocks.split.mockResolvedValue({ pieces: [] });
    mocks.board.mockResolvedValue(boardResponse(2));
    let mutationFinished = false;
    await act(async () => {
      await h.result.current.mutations.split.mutateAsync({ parentItemId: 'parent', quantities: [2, 3], expectedPieceSetVersion: 0, itemRevision: 'r' });
      mutationFinished = true;
    });
    expect(mutationFinished).toBe(true);
    await h.result.current.board.refetch({ loadAlreadyInvalidated: true });
    expect(h.result.current.board.data?.boardVersion).toBe(2);
    expect(mocks.board).toHaveBeenCalledTimes(2);
    expect(mocks.load).toHaveBeenCalledTimes(2);
    await act(async () => { load.resolve({ load: [], unknownRequiredMinutesCount: 0 }); });
    await waitFor(() => expect(h.client.getQueryState(h.loadKey)?.fetchStatus).toBe('idle'));
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });
  it('refreshes completion load once even without a board version change', async () => {
    const h = setupProgressive();
    await waitFor(() => expect(h.result.current.board.isComplete).toBe(true));
    await waitFor(() => expect(h.result.current.load.isSuccess).toBe(true));
    mocks.completion.mockResolvedValue({ pieces: [] });
    await act(async () => {
      await h.result.current.mutations.completion.mutateAsync({ pieceId: 'piece', intent: 'complete', expectedPieceSetVersion: 1, itemRevision: 'r' });
    });
    await h.result.current.board.refetch({ loadAlreadyInvalidated: true });
    expect(mocks.board).toHaveBeenCalledTimes(2);
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });
  it('invalidates load even when the replacement board fails', async () => {
    const h = setupProgressive();
    await waitFor(() => expect(h.result.current.board.isComplete).toBe(true));
    await waitFor(() => expect(h.result.current.load.isSuccess).toBe(true));
    mocks.split.mockResolvedValue({ pieces: [] });
    mocks.board.mockRejectedValue(new Error('board unavailable'));
    mocks.load.mockRejectedValue(new Error('load unavailable'));
    await act(async () => { await h.result.current.mutations.split.mutateAsync({ parentItemId: 'parent', quantities: [2, 3], expectedPieceSetVersion: 0, itemRevision: 'r' }); });
    expect((await h.result.current.board.refetch({ loadAlreadyInvalidated: true })).isError).toBe(true);
    await waitFor(() => expect(h.client.getQueryState(h.loadKey)?.fetchStatus).toBe('idle'));
    expect(h.client.getQueryState(h.loadKey)?.isInvalidated).toBe(true);
    expect(mocks.load).toHaveBeenCalledTimes(2);
    // Failed board refresh does not suppress the next independently observed revision.
    mocks.board.mockResolvedValue(boardResponse(2));
    mocks.load.mockResolvedValue({ load: [], unknownRequiredMinutesCount: 0 });
    await h.result.current.board.refetch();
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(3));
  });
  it('does not retry a stale split, including when the client defaults to retrying', async () => {
    const h = setup(); const error = { response: { status: 409 } }; mocks.split.mockRejectedValue(error);
    await act(async () => { await expect(h.result.current.split.mutateAsync({ parentItemId: 'parent', quantities: [2, 3], expectedPieceSetVersion: 0, itemRevision: 'r' })).rejects.toBe(error); });
    expect(mocks.split).toHaveBeenCalledTimes(1);
    expect(h.invalidate).not.toHaveBeenCalled();
  });
});
