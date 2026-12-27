import { url, hasDedicatedDatabase } from './sessaku-pieces.test-database.js';
import pg from 'pg';
import { autoSplitSessakuUnits, AUTO_UNIT_SPLIT_MAX_LOTS } from '../auto-unit-split.service.js';
import * as pieceOperations from '../sessaku-pieces.service.js';
import { type PieceOperationTiming } from '../piece-audit.js';
import { buildGrindingPlanningBoardRowItemId } from '../../grinding-planning-board-projection.js';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { prisma } from '../../../../lib/prisma.js';
import { ApiError } from '../../../../lib/errors.js';
import { createPrismaClient } from '../../../../lib/prisma-client.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as dashboardId } from '../../constants.js';
import { getGrindingPlanningBoard, updateGrindingPlanningBoardRank } from '../../grinding-planning-board.service.js';
import { createInMemoryLeaderboardShellSnapshotStore } from '../../leaderboard/leaderboard-shell-snapshot.store.js';
import { splitSessakuPieces, setSessakuPieceCompletion } from '../sessaku-pieces.service.js';
import { encodeSessakuPieceKey, acquireSessakuPieceLogicalLocks, sessakuPieceKeyFromRow } from '../piece-key.js';
import { reconcileSessakuPieceQuantities } from '../piece-quantity.js';
import { reconcileSessakuPieceProgress } from '../piece-completion.js';
import { synchronizeSessakuPieceSources } from '../piece-sync.js';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

// Correctness calls must not exhaust their budget before the test's own timeout (at most 180 s).
// Budget/expiry tests below deliberately keep their production limits and controlled clocks.
export const correctnessSplitLimits = { maxLots: AUTO_UNIT_SPLIT_MAX_LOTS, budgetMs: 180000 };

export const describeDatabase = hasDedicatedDatabase ? describe : describe.skip;
export const reader = createPrismaClient(url ?? 'postgresql://disabled.invalid/disabled');
// Per-test fixture identifiers. A suite that reassigns them in its test bodies binds its own variables to these properties.
export const state = {} as { site: string; other: string; seiban: string; rowId: string; nextRowId: string; rowData: Record<string, string> };
export const store = createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 60000 });
export const key = () => sessakuPieceKeyFromRow(state.rowData);
export const board = (pieces = true, targetSite = state.site, filter: 'all' | 'incomplete' = 'all') => getGrindingPlanningBoard({ siteKey: targetSite, category: 'cutting', view: 'resource', includePieces: pieces, includeLoad: false, completionFilter: filter, snapshotStore: store });
export const parent = async () => (await board(false)).items.find((i) => i.sourceRowId === state.rowId)!;
export const split = async () => { const p = await parent(); return splitSessakuPieces({ siteKey: state.site, parentItemId: p.itemId, itemRevision: p.itemRevision, expectedPieceSetVersion: p.pieceSetVersion ?? 0, quantities: [2, 3] }); };
export const complete = (item: GrindingPlanningBoardItem, intent: 'complete' | 'incomplete' = 'complete', targetSite = state.site) => setSessakuPieceCompletion({ siteKey: targetSite, pieceId: item.pieceId!, expectedPieceSetVersion: item.pieceSetVersion!, itemRevision: item.itemRevision, intent });
export async function quantity(total: number | null) {
  await reader.$transaction(async (tx) => {
    await acquireSessakuPieceLogicalLocks(tx, [key()]);
    await tx.productionScheduleOrderSupplement.update({ where: { csvDashboardRowId: state.rowId }, data: { plannedQuantity: total } });
    await reconcileSessakuPieceQuantities(tx, key(), total);
    await reconcileSessakuPieceProgress(tx, key(), { emptyIsIncomplete: true });
  });
}
export async function external(value: boolean) {
  await reader.$transaction(async (tx) => {
    await acquireSessakuPieceLogicalLocks(tx, [key()]);
    await tx.productionScheduleExternalCompletion.upsert({ where: { csvDashboardRowId: state.rowId }, create: { csvDashboardId: dashboardId, csvDashboardRowId: state.rowId, isExternallyCompleted: value }, update: { isExternallyCompleted: value } });
    await synchronizeSessakuPieceSources(tx, [key()], new Set([encodeSessakuPieceKey(key())]));
  });
}
export async function setCuttingOrder(siteKey: string, seibanOrder: string[]) {
  const key = { csvDashboardId: dashboardId, siteKey };
  await prisma.productionScheduleGrindingPlanningBoardState.upsert({
    where: { csvDashboardId_siteKey: key }, create: { ...key, seibanOrder: [] }, update: {}
  });
  const where = { ...key, process: 'cutting' };
  await prisma.productionScheduleGrindingPlanningBoardProcessState.upsert({
    where: { csvDashboardId_siteKey_process: where }, create: { ...where, seibanOrder }, update: { seibanOrder }
  });
}

