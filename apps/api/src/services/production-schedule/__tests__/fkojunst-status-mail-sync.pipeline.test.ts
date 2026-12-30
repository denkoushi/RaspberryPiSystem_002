import { replaceAllWinnerExternalCompletionStatesFromMailSync } from '../external-completion/fkojunst-external-completion-sync.repository.js';
vi.mock('../external-completion/fkojunst-external-completion-sync.repository.js', () => ({ EXTERNAL_COMPLETION_TX_TIMEOUT_MS: 600_000, replaceAllWinnerExternalCompletionStatesFromMailSync: vi.fn().mockResolvedValue(undefined) }));
import { describe, expect, it, vi } from 'vitest';

import { buildFkojunstWinnerProcessKey } from '../fkojunst-mail-winner-by-triple.reader.js';
import {
  collectFkojunstMailNormalizedRowsFromSourceRows,
  loadFkojunstMailSyncSnapshot,
  writeWithScheduleProducts,
  buildFkojunstMailReplacementCreateInputs,
  buildFkojunstMailStatusKey,
  dedupeFkojunstMailRowsByLatest,
  FKOJUNST_STATUS_MAIL_SOURCE_ROW_ORDER_BY,
  parseFkojunstStatusMailFupdteDt,
  runFkojunstMailClearTransaction,
  runFkojunstMailReplacementTransaction,
  toFkojunstMailNormalizedRow,
} from '../fkojunst-status-mail-sync.pipeline.js';
import {
  buildProcessChangeResidualEvidenceCreateInputs,
  buildProcessChangeResidualStrongEvidenceFromDedupedRows,
} from '../leaderboard/leaderboard-process-change-residual.materialization.js';
import type { FkojunstMailNormalizedRow } from '../fkojunst-mail-row.types.js';

