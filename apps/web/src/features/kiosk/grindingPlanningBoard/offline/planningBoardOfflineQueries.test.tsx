import { act, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { beginForwardDropCache, endForwardDropCache } from '../gantt/planningBoardForwardDrop';

import { changesFixture } from './planningBoardChangesFixture';
import { DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG } from './planningBoardOfflineConfig';
import { PlanningBoardDeployConfirmed, usePlanningBoardOffline } from './planningBoardOfflineContext';
import { PlanningBoardOfflineProvider } from './PlanningBoardOfflineProvider';
import { useOfflineBoard, useOfflineResourceMinutes, usePlanningBoardPageQueries } from './planningBoardOfflineQueries';
import { setPlanningBoardRefreshPhaseForTest } from './planningBoardRefreshPhase';

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
const boardCalls = () => mocks.get.mock.calls.filter(([path]) => path.endsWith('/changes')).length;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
vi.mock('../../../../api/client', () => ({ api: { get: mocks.get, post: async (path: string, body: object, config: unknown) => {
  const reply = await mocks.get(path, config);
  return { ...reply, data: changesFixture(reply.data, body) };
} }, getResolvedClientKey: () => 'test-device' }));
vi.mock('../../../../api/hooks', () => ({
  useKioskGrindingPlanningBoardProgressive: () => ({}),
  useKioskGrindingPlanningBoardLoad: () => ({}),
  useKioskProductionScheduleResources: () => ({}),
  useKioskGrindingPlanningBoardDueDetail: () => ({})
}));
let query: ReturnType<typeof useOfflineBoard>;
function Harness({ refetchIntervalMs }: { refetchIntervalMs?: number | false }) {
  query = useOfflineBoard({ category: 'grinding', view: 'seiban' }, { refetchIntervalMs });
  const offline = usePlanningBoardOffline();
  return <span>{offline.snapshot.phase}:{query.data?.sourceRevision}:{String(query.isError)}:{String(offline.gate.canWrite())}</span>;
}
beforeEach(() => {
  setPlanningBoardRefreshPhaseForTest(0);
  vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  mocks.get.mockReset().mockResolvedValue({ status: 200, headers: {}, data: {
    items: [], sourceRevision: 'original', siteKey: 'test', nextCursor: null,
    dailyHoursByResource: {}, runsThroughBreaksResources: []
  } });
});
afterEach(() => { setPlanningBoardRefreshPhaseForTest(); vi.useRealTimers(); vi.restoreAllMocks(); });

it('retains published data, error state and the open gate during a failed read shorter than fifteen seconds', async () => {
  render(<PlanningBoardOfflineProvider config={{ ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true }}><Harness /></PlanningBoardOfflineProvider>);
  await act(async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(screen.getByText('online:original:false:true')).toBeInTheDocument();
  mocks.get.mockRejectedValue(new Error('temporary loss'));
  await act(async () => { await query.refetch(); await vi.advanceTimersByTimeAsync(14900); });
  expect(screen.getByText('online:original:false:true')).toBeInTheDocument();
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(screen.getByText('offline:original:false:false')).toBeInTheDocument();
});


it('marks the chosen scope as failed while the previous list is kept, until it is read', async () => {
  function ScopeHarness({ category }: { category: 'grinding' | 'cutting' }) {
    query = useOfflineBoard({ category, view: 'resource' });
    return null;
  }
  const config = { ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true };
  const tree = (category: 'grinding' | 'cutting') => <PlanningBoardOfflineProvider config={config}><ScopeHarness category={category} /></PlanningBoardOfflineProvider>;
  const view = render(tree('grinding'));
  await advance(5_000);
  const reply = await mocks.get.getMockImplementation()!();
  expect(query.scopeReadFailed).toBe(false);
  mocks.get.mockRejectedValue(new Error('lost'));
  view.rerender(tree('cutting'));
  await advance(0);
  expect([query.scopeReadFailed, query.isError, query.isPlaceholderData]).toEqual([true, false, true]);
  mocks.get.mockResolvedValue(reply);
  await advance(5_000);
  expect([query.scopeReadFailed, query.isError, query.isPlaceholderData]).toEqual([false, false, false]);
});

it('pauses board polling while refetchIntervalMs is false and resumes when cleared', async () => {
  const config = { ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true };
  const view = render(<PlanningBoardOfflineProvider config={config}><Harness /></PlanningBoardOfflineProvider>);
  await act(async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); });
  const initialCalls = boardCalls();
  await act(async () => { await vi.advanceTimersByTimeAsync(300000); });
  expect(boardCalls()).toBe(initialCalls + 1);
  view.rerender(<PlanningBoardOfflineProvider config={config}><Harness refetchIntervalMs={false} /></PlanningBoardOfflineProvider>);
  await act(async () => { await vi.advanceTimersByTimeAsync(600000); });
  expect(boardCalls()).toBe(initialCalls + 1);
  await act(async () => { await query.refetch(); });
  expect(boardCalls()).toBe(initialCalls + 2);
  view.rerender(<PlanningBoardOfflineProvider config={config}><Harness /></PlanningBoardOfflineProvider>);
  await act(async () => { await vi.advanceTimersByTimeAsync(299999); });
  expect(boardCalls()).toBe(initialCalls + 2);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(boardCalls()).toBe(initialCalls + 3);
});