/** Call first inside the suite describe block. */
export function registerSessakuPieceHooks() {
  beforeEach(async () => {
    vi.stubEnv('SESSAKU_PIECES_CREATE_ENABLED', 'true');
    state.site = `sessaku-${randomUUID()}`; state.other = `${state.site}-other`; state.seiban = `SS${randomUUID().slice(0, 8)}`;
    const { site, other, seiban } = state;
    await prisma.csvDashboard.upsert({ where: { id: dashboardId }, create: { id: dashboardId, name: 'sessaku', columnDefinitions: [], templateConfig: {} }, update: {} });
    const rowData = state.rowData = { FSEIBAN: seiban, FHINCD: 'PART-A', FSIGENCD: '1', FKOJUN: '1', ProductNo: '123', FSIGENSHOYORYO: '100' };
    const row = await prisma.csvDashboardRow.create({ data: { csvDashboardId: dashboardId, rowData, occurredAt: new Date(), dataHash: site } }); const rowId = state.rowId = row.id;
    state.nextRowId = (await prisma.csvDashboardRow.create({ data: { csvDashboardId: dashboardId, rowData: { ...rowData, FKOJUN: '2', FSIGENCD: '2' }, occurredAt: new Date(), dataHash: `${site}-next` } })).id;
    await prisma.productionScheduleOrderSupplement.create({ data: { csvDashboardId: dashboardId, csvDashboardRowId: rowId, sourceCsvDashboardId: site, productNo: '123', resourceCd: '1', processOrder: '1', plannedQuantity: 5 } });
    for (const siteKey of [site, other]) await setCuttingOrder(siteKey, [seiban]);
  });
  afterEach(async () => {
    const { site, other, seiban } = state;
    await prisma.productionScheduleSameModelResourceGroup.deleteMany({ where: { siteKey: { in: [site, other] } } });
    await prisma.productionScheduleResourceMaster.deleteMany({ where: { resourceName: `${site}-same-model` } });
    await prisma.productionScheduleSessakuPiece.deleteMany({ where: { pieceSet: { csvDashboardId: dashboardId, fseiban: seiban }, sourcePieceId: { not: null } } });
    await prisma.productionScheduleGrindingPlanningBoardResourcePartMinutes.deleteMany({ where: { siteKey: { in: [site, other] } } });
    await prisma.productionScheduleGrindingPlanningBoardResourceMinutesSource.deleteMany({ where: { siteKey: { in: [site, other] } } });
    await prisma.productionScheduleGrindingPlanningBoardResourceCapacity.deleteMany({ where: { siteKey: { in: [site, other] } } });
    await prisma.productionScheduleSessakuPieceAuditLog.deleteMany({ where: { fseiban: seiban } });
    await prisma.productionScheduleSessakuPieceSet.deleteMany({ where: { csvDashboardId: dashboardId, fseiban: seiban } });
    await prisma.productionScheduleSessakuPieceHistory.deleteMany({ where: { csvDashboardId: dashboardId, fseiban: seiban } });
    await prisma.productionScheduleGrindingPlanningBoardArrival.deleteMany({ where: { siteKey: { in: [site, other] } } });
    await prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.deleteMany({ where: { siteKey: { in: [site, other] } } });
    await prisma.productionScheduleGrindingPlanningBoardTestBar.deleteMany({ where: { siteKey: { in: [site, other] } } });
    await prisma.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: { siteKey: { in: [site, other] } } });
    await prisma.productionScheduleGrindingPlanningBoardState.deleteMany({ where: { siteKey: { in: [site, other] } } });
    await prisma.csvDashboardRow.deleteMany({ where: { csvDashboardId: dashboardId, dataHash: { startsWith: site } } });
    await prisma.dueManagementOutcomeEvent.deleteMany({ where: { fseiban: seiban } });
    vi.unstubAllEnvs();
  });
  afterAll(async () => { await reader.$disconnect(); await prisma.$disconnect(); });
}

