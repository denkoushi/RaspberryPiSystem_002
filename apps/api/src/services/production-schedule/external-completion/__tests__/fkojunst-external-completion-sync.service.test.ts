import { synchronizeSessakuPieceSources } from '../../sessaku-pieces/piece-sync.js';
import { encodeSessakuPieceKey, type SessakuPieceSet } from '../../sessaku-pieces/piece-key.js';
import { filterPieceSyncKeys } from '../../sessaku-pieces/piece-sync-filter.js';
import * as pipeline from '../../fkojunst-status-mail-sync.pipeline.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { logger } from '../../../../lib/logger.js';
import type { FkojunstMailNormalizedRow } from '../../fkojunst-mail-row.types.js';
import * as repo from '../fkojunst-external-completion-sync.repository.js';
import { FkojunstExternalCompletionSyncService } from '../fkojunst-external-completion-sync.service.js';

vi.mock('../fkojunst-external-completion-sync.repository.js', () => ({
  EXTERNAL_COMPLETION_TX_TIMEOUT_MS: 600_000,
  replaceAllWinnerExternalCompletionStatesFromMailSync: vi.fn(),
}));

function mockRow(
  partial: Partial<FkojunstMailNormalizedRow> & Pick<FkojunstMailNormalizedRow, 'fkojun' | 'fkoteicd' | 'fsezono'>
): FkojunstMailNormalizedRow {
  return {
    sourceRowId: partial.sourceRowId ?? 'src',
    fkojun: partial.fkojun,
    fkoteicd: partial.fkoteicd,
    fsezono: partial.fsezono,
    statusCode: partial.statusCode ?? 'S',
    sourceUpdatedAt: partial.sourceUpdatedAt ?? new Date('2026-05-02T00:00:00.000Z'),
    hasUnparseableDate: partial.hasUnparseableDate ?? false,
  };
}

function mockReconcileService() {
  return {
    reconcileStaleAssignments: vi.fn().mockResolvedValue({ scanned: 0, released: 0 }),
  };
}