it('loads the board initially even when periodic polling is paused', async () => {
  render(<PlanningBoardOfflineProvider config={{ ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true }}><Harness refetchIntervalMs={false} /></PlanningBoardOfflineProvider>);
  await act(async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); });
  expect(screen.getByText('online:original:false:true')).toBeInTheDocument();
  const calls = boardCalls();
  await advance(300000);
  expect(boardCalls()).toBe(calls);
});

it('refreshes the board only on an arrival revision change and waits for the refresh to finish', async () => {
  function PageQueries({ paused = false }: { paused?: boolean }) {
    usePlanningBoardPageQueries({ category: 'grinding', view: 'seiban' }, {
      refetchIntervalMs: paused ? false : undefined, dueDetailFseiban: null
    });
    return null;
  }
  const config = { ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true };
  const board = { status: 200, headers: {}, data: {
    items: [], sourceRevision: 'source', siteKey: 'test', nextCursor: null,
    dailyHoursByResource: {}, runsThroughBreaksResources: []
  } };
  let revision = 'initial';
  let releaseBoard: (() => void) | undefined;
  let holdBoard = false;
  mocks.get.mockImplementation(async (path: string) => {
    if (path.endsWith('/arrival-revision')) return { status: 200, headers: {}, data: { revision } };
    if (path.endsWith('/load')) return { status: 200, headers: {}, data: { load: [] } };
    if (path.endsWith('/resources')) return { status: 200, headers: {}, data: { resources: [] } };
    if (path.endsWith('/changes') && holdBoard) await new Promise<void>((resolve) => { releaseBoard = resolve; });
    return board;
  });
  const revisionCalls = () => mocks.get.mock.calls.filter(([path]) => path.endsWith('/arrival-revision')).length;
  const view = render(<PlanningBoardOfflineProvider config={config}><PageQueries /></PlanningBoardOfflineProvider>);
  await act(async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); });
  await advance(15_000);
  // The revision requested before the startup board read is the baseline, so going online does not read the board again.
  const initialBoardCalls = boardCalls();
  expect(initialBoardCalls).toBe(1);
  expect(revisionCalls()).toBe(3);
  revision = 'changed';
  holdBoard = true;
  await advance(15_000);
  expect(boardCalls()).toBe(initialBoardCalls + 1);
  await advance(15_000);
  expect(boardCalls()).toBe(initialBoardCalls + 1);
  holdBoard = false;
  await act(async () => { releaseBoard?.(); });
  await advance(15_000);
  expect(boardCalls()).toBe(initialBoardCalls + 1);
  const beforePause = revisionCalls();
  view.rerender(<PlanningBoardOfflineProvider config={config}><PageQueries paused /></PlanningBoardOfflineProvider>);
  revision = 'changed while paused';
  await advance(15_000);
  expect(revisionCalls()).toBe(beforePause);
  view.rerender(<PlanningBoardOfflineProvider config={config}><PageQueries /></PlanningBoardOfflineProvider>);
  await advance(0);
  expect(boardCalls()).toBe(initialBoardCalls + 2);
});

