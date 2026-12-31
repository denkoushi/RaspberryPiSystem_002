import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { api, getResolvedClientKey } from '../../../../api/client';
import { getMobilePlacementClientCapabilities } from '../../../../api/domains/mobile-placement';
import { reportKioskException } from '../../errorTelemetry';

import { createPlanningBoardOutbox, PlanningBoardOutboxPreconditionError, project, scopeKey } from './planningBoardOutbox';
import { createPlanningBoardWriteGate } from './planningBoardWriteGate';
import { usePlanningBoardOutbox, useProjectedBoard } from './usePlanningBoardOutbox';

import type { PlanningBoardOperation } from '@raspi-system/shared-types';

vi.mock('./planningBoardResolution', async importOriginal => ({
  ...await importOriginal<typeof import('./planningBoardResolution')>(), readTimes: vi.fn(async () => ({}))
}));
vi.mock('../../../../api/client', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../api/client')>(),
  getResolvedClientKey: vi.fn(() => 'device')
}));
vi.mock('../../../../api/domains/mobile-placement', () => ({ getMobilePlacementClientCapabilities: vi.fn() }));
vi.mock('../../errorTelemetry', async importOriginal => ({
  ...await importOriginal<typeof import('../../errorTelemetry')>(), reportKioskException: vi.fn()
}));
vi.mock('./planningBoardSnapshotStore', () => ({ partition: async () => ({ devicePartition: 'd' }) }));
vi.mock('./planningBoardOutbox', async importOriginal => ({
  ...await importOriginal<typeof import('./planningBoardOutbox')>(), createPlanningBoardOutbox: vi.fn()
}));

afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

it('requires online maintenance clearance, matching device, site and explicit server support for each send', async () => {
  const op = { siteKey: 's', operationType: 'pins', operationId: 'one', payload: { pinned: false } } as PlanningBoardOperation;
  let online = false;
  const gate = createPlanningBoardWriteGate(() => online, () => 1, vi.fn(), () => true);
  const replay = vi.fn(async () => undefined);
  vi.mocked(createPlanningBoardOutbox).mockReturnValue({
    read: async () => ({ bases: {}, sequence: 0, operations: [op] }), close: async () => undefined,
    enqueue: vi.fn(), replay
  });
  const view = renderHook(() => usePlanningBoardOutbox(true, gate, online, 60_000));
  act(() => view.result.current.setSite('s'));
  await waitFor(() => expect(view.result.current.devicePartition).toBe('d'));
  expect(replay).not.toHaveBeenCalled();
  const { canSend, send } = vi.mocked(createPlanningBoardOutbox).mock.calls[0][1];
  await act(async () => { expect(await canSend(op, vi.fn())).toBe(false); });
  online = true;
  const caps = { localOperationEnabled: true, planningBoardSiteKey: 's' };
  const capabilities = vi.mocked(getMobilePlacementClientCapabilities);
  capabilities.mockResolvedValue(caps as Awaited<ReturnType<typeof getMobilePlacementClientCapabilities>>);
  let apply!: () => void;
  await act(async () => { expect(await canSend(op, publish => { apply = publish; })).toBe(false); });
  expect(view.result.current.blocked).toBe(false);
  act(() => apply());
  expect(view.result.current.blocked).toBe(true);
  capabilities.mockResolvedValue({ ...caps, planningBoardSupportedOperations: ['pins'] } as Awaited<ReturnType<typeof getMobilePlacementClientCapabilities>>);
  await act(async () => { expect(await canSend(op)).toBe(true); });
  expect(view.result.current.blocked).toBe(false);
  const put = vi.spyOn(api, 'put').mockResolvedValue({ data: { items: [], sourceRevision: 's' } });
  await send(op, {} as Parameters<typeof send>[1]);
  expect(put).toHaveBeenCalledWith(expect.stringMatching(/\/pins$/), op.payload, { headers: { 'x-planning-board-operation-id': 'one' } });
  const rank = { ...op, operationType: 'rank', payload: { itemId: 'new' } } as PlanningBoardOperation;
  put.mockResolvedValueOnce({ data: { itemId: 'new', alternateRank: 3, itemRevision: 'r2', overrideVersion: 2 } });
  const saved = await send(rank, { items: [] } as unknown as Parameters<typeof send>[1]);
  expect(put).toHaveBeenLastCalledWith(expect.stringMatching(/\/rank$/), rank.payload, expect.anything());
  expect(saved.items[0]).toEqual({ itemId: 'new', alternateRank: 3, version: 2, itemRevision: 'r2' });
  await act(async () => { expect(await canSend({ ...op, siteKey: 'other' })).toBe(false); });
  vi.mocked(getResolvedClientKey).mockReturnValueOnce('other');
  await act(async () => { expect(await canSend(op)).toBe(false); });
  capabilities.mockResolvedValue({ ...caps, planningBoardSiteKey: 'other', planningBoardSupportedOperations: ['pins'] } as Awaited<ReturnType<typeof getMobilePlacementClientCapabilities>>);
  await act(async () => { expect(await canSend(op)).toBe(false); });
  view.unmount();
  await act(async () => { expect(await canSend(op)).toBe(false); });
});