describe('FkojunstExternalCompletionSyncService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(pipeline, 'replaceFkojunstMailProjections').mockResolvedValue({
      matched: 0, unmatched: 0, upserted: 0, pruned: 0, prunedEvidence: 0,
    });
  });

  it('dedupe 後 CSV が無い相当（配列空）なら同期しない', async () => {
    const prismaMock = { $transaction: vi.fn() };
    const svc = new FkojunstExternalCompletionSyncService({
      prismaClient: prismaMock as never,
    });

    const r = await svc.syncFromDedupedStatusMailRows([]);

    expect(r).toEqual({ skipped: true, reason: 'empty_status_csv' });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(repo.replaceAllWinnerExternalCompletionStatesFromMailSync).not.toHaveBeenCalled();
  });

  it('dedupe 後に行があれば transaction 内で全 winner の外部完了を再計算する', async () => {
    let txArg: unknown;
    const prismaMock = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<void>) => {
        txArg = { mockTx: true, $executeRaw: vi.fn() };
        await fn(txArg);
      }),
    };

    vi.mocked(repo.replaceAllWinnerExternalCompletionStatesFromMailSync).mockResolvedValue(undefined);

    const svc = new FkojunstExternalCompletionSyncService({
      prismaClient: prismaMock as never,
      orderAssignmentReconciliationService: mockReconcileService() as never,
    });

    const rows = [
      mockRow({ fkojun: '10', fkoteicd: 'R01', fsezono: '0001', sourceRowId: 'a' }),
      mockRow({ fkojun: '10', fkoteicd: 'R01', fsezono: '0001', sourceRowId: 'b' }),
    ];

    const r = await svc.syncFromDedupedStatusMailRows(rows);

    expect(r).toEqual({ skipped: false });
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(repo.replaceAllWinnerExternalCompletionStatesFromMailSync).toHaveBeenCalledTimes(1);
    expect(repo.replaceAllWinnerExternalCompletionStatesFromMailSync).toHaveBeenCalledWith(txArg, true);
    expect(pipeline.replaceFkojunstMailProjections).not.toHaveBeenCalled();
  });
  it.each([false, true])('refreshes missing-hours candidates after schedule ingest (process now present=%s)', async (present) => {
    const mail = mockRow({ fsezono: '0004091808', fkojun: '710', fkoteicd: '587', statusCode: 'R' });
    vi.spyOn(pipeline, 'loadFkojunstMailSyncSnapshot').mockResolvedValue({ scanned: 1, dedupedRows: [mail],
      normalized: 1, scheduleProducts: new Set([mail.fsezono]), processChangeResidualEvidenceInputs: [],
      skippedInvalidStatus: 0, skippedUnparseableDate: 0, rowsRevision: '42' });
    const donor = { id: 'new-donor', ProductNo: '0004091808', FKOJUN: present ? '710' : '200', FSIGENCD: '587' };
    const tx = { $executeRaw: vi.fn(), $queryRaw: vi.fn().mockResolvedValue([{ revision: 42n }])
      .mockResolvedValueOnce([{ revision: 42n }]).mockResolvedValueOnce([{ product: mail.fsezono }])
      .mockResolvedValueOnce([donor]).mockResolvedValueOnce([{ product: mail.fsezono }]).mockResolvedValueOnce([{ revision: 42n }]).mockResolvedValueOnce([{ product: mail.fsezono }]),
      productionScheduleMissingStandardHoursProcess: {
        findMany: vi.fn().mockResolvedValue(present ? [{ id: 'old-evidence', ...mail }] : []),
        deleteMany: vi.fn(), createMany: vi.fn()
      } };
    const client = { $transaction: vi.fn(async (work: (value: typeof tx) => Promise<unknown>) => work(tx)) };
    const service = new FkojunstExternalCompletionSyncService({ prismaClient: client as never,
      orderAssignmentReconciliationService: mockReconcileService() as never });
    await service.syncFromCurrentStatusMailDashboard();
    expect(pipeline.replaceFkojunstMailProjections).toHaveBeenCalledWith(tx, [mail], true);
    expect(pipeline.replaceFkojunstMailProjections).toHaveBeenCalledBefore(vi.mocked(repo.replaceAllWinnerExternalCompletionStatesFromMailSync));
    expect(tx.productionScheduleMissingStandardHoursProcess.deleteMany).toHaveBeenCalledTimes(present ? 1 : 0);
    if (present) expect(tx.productionScheduleMissingStandardHoursProcess.createMany).not.toHaveBeenCalled();
    else expect(tx.productionScheduleMissingStandardHoursProcess.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ csvDashboardRowId: 'new-donor', fkojun: '710' })] });
  });

  it('does not replace candidates when the retained mail source changed before schedule refresh', async () => {
    vi.spyOn(pipeline, 'loadFkojunstMailSyncSnapshot').mockResolvedValue({ scanned: 1, dedupedRows: [mockRow({ fsezono: '1', fkojun: '710', fkoteicd: '587' })],
      normalized: 1, scheduleProducts: new Set(['1']), processChangeResidualEvidenceInputs: [],
      skippedInvalidStatus: 0, skippedUnparseableDate: 0, rowsRevision: '42' });
    const tx = { $executeRaw: vi.fn(), $queryRaw: vi.fn().mockResolvedValue([{ revision: 43n }]),
      productionScheduleMissingStandardHoursProcess: { findMany: vi.fn() } };
    const client = { $transaction: vi.fn(async (work: (value: typeof tx) => Promise<unknown>) => work(tx)) };
    const reconcile = mockReconcileService();
    const service = new FkojunstExternalCompletionSyncService({ prismaClient: client as never,
      orderAssignmentReconciliationService: reconcile as never });
    await expect(service.syncFromCurrentStatusMailDashboard()).resolves.toEqual({ skipped: false });
    expect(logger.warn).toHaveBeenCalledWith({}, expect.stringContaining('next status-mail sync'));
    expect(logger.error).not.toHaveBeenCalled();
    expect(repo.replaceAllWinnerExternalCompletionStatesFromMailSync).toHaveBeenCalledWith(tx, true);
    expect(pipeline.replaceFkojunstMailProjections).not.toHaveBeenCalled();
    expect(reconcile.reconcileStaleAssignments).toHaveBeenCalledTimes(1);
    expect(tx.productionScheduleMissingStandardHoursProcess.findMany).not.toHaveBeenCalled();
  });

  it.each(['transaction', 'replacement'])('continues external completion after %s failure', async (stage) => {
    vi.spyOn(pipeline, 'loadFkojunstMailSyncSnapshot').mockResolvedValue({ scanned: 1,
      dedupedRows: [mockRow({ fsezono: '1', fkojun: '710', fkoteicd: '587' })],
      normalized: 1, scheduleProducts: new Set(['1']), processChangeResidualEvidenceInputs: [],
      skippedInvalidStatus: 0, skippedUnparseableDate: 0, rowsRevision: '42' });
    const error = new Error('candidate refresh failed');
    const tx = { $executeRaw: vi.fn(), $queryRaw: vi.fn().mockResolvedValue([{ revision: 42n }])
      .mockResolvedValueOnce([{ revision: 42n }]).mockResolvedValueOnce([{ product: '1' }]).mockResolvedValueOnce([]),
      productionScheduleMissingStandardHoursProcess: { findMany: vi.fn().mockRejectedValue(error) } };
    const client = { $transaction: vi.fn(async (work: (value: typeof tx) => Promise<unknown>) => work(tx)) };
    if (stage === 'transaction') client.$transaction.mockRejectedValueOnce(error);
    const reconcile = mockReconcileService();
    const service = new FkojunstExternalCompletionSyncService({ prismaClient: client as never,
      orderAssignmentReconciliationService: reconcile as never });
    await expect(service.syncFromCurrentStatusMailDashboard()).resolves.toEqual({ skipped: false });
    expect(logger.error).toHaveBeenCalledWith({ err: error }, expect.stringContaining('continuing external completion'));
    expect(repo.replaceAllWinnerExternalCompletionStatesFromMailSync).toHaveBeenCalledWith(tx, true);
    expect(reconcile.reconcileStaleAssignments).toHaveBeenCalledTimes(1);
  });

});