it('defers both periodic reads during a drag and catches each up once', async () => {
  function PageQueries() {
    usePlanningBoardPageQueries({ category: 'grinding', view: 'seiban' }, {
      refetchIntervalMs: 10_000, dueDetailFseiban: null
    });
    return null;
  }
  const revisionCalls = () => mocks.get.mock.calls.filter(([path]) => path.endsWith('/arrival-revision')).length;
  mocks.get.mockImplementation(async (path: string) => {
    const data = path.endsWith('/arrival-revision') ? { revision: 'same' }
      : path.endsWith('/load') ? { load: [] } : path.endsWith('/resources') ? { resources: [] }
      : { items: [], sourceRevision: 'source', siteKey: 'test', nextCursor: null, dailyHoursByResource: {}, runsThroughBreaksResources: [] };
    return { status: 200, headers: {}, data };
  });
  render(<PlanningBoardOfflineProvider config={{ ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true }}><PageQueries /></PlanningBoardOfflineProvider>);
  await act(async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); });
  await advance(0);
  const initial = [boardCalls(), revisionCalls()];
  expect(initial).toEqual([1, 2]);
  try {
    act(beginForwardDropCache);
    await advance(36_000);
    expect([boardCalls(), revisionCalls()]).toEqual(initial);
    await act(async () => endForwardDropCache());
    await advance(299);
    expect([boardCalls(), revisionCalls()]).toEqual(initial);
    await advance(1);
    expect([boardCalls(), revisionCalls()]).toEqual([2, 3]);
    await advance(1_000);
    expect([boardCalls(), revisionCalls()]).toEqual([2, 3]);
  } finally {
    endForwardDropCache();
  }
});

it('reads the board again when the arrival revision moved after the startup baseline was requested', async () => {
  function PageQueries() {
    usePlanningBoardPageQueries({ category: 'grinding', view: 'seiban' }, {
      refetchIntervalMs: undefined, dueDetailFseiban: null
    });
    return null;
  }
  let revisionCalls = 0;
  mocks.get.mockImplementation(async (path: string) => {
    if (path.endsWith('/arrival-revision')) { revisionCalls += 1; return { status: 200, headers: {}, data: { revision: revisionCalls === 1 ? 'before' : 'after' } }; }
    if (path.endsWith('/load')) return { status: 200, headers: {}, data: { load: [] } };
    if (path.endsWith('/resources')) return { status: 200, headers: {}, data: { resources: [] } };
    return { status: 200, headers: {}, data: { items: [], sourceRevision: 'source', siteKey: 'test', nextCursor: null, dailyHoursByResource: {}, runsThroughBreaksResources: [] } };
  });
  render(<PlanningBoardOfflineProvider config={{ ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true }}><PageQueries /></PlanningBoardOfflineProvider>);
  await act(async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); });
  await advance(0);
  expect(boardCalls()).toBe(2);
});

it('reads the board again when the startup baseline request failed', async () => {
  function PageQueries() {
    usePlanningBoardPageQueries({ category: 'grinding', view: 'seiban' }, {
      refetchIntervalMs: undefined, dueDetailFseiban: null
    });
    return null;
  }
  let revisionCalls = 0;
  mocks.get.mockImplementation(async (path: string) => {
    if (path.endsWith('/arrival-revision')) { revisionCalls += 1; if (revisionCalls === 1) throw new Error('lost'); return { status: 200, headers: {}, data: { revision: 'same' } }; }
    if (path.endsWith('/load')) return { status: 200, headers: {}, data: { load: [] } };
    if (path.endsWith('/resources')) return { status: 200, headers: {}, data: { resources: [] } };
    return { status: 200, headers: {}, data: { items: [], sourceRevision: 'source', siteKey: 'test', nextCursor: null, dailyHoursByResource: {}, runsThroughBreaksResources: [] } };
  });
  render(<PlanningBoardOfflineProvider config={{ ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true }}><PageQueries /></PlanningBoardOfflineProvider>);
  await act(async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); });
  await advance(0);
  expect(boardCalls()).toBe(2);
});