it('passes a refusal on to its subscribers until they leave', async () => {
  const gate = createPlanningBoardWriteGate(() => false, () => 1, vi.fn(), () => true);
  vi.mocked(createPlanningBoardOutbox).mockReturnValue({
    read: async () => ({ bases: {}, sequence: 0, operations: [] }), close: async () => undefined, enqueue: vi.fn(), replay: vi.fn()
  });
  const view = renderHook(() => usePlanningBoardOutbox(true, gate, false, 60_000));
  act(() => view.result.current.setSite('s'));
  await waitFor(() => expect(view.result.current.devicePartition).toBe('d'));
  const { refused } = vi.mocked(createPlanningBoardOutbox).mock.calls[0][1];
  const told = vi.fn(), unsubscribe = view.result.current.subscribeRefusal(told);
  refused!({} as PlanningBoardOperation, 'conflict');
  expect(told.mock.calls).toEqual([['conflict']]);
  unsubscribe();
  refused!({} as PlanningBoardOperation, { error: new Error('refused') });
  expect(told).toHaveBeenCalledTimes(1);
});

it('returns the enqueue ID and keeps recent completion replies only for the active store', async () => {
  const gate = createPlanningBoardWriteGate(() => false, () => 1, vi.fn(), () => true);
  vi.mocked(createPlanningBoardOutbox).mockReturnValue({
    read: async () => ({ bases: {}, sequence: 0, operations: [] }), close: async () => undefined, replay: vi.fn(),
    async enqueue(_, prepare) { prepare?.({ operationId: 'own', operationType: 'completion' } as PlanningBoardOperation); }
  } as ReturnType<typeof createPlanningBoardOutbox>);
  const view = renderHook(() => usePlanningBoardOutbox(true, gate, false, 60_000));
  act(() => view.result.current.setSite('s'));
  await waitFor(() => expect(view.result.current.devicePartition).toBe('d'));
  const input = { siteKey: 's' } as Parameters<typeof view.result.current.enqueue>[0];
  await act(async () => { expect(await view.result.current.enqueue(input)).toBe('own'); });
  const { saved } = vi.mocked(createPlanningBoardOutbox).mock.calls[0][1];
  type Reply = Parameters<NonNullable<typeof saved>>;
  const row = { itemId: 'i', itemRevision: 'saved' } as Reply[1]['items'][number];
  const reply = (operationId: string, operationType = 'completion', payload = {}, items = [row]) =>
    saved!({ operationId, operationType, targetIds: ['i'], payload } as unknown as Reply[0], { items } as unknown as Reply[1]);
  const box = view.result.current;
  const notify = vi.fn();
  const unsubscribe = box.subscribeCompletion(notify);
  const payload = { itemId: 'i', intent: 'complete' };
  reply('own', 'completion', payload);
  reply('own', 'completion', payload);
  reply('move', 'rank', payload);
  expect(notify).toHaveBeenCalledExactlyOnceWith(row, 'complete');
  unsubscribe();
  expect(box.savedCompletion(row, 'own')).toBe(row);
  expect(box.savedCompletion(row, 'move')).toBeUndefined();
  for (let i = 0; i < 10; i++) reply(String(i));
  expect(box.savedCompletion(row, 'own')).toBeUndefined();
  expect(box.savedCompletion(row, '9')).toBe(row);
  // Completing a sibling moves the version both pieces share; a version this terminal did not make stays as it is.
  const a = (pieceSetVersion: number) => ({ ...row, kind: 'piece', parentItemId: 'parent', itemRevision: 'a' + pieceSetVersion, pieceSetVersion }) as typeof row;
  for (const before of [1, 2, 4]) reply('piece-' + before, 'piece/completion', { parentItemId: 'parent', expectedPieceSetVersion: before }, [a(before + 1)]);
  expect(box.savedCompletion(a(1), 'piece-1')).toMatchObject({ itemRevision: 'a3', pieceSetVersion: 3 });
  expect(box.savedCompletion(a(2))).toMatchObject({ itemRevision: 'a3', pieceSetVersion: 3 });
  expect(box.savedCompletion({ ...a(2), parentItemId: 'other' })).toMatchObject({ pieceSetVersion: 2 });
  expect(view.result.current).toBe(box);
  act(() => view.result.current.setSite('other'));
  reply('old');
  expect(box.savedCompletion(row, '9')).toBeUndefined();
  expect(box.savedCompletion(row, 'old')).toBeUndefined();
  view.unmount();
});