describe('mail piece synchronization filter', () => {
  function makeSet(id: string, fseiban = 'S', sourcePieceSetId: string | null = null): SessakuPieceSet {
    const now = new Date();
    return {
      id, fseiban, fhincd: 'P', fsigencd: '021', fkojun: id, productNo: '1', csvDashboardId: 'dashboard',
      version: 1, nextPosition: 2, autoUnitSplitHeldAt: null, plannedQuantity: 3, quantityWarning: null,
      createdAt: now, updatedAt: now, sourcePieceSetId,
      pieces: [{ id: id + '-piece', pieceSetId: id, position: 1, quantity: 3, isCompleted: false,
        completedAt: null, createdAt: now, updatedAt: now, sourcePieceId: sourcePieceSetId && sourcePieceSetId + '-piece',
        opCompletions: [], opSplits: [] }]
    };
  }
  const state = { external: false, plannedQuantity: 3 };
  function select(sets: SessakuPieceSet[], changed = new Set<string>()) {
    return filterPieceSyncKeys(sets, sets, new Map(sets.map(set => [encodeSessakuPieceKey(set), state])), changed);
  }

  it('reuses winner, external and supplement but reads progress for both reconciliations', async () => {
    const set = makeSet('1');
    const winners = new Map([[encodeSessakuPieceKey(set), { ...state, id: 'row', previousCompleted: true }]]);
    const progress = vi.fn().mockResolvedValue(null);
    const reread = vi.fn();
    const tx = {
      $queryRaw: reread, productionScheduleExternalCompletion: { findUnique: reread },
      productionScheduleOrderSupplement: { findUnique: reread, findFirst: reread },
      productionScheduleProgress: { findUnique: progress },
      productionScheduleSessakuPieceSet: { findUnique: async () => set, findMany: async () => [] },
      productionScheduleSessakuPieceOpCompletion: { findMany: async () => [] }
    };
    await synchronizeSessakuPieceSources(tx as never, [set], new Set(), winners);
    expect(reread).not.toHaveBeenCalled();
    expect(progress).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenCalledWith({ where: { csvDashboardRowId: 'row' } });
  });

  it('skips balanced cutting and linked later pieces with no progress record', () => {
    const cutting = makeSet('1');
    const later = makeSet('2', 'S', cutting.id);
    expect(select([cutting])).toEqual([]);
    expect(select([later, cutting])).toEqual([]);
  });

  it('skips matching completed progress', () => {
    const set = makeSet('1');
    set.pieces[0].isCompleted = true;
    const winners = new Map([[encodeSessakuPieceKey(set), { ...state, previousCompleted: true }]]);
    expect(filterPieceSyncKeys([set], [set], winners, new Set())).toEqual([]);
  });

  it('keeps the whole part in input order for quantity drift alone', () => {
    const cutting = makeSet('1');
    const later = makeSet('2', 'S', cutting.id);
    later.pieces[0].quantity = 2;
    expect(select([later, makeSet('3', 'other'), cutting])).toEqual([later, cutting]);
  });

  it('keeps progress drift alone', () => {
    const set = makeSet('1');
    set.pieces[0].isCompleted = true;
    expect(select([set])).toEqual([set]);
  });

  it('keeps an external change even when quantities and progress match', () => {
    const set = makeSet('1');
    expect(select([set], new Set([encodeSessakuPieceKey(set)]))).toEqual([set]);
  });

  it('keeps missing winners and missing sources', () => {
    const set = makeSet('1');
    expect(filterPieceSyncKeys([set], [set], new Map(), new Set())).toEqual([set]);
    const later = makeSet('2', 'S', set.id);
    expect(select([later])).toEqual([later]);
  });

  it('keeps warnings and zero pieces even with balanced totals', () => {
    const set = makeSet('1');
    set.quantityWarning = 'INVALID_PLANNED_QUANTITY';
    expect(select([set])).toEqual([set]);
    set.quantityWarning = null;
    set.pieces.push({ ...set.pieces[0], id: 'zero', position: 2, quantity: 0 });
    expect(select([set])).toEqual([set]);
  });
});