it('takes the startup baseline again after a StrictMode remount', async () => {
  function PageQueries() {
    usePlanningBoardPageQueries({ category: 'grinding', view: 'seiban' }, {
      refetchIntervalMs: undefined, dueDetailFseiban: null
    });
    return null;
  }
  mocks.get.mockImplementation(async (path: string, config?: { signal?: AbortSignal }) => {
    if (path.endsWith('/arrival-revision')) {
      await Promise.resolve();
      if (config?.signal?.aborted) throw new Error('aborted');
      return { status: 200, headers: {}, data: { revision: 'same' } };
    }
    if (path.endsWith('/load')) return { status: 200, headers: {}, data: { load: [] } };
    if (path.endsWith('/resources')) return { status: 200, headers: {}, data: { resources: [] } };
    return { status: 200, headers: {}, data: { items: [], sourceRevision: 'source', siteKey: 'test', nextCursor: null, dailyHoursByResource: {}, runsThroughBreaksResources: [] } };
  });
  render(<StrictMode><PlanningBoardOfflineProvider config={{ ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true }}><PageQueries /></PlanningBoardOfflineProvider></StrictMode>);
  await act(async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); });
  await advance(0);
  expect(boardCalls()).toBe(1);
});

it.each(['board', 'panel'])('publishes only the chosen scope when the first %s read hangs', async held => {
  let first!: AbortSignal;
  let releasePanel!: () => void;
  const seen = new Set<string>();
  mocks.get.mockImplementation(async (path: string, options: { signal: AbortSignal; params?: { category?: string } }) => {
    const category = options.params?.category;
    if (path.endsWith('/resource-minutes')) {
      await new Promise<void>(resolve => { releasePanel = resolve; });
      return { status: 200, headers: {}, data: { values: [], ownSourceResourceCds: [] } };
    }
    if (category === 'grinding') {
      first = options.signal;
      if (held === 'board') return new Promise(() => {});
    }
    return emptyScopeReply(category);
  });
  function Scope({ category }: { category: 'grinding' | 'cutting' }) {
    const { data } = useOfflineBoard({ category, view: 'resource' });
    useOfflineResourceMinutes(held === 'panel');
    if (data) seen.add(data.sourceRevision);
    return null;
  }
  const config = { ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true };
  const tree = (category: 'grinding' | 'cutting') => <PlanningBoardOfflineProvider config={config}><Scope category={category} /></PlanningBoardOfflineProvider>;
  const view = render(tree('grinding'));
  await advance(0);
  expect(first.aborted).toBe(false);
  view.rerender(tree('cutting'));
  await advance(0);
  if (held === 'board') expect(first.aborted).toBe(true);
  else {
    expect(seen.size).toBe(0);
    await act(async () => { releasePanel(); });
    expect(mocks.get.mock.calls.filter(([path]) => path.endsWith('/resource-minutes'))).toHaveLength(1);
  }
  expect([...seen]).toEqual(['cutting']);
});

function emptyScopeReply(category?: string) {
  const board = { category, items: [], sourceRevision: category, siteKey: 'test', registeredFseibans: [], load: [],
    nextCursor: null, dailyHoursByResource: {}, runsThroughBreaksResources: [] };
  return { status: 200, headers: {}, data: { ...board,
    boardVersions: { chunkCount: 1, parts: [], fieldVersions: changesFixture(board).fieldVersions }
  } };
}

