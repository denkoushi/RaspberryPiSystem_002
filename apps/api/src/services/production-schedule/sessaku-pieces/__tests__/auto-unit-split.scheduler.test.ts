import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ parents: vi.fn(), snapshot: vi.fn(), delta: vi.fn(), presence: vi.fn(), pending: vi.fn(), query: vi.fn(), split: vi.fn(), restore: vi.fn(), align: vi.fn(), info: vi.fn(), warn: vi.fn() }));
vi.mock('../../../../lib/prisma.js', () => ({ prisma: { csvDashboardIngestRun: { findMany: mocks.presence },
  $queryRaw: (sql: TemplateStringsArray | { sql: string }, ...values: unknown[]) => {
    if ('sql' in sql) return sql.sql.includes('WITH downstream') ? mocks.parents(sql) : mocks.query(sql);
    return sql[0].includes('pg_current_snapshot') ? mocks.snapshot() : mocks.delta(...values);
  } } }));
vi.mock('../../../../lib/logger.js', () => ({ logger: { info: mocks.info, warn: mocks.warn } }));
vi.mock('../auto-unit-split.service.js', () => ({ AUTO_UNIT_SPLIT_BUDGET_MS: 20000, autoSplitSessakuUnits: mocks.split, hasPendingAutoSplitInputs: mocks.pending }));
vi.mock('../piece-grinding-restore.js', () => ({ restoreGrindingLaterPieceSets: mocks.restore }));
vi.mock('../../grinding-planning-board/mount-auto-completion.js', () => ({ alignPlanningBoardMountTimingForActiveSites: mocks.align }));
import { createSessakuAutoUnitSplitScheduler, prioritizeSessakuAutoUnitSplit, splitSessakuUnitsForSeibans,
  wakeSessakuAutoUnitSplit } from '../auto-unit-split.scheduler.js';

