import { replaceMissingStandardHoursProcesses } from './missing-standard-hours-process.js';
import { EXTERNAL_COMPLETION_TX_TIMEOUT_MS, replaceAllWinnerExternalCompletionStatesFromMailSync } from './external-completion/fkojunst-external-completion-sync.repository.js';
/**
 * FKOJUNST_Status Gmail CSV sync: read/normalize → FUPDTEDTで最新化 → winner resolve → delete-by-source + createMany.
 */
import { readFile } from 'node:fs/promises';

import { parse } from 'csv-parse/sync';
import { Prisma, type PrismaClient } from '@prisma/client';

import { forEachWithPause } from '../../lib/for-each-with-pause.js';
import { toTrimmedString as normalizeToken } from '../../lib/string-normalize.js';
import {
  PRODUCTION_SCHEDULE_DASHBOARD_ID,
  PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID,
} from './constants.js';
import { readFkojunstMailBatches } from './fkojunst-status-mail-source-rows.reader.js';
import { acquireFkojunstStatusMailCriticalTransactionLock } from './fkojunst-status-mail-critical-lock.js';
import { parseFkojunstStatusMailFupdteDt } from '../csv-dashboard/csv-dashboard-datetime-parse.js';
import {
  buildFkojunstWinnerProcessKey,
  findFkojunstMailWinnerIdsByMailTriples,
  readScheduleWinnerRows,
  type FkojunstMailWinnerTripleInput,
  type ScheduleWinnerRow,
} from './fkojunst-mail-winner-by-triple.reader.js';
import { readCurrentMailStatuses } from './fkojunst-mail-status-projection.reader.js';
import { buildFkojunstMailStatusKey } from './fkojunst-mail-status-key.js';
import { normalizeProductionScheduleResourceCd } from './policies/resource-category-policy.service.js';
import { fetchFkojunstStatusMailGenerationSignals } from './fkojunst-status-mail-generation-signals.js';
import { PROCESS_CHANGE_RESIDUAL_EVIDENCE_ALGORITHM_VERSION } from './leaderboard/leaderboard-process-change-residual.version.js';
import type { FkojunstMailNormalizedRow } from './fkojunst-mail-row.types.js';

export { buildFkojunstMailStatusKey };

export { parseFkojunstStatusMailFupdteDt };

export {
  fetchFkojunstStatusMailSourceRowsOrdered,
  FKOJUNST_STATUS_MAIL_SOURCE_ROW_ORDER_BY,
  type FkojunstStatusMailSourceRow
} from './fkojunst-status-mail-source-rows.reader.js';

const CREATE_MANY_CHUNK_SIZE = 200;
const PROCESS_CHANGE_RESIDUAL_EVIDENCE_CREATE_MANY_CHUNK_SIZE = 200;
// Pi5 で100万行以上のソートと分割読みを許す。共通ロックの外で読む。
const MAIL_READ_TX_TIMEOUT_MS = 900_000;
const REPLACEMENT_TX_MAX_WAIT_MS = 15_000;

const ALLOWED_STATUS = new Set(['C', 'P', 'S', 'R', 'X', 'O']);
const INVALID_STATUS_SENTINEL = '?';
const EMPTY_STATUS_SENTINEL = '';
const UNPARSEABLE_DATE_FALLBACK = new Date('1970-01-01T00:00:00.000Z');

export type FkojunstMailSyncResult = {
  scanned: number;
  normalized: number;
  matched: number;
  unmatched: number;
  skippedInvalidStatus: number;
  skippedUnparseableDate: number;
  upserted: number;
  pruned: number;
};

function normalizeStatusCode(value: unknown): string | null {
  const s = normalizeToken(value).toUpperCase();
  if (s.length !== 1) return null;
  return ALLOWED_STATUS.has(s) ? s : null;
}