export async function productionLot(fhincd: string, total: number, productionSeiban?: string) {
  const { site, other, rowId, nextRowId } = state;
  let { seiban, rowData } = state;
  if (productionSeiban) {
    state.seiban = seiban = productionSeiban;
    state.rowData = rowData = { ...rowData, FSEIBAN: seiban };
    await prisma.productionScheduleGrindingPlanningBoardProcessState.updateMany({ where: { siteKey: { in: [site, other] } }, data: { seibanOrder: [seiban] } });
  }
  state.rowData = rowData = { ...rowData, FHINCD: fhincd, FSIGENCD: '021', FKOJUN: '200' };
  await prisma.csvDashboardRow.update({ where: { id: rowId }, data: { rowData } });
  const processes = [['200', '10'], ['210', '10'], ['210', '405'], ['210', '488'], ['210', '489'], ['450', 'MSZ'], ['460', 'MSZ']];
  await prisma.csvDashboardRow.update({ where: { id: nextRowId }, data: { rowData: { ...rowData, FKOJUN: '200', FSIGENCD: '10' } } });
  const rows = [{ id: rowId, order: '200', resource: '021' }, { id: nextRowId, order: '200', resource: '10' }];
  for (const [order, resource] of processes.slice(1)) {
    const row = await prisma.csvDashboardRow.create({ data: { csvDashboardId: dashboardId,
      rowData: { ...rowData, FKOJUN: order, FSIGENCD: resource }, occurredAt: new Date(), dataHash: `${site}-${order}-${resource}` } });
    rows.push({ id: row.id, order, resource });
  }
  for (const row of rows) {
    const data = { csvDashboardId: dashboardId, csvDashboardRowId: row.id, sourceCsvDashboardId: site,
      productNo: '123', resourceCd: row.resource, processOrder: row.order, plannedQuantity: total };
    await prisma.productionScheduleOrderSupplement.upsert({ where: { csvDashboardRowId: row.id }, create: data, update: data });
  }
  return rows;
}