describe('sessaku background splitting', () => {
  let scheduler: ReturnType<typeof createSessakuAutoUnitSplitScheduler>;
  beforeEach(() => {
    vi.resetAllMocks(); vi.useFakeTimers(); vi.stubEnv('SESSAKU_PIECES_CREATE_ENABLED', 'true');
    mocks.presence.mockResolvedValue([]);
    mocks.snapshot.mockResolvedValue([{ snapshot: 's1' }]);
    mocks.delta.mockResolvedValue([]);
    mocks.parents.mockResolvedValue([]);
    mocks.query.mockResolvedValue([{ siteKey: '' }, { siteKey: 'site-a' }, { siteKey: 'site-b' }]);
    mocks.split.mockResolvedValue({ splitCount: 0, skippedCount: 0, hasMore: false });
    mocks.restore.mockResolvedValue({ restoredCount: 0, retainedCount: 0, failedCount: 0 });
    scheduler = createSessakuAutoUnitSplitScheduler();
  });
  afterEach(async () => { await scheduler.stop(); vi.useRealTimers(); vi.unstubAllEnvs(); });
  it('pauses ordinary rounds, allows priority and resumes after import', async () => {
    let busy = true;
    scheduler = createSessakuAutoUnitSplitScheduler(() => busy);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(30000);
    expect(mocks.query).not.toHaveBeenCalled();
    prioritizeSessakuAutoUnitSplit('site-a', ['abc']);
    await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.split).toHaveBeenCalledOnce();
    expect(mocks.split.mock.calls[0][0].fseibans).toEqual(['abc']);
    busy = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.split).toHaveBeenCalledTimes(3);
  });
  it('gives a new priority request its own window after the old one expired during an import', async () => {
    mocks.split.mockResolvedValue({ splitCount: 0, hasMore: true });
    scheduler = createSessakuAutoUnitSplitScheduler(() => true);
    scheduler.start();
    prioritizeSessakuAutoUnitSplit('site-a', ['abc']);
    await vi.advanceTimersByTimeAsync(11 * 60 * 1000);
    const before = mocks.split.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60 * 1000);
    expect(mocks.split).toHaveBeenCalledTimes(before);
    prioritizeSessakuAutoUnitSplit('site-a', ['abc']);
    await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.split.mock.calls.length).toBeGreaterThan(before);
  });
  it('stops waiting after two hours even if import hangs', async () => {
    scheduler = createSessakuAutoUnitSplitScheduler(() => true);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(30000);
    vi.setSystemTime(Date.now() + 7200000 - 1000);
    expect(mocks.split).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.split).toHaveBeenCalledTimes(2);
  });
  describe('empty site cache', () => {
    beforeEach(() => {
      vi.setSystemTime(new Date('2026-12-25T00:00:00Z'));
      mocks.query.mockResolvedValue([{ siteKey: 'site-a', fingerprint: 'a', seibanOrder: [' T '] },
        { siteKey: 'site-b', fingerprint: 'b', seibanOrder: ['U'] }]);
      scheduler.start();
    });
    const change = (fseiban: string) => ({ source: 'CsvDashboardRow', fseiban, previousSeenAt: null });
    const background = () => mocks.info.mock.calls.map(([entry]) => entry)
      .filter(entry => entry.event === 'sessaku_piece.auto_unit_split_background');
    it.each(['CsvDashboardRow', 'ProductionScheduleRowSeen', 'ProductionScheduleOrderSupplement',
      'ProductionScheduleProgress', 'ProductionScheduleExternalCompletion', 'ProductionScheduleGrindingPlanningBoardOverride',
      'ProductionScheduleSessakuPieceSet', 'ProductionScheduleSessakuPiece', 'ProductionScheduleSessakuPieceOpCompletion',
      'ProductionScheduleSessakuPieceOpSplit'])('shares changed seibans across both sites for %s', async source => {
      mocks.delta.mockResolvedValueOnce([{ ...change('T'), source }, change('U'),
        ...Array.from({ length: 401 }, (_, i) => change(String(i)))]);
      await vi.advanceTimersByTimeAsync(90000);
      expect(mocks.delta).toHaveBeenCalledOnce();
      expect(mocks.parents).toHaveBeenCalledOnce();
      expect(mocks.split.mock.calls.slice(2).map(([p]) => p.changedFseibans)).toEqual([new Set(['T', 'U']), new Set(['T', 'U'])]);
      for (const entry of background().slice(2)) expect(entry).toMatchObject({ sweep: 'changed', changedCount: 2 });
    });
    it.each(['unknown', 'overflow'])('falls back to full discovery for %s history', async reason => {
      const order = Array.from({ length: 401 }, (_, i) => String(i));
      mocks.query.mockResolvedValue([{ siteKey: 'site-a', fingerprint: 'a', seibanOrder: order },
        { siteKey: 'site-b', fingerprint: 'b', seibanOrder: [] }]);
      mocks.delta.mockResolvedValueOnce(reason === 'unknown' ? [{ ...change(''), source: '' }] : order.map(change));
      await vi.advanceTimersByTimeAsync(90000);
      expect(mocks.delta).toHaveBeenCalledOnce();
      expect(mocks.parents).not.toHaveBeenCalled();
      expect(mocks.split).toHaveBeenCalledTimes(4);
      for (const entry of background().slice(2)) expect(entry).toMatchObject({ sweep: 'full', fullReason: 'unknown' });
    });
    it.each(['empty', 'split', 'yield', 'incomplete'])('uses the pre-scan snapshot after a changed scan (%s)', async outcome => {
      mocks.query.mockResolvedValue([{ siteKey: 'site-a', fingerprint: 'a', seibanOrder: ['T'] }]);
      await vi.advanceTimersByTimeAsync(30000);
      mocks.delta.mockResolvedValue([change('T')]);
      mocks.snapshot.mockResolvedValue([{ snapshot: 's2' }]);
      mocks.split.mockImplementationOnce(async ({ onYield }) => {
        mocks.snapshot.mockResolvedValue([{ snapshot: 's3' }]);
        if (outcome === 'yield') onYield('human_write');
        return { splitCount: Number(outcome === 'split'), hasMore: outcome !== 'empty' };
      });
      await vi.advanceTimersByTimeAsync(outcome === 'empty' ? 120000 : 62000);
      expect(background()[1].sweep).toBe('changed');
      if (outcome === 'incomplete') expect(background()[2].sweep).toBe('full');
      else expect(mocks.delta.mock.calls.map(([snapshot]) => snapshot)).toEqual(['s1', outcome === 'empty' ? 's2' : 's1']);
    });
    it('keeps the hourly deadline through changed scans and counts misses until empty', async () => {
      mocks.query.mockResolvedValue([{ siteKey: 'site-a', fingerprint: 'a', seibanOrder: ['T', 'U', 'V', 'W'] }]);
      mocks.delta.mockResolvedValue([change('T')]);
      await vi.advanceTimersByTimeAsync(3629999);
      expect(background().at(-1).sweep).toBe('changed');
      mocks.parents.mockResolvedValueOnce([{ fseiban: 'V' }]);
      for (const f of ['U', 'U', 'V', 'W']) mocks.split.mockImplementationOnce(async ({ onSplit }) => {
        onSplit(f);
        mocks.delta.mockResolvedValue([change('U'), change('W')]);
        return { splitCount: 1, hasMore: true };
      });
      await vi.advanceTimersByTimeAsync(4001);
      expect(background().filter(e => e.fullReason === 'hourly').map(e => e.missedSplitCount)).toEqual([1, 1, 0, 0, 0]);
      expect(mocks.warn).toHaveBeenCalledTimes(2);
      expect(mocks.warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'sessaku_piece.auto_unit_split_missed',
        siteKey: 'site-a', missedSplitCount: 1, fseibans: ['U'] }), expect.any(String));
    });
    it('does not count a change made while the hourly round checked another site', async () => {
      await vi.advanceTimersByTimeAsync(3629999);
      mocks.split.mockImplementationOnce(async () => {
        mocks.delta.mockResolvedValue([change('U')]);
        return { splitCount: 0, hasMore: false };
      }).mockImplementationOnce(async ({ onSplit }) => { onSplit('U'); return { splitCount: 1, hasMore: false }; });
      await vi.advanceTimersByTimeAsync(1);
      expect(background().at(-1)).toMatchObject({ siteKey: 'site-b', fullReason: 'hourly', splitCount: 1, missedSplitCount: 0 });
      expect(mocks.warn).not.toHaveBeenCalled();
    });
    it('reports unknown hourly history and stops counting on settings changes', async () => {
      await vi.advanceTimersByTimeAsync(3629999);
      mocks.delta.mockResolvedValueOnce([{ ...change(''), source: '' }]);
      mocks.split.mockResolvedValueOnce({ splitCount: 1, hasMore: true });
      await vi.advanceTimersByTimeAsync(1);
      expect(background().at(-2)).toMatchObject({ fullReason: 'hourly', missedSplitCount: null });
      mocks.query.mockResolvedValue([{ siteKey: 'site-a', fingerprint: 'new' }]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(background().at(-1)).toMatchObject({ fullReason: 'settings' });
      expect(background().at(-1)).not.toHaveProperty('missedSplitCount');
    });
    it('rescans when the presence day changes within the same JST day', async () => {
      await vi.advanceTimersByTimeAsync(30000);
      mocks.presence.mockResolvedValue([{ sourceReceivedAt: new Date(), startedAt: new Date() }]);
      await vi.advanceTimersByTimeAsync(60000);
      expect(mocks.split).toHaveBeenCalledTimes(4);
      expect(mocks.delta).not.toHaveBeenCalled();
    });
    it('does not start a split when stopped during the change check', async () => {
      await vi.advanceTimersByTimeAsync(30000);
      expect(mocks.split).toHaveBeenCalledTimes(2);
      let answer!: (rows: unknown[]) => void;
      mocks.delta.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
      await vi.advanceTimersByTimeAsync(60000);
      const stop = scheduler.stop();
      answer([{ source: 'CsvDashboardRow', fseiban: 'T', previousSeenAt: null }]);
      await stop;
      expect(mocks.split).toHaveBeenCalledTimes(2);
    });
    it('advances a shared snapshot on skip and checks distinct snapshots separately', async () => {
      mocks.snapshot.mockResolvedValueOnce([{ snapshot: 's1' }]).mockResolvedValueOnce([{ snapshot: 's2' }])
        .mockResolvedValueOnce([{ snapshot: 's3' }]);
      await vi.advanceTimersByTimeAsync(90000);
      expect(mocks.split).toHaveBeenCalledTimes(2);
      mocks.query.mockResolvedValueOnce([{ siteKey: 'site-a', fingerprint: 'a' }]);
      await vi.advanceTimersByTimeAsync(120000);
      expect(mocks.delta.mock.calls.map(([snapshot]) => snapshot)).toEqual(['s1', 's2', 's3', 's2']);
      expect(mocks.split).toHaveBeenCalledTimes(2);
    });
    it('skips unchanged sites and picks up a change during discovery on the next sweep', async () => {
      mocks.split.mockImplementationOnce(async () => {
        mocks.query.mockResolvedValue([{ siteKey: 'site-a', fingerprint: 'changed' }, { siteKey: 'site-b', fingerprint: 'b' }]);
        return { splitCount: 0, hasMore: false };
      });
      await vi.advanceTimersByTimeAsync(150000);
      expect(mocks.split.mock.calls.map(([p]) => p.siteKey)).toEqual(['site-a', 'site-b', 'site-a']);
      expect(mocks.info).toHaveBeenCalledWith(expect.objectContaining({
        event: 'sessaku_piece.auto_unit_split_background', siteKey: 'site-b', skippedUnchanged: true
      }), expect.any(String));
    });
    it('keeps scanning only the site with pending retries', async () => {
      await vi.advanceTimersByTimeAsync(30000);
      mocks.pending.mockImplementation(site => site === 'site-b');
      await vi.advanceTimersByTimeAsync(120000);
      expect(background()[3].fullReason).toBe('pending');
      expect(mocks.split.mock.calls.map(([p]) => p.siteKey)).toEqual(['site-a', 'site-b', 'site-b', 'site-b']);
    });
    it('checks again at JST midnight', async () => {
      vi.setSystemTime(new Date('2026-12-25T14:59:00Z'));
      await vi.advanceTimersByTimeAsync(150000);
      expect(mocks.split).toHaveBeenCalledTimes(4);
    });
    it('checks one hour after discovery even with intervening skips', async () => {
      await vi.advanceTimersByTimeAsync(3629999);
      expect(mocks.split).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(mocks.split).toHaveBeenCalledTimes(4);
      expect(mocks.parents).not.toHaveBeenCalled();
      expect(background().at(-1)).toMatchObject({ sweep: 'full', fullReason: 'hourly', missedSplitCount: 0 });
    });
    it('bypasses the cache for priority and invalidates after failure and enable changes', async () => {
      await vi.advanceTimersByTimeAsync(30000);
      prioritizeSessakuAutoUnitSplit('site-a', ['T']);
      await vi.advanceTimersByTimeAsync(1000);
      expect(mocks.split.mock.calls[2][0].fseibans).toEqual(['T']);
      await vi.advanceTimersByTimeAsync(59000);
      expect(mocks.split).toHaveBeenCalledTimes(5);
      mocks.query.mockRejectedValueOnce(new Error('failed'));
      await vi.advanceTimersByTimeAsync(120000);
      expect(mocks.split).toHaveBeenCalledTimes(7);
      vi.stubEnv('SESSAKU_PIECES_CREATE_ENABLED', 'false');
      await vi.advanceTimersByTimeAsync(60000);
      expect(mocks.split).toHaveBeenCalledTimes(7);
      vi.stubEnv('SESSAKU_PIECES_CREATE_ENABLED', 'true');
      await vi.advanceTimersByTimeAsync(60000);
      expect(mocks.split).toHaveBeenCalledTimes(9);
    });
    it('never remembers a split, yield or incomplete scan as empty', async () => {
      mocks.split.mockResolvedValueOnce({ splitCount: 1, hasMore: false })
        .mockImplementationOnce(async ({ onYield }) => { onYield('human_write'); return { splitCount: 0, hasMore: false }; })
        .mockResolvedValueOnce({ splitCount: 0, hasMore: true });
      await vi.advanceTimersByTimeAsync(92000);
      expect(mocks.split.mock.calls.map(([p]) => p.siteKey)).toEqual(['site-a', 'site-b', 'site-a', 'site-b', 'site-a']);
    });
  });
  it('advances without a page, repeats hasMore quickly, then polls slowly for newly eligible lots', async () => {
    mocks.split.mockResolvedValueOnce({ splitCount: 1, skippedCount: 0, hasMore: true });
    scheduler.start(); scheduler.start();
    await vi.advanceTimersByTimeAsync(29999); expect(mocks.split).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(mocks.split).toHaveBeenCalledTimes(2);
    expect(mocks.split.mock.calls.map(([p]) => p.siteKey)).toEqual(['site-a', 'site-b']);
    expect(mocks.split.mock.calls.map(([, limits]) => limits)).toEqual(Array(2).fill({ maxLots: 1, budgetMs: 20000 }));
    await vi.advanceTimersByTimeAsync(1000); expect(mocks.split).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(59999); expect(mocks.split).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1); expect(mocks.split).toHaveBeenCalledTimes(6);
    expect(mocks.align).toHaveBeenCalledOnce();
  });
  it.each(['runner_busy', 'P2028', 'AUTO_UNIT_SPLIT_CANDIDATE_TIMEOUT', 'exception'] as const)('waits after %s instead of busy looping', async (reason) => {
    if (reason === 'exception') mocks.split.mockRejectedValue(new Error('unavailable'));
    else mocks.split.mockImplementation(async ({ onYield }) => {
      onYield(reason); return { splitCount: 0, skippedCount: 0, hasMore: true };
    });
    scheduler.start(); await vi.advanceTimersByTimeAsync(30000);
    const count = mocks.split.mock.calls.length;
    await vi.advanceTimersByTimeAsync(59999); expect(mocks.split).toHaveBeenCalledTimes(count);
    await vi.advanceTimersByTimeAsync(1); expect(mocks.split.mock.calls.length).toBeGreaterThan(count);
    expect(mocks.align).not.toHaveBeenCalled();
  });
  it('continues to all other sites after one site fails', async () => {
    mocks.query.mockResolvedValue([{ siteKey: 'failed' }, { siteKey: 'next' }, { siteKey: 'last' }]);
    mocks.split.mockRejectedValueOnce(new Error('one site failed'));
    scheduler.start(); await vi.advanceTimersByTimeAsync(30000);
    expect(mocks.split.mock.calls.map(([p]) => p.siteKey)).toEqual(['failed', 'next', 'last']);
    await vi.advanceTimersByTimeAsync(1000); expect(mocks.split).toHaveBeenCalledTimes(3);
  });
  it('coalesces wake signals, never overlaps and drains the in-flight round on stop', async () => {
    let release!: () => void;
    mocks.split.mockReturnValueOnce(new Promise(resolve => { release = () => resolve({ splitCount: 1, skippedCount: 0, hasMore: true }); }));
    scheduler.start(); wakeSessakuAutoUnitSplit(); wakeSessakuAutoUnitSplit();
    await vi.advanceTimersByTimeAsync(1000); expect(mocks.split).toHaveBeenCalledTimes(1);
    expect(mocks.align).not.toHaveBeenCalled();
    wakeSessakuAutoUnitSplit(); await vi.advanceTimersByTimeAsync(60000);
    expect(mocks.split).toHaveBeenCalledTimes(1);
    let stopped = false;
    const stop = scheduler.stop().then(() => { stopped = true; });
    await Promise.resolve(); expect(stopped).toBe(false);
    release(); await stop; expect(stopped).toBe(true);
    // Stopping leaves the mount timing to the next scheduler run.
    expect(mocks.align).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60000); expect(mocks.split).toHaveBeenCalledTimes(1);
    wakeSessakuAutoUnitSplit(); await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.split).toHaveBeenCalledTimes(1);
  });
  it('backs off zero-progress hasMore rounds up to 60 s and ignores wakes while backing off', async () => {
    mocks.split.mockResolvedValue({ splitCount: 0, skippedCount: 1, hasMore: true });
    scheduler.start(); await vi.advanceTimersByTimeAsync(30000); expect(mocks.split).toHaveBeenCalledTimes(2);
    let calls = 2;
    for (const delay of [2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
      wakeSessakuAutoUnitSplit();
      await vi.advanceTimersByTimeAsync(delay - 1); expect(mocks.split).toHaveBeenCalledTimes(calls);
      await vi.advanceTimersByTimeAsync(1); calls += 2; expect(mocks.split).toHaveBeenCalledTimes(calls);
    }
    expect(mocks.info).toHaveBeenCalledWith(expect.objectContaining({
      event: 'sessaku_piece.auto_unit_split_background_backoff', retryAfterMs: 60000 }), expect.any(String));
  });
  it('returns to the 1 s interval once any lot splits, then backs off again from 2 s', async () => {
    const rounds = [0, 0, 1, 0];
    let round = 0;
    mocks.query.mockResolvedValue([{ siteKey: 'site-a' }]);
    mocks.split.mockImplementation(async () => ({ splitCount: rounds[round++] ?? 0, skippedCount: 0, hasMore: true }));
    scheduler.start(); await vi.advanceTimersByTimeAsync(30000); expect(mocks.split).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000); expect(mocks.split).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4000); expect(mocks.split).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1000); expect(mocks.split).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1999); expect(mocks.split).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1); expect(mocks.split).toHaveBeenCalledTimes(5);
  });
  it('waits three times a splitting round before the next one, caps it at 5 min and ignores wakes meanwhile', async () => {
    mocks.query.mockResolvedValue([{ siteKey: 'site-a' }]);
    const roundMs = [8000, 8000, 200000];
    let round = 0;
    mocks.split.mockImplementation(() => round >= roundMs.length
      ? Promise.resolve({ splitCount: 0, skippedCount: 0, hasMore: false })
      : new Promise(resolve => { setTimeout(() => resolve({ splitCount: 1, skippedCount: 0, hasMore: true }), roundMs[round++]); }));
    scheduler.start(); await vi.advanceTimersByTimeAsync(30000 + 8000); expect(mocks.split).toHaveBeenCalledTimes(1);
    wakeSessakuAutoUnitSplit();
    await vi.advanceTimersByTimeAsync(23999); expect(mocks.split).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); expect(mocks.split).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(8000 + 24000); expect(mocks.split).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(200000 + 299999); expect(mocks.split).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1); expect(mocks.split).toHaveBeenCalledTimes(4);
    expect(mocks.info).toHaveBeenCalledWith(expect.objectContaining({
      event: 'sessaku_piece.auto_unit_split_background_pacing', retryAfterMs: 300000 }), expect.any(String));
  });
  it('interrupts pacing for priority, skips pacing between priority rounds and resumes the normal sweep', async () => {
    mocks.query.mockResolvedValue([{ siteKey: 'site-a' }]);
    mocks.split.mockImplementationOnce(() => new Promise(resolve => {
      setTimeout(() => resolve({ splitCount: 1, skippedCount: 0, hasMore: true }), 5000);
    })).mockImplementationOnce(() => new Promise(resolve => {
      setTimeout(() => resolve({ splitCount: 1, skippedCount: 0, hasMore: true }), 3000);
    }));
    scheduler.start();
    await vi.advanceTimersByTimeAsync(35000);
    prioritizeSessakuAutoUnitSplit('site-a', ['T', 'T']);
    await vi.advanceTimersByTimeAsync(999);
    expect(mocks.split).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.split.mock.calls[1][0]).toMatchObject({ siteKey: 'site-a', fseibans: ['T'] });
    await vi.advanceTimersByTimeAsync(4000);
    expect(mocks.split).toHaveBeenCalledTimes(3);
    expect(mocks.split.mock.calls[2][0]).toMatchObject({ siteKey: 'site-a', fseibans: ['T'] });
    expect(mocks.query).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.split).toHaveBeenCalledTimes(4);
    expect(mocks.split.mock.calls[3][0]).not.toHaveProperty('fseibans');
    expect(mocks.query).toHaveBeenCalledTimes(2);
  });
  it('resets zero-progress backoff on a priority request and retains priority after human_write', async () => {
    const more = { splitCount: 0, skippedCount: 0, hasMore: true };
    mocks.query.mockResolvedValue([{ siteKey: 'site-a' }]);
    mocks.split.mockResolvedValueOnce(more).mockImplementationOnce(async ({ onYield }) => {
      onYield('human_write');
      return more;
    });
    scheduler.start();
    await vi.advanceTimersByTimeAsync(30000);
    prioritizeSessakuAutoUnitSplit('site-a', ['T']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.split.mock.calls[1][0]).toMatchObject({ fseibans: ['T'] });
    await vi.advanceTimersByTimeAsync(1999);
    expect(mocks.split).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.split.mock.calls[2][0]).toMatchObject({ fseibans: ['T'] });
  });
  it('hands a save directly to priority with the original audit and the background budget', async () => {
    scheduler.start();
    const audit = { action: 'auto_unit_split', requestId: 'save' };
    await expect(splitSessakuUnitsForSeibans({ siteKey: 'site-a', fseibans: ['T'], audit })).resolves.toEqual({ splitCount: 0, hasMore: true });
    expect(mocks.split).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.split).toHaveBeenCalledWith(expect.objectContaining({ siteKey: 'site-a', fseibans: ['T'], audit }),
      { maxLots: 1, budgetMs: 20000 });
  });
  it('keeps priority and retries a busy priority runner with zero-progress backoff', async () => {
    const busy = async ({ onYield }: { onYield: (reason: string) => void }) => {
      onYield('runner_busy');
      return { splitCount: 0, skippedCount: 0, hasMore: true };
    };
    mocks.split.mockImplementationOnce(busy).mockImplementationOnce(busy);
    scheduler.start();
    prioritizeSessakuAutoUnitSplit('site-a', ['T']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.split).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1999);
    expect(mocks.split).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.split).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3999);
    expect(mocks.split).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.split.mock.calls.map(([params]) => params.fseibans)).toEqual([['T'], ['T'], ['T']]);
  });
  it('extends priority on progress, then returns to the normal sweep after 120 seconds without progress', async () => {
    mocks.split.mockImplementation(async ({ fseibans }) => ({ splitCount: 0, skippedCount: 0, hasMore: Boolean(fseibans) }));
    scheduler.start();
    prioritizeSessakuAutoUnitSplit('site-a', ['T']);
    await vi.advanceTimersByTimeAsync(62000);
    mocks.split.mockResolvedValueOnce({ splitCount: 1, skippedCount: 0, hasMore: true });
    await vi.advanceTimersByTimeAsync(120000);
    expect(mocks.split.mock.calls.every(([params]) => params.fseibans)).toBe(true);
    expect(mocks.restore).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.restore).toHaveBeenCalled();
    expect(mocks.split.mock.calls.some(([params]) => params.siteKey === 'site-b' && !params.fseibans)).toBe(true);
    expect(mocks.info).toHaveBeenCalledWith(expect.objectContaining({ event: 'sessaku_piece.auto_unit_split_priority_expired' }), expect.any(String));
  });
  it('hands steady priority progress back to the normal sweep after 10 minutes', async () => {
    mocks.split.mockImplementation(async ({ fseibans }) => ({ splitCount: fseibans ? 1 : 0, skippedCount: 0, hasMore: Boolean(fseibans) }));
    scheduler.start();
    prioritizeSessakuAutoUnitSplit('site-a', ['T']);
    await vi.advanceTimersByTimeAsync(599000);
    expect(mocks.restore).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.restore).toHaveBeenCalled();
  });
  it.each([['a new seiban', ['U'], true], ['the same seiban', ['T'], false]] as const)(
    'extends the priority window only for %s', async (_label, later, extended) => {
      mocks.split.mockImplementation(async ({ fseibans }) => ({ splitCount: 0, skippedCount: 0, hasMore: Boolean(fseibans) }));
      scheduler.start();
      prioritizeSessakuAutoUnitSplit('site-a', ['T']);
      await vi.advanceTimersByTimeAsync(100000);
      prioritizeSessakuAutoUnitSplit('site-a', later);
      await vi.advanceTimersByTimeAsync(21000);
      expect(mocks.restore).toHaveBeenCalledTimes(extended ? 0 : 1);
      await vi.advanceTimersByTimeAsync(100000);
      expect(mocks.restore).toHaveBeenCalled();
    });
  it('does not prioritize a save when split creation is disabled', async () => {
    vi.stubEnv('SESSAKU_PIECES_CREATE_ENABLED', 'false');
    scheduler.start();
    await expect(splitSessakuUnitsForSeibans({ siteKey: 'site-a', fseibans: ['T'] })).resolves.toEqual({ splitCount: 0, hasMore: false });
    await vi.advanceTimersByTimeAsync(30000);
    expect(mocks.split).not.toHaveBeenCalled();
  });
  it('logs a priority runner failure and retries independently of the save', async () => {
    const error = new Error('unavailable');
    mocks.split.mockRejectedValueOnce(error);
    scheduler.start();
    await expect(splitSessakuUnitsForSeibans({ siteKey: 'site-a', fseibans: ['T'] })).resolves.toEqual({ splitCount: 0, hasMore: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.warn).toHaveBeenCalledWith(expect.objectContaining({ err: error }), expect.any(String));
    await vi.advanceTimersByTimeAsync(60000);
    expect(mocks.split.mock.calls[1][0]).toMatchObject({ fseibans: ['T'] });
  });
  it('restores in paged rounds and logs the sweep when creation is disabled', async () => {
    wakeSessakuAutoUnitSplit(); await vi.advanceTimersByTimeAsync(60000);
    expect(mocks.restore).not.toHaveBeenCalled();
    mocks.restore.mockResolvedValueOnce({ restoredCount: 4, retainedCount: 1, failedCount: 0, nextCursor: 'page-1' })
      .mockResolvedValueOnce({ restoredCount: 1, retainedCount: 1, failedCount: 0 });
    vi.stubEnv('SESSAKU_PIECES_CREATE_ENABLED', 'false'); scheduler.start();
    wakeSessakuAutoUnitSplit(); await vi.advanceTimersByTimeAsync(31000);
    expect(mocks.restore.mock.calls).toEqual([[undefined], ['page-1']]);
    expect(mocks.info).toHaveBeenCalledWith({
      event: 'sessaku_piece.grinding_restore_sweep', restoredCount: 5, retainedCount: 2, failedCount: 0
    }, expect.any(String));
    expect(mocks.query).not.toHaveBeenCalled(); expect(mocks.split).not.toHaveBeenCalled();
  });
  it('reruns the sweep after a wake that arrived while an empty sweep was running', async () => {
    mocks.split.mockImplementationOnce(async () => { wakeSessakuAutoUnitSplit(); return { splitCount: 0, skippedCount: 0, hasMore: false }; });
    scheduler.start(); await vi.advanceTimersByTimeAsync(30000);
    expect(mocks.split).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000); expect(mocks.split).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(59999); expect(mocks.split).toHaveBeenCalledTimes(4);
  });
  it('runs the normal sweep at its due time after a priority round skipped it', async () => {
    scheduler.start(); await vi.advanceTimersByTimeAsync(30000);
    expect(mocks.split).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10000);
    prioritizeSessakuAutoUnitSplit('site-a', ['T']); await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.split).toHaveBeenCalledTimes(3);
    expect(mocks.split.mock.calls[2][0]).toMatchObject({ siteKey: 'site-a', fseibans: ['T'] });
    await vi.advanceTimersByTimeAsync(47999); expect(mocks.split).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1); expect(mocks.split).toHaveBeenCalledTimes(5);
  });
  it('treats a retained-only restore page as progress instead of backing off', async () => {
    mocks.restore.mockResolvedValueOnce({ restoredCount: 0, retainedCount: 5, failedCount: 0, nextCursor: 'page-1' })
      .mockResolvedValueOnce({ restoredCount: 0, retainedCount: 1, failedCount: 0 });
    vi.stubEnv('SESSAKU_PIECES_CREATE_ENABLED', 'false'); scheduler.start();
    await vi.advanceTimersByTimeAsync(31000);
    expect(mocks.restore.mock.calls).toEqual([[undefined], ['page-1']]);
    expect(mocks.info).not.toHaveBeenCalledWith(expect.objectContaining({
      event: 'sessaku_piece.auto_unit_split_background_backoff' }), expect.any(String));
    expect(mocks.info).not.toHaveBeenCalledWith(expect.objectContaining({
      event: 'sessaku_piece.grinding_restore_sweep' }), expect.any(String));
  });
});