it('allows retry after a precondition error and stops accepting writes on quota failure', async () => {
  const gate = createPlanningBoardWriteGate(() => false, () => 1, vi.fn(), () => true);
  const enqueue = vi.fn().mockRejectedValueOnce(new PlanningBoardOutboxPreconditionError())
    .mockResolvedValueOnce(undefined).mockRejectedValueOnce(new DOMException('full', 'QuotaExceededError'));
  vi.mocked(createPlanningBoardOutbox).mockReturnValue({
    read: async () => ({ bases: {}, sequence: 0, operations: [] }), close: async () => undefined, enqueue, replay: vi.fn()
  });
  const view = renderHook(() => usePlanningBoardOutbox(true, gate, false, 60_000));
  act(() => view.result.current.setSite('s'));
  await waitFor(() => expect(view.result.current.devicePartition).toBe('d'));
  const input = { siteKey: 's' } as Parameters<typeof view.result.current.enqueue>[0];
  await act(async () => { await expect(view.result.current.enqueue(input)).rejects.toBeInstanceOf(PlanningBoardOutboxPreconditionError); });
  expect(view.result.current.failed).toBe(false);
  await view.result.current.enqueue(input);
  await act(async () => { await expect(view.result.current.enqueue(input)).rejects.toMatchObject({ name: 'QuotaExceededError' }); });
  expect(view.result.current.failed).toBe(true);
  await expect(view.result.current.enqueue(input)).rejects.toThrow('端末に保存できません');
  expect(enqueue).toHaveBeenCalledTimes(3);
  view.unmount();
});

it('reports a write as saving until the terminal has stored it', async () => {
  const gate = createPlanningBoardWriteGate(() => false, () => 1, vi.fn(), () => true);
  let stored!: () => void;
  const enqueue = vi.fn(() => new Promise<void>(resolve => { stored = resolve; }));
  vi.mocked(createPlanningBoardOutbox).mockReturnValue({
    read: async () => ({ bases: {}, sequence: 0, operations: [] }), close: async () => undefined, enqueue, replay: vi.fn()
  });
  const view = renderHook(() => usePlanningBoardOutbox(true, gate, false, 60_000));
  act(() => view.result.current.setSite('s'));
  await waitFor(() => expect(view.result.current.devicePartition).toBe('d'));
  expect(view.result.current.saving).toBe(false);
  act(() => { void view.result.current.enqueue({ siteKey: 's' } as Parameters<typeof view.result.current.enqueue>[0]); });
  expect(view.result.current.saving).toBe(true);
  await act(async () => stored());
  expect(view.result.current.saving).toBe(false);
  view.unmount();
});