export function toFkojunstMailNormalizedRow(
  sourceRowId: string,
  rowData: Record<string, unknown>,
  sourceRowOrdinal?: number | null,
  sourceIngestRunStartedAt?: Date | null,
  sourceIngestRunCompletedAt?: Date | null
): { row: FkojunstMailNormalizedRow | null; skippedInvalidStatus: boolean; skippedUnparseableDate: boolean } {
  const fkojun = normalizeToken(rowData.FKOJUN);
  const fkoteicd = normalizeProductionScheduleResourceCd(normalizeToken(rowData.FKOTEICD));
  const fsezono = normalizeToken(rowData.FSEZONO);
  const rawStatus = normalizeToken(rowData.FKOJUNST);
  const statusCode = normalizeStatusCode(rowData.FKOJUNST);
  const sourceUpdatedAt = parseFkojunstStatusMailFupdteDt(rowData.FUPDTEDT);

  let skippedInvalidStatus = false;
  if (rawStatus.length > 0 && statusCode === null) {
    skippedInvalidStatus = true;
  }
  if (fkojun.length === 0 || fkoteicd.length === 0 || fsezono.length === 0) {
    return { row: null, skippedInvalidStatus, skippedUnparseableDate: false };
  }

  const persistedStatusCode =
    statusCode ?? (rawStatus.length === 0 ? EMPTY_STATUS_SENTINEL : INVALID_STATUS_SENTINEL);
  const hasUnparseableDate = sourceUpdatedAt === null;

  return {
    row: {
      sourceRowId,
      sourceRowOrdinal,
      sourceIngestRunCompletedAt,
      sourceIngestRunStartedAt,
      fkojun,
      fkoteicd,
      fsezono,
      statusCode: persistedStatusCode,
      sourceUpdatedAt: sourceUpdatedAt ?? UNPARSEABLE_DATE_FALLBACK,
      hasUnparseableDate,
    },
    skippedInvalidStatus,
    skippedUnparseableDate: hasUnparseableDate,
  };
}

/**
 * 同一キーは FUPDTEDT 最大の行のみ残す。同一 FUPDTEDT は入力順の先勝ち。
 * 不正日付行が関わる場合は FUPDTEDT 比較不能なので、完了済み取り込み世代（completedAt 優先）と sourceRowOrdinal で後続行を現在状態として扱う。
 * 片側だけ世代情報を持つ場合は post-migration の観測行を優先する。両方不明なら安全側で unparseable を優先する。
 */
export function dedupeFkojunstMailRowsByLatest(rows: FkojunstMailNormalizedRow[]): FkojunstMailNormalizedRow[] {
  const rowOrderKey = (row: FkojunstMailNormalizedRow): { generationTime: number; ordinal: number } | null => {
    const generation = row.sourceIngestRunCompletedAt ?? row.sourceIngestRunStartedAt;
    if (generation == null || row.sourceRowOrdinal == null) {
      return null;
    }
    return { generationTime: generation.getTime(), ordinal: row.sourceRowOrdinal };
  };

  const isLaterBySourceOrder = (row: FkojunstMailNormalizedRow, prev: FkojunstMailNormalizedRow): boolean | null => {
    const currentKey = rowOrderKey(row);
    const prevKey = rowOrderKey(prev);
    if (currentKey == null || prevKey == null) {
      if (currentKey != null || prevKey != null) {
        return currentKey != null;
      }
      return null;
    }
    if (currentKey.generationTime !== prevKey.generationTime) {
      return currentKey.generationTime > prevKey.generationTime;
    }
    return currentKey.ordinal > prevKey.ordinal;
  };

  const byKey = new Map<string, FkojunstMailNormalizedRow>();
  for (const row of rows) {
    const key = buildFkojunstMailStatusKey({
      fkojun: row.fkojun,
      fkoteicd: row.fkoteicd,
      fsezono: row.fsezono,
    });
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, row);
      continue;
    }
    if (row.hasUnparseableDate || prev.hasUnparseableDate) {
      const laterBySourceOrder = isLaterBySourceOrder(row, prev);
      if (laterBySourceOrder == null) {
        if (row.hasUnparseableDate && !prev.hasUnparseableDate) {
          byKey.set(key, row);
        }
        continue;
      }
      if (laterBySourceOrder) {
        byKey.set(key, row);
      }
      continue;
    }
    if (!row.hasUnparseableDate && row.sourceUpdatedAt.getTime() > prev.sourceUpdatedAt.getTime()) {
      byKey.set(key, row);
    }
  }
  return [...byKey.values()];
}

