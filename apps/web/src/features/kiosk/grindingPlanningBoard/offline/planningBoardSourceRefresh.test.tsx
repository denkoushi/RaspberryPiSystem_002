import { gunzipSync } from 'node:zlib';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { api } from '../../../../api/http';
import { productionScheduleQueryKeys } from '../../../../api/queryKeys/productionSchedule';
import { usePlanningBoardGantt } from '../gantt/usePlanningBoardGantt';

import { changesFixture } from './planningBoardChangesFixture';
import { DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG } from './planningBoardOfflineConfig';
import * as context from './planningBoardOfflineContext';
import { PlanningBoardDeployConfirmed, usePlanningBoardOffline } from './planningBoardOfflineContext';
import { PlanningBoardOfflineProvider } from './PlanningBoardOfflineProvider';
import { useOfflineBoard, useOfflineChips, useOfflineLoad, usePlanningBoardPageChips } from './planningBoardOfflineQueries';
import { setPlanningBoardRefreshPhaseForTest } from './planningBoardRefreshPhase';

import type { GrindingPlanningBoardItem, GrindingPlanningBoardResponse, GrindingPlanningBoardResourceMinutesSourceRequest } from '@raspi-system/shared-types';
import type { ReactNode } from 'react';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), save: vi.fn() }));
vi.mock('../../../../api/client', async (original) => ({
  ...await original<typeof import('../../../../api/client')>(),
  api: { get: mocks.get, post: async (path: string, body: object, config: unknown) => {
    if (!path.endsWith('/changes')) return mocks.post(path, body, config);
    const reply = await mocks.get(path, config);
    return { ...reply, data: changesFixture(reply.data, body) };
  } }, getResolvedClientKey: () => 'test-terminal',
  updateKioskGrindingPlanningBoardResourceMinutesSource: mocks.save
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function item(id: string, source: 'original' | 'own'): GrindingPlanningBoardItem {
  return {
    itemId: id, kind: 'row', itemRevision: 'unchanged-row', version: 1, sourceRowId: id,
    fseiban: '26-1', fhincd: id, fhinmei: id, machineName: null, productNo: '1', processOrder: '10',
    originalResourceCd: id === 'b' ? '022' : '021', effectiveResourceCd: null,
    originalDueDate: '2026-11-12', effectiveDueDate: null, originalRank: null, alternateRank: null,
    plannedQuantity: 1, originalRequiredMinutes: 60, ownRequiredMinutes: 120,
    requiredMinutesSource: source, requiredMinutes: source === 'own' ? 120 : 60,
    requiredMinutesKnown: true, isCompleted: false, lslhSurface: false,
    progress: { completed: 0, total: 1, quantityKnown: true }
  };
}
function page(source: 'original' | 'own', snapshotId: string, cursor: number): GrindingPlanningBoardResponse {
  return {
    siteKey: 'test', category: 'cutting', view: 'resource', sourceRevision: 'unchanged-board-revision', boardVersion: 1,
    registeredFseibans: ['26-1'], seibanOrder: ['26-1'], resources: ['021', '022'],
    items: [item(cursor === 0 ? 'a' : cursor === 160 ? 'b' : 'c', source)], load: [],
    unknownRequiredMinutesCount: 0, seibanProgress: {}, snapshotId,
    nextCursor: cursor === 0 ? '160' : cursor === 160 ? '800' : null
  };
}
const fullBoard = (source: 'original' | 'own') => ({
  ...page(source, 'snapshot', 800), items: ['a', 'b', 'c'].map(id => item(id, source))
});
const config = { ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true };
const params = { category: 'cutting', view: 'resource', scheduleSource: 'dCompany', includePieces: true } as const;
async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
}
// The first read looks at the saved copy; a real digest would finish on another thread, whenever that gets its turn.
beforeEach(() => { setPlanningBoardRefreshPhaseForTest(0); vi.useFakeTimers(); vi.stubGlobal('CompressionStream', undefined); vi.clearAllMocks(); window.localStorage.clear();
  vi.spyOn(crypto.subtle, 'digest').mockResolvedValue(new ArrayBuffer(32)); });
afterEach(() => { setPlanningBoardRefreshPhaseForTest(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// Real provider, offline reads, Gantt source-change callback and scoped mutation.
// Only the HTTP boundary is mocked; completion order is controlled explicitly.
it.each([
  ['own', 'original', 0], ['original', 'own', 0],
  ['own', 'original', 1], ['own', 'original', 2]
] as const)('refreshes once after both saves with a changed settings Date: %s -> %s, failing save=%s', async (from, to, failingSave) => {
  let switching = false;
  let own = from === 'own' ? ['021', '022'] : [];
  const initialDate = 'Wed, 11 Nov 2026 06:25:41 GMT';
  const nextDate = 'Wed, 11 Nov 2026 06:25:42 GMT';
  const firstPages: Array<ReturnType<typeof deferred<unknown>>> = [];
  const loads: Array<ReturnType<typeof deferred<unknown>>> = [];
  const calls: Array<{ path: string; signal?: AbortSignal }> = [];
  const reply = (data: unknown, date = switching ? nextDate : initialDate) => ({ status: 200, headers: { date }, data });
  mocks.get.mockImplementation((path: string, options: { signal?: AbortSignal }) => {
    calls.push({ path, signal: options.signal });
    if (path.endsWith('/resource-capacity')) return Promise.resolve(reply({ dailyHoursByResource: {}, runsThroughBreaksResources: [] }));
    if (path.endsWith('/resource-minutes')) return Promise.resolve(reply({ ownSourceResourceCds: [...own], values: [] }));
    if (path.endsWith('/load')) {
      if (!switching) return Promise.resolve(reply({ load: [] }));
      const load = deferred<unknown>(); loads.push(load); return load.promise;
    }
    if (switching) {
      const first = deferred<unknown>(); firstPages.push(first); return first.promise;
    }
    return Promise.resolve(reply(fullBoard(from)));
  });
  mocks.save.mockImplementation(async ({ resourceCd, source }: GrindingPlanningBoardResourceMinutesSourceRequest) => {
    expect(firstPages).toHaveLength(0);
    expect(loads).toHaveLength(0);
    if (failingSave === mocks.save.mock.calls.length) throw new Error('save failed');
    own = [...own.filter((cd) => cd !== resourceCd), ...(source === 'own' ? [resourceCd] : [])];
    return { ownSourceResourceCds: [...own], values: [] };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}><PlanningBoardOfflineProvider config={config}>{children}</PlanningBoardOfflineProvider></QueryClientProvider>;
  }
  const hook = renderHook(() => {
    const board = useOfflineBoard(params);
    useOfflineLoad('cutting', 'dCompany');
    const gantt = usePlanningBoardGantt({ enabled: true, preferenceScope: 'source-refresh', items: board.data?.items ?? [],
      resources: ['021', '022'], seibanOrder: ['26-1'], view: 'resource', allocation: 'alternate',
      today: '2026-11-11', category: 'cutting' });
    return { board, gantt, offline: usePlanningBoardOffline() };
  }, { wrapper: Wrapper });
  await flush();
  expect(hook.result.current.offline.snapshot.phase).toBe('online');
  expect(hook.result.current.board.data?.items[0].requiredMinutesSource).toBe(from);
  const generation = hook.result.current.offline.gate.generation();
  const before = hook.result.current.offline;
  const barMinutes = () => hook.result.current.gantt.layout.groups.flatMap((group) => group.rows.flatMap((row) => row.bars.map((bar) =>
    Math.round((bar.segments ?? []).reduce((sum, segment) => sum + segment.end - segment.start, 0) * 1440))));
  expect(barMinutes()).toEqual([from === 'own' ? 120 : 60, from === 'own' ? 120 : 60, from === 'own' ? 120 : 60]);
  calls.length = 0;
  switching = true;
  act(() => {
    hook.result.current.gantt.changeMinutesSource([{ resourceCd: '021', source: to }, { resourceCd: '022', source: to }]);
  });
  await flush();
  if (failingSave) {
    expect(mocks.save).toHaveBeenCalledTimes(failingSave);
    expect(firstPages).toHaveLength(0);
    expect(loads).toHaveLength(0);
    expect(calls).toHaveLength(0);
    expect(hook.result.current.gantt.minutesError).toBe(true);
    hook.unmount(); client.clear();
    return;
  }
  expect(mocks.save.mock.calls.map(([payload]) => payload)).toEqual([
    { resourceCd: '021', source: to }, { resourceCd: '022', source: to }
  ]);
  expect(firstPages).toHaveLength(1);
  expect(loads).toHaveLength(1);
  expect(calls.filter(({ path }) => path.endsWith('/resource-minutes'))).toHaveLength(1);
  expect(invalidate.mock.calls.filter(([filter]) => filter?.queryKey === productionScheduleQueryKeys.grindingPlanningBoardAll)).toHaveLength(2);
  // In this mode the board is local hook state, absent from the query cache.
  expect(client.getQueryCache().findAll({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardAll })).toHaveLength(0);
  expect(hook.result.current.offline.displayedAt).toBe(Date.parse(nextDate));
  for (const key of ['registerRead', 'reportRead', 'publishRead', 'refreshRead', 'subscribeFreeze'] as const) {
    expect(hook.result.current.offline[key]).toBe(before[key]);
  }
  await act(async () => {
    firstPages.forEach(first => first.resolve(reply(fullBoard(to))));
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
  expect(calls.filter(({ path }) => path.endsWith('/changes'))).toHaveLength(1);
  expect(calls.every(({ signal }) => !signal?.aborted)).toBe(true);
  expect(hook.result.current.offline.gate.generation()).toBe(generation);
  expect(hook.result.current.offline.snapshot.phase).toBe('online');
  const immediatelyAfter = hook.result.current.board.data;
  const immediateBarMinutes = barMinutes();
  await act(async () => { loads.forEach((load) => load.resolve(reply({ load: [] }))); });
  expect(hook.result.current.board.data).toBe(immediatelyAfter);
  expect({ sources: immediatelyAfter?.items.map(({ requiredMinutesSource }) => requiredMinutesSource), barMinutes: immediateBarMinutes })
    .toEqual({ sources: [to, to, to], barMinutes: [to === 'own' ? 120 : 60, to === 'own' ? 120 : 60, to === 'own' ? 120 : 60] });
  hook.unmount(); client.clear();
});

it.each([false, true])('publishes board and load before chips and keeps chips through recovery (local=%s)', async localOperationEnabled => {
  const settings = { ...config, localOperationEnabled };
  const reply = (data: unknown) => ({ status: 200, headers: { date: new Date().toUTCString() }, data });
  let lost = false;
  mocks.get.mockImplementation(async (path: string) => {
    if (lost) throw new Error('offline');
    if (path.endsWith('/resource-capacity')) return reply({ dailyHoursByResource: {}, runsThroughBreaksResources: [] });
    return reply(path.endsWith('/load') ? { load: ['021'] } : page('original', 'snapshot', 800));
  });
  const pending: ReturnType<typeof deferred<unknown>>[] = [];
  mocks.post.mockImplementation(() => {
    const request = deferred<unknown>();
    pending.push(request);
    return request.promise;
  });
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>
    <PlanningBoardOfflineProvider config={settings}>{children}</PlanningBoardOfflineProvider>
  </QueryClientProvider>;
  const hook = renderHook(({ plant }: { plant?: 'sendai' }) => {
    const board = useOfflineBoard({ ...params, plant });
    const load = useOfflineLoad('cutting', 'dCompany', plant);
    const chips = useOfflineChips(board.data?.items ?? [], 'dCompany', plant);
    return { board, load, chips, offline: usePlanningBoardOffline() };
  }, { wrapper, initialProps: {} });
  await flush();
  const current = () => hook.result.current;
  expect(pending).toHaveLength(1);
  expect(current().board.data?.items[0]?.itemId).toBe('c');
  expect(current().load.data?.load).toEqual(['021']);
  expect(current().chips.data).toBeUndefined();
  expect(current().offline.snapshot.phase).toBe('online');
  await expect(current().offline.gate.run(async () => 'written')).resolves.toBe('written');
  const finish = async (index: number, resourceCd: string) => {
    pending[index]!.resolve(reply({ chipsByPartKey: { c: [{ resourceCd }] } }));
    await flush();
  };
  await finish(0, '021');
  lost = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  expect(current().offline.snapshot.phase).toBe('offline');
  lost = false;
  for (let i = 0; i < 2; i++) {
    window.dispatchEvent(new Event('online'));
    await flush();
  }
  expect(current().offline.snapshot.phase).toBe('online');
  expect(pending).toHaveLength(2);
  expect(current().chips.data?.chipsByPartKey.c?.[0]?.resourceCd).toBe('021');
  await finish(1, '022');
  expect(current().chips.data?.chipsByPartKey.c?.[0]?.resourceCd).toBe('022');
  let stale!: Promise<{ isError: boolean }>;
  act(() => { stale = current().chips.refetch(); });
  await flush();
  expect(pending).toHaveLength(3);
  hook.rerender({ plant: 'sendai' });
  await flush();
  await finish(2, 'old');
  expect((await stale).isError).toBe(true);
  expect(current().chips.data).toBeUndefined();
  pending[3]!.resolve({ status: 500 });
  await flush();
  expect(current().board.data?.items).toHaveLength(1);
  expect(current().offline.gate.canWrite()).toBe(true);
  expect(pending).toHaveLength(4);
  hook.unmount();
  client.clear();
});

it.each([false, true])('reads before deploy confirmation, retries and isolates sources (local=%s)', async localOperationEnabled => {
  let confirmed = false;
  const reply = (data: unknown) => ({ status: 200, headers: { date: new Date().toUTCString() }, data });
  mocks.get.mockImplementation(async (path: string) => reply(path.endsWith('/resource-capacity')
    ? { dailyHoursByResource: {}, runsThroughBreaksResources: [] } : page('original', 'snapshot', 800)));
  const data = { chipsByPartKey: { c: [] } };
  const first = deferred<unknown>();
  mocks.post.mockReturnValueOnce(first.promise).mockRejectedValue(new Error('failed'));
  const settings = { ...config, localOperationEnabled };
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>
    <PlanningBoardDeployConfirmed.Provider value={confirmed}>
      <PlanningBoardOfflineProvider config={settings}>{children}</PlanningBoardOfflineProvider>
    </PlanningBoardDeployConfirmed.Provider>
  </QueryClientProvider>;
  const hook = renderHook(({ source }: { source: 'general' | 'dCompany' }) => {
    const board = useOfflineBoard(params);
    return { gate: usePlanningBoardOffline().gate, chips: useOfflineChips(board.data?.items ?? [], source) };
  }, { wrapper, initialProps: { source: 'dCompany' } });
  await flush();
  expect(hook.result.current.gate.canWrite()).toBe(false);
  expect(mocks.post).toHaveBeenCalledTimes(1);
  first.resolve(reply(data));
  await flush();
  expect(hook.result.current.chips.data).toEqual(data);
  confirmed = true;
  hook.rerender({ source: 'dCompany' });
  expect(hook.result.current.gate.canWrite()).toBe(true);
  await act(async () => { await hook.result.current.chips.refetch(); });
  expect(mocks.post).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(11000); });
  expect(mocks.post).toHaveBeenCalledTimes(5);
  expect(hook.result.current.chips).toMatchObject({ data, isError: false });
  hook.rerender({ source: 'general' });
  expect(hook.result.current.chips.data).toBeUndefined();
  await flush();
  expect(hook.result.current.chips.data).toBeUndefined();
  hook.unmount();
  await vi.advanceTimersByTimeAsync(2000);
  expect(mocks.post).toHaveBeenCalledTimes(6);
  client.clear();
});

it('gzips a large chip request on a local terminal and drops one whose source changed while packing', async () => {
  vi.unstubAllGlobals();
  const board = { ...page('original', 'snapshot', 800), items: [{ ...item('c', 'own'), fhincd: 'P'.repeat(5000) }] };
  const reply = (data: unknown) => ({ status: 200, headers: { date: new Date().toUTCString() }, data });
  mocks.get.mockImplementation(async (path: string) => reply(path.endsWith('/resource-capacity')
    ? { dailyHoursByResource: {}, runsThroughBreaksResources: [] } : board));
  const data = { chipsByPartKey: { c: [] } };
  mocks.post.mockImplementation(async () => reply(data));
  const client = new QueryClient();
  const settings = { ...config, localOperationEnabled: true };
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>
    <PlanningBoardOfflineProvider config={settings}>{children}</PlanningBoardOfflineProvider>
  </QueryClientProvider>;
  let packing!: () => void;
  const started = new Promise<void>(resolve => { packing = resolve; });
  const Native = globalThis.CompressionStream;
  vi.stubGlobal('CompressionStream', class { constructor(format: CompressionFormat) { packing(); return new Native(format); } });
  const hook = renderHook(({ source }: { source: 'general' | 'dCompany' }) =>
    useOfflineChips(useOfflineBoard(params).data?.items ?? [], source), { wrapper, initialProps: { source: 'dCompany' } });
  await act(async () => { await started; });
  expect(mocks.post).not.toHaveBeenCalled();
  hook.rerender({ source: 'general' });
  await vi.waitFor(async () => { await flush(); expect(hook.result.current.data).toEqual(data); });
  expect(mocks.post.mock.calls.map(([, , options]) => options.params)).toEqual([{ scheduleSource: 'general' }]);
  const [, body, options] = mocks.post.mock.calls[0]!;
  expect(options.headers).toMatchObject({ 'content-type': 'application/json', 'content-encoding': 'gzip' });
  expect(JSON.parse(gunzipSync(Buffer.from(body as ArrayBuffer)).toString()).parts[0].fhincd).toBe('P'.repeat(5000));
  hook.unmount(); client.clear();
});

it.each([false, true])('restores matching parts even with a new part (local=%s)', localOperationEnabled => {
  const data = { chipsByPartKey: { c: [] } };
  const key = 'chips:' + JSON.stringify({ parts: [JSON.stringify(['26-1', '1', 'c'])], scheduleSource: 'general' });
  const restored = { auxiliary: { [key]: { data, fetchedAt: 1 } } } as unknown as import('./planningBoardSnapshotStore').BoardSnapshot;
  const original = context.usePlanningBoardOffline;
  vi.spyOn(context, 'usePlanningBoardOffline').mockImplementation(() => ({ ...original(), localOperationEnabled, restored }));
  const hook = renderHook(() => useOfflineChips([item('c', 'own'), item('new', 'own')], 'general'));
  expect(hook.result.current.data).toEqual(data);
  hook.unmount();
});

it('retains normal chips on failure and cancels remaining batches on source switch', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const data = { chipsByPartKey: { c: [] } };
  const pending = deferred<{ data: typeof data }>();
  const post = vi.spyOn(api, 'post').mockResolvedValueOnce({ data }).mockRejectedValueOnce(new Error('failed'))
    .mockReturnValue(pending.promise);
  const hook = renderHook(({ count, source }: { count: number; source: 'general' | 'both' }) =>
    usePlanningBoardPageChips(Array(count).fill({ fseiban: 's', productNo: '1', fhincd: 'c' }), source, 'sendai'),
  { wrapper, initialProps: { count: 1, source: 'general' } });
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(10); });
  await settle();
  hook.rerender({ count: 2, source: 'general' });
  await settle();
  expect(hook.result.current).toMatchObject({ data, isError: false });
  hook.rerender({ count: 3001, source: 'general' });
  await settle();
  hook.rerender({ count: 1, source: 'both' });
  expect(hook.result.current.data).toBeUndefined();
  expect(post.mock.calls[2]?.[2]?.signal?.aborted).toBe(true);
  pending.resolve({ data });
  await settle();
  expect(post).toHaveBeenCalledTimes(5);
  hook.unmount(); client.clear();
});

it.each([false, true])('keeps the same chips when the server omits an unchanged answer (local=%s)', async localOperationEnabled => {
  const board = { ...page('original', 'snapshot', 800), items: [item(`unchanged-${localOperationEnabled}`, 'own')] };
  const reply = (data: unknown) => ({ status: 200, headers: { date: new Date().toUTCString() }, data });
  mocks.get.mockImplementation(async (path: string) => reply(path.endsWith('/resource-capacity')
    ? { dailyHoursByResource: {}, runsThroughBreaksResources: [] } : board));
  const full = { chipsByPartKey: { c: [] }, version: 'v1' };
  mocks.post.mockResolvedValueOnce(reply(full)).mockResolvedValue(reply({ unchanged: true, version: 'v1' }));
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>
    <PlanningBoardOfflineProvider config={{ ...config, localOperationEnabled }}>{children}</PlanningBoardOfflineProvider>
  </QueryClientProvider>;
  const hook = renderHook(() => useOfflineChips(useOfflineBoard(params).data?.items ?? [], 'general'), { wrapper });
  await vi.waitFor(async () => { await flush(); expect(hook.result.current.data).toBeDefined(); });
  const first = hook.result.current.data;
  await act(async () => { await hook.result.current.refetch(); });
  expect(mocks.post.mock.calls.map(([, body]) => body.version)).toEqual(['', 'v1']);
  expect(hook.result.current).toMatchObject({ isError: false });
  expect(hook.result.current.data).toBe(first);
  hook.unmount(); client.clear();
});