it.each([['readable offline', false], ['replayed online', true]])('accepts writes again by itself once the stored record is %s', async (_, online) => {
  const gate = createPlanningBoardWriteGate(() => online, () => 1, vi.fn(), () => true);
  const enqueue = vi.fn().mockRejectedValueOnce(new DOMException('damaged', 'UnknownError')).mockResolvedValue(undefined);
  vi.mocked(createPlanningBoardOutbox).mockReturnValue({
    read: async () => ({ bases: {}, sequence: 0, operations: [] }), close: async () => undefined, enqueue, replay: vi.fn(async () => undefined)
  });
  const view = renderHook(() => usePlanningBoardOutbox(true, gate, online, 50));
  act(() => view.result.current.setSite('s'));
  await waitFor(() => expect(view.result.current.devicePartition).toBe('d'));
  const input = { siteKey: 's' } as Parameters<typeof view.result.current.enqueue>[0];
  await act(async () => { await expect(view.result.current.enqueue(input)).rejects.toMatchObject({ name: 'UnknownError' }); });
  await waitFor(() => expect(view.result.current.failed).toBe(false));
  await view.result.current.enqueue(input);
  expect(enqueue).toHaveBeenCalledTimes(2);
  view.unmount();
});

it('reads again by itself when the first read fails', async () => {
  const gate = createPlanningBoardWriteGate(() => false, () => 1, vi.fn(), () => true);
  let broken = true;
  const read = async () => {
    if (broken) throw new DOMException('cannot open', 'UnknownError');
    return { bases: {}, sequence: 0, operations: [] };
  };
  vi.mocked(createPlanningBoardOutbox).mockReturnValue({ read, close: async () => undefined, enqueue: vi.fn(), replay: vi.fn() });
  const view = renderHook(() => usePlanningBoardOutbox(true, gate, false, 50));
  act(() => view.result.current.setSite('s'));
  await waitFor(() => expect(view.result.current.failed).toBe(true));
  broken = false;
  await waitFor(() => expect(view.result.current.devicePartition).toBe('d'));
  expect(view.result.current.failed).toBe(false);
  expect(createPlanningBoardOutbox).toHaveBeenCalledOnce();
  view.unmount();
});

it('reports why the terminal cannot store edits once while the same failure lasts', async () => {
  const gate = createPlanningBoardWriteGate(() => true, () => 1, vi.fn(), () => true);
  const closing = () => new DOMException('The database connection is closing.', 'InvalidStateError');
  const replay = vi.fn(async () => { throw closing(); });
  vi.mocked(createPlanningBoardOutbox).mockReturnValue({
    read: async () => ({ bases: {}, sequence: 0, operations: [] }), close: async () => undefined, enqueue: vi.fn(), replay
  });
  const view = renderHook(() => usePlanningBoardOutbox(true, gate, true, 60_000));
  act(() => view.result.current.setSite('s'));
  await waitFor(() => expect(view.result.current.failed).toBe(true));
  const again = () => act(() => view.result.current.replay());
  await again();
  expect(reportKioskException).toHaveBeenCalledExactlyOnceWith('window_error',
    new Error('Planning board outbox unavailable: InvalidStateError: The database connection is closing.'));
  replay.mockResolvedValueOnce(undefined as never);
  await again();
  expect(view.result.current.failed).toBe(false);
  await again();
  expect(reportKioskException).toHaveBeenCalledTimes(2);
  view.unmount();
});