it.each(['the first read', 'the deploy confirmation'])('reads the scope and the panel chosen while waiting for %s', async (waitingFor) => {
  const holdsFirstRead = waitingFor === 'the first read';
  let releaseFirst: (() => void) | undefined;
  mocks.get.mockImplementation(async (path: string, config: { params?: { category?: string } }) => {
    const category = config.params?.category;
    if (path.endsWith('/resource-minutes')) return { status: 200, headers: {}, data: { values: [], ownSourceResourceCds: [] } };
    if (category === 'grinding' && holdsFirstRead) await new Promise<void>((resolve) => { releaseFirst = resolve; });
    return emptyScopeReply(category);
  });
  let minutes: ReturnType<typeof useOfflineResourceMinutes>;
  function ScopeHarness({ category, panel }: { category: 'grinding' | 'cutting'; panel: boolean }) {
    query = useOfflineBoard({ category, view: 'resource' });
    minutes = useOfflineResourceMinutes(panel);
    return null;
  }
  const config = { ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true };
  const tree = (confirmed: boolean, category: 'grinding' | 'cutting', panel: boolean) => <PlanningBoardDeployConfirmed.Provider value={confirmed}>
    <PlanningBoardOfflineProvider config={config}><ScopeHarness category={category} panel={panel} /></PlanningBoardOfflineProvider>
  </PlanningBoardDeployConfirmed.Provider>;
  const settle = () => act(async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); });
  const reads = (path: string, category?: string) => mocks.get.mock.calls.filter(([called, options]) =>
    called.includes(path) && options.params?.category === category).length;
  const view = render(tree(holdsFirstRead, 'grinding', false));
  await settle();
  view.rerender(tree(holdsFirstRead, 'cutting', true));
  await settle();
  expect(reads('/grinding-planning-board', 'cutting')).toBe(holdsFirstRead ? 1 : 0);
  if (holdsFirstRead) await act(async () => { releaseFirst!(); });
  else view.rerender(tree(true, 'cutting', true));
  await settle();
  await advance(1_000);
  expect(query.data?.sourceRevision).toBe('cutting');
  expect(query.isPlaceholderData).toBe(false);
  expect(minutes!.data).toEqual({ values: [], ownSourceResourceCds: [] });
  expect([reads('/grinding-planning-board', 'grinding'), reads('/grinding-planning-board', 'cutting'), reads('/resource-minutes')]).toEqual([1, 1, 1]);
});

it.each([['stays', 'cutting', [1, 1]], ['goes back', 'grinding', [2, 1]]] as const)('shows the chosen scope once when a failed first read is retried and the scope %s', async (_, last, expected) => {
  let releaseRetry: (() => void) | undefined;
  let failFirst = true;
  mocks.get.mockImplementation(async (path: string, config: { params?: { category?: string } }) => {
    const category = config.params?.category;
    if (category === 'grinding' && failFirst) { failFirst = false; throw new Error('lost'); }
    if (category === 'cutting') await new Promise<void>((resolve) => { releaseRetry = resolve; });
    return emptyScopeReply(category);
  });
  function ScopeHarness({ category }: { category: 'grinding' | 'cutting' }) {
    query = useOfflineBoard({ category, view: 'resource' });
    return null;
  }
  const config = { ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true };
  const tree = (category: 'grinding' | 'cutting') => <PlanningBoardOfflineProvider config={config}><ScopeHarness category={category} /></PlanningBoardOfflineProvider>;
  const settle = () => act(async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); });
  const reads = (category: string) => mocks.get.mock.calls.filter(([, options]) => options.params?.category === category).length;
  const view = render(tree('grinding'));
  await settle();
  view.rerender(tree('cutting'));
  await advance(config.probeIntervalMs);
  await settle();
  expect(reads('cutting')).toBe(1);
  view.rerender(tree(last));
  await act(async () => { releaseRetry!(); });
  await settle();
  await advance(1_000);
  expect(query.data?.sourceRevision).toBe(last);
  expect(query.isPlaceholderData).toBe(false);
  expect([reads('grinding'), reads('cutting')]).toEqual(expected);
});

type Category = 'grinding' | 'cutting';
let offlineApi: ReturnType<typeof usePlanningBoardOffline>;
function SwitchHarness({ category }: { category: Category }) {
  query = useOfflineBoard({ category, view: 'resource' });
  offlineApi = usePlanningBoardOffline();
  return null;
}
const switchConfig = { ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true };
const switchTree = (category: Category) => <PlanningBoardOfflineProvider config={switchConfig}><SwitchHarness category={category} /></PlanningBoardOfflineProvider>;
const settleReads = () => act(async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); });
const changesCalls = (category: Category) => mocks.get.mock.calls.filter(([path, options]) => path.endsWith('/changes') && options.params?.category === category);
const boardReply = (category?: string) => ({ status: 200, headers: {}, data: {
  items: [], sourceRevision: category, siteKey: 'test', nextCursor: null, dailyHoursByResource: {}, runsThroughBreaksResources: []
} });
async function startOnGrinding(onCutting: (call: number, signal?: AbortSignal) => Promise<ReturnType<typeof boardReply>>) {
  let cuttingCalls = 0;
  mocks.get.mockImplementation(async (path: string, config?: { params?: { category?: Category }; signal?: AbortSignal }) => {
    const category = config?.params?.category;
    return path.endsWith('/changes') && category === 'cutting' ? onCutting(++cuttingCalls, config?.signal) : boardReply(category);
  });
  const view = render(switchTree('grinding'));
  await settleReads();
  await advance(10_000);
  expect(offlineApi.snapshot.phase).toBe('online');
  expect(query.data?.sourceRevision).toBe('grinding');
  view.rerender(switchTree('cutting'));
  await settleReads();
  expect(changesCalls('cutting')).toHaveLength(1);
  return view;
}