describe('fkojunst-status-mail-sync.pipeline', () => {
  it('orders raw mail rows by ingest generation before CSV row ordinal', () => {
    expect(FKOJUNST_STATUS_MAIL_SOURCE_ROW_ORDER_BY).toEqual([
      { sourceIngestRun: { completedAt: 'asc' } },
      { sourceIngestRunStartedAt: 'asc' },
      { sourceRowOrdinal: 'asc' },
      { createdAt: 'asc' },
      { id: 'asc' }
    ]);
  });

  it('parses FUPDTEDT in MM/DD/YYYY HH:mm:ss as JST wall clock', () => {
    const d = parseFkojunstStatusMailFupdteDt('04/28/2026 13:05:09');
    expect(d).not.toBeNull();
    expect(d!.toISOString()).toBe('2026-04-28T04:05:09.000Z');
  });

  it('returns null for unparseable FUPDTEDT', () => {
    expect(parseFkojunstStatusMailFupdteDt('2026-04-28')).toBeNull();
    expect(parseFkojunstStatusMailFupdteDt('')).toBeNull();
  });

  it('parses FUPDTEDT as ISO8601 with Z', () => {
    const d = parseFkojunstStatusMailFupdteDt('2026-04-23T15:50:35Z');
    expect(d).not.toBeNull();
    expect(d!.toISOString()).toBe('2026-04-23T15:50:35.000Z');
  });

  it('dedupes by key keeping first row when sourceUpdatedAt ties', () => {
    const first: FkojunstMailNormalizedRow = {
      sourceRowId: 'a',
      fkojun: '1',
      fkoteicd: 'R1',
      fsezono: 'P1',
      statusCode: 'S',
      sourceUpdatedAt: new Date('2026-01-01T00:00:00Z'),
      hasUnparseableDate: false
    };
    const second: FkojunstMailNormalizedRow = {
      ...first,
      sourceRowId: 'b',
      statusCode: 'R'
    };
    const out = dedupeFkojunstMailRowsByLatest([first, second]);
    expect(out).toHaveLength(1);
    expect(out[0]!.sourceRowId).toBe('a');
    expect(out[0]!.statusCode).toBe('S');
  });

  it('dedupes by key keeping latest sourceUpdatedAt', () => {
    const older: FkojunstMailNormalizedRow = {
      sourceRowId: 'a',
      fkojun: '1',
      fkoteicd: 'R1',
      fsezono: 'P1',
      statusCode: 'S',
      sourceUpdatedAt: new Date('2026-01-01T00:00:00Z'),
      hasUnparseableDate: false,
    };
    const newer: FkojunstMailNormalizedRow = {
      ...older,
      sourceRowId: 'b',
      statusCode: 'R',
      sourceUpdatedAt: new Date('2026-02-01T00:00:00Z'),
    };
    const out = dedupeFkojunstMailRowsByLatest([older, newer]);
    expect(out).toHaveLength(1);
    expect(out[0]!.sourceRowId).toBe('b');
    expect(out[0]!.statusCode).toBe('R');
  });

  it('lets a later parseable row replace an older unparseable-date row for the same key', () => {
    const parseable: FkojunstMailNormalizedRow = {
      sourceRowId: 'a',
      sourceRowOrdinal: 2,
      sourceIngestRunStartedAt: new Date('2026-02-01T00:00:00Z'),
      fkojun: '1',
      fkoteicd: 'R1',
      fsezono: 'P1',
      statusCode: 'S',
      sourceUpdatedAt: new Date('2026-02-01T00:00:00Z'),
      hasUnparseableDate: false,
    };
    const unparseable: FkojunstMailNormalizedRow = {
      ...parseable,
      sourceRowId: 'b',
      sourceRowOrdinal: 1,
      sourceIngestRunStartedAt: new Date('2026-02-01T00:00:00Z'),
      statusCode: '?',
      sourceUpdatedAt: new Date('1970-01-01T00:00:00Z'),
      hasUnparseableDate: true,
    };
    const out = dedupeFkojunstMailRowsByLatest([unparseable, parseable]);
    expect(out).toHaveLength(1);
    expect(out[0]!.sourceRowId).toBe('a');
    expect(out[0]!.statusCode).toBe('S');
  });

  it('uses the later source row when a newer row has an unparseable date for the same key', () => {
    const parseable: FkojunstMailNormalizedRow = {
      sourceRowId: 'a',
      sourceRowOrdinal: 1,
      sourceIngestRunStartedAt: new Date('2026-02-01T00:00:00Z'),
      fkojun: '1',
      fkoteicd: 'R1',
      fsezono: 'P1',
      statusCode: 'S',
      sourceUpdatedAt: new Date('2026-02-01T00:00:00Z'),
      hasUnparseableDate: false
    };
    const unparseable: FkojunstMailNormalizedRow = {
      ...parseable,
      sourceRowId: 'b',
      sourceRowOrdinal: 2,
      sourceIngestRunStartedAt: new Date('2026-02-01T00:00:00Z'),
      statusCode: '?',
      sourceUpdatedAt: new Date('1970-01-01T00:00:00Z'),
      hasUnparseableDate: true
    };
    const out = dedupeFkojunstMailRowsByLatest([parseable, unparseable]);
    expect(out).toHaveLength(1);
    expect(out[0]!.sourceRowId).toBe('b');
    expect(out[0]!.statusCode).toBe('?');
  });

  it('uses sourceRowOrdinal order for DEDUP-updated rows even when createdAt order is older', () => {
    const parseable: FkojunstMailNormalizedRow = {
      sourceRowId: 'parseable-new-row-created-later',
      sourceRowOrdinal: 1,
      sourceIngestRunStartedAt: new Date('2026-02-02T00:00:00Z'),
      fkojun: '1',
      fkoteicd: 'R1',
      fsezono: 'P1',
      statusCode: 'R',
      sourceUpdatedAt: new Date('2026-02-01T00:00:00Z'),
      hasUnparseableDate: false
    };
    const unparseableDedupUpdatedExistingRow: FkojunstMailNormalizedRow = {
      ...parseable,
      sourceRowId: 'unparseable-existing-row-created-earlier',
      sourceRowOrdinal: 2,
      sourceIngestRunStartedAt: new Date('2026-02-02T00:00:00Z'),
      statusCode: 'S',
      sourceUpdatedAt: new Date('1970-01-01T00:00:00Z'),
      hasUnparseableDate: true
    };
    const out = dedupeFkojunstMailRowsByLatest([parseable, unparseableDedupUpdatedExistingRow]);
    expect(out).toHaveLength(1);
    expect(out[0]!.sourceRowId).toBe('unparseable-existing-row-created-earlier');
    expect(out[0]!.hasUnparseableDate).toBe(true);
  });

  it('uses ingest generation before sourceRowOrdinal across multiple DEDUP imports', () => {
    const oldParseableHighOrdinal: FkojunstMailNormalizedRow = {
      sourceRowId: 'old-parseable-row-100',
      sourceIngestRunStartedAt: new Date('2026-02-01T00:00:00Z'),
      sourceIngestRunCompletedAt: new Date('2026-02-01T00:10:00Z'),
      sourceRowOrdinal: 100,
      fkojun: '1',
      fkoteicd: 'R1',
      fsezono: 'P1',
      statusCode: 'R',
      sourceUpdatedAt: new Date('2026-02-01T00:00:00Z'),
      hasUnparseableDate: false
    };
    const newUnparseableLowOrdinal: FkojunstMailNormalizedRow = {
      ...oldParseableHighOrdinal,
      sourceRowId: 'new-unparseable-row-1',
      sourceIngestRunStartedAt: new Date('2026-02-02T00:00:00Z'),
      sourceIngestRunCompletedAt: new Date('2026-02-02T00:10:00Z'),
      sourceRowOrdinal: 1,
      statusCode: 'S',
      sourceUpdatedAt: new Date('1970-01-01T00:00:00Z'),
      hasUnparseableDate: true
    };
    const out = dedupeFkojunstMailRowsByLatest([oldParseableHighOrdinal, newUnparseableLowOrdinal]);
    expect(out).toHaveLength(1);
    expect(out[0]!.sourceRowId).toBe('new-unparseable-row-1');
    expect(out[0]!.hasUnparseableDate).toBe(true);
  });

  it('uses completedAt generation before startedAt when concurrent imports finish out of start order', () => {
    const startedLaterCompletedEarlier: FkojunstMailNormalizedRow = {
      sourceRowId: 'started-later-completed-earlier',
      sourceIngestRunStartedAt: new Date('2026-02-02T00:00:00Z'),
      sourceIngestRunCompletedAt: new Date('2026-02-02T00:05:00Z'),
      sourceRowOrdinal: 100,
      fkojun: '1',
      fkoteicd: 'R1',
      fsezono: 'P1',
      statusCode: 'R',
      sourceUpdatedAt: new Date('2026-02-02T00:00:00Z'),
      hasUnparseableDate: false
    };
    const startedEarlierCompletedLater: FkojunstMailNormalizedRow = {
      ...startedLaterCompletedEarlier,
      sourceRowId: 'started-earlier-completed-later',
      sourceIngestRunStartedAt: new Date('2026-02-01T00:00:00Z'),
      sourceIngestRunCompletedAt: new Date('2026-02-02T00:10:00Z'),
      sourceRowOrdinal: 1,
      statusCode: 'S',
      sourceUpdatedAt: new Date('1970-01-01T00:00:00Z'),
      hasUnparseableDate: true
    };
    const out = dedupeFkojunstMailRowsByLatest([
      startedLaterCompletedEarlier,
      startedEarlierCompletedLater
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.sourceRowId).toBe('started-earlier-completed-later');
  });

  it('lets a post-migration parseable row replace a legacy unparseable row without source order metadata', () => {
    const legacyUnparseable: FkojunstMailNormalizedRow = {
      sourceRowId: 'legacy-bad',
      fkojun: '1',
      fkoteicd: 'R1',
      fsezono: 'P1',
      statusCode: 'C',
      sourceUpdatedAt: new Date('1970-01-01T00:00:00Z'),
      hasUnparseableDate: true
    };
    const newParseable: FkojunstMailNormalizedRow = {
      sourceRowId: 'new-good',
      sourceRowOrdinal: 1,
      sourceIngestRunStartedAt: new Date('2026-02-02T00:00:00Z'),
      sourceIngestRunCompletedAt: new Date('2026-02-02T00:10:00Z'),
      fkojun: '1',
      fkoteicd: 'R1',
      fsezono: 'P1',
      statusCode: 'S',
      sourceUpdatedAt: new Date('2026-02-02T00:00:00Z'),
      hasUnparseableDate: false
    };

    const out = dedupeFkojunstMailRowsByLatest([legacyUnparseable, newParseable]);
    expect(out).toHaveLength(1);
    expect(out[0]!.sourceRowId).toBe('new-good');
    expect(out[0]!.statusCode).toBe('S');
  });

  it('keeps unparseable rows conservative when sourceRowOrdinal is missing', () => {
    const parseable: FkojunstMailNormalizedRow = {
      sourceRowId: 'a',
      sourceRowOrdinal: null,
      fkojun: '1',
      fkoteicd: 'R1',
      fsezono: 'P1',
      statusCode: 'S',
      sourceUpdatedAt: new Date('2026-02-01T00:00:00Z'),
      hasUnparseableDate: false
    };
    const unparseable: FkojunstMailNormalizedRow = {
      ...parseable,
      sourceRowId: 'b',
      statusCode: '?',
      sourceUpdatedAt: new Date('1970-01-01T00:00:00Z'),
      hasUnparseableDate: true
    };
    const out = dedupeFkojunstMailRowsByLatest([unparseable, parseable]);
    expect(out).toHaveLength(1);
    expect(out[0]!.sourceRowId).toBe('b');
    expect(out[0]!.statusCode).toBe('?');
  });

  it('normalizes valid S/R/C/P/X/O; C/X は外部完了、O/P は一覧非表示・未完了（異常・空は隠しセンチネル）', () => {
    const base = {
      FKOJUN: '10',
      FKOTEICD: 'r01',
      FSEZONO: '0001',
      FUPDTEDT: '04/28/2026 00:00:00',
    };
    expect(toFkojunstMailNormalizedRow('1', { ...base, FKOJUNST: 's' }).row?.statusCode).toBe('S');
    // 一覧と完了の判定は、整えた値が入っている前提で素の列を比べる。
    expect(toFkojunstMailNormalizedRow('1', { ...base, FKOJUNST: ' c ' }).row?.statusCode).toBe('C');
    expect(toFkojunstMailNormalizedRow('1', { ...base, FKOJUNST: 'O' }).row?.statusCode).toBe('O');
    expect(toFkojunstMailNormalizedRow('1', { ...base, FKOJUNST: '' }).row?.statusCode).toBe('');
    const bad = toFkojunstMailNormalizedRow('1', { ...base, FKOJUNST: 'Z' });
    expect(bad.row?.statusCode).toBe('?');
    expect(bad.skippedInvalidStatus).toBe(true);
  });

  it('keeps rows with unparseable dates as hidden sentinels', () => {
    const row = toFkojunstMailNormalizedRow('1', {
      FKOJUN: '10',
      FKOTEICD: 'r01',
      FSEZONO: '0001',
      FKOJUNST: 'S',
      FUPDTEDT: 'not-a-date',
    });
    expect(row.row).not.toBeNull();
    expect(row.row?.hasUnparseableDate).toBe(true);
    expect(row.skippedUnparseableDate).toBe(true);
  });

  it('keeps only unmatched keys as resource-swap evidence, including non-C and invalid dates', async () => {
    const row: FkojunstMailNormalizedRow = {
      sourceRowId: 's1',
      fkojun: '1',
      fkoteicd: 'R1',
      fsezono: 'PN',
      statusCode: 'S',
      sourceUpdatedAt: new Date('2026-01-01T00:00:00Z'),
      hasUnparseableDate: false,
    };
    const key = buildFkojunstMailStatusKey({ fkojun: '1', fkoteicd: 'R1', fsezono: 'PN' });
    const winnerIdByKey = new Map([[key, 'winner-row']]);
    const { matched, unmatched, createInputs, resourceSwapEvidenceInputs } = await buildFkojunstMailReplacementCreateInputs([row], winnerIdByKey);
    expect(matched).toBe(1);
    expect(unmatched).toBe(0);
    expect(createInputs).toHaveLength(1);
    expect(createInputs[0]!.csvDashboardRowId).toBe('winner-row');
    expect(resourceSwapEvidenceInputs).toEqual([]);

    const empty = await buildFkojunstMailReplacementCreateInputs([row], new Map());
    expect(empty.matched).toBe(0);
    expect(empty.unmatched).toBe(1);
    expect(empty.createInputs).toHaveLength(0);
    expect(empty.resourceSwapEvidenceInputs).toEqual([expect.objectContaining({
      productNo: 'PN', fkojun: '1', resourceCd: 'R1', statusCode: 'S', sourceUpdatedAt: row.sourceUpdatedAt,
    })]);
    expect((await buildFkojunstMailReplacementCreateInputs([{ ...row, hasUnparseableDate: true }], new Map()))
      .resourceSwapEvidenceInputs[0]?.sourceUpdatedAt).toBeNull();

    // winner の無い工程(製造オーダ+工順)は証拠に残さない。
    expect((await buildFkojunstMailReplacementCreateInputs([row], new Map(), new Set())).resourceSwapEvidenceInputs).toEqual([]);
    expect((await buildFkojunstMailReplacementCreateInputs([row], new Map(), new Set([buildFkojunstWinnerProcessKey('PN', '1')])))
      .resourceSwapEvidenceInputs).toHaveLength(1);
  });

  it('replaces process-change residual evidence inside mail replacement transaction', async () => {
    const sourceRowsRevision = '42';
    const tx = {
      productionScheduleMissingStandardHoursProcess: { findMany: vi.fn().mockResolvedValue([]), createMany: vi.fn() },
      productionScheduleSessakuPieceSet: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]) },
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([{ revision: 42n }]),
      productionScheduleProcessChangeResidualEvidence: {
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        createMany: vi.fn().mockResolvedValue({ count: 1 })
      },
      productionScheduleProcessChangeResidualSnapshot: {
        upsert: vi.fn().mockResolvedValue({})
      },
      productionScheduleFkojunstMailStatus: {
        findMany: vi.fn().mockResolvedValue([]),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        createMany: vi.fn()
      },
      productionScheduleFkojunstResourceSwapEvidence: {
        findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn().mockResolvedValue({ count: 0 })
      },
    };
    const client = {
      $transaction: vi.fn(async (work: (txArg: typeof tx) => Promise<unknown>) => work(tx))
    };
    const evidenceInput = {
      sourceCsvDashboardId: 'b7c8d9e0-f1a2-4b3c-9d4e-5f6a7b8c9d0e',
      productNo: 'PCR-TX',
      fkojun: '210',
      resourceCd: '1',
      currentStatusCode: 'R',
      currentSourceUpdatedAt: new Date('2026-01-01T00:00:00.000Z'),
      completedOtherResourceCd: '2',
      completedOtherStatusCode: 'C',
      completedOtherSourceUpdatedAt: new Date('2026-01-02T00:00:00.000Z')
    };

    await runFkojunstMailReplacementTransaction(client as never, {
      scanned: 1,
      dedupedRows: [],
      skippedInvalidStatus: 0,
      skippedUnparseableDate: 0,
      processChangeResidualEvidenceInputs: [evidenceInput],
      sourceRowsRevision
    });

    expect(tx.productionScheduleProcessChangeResidualEvidence.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          sourceCsvDashboardId: evidenceInput.sourceCsvDashboardId
        }
      })
    );
    expect(tx.productionScheduleProcessChangeResidualSnapshot.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          rawMailRowsRevision: sourceRowsRevision,
          evidenceCount: 1
        })
      })
    );
    expect(tx.productionScheduleProcessChangeResidualEvidence.createMany).toHaveBeenCalledWith({
      data: [evidenceInput]
    });
  });
  it.each([false, true])('publishes external completion once inside the mail tx only for live sets: %s', async (hasPieces) => {
    vi.mocked(replaceAllWinnerExternalCompletionStatesFromMailSync).mockClear();
    const tx = {
      productionScheduleMissingStandardHoursProcess: { findMany: vi.fn().mockResolvedValue([]), createMany: vi.fn() }, $executeRaw: vi.fn(), productionScheduleSessakuPieceSet: { findFirst: vi.fn().mockResolvedValue(hasPieces ? { id: 'set' } : null) },
      // 同じ工程の winner は別資源(041)にある。
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'winner', ProductNo: '123', FKOJUN: '01', FSIGENCD: '041' }]),
      productionScheduleFkojunstResourceSwapEvidence: {
        findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn().mockResolvedValue({ count: 0 }), createMany: vi.fn(),
      },
      productionScheduleFkojunstMailStatus: {
        findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn().mockResolvedValue({ count: 0 }) } };
    const client = { $transaction: vi.fn(async (fn: (arg: typeof tx) => Promise<unknown>) => fn(tx)) };
    const mail = toFkojunstMailNormalizedRow('src', { FSEZONO: '123', FKOJUN: '01', FKOTEICD: '021', FKOJUNST: 'P' }).row!;
    const result = await runFkojunstMailReplacementTransaction(client as never, { scanned: 1, dedupedRows: [mail],
      skippedInvalidStatus: 0, skippedUnparseableDate: 1 });
    expect(result.unmatched).toBe(1);
    expect(tx.productionScheduleFkojunstResourceSwapEvidence.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ productNo: '123', fkojun: '01', resourceCd: '021', statusCode: 'P' })],
    });
    expect(replaceAllWinnerExternalCompletionStatesFromMailSync).toHaveBeenCalledTimes(hasPieces ? 1 : 0);
    expect(result.externalCompletionSynced).toBe(hasPieces ? true : undefined);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1); // the original mail critical lock
    if (hasPieces) {
      expect(replaceAllWinnerExternalCompletionStatesFromMailSync).toHaveBeenCalledWith(tx, true);
      expect(tx.productionScheduleFkojunstResourceSwapEvidence.createMany)
        .toHaveBeenCalledBefore(vi.mocked(replaceAllWinnerExternalCompletionStatesFromMailSync));
    }
  });

  it('clears saved swap completion in the same transaction when the evidence is cleared', async () => {
    vi.mocked(replaceAllWinnerExternalCompletionStatesFromMailSync).mockClear();
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const tx = {
      $executeRaw: vi.fn(),
      productionScheduleMissingStandardHoursProcess: { findMany: vi.fn().mockResolvedValue([]) },
      productionScheduleFkojunstMailStatus: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      productionScheduleFkojunstResourceSwapEvidence: { deleteMany },
    };
    const client = { $transaction: vi.fn(async (fn: (arg: typeof tx) => Promise<unknown>) => fn(tx)) };
    await runFkojunstMailClearTransaction(client as never, 0, 0, 0);
    expect(deleteMany).toHaveBeenCalledWith({ where: { sourceCsvDashboardId: 'b7c8d9e0-f1a2-4b3c-9d4e-5f6a7b8c9d0e' } });
    expect(replaceAllWinnerExternalCompletionStatesFromMailSync).toHaveBeenCalledWith(tx, true, 'clear-resource-swap');
    expect(deleteMany).toHaveBeenCalledBefore(vi.mocked(replaceAllWinnerExternalCompletionStatesFromMailSync));
  });
});

