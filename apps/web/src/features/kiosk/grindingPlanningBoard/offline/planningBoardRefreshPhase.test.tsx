import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { beginForwardDropCache, endForwardDropCache } from '../gantt/planningBoardForwardDrop';

import { DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG } from './planningBoardOfflineConfig';
import { PlanningBoardOfflineProvider } from './PlanningBoardOfflineProvider';
import { dragDeferredInterval, useOfflineBoard, useOfflineLoad } from './planningBoardOfflineQueries';
import * as refreshPhase from './planningBoardRefreshPhase';
import { planningBoardRefreshSlot, schedulePlanningBoardRefresh, setPlanningBoardRefreshPhaseForTest } from './planningBoardRefreshPhase';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../../../../api/client', () => ({ api: { get }, getResolvedClientKey: () => 'test-device' }));
vi.mock('../../../../api/hooks', () => ({}));

const interval = 300_000;

const record = (key: string, times: number[]) => dragDeferredInterval(
  () => times.push(performance.now()), interval, false, { phaseSlot: planningBoardRefreshSlot(key) }
);

beforeEach(() => {
  get.mockReset();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  setPlanningBoardRefreshPhaseForTest(10_000);
});

afterEach(() => {
  setPlanningBoardRefreshPhaseForTest();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('staggers three boards opened together across successive periods', () => {
  const times: number[][] = [[], [], []];
  const stops = [0, 100_000, 200_000].map((phase, i) => schedulePlanningBoardRefresh(
    () => times[i].push(performance.now()), interval, planningBoardRefreshSlot('board'), phase
  ));
  vi.advanceTimersByTime(3 * interval);
  stops.forEach(stop => stop());
  expect(times).toEqual([
    [300_000, 600_000, 900_000],
    [100_000, 400_000, 700_000],
    [200_000, 500_000, 800_000]
  ]);
});

it('applies a reroll on the next scheduling of both slots, half a period apart', () => {
  const board: number[] = [];
  const load: number[] = [];
  const stopBoard = record('board', board);
  const stopLoad = record('load', load);
  setPlanningBoardRefreshPhaseForTest();
  vi.spyOn(Math, 'random').mockReturnValue(0.25);
  refreshPhase.rerollPlanningBoardRefreshPhase();
  vi.advanceTimersByTime(2 * interval);
  stopBoard();
  stopLoad();
  expect(board).toEqual([10_000, 75_000, 375_000]);
  expect(load).toEqual([160_000, 225_000, 525_000]);
});

it('keeps ticks exactly 300000 ms apart', () => {
  const times: number[] = [];
  const stop = record('board', times);
  vi.advanceTimersByTime(610_000);
  stop();
  expect(times).toEqual([10_000, 310_000, 610_000]);
});

it('separates board and load by half a period', () => {
  const board: number[] = [];
  const load: number[] = [];
  const stopBoard = record('board', board);
  const stopLoad = record('load', load);
  vi.advanceTimersByTime(2 * interval);
  stopBoard();
  stopLoad();
  expect(board).toEqual([10_000, 310_000]);
  expect(load).toEqual([160_000, 460_000]);
});

it('keeps the page phase across a restart', () => {
  const times: number[] = [];
  const stop = record('board', times);
  vi.advanceTimersByTime(20_000);
  stop();
  vi.setSystemTime(Date.now() + 12345);
  vi.advanceTimersByTime(60_000);
  const stopAgain = record('board', times);
  vi.advanceTimersByTime(230_000);
  stopAgain();
  expect(times).toEqual([10_000, 310_000]);
});

it('keeps immediate and relative interval ticks without a slot', () => {
  vi.advanceTimersByTime(123);
  const times: number[] = [];
  const stop = dragDeferredInterval(() => times.push(performance.now()), 15_000, true);
  vi.advanceTimersByTime(30_000);
  stop();
  expect(times).toEqual([123, 15_123, 30_123]);
});

it('consumes the slot even when the timer fires 1 ms early', () => {
  const times: number[] = [];
  const stop = record('board', times);
  const clock = vi.spyOn(performance, 'now').mockReturnValue(9_999);
  vi.advanceTimersByTime(10_000);
  clock.mockRestore();
  vi.advanceTimersByTime(interval - 1);
  expect(times).toEqual([9_999]);
  vi.advanceTimersByTime(2);
  stop();
  expect(times).toEqual([9_999, 310_001]);
});

it('returns to the original phase after catching up a deferred drag tick', () => {
  const times: number[] = [];
  const stop = record('board', times);
  try {
    beginForwardDropCache();
    vi.advanceTimersByTime(20_000);
    expect(times).toEqual([]);
    endForwardDropCache();
    vi.advanceTimersByTime(290_000);
    expect(times).toEqual([20_300, 310_000]);
  } finally {
    endForwardDropCache();
    stop();
  }
});

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const loads = () => get.mock.calls.filter(([path]) => path.endsWith('/load'));
const response = { status: 200, headers: {}, data: {
  items: [], sourceRevision: 'original', siteKey: 'test', nextCursor: null, load: [],
  dailyHoursByResource: {}, runsThroughBreaksResources: []
} };

function renderReads(localOperationEnabled = false) {
  const config = { ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true, localOperationEnabled };
  return renderHook(() => {
    useOfflineBoard({ category: 'grinding', view: 'seiban' });
    return useOfflineLoad('grinding');
  }, {
    wrapper: ({ children }) => <PlanningBoardOfflineProvider config={config}>{children}</PlanningBoardOfflineProvider>
  });
}

it('rerolls once when a periodic load fails', async () => {
  setPlanningBoardRefreshPhaseForTest(151_000);
  get.mockResolvedValue(response);
  const view = renderReads();
  await advance(0);
  expect(loads()).toHaveLength(1);
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.25);
  get.mockRejectedValue(new Error('Network error'));
  await advance(1000);
  expect(loads()).toHaveLength(2);
  expect(random).toHaveBeenCalledTimes(1);
  view.unmount();
});

it('skips a load tick without aborting the initial request', async () => {
  setPlanningBoardRefreshPhaseForTest(151_000);
  const reroll = vi.spyOn(refreshPhase, 'rerollPlanningBoardRefreshPhase');
  get.mockImplementation(path => path.endsWith('/load') ? new Promise(() => {}) : Promise.resolve(response));
  const view = renderReads();
  await advance(0);
  expect(loads()).toHaveLength(1);
  const signal = loads()[0][1].signal;
  await advance(1000);
  expect(loads()).toHaveLength(1);
  expect(reroll).not.toHaveBeenCalled();
  expect(signal.aborted).toBe(false);
  view.unmount();
});

it('waits for the whole bootstrap before polling a load that finished first', async () => {
  setPlanningBoardRefreshPhaseForTest(151_000);
  let finishBoard!: () => void;
  const board = new Promise<typeof response>(resolve => { finishBoard = () => resolve(response); });
  get.mockImplementation(path => path.endsWith('/grinding-planning-board') ? board : Promise.resolve(response));
  const view = renderReads();
  await advance(0);
  expect(loads()).toHaveLength(1);
  await advance(1000);
  expect(loads()).toHaveLength(1);
  await act(async () => { finishBoard(); });
  await advance(interval - 1);
  expect(loads()).toHaveLength(1);
  await advance(1);
  expect(loads()).toHaveLength(2);
  view.unmount();
});

it('skips a periodic load during an online refetch without aborting it', async () => {
  setPlanningBoardRefreshPhaseForTest(151_000);
  get.mockResolvedValue(response);
  const view = renderReads();
  await advance(0);
  get.mockImplementationOnce(() => new Promise(() => {}));
  act(() => { void view.result.current.refetch(); });
  expect(loads()).toHaveLength(2);
  const signal = loads()[1][1].signal;
  await advance(1000);
  expect(loads()).toHaveLength(2);
  expect(signal.aborted).toBe(false);
  view.unmount();
});

it.each([false, true])('keeps board and load half a period apart with localOperationEnabled=%s', async local => {
  const board: number[] = [];
  const load: number[] = [];
  get.mockImplementation(async path => {
    if (path.endsWith('/grinding-planning-board')) board.push(performance.now());
    if (path.endsWith('/load')) load.push(performance.now());
    return response;
  });
  const view = renderReads(local);
  await advance(0);
  expect(board).toEqual([0]);
  expect(load).toEqual([0]);
  await advance(2 * interval);
  expect(board).toEqual([0, 10_000, 310_000]);
  expect(load).toEqual([0, 160_000, 460_000]);
  view.unmount();
});