it('reads the chosen scope again at 5 and 10 seconds when its first reads fail, without waiting for the periodic read', async () => {
  await startOnGrinding(async (call) => { if (call <= 2) throw new Error('timed out'); return boardReply('cutting'); });
  await advance(4_999);
  expect(changesCalls('cutting')).toHaveLength(1);
  await advance(1);
  expect(changesCalls('cutting')).toHaveLength(2);
  await advance(9_999);
  expect(changesCalls('cutting')).toHaveLength(2);
  await advance(1);
  await settleReads();
  expect(changesCalls('cutting')).toHaveLength(3);
  expect(query.data?.sourceRevision).toBe('cutting');
  await advance(60_000);
  expect(changesCalls('cutting')).toHaveLength(3);
  expect(mocks.get.mock.calls.filter(([path]) => path.endsWith('/changes')).every(([, options]) => options.timeout === 60_000)).toBe(true);
});

it('reads the chosen scope itself after another read overtook it and gave up, never alongside it', async () => {
  await startOnGrinding(async (call, signal) => {
    if (call === 1) await new Promise(resolve => setTimeout(resolve, 2_000));
    if (call === 2) await new Promise((_, reject) => { signal?.addEventListener('abort', () => reject(new Error('canceled'))); });
    return boardReply('cutting');
  });
  act(() => { void offlineApi.refreshRead('board').catch(() => undefined); });
  await settleReads();
  expect(changesCalls('cutting')).toHaveLength(2);
  // The overtaking read is given up at 15 seconds. The checks run at 7, 12 and 17 seconds.
  await advance(16_900);
  expect(changesCalls('cutting')).toHaveLength(2);
  await advance(200);
  await settleReads();
  expect(changesCalls('cutting')).toHaveLength(3);
  expect(query.data?.sourceRevision).toBe('cutting');
});

it.each(['the scope goes back', 'the page closes'])('does not read the chosen scope again after a failure when %s', async (change) => {
  const view = await startOnGrinding(async () => { throw new Error('timed out'); });
  if (change === 'the page closes') view.unmount();
  else { view.rerender(switchTree('grinding')); await settleReads(); }
  await advance(60_000);
  expect(changesCalls('cutting')).toHaveLength(1);
});

it('still retries a switched scope whose read fails after startup dropped the read of the first scope', async () => {
  let cuttingFailures = 0;
  mocks.get.mockImplementation(async (path: string, config?: { params?: { category?: Category }; signal?: AbortSignal }) => {
    const category = config?.params?.category;
    if (path.endsWith('/changes') && category === 'grinding' && changesCalls('grinding').length === 1) {
      await new Promise((_, reject) => { config?.signal?.addEventListener('abort', () => reject(new Error('canceled'))); });
    }
    if (path.endsWith('/changes') && category === 'cutting' && cuttingFailures > 0) { cuttingFailures -= 1; throw new Error('timed out'); }
    return boardReply(category);
  });
  const view = render(switchTree('grinding'));
  await settleReads();
  view.rerender(switchTree('cutting'));
  await settleReads();
  await advance(10_000);
  expect(offlineApi.snapshot.phase).toBe('online');
  expect(query.data?.sourceRevision).toBe('cutting');
  expect([changesCalls('grinding').length, changesCalls('cutting').length]).toEqual([1, 1]);
  view.rerender(switchTree('grinding'));
  await settleReads();
  cuttingFailures = 1;
  view.rerender(switchTree('cutting'));
  await settleReads();
  expect(changesCalls('cutting')).toHaveLength(2);
  await advance(5_000);
  await settleReads();
  expect(changesCalls('cutting')).toHaveLength(3);
  expect(query.data?.sourceRevision).toBe('cutting');
});
