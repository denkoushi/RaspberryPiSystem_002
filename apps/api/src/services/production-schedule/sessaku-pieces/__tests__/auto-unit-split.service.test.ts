import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
const mocks = vi.hoisted(() => ({ split: vi.fn(), batch: vi.fn(), items: [] as GrindingPlanningBoardItem[], query: vi.fn(),
  transaction: vi.fn(), tryLock: vi.fn(), timeout: vi.fn(), state: vi.fn(), ensureState: vi.fn(), policy: vi.fn(), capacity: vi.fn(), details: vi.fn(), overrides: vi.fn(), ranks: vi.fn(), warn: vi.fn(), sets: vi.fn(), history: vi.fn(), projection: vi.fn(), rows: vi.fn(), mark: vi.fn(), audit: vi.fn(), callLog: vi.fn(), execute: vi.fn() }));
vi.mock('../../../../lib/prisma.js', () => ({ prisma: {
  csvDashboardIngestRun: { findMany: async () => [] },
  $transaction: mocks.transaction,
  $queryRaw: mocks.query,
  productionScheduleGrindingPlanningBoardProcessState: { findUnique: mocks.state },
  productionScheduleSessakuPieceHistory: { findMany: mocks.history, createMany: mocks.mark },
  productionScheduleSessakuPieceSet: { findMany: mocks.sets }
} }));
vi.mock('../../../../lib/logger.js', () => ({ logger: { warn: mocks.warn, info: vi.fn(), child: () => ({ info: mocks.callLog }) } }));
vi.mock('../../grinding-planning-board/state.js', () => ({
  ensurePlanningBoardState: mocks.ensureState, stateOrder: (state: { seibanOrder: string[] }) => state.seibanOrder
}));
vi.mock('../../grinding-planning-board/source.js', () => ({ readWinnerRowsByFseibans: mocks.rows, readRowDetails: mocks.details,
  readOverrides: mocks.overrides, readRanks: mocks.ranks }));
vi.mock('../piece-key.js', async (importOriginal) => ({ ...await importOriginal<typeof import('../piece-key.js')>(), readSessakuPieceSets: mocks.sets }));
vi.mock('../../grinding-planning-board-projection.js', async (importOriginal) => ({ ...await importOriginal<typeof import('../../grinding-planning-board-projection.js')>(), projectGrindingPlanningBoard: mocks.projection }));
vi.mock('../../grinding-planning-board-resource-capacity.service.js', () => ({ getGrindingPlanningBoardResourceCapacity: mocks.capacity }));
vi.mock('../../policies/resource-category-policy.service.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../policies/resource-category-policy.service.js')>(), getResourceCategoryPolicy: mocks.policy, isProductionScheduleCuttingResourceCd: (cd: string) => cd !== '305' }));
vi.mock('../sessaku-pieces.service.js', () => ({ splitSessakuPieces: mocks.split,
  runAutoUnitSplitBatch: mocks.batch,
  runAutoUnitSplitLot: async (work: () => Promise<unknown>) => work() }));
vi.mock('../piece-audit.js', async () => ({ runSessakuPieceOperation: mocks.audit,
  pieceTimingStage: new (await import('node:async_hooks')).AsyncLocalStorage() }));
vi.mock('../piece-grinding-restore.js', () => ({ restoreGrindingLaterPieceSets: async () => ({ restoredCount: 0, retainedCount: 0, failedCount: 0 }) }));
vi.mock('../../grinding-planning-board/mount-auto-completion.js', () => ({ alignPlanningBoardMountTimingForActiveSites: vi.fn() }));
import { autoSplitSessakuUnits as runProductionAutoSplit, autoUnitSplitCandidates, AUTO_UNIT_SPLIT_MAX_LOTS, AUTO_UNIT_SPLIT_MAX_LOCK_PARENTS, AUTO_UNIT_SPLIT_SCAN_WINDOW,
  AUTO_UNIT_SPLIT_BUDGET_MS as PRODUCTION_BUDGET_MS, AUTO_UNIT_SPLIT_FIRST_LOT_GRACE_MS, AUTO_UNIT_SPLIT_RUNNER_MARGIN_MS,
  hasPendingAutoSplitInputs, AUTO_UNIT_SPLIT_RUNNER_TIMEOUT_MS as PRODUCTION_RUNNER_TIMEOUT_MS } from '../auto-unit-split.service.js';
import { createSessakuAutoUnitSplitScheduler, splitSessakuUnitsForSeibans } from '../auto-unit-split.scheduler.js';
import { Prisma } from '@prisma/client';
import { sessakuPieceConflict, sessakuPieceParentItemId } from '../piece-key.js';
import { ApiError } from '../../../../lib/errors.js';

const serializationConflict = () =>
  new Prisma.PrismaClientKnownRequestError('serialization', { code: 'P2034', clientVersion: 'test' });
// Existing deadline edge cases use explicit small limits; production-budget coverage uses the service default.
const AUTO_UNIT_SPLIT_BUDGET_MS = 3000;
const AUTO_UNIT_SPLIT_RUNNER_TIMEOUT_MS = 10000;
const autoSplitSessakuUnits = (params: Parameters<typeof runProductionAutoSplit>[0],
  limits = { maxLots: AUTO_UNIT_SPLIT_MAX_LOTS, budgetMs: AUTO_UNIT_SPLIT_BUDGET_MS }) => runProductionAutoSplit(params, limits);

const item = (patch: Partial<GrindingPlanningBoardItem> = {}): GrindingPlanningBoardItem => ({
  itemId: 'row:one', kind: 'row', fseiban: 'S', fhincd: 'PART', processOrder: '10', originalResourceCd: '021', effectiveResourceCd: '021',
  plannedQuantity: 3, itemRevision: 'a'.repeat(64), isCompleted: false, sourceRowId: 'source', ...patch
} as GrindingPlanningBoardItem);
const sqlExcludedParents = (sql: { sql: string; values: unknown[] }) => {
  const index = sql.sql.lastIndexOf('<> ALL(?::text[])');
  return new Set<string>((index < 0 ? [] : sql.values[sql.sql.slice(0, index).split('?').length - 1] as string[])
    .filter((value) => value.startsWith('row:')));
};
const candidatePageSize = AUTO_UNIT_SPLIT_MAX_LOTS + 1;
const capacity = { dailyHoursByResource: {}, runsThroughBreaksResources: [] };
const candidates = (items: GrindingPlanningBoardItem[]) => autoUnitSplitCandidates(items, capacity, (cd) => cd !== '305');