export function productionLaneFixture(lotCount = 1) {
  const { site, other, seiban, rowId, nextRowId } = state;
  let { rowData } = state;
  const sites = [site, other, `${site}-third`, `${site}-fourth`];
  const resources = ['021', '10', '487', '10', 'MSZ', '484', '10'];
  const seibans = Array.from({ length: 89 }, (_, i) => `LANE-${i}-${seiban}`);
  state.rowData = rowData = { ...rowData, FSIGENCD: '021', FKOJUN: '100' };
  const targets = resources.map((resource, i) => ({ id: i === 0 ? rowId : i === 1 ? nextRowId : randomUUID(),
    csvDashboardId: dashboardId, rowData: { ...rowData, FSIGENCD: resource, FKOJUN: String(100 + i * 10) } as Record<string, string>,
    occurredAt: new Date(), dataHash: `${site}-lot-${i}` }));
  const rows = ([['10', 2700], ['MSZ', 1360], ['487', 170], ['484', 100], ['021', 75], ['586', 89], ['26M', 82]] as const)
    .flatMap(([resource, count]) => Array.from({ length: count }, (_, i) => ({ id: randomUUID(), csvDashboardId: dashboardId,
      rowData: { ...rowData, FSEIBAN: seibans[i % seibans.length], FHINCD: `FILL-${resource}-${i}`,
        FSIGENCD: resource, FKOJUN: '100', ProductNo: String(1000 + i) },
      occurredAt: new Date(), dataHash: `${site}-lane-${resource}-${i}` })));
  for (let lot = 1; lot < lotCount; lot++) {
    for (const [op, resource] of resources.entries()) {
      const index = rows.findIndex((row) => row.rowData.FSIGENCD === resource);
      const [filler] = rows.splice(index, 1);
      targets.push({ ...filler, rowData: { ...rowData, FHINCD: `BATCH-${lot}`, FSIGENCD: resource,
        FKOJUN: String(100 + op * 10), ProductNo: String(10000 + lot) } });
    }
  }
  return { sites, resources, seibans, targets, rows };
}