/**
 * DBから既に読み出した `FKOJUNST_Status` 行を、メール同期と同じ正規化に通す。
 */
export function collectFkojunstMailNormalizedRowsFromSourceRows(
  sourceRows: ReadonlyArray<{
    id: string;
    rowData: unknown;
    sourceRowOrdinal?: number | null;
    sourceIngestRunStartedAt?: Date | null;
    sourceIngestRunCompletedAt?: Date | null;
  }>
): {
  normalizedRows: FkojunstMailNormalizedRow[];
  skippedInvalidStatus: number;
  skippedUnparseableDate: number;
} {
  let skippedInvalidStatus = 0;
  let skippedUnparseableDate = 0;
  const normalizedRows: FkojunstMailNormalizedRow[] = [];
  for (const row of sourceRows) {
    const rd = row.rowData as Record<string, unknown>;
    const parsed = toFkojunstMailNormalizedRow(
      row.id,
      rd,
      row.sourceRowOrdinal,
      row.sourceIngestRunStartedAt,
      row.sourceIngestRunCompletedAt
    );
    if (parsed.skippedInvalidStatus) skippedInvalidStatus += 1;
    if (parsed.skippedUnparseableDate) skippedUnparseableDate += 1;
    if (parsed.row) {
      normalizedRows.push(parsed.row);
    }
  }
  return { normalizedRows, skippedInvalidStatus, skippedUnparseableDate };
}

/**
 * 原本CSV 1件の行集合を、メール同期と同じ正規化へ通す。
 */
export function collectFkojunstMailNormalizedRowsFromCsvRecords(
  records: ReadonlyArray<Record<string, unknown>>,
  options?: { sourceIngestRunStartedAt?: Date | null; sourceIngestRunCompletedAt?: Date | null }
): {
  normalizedRows: FkojunstMailNormalizedRow[];
  skippedInvalidStatus: number;
  skippedUnparseableDate: number;
} {
  return collectFkojunstMailNormalizedRowsFromSourceRows(
    records.map((rowData, index) => ({
      id: `csv-record-${index}`,
      rowData,
      sourceRowOrdinal: index,
      sourceIngestRunStartedAt: options?.sourceIngestRunStartedAt ?? null,
      sourceIngestRunCompletedAt: options?.sourceIngestRunCompletedAt ?? null
    }))
  );
}

type EvidenceInput = Prisma.ProductionScheduleProcessChangeResidualEvidenceCreateManyInput;
type BuildEvidence = (rows: FkojunstMailNormalizedRow[]) => EvidenceInput[];

function productGroup(product: string) {
  return product.slice(product.lastIndexOf('\t') + 1);
}

async function scheduleProductGroups(tx: Prisma.TransactionClient) {
  // 印の付け直しや winner の交代に備えて生産日程全体を対象とする。
  const rows = await tx.$queryRaw<{ product: string | null }[]>`
    SELECT DISTINCT "rowData"->>'ProductNo' AS product FROM "CsvDashboardRow"
    WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
  `;
  return new Set(rows.map(({ product }) => productGroup(normalizeToken(product))).filter(Boolean));
}