it('reports a write that keeps failing once, although replays succeed in between', async () => {
  const gate = createPlanningBoardWriteGate(() => true, () => 1, vi.fn(), () => true);
  const enqueue = vi.fn(async () => { throw new DOMException('full', 'QuotaExceededError'); });
  vi.mocked(createPlanningBoardOutbox).mockReturnValue({
    read: async () => ({ bases: {}, sequence: 0, operations: [] }), close: async () => undefined, enqueue, replay: vi.fn(async () => undefined)
  });
  const view = renderHook(() => usePlanningBoardOutbox(true, gate, true, 60_000));
  act(() => view.result.current.setSite('s'));
  await waitFor(() => expect(view.result.current.devicePartition).toBe('d'));
  const write = () => act(() => view.result.current.enqueue({ siteKey: 's' } as never).then(() => undefined, () => undefined));
  const replay = () => act(() => view.result.current.replay());
  await write();
  await replay();
  expect(view.result.current.failed).toBe(false);
  await write();
  expect(reportKioskException).toHaveBeenCalledOnce();
  await replay();
  enqueue.mockResolvedValueOnce(undefined as never);
  await write();
  await write();
  expect(reportKioskException).toHaveBeenCalledTimes(2);
  view.unmount();
});

it('restores only a missing board from a complete matching query', () => {
  const scope = { devicePartition: 'd', siteKey: 's', plant: 'sendai', scheduleSource: 'both', category: 'grinding' } as const;
  const key = scopeKey(scope);
  const query = { view: 'resource', completionFilter: 'all', dueSource: 'excel' };
  const board = { siteKey: 's', view: query.view, items: [] } as unknown as NonNullable<Parameters<typeof useProjectedBoard>[1]>;
  const restoreBase = vi.fn().mockResolvedValue(undefined);
  const outbox = { ...scope, restoreBase, operations: [{ ...scope, operationType: 'rank', payload: { itemId: 'a' } }] };
  type Props = { saved?: boolean; cursor?: string; filter?: Partial<typeof query> };
  const view = renderHook(({ saved, cursor, filter }: Props) =>
    useProjectedBoard({ ...outbox, bases: saved ? { [key]: board } : {}, baseQueries: { [key]: { ...query, ...filter } } } as unknown as ReturnType<typeof usePlanningBoardOutbox>,
      { ...board, nextCursor: cursor ?? null }, true, { ...scope, ...query }, vi.fn()), { initialProps: { cursor: 'next' } as Props });
  for (const filter of [{ view: 'other' }, { completionFilter: 'completed' }, { dueSource: 'scaw' }]) view.rerender({ filter });
  view.rerender({ saved: true });
  expect(restoreBase).not.toHaveBeenCalled();
  view.rerender({});
  expect(restoreBase).toHaveBeenCalledExactlyOnceWith(key, { ...board, nextCursor: null });
  view.unmount();
});

it('projects pending changes onto the current board when either query condition changes', () => {
  const scope = { devicePartition: 'd', siteKey: 's', plant: 'sendai', scheduleSource: 'both', category: 'grinding' } as const;
  const key = scopeKey(scope);
  const query = { view: 'resource', completionFilter: 'all', dueSource: 'excel' };
  const board = { siteKey: 's', view: query.view, items: [{ itemId: 'a' }] } as unknown as NonNullable<Parameters<typeof useProjectedBoard>[1]>;
  const saved = { ...board, items: [] };
  const outbox = { devicePartition: 'd', bases: { [key]: saved }, baseQueries: { [key]: query },
    operations: [{ ...scope, operationType: 'rank', payload: { itemId: 'a', alternateRank: 2 } }] } as unknown as ReturnType<typeof usePlanningBoardOutbox>;
  const view = renderHook(q => useProjectedBoard(outbox, board, true, { ...scope, ...q }, vi.fn()), { initialProps: query });
  expect(view.result.current.localBase?.board).toBe(saved);
  for (const patch of [{ completionFilter: 'completed' }, { dueSource: 'scaw' }]) {
    view.rerender({ ...query, ...patch });
    expect(view.result.current.localBase?.board).toBe(board);
    expect(view.result.current.projected?.items[0].alternateRank).toBe(2);
  }
  view.unmount();
});