describe('automatic unit split', () => {
  beforeEach(() => {
    vi.resetAllMocks(); vi.stubEnv('SESSAKU_PIECES_CREATE_ENABLED', 'true'); mocks.items = [];
    mocks.audit.mockImplementation(async (audit, callback) => await callback(audit) ?? { pieceSetVersion: 1 });
    mocks.transaction.mockImplementation(async (callback) => callback({
      $queryRaw: (sql: { sql?: string } | TemplateStringsArray, ...values: unknown[]) => Array.isArray(sql)
        ? sql.join('').includes('pg_blocking_pids') ? Promise.resolve([{ waiting: false }]) : sql.join('').includes('set_config') ? mocks.timeout(sql, ...values) : mocks.tryLock(sql, ...values)
        : mocks.query(sql),
      $executeRaw: (sql: TemplateStringsArray) => { mocks.execute(sql.join('')); return Promise.resolve(0); },
      csvDashboardIngestRun: { findMany: async () => [] },
      productionScheduleGrindingPlanningBoardProcessState: { findUnique: mocks.state },
      productionScheduleSessakuPieceSet: { findMany: mocks.sets },
      productionScheduleSessakuPieceHistory: { findMany: mocks.history }
    }));
    mocks.batch.mockImplementation(async (_tx, _ids, work) => work([...new Set(mocks.items.map((item) => item.parentItemId ?? item.itemId))]));
    mocks.state.mockResolvedValue({ seibanOrder: ['S'] });
    mocks.policy.mockResolvedValue({ grindingResourceCds: ['305'], cuttingExcludedResourceCds: [] });
    mocks.capacity.mockResolvedValue({}); mocks.details.mockResolvedValue(new Map());
    mocks.overrides.mockResolvedValue(new Map()); mocks.ranks.mockResolvedValue({ rows: new Map() });
    vi.spyOn(performance, 'now').mockReturnValue(0);
    mocks.tryLock.mockResolvedValue([{ acquired: true }]); mocks.query.mockResolvedValue([{ id: 'source', fseiban: 'S' }]);
    mocks.sets.mockResolvedValue(new Map()); mocks.history.mockResolvedValue([]); mocks.rows.mockResolvedValue([]);
    mocks.projection.mockImplementation(() => ({ items: mocks.items }));
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  it('runs candidate SQL once for unchanged empty sweeps and again after a change', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-12-25T00:00:00Z'));
    let changed = false;
    mocks.batch.mockImplementation(async (_tx, ids, work) => work(await ids()));
    const discovery = vi.fn().mockResolvedValue([]);
    mocks.query.mockImplementation(sql => {
      if (Array.isArray(sql)) {
        if (sql[0].includes('pg_current_snapshot')) return [{ snapshot: 's1' }];
        return changed ? [{ source: 'CsvDashboardRow', fseiban: 'S', previousSeenAt: null }] : [];
      }
      if (sql.sql.includes('WITH downstream')) return [];
      return sql.sql.includes('WITH RECURSIVE overrides AS') ? [{ siteKey: 'empty-site', fingerprint: 'same', seibanOrder: ['S'] }] : discovery(sql);
    });
    const scheduler = createSessakuAutoUnitSplitScheduler();
    try {
      scheduler.start();
      await vi.advanceTimersByTimeAsync(90000);
      expect(discovery).toHaveBeenCalledOnce();
      expect(discovery.mock.calls[0][0].sql).toContain('splittable_rows');
      changed = true;
      await vi.advanceTimersByTimeAsync(60000);
      expect(discovery).toHaveBeenCalledTimes(2);
    } finally {
      await scheduler.stop();
      vi.useRealTimers();
    }
  });
  it('allows a 5600ms lot with the production budget', async () => {
    mocks.items = [item()];
    mocks.split.mockImplementation(async ({ deadline }) => {
      vi.mocked(performance.now).mockReturnValue(5600);
      if (performance.now() >= deadline) throw new ApiError(409, 'budget', undefined, 'AUTO_UNIT_SPLIT_BUDGET');
      return { pieceSetVersion: 1 };
    });
    expect(PRODUCTION_BUDGET_MS).toBe(20000);
    expect(PRODUCTION_RUNNER_TIMEOUT_MS).toBeGreaterThan(PRODUCTION_BUDGET_MS + AUTO_UNIT_SPLIT_RUNNER_MARGIN_MS);
    expect(await runProductionAutoSplit({ siteKey: 'pi5-budget' })).toMatchObject({ splitCount: 1 });
  });
  it.each([
    ['AUTO_UNIT_SPLIT_BUDGET', 'AUTO_UNIT_SPLIT_BUDGET'],
    ['AUTO_UNIT_SPLIT_YIELD', 'human_write']
  ])('retries the same lot in the next priority round after %s', async (code, reason) => {
    mocks.items = [item()];
    mocks.query.mockImplementation(async sql => sqlExcludedParents(sql).has('row:one')
      ? [] : [{ id: 'source', fseiban: 'S', parentId: 'row:one' }]);
    mocks.split.mockRejectedValueOnce(new ApiError(409, 'yield', undefined, code)).mockResolvedValue({ pieceSetVersion: 1 });
    const params = { siteKey: `save-retry-${code}`, fseibans: ['S'] };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const scheduler = createSessakuAutoUnitSplitScheduler();
    scheduler.start();
    try {
      expect(await splitSessakuUnitsForSeibans(params)).toEqual({ splitCount: 0, hasMore: true });
      expect(mocks.transaction).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(mocks.warn.mock.calls.some(([entry]) => entry.event === 'sessaku_piece.auto_unit_split_deferred')).toBe(false);
      expect(mocks.callLog).toHaveBeenLastCalledWith(expect.objectContaining({ yieldReason: reason }), expect.any(String));
      await vi.advanceTimersByTimeAsync(2000);
      expect(mocks.callLog).toHaveBeenLastCalledWith(expect.objectContaining({ processedLotCount: 1 }), expect.any(String));
      expect(mocks.split.mock.calls.map(([lot]) => lot.parentItemId)).toEqual(['row:one', 'row:one']);
    } finally {
      await scheduler.stop();
      vi.useRealTimers();
    }
  });
  it('commits one lot per priority transaction with the full background budget', async () => {
    mocks.items = [item(), item({ itemId: 'row:two', sourceRowId: 'two', fhincd: 'TWO' }),
      item({ itemId: 'row:three', sourceRowId: 'three', fhincd: 'THREE' })];
    mocks.query.mockImplementation(async () => mocks.items.map(row => ({ id: row.sourceRowId, fseiban: 'S', parentId: row.itemId })));
    const transaction = mocks.transaction.getMockImplementation()!;
    const lotsPerTransaction: string[][] = [];
    mocks.transaction.mockImplementation(async (work, options) => {
      const firstCall = mocks.split.mock.calls.length;
      const result = await transaction(work, options);
      const splitCalls = mocks.split.mock.calls.slice(firstCall);
      lotsPerTransaction.push(splitCalls.map(([lot]) => lot.parentItemId));
      mocks.items = mocks.items.filter(row => !splitCalls.some(([lot]) => lot.parentItemId === row.itemId));
      vi.mocked(performance.now).mockReturnValue(performance.now() + 3900);
      return result;
    });
    mocks.split.mockResolvedValue({ pieceSetVersion: 1 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const scheduler = createSessakuAutoUnitSplitScheduler();
    scheduler.start();
    try {
      expect(await splitSessakuUnitsForSeibans({ siteKey: 'save-transactions', fseibans: ['S'] })).toEqual({ splitCount: 0, hasMore: true });
      await vi.advanceTimersByTimeAsync(2000);
      expect(lotsPerTransaction).toEqual([['row:one'], ['row:two']]);
      expect(mocks.transaction.mock.calls.map(([, options]) => options)).toEqual([
        { timeout: 27000, maxWait: 1000 }, { timeout: 27000, maxWait: 1000 }
      ]);
    } finally {
      await scheduler.stop();
      vi.useRealTimers();
    }
  });
  it.each(['AUTO_UNIT_SPLIT_YIELD', 'AUTO_UNIT_SPLIT_BUDGET', 'SPLIT_FAILED', 'P2028'])(
    'defers a %s head, progresses the tail and retries after expiry', async (code) => {
      const head = item();
      const tail = item({ itemId: 'row:backoff-tail', sourceRowId: 'backoff-tail', fhincd: 'TAIL' });
      const rows = [head, tail].map(row => ({ id: row.sourceRowId, fseiban: 'S', parentId: row.itemId, inputVersion: 'backoff-v1' }));
      mocks.query.mockImplementation(async sql => rows.filter(row => !sqlExcludedParents(sql).has(row.parentId)));
      mocks.items = [head, tail];
      mocks.split.mockImplementation(async ({ parentItemId }) => {
        if (parentItemId === head.itemId) throw new ApiError(code === 'SPLIT_FAILED' ? 500 : 409, 'head failure', undefined, code);
        return { pieceSetVersion: 1 };
      });
      await autoSplitSessakuUnits({ siteKey: `backoff-${code}` }).catch(() => undefined);
      expect(hasPendingAutoSplitInputs(`backoff-${code}`)).toBe(true);
      mocks.split.mockClear();
      await autoSplitSessakuUnits({ siteKey: `backoff-${code}` });
      expect(mocks.split.mock.calls.map(([p]) => p.parentItemId)).toContain(tail.itemId);
      expect(mocks.split.mock.calls.map(([p]) => p.parentItemId)).not.toContain(head.itemId);
      vi.mocked(performance.now).mockReturnValue(code === 'AUTO_UNIT_SPLIT_YIELD' ? 30000 : 180000);
      mocks.split.mockClear();
      mocks.split.mockResolvedValue({ pieceSetVersion: 1 });
      await autoSplitSessakuUnits({ siteKey: `backoff-${code}` });
      expect(mocks.split.mock.calls.map(([p]) => p.parentItemId)).toContain(head.itemId);
    });
  it.each(['P2034', 'SOURCE_ITEM_MISSING', 'STALE_SESSAKU_PIECES'])(
    'defers a slow %s conflict that consumes the round instead of starving the tail', async code => {
      const rows = [item(), item({ itemId: 'row:slow-conflict-tail', sourceRowId: 'slow-conflict-tail', fhincd: 'TAIL' })];
      mocks.items = rows;
      mocks.query.mockImplementation(async sql => rows.filter(row => !sqlExcludedParents(sql).has(row.itemId))
        .map(row => ({ id: row.sourceRowId, fseiban: 'S', parentId: row.itemId, inputVersion: 'v1' })));
      mocks.split.mockImplementationOnce(async () => {
        vi.mocked(performance.now).mockReturnValue(3000);
        throw code === 'P2034' ? serializationConflict() : new ApiError(409, 'slow conflict', undefined, code);
      });
      await autoSplitSessakuUnits({ siteKey: `slow-conflict-${code}` });
      mocks.split.mockClear();
      expect(await autoSplitSessakuUnits({ siteKey: `slow-conflict-${code}` })).toMatchObject({ splitCount: 1 });
      expect(mocks.split).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ parentItemId: rows[1].itemId }));
    });
  it('doubles human-write backoff from 30 seconds to a five-minute cap and resets after success', async () => {
    mocks.items = [item()];
    mocks.query.mockImplementation(async sql => sqlExcludedParents(sql).has('row:one') ? [] : [{ id: 'source', fseiban: 'S', parentId: 'row:one' }]);
    mocks.split.mockRejectedValue(new ApiError(409, 'yield', undefined, 'AUTO_UNIT_SPLIT_YIELD'));
    let now = 0;
    for (const delay of [30000, 60000, 120000, 240000, 300000, 300000]) {
      await autoSplitSessakuUnits({ siteKey: 'yield-escalation' });
      expect(mocks.warn).toHaveBeenLastCalledWith(expect.objectContaining({ retryAfterMs: delay }), expect.any(String));
      now += delay - 1; vi.mocked(performance.now).mockReturnValue(now);
      const attempts = mocks.split.mock.calls.length;
      await autoSplitSessakuUnits({ siteKey: 'yield-escalation' });
      expect(mocks.split).toHaveBeenCalledTimes(attempts);
      vi.mocked(performance.now).mockReturnValue(++now);
    }
    mocks.split.mockResolvedValueOnce({ pieceSetVersion: 1 });
    await autoSplitSessakuUnits({ siteKey: 'yield-escalation' });
    mocks.split.mockRejectedValueOnce(new ApiError(409, 'yield', undefined, 'AUTO_UNIT_SPLIT_YIELD'));
    await autoSplitSessakuUnits({ siteKey: 'yield-escalation' });
    expect(mocks.warn).toHaveBeenLastCalledWith(expect.objectContaining({ retryAfterMs: 30000 }), expect.any(String));
  });
  it.each(['AUTO_UNIT_SPLIT_YIELD', 'P2028', 'FLUSH_FAILED'])(
    'retains per-lot backoff after the final batch flush rolls back (%s)', async code => {
      mocks.items = [item()];
      mocks.query.mockImplementation(async sql => sqlExcludedParents(sql).has('row:one') ? [] : [{ id: 'source', fseiban: 'S', parentId: 'row:one' }]);
      const original = mocks.batch.getMockImplementation()!;
      mocks.batch.mockImplementationOnce(async (...args) => {
        await original(...args); throw new ApiError(409, 'flush failed', undefined, code);
      });
      await autoSplitSessakuUnits({ siteKey: `flush-backoff-${code}` }).catch(() => undefined);
      mocks.split.mockClear();
      expect(await autoSplitSessakuUnits({ siteKey: `flush-backoff-${code}` })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: false });
      expect(mocks.split).not.toHaveBeenCalled();
      vi.mocked(performance.now).mockReturnValue(code === 'AUTO_UNIT_SPLIT_YIELD' ? 30000 : 180000);
      await autoSplitSessakuUnits({ siteKey: `flush-backoff-${code}` });
      expect(mocks.split).toHaveBeenCalledOnce();
    });
  it('excludes a held set in the TS predicate before calling split', async () => {
    const set = { id: 'held', fseiban: 'S', fhincd: 'PART', fsigencd: '021', fkojun: '10', productNo: '',
      autoUnitSplitHeldAt: new Date(), pieces: [] };
    mocks.sets.mockResolvedValue(new Map([['held', set]]));
    mocks.items = [item({ itemId: sessakuPieceParentItemId(set) })];
    expect(await autoSplitSessakuUnits({ siteKey: 'held-ts' })).toMatchObject({ splitCount: 0 });
    expect(mocks.split).not.toHaveBeenCalled();
  });
  it.each([2, 50])('accepts the default enabled resources and quantity %s', (plannedQuantity) => {
    expect(candidates([item({ plannedQuantity })])).toHaveLength(1);
    expect(candidates([item({ effectiveResourceCd: '022', plannedQuantity })])).toHaveLength(1);
  });
  it.each([
    { originalResourceCd: '305' }, { effectiveResourceCd: '305' }, { fseiban: '********' }, { fseiban: ' ******** ' },
    { fseiban: '' }, { fhincd: '' }, { processOrder: '' }, { isCompleted: true }, { isLaterProcess: true },
    { quantityWarning: 'INVALID_PLANNED_QUANTITY' }, { quantityWarning: 'COMPLETED_QUANTITY_EXCEEDS_PLAN' },
    { plannedQuantity: null }, { plannedQuantity: 1 }, { plannedQuantity: 51 }, { plannedQuantity: 2.5 }, { plannedQuantity: NaN },
    { kind: 'piece', sourcePieceId: 'source' }
  ] as Partial<GrindingPlanningBoardItem>[])('excludes ineligible lots %j', (patch) => {
    expect(candidates([item(patch)])).toHaveLength(0);
  });
  it('excludes an expanded parent by child parent IDs while accepting an empty manual set', () => {
    const parent = item({ pieceSetVersion: 1 });
    const piece = item({ itemId: 'piece:unit', kind: 'piece', parentItemId: parent.itemId, pieceSetVersion: 1, plannedQuantity: 1 });
    expect(candidates([parent, piece])).toEqual([]);
    expect(candidates([parent])).toEqual([parent]);
  });
  it('uses effective resource overrides and explicit resource flags', () => {
    const settings = { ...capacity, unitSplitEnabledByResource: { '021': false, '999': true } };
    expect(autoUnitSplitCandidates([item()], settings, () => true)).toHaveLength(0);
    expect(autoUnitSplitCandidates([item({ originalResourceCd: '022', effectiveResourceCd: '999' })], settings, () => true)).toHaveLength(1);
    expect(candidates([item({ originalResourceCd: '999', effectiveResourceCd: '021' })])).toHaveLength(1);
  });
  it('excludes later rows even when they have no PieceSet yet', () => {
    const first = item({ processOrder: '010' });
    const second = item({ itemId: 'later', processOrder: '20' });
    expect(candidates([second, first])).toEqual([first]);
    expect(candidates([first, item({ itemId: 'same-order', processOrder: '10' })])).toHaveLength(2);
  });
  it('passes unit quantities and authenticated audit through the existing split, then does nothing on a second call', async () => {
    mocks.items = [item()];
    mocks.split.mockImplementation(async () => { mocks.items = [item({ kind: 'piece', parentItemId: 'row:one', pieceId: 'unit', plannedQuantity: 1, pieceSetVersion: 1 })]; });
    expect(await autoSplitSessakuUnits({ siteKey: 'site' })).toEqual({ splitCount: 1, skippedCount: 0, hasMore: false });
    expect(mocks.execute).toHaveBeenCalledWith('SET LOCAL jit = off');
    expect(mocks.split).toHaveBeenCalledWith(expect.objectContaining({ siteKey: 'site', expectedPieceSetVersion: 0,
      quantities: [1, 1, 1], autoUnitSplit: true, audit: expect.objectContaining({ action: 'auto_unit_split_lot' }) }));
    expect(await autoSplitSessakuUnits({ siteKey: 'site' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: false });
    expect(mocks.split).toHaveBeenCalledTimes(1);
  });
  it('includes waiter probe count and time in the completed call log', async () => {
    mocks.items = [item()];
    mocks.split.mockResolvedValue({});
    await autoSplitSessakuUnits({ siteKey: 'site' });
    expect(mocks.callLog).toHaveBeenCalledWith(expect.objectContaining({
      event: 'sessaku_piece.auto_unit_split_call', yieldCheckCount: 2, yieldCheckMs: 0
    }), expect.any(String));
  });
  it('records zero-based lot indexes, call elapsed time and messages for skipped lots', async () => {
    vi.mocked(performance.now).mockReturnValue(100);
    mocks.items = [item(), item({ itemId: 'row:two', fhincd: 'TWO' }), item({ itemId: 'row:three', fhincd: 'THREE' })];
    mocks.rows.mockImplementation(async () => { vi.mocked(performance.now).mockReturnValue(200); return []; });
    mocks.split.mockImplementationOnce(async () => {
      vi.mocked(performance.now).mockReturnValue(250);
      throw new ApiError(409, 'stale first lot', undefined, 'STALE_SESSAKU_PIECES');
    }).mockImplementationOnce(async () => {
      vi.mocked(performance.now).mockReturnValue(400);
      throw new ApiError(409, 'invalid second lot', undefined, 'PIECE_QUANTITY_CONFLICT');
    }).mockResolvedValue({ pieceSetVersion: 1 });
    expect(await autoSplitSessakuUnits({ siteKey: 'skip-log' })).toEqual({ splitCount: 1, skippedCount: 2, hasMore: true });
    expect(mocks.warn.mock.calls.map(([entry]) => entry)).toEqual([
      expect.objectContaining({ event: 'sessaku_piece.auto_unit_split_skipped', parentItemId: 'row:one',
        lotIndex: 0, elapsedMs: 150, code: 'STALE_SESSAKU_PIECES', message: 'stale first lot' }),
      expect.objectContaining({ event: 'sessaku_piece.auto_unit_split_skipped', parentItemId: 'row:two',
        lotIndex: 1, elapsedMs: 300, code: 'PIECE_QUANTITY_CONFLICT', message: 'invalid second lot' })
    ]);
    expect(mocks.callLog).toHaveBeenCalledWith(expect.objectContaining({
      errorCode: null, errorMessage: null, failedParentItemId: null, yieldReason: null
    }), expect.any(String));
  });
  it.each([
    { kind: 'server ApiError', error: new ApiError(500, 'split failed', undefined, 'SPLIT_FAILED'), code: 'SPLIT_FAILED' },
    { kind: 'uncoded server ApiError', error: new ApiError(500, 'unexpected failure'), code: 'error' }
  ])('records the active lot and error when rethrowing a $kind', async ({ error, code }) => {
    mocks.items = [item(), item({ itemId: 'row:two', fhincd: 'TWO' })];
    mocks.split.mockResolvedValueOnce({ pieceSetVersion: 1 }).mockImplementationOnce(async () => {
      vi.mocked(performance.now).mockReturnValue(500);
      throw error;
    });
    await expect(autoSplitSessakuUnits({ siteKey: 'rethrow-log' })).rejects.toBe(error);
    expect(mocks.callLog).toHaveBeenCalledWith(expect.objectContaining({
      event: 'sessaku_piece.auto_unit_split_call', errorCode: code, errorMessage: error.message,
      failedParentItemId: 'row:two', yieldReason: code, processedLotCount: 0
    }), expect.any(String));
  });
  it('records the budget error and failed lot when returning after a lot deadline', async () => {
    const error = new ApiError(409, '自動分割の時間予算を超えました', undefined, 'AUTO_UNIT_SPLIT_BUDGET');
    mocks.items = [item(), item({ itemId: 'row:two', fhincd: 'TWO' })];
    mocks.split.mockResolvedValueOnce({ pieceSetVersion: 1 }).mockImplementationOnce(async () => {
      vi.mocked(performance.now).mockReturnValue(3000);
      throw error;
    });
    expect(await autoSplitSessakuUnits({ siteKey: 'lot-budget-log' })).toEqual({ splitCount: 1, skippedCount: 1, hasMore: true });
    expect(mocks.warn).toHaveBeenCalledWith(expect.objectContaining({
      event: 'sessaku_piece.auto_unit_split_skipped', lotIndex: 1, elapsedMs: 3000, message: error.message
    }), expect.any(String));
    expect(mocks.callLog).toHaveBeenCalledWith(expect.objectContaining({
      event: 'sessaku_piece.auto_unit_split_call', errorCode: error.code, errorMessage: error.message,
      failedParentItemId: 'row:two', yieldReason: 'AUTO_UNIT_SPLIT_BUDGET', totalMs: 3000, processedLotCount: 1
    }), expect.any(String));
  });
  it.each(['AUTO_UNIT_SPLIT_BUSY', 'AUTO_UNIT_SPLIT_YIELD', 'P2028'])(
    'records the active lot and error when returning after %s', async (code) => {
      const error = new ApiError(409, `stopped: ${code}`, undefined, code);
      mocks.items = [item(), item({ itemId: 'row:two', fhincd: 'TWO' })];
      mocks.split.mockResolvedValueOnce({ pieceSetVersion: 1 }).mockRejectedValueOnce(error);
      expect(await autoSplitSessakuUnits({ siteKey: `return-log-${code}` })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: true });
      expect(mocks.callLog).toHaveBeenCalledWith(expect.objectContaining({
        event: 'sessaku_piece.auto_unit_split_call', errorCode: code, errorMessage: error.message,
        failedParentItemId: 'row:two', yieldReason: code === 'P2028' ? code : 'human_write', processedLotCount: 0
      }), expect.any(String));
    });
  it('records a null failed lot when the runner deadline expires before lot processing', async () => {
    mocks.items = [item()];
    mocks.rows.mockImplementation(async () => { vi.mocked(performance.now).mockReturnValue(AUTO_UNIT_SPLIT_RUNNER_TIMEOUT_MS); return []; });
    expect(await autoSplitSessakuUnits({ siteKey: 'pre-lot-budget-log' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: true });
    expect(mocks.callLog).toHaveBeenCalledWith(expect.objectContaining({
      event: 'sessaku_piece.auto_unit_split_call', errorCode: 'AUTO_UNIT_SPLIT_BUDGET', errorMessage: '自動分割の時間予算を超えました',
      failedParentItemId: null, yieldReason: 'AUTO_UNIT_SPLIT_BUDGET', totalMs: AUTO_UNIT_SPLIT_RUNNER_TIMEOUT_MS
    }), expect.any(String));
    expect(mocks.split).not.toHaveBeenCalled();
  });
  it.each([serializationConflict(),
    new ApiError(409, 'missing', undefined, 'SOURCE_ITEM_MISSING'), new ApiError(409, 'referenced', undefined, 'PIECE_REFERENCED')])(
    'reports zero progress with hasMore and no deferral for a fast %s, so every background round retries the same lot', async (error) => {
      mocks.items = [item()];
      mocks.query.mockResolvedValue([{ id: 'source', fseiban: 'S', parentId: item().itemId, inputVersion: 'v1' }]);
      mocks.split.mockRejectedValue(error);
      const onYield = vi.fn();
      for (let round = 0; round < 3; round += 1) {
        expect(await autoSplitSessakuUnits({ siteKey: 'fast-failure', onYield }, { maxLots: 1, budgetMs: PRODUCTION_BUDGET_MS }))
          .toEqual({ splitCount: 0, skippedCount: 1, hasMore: true });
      }
      expect(mocks.split).toHaveBeenCalledTimes(3);
      expect(onYield).not.toHaveBeenCalled();
    });
  it('reports zero progress with hasMore and no deferral when the budget ends before a lot is chosen', async () => {
    mocks.items = [item()];
    mocks.rows.mockImplementation(async () => { vi.mocked(performance.now).mockReturnValue(PRODUCTION_RUNNER_TIMEOUT_MS); return []; });
    const onYield = vi.fn();
    expect(await autoSplitSessakuUnits({ siteKey: 'pre-lot-budget-repeat', onYield }, { maxLots: 1, budgetMs: PRODUCTION_BUDGET_MS }))
      .toEqual({ splitCount: 0, skippedCount: 0, hasMore: true });
    expect(onYield).toHaveBeenCalledExactlyOnceWith('AUTO_UNIT_SPLIT_BUDGET');
    vi.mocked(performance.now).mockReturnValue(0); mocks.rows.mockResolvedValue([]); mocks.split.mockResolvedValue({ pieceSetVersion: 1 });
    expect(await autoSplitSessakuUnits({ siteKey: 'pre-lot-budget-repeat' }, { maxLots: 1, budgetMs: PRODUCTION_BUDGET_MS }))
      .toMatchObject({ splitCount: 1 });
  });
  it.each(['success', 'skip'])('clears the active lot after %s before a runner failure', async (outcome) => {
    mocks.items = [item()];
    if (outcome === 'skip') mocks.split.mockRejectedValueOnce(new ApiError(409, 'stale', undefined, 'STALE_SESSAKU_PIECES'));
    const transaction = mocks.transaction.getMockImplementation()!;
    const error = new ApiError(500, 'runner failed', undefined, 'RUNNER_FAILED');
    mocks.transaction.mockImplementationOnce(async (callback) => { await transaction(callback); throw error; });
    await expect(autoSplitSessakuUnits({ siteKey: `post-lot-log-${outcome}` })).rejects.toBe(error);
    expect(mocks.callLog).toHaveBeenCalledWith(expect.objectContaining({
      event: 'sessaku_piece.auto_unit_split_call', errorCode: error.code, errorMessage: error.message,
      failedParentItemId: null, yieldReason: 'RUNNER_FAILED'
    }), expect.any(String));
  });
  it('continues after a structural per-lot 409 and bounds the number of attempted transactions', async () => {
    mocks.items = Array.from({ length: 6 }, (_, i) => item({ itemId: `row:${Buffer.from(JSON.stringify(['S', `PART-${i}`, '021', '10'])).toString('base64url')}`, fhincd: `PART-${i}` }));
    expect(AUTO_UNIT_SPLIT_MAX_LOTS).toBe(3);
    mocks.split.mockRejectedValueOnce(new ApiError(409, 'later completed', undefined, 'LATER_PROCESS_PIECE_COMPLETED')).mockResolvedValue({});
    expect(await autoSplitSessakuUnits({ siteKey: 'site' })).toEqual({ splitCount: AUTO_UNIT_SPLIT_MAX_LOTS, skippedCount: 1, hasMore: true });
    expect(mocks.split).toHaveBeenCalledTimes(AUTO_UNIT_SPLIT_MAX_LOTS + 1);
  });
  it('returns the second caller immediately while the first runner is still splitting', async () => {
    mocks.items = [item()];
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    mocks.tryLock.mockResolvedValueOnce([{ acquired: true }]).mockResolvedValueOnce([{ acquired: false }]);
    mocks.split.mockReturnValue(pending);
    const first = autoSplitSessakuUnits({ siteKey: 'site' });
    await vi.waitFor(() => expect(mocks.split).toHaveBeenCalledTimes(1));
    try {
      expect(await autoSplitSessakuUnits({ siteKey: 'site' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: true });
      expect(mocks.rows).toHaveBeenCalledTimes(1);
    } finally { release(); await first; }
  });
  it('omits fingerprints from lock discovery while retaining them on the first page', async () => {
    mocks.query.mockResolvedValueOnce([{ id: 'source', fseiban: 'S', parentId: 'row:locked' }]).mockResolvedValue([]);
    mocks.batch.mockImplementationOnce(async (_tx, ids, work) => { const parents = await ids(); return work(parents); });
    await autoSplitSessakuUnits({ siteKey: 'lock-without-fingerprints' });
    const [lock, page] = mocks.query.mock.calls.map(([sql]) => sql.sql as string);
    expect(lock).toContain('AS lock_candidates');
    expect(lock).not.toContain('input_versions');
    expect(lock).not.toContain('"inputVersion"');
    expect(page).toContain('input_versions AS MATERIALIZED');
    expect(page).toContain('AS "inputVersion"');
  });
  it('skips the page query when lock discovery selects no parent', async () => {
    mocks.query.mockResolvedValue([]);
    mocks.batch.mockImplementationOnce(async (_tx, ids, work) => work(await ids()));
    expect(await autoSplitSessakuUnits({ siteKey: 'nothing-to-lock' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: false });
    expect(mocks.query.mock.calls.map(([sql]) => (sql.sql as string).includes('AS lock_candidates'))).toEqual([true]);
    expect(mocks.state).toHaveBeenCalledTimes(1);
  });
  function boundedDiscovery(rows: Array<{ id: string; fseiban: string; parentId: string; inputVersion: string }>) {
    mocks.batch.mockImplementation(async (_tx, ids, work) => work(await ids()));
    mocks.query.mockImplementation(async (sql: Prisma.Sql) => {
      const excluded = sqlExcludedParents(sql);
      const rejected = sql.values.filter((value): value is string => typeof value === 'string' && value.startsWith('[{'))
        .flatMap((value) => JSON.parse(value)) as Array<{ parentId: string; inputVersion: string }>;
      const selectedIndex = sql.sql.indexOf(')) = ANY(?::text[])');
      const selected = selectedIndex < 0 ? undefined
        : new Set(sql.values[sql.sql.slice(0, selectedIndex).split('?').length - 1] as string[]);
      const orderIndex = sql.sql.indexOf('"rowData"->>\'FSEIBAN\' = ANY(?::text[])');
      const order = sql.values[sql.sql.slice(0, orderIndex).split('?').length - 1] as string[];
      const afterParent = sql.sql.includes(') >')
        ? sql.values.find((value) => typeof value === 'string' && value.startsWith('row:')) : undefined;
      const cursorIndex = afterParent === undefined ? -1 : rows.findIndex((row) => row.parentId === afterParent);
      return rows.filter((row, index) => index > cursorIndex && order.includes(row.fseiban) && !excluded.has(row.parentId) && (!selected || selected.has(row.parentId))
        && !rejected.some((entry) => entry.parentId === row.parentId && entry.inputVersion === row.inputVersion))
        .slice(0, Number(sql.values.at(-1)));
    });
  }
  it.each(['priority', 'changed'])('scopes both %s queries in board order and leaves the cursor alone', async mode => {
    const siteKey = 'targeted-cursor-' + mode;
    const scope = (fseibans: string[]) => mode === 'priority' ? { fseibans } : { changedFseibans: new Set(fseibans) };
    const onSplit = vi.fn();
    const seibanOrder = ['S', 'T', 'U', 'V'];
    mocks.state.mockResolvedValue({ seibanOrder });
    const heads = Array.from({ length: AUTO_UNIT_SPLIT_MAX_LOCK_PARENTS + 1 }, (_, index) => item({
      itemId: `row:target-head-${index}`, sourceRowId: `head-${index}`, fhincd: `HEAD-${index}`, plannedQuantity: 1
    }));
    const eligible = ['T', 'U', 'V'].map((fseiban) => item({ fseiban, itemId: `row:${fseiban}`, sourceRowId: fseiban }));
    mocks.items = [...heads, ...eligible];
    boundedDiscovery(mocks.items.map(({ sourceRowId: id, fseiban, itemId: parentId }) => ({ id, fseiban, parentId, inputVersion: 'v1' })));
    expect(await autoSplitSessakuUnits({ siteKey })).toMatchObject({ splitCount: 0, hasMore: true });
    mocks.query.mockClear();
    mocks.split.mockResolvedValue({ pieceSetVersion: 1 });
    expect(await autoSplitSessakuUnits({ siteKey, onSplit, ...scope(['U', 'missing', 'T']) })).toMatchObject({ splitCount: 2, hasMore: false });
    expect(onSplit.mock.calls).toEqual([['T'], ['U']]);
    expect(mocks.split.mock.calls.map(([params]) => params.parentItemId)).toEqual(['row:T', 'row:U']);
    expect(mocks.projection).toHaveBeenLastCalledWith(expect.objectContaining({ seibanOrder }));
    expect(mocks.query).toHaveBeenCalledTimes(2);
    for (const [sql] of mocks.query.mock.calls) {
      expect(sql.values).toContainEqual(['T', 'U']);
      expect(sql.values).not.toContainEqual(seibanOrder);
      expect(sql.values).not.toContain(heads[AUTO_UNIT_SPLIT_MAX_LOCK_PARENTS - 1].itemId);
    }
    mocks.query.mockClear();
    expect(await autoSplitSessakuUnits({ siteKey, ...scope(['missing']) })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: false });
    expect(mocks.query).not.toHaveBeenCalled();
    await autoSplitSessakuUnits({ siteKey });
    expect(mocks.query.mock.calls[0][0].values).toContain(heads[AUTO_UNIT_SPLIT_MAX_LOCK_PARENTS - 1].itemId);
  });
  it.each([8, 80, 800])('locks at most the fixed parent cap with %i eligible lots and scopes every later page', async (count) => {
    mocks.items = Array.from({ length: count }, (_, i) => item({ itemId: `row:bounded-${i}`, sourceRowId: `bounded-${i}`, fhincd: `BOUNDED-${i}` }));
    const rows = mocks.items.map((item) => ({ id: item.sourceRowId, fseiban: 'S', parentId: item.itemId, inputVersion: 'v1' }));
    boundedDiscovery(rows);
    const locked: string[][] = [];
    mocks.batch.mockImplementation(async (_tx, ids, work) => { const parents = await ids(); locked.push(parents); return work(parents); });
    expect(await autoSplitSessakuUnits({ siteKey: `bounded-${count}` })).toMatchObject({ splitCount: 3, hasMore: true });
    expect(locked).toEqual([rows.slice(0, AUTO_UNIT_SPLIT_MAX_LOCK_PARENTS).map((row) => row.parentId)]);
    const [lock, ...pages] = mocks.query.mock.calls.map(([sql]) => sql as Prisma.Sql);
    expect(lock.values.at(-1)).toBe(AUTO_UNIT_SPLIT_MAX_LOCK_PARENTS + 1);
    for (const page of pages) {
      expect(page.sql).toContain(')) = ANY(?::text[])');
      expect(page.values).toContainEqual(locked[0]);
    }
    for (const [params] of mocks.split.mock.calls) expect(locked[0]).toContain(params.parentItemId);
  });
  it.each(['projection', 'locked', 'expired-cache'] as const)('reaches a normal tail beyond the cap after %s heads without counting them as success', async (stage) => {
    const rejected = Array.from({ length: AUTO_UNIT_SPLIT_MAX_LOCK_PARENTS * 2 }, (_, i) => item({
      itemId: `row:head-${i}`, sourceRowId: `head-${i}`, fhincd: `HEAD-${i}`, plannedQuantity: stage === 'projection' || stage === 'expired-cache' ? 1 : 3
    }));
    const tail = item({ itemId: 'row:bounded-tail', sourceRowId: 'bounded-tail', fhincd: 'TAIL' });
    mocks.items = [...rejected, tail];
    const rows = mocks.items.map((item) => ({ id: item.sourceRowId, fseiban: 'S', parentId: item.itemId, inputVersion: 'v1' }));
    boundedDiscovery(rows);
    mocks.split.mockImplementation(async ({ parentItemId }) => {
      if (parentItemId !== tail.itemId) throw new ApiError(409, 'blocked', undefined,
        'LATER_PROCESS_PIECE_COMPLETED');
      rows.splice(rows.findIndex((row) => row.parentId === tail.itemId), 1);
      return { pieceSetVersion: 1 };
    });
    const siteKey = `bounded-rejected-${stage}`;
    for (let round = 0; round < 2; round++) {
      if (stage === 'expired-cache') vi.mocked(performance.now).mockReturnValue(round * 180001);
      expect(await autoSplitSessakuUnits({ siteKey })).toEqual({ splitCount: 0,
        skippedCount: stage === 'projection' || stage === 'expired-cache' ? 0 : AUTO_UNIT_SPLIT_MAX_LOCK_PARENTS, hasMore: true });
    }
    if (stage === 'expired-cache') vi.mocked(performance.now).mockReturnValue(2 * 180001);
    expect(await autoSplitSessakuUnits({ siteKey })).toMatchObject({ splitCount: 1, hasMore: true });
    expect(mocks.split.mock.calls.at(-1)![0].parentItemId).toBe(tail.itemId);
    // A changed eligibility fingerprint makes a previously rejected head discoverable again.
    {
      rows[0].inputVersion = 'v2';
      mocks.items[0].plannedQuantity = 3;
      mocks.split.mockResolvedValue({ pieceSetVersion: 1 });
      expect(await autoSplitSessakuUnits({ siteKey })).toMatchObject({ splitCount: 1 });
      expect(mocks.split.mock.calls.at(-1)![0].parentItemId).toBe(rejected[0].itemId);
    }
  });
  it.each(['P2034', 'STALE_SESSAKU_PIECES', 'SOURCE_ITEM_MISSING', 'PIECE_REFERENCED'])(
    'retries the first reloadable %s lot before advancing beyond the lock window', async (code) => {
      mocks.items = Array.from({ length: AUTO_UNIT_SPLIT_MAX_LOCK_PARENTS + 1 }, (_, i) => item({
        itemId: `row:retry-${i}`, sourceRowId: `retry-${i}`, plannedQuantity: 1
      }));
      mocks.items[2].plannedQuantity = 3;
      mocks.items[5].plannedQuantity = 3;
      const rows = mocks.items.map((item) => ({ id: item.sourceRowId, fseiban: 'S', parentId: item.itemId, inputVersion: 'v1' }));
      boundedDiscovery(rows);
      const scopes: string[][] = [];
      mocks.batch.mockImplementation(async (_tx, ids, work) => { const selected = await ids(); scopes.push(selected); return work(selected); });
      mocks.split.mockRejectedValue(code === 'P2034' ? serializationConflict() : new ApiError(409, 'reload', undefined, code));
      const siteKey = `retry-window-${code}`;
      expect(await autoSplitSessakuUnits({ siteKey })).toEqual({ splitCount: 0, skippedCount: 2, hasMore: true });
      if (code.startsWith('STALE_')) {
        // An unchanged stale input is rejected on its second attempt, so the tail is reachable.
        expect(await autoSplitSessakuUnits({ siteKey })).toEqual({ splitCount: 0, skippedCount: 2, hasMore: true });
        expect(scopes[1][0]).toBe(rows[2].parentId);
        await autoSplitSessakuUnits({ siteKey });
        expect(scopes[1]).toContain(rows[8].parentId);
        expect(scopes[2]).toEqual([]);
      } else {
        mocks.split.mockResolvedValue({ pieceSetVersion: 1 });
        expect(await autoSplitSessakuUnits({ siteKey })).toMatchObject({ splitCount: 2 });
        expect(scopes[1][0]).toBe(rows[2].parentId);
      }
    });
  it('reads a large board order in windows and stops once the lock window is full', async () => {
    const seibanOrder = Array.from({ length: AUTO_UNIT_SPLIT_SCAN_WINDOW * 3 }, (_, index) => `S${index}`);
    mocks.state.mockResolvedValue({ seibanOrder });
    mocks.items = [];
    const scanned = () => mocks.query.mock.calls.map(([sql]) => sql)
      .filter((sql) => sql.sql.includes('AS lock_candidates'))
      .map((sql) => (sql.values.find((value: unknown) => Array.isArray(value) && value.some((entry) => seibanOrder.includes(entry))) as string[]));
    boundedDiscovery([]);
    expect(await autoSplitSessakuUnits({ siteKey: 'windows-empty' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: false });
    expect(scanned().map((order) => order.length)).toEqual(Array(3).fill(AUTO_UNIT_SPLIT_SCAN_WINDOW));
    expect(scanned().flat()).toEqual(seibanOrder);
    mocks.query.mockClear();
    boundedDiscovery(Array.from({ length: AUTO_UNIT_SPLIT_MAX_LOCK_PARENTS + 1 }, (_, index) => ({
      id: `r${index}`, fseiban: 'S0', parentId: `row:${index}`, inputVersion: 'v1' })));
    await autoSplitSessakuUnits({ siteKey: 'windows-full' });
    expect(scanned()).toHaveLength(1);
  });
  it('resumes after the last window when the scan time runs out', async () => {
    const seibanOrder = Array.from({ length: AUTO_UNIT_SPLIT_SCAN_WINDOW * 2 }, (_, index) => `S${index}`);
    mocks.state.mockResolvedValue({ seibanOrder });
    mocks.items = [];
    boundedDiscovery([]);
    const siteKey = 'windows-timeout';
    const lockQueries = () => mocks.query.mock.calls.map(([sql]) => sql).filter((sql) => sql.sql.includes('AS lock_candidates'));
    expect(await autoSplitSessakuUnits({ siteKey, changedFseibans: new Set(seibanOrder) },
      { maxLots: 3, budgetMs: 0 })).toMatchObject({ hasMore: true });
    expect(lockQueries()).toHaveLength(1);
    mocks.query.mockClear();
    // No scan budget: every call reads one window, keeps the cursor and asks to be called again.
    const limits = { maxLots: 3, budgetMs: 0 };
    expect(await autoSplitSessakuUnits({ siteKey }, limits)).toMatchObject({ splitCount: 0, hasMore: true });
    expect(lockQueries()).toHaveLength(1);
    mocks.query.mockClear();
    await autoSplitSessakuUnits({ siteKey }, limits);
    const last = seibanOrder[AUTO_UNIT_SPLIT_SCAN_WINDOW - 1];
    expect(lockQueries()[0].values).toContain(last);
    expect(lockQueries()[0].values).toContainEqual(seibanOrder.slice(AUTO_UNIT_SPLIT_SCAN_WINDOW - 1, AUTO_UNIT_SPLIT_SCAN_WINDOW * 2 - 1));
  });
  it('rolls back the traversal cursor with a failed batch flush', async () => {
    mocks.items = Array.from({ length: AUTO_UNIT_SPLIT_MAX_LOCK_PARENTS + 1 }, (_, i) => item({
      itemId: `row:cursor-${i}`, sourceRowId: `cursor-${i}`, fhincd: `CURSOR-${i}`, plannedQuantity: 1
    }));
    boundedDiscovery(mocks.items.map((item) => ({ id: item.sourceRowId, fseiban: 'S', parentId: item.itemId, inputVersion: 'v1' })));
    const scopes: string[][] = [];
    mocks.batch.mockImplementation(async (_tx, ids, work) => {
      const selected = await ids(); scopes.push(selected);
      const result = await work(selected);
      if (scopes.length === 1) throw new ApiError(500, 'flush failed', undefined, 'FLUSH_FAILED');
      return result;
    });
    await expect(autoSplitSessakuUnits({ siteKey: 'cursor-rollback' })).rejects.toMatchObject({ code: 'FLUSH_FAILED' });
    expect(await autoSplitSessakuUnits({ siteKey: 'cursor-rollback' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: true });
    expect(scopes).toHaveLength(2);
    expect(scopes[1]).toEqual(scopes[0]);
  });
  it('returns without loading winners or projecting when no untouched cutting key exists', async () => {
    mocks.query.mockResolvedValue([]);
    expect(await autoSplitSessakuUnits({ siteKey: 'site' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: false });
    expect(mocks.rows).not.toHaveBeenCalled(); expect(mocks.projection).not.toHaveBeenCalled();
    expect(mocks.sets).not.toHaveBeenCalled(); expect(mocks.audit.mock.calls.filter(([audit]) => audit.action === 'auto_unit_split_lot')).toHaveLength(0);
  });
  it.each([new ApiError(500, 'timeout')])(
    'stops and rethrows server ApiErrors', async (error) => {
      mocks.items = [item(), item({ itemId: 'row:two' })]; mocks.split.mockRejectedValueOnce(error);
      await expect(autoSplitSessakuUnits({ siteKey: 'server-error' })).rejects.toBe(error);
      expect(mocks.split).toHaveBeenCalledTimes(1);
    });
  it.each(['full', 'changed'])('defers a P2028 lot failure during %s discovery', async mode => {
    const siteKey = 'expired-lot-runner-' + mode;
    const onSplit = vi.fn();
    mocks.items = [item(), item({ itemId: 'row:two', fhincd: 'TWO' })];
    mocks.query.mockResolvedValue([{ id: 'source', fseiban: 'S', parentId: 'row:one', inputVersion: 'runner-v1' }]);
    mocks.split.mockRejectedValueOnce(Object.assign(new Error('expired transaction'), { code: 'P2028' }));
    expect(await autoSplitSessakuUnits({ siteKey, onSplit, changedFseibans: mode === 'changed' ? new Set(['S']) : undefined })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: true });
    expect(mocks.split).toHaveBeenCalledTimes(1);
    expect(mocks.warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'sessaku_piece.auto_unit_split_deferred', retryAfterMs: 180000 }), expect.any(String));
    expect(onSplit).not.toHaveBeenCalled();
    await autoSplitSessakuUnits({ siteKey });
    expect(sqlExcludedParents(mocks.query.mock.calls[1][0])).toContain('row:one');
  });
  it('skips and remembers an unexpected P2025 while continuing to the next lot', async () => {
    mocks.items = [item(), item({ itemId: 'row:tail', sourceRowId: 'tail', fhincd: 'TAIL' })];
    mocks.query.mockResolvedValueOnce(mocks.items.map((row) => ({ id: row.sourceRowId, fseiban: 'S', parentId: row.itemId, inputVersion: 'p2025-v1' })))
      .mockResolvedValueOnce([]);
    mocks.split.mockRejectedValueOnce(Object.assign(new Error('missing record'), { code: 'P2025' }));
    expect(await autoSplitSessakuUnits({ siteKey: 'unexpected-lot' })).toEqual({ splitCount: 1, skippedCount: 1, hasMore: false });
    expect(mocks.split.mock.calls[1][0].parentItemId).toBe('row:tail');
    expect(mocks.warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'sessaku_piece.auto_unit_split_skipped', code: 'P2025' }), expect.any(String));
    await autoSplitSessakuUnits({ siteKey: 'unexpected-lot' });
    expect(mocks.query.mock.calls[1][0].values).toContainEqual(expect.stringContaining('p2025-v1'));
  });
  it('remembers only the second consecutive STALE for the same inputVersion, including P2002', async () => {
    mocks.items = [item()];
    const row = { id: 'source', fseiban: 'S', parentId: 'row:one', inputVersion: 'v1' };
    mocks.query.mockImplementation(async (sql) => {
      const cached = sql.values.filter((value: unknown) => typeof value === 'string' && value.startsWith('[{'))
        .flatMap((value: string) => JSON.parse(value)) as { parentId: string; inputVersion: string }[];
      return cached.some((entry) => entry.parentId === row.parentId && entry.inputVersion === row.inputVersion) ? [] : [row];
    });
    mocks.split.mockImplementation(async () => sessakuPieceConflict(new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' })));
    const siteKey = 'repeated-stale';
    expect(await autoSplitSessakuUnits({ siteKey })).toEqual({ splitCount: 0, skippedCount: 1, hasMore: true });
    expect(hasPendingAutoSplitInputs(siteKey)).toBe(true);
    row.inputVersion = 'v2';
    expect(await autoSplitSessakuUnits({ siteKey })).toEqual({ splitCount: 0, skippedCount: 1, hasMore: true });
    expect(await autoSplitSessakuUnits({ siteKey })).toEqual({ splitCount: 0, skippedCount: 1, hasMore: false });
    expect(mocks.query.mock.calls[2][0].sql).not.toContain('JSONB_TO_RECORDSET');
    expect(await autoSplitSessakuUnits({ siteKey })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: false });
    expect(mocks.split).toHaveBeenCalledTimes(3);
  });
  it('rolls back the whole lot when its remaining piece fails', async () => {
    mocks.items = ['a', 'b'].map((pieceId) => item({ itemId: `piece:${pieceId}`, kind: 'piece', parentItemId: 'row:one', pieceId, pieceSetVersion: 1 }));
    mocks.split.mockResolvedValueOnce({ pieceSetVersion: 2 })
      .mockRejectedValueOnce(new ApiError(409, 'stale', undefined, 'STALE_SESSAKU_PIECES'));
    expect(await autoSplitSessakuUnits({ siteKey: 'partial-lot' })).toEqual({ splitCount: 0, skippedCount: 1, hasMore: true });
    expect(mocks.split).toHaveBeenCalledTimes(2);
  });
  it('splits history-only lots without reading or writing history', async () => {
    const key = { fseiban: 'S', fhincd: 'PART', fsigencd: '021', fkojun: '10', productNo: '' };
    const id = `row:${Buffer.from(JSON.stringify(Object.values(key))).toString('base64url')}`;
    mocks.items = [item({ itemId: id }), item({ isCompleted: true }), item({ originalResourceCd: '305' })];
    mocks.history.mockResolvedValue([key]);
    expect(await autoSplitSessakuUnits({ siteKey: 'site' })).toEqual({ splitCount: 1, skippedCount: 0, hasMore: false });
    expect(mocks.history).not.toHaveBeenCalled(); expect(mocks.mark).not.toHaveBeenCalled();
  });
  it.each([true, false])('does not recount touched siblings outside SQL candidates (has candidate=%s)', async (hasCandidate) => {
    const key = { fseiban: 'S', fhincd: 'PART', fsigencd: '021', fkojun: '10', productNo: '' };
    mocks.items = [item({ itemId: sessakuPieceParentItemId(key), sourceRowId: 'touched' }),
      item({ itemId: 'row:two', sourceRowId: 'source', fhincd: 'OTHER', isCompleted: !hasCandidate })];
    mocks.history.mockResolvedValue([key]);
    for (let call = 0; call < 2; call++) {
      expect(await autoSplitSessakuUnits({ siteKey: 'siblings' })).toEqual({ splitCount: hasCandidate ? 1 : 0, skippedCount: 0, hasMore: false });
    }
  });
  it.each([serializationConflict()])(
    'counts transient conflicts and returns hasMore without a permanent marker', async (error) => {
      mocks.items = [item()]; mocks.split.mockRejectedValueOnce(error);
      expect(await autoSplitSessakuUnits({ siteKey: 'site' })).toEqual({ splitCount: 0, skippedCount: 1, hasMore: true });
      expect(mocks.mark).not.toHaveBeenCalled();
    });
  it('does not count SQL-capped lots from the same seiban as skipped', async () => {
    mocks.items = Array.from({ length: 7 }, (_, i) => item({ itemId: `row:${i}`, fhincd: `PART-${i}`, sourceRowId: `source-${i}` }));
    mocks.query.mockResolvedValue(mocks.items.slice(0, candidatePageSize).map((item) => ({ id: item.sourceRowId, fseiban: 'S' })));
    expect(await autoSplitSessakuUnits({ siteKey: 'site' })).toEqual({ splitCount: AUTO_UNIT_SPLIT_MAX_LOTS, skippedCount: 0, hasMore: true });
  });
  it('does not persist structural rejections as history', async () => {
    mocks.items = [item()];
    mocks.split.mockRejectedValue(new ApiError(409, 'later completed', undefined, 'LATER_PROCESS_PIECE_COMPLETED'));
    expect(await autoSplitSessakuUnits({ siteKey: 'site' })).toEqual({ splitCount: 0, skippedCount: 1, hasMore: false });
    expect(mocks.mark).not.toHaveBeenCalled();
  });
  it('protects a cutting piece still referenced by a legacy grinding piece', async () => {
    const source = { id: 'source-set', fseiban: 'S', fhincd: 'PART', fsigencd: '021', fkojun: '10', productNo: '',
      pieces: [{ id: 'editable', quantity: 3, isCompleted: false }] };
    const grinding = { ...source, id: 'grinding-set', fsigencd: ' 581 ', fkojun: '20', sourcePieceSetId: source.id,
      pieces: [{ id: 'grinding-piece', sourcePieceId: 'editable', isCompleted: false }] };
    mocks.sets.mockResolvedValue(new Map([['source', source], ['grinding', grinding]]));
    mocks.items = [item({ itemId: 'piece:editable', kind: 'piece', parentItemId: sessakuPieceParentItemId(source), pieceId: 'editable', pieceSetVersion: 1 })];
    expect(await autoSplitSessakuUnits({ siteKey: 'retained-grinding' })).toMatchObject({ splitCount: 0 });
    expect(mocks.split).not.toHaveBeenCalled();
  });
  it.each(['completed', 'quantity-warning', 'row-completed', 'operation'] as const)(
    'matches the SQL gate for a linked downstream %s before opening a lot transaction', async (protection) => {
      const source = { id: 'source-set', fseiban: 'S', fhincd: 'PART', fsigencd: '021', fkojun: '10', productNo: '',
        pieces: [{ id: 'editable', quantity: 3, isCompleted: false }] };
      const parentId = sessakuPieceParentItemId(source);
      const later = { ...source, id: 'later-set', fsigencd: '022', fkojun: '20', sourcePieceSetId: source.id,
        quantityWarning: protection === 'quantity-warning' ? 'INVALID_PLANNED_QUANTITY' : null,
        pieces: [{ id: 'later-piece', sourcePieceId: 'editable', isCompleted: protection === 'completed',
          opCompletions: protection === 'operation' ? [{ opNo: 9 }] : [] }] };
      mocks.sets.mockResolvedValue(new Map([['source', source], ['later', later]]));
      mocks.items = [item({ itemId: 'piece:editable', kind: 'piece', parentItemId: parentId, pieceId: 'editable', pieceSetVersion: 1 }),
        item({ itemId: 'piece:later-piece', kind: 'piece', parentItemId: sessakuPieceParentItemId(later), pieceId: 'later-piece',
          sourcePieceId: 'editable', isCompleted: protection === 'row-completed' })];
      expect(await autoSplitSessakuUnits({ siteKey: 'sql-ts-downstream' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: false });
      expect(mocks.split).not.toHaveBeenCalled();
    });
  it('splits both remaining pieces using the version returned by its own preceding split', async () => {
    mocks.items = [item({ itemId: 'piece:a', parentItemId: 'row:one', kind: 'piece', pieceId: 'a', pieceSetVersion: 7, plannedQuantity: 2 }),
      item({ itemId: 'piece:b', parentItemId: 'row:one', kind: 'piece', pieceId: 'b', pieceSetVersion: 7, plannedQuantity: 3 })];
    mocks.split.mockResolvedValueOnce({ pieceSetVersion: 8 }).mockResolvedValueOnce({ pieceSetVersion: 9 });
    expect(await autoSplitSessakuUnits({ siteKey: 'resplit' })).toEqual({ splitCount: 1, skippedCount: 0, hasMore: false });
    expect(mocks.split.mock.calls.map(([params]) => [params.parentItemId, params.targetPieceId, params.expectedPieceSetVersion, params.quantities]))
      .toEqual([['row:one', 'a', 7, [1, 1]], ['row:one', 'b', 8, [1, 1, 1]]]);
  });
  it.each(['STALE_SESSAKU_PIECES', 'AUTO_UNIT_SPLIT_ALREADY_TOUCHED', 'AUTO_UNIT_SPLIT_INELIGIBLE', 'PIECE_QUANTITY_CONFLICT', 'P2034'])(
    'continues to the next lot after %s', async (code) => {
      mocks.items = [item(), item({ itemId: 'row:two', fhincd: 'OTHER' })];
      mocks.split.mockRejectedValueOnce(code === 'P2034' ? serializationConflict() : new ApiError(409, 'changed', undefined, code));
      expect(await autoSplitSessakuUnits({ siteKey: 'continue' })).toEqual({ splitCount: 1, skippedCount: 1,
        hasMore: code === 'P2034' || code === 'STALE_SESSAKU_PIECES' });
      expect(mocks.split).toHaveBeenCalledTimes(2); expect(mocks.mark).not.toHaveBeenCalled();
    });
  it.each(['AUTO_UNIT_SPLIT_BUSY', 'AUTO_UNIT_SPLIT_BUDGET'])('stops the lot loop on %s', async (code) => {
    mocks.items = [item(), item({ itemId: 'row:two', fhincd: 'OTHER' })];
    mocks.split.mockRejectedValueOnce(new ApiError(409, 'retry', undefined, code));
    expect(await autoSplitSessakuUnits({ siteKey: 'busy' })).toEqual({ splitCount: 0, skippedCount: code === 'AUTO_UNIT_SPLIT_BUSY' ? 0 : 1, hasMore: true });
    expect(mocks.split).toHaveBeenCalledTimes(1);
    expect(mocks.mark).not.toHaveBeenCalled();
  });
  it.each(['AUTO_UNIT_SPLIT_ALREADY_TOUCHED', 'AUTO_UNIT_SPLIT_INELIGIBLE'])('does not request another call solely for %s', async (code) => {
    mocks.items = [item()];
    mocks.split.mockRejectedValueOnce(new ApiError(409, 'changed', undefined, code));
    expect(await autoSplitSessakuUnits({ siteKey: `no-retry-${code}` })).toEqual({ splitCount: 0, skippedCount: 1, hasMore: false });
    expect(mocks.mark).not.toHaveBeenCalled();
  });
  it.each(['OFF→ON', 'quantity 2→1→2'])('does not cache temporary ineligibility after %s with unchanged logical keys', async (change) => {
    mocks.items = [item({ plannedQuantity: 2 })];
    let enabled = true;
    let quantity = 2;
    const siteKey = `temporary-${change}`;
    mocks.query.mockImplementation(async () => {
      return enabled && quantity >= 2 ? [{ id: 'source', fseiban: 'S', parentId: 'row:one' }] : [];
    });
    // The setting/quantity changes after discovery but before the locked recheck.
    mocks.split.mockImplementationOnce(async () => {
      if (change === 'OFF→ON') enabled = false;
      else quantity = 1;
      throw new ApiError(409, 'temporarily ineligible', undefined, 'AUTO_UNIT_SPLIT_INELIGIBLE');
    }).mockResolvedValue({});
    expect(await autoSplitSessakuUnits({ siteKey })).toEqual({ splitCount: 0, skippedCount: 1, hasMore: false });
    expect(mocks.split).toHaveBeenCalledTimes(1);
    expect(await autoSplitSessakuUnits({ siteKey })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: false });
    enabled = true; quantity = 2;
    expect(await autoSplitSessakuUnits({ siteKey })).toEqual({ splitCount: 1, skippedCount: 0, hasMore: false });
    expect(mocks.split).toHaveBeenCalledTimes(2);
    expect(mocks.mark).not.toHaveBeenCalled();
  });
  it.each([400, 401, 403, 404, 409, 422, 429])('skips an unexpected %s with a warning and continues without requesting retry', async (statusCode) => {
    mocks.items = [item(), item({ itemId: 'row:two', fhincd: 'OTHER' })];
    mocks.split.mockRejectedValueOnce(new ApiError(statusCode, 'rejected')).mockResolvedValue({});
    expect(await autoSplitSessakuUnits({ siteKey: `http-${statusCode}` })).toEqual({ splitCount: 1, skippedCount: 1, hasMore: false });
    expect(mocks.split).toHaveBeenCalledTimes(2);
    expect(mocks.warn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      event: 'sessaku_piece.auto_unit_split_skipped', parentItemId: 'row:one', statusCode
    }), expect.any(String));
    expect(mocks.mark).not.toHaveBeenCalled();
  });
  it.each([400, 409])('remembers a persistent locked quantity conflict with status %s', async (statusCode) => {
    mocks.items = [item()];
    // CSV quantity changes are rebuilt under the lock; this represents a persistent quantity warning.
    mocks.query.mockResolvedValue([{ id: 'source', fseiban: 'S', parentId: 'row:one', inputVersion: 'quantity-warning' }]);
    mocks.split.mockRejectedValueOnce(new ApiError(statusCode, 'quantity warning', undefined, 'PIECE_QUANTITY_CONFLICT'));
    expect(await autoSplitSessakuUnits({ siteKey: `quantity-${statusCode}` })).toEqual({ splitCount: 0, skippedCount: 1, hasMore: false });
    expect(mocks.split).toHaveBeenCalledTimes(1);
    mocks.query.mockResolvedValueOnce([]);
    await autoSplitSessakuUnits({ siteKey: `quantity-${statusCode}` });
    expect(mocks.query.mock.calls[1][0].values).toContainEqual(expect.stringContaining('quantity-warning'));
  });
  it.each(['lock', 'ensureState', 'state', 'policy', 'candidate', 'winners', 'parallel', 'projection'])(
    'stops preprocessing immediately after %s exhausts the runner deadline', async (stage) => {
      const now = vi.mocked(performance.now).mockReturnValue(0);
      const expire = () => now.mockReturnValue(AUTO_UNIT_SPLIT_RUNNER_TIMEOUT_MS - AUTO_UNIT_SPLIT_RUNNER_MARGIN_MS);
      mocks.items = [item()];
      const stages = [mocks.tryLock, mocks.ensureState, mocks.state, mocks.policy, mocks.query, mocks.rows, mocks.details, mocks.projection];
      switch (stage) {
        case 'lock': mocks.tryLock.mockImplementationOnce(async () => { expire(); return [{ acquired: true }]; }); break;
        case 'ensureState': mocks.ensureState.mockImplementationOnce(async () => { expire(); }); break;
        case 'state': mocks.state.mockImplementationOnce(async () => { expire(); return { seibanOrder: ['S'] }; }); break;
        case 'policy': mocks.policy.mockImplementationOnce(async () => { expire(); return {}; }); break;
        case 'candidate': mocks.query.mockImplementationOnce(async () => { expire(); return []; }); break;
        case 'winners': mocks.rows.mockImplementationOnce(async () => { expire(); return []; }); break;
        case 'parallel': mocks.details.mockImplementationOnce(async () => { expire(); return new Map(); }); break;
        case 'projection': mocks.projection.mockImplementationOnce(() => { expire(); return { items: mocks.items }; }); break;
      }
      expect(await autoSplitSessakuUnits({ siteKey: `preprocessing-${stage}` })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: true });
      const nextIndex = { lock: 1, ensureState: 2, state: 3, policy: 4, candidate: 5, winners: 6, parallel: 7, projection: 8 }[stage]!;
      for (const fn of stages.slice(nextIndex)) expect(fn).not.toHaveBeenCalled();
      expect(mocks.audit.mock.calls.filter(([audit]) => audit.action === 'auto_unit_split_lot')).toHaveLength(0); expect(mocks.split).not.toHaveBeenCalled();
      // The next request must re-evaluate, even after an empty SQL result.
      now.mockReturnValue(AUTO_UNIT_SPLIT_RUNNER_TIMEOUT_MS);
      mocks.query.mockResolvedValue([{ id: 'source', fseiban: 'S' }]);
      expect(await autoSplitSessakuUnits({ siteKey: `preprocessing-${stage}` })).toEqual({ splitCount: 1, skippedCount: 0, hasMore: false });
    });
  it('bounds preprocessing statement timeouts by the remaining runner budget on the runner connection', async () => {
    const now = vi.mocked(performance.now).mockReturnValue(0);
    mocks.items = [item()];
    mocks.rows.mockImplementation(async () => { now.mockReturnValue(8500); return []; });
    await autoSplitSessakuUnits({ siteKey: 'statement-timeout' });
    expect(mocks.timeout.mock.calls.map(([, value]) => value)).toEqual(['9000ms', '9000ms', '9000ms', '9000ms', '9000ms', '500ms', '500ms', '500ms', '500ms']);
    expect(mocks.rows.mock.calls[0][0]).toEqual(expect.objectContaining({ $queryRaw: expect.any(Function) }));
    expect(mocks.rows.mock.calls[0][0].$queryRaw).not.toBe(mocks.query);
    for (const [index, read] of [mocks.rows, mocks.sets, mocks.details, mocks.overrides, mocks.ranks].entries()) {
      expect(read.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.timeout.mock.invocationCallOrder[index + 4]);
    }
  });
  it('warns and retains a retry after a candidate statement timeout, then splits the tail', async () => {
    mocks.batch.mockImplementationOnce(async (_tx, _ids, work) => work(['row:timeout']));
    mocks.query.mockRejectedValueOnce(Object.assign(new Error('statement timeout'), { code: 'P2010', meta: { code: '57014' } }));
    expect(await autoSplitSessakuUnits({ siteKey: 'statement-cancelled' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: true });
    expect(mocks.warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'sessaku_piece.auto_unit_split_candidate_timeout' }), expect.any(String));
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(mocks.rows).not.toHaveBeenCalled(); expect(mocks.split).not.toHaveBeenCalled();
    mocks.items = [item({ itemId: 'row:tail', fhincd: 'TAIL' })];
    expect(await autoSplitSessakuUnits({ siteKey: 'statement-cancelled' })).toEqual({ splitCount: 1, skippedCount: 0, hasMore: false });
    expect(mocks.split).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ parentItemId: 'row:tail' }));
  });
  it.each([' PART', 'PART ', 'ＰＡＲＴ'])('excludes different raw part keys that cannot propagate: %j', (fhincd) => {
    expect(candidates([item(), item({ itemId: 'later', processOrder: '20', fhincd })])).toEqual([]);
  });
  it('uses separate request and lot audit actions and scopes key reads to candidate seibans', async () => {
    mocks.items = [item()];
    await autoSplitSessakuUnits({ siteKey: 'site' });
    expect(mocks.audit.mock.calls.map(([audit]) => audit.action)).toEqual(['auto_unit_split', 'auto_unit_split_lot']);
    expect(mocks.sets).toHaveBeenCalled(); expect(mocks.history).not.toHaveBeenCalled();
  });
  it('skips the request audit row only for runs that neither split nor skipped a lot', async () => {
    mocks.items = [item()];
    await autoSplitSessakuUnits({ siteKey: 'site' });
    const [, , options] = mocks.audit.mock.calls.find(([audit]) => audit.action === 'auto_unit_split')!;
    expect(options).toMatchObject({ successOnly: true });
    expect(options.skipSuccessRow({ splitCount: 0, skippedCount: 0, hasMore: false })).toBe(true);
    expect(options.skipSuccessRow({ splitCount: 0, skippedCount: 0, hasMore: true })).toBe(true);
    expect(options.skipSuccessRow({ splitCount: 1, skippedCount: 0, hasMore: false })).toBe(false);
    expect(options.skipSuccessRow({ splitCount: 0, skippedCount: 1, hasMore: true })).toBe(false);
  });
  it('stops at the original wall-clock budget', async () => {
    mocks.items = [item(), item({ itemId: 'row:two' })];
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    mocks.split.mockImplementation(async () => { now.mockReturnValue(3001); });
    try {
      expect(await autoSplitSessakuUnits({ siteKey: 'budget' })).toEqual({ splitCount: 1, skippedCount: 0, hasMore: true });
      expect(mocks.split).toHaveBeenCalledTimes(1);
      expect(mocks.split).toHaveBeenCalledWith(expect.objectContaining({ deadline: 3000 }));
    } finally { now.mockRestore(); }
  });
  it.each(['P2028', 'P2024'])('returns retryable results when the outer runner fails with %s', async (code) => {
    mocks.transaction.mockRejectedValueOnce(Object.assign(new Error('runner timeout'), { code }));
    expect(await autoSplitSessakuUnits({ siteKey: 'runner' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: true });
    expect(mocks.mark).not.toHaveBeenCalled();
  });
  it.each(['P2028', '40001', '40P01'])('reports no committed lots when the shared transaction fails on exit with %s', async (code) => {
    mocks.items = [item()];
    const transaction = mocks.transaction.getMockImplementation()!;
    mocks.transaction.mockImplementationOnce(async (callback) => {
      await transaction(callback);
      throw Object.assign(new Error('commit failed'), code === 'P2028' ? { code } : {
        name: 'DriverAdapterError', cause: { originalCode: code }
      });
    });
    expect(await autoSplitSessakuUnits({ siteKey: 'runner-exit' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: true });
  });
  it('queries candidates with the capped LIMIT on every request, including consecutive empty results', async () => {
    mocks.query.mockResolvedValue([]);
    for (let call = 0; call < 3; call++) mocks.batch.mockImplementationOnce(async (_tx, _ids, work) => work(['row:empty']));
    for (const siteKey of ['site', 'site', 'other']) {
      expect(await autoSplitSessakuUnits({ siteKey })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: false });
    }
    expect(mocks.query).toHaveBeenCalledTimes(3);
    for (const [sql] of mocks.query.mock.calls) {
      expect(sql.sql).toContain('WITH splittable_rows');
      expect(sql.values.at(-1)).toBe(candidatePageSize);
    }
    mocks.items = [item()];
    mocks.query.mockResolvedValue([{ id: 'source', fseiban: 'S' }]);
    expect(await autoSplitSessakuUnits({ siteKey: 'site' })).toEqual({ splitCount: 1, skippedCount: 0, hasMore: false });
    expect(mocks.query).toHaveBeenCalledTimes(4);
  });
  it.each(['projection', 'missing-projection', 'locked-ineligible', 'locked-structural'])('finishes after paging past a full page skipped by %s with no tail', async (stage) => {
    const keys = Array.from({ length: candidatePageSize }, (_, i) => ({ fseiban: 'S', fhincd: `PART-${i}`, fsigencd: '021', fkojun: '10', productNo: '' }));
    mocks.items = keys.map((key, i) => item({ itemId: sessakuPieceParentItemId(key), fhincd: key.fhincd, sourceRowId: `source-${i}`,
      plannedQuantity: stage === 'projection' ? 1 : 3 }));
    const sqlRows = mocks.items.map((item) => ({ id: item.sourceRowId, fseiban: 'S', parentId: item.itemId }));
    mocks.query.mockImplementation(async (sql) => sqlRows.filter((row) => !sqlExcludedParents(sql).has(row.parentId)));
    // The locked parents still come from discovery when the projection loses them.
    mocks.batch.mockImplementation(async (_tx, _ids, work) => work(sqlRows.map((row) => row.parentId)));
    if (stage === 'missing-projection') mocks.items = [];
    const locked = stage.startsWith('locked');
    if (locked) mocks.split.mockRejectedValue(new ApiError(409, 'ineligible', undefined,
      stage === 'locked-structural' ? 'AUTO_UNIT_SPLIT_STRUCTURALLY_INELIGIBLE' : 'AUTO_UNIT_SPLIT_INELIGIBLE'));
    for (let call = 0; call < 2; call++) {
      expect(await autoSplitSessakuUnits({ siteKey: 'rejected-page' })).toEqual({ splitCount: 0,
        skippedCount: locked ? candidatePageSize : 0, hasMore: false });
    }
    expect(mocks.query).toHaveBeenCalledTimes(4);
    expect(mocks.split).toHaveBeenCalledTimes(locked ? candidatePageSize * 2 : 0);
    expect(mocks.mark).not.toHaveBeenCalled();
    if (!locked) expect(mocks.audit.mock.calls.filter(([audit]) => audit.action === 'auto_unit_split_lot')).toHaveLength(0);
  });
  it.each(['later-process', 'part-variant'])('splits the tail in the same call after full pages of TS %s rejections', async (reason) => {
    const rejected = Array.from({ length: 12 }, (_, i) => item({ itemId: `row:rejected-${i}`, sourceRowId: `rejected-${i}`,
      fhincd: `PART-${i}`, processOrder: '10A' }));
    const predecessors = rejected.map((row) => ({ ...row, itemId: `earlier-${row.itemId}`, sourceRowId: `earlier-${row.sourceRowId}`,
      originalResourceCd: '305', effectiveResourceCd: '305', processOrder: '1',
      fhincd: reason === 'part-variant' ? ` ${row.fhincd} ` : row.fhincd }));
    const tail = item({ itemId: 'row:tail', sourceRowId: 'tail', fhincd: 'TAIL' });
    mocks.items = [...rejected, ...predecessors, tail];
    const sqlRows = [...rejected, tail].map((row) => ({ id: row.sourceRowId, fseiban: 'S', parentId: row.itemId }));
    mocks.query.mockImplementation(async (sql) => sqlRows.filter((row) => !sqlExcludedParents(sql).has(row.parentId)).slice(0, candidatePageSize));
    // A subsequent opening sees the successful lot removed, rather than retrying an empty first page forever.
    mocks.split.mockImplementation(async () => { sqlRows.pop(); });
    expect(await autoSplitSessakuUnits({ siteKey: 'paged' })).toEqual({ splitCount: 1, skippedCount: 0, hasMore: false });
    expect(mocks.query).toHaveBeenCalledTimes(Math.ceil((rejected.length + 1) / candidatePageSize));
    expect(mocks.split).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ parentItemId: tail.itemId }));
    expect(await autoSplitSessakuUnits({ siteKey: 'paged' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: false });
    expect(mocks.split).toHaveBeenCalledTimes(1);
    expect(mocks.mark).not.toHaveBeenCalled();
  });
  it.each(['projection', 'locked'])('passes more than 50 permanent %s rejections to split a normal tail', async (stage) => {
    const rejected = Array.from({ length: 66 }, (_, i) => item({ itemId: `row:${i}`, sourceRowId: `source-${i}`,
      fhincd: `PART-${i}`, plannedQuantity: stage === 'projection' ? 1 : 3 }));
    const tail = item({ itemId: 'row:tail', sourceRowId: 'tail', fhincd: 'TAIL' });
    mocks.items = [...rejected, tail];
    const sqlRows = mocks.items.map((row) => ({ id: row.sourceRowId, fseiban: 'S', parentId: row.itemId }));
    mocks.query.mockImplementation(async (sql) => sqlRows.filter((row) => !sqlExcludedParents(sql).has(row.parentId)).slice(0, candidatePageSize));
    mocks.split.mockImplementation(async ({ parentItemId }) => {
      if (parentItemId !== tail.itemId) throw new ApiError(409, 'permanent', undefined, 'LATER_PROCESS_PIECE_COMPLETED');
      return { pieceSetVersion: 1 };
    });
    expect(await autoSplitSessakuUnits({ siteKey: 'permanent-head' })).toEqual({ splitCount: 1,
      skippedCount: stage === 'locked' ? 66 : 0, hasMore: false });
    expect(mocks.query).toHaveBeenCalledTimes(Math.ceil(sqlRows.length / candidatePageSize));
    expect(mocks.split).toHaveBeenCalledTimes(stage === 'locked' ? 67 : 1);
    expect(mocks.mark).not.toHaveBeenCalled();
  });
  it.each(['sets', 'details', 'overrides', 'ranks'] as const)('does not begin the next read when %s consumes the runner deadline', async (stage) => {
    mocks.items = [item()];
    const expire = async () => { vi.mocked(performance.now).mockReturnValue(AUTO_UNIT_SPLIT_RUNNER_TIMEOUT_MS); return new Map(); };
    mocks[stage].mockImplementation(expire);
    expect(await autoSplitSessakuUnits({ siteKey: 'read-deadline' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: true });
    const sequence = ['sets', 'details', 'overrides', 'ranks'] as const;
    for (const next of sequence.slice(sequence.indexOf(stage) + 1)) expect(mocks[next]).not.toHaveBeenCalled();
    expect(mocks.projection).not.toHaveBeenCalled(); expect(mocks.split).not.toHaveBeenCalled();
  });
  it.each([false, true])('stops paging at the discovery deadline and retains a retry (tail=%s)', async (hasTail) => {
    mocks.items = Array.from({ length: hasTail ? candidatePageSize : AUTO_UNIT_SPLIT_MAX_LOTS }, (_, i) => item({ itemId: `row:${i}`, sourceRowId: `source-${i}`,
      fhincd: `PART-${i}`, plannedQuantity: 1 }));
    mocks.query.mockResolvedValue(mocks.items.map((row) => ({ id: row.sourceRowId, fseiban: 'S', parentId: row.itemId })));
    mocks.projection.mockImplementation(() => {
      vi.mocked(performance.now).mockReturnValue(AUTO_UNIT_SPLIT_BUDGET_MS);
      return { items: mocks.items };
    });
    expect(await autoSplitSessakuUnits({ siteKey: 'paging-deadline' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: hasTail });
    expect(mocks.query).toHaveBeenCalledTimes(1); expect(mocks.audit.mock.calls.filter(([audit]) => audit.action === 'auto_unit_split_lot')).toHaveLength(0);
  });
  it.each(['query', 'rows', 'sets', 'details', 'overrides', 'ranks', 'projection'] as const)(
    'commits the completed lot after the second-page %s JS deadline', async (stage) => {
      await completedLotThenPageTimeout(stage, false);
    });
  it.each(['query', 'rows', 'sets', 'details', 'overrides', 'ranks'] as const)(
    'commits the completed lot after the second-page %s SQL timeout', async (stage) => {
      await completedLotThenPageTimeout(stage, true);
    });
  async function completedLotThenPageTimeout(stage: 'query' | 'rows' | 'sets' | 'details' | 'overrides' | 'ranks' | 'projection', sqlTimeout: boolean) {
    mocks.items = Array.from({ length: 8 }, (_, i) => item({ itemId: `row:${i}`, sourceRowId: `source-${i}`,
      fhincd: `PART-${i}`, plannedQuantity: i === 0 || i >= candidatePageSize ? 3 : 1 }));
    const sqlRows = mocks.items.map((row) => ({ id: row.sourceRowId, fseiban: 'S', parentId: row.itemId }));
    let secondPage = false;
    mocks.query.mockImplementation(async (sql) => {
      const excluded = sqlExcludedParents(sql);
      secondPage = excluded.size > 0;
      return sqlRows.filter((row) => !excluded.has(row.parentId)).slice(0, candidatePageSize);
    });
    const original = mocks[stage].getMockImplementation()!;
    mocks[stage].mockImplementation(async (...args: unknown[]) => {
      const value = await original(...args);
      if (secondPage) {
        if (sqlTimeout) throw Object.assign(new Error('statement timeout'), { code: 'P2010', meta: { code: '57014' } });
        vi.mocked(performance.now).mockReturnValue(AUTO_UNIT_SPLIT_BUDGET_MS);
      }
      return value;
    });
    if (stage === 'projection') mocks.projection.mockImplementation(() => {
      if (secondPage) vi.mocked(performance.now).mockReturnValue(AUTO_UNIT_SPLIT_BUDGET_MS);
      return { items: mocks.items };
    });
    expect(await autoSplitSessakuUnits({ siteKey: `completed-page-${stage}-${sqlTimeout}` }))
      .toEqual({ splitCount: 1, skippedCount: 0, hasMore: true });
    await expect(mocks.transaction.mock.results[0].value).resolves.toEqual({ splitCount: 1, skippedCount: 0, hasMore: true });
    expect(mocks.split).toHaveBeenCalledTimes(1);
    expect(mocks.execute).toHaveBeenCalledWith('SAVEPOINT auto_unit_split_page');
    expect(mocks.execute).toHaveBeenCalledWith('RELEASE SAVEPOINT auto_unit_split_page');
    expect(mocks.execute).toHaveBeenCalledWith('ROLLBACK TO SAVEPOINT auto_unit_split_page');
    expect(mocks.callLog).toHaveBeenCalledWith(expect.objectContaining({ processedLotCount: 1 }), expect.any(String));
  }
  it.each(['budget', 'statement-timeout'])('retains a retry when a page after exclusions overruns the discovery deadline (%s)', async (kind) => {
    mocks.items = Array.from({ length: 8 }, (_, i) => item({ itemId: `row:${i}`, sourceRowId: `source-${i}`,
      fhincd: `PART-${i}`, plannedQuantity: 1 }));
    const sqlRows = mocks.items.map((row) => ({ id: row.sourceRowId, fseiban: 'S', parentId: row.itemId }));
    mocks.query.mockImplementation(async (sql) => {
      const excluded = sqlExcludedParents(sql);
      if (excluded.size) {
        if (kind === 'statement-timeout') throw Object.assign(new Error('canceling statement due to statement timeout'), { code: 'P2010', meta: { code: '57014' } });
        vi.mocked(performance.now).mockReturnValue(AUTO_UNIT_SPLIT_BUDGET_MS + 1);
      }
      return sqlRows.filter((row) => !excluded.has(row.parentId)).slice(0, candidatePageSize);
    });
    expect(await autoSplitSessakuUnits({ siteKey: 'paging-overrun' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: true });
    expect(mocks.query).toHaveBeenCalledTimes(2); expect(mocks.audit.mock.calls.filter(([audit]) => audit.action === 'auto_unit_split_lot')).toHaveLength(0); expect(mocks.split).not.toHaveBeenCalled();
  });
  it('re-evaluates TS process-order rejections on every opening without permanent history', async () => {
    mocks.items = [item({ processOrder: 'A' }), item({ itemId: 'lower', sourceRowId: 'lower', processOrder: 'a' })];
    for (let call = 0; call < 2; call++) {
      expect(await autoSplitSessakuUnits({ siteKey: 'process-rejected' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: false });
    }
    expect(mocks.query).toHaveBeenCalledTimes(2); expect(mocks.rows).toHaveBeenCalledTimes(2);
    expect(mocks.split).not.toHaveBeenCalled(); expect(mocks.mark).not.toHaveBeenCalled();
  });
  it('continues across calls after seven TS-rejected heads consume the discovery budget', async () => {
    const rejected = Array.from({ length: 7 }, (_, i) => item({ itemId: `row:slow-${i}`, sourceRowId: `slow-${i}`,
      fhincd: `PART-${i}`, processOrder: 'B' }));
    const tail = item({ itemId: 'row:slow-tail', sourceRowId: 'slow-tail', fhincd: 'TAIL' });
    mocks.items = [...rejected, ...rejected.map((row) => ({ ...row, itemId: `earlier-${row.itemId}`,
      sourceRowId: `earlier-${row.sourceRowId}`, processOrder: 'A', originalResourceCd: '305' })), tail];
    const rows = [...rejected, tail].map((row) => ({ id: row.sourceRowId, fseiban: 'S', parentId: row.itemId, inputVersion: 'v1' }));
    mocks.query.mockImplementation(async (sql) => {
      const cached = sql.values.filter((value: unknown) => typeof value === 'string' && value.startsWith('[{'))
        .flatMap((value: string) => JSON.parse(value)) as { parentId: string; inputVersion: string }[];
      return rows.filter((row) => !sqlExcludedParents(sql).has(row.parentId)
        && !cached.some((entry) => entry.parentId === row.parentId && entry.inputVersion === row.inputVersion)).slice(0, candidatePageSize);
    });
    const now = vi.mocked(performance.now);
    mocks.projection.mockImplementationOnce(() => { now.mockReturnValue(3000); return { items: mocks.items }; });
    expect(await autoSplitSessakuUnits({ siteKey: 'cross-call-budget' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: true });
    expect(mocks.query).toHaveBeenCalledTimes(1);
    now.mockReturnValue(5000);
    expect(await autoSplitSessakuUnits({ siteKey: 'cross-call-budget' })).toEqual({ splitCount: 1, skippedCount: 0, hasMore: false });
    expect(mocks.split).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ parentItemId: tail.itemId }));
    expect(mocks.history).not.toHaveBeenCalled(); expect(mocks.mark).not.toHaveBeenCalled();
  });
  it.each(['AUTO_UNIT_SPLIT_INELIGIBLE', 'RESOURCE_CATEGORY_MISMATCH', 'LATER_PROCESS_PIECE_COMPLETED', 'COMPLETED_PIECE', 'EXTERNALLY_COMPLETED_ITEM'])('remembers unchanged %s heads across calls, then invalidates on input change', async (code) => {
    const heads = Array.from({ length: 3 }, (_, i) => item({ itemId: `row:permanent-${i}`, sourceRowId: `permanent-${i}`, fhincd: `HEAD-${i}` }));
    const tail = item({ itemId: 'row:tail', sourceRowId: 'tail', fhincd: 'TAIL' });
    mocks.items = [...heads, tail];
    const rows = mocks.items.map((row) => ({ id: row.sourceRowId, fseiban: 'S', parentId: row.itemId, inputVersion: 'v1' }));
    mocks.query.mockImplementation(async (sql) => {
      const cached = sql.values.filter((value: unknown) => typeof value === 'string' && value.startsWith('[{'))
        .flatMap((value: string) => JSON.parse(value)) as { parentId: string; inputVersion: string }[];
      return rows.filter((row) => !sqlExcludedParents(sql).has(row.parentId)
        && !cached.some((entry) => entry.parentId === row.parentId && entry.inputVersion === row.inputVersion));
    });
    let elapsed = 0;
    mocks.split.mockImplementation(async ({ parentItemId }) => {
      elapsed += 3000; vi.mocked(performance.now).mockReturnValue(elapsed);
      if (parentItemId !== tail.itemId) throw new ApiError(409, 'permanent', undefined, code);
      return { pieceSetVersion: 1 };
    });
    const siteKey = `cached-${code}`;
    for (let call = 0; call < heads.length; call++) {
      expect(await autoSplitSessakuUnits({ siteKey })).toEqual({ splitCount: 0, skippedCount: 1, hasMore: true });
    }
    expect(await autoSplitSessakuUnits({ siteKey })).toEqual({ splitCount: 1, skippedCount: 0, hasMore: true });
    expect(mocks.split).toHaveBeenCalledTimes(4);
    rows[0].inputVersion = 'v2';
    expect(await autoSplitSessakuUnits({ siteKey })).toEqual({ splitCount: 0, skippedCount: 1, hasMore: true });
    expect(mocks.split.mock.calls.at(-1)![0].parentItemId).toBe(heads[0].itemId);
  });
  it.each(['P2034', 'STALE_SESSAKU_PIECES', 'STALE_PLANNING_BOARD_ITEM', 'SOURCE_ITEM_MISSING', 'PIECE_REFERENCED'])(
    'does not remember reloadable %s with unchanged inputVersion', async (code) => {
      mocks.items = [item()];
      mocks.query.mockResolvedValue([{ id: 'source', fseiban: 'S', parentId: 'row:one', inputVersion: 'v1' }]);
      mocks.split.mockRejectedValueOnce(code === 'P2034' ? serializationConflict() : new ApiError(409, 'reload', undefined, code));
      const siteKey = `reloadable-${code}`;
      expect(await autoSplitSessakuUnits({ siteKey })).toEqual({ splitCount: 0, skippedCount: 1, hasMore: true });
      expect(await autoSplitSessakuUnits({ siteKey })).toEqual({ splitCount: 1, skippedCount: 0, hasMore: false });
      expect(mocks.query.mock.calls[1][0].sql).not.toContain('JSONB_TO_RECORDSET');
    });
  it('keeps candidate lock waits retryable', async () => {
    mocks.batch.mockImplementationOnce(async (_tx, _ids, work) => work(['row:lock-wait']));
    mocks.query.mockRejectedValueOnce(Object.assign(new Error('lock timeout'), { code: 'P2010', meta: { code: '55P03' } }));
    expect(await autoSplitSessakuUnits({ siteKey: 'candidate-lock' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: true });
    expect(mocks.warn).not.toHaveBeenCalled();
  });
  it('caps later lots at the remaining request budget', async () => {
    mocks.items = [item(), item({ itemId: 'row:two', fhincd: 'TWO' }), item({ itemId: 'row:three', fhincd: 'THREE' })];
    mocks.split.mockImplementationOnce(async ({ deadline }) => {
      expect(deadline).toBe(3000); vi.mocked(performance.now).mockReturnValue(2900);
      return { pieceSetVersion: 1 };
    }).mockImplementationOnce(async ({ deadline }) => {
      expect(deadline).toBe(3000); vi.mocked(performance.now).mockReturnValue(3000);
      return { pieceSetVersion: 1 };
    });
    expect(await autoSplitSessakuUnits({ siteKey: 'remaining' })).toEqual({ splitCount: 2, skippedCount: 0, hasMore: true });
    expect(mocks.split).toHaveBeenCalledTimes(2);
  });
  it('expires structural rejections after three minutes and isolates them by site', async () => {
    mocks.items = [item({ processOrder: 'B' }), item({ itemId: 'earlier', sourceRowId: 'earlier', processOrder: 'A', originalResourceCd: '305' })];
    mocks.query.mockResolvedValue([{ id: 'source', fseiban: 'S', parentId: 'row:one', inputVersion: 'v1' }]);
    await autoSplitSessakuUnits({ siteKey: 'ttl' });
    expect(hasPendingAutoSplitInputs('ttl')).toBe(true);
    expect(hasPendingAutoSplitInputs('never-scanned')).toBe(false);
    await autoSplitSessakuUnits({ siteKey: 'ttl' });
    expect(mocks.query.mock.calls[1][0].values).toContainEqual(expect.stringContaining('v1'));
    await autoSplitSessakuUnits({ siteKey: 'different-site' });
    expect(mocks.query.mock.calls[2][0].sql).not.toContain('JSONB_TO_RECORDSET');
    vi.mocked(performance.now).mockReturnValue(180000);
    await autoSplitSessakuUnits({ siteKey: 'ttl' });
    expect(mocks.query.mock.calls[3][0].sql).not.toContain('JSONB_TO_RECORDSET');
  });
  it.each([2700, 2950, 3000])('gives the first lot 3000ms after preprocessing takes %sms', async (elapsed) => {
    const now = vi.mocked(performance.now);
    mocks.items = [item()];
    mocks.ranks.mockImplementation(async () => { now.mockReturnValue(elapsed); return { rows: new Map() }; });
    mocks.split.mockImplementation(async ({ deadline }) => {
      expect(deadline).toBe(elapsed + 3000);
      now.mockReturnValue(elapsed + 1000);
      if (performance.now() >= deadline) throw new ApiError(409, 'budget', undefined, 'AUTO_UNIT_SPLIT_BUDGET');
      return { pieceSetVersion: 1 };
    });
    expect(await autoSplitSessakuUnits({ siteKey: `nearly-expired-${elapsed}` })).toEqual({ splitCount: 1, skippedCount: 0, hasMore: true });
    expect(mocks.split).toHaveBeenCalledTimes(1);
  });
  it('attempts the first lot even if candidate discovery consumes the budget', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    mocks.items = [item(), item({ itemId: 'row:two' })];
    mocks.rows.mockImplementation(async () => { now.mockReturnValue(4000); return []; });
    try {
      expect(await autoSplitSessakuUnits({ siteKey: 'slow-discovery' })).toEqual({ splitCount: 1, skippedCount: 0, hasMore: true });
      expect(mocks.split).toHaveBeenCalledTimes(1);
      expect(mocks.split).toHaveBeenCalledWith(expect.objectContaining({ deadline: 7000 }));
    } finally { now.mockRestore(); }
  });
  it.each([AUTO_UNIT_SPLIT_RUNNER_TIMEOUT_MS - AUTO_UNIT_SPLIT_RUNNER_MARGIN_MS,
    AUTO_UNIT_SPLIT_RUNNER_TIMEOUT_MS + 1])('does not start a split after runner discovery consumes %sms', async (elapsed) => {
    const now = vi.mocked(performance.now).mockReturnValue(0);
    mocks.items = [item()];
    mocks.rows.mockImplementation(async () => { now.mockReturnValue(elapsed); return []; });
    expect(await autoSplitSessakuUnits({ siteKey: `expired-${elapsed}` })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: true });
    expect(mocks.split).not.toHaveBeenCalled();
  });
  it('clamps the lot timeout to the runner deadline and stops before another lot', async () => {
    const now = vi.mocked(performance.now).mockReturnValue(0);
    const safeDeadline = AUTO_UNIT_SPLIT_RUNNER_TIMEOUT_MS - AUTO_UNIT_SPLIT_RUNNER_MARGIN_MS;
    mocks.items = [item(), item({ itemId: 'row:two' })];
    mocks.rows.mockImplementation(async () => { now.mockReturnValue(safeDeadline - 500); return []; });
    mocks.split.mockImplementation(async () => { now.mockReturnValue(AUTO_UNIT_SPLIT_RUNNER_TIMEOUT_MS + 1); });
    expect(await autoSplitSessakuUnits({ siteKey: 'runner-grace' })).toEqual({ splitCount: 1, skippedCount: 0, hasMore: true });
    expect(mocks.split).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ deadline: safeDeadline }));
    expect(AUTO_UNIT_SPLIT_RUNNER_TIMEOUT_MS).toBeGreaterThan(AUTO_UNIT_SPLIT_BUDGET_MS + AUTO_UNIT_SPLIT_FIRST_LOT_GRACE_MS + AUTO_UNIT_SPLIT_RUNNER_MARGIN_MS);
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: AUTO_UNIT_SPLIT_RUNNER_TIMEOUT_MS, maxWait: 1000 });
  });
  it('preserves the existing creation feature gate', async () => {
    vi.stubEnv('SESSAKU_PIECES_CREATE_ENABLED', 'false');
    expect(await autoSplitSessakuUnits({ siteKey: 'site' })).toEqual({ splitCount: 0, skippedCount: 0, hasMore: false });
    expect(mocks.audit.mock.calls.filter(([audit]) => audit.action === 'auto_unit_split_lot')).toHaveLength(0); expect(mocks.tryLock).not.toHaveBeenCalled();
    expect(mocks.split).not.toHaveBeenCalled();
  });
});