export async function* dedupedMailGroups(
  tx: Prisma.TransactionClient,
  stats?: Pick<FkojunstMailSyncResult, 'scanned' | 'skippedInvalidStatus' | 'skippedUnparseableDate'>,
  products?: string[]
) {
  let group: FkojunstMailNormalizedRow[] = [];
  let key: string | undefined;
  for await (const batch of readFkojunstMailBatches(tx, products)) {
    const collected = collectFkojunstMailNormalizedRowsFromSourceRows(batch);
    if (stats) {
      stats.scanned += batch.length;
      stats.skippedInvalidStatus += collected.skippedInvalidStatus;
      stats.skippedUnparseableDate += collected.skippedUnparseableDate;
    }
    for (const row of collected.normalizedRows) {
      const next = productGroup(row.fsezono);
      if (key !== next && group.length) {
        yield dedupeFkojunstMailRowsByLatest(group);
        group = [];
      }
      key = next;
      group.push(row);
    }
  }
  if (group.length) yield dedupeFkojunstMailRowsByLatest(group);
}

export async function loadFkojunstMailSyncSnapshot(client: PrismaClient, buildEvidence?: BuildEvidence) {
  return client.$transaction(async (tx) => {
    const { rowsRevision } = await fetchFkojunstStatusMailGenerationSignals(tx);
    const scheduleProducts = await scheduleProductGroups(tx);
    const stats = { scanned: 0, normalized: 0, skippedInvalidStatus: 0, skippedUnparseableDate: 0 };
    const dedupedRows: FkojunstMailNormalizedRow[] = [];
    const evidence: EvidenceInput[] = [];
    for await (const rows of dedupedMailGroups(tx, stats)) {
      stats.normalized += rows.length;
      if (scheduleProducts.has(productGroup(rows[0].fsezono))) {
        for (const row of rows) dedupedRows.push(row);
      }
      // 証拠は日程に無い製造番号の分も保存する。
      if (buildEvidence) evidence.push(...buildEvidence(rows));
    }
    return { ...stats, rowsRevision, scheduleProducts, dedupedRows, processChangeResidualEvidenceInputs: evidence };
  }, { timeout: MAIL_READ_TX_TIMEOUT_MS, maxWait: REPLACEMENT_TX_MAX_WAIT_MS });
}

/**
 * 共通ロックとメール版確認の後に呼ぶ。行の追加は共通ロックを取らないので、照合(write)の間に
 * 製造番号が増えていたら、その分を読み足して照合をやり直す(全行を持っていたときと同じ範囲を拾う)。
 */
export async function writeWithScheduleProducts(
  tx: Prisma.TransactionClient,
  rows: readonly FkojunstMailNormalizedRow[],
  known: ReadonlySet<string>,
  write: (rows: readonly FkojunstMailNormalizedRow[]) => Promise<void>
) {
  const seen = new Set(known);
  const current = [...rows];
  for (let written = false; ; written = true) {
    const missing = [...await scheduleProductGroups(tx)].filter((product) => !seen.has(product));
    if (written && !missing.length) return;
    if (missing.length) {
      for (const product of missing) seen.add(product);
      for await (const group of dedupedMailGroups(tx, undefined, missing)) {
        for (const row of group) current.push(row);
      }
    }
    await write(current);
  }
}

/**
 * 1回の `FKOJUNST_Status` ingest run が保存した原本CSVを読み、同 run のスナップショットだけを正規化する。
 */
export async function loadFkojunstMailNormalizedRowsFromCsvFile(params: {
  csvFilePath: string;
  sourceIngestRunStartedAt?: Date | null;
  sourceIngestRunCompletedAt?: Date | null;
}): Promise<{
  scanned: number;
  normalizedRows: FkojunstMailNormalizedRow[];
  skippedInvalidStatus: number;
  skippedUnparseableDate: number;
}> {
  const csvText = await readFile(params.csvFilePath, 'utf-8');
  const records = parse(csvText, {
    bom: true,
    columns: true,
    skip_empty_lines: true,
    relax_column_count: true,
    trim: false,
  }) as Array<Record<string, unknown>>;

  const collected = collectFkojunstMailNormalizedRowsFromCsvRecords(records, {
    sourceIngestRunStartedAt: params.sourceIngestRunStartedAt ?? null,
    sourceIngestRunCompletedAt: params.sourceIngestRunCompletedAt ?? null
  });

  return {
    scanned: records.length,
    normalizedRows: collected.normalizedRows,
    skippedInvalidStatus: collected.skippedInvalidStatus,
    skippedUnparseableDate: collected.skippedUnparseableDate,
  };
}