it.each(['read', 'replay'])('ignores a late %s failure after changing stores', async method => {
  const gate = createPlanningBoardWriteGate(() => method === 'replay', () => 1, vi.fn(), () => true);
  let reject!: (error: Error) => void;
  const pending = new Promise<never>((_, fail) => { reject = fail; });
  const read = async () => ({ bases: {}, sequence: 0, operations: [] });
  const store = { read, enqueue: vi.fn(), replay: async () => undefined, close: async () => undefined };
  const poll = vi.fn(read).mockImplementationOnce(read).mockImplementation(() => pending);
  const replay = vi.fn(() => pending);
  vi.mocked(createPlanningBoardOutbox).mockReturnValueOnce({ ...store, read: poll, replay }).mockReturnValue(store);
  const view = renderHook(() => usePlanningBoardOutbox(true, gate, true, 10));
  act(() => view.result.current.setSite('s'));
  await waitFor(() => expect(method === 'read' ? poll.mock.calls.length > 1 : replay.mock.calls.length > 0).toBe(true));
  act(() => view.result.current.setSite('other'));
  await waitFor(() => expect(createPlanningBoardOutbox).toHaveBeenCalledTimes(2));
  await act(async () => { reject(new Error('closed')); });
  expect(view.result.current.failed).toBe(false);
  view.unmount();
});

it('carries stale-board freshness across periodic reloads only within the same query', async () => {
  const scope = { devicePartition: 'd', siteKey: 's', plant: 'sendai', scheduleSource: 'both', category: 'cutting' } as const;
  const key = scopeKey(scope);
  const markBoardFresh = vi.fn(async () => undefined);
  const refresh = vi.fn(async () => true);
  const makeBoard = (snapshotId: string, view = 'resource') =>
    ({ siteKey: 's', view, snapshotId, items: [] }) as unknown as NonNullable<Parameters<typeof useProjectedBoard>[1]>;
  const outbox = {
    devicePartition: 'd', bases: {}, baseQueries: {}, operations: [],
    staleBoardParts: { s: { F: 2 } }, freshBoardSnapshots: {}, markBoardFresh
  } as unknown as ReturnType<typeof usePlanningBoardOutbox>;
  const view = renderHook(
    ({ board, completionFilter }: { board: NonNullable<Parameters<typeof useProjectedBoard>[1]>; completionFilter: string }) =>
      useProjectedBoard(outbox, board, true, { ...scope, completionFilter, dueSource: 'excel' }, refresh),
    { initialProps: { board: makeBoard('before'), completionFilter: 'incomplete' } }
  );
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  // Fresh snapshot arrives for the same query -> marks fresh without an extra refresh.
  view.rerender({ board: makeBoard('after-1'), completionFilter: 'incomplete' });
  await waitFor(() => expect(markBoardFresh).toHaveBeenCalledWith(key, 'after-1', 2));
  expect(refresh).toHaveBeenCalledTimes(1);
  // Subsequent periodic reload on the same query -> carries freshness with zero extra GETs.
  view.rerender({ board: makeBoard('after-2'), completionFilter: 'incomplete' });
  await waitFor(() => expect(markBoardFresh).toHaveBeenCalledWith(key, 'after-2', 2));
  expect(refresh).toHaveBeenCalledTimes(1);
  // Switching filter within the same scope to a cached older snapshot must require refresh and must NOT mark it fresh.
  view.rerender({ board: makeBoard('cached-old'), completionFilter: 'completed' });
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  expect(markBoardFresh).not.toHaveBeenCalledWith(key, 'cached-old', 2);
  view.unmount();
});

it('does not open the device settings outbox on non-local terminals', async () => {
  const gate = createPlanningBoardWriteGate(() => true, () => 1, vi.fn(), () => false);
  const view = renderHook(() => usePlanningBoardOutbox(false, gate, true, 60_000));
  act(() => view.result.current.setSite('s'));
  expect(createPlanningBoardOutbox).not.toHaveBeenCalled();
  expect(view.result.current.saveCapacity).toBeUndefined();
  expect(view.result.current.saveGroups).toBeUndefined();
  view.unmount();
});

