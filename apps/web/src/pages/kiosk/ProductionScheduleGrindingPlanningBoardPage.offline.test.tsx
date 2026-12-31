import { PLANNING_BOARD_LOCAL_OPERATION_TYPES } from '@raspi-system/shared-types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { openDB } from 'idb';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../../api/client';
import * as telemetry from '../../features/kiosk/errorTelemetry';
import * as ganttLayout from '../../features/kiosk/grindingPlanningBoard/gantt/planningBoardGanttLayout';
import * as indexedLayout from '../../features/kiosk/grindingPlanningBoard/gantt/planningBoardIndexedLayout';
import { changesFixture } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardChangesFixture';
import { DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardOfflineConfig';
import { usePlanningBoardOffline } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardOfflineContext';
import { PlanningBoardOfflineProvider } from '../../features/kiosk/grindingPlanningBoard/offline/PlanningBoardOfflineProvider';
import { setPlanningBoardRefreshPhaseForTest } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardRefreshPhase';
import { clearPlanningBoardLocalSnapshots, createPlanningBoardSnapshotStore } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardSnapshotStore';
import { mockSnapshotDb } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardSnapshotTestDb';
import { usePlanningBoardNow } from '../../features/kiosk/grindingPlanningBoard/offline/usePlanningBoardNow';
import * as offlineConfig from '../../features/kiosk/grindingPlanningBoard/offline/usePlanningBoardOfflineConfig';
import * as chipData from '../../features/kiosk/grindingPlanningBoard/planningBoardProcessChipData';
import { CATEGORY_STORAGE_KEY } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardCategory';
import * as writeQueueHook from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardWriteQueue';

import { PlanningBoardPage, ProductionScheduleGrindingPlanningBoardPage } from './ProductionScheduleGrindingPlanningBoardPage';

import type { AxiosResponse } from 'axios';

vi.mock('../../features/kiosk/grindingPlanningBoard/offline/usePlanningBoardOfflineConfig', async original => ({ ...await original<object>(), supportsBoardPlacements: () => false }));
vi.mock('idb', () => ({ openDB: vi.fn(), deleteDB: vi.fn() }));
vi.mock('../../api/hooks/self-inspection-nonconformities', () => ({ useMachineShopNonconformities: () => ({ data: undefined }) }));

const board = () => ({
  siteKey: 'site-1', category: 'grinding', view: 'resource', sourceRevision: 'revision-1', boardVersion: 1,
  registeredFseibans: ['26-1041'], uncheckedFseibans: [] as string[], seibanOrder: ['26-1041'], resources: ['305'],
  laneRevisions: { '305': 'lane-1' },
  resourceCategories: { '305': 'grinding' }, snapshotId: 'snapshot-1', nextCursor: null, seibanProgress: {},
  items: [{ itemId: 'a', kind: 'row', itemRevision: 'item-1', version: 1, sourceRowId: 'row-a',
    fseiban: '26-1041', fhincd: 'PART-A', fhinmei: '部品A', machineName: '研削機', productNo: 'P-A', processOrder: '10',
    originalResourceCd: '305', effectiveResourceCd: null, originalDueDate: '2026-11-11', effectiveDueDate: null,
    originalRank: null, alternateRank: null, orderPinned: false, specialDue: null, plannedQuantity: 5, requiredMinutes: 20,
    requiredMinutesKnown: true, lslhSurface: false, isCompleted: false, arrived: true,
    progress: { completed: 0, total: 1, quantityKnown: false } }]
});
const response = (data: unknown) => ({ data, status: 200, headers: { date: 'Tue, 10 Nov 2026 03:00:00 GMT' } }) as AxiosResponse;
let control: ReturnType<typeof usePlanningBoardOffline>;
function Inspect() { control = usePlanningBoardOffline(); return null; }
function Clock() { return <output data-testid="sampled-clock">{usePlanningBoardNow()}</output>; }
function ClockHarness() {
  const [, rerender] = useState(0);
  return <><button onClick={() => rerender(value => value + 1)}>rerender clock parent</button><Clock /></>;
}
const sampledClock = () => Number(screen.getByTestId('sampled-clock').textContent);
const advance = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

describe('planning board offline page', () => {
  let reachable: boolean;
  let current: ReturnType<typeof board>;
  let get: ReturnType<typeof vi.spyOn>;
  const boardReply = (body: object) => {
    if (!reachable) throw new Error('Offline');
    return response(changesFixture(current, body));
  };
  const probeCalls = () => get.mock.calls.filter(([url, config]) => config?.kioskTelemetry === 'background' && !String(url).endsWith('/arrival-revision'));
  beforeEach(() => {
    // Pin the page phase: a random refresh inside a clock test re-samples the second-rounded server Date.
    setPlanningBoardRefreshPhaseForTest(0);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    localStorage.clear(); reachable = true; current = board();
    mockSnapshotDb();
    const slot = document.createElement('div'); slot.id = 'planning-board-connectivity-slot'; document.body.append(slot);
    get = vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      if (!reachable) throw new Error('Offline');
      if (url === '/mobile-placement/client-capabilities') {
        return response({
          planningBoardOfflineEnabled: true,
          localOperationEnabled: true,
          planningBoardSiteKey: current.siteKey,
          planningBoardSupportedOperations: [...PLANNING_BOARD_LOCAL_OPERATION_TYPES]
        });
      }
      if (url.endsWith('/resource-capacity')) return response({ dailyHoursByResource: {}, runsThroughBreaksResources: [] });
      if (url.endsWith('/resource-minutes')) return response({ values: [], ownSourceResourceCds: [] });
      if (url.endsWith('/same-model-resource-groups')) return response({ siteKey: current.siteKey, groups: [], resources: [], settingsVersion: 0 });
      if (url.endsWith('/d-schedule-minutes')) return response({ rows: [] });
      if (url.endsWith('/resource-uptime')) return response({ endDate: null, days: 30, resources: [] });
      if (url.endsWith('/resources')) return response({ resources: ['305'], resourceNameMap: {} });
      if (url.endsWith('/load')) return response({ load: [], unknownRequiredMinutesCount: 0 });
      if (url.endsWith('/arrival-revision')) return response({ revision: '0' });
      if (url.endsWith('/grinding-planning-board')) return response({ ...current, view: config?.params.view });
      throw new Error(`Unexpected GET: ${url}`);
    });
    vi.spyOn(api, 'post').mockImplementation(async (url, body) => url.endsWith('/changes') ? boardReply(body) : response({ chipsByPartKey: {} }));
  });
  afterEach(async () => { cleanup(); setPlanningBoardRefreshPhaseForTest(); await clearPlanningBoardLocalSnapshots(); vi.unstubAllGlobals(); document.getElementById('planning-board-connectivity-slot')?.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });
  const mount = async (waitForSecondProbe = true, clock = false, localOperationEnabled = true) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={client}><PlanningBoardOfflineProvider config={{ ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true, localOperationEnabled }}><Inspect />{clock && <ClockHarness />}<PlanningBoardPage /></PlanningBoardOfflineProvider></QueryClientProvider>);
    await advance(); if (waitForSecondProbe) await advance(5000);
  };
  it('restores the frozen projection, auxiliary reads, viewport and server clock into a fresh client and replaces them on recovery', async () => {
    localStorage.setItem('kiosk-client-key', JSON.stringify('client-key-board-a'));
    current.items.push({ ...current.items[0]!, itemId: 'b', itemRevision: 'item-b', fhincd: 'PART-B', fhinmei: '部品B' });
    const chipsByPartKey = { '26-1041\0P-A\0PART-A': [{ rowId: 'chip-a', resourceCd: '305', isCompleted: false }] };
    vi.mocked(api.post).mockImplementation(async (url, body) => url.endsWith('/changes') ? boardReply(body) : response(url.endsWith('/target-times')
      ? { siteKey: current.siteKey, serverTime: Date.now(), times: {} } : { chipsByPartKey }));
    let abortPut!: () => void;
    const put = vi.spyOn(api, 'put').mockImplementation(() => new Promise((_resolve, reject) => { abortPut = () => reject(new Error('Offline')); }));
    await mount(true, true);
    const viewport = document.querySelector<HTMLElement>('[data-gantt-viewport]')!;
    viewport.scrollLeft = 123;
    fireEvent.scroll(viewport);
    fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
    await advance(500);
    expect(await control.persistence!.store.restore()).toMatchObject({ display: { scroll: { gantt: [123, 0] } } });
    fireEvent.click(within(screen.getByTestId('planning-board-item-b')).getByRole('button', { name: '完了にする' }));
    await advance();
    reachable = false;
    await advance(15000);
    const renderTime = sampledClock();
    const savedStore = createPlanningBoardSnapshotStore();
    const saved = (await savedStore.restore())!;
    abortPut();
    expect(saved.board.items).toHaveLength(2);
    expect(saved.frozenDisplay?.items.map(item => item.itemId)).toEqual(['a']);
    expect(saved.hasUnconfirmedWrites).toBe(true);
    // Recovery can fetch chips for more parts than the frozen projection shows.
    const auxiliary = { ...saved.auxiliary };
    const chipKey = Object.keys(auxiliary).find(key => key.startsWith('chips:'))!;
    const chipScope = JSON.parse(chipKey.slice(6));
    chipScope.parts.push(JSON.stringify(['26-1041', 'P-C', 'PART-C']));
    auxiliary['chips:' + JSON.stringify(chipScope)] = auxiliary[chipKey]!;
    delete auxiliary[chipKey];
    await savedStore.save({ ...saved, auxiliary });
    await advance();
    cleanup();
    put.mockClear();
    vi.mocked(api.post).mockClear();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const buildChips = vi.spyOn(chipData, 'buildPlanningBoardProcessChipsByPart');
    await mount(false, true);
    const { fseiban, fhincd, productNo } = board().items.find(item => item.itemId === 'a')!;
    expect(buildChips).toHaveBeenCalledWith([{ fseiban, fhincd, productNo }], chipsByPartKey);
    expect(screen.getByText('部品A')).toBeVisible();
    expect(screen.queryByText('部品B')).not.toBeInTheDocument();
    expect(screen.getByText('12:00 の表示')).toBeVisible();
    expect(sampledClock()).toBe(renderTime);
    expect(control.restored?.display.ganttEnabled).toBe(false);
    expect(Object.keys(control.restored!.auxiliary)).toEqual(expect.arrayContaining([
      expect.stringMatching(/^load:/), expect.stringMatching(/^chips:/), expect.stringMatching(/^resources:/)
    ]));
    expect(control.gate.canWrite()).toBe(false);
    fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '資源CD 305を変更' }));
    await advance(30000);
    expect(sampledClock()).toBe(renderTime);
    expect(put).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
    put.mockResolvedValue(response({ sourceRevision: 'revision-1', laneRevisions: { '305': 'lane-2' }, itemId: 'b', itemRevision: 'item-b2', overrideVersion: 2, isCompleted: true }));
    current = { ...board(), snapshotId: 'snapshot-2' };
    current.items[0]!.fhinmei = '更新後';
    reachable = true;
    await advance(10000); await advance(200);
    expect(control.snapshot.phase).toBe('online');
    expect(screen.getByText('更新後')).toBeVisible();
    expect(control.restored).toBeUndefined();
    const recovered = (await savedStore.restore())!;
    expect(recovered.frozenDisplay).toBeUndefined();
    expect(recovered.hasUnconfirmedWrites).toBe(false);
  });
  it('restores the Gantt scroll offset and retains per-participant HTTP dates', async () => {
    mockSnapshotDb();
    const originalGet = get.getMockImplementation()!;
    get.mockImplementation(async (url, config) => {
      const result = await originalGet(url, config);
      return url.endsWith('/load') ? { ...result, headers: { date: 'Tue, 10 Nov 2026 02:59:00 GMT' } } : result;
    });
    await mount();
    const viewport = document.querySelector<HTMLElement>('[data-gantt-viewport]')!;
    viewport.scrollLeft = 725;
    viewport.scrollTop = 42;
    fireEvent.scroll(viewport);
    await advance(200);
    cleanup();
    reachable = false;
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await mount(false);
    const restored = document.querySelector<HTMLElement>('[data-gantt-viewport]')!;
    Object.defineProperty(restored, 'clientWidth', { configurable: true, value: 3840 });
    fireEvent(window, new Event('resize'));
    expect(restored.scrollTop).toBe(42);
    expect(restored.scrollLeft).toBe(725);
    fireEvent(window, new Event('resize'));
    expect(restored.scrollLeft).toBe(725);
    const saved = control.restored!;
    expect(saved.fetchedAt).toBe(Date.parse('2026-11-10T03:00:00Z'));
    expect(Object.entries(saved.auxiliary).find(([id]) => id.startsWith('load:'))?.[1].fetchedAt).toBe(Date.parse('2026-11-10T02:59:00Z'));
  });
  it('saves and restores an unknown HTTP date and reports it once', async () => {
    const db = mockSnapshotDb();
    const report = vi.spyOn(telemetry, 'reportKioskException').mockImplementation(() => undefined);
    const original = get.getMockImplementation()!;
    get.mockImplementation(async (url, config) => ({ ...await original(url, config), headers: {} }));
    vi.mocked(api.post).mockImplementation(async (url, body) => ({
      ...url.endsWith('/changes') ? boardReply(body) : response({ chipsByPartKey: {} }), headers: {}
    }));
    await mount();
    expect(db.current().fetchedAt).toBeNull();
    expect(db.current().display.displayedAt).toBeNull();
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith('window_error', new Error('Planning board response missing HTTP Date header'));
    cleanup();
    reachable = false;
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await mount(false);
    expect(control.restored?.fetchedAt).toBeNull();
    expect(screen.getByText('--:-- の表示')).toBeVisible();
  });
  it.each([false, true])('switches only to saved offline categories (restart %s)', async restart => {
    await mount();
    const store = control.persistence!.store;
    const saved = structuredClone(store.latest()!);
    saved.scope.category = saved.board.category = 'cutting';
    saved.board.items[0]!.fhinmei = '切削部品';
    saved.display.ganttEnabled = false;
    await store.save(saved);
    reachable = false;
    await advance(15000);
    if (restart) {
      cleanup();
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      await mount(false);
    }
    vi.mocked(api.post).mockClear();
    const put = vi.spyOn(api, 'put');
    const select = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: '工程' }));
      fireEvent.click(within(screen.getByRole('group', { name: '工程' })).getByRole('button', { name }));
    };
    select('切削');
    expect(screen.getByText('切削部品')).toBeVisible();
    expect(control.gate.canWrite()).toBe(false);
    select('両方');
    expect(screen.getByText('圏外のため操作できません')).toBeVisible();
    expect(screen.getByText('切削部品')).toBeVisible();
    expect(api.post).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });
  it('keeps the shell and shows read failure without a snapshot on first offline boot', async () => {
    mockSnapshotDb();
    reachable = false;
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await mount(false);
    expect(screen.getByText('圏外')).toBeVisible();
    expect(screen.getByText('一覧を読み込めませんでした。')).toBeVisible();
    expect(control.gate.canWrite()).toBe(false);
    expect(control.restored).toBeUndefined();
  });
  it.each([true, false])('reads while capabilities are pending and restarts on a site change (same=%s)', async same => {
    localStorage.setItem('kiosk-client-key', JSON.stringify('client-key-board-a'));
    await mount();
    const saved = control.persistence!.store.latest()!;
    cleanup();
    vi.mocked(api.post).mockClear();
    const { fieldVersions } = changesFixture(current);
    if (!same) current.siteKey = 'other';
    const original = get.getMockImplementation()!;
    get.mockImplementation((url, config) => url === '/mobile-placement/client-capabilities'
      ? new Promise(() => {}) : original(url, config));
    renderHook(() => offlineConfig.usePlanningBoardOfflineConfig());
    expect(get).toHaveBeenCalledWith('/mobile-placement/client-capabilities');
    await mount();
    const requests = vi.mocked(api.post).mock.calls.filter(([url]) => url.endsWith('/changes'));
    expect(requests.map(([, body]) => body)).toEqual([
      { maxItems: 3840, chunkVersions: [JSON.stringify(saved.board.items)], fieldVersions },
      ...(same ? [] : [{ maxItems: 3840 }])
    ]);
    expect(control.restored).toBeUndefined();
    expect(control.persistence!.store.latest()!.board.siteKey).toBe(current.siteKey);
  });
  it('isolates site changes and does not show the previous client on offline boot', async () => {
    const db = mockSnapshotDb();
    localStorage.setItem('kiosk-client-key', JSON.stringify('client-key-board-a'));
    await mount();
    expect(db.current().siteKey).toBe('site-1');
    reachable = false;
    await advance(15000);
    current = board();
    current.siteKey = 'site-2';
    current.items[0]!.fhinmei = '新所属';
    reachable = true;
    await advance(10000); await advance(500);
    expect(db.current().siteKey).toBe('site-2');
    expect([...db.snapshots.values()].every(head => head.siteKey === 'site-2')).toBe(true);
    cleanup();
    reachable = false;
    localStorage.setItem('kiosk-client-key', JSON.stringify('client-key-board-b'));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await mount(false);
    expect(control.restored).toBeUndefined();
    expect(screen.getByText('一覧を読み込めませんでした。')).toBeVisible();
  });
  it.each([true, false])('does not open IndexedDB without local operation (display=%s)', async enabled => {
    mockSnapshotDb();
    vi.mocked(openDB).mockClear();
    render(<QueryClientProvider client={new QueryClient()}><PlanningBoardOfflineProvider config={{ ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled, localOperationEnabled: false }}><PlanningBoardPage /></PlanningBoardOfflineProvider></QueryClientProvider>);
    await advance(5000);
    expect(openDB).not.toHaveBeenCalled();
  });
  const advanceServerClock = () => {
    const started = performance.now();
    for (const request of [get, vi.mocked(api.post)]) {
      const original = request.getMockImplementation()!;
      request.mockImplementation(async (url: string, config?: unknown) => {
        const result = await original(url, config);
        return { ...result, headers: { ...result.headers, date: new Date(Date.parse('2026-11-10T03:00:00Z') + performance.now() - started).toUTCString() } };
      });
    }
  };
  it('keeps the online server time stable on unrelated renders and advances on the 30-second tick', async () => {
    advanceServerClock();
    await mount(false, true);
    expect(control.snapshot.phase).toBe('online');
    const initial = sampledClock();
    await advance(1000);
    fireEvent.click(screen.getByRole('button', { name: 'rerender clock parent' }));
    expect(sampledClock()).toBe(initial);
    await advance(29000);
    expect(sampledClock()).toBe(initial + 30000);
    await advance(1000);
    fireEvent.click(screen.getByRole('button', { name: 'rerender clock parent' }));
    expect(sampledClock()).toBe(initial + 30000);
  });
  it('lays the bars out once for a move, not again while it is stored and sent', async () => {
    vi.mocked(api.post).mockImplementation(async (url, body) => url.endsWith('/changes') ? boardReply(body) : response(url.endsWith('/target-times')
      ? { siteKey: current.siteKey, serverTime: Date.now(), times: {} } : { chipsByPartKey: {} }));
    advanceServerClock();
    vi.spyOn(api, 'put').mockImplementation(() => new Promise(() => undefined));
    current.resources = ['305', '306'];
    current.resourceCategories = { '305': 'grinding', '306': 'grinding' } as typeof current.resourceCategories;
    current.laneRevisions = { '305': 'lane-1', '306': 'lane-2' } as typeof current.laneRevisions;
    await mount(false, true);
    await advance(1000);
    const sampled = sampledClock();
    const build = vi.spyOn(ganttLayout, 'buildPlanningBoardGanttLayout');
    const indexed = vi.spyOn(indexedLayout, 'planningBoardIndexedLayout');
    const layouts = () => new Set(indexed.mock.results.map(result => result.value.layout)).size;
    const { outbox } = control;
    let saved!: Promise<void>;
    act(() => {
      saved = outbox!.enqueue({ devicePartition: outbox!.devicePartition!, siteKey: current.siteKey, category: 'grinding', plant: 'mishima',
        scheduleSource: 'both', board: { ...current, view: 'resource' } as never, targetIds: ['a'], operationType: 'resource-move', payload: {
          sourceRevision: current.sourceRevision, laneCategory: 'grinding', laneRevisions: { ...current.laneRevisions },
          move: { itemId: 'a', itemRevision: 'item-1', overrideVersion: 1, resourceCd: '306', expectedMountedResourceCd: null },
          items: [{ itemId: 'a', itemRevision: 'item-1', overrideVersion: 1 }]
        } });
    });
    expect(control.outbox!.previews).toHaveLength(1);
    expect(build).not.toHaveBeenCalled();
    expect(layouts()).toBe(1);
    await advance(1000);
    await act(async () => { await saved; });
    await advance(1000);
    expect(api.put).toHaveBeenCalledTimes(1);
    expect(control.outbox!.operations).toEqual([expect.objectContaining({ operationType: 'resource-move', state: 'sending' })]);
    expect(build).not.toHaveBeenCalled();
    expect(layouts()).toBe(1);
    expect(sampledClock()).toBe(sampled);
  });
  it('keeps the sampled time frozen through clock ticks and samples again on recovery', async () => {
    advanceServerClock();
    await mount(false, true);
    const initial = sampledClock();
    reachable = false;
    await advance(15000);
    expect(control.frozen).toBe(true);
    await advance(45000);
    fireEvent.click(screen.getByRole('button', { name: 'rerender clock parent' }));
    expect(sampledClock()).toBe(initial);
    reachable = true;
    await advance(10000);
    expect(control.frozen).toBe(false);
    expect(sampledClock()).toBe(control.now());
  });
  it('uses the existing local 30-second clock when offline support is disabled', async () => {
    const hook = renderHook(() => usePlanningBoardNow());
    const initial = hook.result.current;
    await advance(1000); hook.rerender();
    expect(hook.result.current).toBe(initial);
    await advance(29000);
    expect(hook.result.current).toBe(initial + 30000);
  });
  it('renders the startup board while bootstrapping when the probe is still pending', async () => {
    const originalGet = get.getMockImplementation()!;
    get.mockImplementation((url, config) => config?.kioskTelemetry === 'background'
      ? new Promise(() => undefined) : originalGet(url, config));
    await mount(false);
    expect(control.snapshot.phase).toBe('bootstrapping');
    fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
    expect(screen.getByText('部品A')).toBeVisible();
  });
  it('accepts an immediate write operation after one probe and the startup board load', async () => {
    await mount(false);
    expect(control.snapshot.phase).toBe('online');
    fireEvent.click(screen.getByRole('button', { name: '固定', exact: true }));
    expect(screen.getByRole('button', { name: '固定', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('圏外のため操作できません')).not.toBeInTheDocument();
    expect(probeCalls()).toHaveLength(1);
  });
  it.each([true, false, undefined, 'error', 'pending'] as const)('enables the production page only for an explicit true capability: %s', async (capability) => {
    const originalGet = get.getMockImplementation()!;
    get.mockImplementation((url, config) => {
      if (url === '/mobile-placement/client-capabilities') {
        if (capability === 'pending') return new Promise(() => undefined);
        if (capability === 'error') return Promise.reject(new Error('Unavailable'));
        return Promise.resolve(response({ planningBoardOfflineEnabled: capability }));
      }
      return originalGet(url, config);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={client}><ProductionScheduleGrindingPlanningBoardPage /></QueryClientProvider>);
    await advance(); await advance(5000);
    expect(screen.getByRole('button', { name: '固定', exact: true })).toBeVisible();
    reachable = false;
    await advance(15000);
    if (capability === true) expect(screen.getByText('圏外')).toBeVisible();
    else {
      expect(screen.queryByText('圏外')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '固定', exact: true }));
      expect(screen.getByRole('button', { name: '固定', exact: true })).toHaveAttribute('aria-pressed', 'true');
      expect(probeCalls()).toHaveLength(0);
    }
  });
  it('starts in the last known mode and does not remount the board when the capability answer arrives', async () => {
    const { getResolvedClientKey } = await import('../../api/client');
    localStorage.setItem(`kiosk.planning-board.offline-enabled:${getResolvedClientKey() ?? ''}`, 'true');
    const originalGet = get.getMockImplementation()!;
    get.mockImplementation((url, config) => url === '/mobile-placement/client-capabilities'
      ? Promise.reject(new Error('Unavailable')) : originalGet(url, config));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={client}><ProductionScheduleGrindingPlanningBoardPage /></QueryClientProvider>);
    await advance(); await advance(5000);
    reachable = false;
    await advance(15000);
    expect(screen.getByText('圏外')).toBeVisible();
  });
  it('ローカル運用で同じ製番の別工程の保存中も特別納期を送信待ちに入れる', async () => {
    current.items.push({ ...current.items[0]!, itemId: 'b', sourceRowId: 'row-b', itemRevision: 'item-b', fhincd: 'PART-B', fhinmei: '部品B' });
    vi.spyOn(api, 'put').mockImplementation(() => new Promise(() => undefined));
    const original = writeQueueHook.usePlanningBoardWriteQueue;
    let queue!: ReturnType<typeof original>;
    vi.spyOn(writeQueueHook, 'usePlanningBoardWriteQueue').mockImplementation(options => { queue = original(options); return queue; });
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
    await advance();
    let finish!: () => void;
    act(() => { void queue.runItemWrite(queue.items[0]!, () => new Promise<void>(resolve => { finish = resolve; })); });
    expect(queue.hasPendingSeiban('26-1041')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '今日中', exact: true }));
    fireEvent.click(screen.getByTestId('planning-board-item-b'));
    await advance();
    expect(control.outbox!.operations).toMatchObject([{ operationType: 'overrides', payload: { items: [{ itemId: 'b', specialDue: 'today' }] } }]);
    fireEvent.click(screen.getByTestId('planning-board-item-a'));
    await advance();
    expect(screen.getByText('前の変更を反映中のため保存しませんでした')).toBeVisible();
    expect(control.outbox!.operations).toHaveLength(1);
    await act(async () => finish());
  });

  it('ローカル運用で工程の版が無く断るときは、読めなかったことを知らせる', async () => {
    current.items.push({ ...current.items[0]!, itemId: 'b', sourceRowId: 'row-b', itemRevision: 'item-b', fhincd: 'PART-B', alternateRank: 1 as never, originalDueDate: '2026-11-20' });
    current.laneRevisions = { '584': 'lane-1' } as never;
    await mount();
    fireEvent.click(screen.getByRole('button', { name: '納期順に並べる' }));
    await advance();
    expect(screen.getByText('最新状態を取得できなかったため保存しませんでした')).toBeVisible();
    expect(screen.queryByText(/対象の工程が変わったため/)).not.toBeInTheDocument();
    expect(control.outbox!.operations).toHaveLength(0);
  });

  it('ローカル運用では同じ製番の全体の保存中、順位は今までどおり受け付けない', async () => {
    const original = writeQueueHook.usePlanningBoardWriteQueue;
    let queue!: ReturnType<typeof original>;
    vi.spyOn(writeQueueHook, 'usePlanningBoardWriteQueue').mockImplementation(options => { queue = original(options); return queue; });
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
    await advance();
    act(() => { queue.enqueue({ label: '納期', wholeSeiban: true, seibans: ['26-1041'], itemIds: [], apply: display => display, save: () => new Promise(() => undefined) }); });
    expect(queue.hasPendingSeiban('26-1041', true)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '部品Aの個別指定' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '順位を選択' })).getByRole('button', { name: '2', exact: true }));
    await advance();
    expect(control.outbox?.operations ?? []).toEqual([]);
  });

  it('saves completion and undo while the offline-enabled board read is stalled', async () => {
    const put = vi.spyOn(api, 'put').mockResolvedValue(response({ rowData: {} }));
    await mount(true, false, false);
    const post = vi.mocked(api.post), originalPost = post.getMockImplementation()!;
    post.mockImplementation((url, body, config) => url.endsWith('/changes')
      ? new Promise(() => undefined) : originalPost(url, body, config));
    fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
    post.mockClear();
    fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '完了にする' }));
    await advance();
    expect(post.mock.calls.filter(([url]) => url.endsWith('/changes'))).toHaveLength(1);
    expect(screen.queryByTestId('planning-board-item-a')).not.toBeInTheDocument();
    const undo = screen.getByRole('button', { name: '↶ 戻す' });
    expect(undo).toBeEnabled();
    fireEvent.click(undo);
    await advance();
    expect(put.mock.calls.map(([, body]) => body)).toEqual([{ intent: 'complete', laneCategory: 'grinding' }, { intent: 'incomplete', laneCategory: 'grinding' }]);
    expect(screen.getByTestId('planning-board-item-a')).toBeVisible();
  });
  it.each(['complete', 'incomplete'] as const)('requires a new rank selection after rereading the unproven lane changed by %s', async (intent) => {
    current.items.push({ ...current.items[0]!, itemId: 'b', itemRevision: 'item-b', fhincd: 'PART-B', fhinmei: '部品B' });
    const chipsByPartKey = { '26-1041\0P-A\0PART-A': [{ rowId: 'chip-a', resourceCd: '305', isCompleted: false }] };
    vi.mocked(api.post).mockImplementation(async (url, body) => url.endsWith('/changes') ? boardReply(body) : response({ chipsByPartKey }));
    const put = vi.spyOn(api, 'put').mockImplementation(async (url) => response(url.endsWith('/rank')
      ? { sourceRevision: 'revision-2', laneRevisions: { '305': 'lane-3' }, itemId: 'b', itemRevision: 'ranked-b', overrideVersion: 2, alternateRank: 1 }
      : { rowData: {} }));
    await mount(true, false, false);
    fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
    const complete = () => fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '完了にする' }));
    if (intent === 'incomplete') { complete(); await advance(); }
    const post = vi.mocked(api.post), originalPost = post.getMockImplementation()!;
    let finish!: (value: AxiosResponse) => void;
    post.mockImplementation((url, body, config) => url.endsWith('/changes') &&
      config?.params?.completionFilter === 'incomplete' && !config.kioskTelemetry && !finish
      ? new Promise((resolve) => { finish = resolve; }) : originalPost(url, body, config));
    if (intent === 'complete') complete();
    else fireEvent.click(screen.getByRole('button', { name: '↶ 戻す' }));
    await advance();
    expect(put).toHaveBeenLastCalledWith(expect.stringContaining('/completion'), { intent, laneCategory: 'grinding' });
    const selectRank = () => {
      fireEvent.click(screen.getByRole('button', { name: '部品Bの個別指定' }));
      fireEvent.click(within(screen.getByRole('dialog', { name: '順位を選択' })).getByRole('button', { name: '1', exact: true }));
    };
    selectRank();
    await advance();
    const ranks = () => put.mock.calls.filter(([url]) => String(url).endsWith('/rank'));
    expect(screen.getByText('前の変更を反映中のため保存しませんでした')).toBeVisible();
    expect(ranks()).toHaveLength(0);
    current = { ...current, sourceRevision: 'revision-2', laneRevisions: { '305': 'lane-2' } };
    finish(response(changesFixture(current)));
    await advance();
    expect(ranks()).toHaveLength(0);
    selectRank();
    await advance();
    expect(ranks()).toEqual([[expect.stringContaining('/rank'), expect.objectContaining({ laneRevisions: { '305': 'lane-2' } })]]);
  });

  it('hides the previous seiban detail during a switch and shows a failed read for the new seiban', async () => {
    current.registeredFseibans.push('26-1042');
    current.seibanOrder.push('26-1042');
    current.items.push({ ...current.items[0]!, itemId: 'b', fseiban: '26-1042', fhinmei: '部品B' });
    const detail = { fseiban: '26-1041', machineName: null, dueDate: '2026-11-25',
      processingTypeDueDates: [{ processingType: '研削A', dueDate: '2026-11-24' }],
      parts: [{ fhincd: 'DETAIL-A', productNo: 'P-A', fhinmei: '納期明細A', processes: [] }] };
    let rejectSecond!: (error: Error) => void;
    const originalGet = get.getMockImplementation()!;
    get.mockImplementation((url, config) => {
      if (url.endsWith('/26-1041/due-detail') && reachable) {
        return Promise.resolve(response({ original: detail, alternate: detail, sourceGenerationToken: 'source-a', scopeRevision: 'scope-a' }));
      }
      if (url.endsWith('/26-1042/due-detail')) return new Promise((_resolve, reject) => { rejectSecond = reject; });
      return originalGet(url, config);
    });
    const write = vi.spyOn(api, 'put').mockResolvedValue(response({ sourceRevision: 'revision-1' }));
    await mount();
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]!);
    const drawer = within(screen.getByRole('dialog', { name: '製番登録' }));
    const open = (fseiban: string) => fireEvent.click(drawer.getByRole('button', { name: `製番${fseiban}の納期詳細を開く` }));
    open('26-1041');
    await advance();
    const panel = within(screen.getByRole('complementary', { name: '製番納期アシスト' }));
    expect(panel.getByText('納期明細A')).toBeVisible();
    expect(panel.getByRole('button', { name: /納期日:/ })).toBeEnabled();
    expect(panel.getByRole('button', { name: /研削A:/ })).toBeVisible();

    fireEvent.click(drawer.getByRole('button', { name: /^26-1042 / }));
    open('26-1042');
    const expectNoOldDetail = () => {
      expect(panel.getByText('26-1042')).toBeVisible();
      expect(panel.queryByText('納期明細A')).not.toBeInTheDocument();
      expect(panel.queryByRole('button', { name: /研削A:/ })).not.toBeInTheDocument();
      const dueButton = panel.getByRole('button', { name: /納期日:/ });
      expect(dueButton).toBeDisabled();
      expect(dueButton.textContent).not.toMatch(/11[/-]25/);
      fireEvent.click(dueButton);
      expect(screen.queryByRole('dialog', { name: '納期日' })).not.toBeInTheDocument();
    };
    expect(panel.getByText('製番詳細を読み込み中...')).toBeVisible();
    expectNoOldDetail();

    await act(async () => rejectSecond(new Error('Detail read failed')));
    expect(panel.getByText('製番詳細の取得に失敗しました。')).toBeVisible();
    expectNoOldDetail();
    expect(write.mock.calls.filter(([url]) => url.endsWith('/due-scope'))).toHaveLength(0);

    fireEvent.click(drawer.getByRole('button', { name: /^26-1041 / }));
    open('26-1041');
    await advance();
    reachable = false;
    await advance(15000);
    expect(control.frozen).toBe(true);
    expect(panel.getByText('納期明細A')).toBeVisible();
  });

  it.each(['cutting', 'grinding'])('refreshes pending registration for auto-split only in cutting (%s)', async category => {
    localStorage.setItem(CATEGORY_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, category }));
    current = { ...current, category, resourceCategories: { '305': category }, uncheckedFseibans: ['26-1041'] };
    vi.spyOn(api, 'put').mockResolvedValue(response({ sourceRevision: 'revision-2', uncheckedFseibans: [] }));
    await mount(true, false, false);
    const post = vi.mocked(api.post), originalPost = post.getMockImplementation()!;
    const reads = vi.fn();
    post.mockImplementation((url, body, config) => {
      if (!url.endsWith('/changes') || config?.kioskTelemetry) return originalPost(url, body, config);
      reads(config?.signal);
      return reads.mock.calls.length === 1 ? new Promise(() => undefined) : originalPost(url, body, config);
    });
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]!);
    fireEvent.click(within(screen.getByRole('dialog', { name: '製番登録' })).getByRole('button', { name: /^26-1041 / }));
    await advance(9_999);
    expect(reads).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(reads).toHaveBeenCalledTimes(category === 'cutting' ? 2 : 1);
    expect(reads.mock.calls[0]?.[0]?.aborted).toBe(category === 'cutting');
  });
  it('keeps a short interruption invisible, blocks writes at 15s, and keeps local browsing available', async () => {
    const put = vi.spyOn(api, 'put');
    await mount(true, false, false); reachable = false;
    await advance(14900); expect(screen.queryByText('圏外')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '固定', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await advance(100); expect(screen.getByText('圏外')).toBeVisible(); expect(screen.getByText('12:00 の表示')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '固定', exact: true }));
    expect(screen.getByText('圏外のため操作できません')).toBeVisible();
    expect(screen.getByRole('button', { name: '固定', exact: true })).toHaveAttribute('aria-pressed', 'false');
    expect(put).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
    expect(screen.getByTestId('planning-board-item-a')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '前工程が済んだものだけ表示', exact: true }));
    await advance(2000); expect(screen.queryByText('圏外のため操作できません')).not.toBeInTheDocument();
  });
  it('publishes all refreshed data only after two successful probes and clears the green banner after 3s', async () => {
    await mount(); reachable = false; await advance(15000);
    current = { ...current, sourceRevision: 'revision-2', items: current.items.map((item) => ({ ...item, fhinmei: '最新部品' })) };
    reachable = true; await advance(5000); expect(screen.getByText('圏外')).toBeVisible();
    await advance(5000); expect(screen.getByText('復帰')).toBeVisible(); expect(screen.getByText('つながりました')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
    expect(screen.getByText('最新部品')).toBeVisible();
    const probes = probeCalls();
    expect(probes.length).toBeGreaterThan(2);
    expect(probes[0][1]).toMatchObject({ timeout: 3000, headers: { 'Cache-Control': 'no-cache, no-store' } });
    await advance(3000); expect(screen.queryByText('復帰')).not.toBeInTheDocument();
  });
  it('keeps machine waiting marks off while the local board is frozen', async () => {
    await mount();
    reachable = false;
    await advance(15000);
    expect(control.frozen).toBe(true);
    expect(screen.getByTestId('planning-gantt-bar-a')).toBeVisible();
    const mark = () => document.querySelector('[data-gantt-lane-label] .animate-spin, [data-testid="planning-single-resource-head"] .animate-spin, [aria-label="305の機械を選ぶ"] .animate-spin');
    expect(mark()).toBeNull();
  });

  it('ignores an old generation read after the displayed model has frozen', async () => {
    await mount();
    let resolve!: (value: AxiosResponse) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise<AxiosResponse>((done) => { resolve = done; }));
    let pending!: Promise<void>;
    act(() => { pending = control.refreshRead('board'); });
    reachable = false; await advance(15000);
    expect(screen.getByText('圏外')).toBeVisible();
    const late = { ...current, items: current.items.map((item) => ({ ...item, fhinmei: '旧応答の部品' })) };
    await act(async () => { resolve(response(changesFixture(late))); await pending.catch(() => undefined); });
    fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
    expect(screen.getByText('部品A')).toBeVisible();
    expect(screen.queryByText('旧応答の部品')).not.toBeInTheDocument();
  });

});