async function resolveFkojunstMailWinners(
  client: Pick<Prisma.TransactionClient, '$queryRaw'>,
  dedupedRows: readonly FkojunstMailNormalizedRow[],
  scheduleRows?: readonly ScheduleWinnerRow[]
) {
  const winnerProcessKeys = new Set<string>();
  const triples: FkojunstMailWinnerTripleInput[] = [];
  await forEachWithPause(dedupedRows, ({ fkojun, fkoteicd, fsezono }) => { triples.push({ fkojun, fkoteicd, fsezono }); });
  const winnerIdByKey = dedupedRows.length === 0 ? new Map<string, string>() : await findFkojunstMailWinnerIdsByMailTriples({
    client,
    winnerProcessKeys,
    scheduleRows,
    productionScheduleDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
    triples,
  });
  return { winnerIdByKey, winnerProcessKeys };
}

export async function buildFkojunstMailReplacementCreateInputs(
  dedupedRows: readonly FkojunstMailNormalizedRow[],
  winnerIdByKey: Map<string, string>,
  winnerProcessKeys?: ReadonlySet<string>
): Promise<{
  matched: number;
  unmatched: number;
  createInputs: Prisma.ProductionScheduleFkojunstMailStatusCreateManyInput[];
  resourceSwapEvidenceInputs: Prisma.ProductionScheduleFkojunstResourceSwapEvidenceCreateManyInput[];
}> {
  const createInputs: Prisma.ProductionScheduleFkojunstMailStatusCreateManyInput[] = [];
  const resourceSwapEvidenceInputs: Prisma.ProductionScheduleFkojunstResourceSwapEvidenceCreateManyInput[] = [];

  await forEachWithPause(dedupedRows, (row) => {
    const key = buildFkojunstMailStatusKey({
      fkojun: row.fkojun,
      fkoteicd: row.fkoteicd,
      fsezono: row.fsezono,
    });
    const winnerRowId = winnerIdByKey.get(key);
    if (!winnerRowId) {
      // 状態 CSV は履歴を含めて約92万の組がある(2026-11-25 本番)。winner の無い工程は判定に使わないので残さない。
      if (winnerProcessKeys && !winnerProcessKeys.has(buildFkojunstWinnerProcessKey(row.fsezono, row.fkojun))) return;
      resourceSwapEvidenceInputs.push({
        sourceCsvDashboardId: PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID,
        productNo: row.fsezono,
        fkojun: row.fkojun,
        resourceCd: row.fkoteicd,
        statusCode: row.statusCode,
        sourceUpdatedAt: row.hasUnparseableDate ? null : row.sourceUpdatedAt,
      });
      return;
    }
    createInputs.push({
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
      csvDashboardRowId: winnerRowId,
      sourceCsvDashboardId: PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID,
      fkojun: row.fkojun,
      fkoteicd: row.fkoteicd,
      fsezono: row.fsezono,
      statusCode: row.statusCode,
      sourceUpdatedAt: row.sourceUpdatedAt,
      hasUnparseableDate: row.hasUnparseableDate,
    });
  });

  return { matched: createInputs.length, unmatched: resourceSwapEvidenceInputs.length, createInputs, resourceSwapEvidenceInputs };
}

