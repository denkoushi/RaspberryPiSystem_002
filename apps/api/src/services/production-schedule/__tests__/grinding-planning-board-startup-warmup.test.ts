import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ notify: vi.fn(), query: vi.fn(), payload: vi.fn(), load: vi.fn(), warn: vi.fn() }));
vi.mock('../grinding-planning-board/warm-listener.js', () => ({ notifyGrindingPlanningBoardWarmed: mocks.notify }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: { $queryRaw: mocks.query } }));
vi.mock('../../../lib/logger.js', () => ({ logger: { warn: mocks.warn } }));
vi.mock('../grinding-planning-board/read.js', () => ({
  warmGrindingPlanningBoardPayload: mocks.payload,
  getGrindingPlanningBoardLoad: mocks.load
}));

import { createGrindingPlanningBoardStartupWarmup } from '../grinding-planning-board/startup-warmup.js';
import { createInMemoryLeaderboardShellSnapshotStore } from '../leaderboard/leaderboard-shell-snapshot.store.js';

const createWarmup = (enabled = true) => createGrindingPlanningBoardStartupWarmup({
  enabled, delayMs: 45_000,
  snapshotStore: createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 60_000 })
});

describe('grinding planning board startup warmup', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    mocks.query.mockResolvedValue([{ siteKey: 'persisted-site' }, { siteKey: 'override-site' }]);
    mocks.payload.mockResolvedValue(undefined);
    mocks.load.mockResolvedValue(undefined);
  });
  afterEach(() => vi.useRealTimers());

  it('warms priority reads immediately and delays only the leader work', async () => {
    const calls: string[] = [];
    let active = 0;
    const track = (kind: string) => async ({ siteKey, plant, category }: { siteKey: string; plant?: string; category: string }) => {
      expect(active++).toBe(0);
      calls.push(`${siteKey}:${plant}:${category}:${kind}`);
      await Promise.resolve();
      active--;
    };
    mocks.payload.mockImplementation(track('payload'));
    mocks.load.mockImplementation(track('load'));
    const warmup = createWarmup();
    warmup.start();
    warmup.start();
    expect(warmup.status).toBe('warming');
    warmup.startRemaining();
    await vi.advanceTimersByTimeAsync(44_999);
    expect(warmup.status).toBe('done');
    expect(mocks.query).toHaveBeenCalledOnce();
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(calls).toHaveLength(8);
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.query).toHaveBeenCalledTimes(2);
    expect(mocks.query.mock.calls[0]![0].sql).toContain('UNION');
    expect(mocks.query.mock.calls[0]![0].sql).toContain('ProductionScheduleGrindingPlanningBoardOverride');
    const sites = ['persisted-site', 'override-site'];
    const reads = (key: string) => [key + ':payload', key + ':load'];
    expect(calls).toEqual([
      ...['grinding', 'cutting', 'all'].flatMap(category => sites.flatMap(site => reads(`${site}:mishima:${category}`))),
      ...sites.flatMap(site => ['grinding', 'cutting', 'all'].flatMap(category => reads(`${site}:sendai:${category}`)))
    ]);
    expect(mocks.notify.mock.calls).toEqual([['persisted-site'], ['override-site']]);
    await warmup.stopRemaining();
    expect(mocks.payload).toHaveBeenCalledWith(expect.objectContaining({
      view: 'resource', completionFilter: 'incomplete', includeLoad: false, includePieces: true
    }), true);
    // Arrivals are read only before the switch: two sites, grinding and cutting.
    expect(mocks.payload.mock.calls.map(([, withArrivals]) => withArrivals)).toEqual([...Array(4).fill(true), ...Array(8).fill(false)]);
    expect(mocks.payload.mock.calls.every(([request]) => request.includePieces === true)).toBe(true);
    expect(mocks.load.mock.calls.every(([request]) => !('includePieces' in request))).toBe(true);
    await warmup.stop();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(mocks.query).toHaveBeenCalledTimes(2);
  });

  it('reads only sites with devices before the switch and the rest as the leader', async () => {
    mocks.query.mockResolvedValue([
      { siteKey: 'used-site', devices: 19 }, { siteKey: 'unused-site', devices: 0 }
    ]);
    const reads = () => mocks.payload.mock.calls.map(([{ siteKey, plant, category }]) => `${siteKey}:${plant}:${category}`);
    const warmup = createWarmup();
    warmup.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(warmup.status).toBe('done');
    expect(mocks.query.mock.calls[0]![0].sql).toContain('ORDER BY "devices" DESC');
    expect(reads()).toEqual(['used-site:mishima:grinding', 'used-site:mishima:cutting']);
    expect(mocks.load).toHaveBeenCalledTimes(2);
    mocks.payload.mockClear();
    warmup.startRemaining();
    await vi.advanceTimersByTimeAsync(45_000);
    await warmup.stopRemaining();
    expect(reads()).toEqual([
      'used-site:mishima:all', 'unused-site:mishima:grinding', 'unused-site:mishima:cutting', 'unused-site:mishima:all',
      ...['used-site', 'unused-site'].flatMap(site => ['grinding', 'cutting', 'all'].map(category => `${site}:sendai:${category}`))
    ]);
    expect(mocks.notify.mock.calls).toEqual([['used-site'], ['unused-site']]);
    await warmup.stop();
  });

  it('does no work when disabled or stopped before the delay', async () => {
    const disabled = createWarmup(false);
    const candidate = createWarmup();
    candidate.start(true);
    candidate.startRemaining();
    expect(candidate.status).toBe('disabled');
    const stopped = createWarmup();
    disabled.start();
    disabled.startRemaining();
    expect(disabled.status).toBe('disabled');
    await stopped.stop();
    stopped.start();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.payload).not.toHaveBeenCalled();
    expect(mocks.load).not.toHaveBeenCalled();
    await disabled.stop();
  });

  it('contains discovery failures without rejecting startup or shutdown', async () => {
    mocks.query.mockRejectedValueOnce(new Error('database unavailable'));
    const warmup = createWarmup();
    expect(() => warmup.start()).not.toThrow();
    await vi.advanceTimersByTimeAsync(45_000);
    await expect(warmup.stop()).resolves.toBeUndefined();
    expect(mocks.warn).toHaveBeenCalledTimes(1);
    expect(mocks.payload).not.toHaveBeenCalled();
  });

  it('logs payload and load failures and continues with the remaining work', async () => {
    mocks.payload.mockRejectedValueOnce(new Error('stale generation'));
    mocks.load.mockRejectedValueOnce(new Error('query failed'));
    const warmup = createWarmup();
    warmup.start();
    warmup.startRemaining();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(mocks.notify.mock.calls).toEqual([['override-site']]);
    await warmup.stopRemaining();
    await expect(warmup.stop()).resolves.toBeUndefined();
    expect(mocks.warn).toHaveBeenCalledTimes(2);
    expect(mocks.payload).toHaveBeenCalledTimes(12);
    expect(mocks.load).toHaveBeenCalledTimes(12);
  });

  it('waits for priority work and consumes notifications once across leadership changes', async () => {
    let release!: () => void;
    mocks.load.mockReturnValueOnce(new Promise<void>((resolve) => { release = resolve; }));
    const warmup = createWarmup();
    warmup.start();
    warmup.startRemaining();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledOnce();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.notify).toHaveBeenCalledTimes(2);
    await warmup.stopRemaining();
    warmup.startRemaining();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(mocks.notify).toHaveBeenCalledTimes(2);
    await warmup.stopRemaining();
    await warmup.stop();
  });

  it('cancels the leader timer and drains an active remaining read', async () => {
    const warmup = createWarmup();
    warmup.start();
    warmup.startRemaining();
    await warmup.stopRemaining();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(mocks.query).toHaveBeenCalledOnce();
    let release!: () => void;
    mocks.payload.mockReturnValueOnce(new Promise<void>((resolve) => { release = resolve; }));
    warmup.startRemaining();
    await vi.advanceTimersByTimeAsync(45_000);
    let drained = false;
    const stopping = warmup.stopRemaining().then(() => { drained = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(drained).toBe(false);
    release();
    await stopping;
    expect(mocks.payload).toHaveBeenCalledTimes(5);
    expect(mocks.load).toHaveBeenCalledTimes(4);
    await warmup.stop();
  });

  it.each(['query', 'payload', 'load'] as const)('drains an active %s on shutdown without starting subsequent work', async (stage) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mocks[stage].mockImplementationOnce(async () => {
      await gate;
      return stage === 'query' ? [{ siteKey: 'persisted-site' }] : undefined;
    });
    const warmup = createWarmup();
    warmup.start();
    await vi.advanceTimersByTimeAsync(45_000);
    let drained = false;
    const stopping = warmup.stop().then(() => { drained = true; });
    await Promise.resolve();
    expect(drained).toBe(false);
    release();
    await stopping;
    expect(mocks.payload).toHaveBeenCalledTimes(stage === 'query' ? 0 : 1);
    expect(mocks.load).toHaveBeenCalledTimes(stage === 'load' ? 1 : 0);
  });
});