export async function productionBatchScale(lots: number, options: { measure?: boolean; measureHumanSave?: boolean; failureIndex?: number; failureCode?: string; postgresError?: boolean; differentSiteScopes?: boolean } = {}) {
  const { sites, seibans, targets, rows } = productionLaneFixture(lots);
  const { site, seiban, rowId } = state;
  if (options.differentSiteScopes) for (const row of targets.slice(7)) row.rowData.FSEIBAN = `SCOPE-${seiban}`;
  const targetSeibans = [...new Set(targets.map((row) => row.rowData.FSEIBAN))];
  const parents = targets.filter((row) => row.rowData.FSIGENCD === '021');
  const setup = async () => {
    await prisma.productionScheduleSessakuPiece.deleteMany({ where: { pieceSet: { fseiban: { in: targetSeibans } }, sourcePieceId: { not: null } } });
    await prisma.productionScheduleSessakuPieceSet.deleteMany({ where: { fseiban: { in: targetSeibans } } });
    await prisma.productionScheduleSessakuPieceAuditLog.deleteMany({ where: { OR: [{ fseiban: { in: targetSeibans } }, { siteKey: site }] } });
    await prisma.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: { siteKey: { in: sites } } });
    for (const targetSite of sites) {
      const order = options.differentSiteScopes && targetSite !== site ? [seiban, ...seibans] : [...targetSeibans, ...seibans];
      await setCuttingOrder(targetSite, order);
      const ranks = new Map<string, number>();
      await prisma.productionScheduleGrindingPlanningBoardOverride.createMany({ data: [...targets, ...rows].map((row) => {
        const resource = row.rowData.FSIGENCD;
        const rank = (ranks.get(resource) ?? 0) + 1; ranks.set(resource, rank);
        return { csvDashboardId: dashboardId, siteKey: targetSite, itemKey: buildGrindingPlanningBoardRowItemId(row.rowData),
          alternateRank: rank, overrideResourceCd: resource, overrideDueDate: new Date('2026-11-10'),
          dueDateCleared: false, orderPinned: true, specialDueKind: 'today', specialDueExpiresAt: new Date('2026-11-11T12:34:56.789Z') };
      }) });
    }
  };
  const snapshot = async () => {
    const sets = await prisma.productionScheduleSessakuPieceSet.findMany({ where: { fseiban: { in: targetSeibans } }, include: { pieces: { orderBy: { position: 'asc' } } } });
    const ids = new Map<string, string>();
    for (const set of sets) {
      ids.set(set.id, `set:${encodeSessakuPieceKey(set)}`);
      for (const piece of set.pieces) {
        const stable = `piece:${encodeSessakuPieceKey(set)}:${piece.position}`;
        ids.set(piece.id, stable); ids.set(`piece:${piece.id}`, stable);
      }
    }
    const normalize = (value: unknown): unknown => {
      if (value instanceof Date) return value.toISOString();
      if (typeof value === 'string') return ids.get(value) ?? value;
      if (Array.isArray(value)) return value.map(normalize);
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => {
        const normalized = normalize(v);
        return [k, Array.isArray(normalized) && (k === 'laterProcesses' || k === 'pieceIds' || k === 'completedPieceIds')
          ? normalized.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : normalized];
      }));
      return value;
    };
    const sort = <T,>(values: T[]) => values.map(normalize).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    // Exclude generated Override/audit IDs, timestamps, Override.version, audit timing/itemRevision and requestId.
    // Batching increments row/board versions once; revisions encode those versions. Set/piece UUIDs
    // and every UUID reference in audits are mapped to logical key + position, not discarded.
    const overrides = (await prisma.productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey: { in: sites } } }))
      .map(({ id: _id, createdAt: _created, updatedAt: _updated, version: _version, ...row }) => row);
    const pieces = sets.map(({ createdAt: _created, updatedAt: _updated, pieces, ...set }) => ({ ...set,
      pieces: pieces.map(({ createdAt: _created, updatedAt: _updated, ...piece }) => piece) }));
    const audits = (await prisma.productionScheduleSessakuPieceAuditLog.findMany({ where: { fseiban: { in: targetSeibans }, action: 'auto_unit_split_lot' } }))
      .map(({ id: _id, createdAt: _created, timing: _timing, itemRevision: _revision, ...audit }) => audit);
    return { overrides: sort(overrides), pieces: sort(pieces), audits: sort(audits) };
  };
  try {
    for (const target of targets.slice(0, 2)) await prisma.csvDashboardRow.update({ where: { id: target.id }, data: { rowData: target.rowData } });
    await prisma.csvDashboardRow.createMany({ data: [...targets.slice(2), ...rows] });
    await prisma.productionScheduleOrderSupplement.update({ where: { csvDashboardRowId: rowId }, data: { resourceCd: '021', processOrder: '100', plannedQuantity: 5 } });
    const targetIds = new Set(targets.map((row) => row.id));
    await prisma.productionScheduleOrderSupplement.createMany({ data: [...targets.slice(1), ...rows].map((row) => ({
      csvDashboardId: dashboardId, csvDashboardRowId: row.id, sourceCsvDashboardId: site,
      resourceCd: row.rowData.FSIGENCD, processOrder: row.rowData.FKOJUN, productNo: row.rowData.ProductNo,
      plannedQuantity: targetIds.has(row.id) ? 5 : 1
    })) });
    expect(targets.length + rows.length).toBe(4583);
    await setup();
    if (options.measureHumanSave) {
      const view = await board();
      const item = view.items.find((item) => item.sourceRowId === rowId)!;
      const requestId = `upsert-priority-${randomUUID()}`;
      const query = pg.Client.prototype.query;
      let humanSave: ReturnType<typeof updateGrindingPlanningBoardRank> | undefined;
      let humanSaveMs: number | undefined;
      let placementUpsertCount = 0;
      // Hook the driver submission, so the real bulk upsert is in flight when the real save starts.
      // Do not pause the writer or add sleeps to the measured interval.
      const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation((function (this: pg.Client, ...args: unknown[]) {
        const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string })?.text ?? '';
        const pending = Reflect.apply(query, this, args);
        if (/^\s*INSERT INTO "ProductionScheduleGrindingPlanningBoardOverride"/.test(text) && !humanSave) {
          placementUpsertCount += 1;
          const started = performance.now();
          humanSave = updateGrindingPlanningBoardRank({ siteKey: site, sourceRevision: view.sourceRevision,
            itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version, alternateRank: 42 })
            .then((saved) => { humanSaveMs = performance.now() - started; return saved; });
          // Observe rejection immediately, then assert the original promise below.
          void humanSave.catch(() => undefined);
        }
        return pending;
      }) as never);
      try {
        expect(await autoSplitSessakuUnits({ siteKey: site, audit: { action: 'auto_unit_split', requestId } }, correctnessSplitLimits))
          .toEqual({ splitCount: 0, skippedCount: 0, hasMore: true });
        expect(placementUpsertCount).toBe(1);
        expect(humanSave).toBeDefined();
        await expect(humanSave).resolves.toMatchObject({ alternateRank: 42 });
        console.info('production-scale human rank save during bulk placement upsert', { lots, fixtureRows: 4583, humanSaveMs });
        expect(await prisma.productionScheduleSessakuPieceSet.count({ where: { fseiban: { in: targetSeibans } } })).toBe(0);
        expect(await prisma.productionScheduleSessakuPieceHistory.count({ where: { fseiban: { in: targetSeibans } } })).toBe(0);
        expect(await prisma.productionScheduleSessakuPieceAuditLog.count({ where: { requestId } })).toBe(0);
      } finally {
        await Promise.allSettled(humanSave ? [humanSave] : []);
        spy.mockRestore();
      }
      expect(await autoSplitSessakuUnits({ siteKey: site }, correctnessSplitLimits)).toMatchObject({ splitCount: lots });
      return;
    }
    let reference: Awaited<ReturnType<typeof snapshot>> | undefined;
    if (!options.measure) {
      for (const [index, row] of parents.entries()) {
        if (index === options.failureIndex) continue;
        await splitSessakuPieces({ siteKey: site, parentItemId: buildGrindingPlanningBoardRowItemId(row.rowData),
        expectedPieceSetVersion: 0, itemRevision: '0'.repeat(64), quantities: Array(5).fill(1),
        autoUnitSplit: true, deadline: performance.now() + correctnessSplitLimits.budgetMs });
      }
      reference = await snapshot();
      await setup();
    }
    const requestId = `batch-${randomUUID()}`;
    const failedParent = options.failureIndex === undefined ? undefined : buildGrindingPlanningBoardRowItemId(parents[options.failureIndex].rowData);
    let injected = false;
    let raw: Prisma.TransactionClient | undefined;
    let postgresCode: string | undefined;
    const originalTransaction = prisma.$transaction.bind(prisma);
    const transactionSpy = options.postgresError ? vi.spyOn(prisma, '$transaction').mockImplementationOnce(((callback: (tx: Prisma.TransactionClient) => Promise<unknown>, txOptions: object) =>
      originalTransaction(async (tx) => { raw = tx; return callback(tx); }, txOptions)) as typeof prisma.$transaction) : undefined;
    const originalSplit = pieceOperations.splitSessakuPieces;
    const splitSpy = failedParent ? vi.spyOn(pieceOperations, 'splitSessakuPieces').mockImplementation(async (params) => {
      if (params.parentItemId !== failedParent) return originalSplit(params);
      // Reject AFTER all source/propagation writes and pending lane edits, exercising DB + memory rollback.
      await originalSplit(params);
      injected = true;
      if (options.postgresError) {
        try { await raw!.$queryRaw`SELECT 1 / 0`; }
        catch (error) {
          postgresCode = (error as { meta?: { driverAdapterError?: { cause?: { originalCode?: string } } } }).meta?.driverAdapterError?.cause?.originalCode;
          // Leave PostgreSQL aborted beyond the cooperative probe's 25 ms throttle.
          await new Promise((resolve) => setTimeout(resolve, 50));
          throw error;
        }
        throw new Error('Expected PostgreSQL division by zero');
      }
      throw new ApiError(409, 'injected per-lot rejection', undefined, options.failureCode ?? 'STALE_SESSAKU_PIECES');
    }) : undefined;
    let result;
    const started = performance.now();
    try { result = await autoSplitSessakuUnits({ siteKey: site, audit: { action: 'auto_unit_split', requestId } },
      options.measure ? { ...correctnessSplitLimits, maxLots: lots } : correctnessSplitLimits); }
    finally { splitSpy?.mockRestore(); transactionSpy?.mockRestore(); }
    const totalMs = performance.now() - started;
    expect(result.splitCount).toBe(lots - (failedParent ? 1 : 0));
    const actual = await snapshot();
    if (reference) {
      // The request ID is transport metadata; use the same null value as the sequential reference.
      actual.audits = actual.audits.map((audit) => ({ ...(audit as object), requestId: null }));
      expect(actual).toEqual(reference);
    }
    const batchLog = await prisma.productionScheduleSessakuPieceAuditLog.findFirstOrThrow({ where: { requestId, action: 'auto_unit_split' } });
    const timing = batchLog.timing as unknown as PieceOperationTiming;
    expect(timing.placementUpsertSqlCount).toBe(1);
    if (failedParent) {
      expect(injected).toBe(true);
      if (options.postgresError) expect(postgresCode).toBe('22012');
      expect(result.skippedCount).toBe(1);
      const failed = parents[options.failureIndex!].rowData;
      expect(await prisma.productionScheduleSessakuPieceSet.count({ where: { fseiban: { in: targetSeibans }, fhincd: failed.FHINCD } })).toBe(0);
      expect(await prisma.productionScheduleSessakuPieceHistory.count({ where: { fseiban: { in: targetSeibans }, fhincd: failed.FHINCD } })).toBe(0);
      expect(await prisma.productionScheduleSessakuPieceAuditLog.count({ where: { parentItemId: failedParent } })).toBe(0);
      // Permanent rejections keep the existing input-version cache; an eligibility input change retries immediately.
      if (options.failureCode !== 'STALE_SESSAKU_PIECES') await prisma.productionScheduleGrindingPlanningBoardOverride.updateMany({
        where: { siteKey: site, itemKey: failedParent }, data: { overrideResourceCd: '022' }
      });
      expect(await autoSplitSessakuUnits({ siteKey: site }, correctnessSplitLimits)).toMatchObject({ splitCount: 1 });
    }
    const lotLogs = await prisma.productionScheduleSessakuPieceAuditLog.findMany({ where: { requestId, action: 'auto_unit_split_lot' } });
    const lotTimings = lotLogs.map((log) => log.timing as unknown as PieceOperationTiming);
    const writeMs = timing.writeMs + timing.siteVersionMs + lotTimings.reduce((sum, log) => sum + log.writeMs, 0);
    const lotPreprocessingMs = lotTimings.reduce((sum, log) => sum + log.totalMs - log.writeMs, 0) - timing.beforeProjectionMs;
    if (options.measure) console.info('production-scale batched unit split', {
      lots, fixtureRows: 4583, totalMs, preprocessingMs: totalMs - writeMs,
      writeMs, sharedProjectionMs: timing.beforeProjectionMs, lotPreprocessingMs, preprocessingMsPerLot: lotPreprocessingMs / lots,
      lockHeldUpperBoundMs: totalMs, pi5EstimatedMs: totalMs * 2.6
    });
  } finally {
    await prisma.productionScheduleSessakuPiece.deleteMany({ where: { pieceSet: { fseiban: { in: targetSeibans } }, sourcePieceId: { not: null } } });
    await prisma.productionScheduleSessakuPieceSet.deleteMany({ where: { fseiban: { in: targetSeibans } } });
    await prisma.productionScheduleSessakuPieceAuditLog.deleteMany({ where: { OR: [{ fseiban: { in: targetSeibans } }, { siteKey: site }] } });
    await prisma.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: { siteKey: { in: sites } } });
    await prisma.productionScheduleGrindingPlanningBoardState.deleteMany({ where: { siteKey: { in: sites.slice(2) } } });
  }
}