/** The caller holds the mail lock. Reclassify the same snapshot against the current winners. */
export async function replaceFkojunstMailProjections(
  tx: Prisma.TransactionClient,
  dedupedRows: readonly FkojunstMailNormalizedRow[],
  onlyChanged = false,
  winners?: Awaited<ReturnType<typeof resolveFkojunstMailWinners>>
) {
  const { winnerIdByKey, winnerProcessKeys } = winners ?? await resolveFkojunstMailWinners(tx, dedupedRows);
  const { matched, createInputs, resourceSwapEvidenceInputs } =
    await buildFkojunstMailReplacementCreateInputs(dedupedRows, winnerIdByKey, winnerProcessKeys);
  const unmatched = dedupedRows.length - matched;
  const sourceCsvDashboardId = PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID;
  const mailSource = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, sourceCsvDashboardId };
  let evidenceToCreate = resourceSwapEvidenceInputs;
  let mailToCreate = createInputs;
  let prunedEvidence = 0;
  let pruned = 0;
  if (onlyChanged) {
    // Schedule imports can change the match without changing the mail snapshot.
    // Keep the existing projection rows whose key, status and destination still match.
    const evidenceKey = (row: { productNo: string; fkojun: string; resourceCd: string }) =>
      buildFkojunstMailStatusKey({ fsezono: row.productNo, fkojun: row.fkojun, fkoteicd: row.resourceCd });
    const evidenceRows = await tx.productionScheduleFkojunstResourceSwapEvidence.findMany({
      where: { sourceCsvDashboardId },
    });
    const currentEvidence = new Map<string, (typeof evidenceRows)[number]>();
    await forEachWithPause(evidenceRows, (row) => { currentEvidence.set(evidenceKey(row), row); });
    evidenceToCreate = [];
    await forEachWithPause(resourceSwapEvidenceInputs, (input) => {
      const key = evidenceKey(input);
      const existing = currentEvidence.get(key);
      const updatedAt = input.sourceUpdatedAt == null ? undefined : new Date(input.sourceUpdatedAt).getTime();
      if (!existing || existing.statusCode !== input.statusCode || existing.sourceUpdatedAt?.getTime() !== updatedAt) {
        evidenceToCreate.push(input);
        return;
      }
      currentEvidence.delete(key);
    });
    const removedEvidence = [...currentEvidence.values()].map(({ productNo, fkojun, resourceCd }) => ({ productNo, fkojun, resourceCd }));
    for (let i = 0; i < removedEvidence.length; i += CREATE_MANY_CHUNK_SIZE) {
      prunedEvidence += (await tx.productionScheduleFkojunstResourceSwapEvidence.deleteMany({
        where: { sourceCsvDashboardId, OR: removedEvidence.slice(i, i + CREATE_MANY_CHUNK_SIZE) },
      })).count;
    }

    const currentMail = await readCurrentMailStatuses(tx, mailSource);
    mailToCreate = [];
    await forEachWithPause(createInputs, (input) => {
      const existing = currentMail.get(input.csvDashboardRowId);
      if (!existing || existing.fsezono !== input.fsezono || existing.fkojun !== input.fkojun
        || existing.fkoteicd !== input.fkoteicd || existing.statusCode !== input.statusCode
        || existing.hasUnparseableDate !== input.hasUnparseableDate
        || existing.sourceUpdatedAt.getTime() !== new Date(input.sourceUpdatedAt).getTime()) {
        mailToCreate.push(input);
        return;
      }
      currentMail.delete(input.csvDashboardRowId);
    });
    const removedMail = [...currentMail.keys()];
    for (let i = 0; i < removedMail.length; i += CREATE_MANY_CHUNK_SIZE) {
      pruned += (await tx.productionScheduleFkojunstMailStatus.deleteMany({
        where: { ...mailSource, csvDashboardRowId: { in: removedMail.slice(i, i + CREATE_MANY_CHUNK_SIZE) } },
      })).count;
    }
  } else {
    prunedEvidence = (await tx.productionScheduleFkojunstResourceSwapEvidence.deleteMany({ where: { sourceCsvDashboardId } })).count;
    pruned = (await tx.productionScheduleFkojunstMailStatus.deleteMany({ where: mailSource })).count;
  }

  for (let i = 0; i < evidenceToCreate.length; i += CREATE_MANY_CHUNK_SIZE) {
    await tx.productionScheduleFkojunstResourceSwapEvidence.createMany({
      data: evidenceToCreate.slice(i, i + CREATE_MANY_CHUNK_SIZE),
    });
  }
  let inserted = 0;
  for (let i = 0; i < mailToCreate.length; i += CREATE_MANY_CHUNK_SIZE) {
    const batch = await tx.productionScheduleFkojunstMailStatus.createMany({
      data: mailToCreate.slice(i, i + CREATE_MANY_CHUNK_SIZE),
    });
    inserted += batch.count;
  }
  if (inserted !== mailToCreate.length) {
    throw new Error(`[FkojunstMailSync] insert count mismatch: expected ${mailToCreate.length}, got ${inserted}`);
  }
  return { matched, unmatched, upserted: inserted, pruned, prunedEvidence };
}