describe('状態メールの分割読み', () => {
  const mail = (id: string, FSEZONO: string, FKOTEICD: string, FKOJUNST: string, FUPDTEDT = '04/28/2026 13:05:09') =>
    ({ id, FSEZONO, FKOJUN: '10', FKOTEICD, FKOJUNST, FUPDTEDT });
  const evidence = (rows: FkojunstMailNormalizedRow[]) =>
    buildProcessChangeResidualEvidenceCreateInputs(buildProcessChangeResidualStrongEvidenceFromDedupedRows(rows));

  const scheduleReads = (tx: { $queryRaw: ReturnType<typeof vi.fn> }) =>
    tx.$queryRaw.mock.calls.filter(([query]) => query?.sql?.includes('FSIGENCD')).length;

  function database() {
    const tx = {
      $queryRaw: vi.fn(), $executeRaw: vi.fn(),
      productionScheduleProcessChangeResidualEvidence: { deleteMany: vi.fn(), createMany: vi.fn() },
      productionScheduleProcessChangeResidualSnapshot: { upsert: vi.fn() },
      productionScheduleMissingStandardHoursProcess: { findMany: vi.fn().mockResolvedValue([]) },
      productionScheduleFkojunstMailStatus: {
        findMany: vi.fn().mockResolvedValue([]),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }), createMany: vi.fn().mockResolvedValue({ count: 1 })
      },
      productionScheduleFkojunstResourceSwapEvidence: {
        findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn().mockResolvedValue({ count: 0 }), createMany: vi.fn()
      },
      productionScheduleSessakuPieceSet: { findFirst: vi.fn().mockResolvedValue(null) }
    };
    const client = { $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(tx)) };
    return { tx, client: client as never };
  }

  it.each([0, 4001])('一括読込と日程分の行・日程外を含む証拠・件数が一致する（追加証拠 %i 件）', async (extra) => {
    const { tx, client } = database();
    const original = [
      mail('old', ' A ', '01', 'P', '04/27/2026 13:05:09'),
      mail('outside', 'B', '01', 'R'),
      mail('first', '\tA\u3000', '01', 'S'),
      mail('tie', 'A', '01', 'C'),
      mail('other', 'A', '02', 'C'),
      mail('invalid', 'A', '03', '!', 'bad'),
      mail('valid', 'A', '03', 'R'),
      mail('outside-other', ' B', '02', 'X'),
      ...Array.from({ length: extra }, (_, i) => {
        const product = 'Z' + String(i).padStart(4, '0');
        return [mail(product, product, '01', 'S'), mail(product + '-c', product, '02', 'C')];
      }).flat()
    ];
    const all = collectFkojunstMailNormalizedRowsFromSourceRows(original.map(({ id, ...rowData }) => ({ id, rowData })));
    const expected = dedupeFkojunstMailRowsByLatest(all.normalizedRows);
    const ordered = [...original].sort((a, b) => a.FSEZONO.trim().localeCompare(b.FSEZONO.trim()));
    const fetch = () => {
      tx.$queryRaw.mockResolvedValueOnce(ordered.slice(0, 2));
      for (let i = 2; i < ordered.length; i += 4000) tx.$queryRaw.mockResolvedValueOnce(ordered.slice(i, i + 4000));
      tx.$queryRaw.mockResolvedValueOnce([]);
    };
    const schedule = [{ product: ' A\t' }];
    tx.$queryRaw.mockResolvedValueOnce([{ revision: 42n }]).mockResolvedValueOnce(schedule);
    fetch();
    const snapshot = await loadFkojunstMailSyncSnapshot(client, evidence);
    expect(snapshot.dedupedRows).toEqual(expected.filter((row) => row.fsezono === 'A'));
    expect(snapshot.dedupedRows.map((row) => row.sourceRowId)).toEqual(['first', 'other', 'invalid']);
    expect(tx.$executeRaw.mock.calls[0][1].sql).toMatch(/ORDER BY .*?btrim.*?COLLATE "C",.*?ir\."completedAt" ASC/s);
    tx.$queryRaw.mockResolvedValueOnce([{ revision: 42n }]);
    tx.$queryRaw.mockResolvedValueOnce(schedule)
      .mockResolvedValueOnce([{ id: 'a', ProductNo: 'A', FKOJUN: '10', FSIGENCD: '01' }])
      .mockResolvedValueOnce(schedule);
    const result = await runFkojunstMailReplacementTransaction(client, { ...snapshot, sourceRowsRevision: snapshot.rowsRevision });
    expect(result).toMatchObject({ scanned: original.length, normalized: expected.length, matched: 1,
      unmatched: expected.length - 1, skippedInvalidStatus: 1, skippedUnparseableDate: 1 });
    expect(scheduleReads(tx)).toBe(1);
    const written = tx.productionScheduleProcessChangeResidualEvidence.createMany.mock.calls.flatMap(([arg]) => arg.data);
    expect(written).toHaveLength(extra + 2);
    expect(written).toEqual(evidence(expected));
    expect(tx.productionScheduleFkojunstResourceSwapEvidence.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ resourceCd: '02' }), expect.objectContaining({ resourceCd: '03' })]
    });
  });

  it('最初の読込時には日程該当が0件でもロック後に増えた製造番号の状態を保存する', async () => {
    const { tx, client } = database();
    const added = mail('late', ' A ', '01', 'C');
    tx.$queryRaw.mockResolvedValueOnce([{ revision: 7n }]).mockResolvedValueOnce([])
      .mockResolvedValueOnce([added, mail('other', 'B', '01', 'P')]).mockResolvedValueOnce([]);
    const snapshot = await loadFkojunstMailSyncSnapshot(client, evidence);
    expect(snapshot.dedupedRows).toEqual([]);
    tx.$queryRaw.mockResolvedValueOnce([{ revision: 7n }]).mockResolvedValueOnce([{ product: '\tA' }])
      .mockResolvedValueOnce([added]).mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'new', ProductNo: 'A', FKOJUN: '10', FSIGENCD: '01' }])
      .mockResolvedValueOnce([{ product: '\tA' }]);
    const result = await runFkojunstMailReplacementTransaction(client, { ...snapshot, sourceRowsRevision: snapshot.rowsRevision });
    expect(scheduleReads(tx)).toBe(1);
    expect(tx.$executeRaw.mock.calls[2][0].join('')).toContain('pg_advisory_xact_lock');
    expect(tx.$executeRaw.mock.calls[3][1].values).toContainEqual(['A']);
    expect(tx.productionScheduleFkojunstMailStatus.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ csvDashboardRowId: 'new', statusCode: 'C' })]
    });
    expect(result).toMatchObject({ scanned: 2, normalized: 2, matched: 1, unmatched: 1 });
  });

  it('照合をやり直すときは日程の winner の行を読み直し、増えた製造番号と新しい行の id で保存する', async () => {
    const { tx, client } = database();
    const winner = (id: string, ProductNo = 'A') => ({ id, ProductNo, FKOJUN: '10', FSIGENCD: '01' });
    const both = [{ product: 'A' }, { product: 'B' }];
    tx.$queryRaw.mockResolvedValueOnce([{ product: 'A' }]).mockResolvedValueOnce([winner('old')])
      .mockResolvedValueOnce(both).mockResolvedValueOnce([mail('added', 'B', '01', 'C')]).mockResolvedValueOnce([])
      .mockResolvedValueOnce([winner('new'), winner('added-row', 'B')]).mockResolvedValueOnce(both);
    tx.productionScheduleFkojunstMailStatus.createMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 2 });
    const row = toFkojunstMailNormalizedRow('src', mail('src', 'A', '01', 'C')).row!;
    await runFkojunstMailReplacementTransaction(client, { scanned: 1, dedupedRows: [row], scheduleProducts: new Set(['A']),
      skippedInvalidStatus: 0, skippedUnparseableDate: 0 });
    expect(scheduleReads(tx)).toBe(2);
    expect(tx.productionScheduleFkojunstMailStatus.createMany).toHaveBeenLastCalledWith({
      data: [expect.objectContaining({ csvDashboardRowId: 'new', fsezono: 'A' }), expect.objectContaining({ csvDashboardRowId: 'added-row', fsezono: 'B' })]
    });
  });

  it('照合の途中で増えた製造番号は、読み足して照合をやり直す', async () => {
    const { tx } = database();
    tx.$queryRaw.mockResolvedValueOnce([{ product: 'A' }])
      .mockResolvedValueOnce([{ product: 'A' }, { product: 'B' }])
      .mockResolvedValueOnce([mail('added', 'B', '01', 'C')]).mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ product: 'A' }, { product: 'B' }]);
    const write = vi.fn(async (_rows: readonly FkojunstMailNormalizedRow[]) => undefined);
    await writeWithScheduleProducts(tx as never, [], new Set(['A']), async (rows) => write([...rows]));
    expect(write.mock.calls).toEqual([[[]], [[expect.objectContaining({ sourceRowId: 'added', fsezono: 'B' })]]]);
    expect(tx.$executeRaw.mock.calls[0][1].values).toContainEqual(['B']);
  });
});