it.each(['seiban-checks', 'seiban-order', 'due-scope'] as const)('previews two %s edits and rolls back failed saves', async operationType => {
  type Input = Parameters<ReturnType<typeof usePlanningBoardOutbox>['enqueue']>[0];
  const base = { devicePartition: 'd', siteKey: 's', plant: 'sendai', scheduleSource: 'both', category: 'cutting',
    board: { siteKey: 's', registeredFseibans: ['A', 'B', 'C'], uncheckedFseibans: [],
      items: [{ itemId: 'a', sourceRowId: 'row', fseiban: 'A', effectiveDueDate: null }] } } as unknown as Parameters<typeof project>[0];
  const edit = (second: boolean): Input => {
    const common = { ...base, targetIds: ['row'] };
    const process = 'cutting', sourceRevision = 'v';
    if (operationType === 'seiban-checks') return { ...common, operationType, payload: { process, sourceRevision,
      expectedUncheckedFseibans: second ? ['A'] : [], uncheckedFseibans: second ? [] : ['A'] } };
    if (operationType === 'seiban-order') return { ...common, operationType, payload: { process, sourceRevision,
      expectedSeibanOrder: second ? ['B', 'A', 'C'] : ['A', 'B', 'C'], movedIds: ['A'],
      fseibans: second ? ['B', 'C', 'A'] : ['B', 'A', 'C'] } };
    return { ...common, operationType, payload: { fseiban: 'A', sourceGenerationToken: 'g', scopeRevision: 'v',
      scope: { kind: 'seiban' }, dueDate: second ? '2027-01-02' : '2027-01-01' } };
  };
  for (const failAt of [0, 1, 2]) {
    const gate = createPlanningBoardWriteGate(() => false, () => 1, vi.fn(), () => true);
    const finish: (() => void)[] = [], saved: PlanningBoardOperation[] = [];
    vi.mocked(createPlanningBoardOutbox).mockImplementation((_, options) => ({
      read: async () => ({ bases: {}, operations: [], sequence: 0 }), close: async () => undefined, replay: vi.fn(),
      async enqueue(input, prepare) {
        const sequence = finish.length + 1;
        const op = { ...input, operationId: String(sequence), sequence, expected: { items: [] } } as unknown as PlanningBoardOperation;
        const earlier = prepare?.(op);
        const stored = new Promise<void>(resolve => finish.push(resolve));
        await earlier;
        await stored;
        if (sequence === failAt) throw new PlanningBoardOutboxPreconditionError();
        saved.push(op);
        options.changed({ bases: {}, operations: saved.slice(), sequence });
      }
    } as ReturnType<typeof createPlanningBoardOutbox>));
    const view = renderHook(() => usePlanningBoardOutbox(true, gate, false, 60000));
    act(() => view.result.current.setSite('s'));
    await waitFor(() => expect(view.result.current.devicePartition).toBe('d'));
    const display = () => {
      const box = view.result.current;
      const board = project(base, [...box.operations, ...box.previews]);
      if (operationType === 'seiban-checks') return board.uncheckedFseibans;
      if (operationType === 'seiban-order') return board.registeredFseibans;
      return board.items[0]!.effectiveDueDate;
    };
    const expected = operationType === 'seiban-checks' ? [[], ['A'], []] : operationType === 'seiban-order'
      ? [['A', 'B', 'C'], ['B', 'A', 'C'], ['B', 'C', 'A']] : [null, '2027-01-01', '2027-01-02'];
    const writes: Promise<string>[] = [];
    for (const second of [false, true]) {
      act(() => { writes.push(view.result.current.enqueue(edit(second))); });
      expect(display()).toEqual(expected[writes.length]);
      expect(view.result.current.movesSaved()).toBeUndefined();
    }
    expect(saved).toHaveLength(0);
    await act(async () => {
      finish.forEach(resolve => resolve());
      await Promise.allSettled(writes);
    });
    expect(view.result.current.previews).toEqual([]);
    expect(saved).toHaveLength(failAt ? failAt - 1 : 2);
    expect(display()).toEqual(expected[saved.length]);
    view.unmount();
  }
});