async function replaceProcessChangeResidualEvidenceSnapshot(
  tx: Prisma.TransactionClient,
  params: {
    sourceRowsRevision: string;
    evidenceInputs: EvidenceInput[];
  }
): Promise<void> {
  await tx.productionScheduleProcessChangeResidualEvidence.deleteMany({
    where: {
      sourceCsvDashboardId: PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID,
    },
  });

  await tx.productionScheduleProcessChangeResidualSnapshot.upsert({
    where: {
      sourceCsvDashboardId: PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID,
    },
    update: {
      rawMailRowsRevision: params.sourceRowsRevision,
      algorithmVersion: PROCESS_CHANGE_RESIDUAL_EVIDENCE_ALGORITHM_VERSION,
      evidenceCount: params.evidenceInputs.length,
    },
    create: {
      sourceCsvDashboardId: PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID,
      rawMailRowsRevision: params.sourceRowsRevision,
      algorithmVersion: PROCESS_CHANGE_RESIDUAL_EVIDENCE_ALGORITHM_VERSION,
      evidenceCount: params.evidenceInputs.length,
    },
  });

  for (let i = 0; i < params.evidenceInputs.length; i += PROCESS_CHANGE_RESIDUAL_EVIDENCE_CREATE_MANY_CHUNK_SIZE) {
    const chunk = params.evidenceInputs.slice(i, i + PROCESS_CHANGE_RESIDUAL_EVIDENCE_CREATE_MANY_CHUNK_SIZE);
    if (chunk.length === 0) continue;
    await tx.productionScheduleProcessChangeResidualEvidence.createMany({ data: chunk });
  }
}

export async function runFkojunstMailReplacementTransaction(
  client: PrismaClient,
  params: {
    scanned: number;
    dedupedRows: readonly FkojunstMailNormalizedRow[];
    skippedInvalidStatus: number;
    skippedUnparseableDate: number;
    processChangeResidualEvidenceInputs?: EvidenceInput[];
    scheduleProducts?: ReadonlySet<string>;
    normalized?: number;
    sourceRowsRevision?: string;
  }
): Promise<FkojunstMailSyncResult & { externalCompletionSynced?: true }> {
  return client.$transaction(
    async (tx) => {
      await acquireFkojunstStatusMailCriticalTransactionLock(tx);
      if (params.sourceRowsRevision != null) {
        const signals = await fetchFkojunstStatusMailGenerationSignals(tx);
        if (signals.rowsRevision !== params.sourceRowsRevision) {
          throw new Error(
            `[FkojunstMailSync] raw source revision changed during sync: expected ${params.sourceRowsRevision}, got ${signals.rowsRevision}`
          );
        }
      }

      if (params.sourceRowsRevision != null) {
        await replaceProcessChangeResidualEvidenceSnapshot(tx, {
          sourceRowsRevision: params.sourceRowsRevision,
          evidenceInputs: params.processChangeResidualEvidenceInputs ?? [],
        });
      }

      const normalized = params.normalized ?? params.dedupedRows.length;
      let matched = 0;
      let upserted = 0;
      let pruned = 0;
      // 変わった行だけを書く(入れ直すと全製番が「変わった」と記録される)。
      const write = async (rows: readonly FkojunstMailNormalizedRow[]) => {
        // 製造番号が増えると write はやり直されるので、外ではなくここで毎回読む。
        let scheduleRows = rows.length > 0 ? await readScheduleWinnerRows(tx, PRODUCTION_SCHEDULE_DASHBOARD_ID) : undefined;
        await replaceMissingStandardHoursProcesses(tx, rows, scheduleRows);
        const winners = await resolveFkojunstMailWinners(tx, rows, scheduleRows);
        scheduleRows = undefined; // 約21万行を、次の大きな読みの前に手放す。
        const result = await replaceFkojunstMailProjections(tx, rows, true, winners);
        matched = result.matched;
        upserted += result.upserted;
        pruned += result.pruned;
      };
      if (params.scheduleProducts) await writeWithScheduleProducts(tx, params.dedupedRows, params.scheduleProducts, write);
      else await write(params.dedupedRows);

      const hasPieces = normalized > 0 && await tx.productionScheduleSessakuPieceSet.findFirst({
        where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, pieces: { some: {} } }, select: { id: true }
      });
      if (hasPieces) await replaceAllWinnerExternalCompletionStatesFromMailSync(tx, true);
      return {
        ...(hasPieces ? { externalCompletionSynced: true as const } : {}),
        scanned: params.scanned,
        normalized,
        matched,
        unmatched: normalized - matched,
        skippedInvalidStatus: params.skippedInvalidStatus,
        skippedUnparseableDate: params.skippedUnparseableDate,
        upserted,
        pruned,
      };
    },
    {
      maxWait: REPLACEMENT_TX_MAX_WAIT_MS,
      timeout: EXTERNAL_COMPLETION_TX_TIMEOUT_MS,
    }
  );
}

export async function runFkojunstMailClearTransaction(
  client: PrismaClient,
  scanned: number,
  skippedInvalidStatus: number,
  skippedUnparseableDate: number,
  sourceRowsRevision?: string
): Promise<FkojunstMailSyncResult> {
  return client.$transaction(
    async (tx) => {
      await acquireFkojunstStatusMailCriticalTransactionLock(tx);
      if (sourceRowsRevision != null) {
        const signals = await fetchFkojunstStatusMailGenerationSignals(tx);
        if (signals.rowsRevision !== sourceRowsRevision) {
          throw new Error(
            `[FkojunstMailSync] raw source revision changed during clear: expected ${sourceRowsRevision}, got ${signals.rowsRevision}`
          );
        }
      }

      if (sourceRowsRevision != null) {
        await replaceProcessChangeResidualEvidenceSnapshot(tx, {
          sourceRowsRevision,
          evidenceInputs: [],
        });
      }

      await replaceMissingStandardHoursProcesses(tx, []);

      const { pruned, prunedEvidence } = await replaceFkojunstMailProjections(tx, []);
      if (prunedEvidence > 0) await replaceAllWinnerExternalCompletionStatesFromMailSync(tx, true, 'clear-resource-swap');
      return {
        scanned,
        normalized: 0,
        matched: 0,
        unmatched: 0,
        skippedInvalidStatus,
        skippedUnparseableDate,
        upserted: 0,
        pruned,
      };
    },
    {
      maxWait: REPLACEMENT_TX_MAX_WAIT_MS,
      timeout: EXTERNAL_COMPLETION_TX_TIMEOUT_MS,
    }
  );
}
