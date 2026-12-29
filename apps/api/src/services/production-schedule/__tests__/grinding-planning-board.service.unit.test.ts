vi.mock('../sessaku-pieces/piece-generation.js', async (importOriginal) => ({ ...await importOriginal<typeof import('../sessaku-pieces/piece-generation.js')>(), readSessakuPieceGeneration: vi.fn().mockResolvedValue('empty-pieces') }));
import { readSessakuPieceGeneration } from '../sessaku-pieces/piece-generation.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { enrichRowsWithProcessArrival } from '../process-arrival.service.js';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const sourceRow = {
    id: 'source-row-1',
    rowData: {
      FSEIBAN: 'ORDER-A',
      FHINCD: 'PART-A',
      FSIGENCD: '305',
      FKOJUN: '1',
      ProductNo: '1'
    },
    updatedAt: new Date('2026-09-09T00:00:00.000Z')
  };
  const state = { id: 'state-1', siteKey: 'site-a', version: 0, seibanOrder: ['ORDER-A'] };
  const prisma = {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    productionScheduleGrindingPlanningBoardResourceCapacity: { findMany: vi.fn(), aggregate: vi.fn() },
    productionScheduleGrindingPlanningBoardResourceMinutesSource: { findMany: vi.fn(), aggregate: vi.fn() },
    productionScheduleGrindingPlanningBoardSettingsVersion: { findUnique: vi.fn().mockResolvedValue(null) },
    productionScheduleGrindingPlanningBoardResourcePartMinutes: { findMany: vi.fn(), aggregate: vi.fn() },
    productionScheduleSameModelResourceGroup: { findMany: vi.fn(), aggregate: vi.fn() },
    productionScheduleSessakuPieceSet: { findMany: vi.fn().mockResolvedValue([]) },
    productionScheduleSessakuPiece: { findMany: vi.fn() },
    productionScheduleSessakuPieceOpCompletion: { findMany: vi.fn() },
    $transaction: vi.fn(),
    csvDashboardRow: { findMany: vi.fn() },
    csvDashboardIngestRun: { findMany: vi.fn() },
    productionScheduleDScheduleMinutes: { findMany: vi.fn() },
    orderPlacementBranchState: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn() },
    mobilePlacementShelf: { findMany: vi.fn() },
    mobileSlipVerifyRecord: { findFirst: vi.fn().mockResolvedValue(null), groupBy: vi.fn().mockResolvedValue([]) },
    productionScheduleGrindingPlanningBoardProcessState: { findMany: vi.fn(), upsert: vi.fn() },
    productionScheduleGrindingPlanningBoardState: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn()
    },
    productionScheduleGrindingPlanningBoardFirstProcessArrival: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn(), findUnique: vi.fn(), createMany: vi.fn(), updateMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
    productionScheduleGrindingPlanningBoardArrival: { findMany: vi.fn(), findFirst: vi.fn(), createMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
    productionScheduleGrindingPlanningBoardTestBar: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
    productionScheduleGrindingPlanningBoardPair: { findMany: vi.fn().mockResolvedValue([]) },
    productionScheduleGrindingPlanningBoardOverride: { findMany: vi.fn(), aggregate: vi.fn(), upsert: vi.fn() },
    productionScheduleGrindingPlanningBoardMount: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn() },
    productionScheduleOrderAssignment: { findMany: vi.fn() },
    productionScheduleResourceMaster: { findMany: vi.fn(), aggregate: vi.fn() },
    productionScheduleSeibanMachineNameSupplement: { aggregate: vi.fn() }
  };
  return {
    prisma,
    pieceSets: [] as Array<{ fseiban: string; fhincd: string; fsigencd: string; fkojun: string; id: string; version: number }>,
    listKinds: vi.fn(),
    findMaterialArrivalStatusByPart: vi.fn(),
    findOutsourcedRoutingArrivalByItemId: vi.fn(),
    sourceRow,
    state,
    getResourceCategoryPolicy: vi.fn(),
    filterProductionScheduleResourceCdsByCategoryWithPolicy: vi.fn(),
    isProductionScheduleGrindingResourceCd: vi.fn(),
    isProductionScheduleCuttingResourceCd: vi.fn(),
    normalizeProductionScheduleResourceCd: vi.fn(),
    acquireParentRowLock: vi.fn(),
    acquireParentRowLocks: vi.fn(),
    resolveSeibanMachineDisplayNamesBatched: vi.fn(),
    projectGrindingPlanningBoard: vi.fn(),
    buildGrindingPlanningBoardLogicalKey: vi.fn(),
    buildGrindingPlanningBoardRowItemId: vi.fn(),
    readGrindingPlanningBoardSnapshotGenerationToken: vi.fn()
  };
});

vi.mock('../d-schedule-minutes/kind-membership.js', () => ({ listDScheduleMinutesKinds: mocks.listKinds }));

vi.mock('../outsourced-routing-arrival.service.js', () => ({ findOutsourcedRoutingArrivalByItemId: mocks.findOutsourcedRoutingArrivalByItemId }));

vi.mock('../process-arrival.service.js', () => ({
  enrichRowsWithProcessArrival: vi.fn(async (rows) => rows.map((row: { id: string }) => ({ ...row, arrived: true, manualArrivalDate: null, isFirstProcess: false, firstProcessState: null })))
}));

vi.mock('../../purchase-order-lookup/material-arrival-status.service.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../purchase-order-lookup/material-arrival-status.service.js')>(),
  findMaterialArrivalStatusByPart: mocks.findMaterialArrivalStatusByPart
}));

vi.mock('../../../lib/prisma.js', () => ({ prisma: mocks.prisma }));
vi.mock('../../department-master/department-master-lookup.js', () => ({
  findDepartmentMasterEntries: vi.fn(async (codes: string[]) => new Map(codes.flatMap((code) => {
    const name = ({ 'C-A': '会社A', 'C-B': '会社B 第二工場' } as Record<string, string>)[code];
    return name ? [[code, { name }]] : [];
  })))
}));
vi.mock('../policies/resource-category-policy.service.js', () => ({
  getResourceCategoryPolicy: mocks.getResourceCategoryPolicy,
  filterProductionScheduleResourceCdsByCategoryWithPolicy: mocks.filterProductionScheduleResourceCdsByCategoryWithPolicy,
  isProductionScheduleGrindingResourceCd: mocks.isProductionScheduleGrindingResourceCd,
  isProductionScheduleCuttingResourceCd: mocks.isProductionScheduleCuttingResourceCd,
  normalizeProductionScheduleResourceCd: mocks.normalizeProductionScheduleResourceCd
}));
vi.mock('../order-assignment/production-schedule-parent-row-lock.service.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../order-assignment/production-schedule-parent-row-lock.service.js')>(),
  acquireProductionScheduleParentRowLockInTransaction: mocks.acquireParentRowLock,
  acquireProductionScheduleParentRowLocksInTransaction: mocks.acquireParentRowLocks
}));
vi.mock('../seiban-machine-display-names.service.js', () => ({
  resolveSeibanMachineDisplayNamesBatched: mocks.resolveSeibanMachineDisplayNamesBatched
}));
vi.mock('../grinding-planning-board-projection.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../grinding-planning-board-projection.js')>(),
  projectGrindingPlanningBoard: mocks.projectGrindingPlanningBoard,
  buildGrindingPlanningBoardLogicalKey: mocks.buildGrindingPlanningBoardLogicalKey,
  buildGrindingPlanningBoardRowItemId: mocks.buildGrindingPlanningBoardRowItemId
}));
vi.mock('../leaderboard/leaderboard-shell-snapshot-generation.js', () => ({
  readGrindingPlanningBoardSnapshotGenerationToken: mocks.readGrindingPlanningBoardSnapshotGenerationToken
}));

import { clearLeaderboardMaterializedWinnerCacheForTests } from '../leaderboard/leaderboard-materialized-winner-cache.js';
import { createInMemoryLeaderboardShellSnapshotStore } from '../leaderboard/leaderboard-shell-snapshot.store.js';
import {
  getGrindingPlanningBoard,
  getGrindingPlanningBoardLoad,
  scheduleGrindingPlanningBoardRewarm,
  updateGrindingPlanningBoardSeibanChecks,
  updateGrindingPlanningBoardSeibanOrder,
  updateGrindingPlanningBoardArrival,
  updateGrindingPlanningBoardFirstProcessArrival,
  updateGrindingPlanningBoardPins,
  updateGrindingPlanningBoardResourceOrderBulk,
  updateGrindingPlanningBoardResourceOrder
} from '../grinding-planning-board.service.js';

import * as planningSource from '../grinding-planning-board/planning-source.js';
import * as loadSummary from '../grinding-planning-board-load-summary.js';
import { createGrindingPlanningBoardStartupWarmup } from '../grinding-planning-board/startup-warmup.js';
import { setGrindingPlanningBoardWarmListener } from '../grinding-planning-board/warm-listener.js';
import { clearPlanningSourcesForTests } from '../grinding-planning-board/planning-source-cache.js';
import { isSamePlanningGenerationIgnoringScheduleImport, readPlanningSnapshotGenerationToken, reusablePlanningPayloads } from '../grinding-planning-board/state.js';
import { readBoardForChanges } from '../grinding-planning-board/read.js';
import { createGrindingPlanningBoardPerformance } from '../grinding-planning-board-performance.js';
import { planningGenerationToken } from './planning-generation-token.js';

let databaseGeneration = 0;
let overrideResourceFingerprint = 'empty-overrides';

function mockPlanningSourceQuery(sql: unknown, rows: ReadonlyArray<{
  id: string;
  rowData: Omit<typeof mocks.sourceRow.rowData, 'FSIGENCD'> & { FSIGENCD: string | null };
}>) {
  if (Array.isArray(sql) && sql.join(' ').includes('ProductionSchedulePlanningSourceChange')) return [];
  if (Array.isArray(sql) && sql.join(' ').includes('pg_current_snapshot()')) return [{ snapshot: '1:1:' }];
  const query = (sql as { sql?: string }).sql;
  // Deferred loads now receive packed parents before plant/category filtering.
  if (query?.includes('AS children')) return rows.map(({ rowData }) => ({
    originalResourceCd: rowData.FSIGENCD, plantCode: rowData.FSIGENCD?.trim().toUpperCase() ?? '',
    seiban: rowData.FSEIBAN, children: [[null, 1, 30, true, null, null, null, null]]
  }));
  if (query?.includes('AS "inCategory"')) return rows.map(({ id }) => ({ id, inCategory: true }));
  if (query?.includes('AS "isCompleted"')) return rows.map(({ id, rowData }) => ({
    id, fseiban: rowData.FSEIBAN, productNo: rowData.ProductNo,
    fhincd: rowData.FHINCD, resourceCd: rowData.FSIGENCD, isCompleted: false
  }));
}

function mockProcesses(seibanOrder: string[], uncheckedFseibans: string[] | null = []) {
  mocks.prisma.productionScheduleGrindingPlanningBoardProcessState.findMany.mockResolvedValue(
    ['grinding', 'cutting'].map(process => ({ process, seibanOrder, uncheckedFseibans })));
}

function configurePersistence(): void {
  // Each test models an independent database generation for the in-process cache.
  databaseGeneration += 1;
  overrideResourceFingerprint = 'empty-overrides';
  const { prisma, sourceRow, state } = mocks;
  prisma.csvDashboardIngestRun.findMany.mockResolvedValue([]);
  prisma.$transaction.mockImplementation(async (callback) => callback(prisma));
  mocks.pieceSets = [];
  mocks.findOutsourcedRoutingArrivalByItemId.mockResolvedValue(new Map());
  vi.mocked(readSessakuPieceGeneration).mockResolvedValue('empty-pieces');
  const details = {
    id: sourceRow.id,
    updatedAt: sourceRow.updatedAt,
    rowNotes: [{ dueDate: new Date('2026-09-20T00:00:00.000Z') }],
    orderSupplements: [{ plannedQuantity: 1, plannedEndDate: new Date('2026-09-20T00:00:00.000Z') }],
    productionScheduleProgress: { isCompleted: false, updatedAt: sourceRow.updatedAt },
    productionScheduleExternalCompletion: { isExternallyCompleted: false, updatedAt: sourceRow.updatedAt },
  };
  mocks.getResourceCategoryPolicy.mockResolvedValue({ grindingResourceCds: ['305'], cuttingExcludedResourceCds: [], cuttingResourceCds: [] });
  mocks.filterProductionScheduleResourceCdsByCategoryWithPolicy.mockImplementation((values: string[]) => values);
  mocks.isProductionScheduleGrindingResourceCd.mockReturnValue(true);
  mocks.isProductionScheduleCuttingResourceCd.mockReturnValue(false);
  mocks.normalizeProductionScheduleResourceCd.mockImplementation((value: string | null | undefined) => {
    const normalized = String(value ?? '').trim();
    return normalized || null;
  });
  mocks.resolveSeibanMachineDisplayNamesBatched.mockResolvedValue({ machineNames: { 'ORDER-A': 'Machine A' } });
  mocks.buildGrindingPlanningBoardLogicalKey.mockImplementation((data: Record<string, unknown>) => JSON.stringify([data.FSEIBAN, data.FHINCD, data.FSIGENCD, data.FKOJUN, data.ProductNo]));
  mocks.buildGrindingPlanningBoardRowItemId.mockImplementation((data: Record<string, unknown>) => `row:${Buffer.from(JSON.stringify([data.FSEIBAN, data.FHINCD, data.FSIGENCD, data.FKOJUN, data.ProductNo])).toString('base64url')}`);
  mocks.projectGrindingPlanningBoard.mockReturnValue({
    allItems: [{
      productNo: '1',
      fhincd: 'PART-A',
      lslhSurface: false,
      itemId: 'row:item-a',
      itemRevision: 'item-revision-a',
      version: 0,
      sourceRowId: sourceRow.id,
      fseiban: 'ORDER-A',
      originalResourceCd: '305',
      effectiveResourceCd: '305',
      originalDueDate: '2026-09-20',
      effectiveDueDate: '2026-09-20',
      isCompleted: false
    }],
    items: [{
      productNo: '1',
      fhincd: 'PART-A',
      lslhSurface: false,
      itemId: 'row:item-a',
      itemRevision: 'item-revision-a',
      version: 0,
      sourceRowId: sourceRow.id,
      fseiban: 'ORDER-A',
      originalResourceCd: '305',
      effectiveResourceCd: '305',
      originalDueDate: '2026-09-20',
      effectiveDueDate: '2026-09-20',
      isCompleted: false
    }],
    load: [{ resourceCd: '305', requiredMinutes: 30, unknownRequiredMinutes: 0 }],
    unknownRequiredMinutesCount: 0,
    progress: { bySeiban: new Map([['ORDER-A', { completed: 0, total: 1 }]]) }
  });
  prisma.productionScheduleGrindingPlanningBoardState.findUnique.mockResolvedValue(state);
  mockProcesses(state.seibanOrder);
  prisma.productionScheduleSessakuPieceSet.findMany.mockResolvedValue([]);
  for (const table of [prisma.productionScheduleSameModelResourceGroup, prisma.productionScheduleGrindingPlanningBoardResourceCapacity, prisma.productionScheduleGrindingPlanningBoardResourceMinutesSource, prisma.productionScheduleGrindingPlanningBoardResourcePartMinutes]) {
    table.findMany.mockResolvedValue([]);
    table.aggregate.mockResolvedValue({ _count: { _all: 0 }, _max: { updatedAt: null } });
  }
  prisma.productionScheduleGrindingPlanningBoardResourceMinutesSource.aggregate.mockResolvedValue({ _count: { _all: 0 }, _max: { updatedAt: new Date(databaseGeneration) } });
  prisma.csvDashboardRow.findMany.mockResolvedValue([details]);
  prisma.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([]);
  prisma.productionScheduleGrindingPlanningBoardArrival.findMany.mockResolvedValue([]);
  prisma.productionScheduleGrindingPlanningBoardArrival.findFirst.mockResolvedValue(null);
  prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany.mockResolvedValue([]);
  prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findUnique.mockResolvedValue(null);
  prisma.mobileSlipVerifyRecord.groupBy.mockResolvedValue([]);
  prisma.productionScheduleGrindingPlanningBoardOverride.aggregate.mockResolvedValue({ _count: { _all: 0 }, _max: { updatedAt: null } });
  prisma.productionScheduleOrderAssignment.findMany.mockResolvedValue([]);
  prisma.productionScheduleResourceMaster.findMany.mockResolvedValue([{ resourceCd: '305' }, { resourceCd: '581' }]);
  prisma.productionScheduleResourceMaster.aggregate.mockResolvedValue({ _count: { _all: 2 }, _max: { updatedAt: new Date(databaseGeneration) } });
  prisma.productionScheduleSeibanMachineNameSupplement.aggregate.mockResolvedValue({ _count: { _all: 0 }, _max: { updatedAt: null } });
  mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockResolvedValue(`leaderboard-generation-1-${databaseGeneration}`);
  prisma.$queryRaw.mockImplementation(async (strings: unknown) => {
    const query = Array.isArray(strings) ? strings.join(' ') : JSON.stringify(strings);
    if (query.includes('string_agg(') && query.includes('ProductionScheduleGrindingPlanningBoardOverride') && !query.includes('effectiveItems')) return [{ fingerprint: overrideResourceFingerprint }];
    if (query.includes('ProductionScheduleMissingStandardHoursProcess')) return [];
    if (query.includes('members AS (') && query.includes('WITH parents AS')) return [];
    if (query.includes('WITH parents AS')) {
      const scope = (strings as { values: unknown[] }).values.find(Array.isArray) as string[] | undefined;
      const sets = mocks.pieceSets.filter((set) => scope === undefined || scope.includes(set.fseiban));
      return [{ fingerprint: JSON.stringify([...sets].sort((a, b) => a.id.localeCompare(b.id))) }];
    }
    if (query.includes('ProductionScheduleGrindingPlanningBoardTestBar')) return [];
    const planningRows = mockPlanningSourceQuery(strings, [sourceRow]);
    if (planningRows) return planningRows;
    // readRowDetails reads each table once; serve it from the csvDashboardRow.findMany detail fixture.
    const rowDetails = async () => (await prisma.csvDashboardRow.findMany()) as Array<typeof details>;
    if (query.includes('AS "manualUpdatedAt"')) return (await rowDetails()).map(({ id, updatedAt, manualUpdatedAt, excelDueDate, excelChangedAt }) => ({ id, updatedAt, manualUpdatedAt, excelDueDate, excelChangedAt }));
    if (query.includes('FROM "ProductionScheduleRowNote"')) return (await rowDetails()).flatMap((detail) => detail.rowNotes.map((note) => ({ ...note, csvDashboardRowId: detail.id })));
    if (query.includes('FROM "ProductionScheduleOrderSupplement"')) return (await rowDetails()).flatMap((detail) => detail.orderSupplements.map((supplement) => ({ ...supplement, csvDashboardRowId: detail.id })));
    if (query.includes('FROM "ProductionScheduleProgress"')) return (await rowDetails()).flatMap((detail) => detail.productionScheduleProgress ? [{ ...detail.productionScheduleProgress, csvDashboardRowId: detail.id }] : []);
    if (query.includes('FROM "ProductionScheduleExternalCompletion"')) return (await rowDetails()).flatMap((detail) => detail.productionScheduleExternalCompletion ? [{ ...detail.productionScheduleExternalCompletion, csvDashboardRowId: detail.id }] : []);
    if (query.includes('ProductionScheduleGrindingPlanningBoardState')) return [state];
    if (query.includes('ProductionScheduleGrindingPlanningBoardOverride') && !query.includes('effectiveItems')) return [];
    if (query.includes('effectiveItems')) return [{
      originalResourceCd: '305', effectiveResourceCd: '305', itemCount: 1n, unknownItemCount: 0n, requiredMinutesSum: 30
    }];
    return [sourceRow];
  });
  prisma.productionScheduleGrindingPlanningBoardState.update.mockResolvedValue({ ...state, version: 1, seibanOrder: ['ORDER-A', 'ORDER-B'] });
  mocks.acquireParentRowLock.mockResolvedValue(undefined);
}

describe('grinding planning board service orchestration', () => {
  async function usePieceGenerations() {
    const actual = await vi.importActual<typeof import('../sessaku-pieces/piece-generation.js')>('../sessaku-pieces/piece-generation.js');
    vi.mocked(readSessakuPieceGeneration).mockImplementation(actual.readSessakuPieceGeneration);
  }

  const pieceSet = (fseiban: string) => ({ fseiban, fhincd: 'PART-A', fsigencd: '305', fkojun: '1', id: `set-${fseiban}`, version: 1 });
  const createStore = () => createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 60_000 });
  const request = { siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const };
  const useTwoItems = async () => {
    const projection = await mocks.projectGrindingPlanningBoard();
    const items = [projection.items[0], { ...projection.items[0], itemId: 'row:item-b' }];
    mocks.projectGrindingPlanningBoard.mockReset().mockReturnValue({ ...projection, allItems: items, items });
    return items;
  };

  it('keeps paging and reusing A after unrelated B changes, and rebuilds the first page after A updates, deletion and recreation', async () => {
    await usePieceGenerations();
    mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockResolvedValue(JSON.stringify({ rowsRevision: '1' }));
    mocks.pieceSets = [pieceSet('ORDER-A'), pieceSet('ORDER-B')];
    const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const,
      includeLoad: false, includePieces: true, snapshotStore: createStore() };
    const first = await getGrindingPlanningBoard(params);
    mocks.pieceSets[1]!.version += 1;
    await expect(getGrindingPlanningBoard({ ...params, snapshotId: first.snapshotId, cursor: 1 })).resolves.toBeDefined();
    const projections = mocks.projectGrindingPlanningBoard.mock.calls.length;
    const reused = await getGrindingPlanningBoard(params);
    expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(projections);
    expect(reused.sourceRevision).toBe(first.sourceRevision);
    for (const change of ['update', 'delete', 'recreate'] as const) {
      const baseline = await getGrindingPlanningBoard(params);
      if (change === 'update') mocks.pieceSets[0]!.version += 1;
      if (change === 'delete') mocks.pieceSets.shift();
      if (change === 'recreate') mocks.pieceSets.unshift({ ...pieceSet('ORDER-A'), id: 'recreated-a' });
      // A piece-set version also moves when the schedule import rewrites the parent row, so the
      // continuation keeps serving its snapshot; a new first page must not reuse the old payload.
      await expect(getGrindingPlanningBoard({ ...params, snapshotId: baseline.snapshotId, cursor: 1 })).resolves.toBeDefined();
      const before = mocks.projectGrindingPlanningBoard.mock.calls.length;
      await getGrindingPlanningBoard(params);
      expect(mocks.projectGrindingPlanningBoard.mock.calls.length).toBeGreaterThan(before);
    }
  });

  it.each(['ORDER-A', 'ORDER-B'])('keys a list built during a %s piece update by its starting generation', async (fseiban) => {
    await usePieceGenerations();
    mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockResolvedValue(JSON.stringify({ rowsRevision: '1' }));
    mocks.pieceSets = [pieceSet('ORDER-A'), pieceSet('ORDER-B')];
    const projection = mocks.projectGrindingPlanningBoard.getMockImplementation()!();
    mocks.projectGrindingPlanningBoard.mockImplementationOnce(() => {
      mocks.pieceSets.find((set) => set.fseiban === fseiban)!.version += 1;
      return projection;
    });
    const snapshotStore = createStore();
    await expect(getGrindingPlanningBoard({ ...request, includeLoad: false, snapshotStore })).resolves.toBeDefined();
    expect(reusablePlanningPayloads.get(snapshotStore)?.size).toBe(1);
    await getGrindingPlanningBoard({ ...request, includeLoad: false, snapshotStore });
    expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(fseiban === 'ORDER-A' ? 2 : 1);
  });

  it.each([true, false])('keeps serving across B piece updates of the global load population (list: %s)', async (list) => {
    await usePieceGenerations();
    mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockResolvedValue(JSON.stringify({ rowsRevision: '1' }));
    mocks.pieceSets = [pieceSet('ORDER-A'), pieceSet('ORDER-B')];
    const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const, includeLoad: true,
      snapshotStore: createStore() };
    if (list) {
      const first = await getGrindingPlanningBoard(params);
      mocks.pieceSets[1]!.version += 1;
      await expect(getGrindingPlanningBoard({ ...params, snapshotId: first.snapshotId, cursor: 1 })).resolves.toBeDefined();
    } else {
      const summary = vi.spyOn(loadSummary, 'readGrindingPlanningBoardLoadSummary').mockImplementationOnce(async () => {
        mocks.pieceSets[1]!.version += 1;
        return { load: [], unknownRequiredMinutesCount: 0 };
      });
      try { await expect(getGrindingPlanningBoardLoad(params)).resolves.toHaveProperty('load'); }
      finally { summary.mockRestore(); }
    }
  });

  it('batches code-based and manual LSLH identification for all response items', async () => {
    const base = mocks.projectGrindingPlanningBoard().items[0];
    mocks.projectGrindingPlanningBoard.mockReturnValue({
      allItems: [], items: [
        { ...base, itemId: 'code', productNo: 'CODE', fhincd: 'PAINT', processOrder: '200' },
        { ...base, itemId: 'regrind', productNo: 'CODE', fhincd: 'PAINT', processOrder: '710' },
        { ...base, itemId: 'between', productNo: 'TWO', fhincd: 'PAINT', processOrder: '710' },
        { ...base, itemId: 'early', productNo: 'TWO', fhincd: 'PAINT', processOrder: '100' },
        { ...base, itemId: 'manual', productNo: 'MANUAL', fhincd: 'LSLH-PART' },
        { ...base, itemId: 'other', productNo: 'OTHER', fhincd: 'OTHER-PART' }
      ], load: [], unknownRequiredMinutesCount: 0, progress: { bySeiban: new Map() }
    });
    const query = mocks.prisma.$queryRaw.getMockImplementation()!;
    mocks.prisma.$queryRaw.mockImplementation(async (sql: unknown) => {
      if (JSON.stringify(sql).includes('FSEZONO')) return [
        { productNo: 'CODE', fhincd: null, processOrder: '700', code: 'C-A' }, { productNo: null, fhincd: 'LSLH-PART', processOrder: null, code: null },
        { productNo: 'TWO', fhincd: null, processOrder: '0800', code: 'C-B' }, { productNo: 'TWO', fhincd: null, processOrder: '700', code: 'C-A' }
      ];
      return query(sql);
    });
    const result = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'resource' });
    expect(result.items.map(({ itemId, lslhSurface, afterLslhSurface, sendOutDestinationName }) => [itemId, lslhSurface, afterLslhSurface ?? false, sendOutDestinationName])).toEqual([
      ['code', true, false, '会社A'], ['regrind', true, true, undefined], ['between', true, false, '会社B 第二工場'],
      ['early', true, false, '会社A'], ['manual', true, false, undefined], ['other', false, false, undefined]
    ]);
    const calls = mocks.prisma.$queryRaw.mock.calls.filter(([sql]) => JSON.stringify(sql).includes('FSEZONO'));
    expect(calls).toHaveLength(1);
    const sql = JSON.stringify(calls[0]);
    for (const value of ['1143016000', '1143016002', 'CODE', 'MANUAL', 'OTHER', 'LSLH-PART', 'b7c8d9e0-f1a2-4b3c-9d4e-5f6a7b8c9d0e']) expect(sql).toContain(value);
    expect(sql).toContain('processingType');
    expect(sql).not.toContain('FKOJUNST');
  });

  beforeEach(() => {
    vi.clearAllMocks();
    clearLeaderboardMaterializedWinnerCacheForTests();
    clearPlanningSourcesForTests();
    configurePersistence();
    mocks.prisma.productionScheduleDScheduleMinutes.findMany.mockResolvedValue([]);
    mocks.findMaterialArrivalStatusByPart.mockResolvedValue(new Map());
    mocks.prisma.orderPlacementBranchState.findMany.mockResolvedValue([]);
    mocks.prisma.mobilePlacementShelf.findMany.mockResolvedValue([]);
  });


  it.each([
    ['dCompany', ['D', 'DUAL', 'MANUAL']],
    ['general', ['GENERAL', 'DUAL', 'MANUAL']],
    ['both', ['D', 'GENERAL', 'DUAL', 'MANUAL']]
  ] as const)('filters %s before projection and retains all registrations', async (scheduleSource, visible) => {
    const registered = ['D', 'GENERAL', 'DUAL', 'MANUAL'];
    mockProcesses(registered);
    mocks.listKinds.mockResolvedValue(new Map([['D', ['D_COMPANY']], ['GENERAL', ['INTERNAL']], ['DUAL', ['INTERNAL', 'D_COMPANY']]]));
    const template = mocks.projectGrindingPlanningBoard.getMockImplementation()!({} as never);
    mocks.projectGrindingPlanningBoard.mockImplementation(({ selectedFseibans }) => {
      const allItems = registered.map((fseiban) => ({ ...template.items[0], itemId: `row:${fseiban}`, fseiban }));
      return { ...template, allItems, items: allItems.filter((item) => selectedFseibans.has(item.fseiban)) };
    });
    const source = vi.spyOn(planningSource, 'readPlanningSource').mockResolvedValue({
      baseWhere: { strings: ['TRUE'], values: [] } as never, generationToken: 'generation', rows: [], details: new Map(), progressRows: []
    });
    try {
      const params = { scheduleSource, siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const, includeLoad: false };
      const result = await getGrindingPlanningBoard(params);
      expect(result.items.map((item) => item.fseiban)).toEqual(visible);
      expect(result.seibanOrder).toEqual(visible);
      expect(result.registeredFseibans).toEqual(registered);
      expect(source).toHaveBeenCalledWith(expect.objectContaining({ fseibans: registered }));
      if (scheduleSource === 'both') expect(mocks.listKinds).not.toHaveBeenCalled();
      // A cursor cannot cross the schedule-source boundary, even when CSV/state generations match.
      await expect(getGrindingPlanningBoard({ ...params, scheduleSource: scheduleSource === 'general' ? 'dCompany' : 'general', snapshotId: result.snapshotId, cursor: 1 }))
        .rejects.toMatchObject({ code: 'STALE_PLANNING_BOARD_SNAPSHOT' });
      expect(mocks.prisma.productionScheduleGrindingPlanningBoardState.update).not.toHaveBeenCalled();
      expect(mocks.prisma.productionScheduleGrindingPlanningBoardOverride.upsert).not.toHaveBeenCalled();
    } finally { source.mockRestore(); }
  });

  it.each((['general', 'dCompany', 'both'] as const).flatMap((scheduleSource) => [false, true].map((list) => ({ scheduleSource, list }))))('scopes load and its cache to $scheduleSource with C collation (list: $list)', async ({ scheduleSource, list }) => {
    mocks.prisma.csvDashboardIngestRun.findMany.mockResolvedValue([{ sourceReceivedAt: new Date('2026-11-14T03:00:00Z'), startedAt: new Date() }]);
    mocks.listKinds.mockResolvedValue(new Map([['D', ['D_COMPANY']], ['GENERAL', ['INTERNAL']], ['DUAL', ['INTERNAL', 'D_COMPANY']]]));
    const summary = vi.spyOn(loadSummary, 'readGrindingPlanningBoardLoadSummary').mockResolvedValue({ load: [], unknownRequiredMinutesCount: 0 });
    try {
      if (list) {
        await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'seiban', scheduleSource });
      } else {
        await getGrindingPlanningBoardLoad({ siteKey: 'site-a', category: 'grinding', scheduleSource });
      }
      const params = summary.mock.lastCall![0];
      expect(params.rowPresenceCutoff).toEqual(new Date('2026-11-13T15:00:00Z'));
      expect(params.cache?.scheduleSource).toBe(scheduleSource);
      const predicate = list ? params.leaderboardMaterializedBaseWhere! : await params.source!.where();
      expect(predicate.sql).toContain('"CsvDashboardRow"."id" COLLATE "C" = ANY(');
      expect(predicate.sql).not.toContain('"id"::text');
      expect(predicate.values).toContainEqual([mocks.sourceRow.id]);
      const winnerQueries = mocks.prisma.$queryRaw.mock.calls.filter(([sql]) => JSON.stringify(sql).includes('ROW_NUMBER()') && !JSON.stringify(sql).includes('effectiveItems'));
      expect(winnerQueries).toHaveLength(1);
      if (scheduleSource === 'both') {
        expect(mocks.listKinds).not.toHaveBeenCalled();
        expect(predicate.sql).not.toContain('NOT IN');
      } else if (!list) {
        // The shared source holds every seiban; each request leaves its own out afterwards.
        expect(params.excludedFseibans).toContain(scheduleSource === 'general' ? 'D' : 'GENERAL');
        expect(params.excludedFseibans).not.toContain('DUAL');
      } else {
        expect(predicate.sql).toContain('NOT IN');
        expect(predicate.values).toContain(scheduleSource === 'general' ? 'D' : 'GENERAL');
        expect(predicate.values).not.toContain('DUAL');
      }
    } finally { summary.mockRestore(); }
  });

  it.each(['grinding', 'cutting'] as const)('isolates order, checks and alternates written to %s', async process => {
    const other = process === 'grinding' ? 'cutting' : 'grinding';
    const key = JSON.stringify(['ORDER-A', 'part', '', '305']);
    const rows = [process, other].map(process => ({
      process, seibanOrder: ['ORDER-A', 'B'], uncheckedFseibans: ['B'], alternatePartKeys: [] as string[]
    }));
    const table = mocks.prisma.productionScheduleGrindingPlanningBoardProcessState;
    table.findMany.mockResolvedValue(rows);
    table.upsert.mockImplementation(async ({ where, update }) =>
      Object.assign(rows.find(row => row.process === where.csvDashboardId_siteKey_process.process)!, update));
    let version = 0;
    mocks.prisma.productionScheduleGrindingPlanningBoardState.update.mockImplementation(async () => ({ version: ++version }));
    const siteKey = 'site-a';
    const read = (category: 'cutting' | 'grinding' | 'all') =>
      getGrindingPlanningBoard({ siteKey, category, view: 'seiban', includeLoad: false });
    const before = await read(other);
    const reordered = await updateGrindingPlanningBoardSeibanOrder({
      siteKey, process, sourceRevision: before.sourceRevision, fseibans: ['B', 'ORDER-A']
    });
    const advance = () => {
      const header = { ...mocks.state, version };
      mocks.prisma.productionScheduleGrindingPlanningBoardState.findUnique.mockResolvedValue(header);
      mocks.prisma.$queryRaw.mockResolvedValueOnce([header]);
    };
    advance();
    const checked = await updateGrindingPlanningBoardSeibanChecks({
      siteKey, process, sourceRevision: reordered.sourceRevision, uncheckedFseibans: ['ORDER-A']
    });
    advance();
    const alternate = await updateGrindingPlanningBoardSeibanChecks({
      siteKey, process, sourceRevision: checked.sourceRevision, uncheckedFseibans: [],
      alternateChange: { keys: [key], checked: true }
    });
    expect(version).toBe(3);
    mocks.prisma.productionScheduleGrindingPlanningBoardState.findUnique.mockResolvedValue({ ...mocks.state, version });
    expect(await read(process)).toMatchObject({ sourceRevision: alternate.sourceRevision,
      registeredFseibans: ['B', 'ORDER-A'], uncheckedFseibans: ['ORDER-A'], alternatePartKeys: [key] });
    expect(await read(other)).toMatchObject({ sourceRevision: alternate.sourceRevision,
      registeredFseibans: ['ORDER-A', 'B'], uncheckedFseibans: ['B'], alternatePartKeys: [] });
  });

  it('merges registrations in grinding-first order, unchecks seibans checked in no process and handles missing process rows', async () => {
    const table = mocks.prisma.productionScheduleGrindingPlanningBoardProcessState;
    const key = JSON.stringify(['B', 'part', '', '1']);
    table.findMany.mockResolvedValue([
      { process: 'cutting', seibanOrder: ['B', 'C', 'ORDER-A'], uncheckedFseibans: ['C', 'B'], alternatePartKeys: [key] },
      { process: 'grinding', seibanOrder: ['ORDER-A', 'B'], uncheckedFseibans: ['ORDER-A', 'B'] }
    ]);
    const read = () => getGrindingPlanningBoard({ siteKey: 'site-a', category: 'all', view: 'seiban', includeLoad: false });
    expect(await read()).toMatchObject({
      registeredFseibans: ['ORDER-A', 'B', 'C'], uncheckedFseibans: ['B', 'C'],
      processStates: {
        grinding: { registeredFseibans: ['ORDER-A', 'B'], alternatePartKeys: [] },
        cutting: { registeredFseibans: ['B', 'C', 'ORDER-A'], alternatePartKeys: [key] }
      }
    });
    table.findMany.mockResolvedValue([]);
    expect(await read()).toMatchObject({ registeredFseibans: [], uncheckedFseibans: [], alternatePartKeys: [] });
  });

  it('derives unchecked seibans for legacy boards and returns persisted checks instead when saved', async () => {
    mockProcesses(mocks.state.seibanOrder, null);
    mocks.prisma.productionScheduleDScheduleMinutes.findMany.mockResolvedValue([
      { fseiban: 'ORDER-A', assigneesKnown: true, assignees: ['組立課'] },
      { fseiban: 'ABSENT', assigneesKnown: true, assignees: [] }
    ]);
    const legacy = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'seiban' });
    expect(legacy.uncheckedFseibans).toEqual(['ORDER-A']);
    mockProcesses(mocks.state.seibanOrder, []);
    const saved = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'seiban' });
    expect(saved.uncheckedFseibans).toEqual([]);
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardState.update).not.toHaveBeenCalled();
  });

  it('reads shared arrivals on warm snapshots and retains them across JST midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-11-06T14:59:59.000Z'));
      vi.mocked(enrichRowsWithProcessArrival).mockImplementation(async (rows) => rows.map((row) => ({ ...row, arrived: false })));
      const savedDate = new Date('2026-11-06T00:00:00.000Z');
      mocks.prisma.productionScheduleGrindingPlanningBoardArrival.findMany.mockImplementation(async ({ where }) =>
        where.siteKey === 'site-a' && !('arrivalDate' in where) ? [{ itemKey: 'row:item-a', arrivalDate: savedDate }] : []);
      const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const };
      const first = await getGrindingPlanningBoard(params);
      expect(first.items[0]).toMatchObject({ arrived: true, manualArrivalDate: '2026-11-06' });
      const otherKiosk = await getGrindingPlanningBoard(params);
      expect(otherKiosk.items[0]).toMatchObject({ arrived: true, manualArrivalDate: '2026-11-06' });
      vi.setSystemTime(new Date('2026-11-06T15:00:00.000Z'));
      const nextDay = await getGrindingPlanningBoard({ ...params, snapshotId: first.snapshotId, cursor: 0 });
      expect(nextDay.items[0]).toMatchObject({ arrived: true, manualArrivalDate: '2026-11-06' });
      expect(mocks.projectGrindingPlanningBoard.mock.results[0]?.value.items[0]).not.toHaveProperty('manualArrivalDate');
      vi.mocked(enrichRowsWithProcessArrival).mockImplementation(async (rows) => rows.map((row) => ({ ...row, arrived: true })));
      expect((await getGrindingPlanningBoard(params)).items[0]?.arrived).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.mocked(enrichRowsWithProcessArrival).mockImplementation(async (rows) => rows.map((row) => ({ ...row, arrived: true })));
    }
  });

  it.each([
    ['2026-11-05', '2026-11-06'],
    ['2026-11-06', '2026-11-05']
  ])('returns the latest manual arrival from historical records (%s, %s)', async (firstDate, secondDate) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-11-07T00:00:00Z'));
      vi.mocked(enrichRowsWithProcessArrival).mockImplementationOnce(async (rows) => rows.map((row) => ({ ...row, arrived: false })));
      mocks.prisma.productionScheduleGrindingPlanningBoardArrival.findMany.mockResolvedValue(
        [firstDate, secondDate].map((date) => ({ itemKey: 'row:item-a', arrivalDate: new Date(`${date}T00:00:00Z`) }))
      );
      const result = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'seiban' });
      expect(result.items[0]).toMatchObject({ arrived: true, manualArrivalDate: '2026-11-06' });
      expect(mocks.prisma.productionScheduleGrindingPlanningBoardArrival.findMany).toHaveBeenCalledWith({
        where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: 'site-a', itemKey: { in: ['row:item-a'] } },
        select: { itemKey: true, arrivalDate: true }
      });
    } finally { vi.useRealTimers(); }
  });

  it.each([
    [true, ['資材課'], ['ORDER-A']],
    [true, [], ['ORDER-A']],
    [true, ['機械課・資材課'], []],
    [true, ['設計機械課'], []],
    [false, [], []]
  ])('reads assignees on every response: known=%s values=%j', async (assigneesKnown, assignees, expected) => {
    const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'resource' as const };
    const first = await getGrindingPlanningBoard(params);
    expect(first.excelNonMachineFseibans).toEqual([]);
    mocks.prisma.productionScheduleDScheduleMinutes.findMany.mockResolvedValue([{ fseiban: 'ORDER-A', assigneesKnown, assignees }]);
    const next = await getGrindingPlanningBoard({ ...params, snapshotId: first.snapshotId });
    expect(next.excelNonMachineFseibans).toEqual(expected);
    expect(mocks.prisma.productionScheduleDScheduleMinutes.findMany).toHaveBeenLastCalledWith({
      where: { csvDashboardId: '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01', fseiban: { in: ['ORDER-A'] } },
      select: { fseiban: true, assignees: true, assigneesKnown: true }
    });
  });

  it.each([
    // outsourced, first, process arrived, manual state, daily manual, placement, verify, expected
    ['pending', true, true, null, false, false, false, false],
    ['pending', true, false, 'arrived', false, false, false, true],
    ['pending', true, true, null, true, false, false, false],
    ['pending', true, false, null, false, true, false, true],
    ['pending', true, false, null, false, false, true, true],
    ['pending', false, true, null, false, false, false, false],
    ['pending', false, false, null, true, false, false, true],
    ['pending', false, false, null, false, true, false, true],
    ['pending', false, true, null, false, false, true, false],
    ['done', true, false, null, false, false, false, true],
    ['done', true, true, 'excluded', false, false, false, false],
    ['done', true, false, 'excluded', false, true, false, true],
    ['done', true, false, 'excluded', false, false, true, true],
    ['done', false, false, null, false, false, false, false],
    ['done', false, true, null, false, false, false, true],
    ['none', true, true, null, false, false, false, false],
    ['none', false, true, null, false, false, false, true],
    ['none', false, false, null, false, false, false, false],
    ['none', false, false, null, true, false, false, true]
  ] as const)('resolves outsourced=%s first=%s process=%s state=%s manual=%s placement=%s verify=%s',
    async (outsourced, first, processArrived, state, manual, placed, verified, expected) => {
      mocks.findOutsourcedRoutingArrivalByItemId.mockResolvedValue(new Map([['row:item-a', outsourced]]));
      vi.mocked(enrichRowsWithProcessArrival).mockImplementationOnce(async (rows) => rows.map((row) => ({ ...row, arrived: processArrived, isFirstProcess: first })));
      mocks.findMaterialArrivalStatusByPart.mockResolvedValue(new Map([['ORDER-A\tPART-A', { status: 'ordered', basis: 'material' }]]));
      mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany.mockResolvedValue(state ? [
        { itemKey: 'row:item-a', state, recordedAt: new Date('2026-11-01T00:00:00Z') }
      ] : []);
      mocks.prisma.productionScheduleGrindingPlanningBoardArrival.findMany.mockResolvedValue(manual ? [{ itemKey: 'row:item-a', arrivalDate: new Date('2026-11-06T00:00:00.000Z') }] : []);
      mocks.prisma.orderPlacementBranchState.findMany.mockResolvedValue(placed ? [
        { manufacturingOrderBarcodeRaw: '1', shelfCodeRaw: 'A', updatedAt: new Date('2026-11-02T00:00:00Z') }
      ] : []);
      mocks.prisma.mobileSlipVerifyRecord.groupBy.mockResolvedValue(verified ? [
        { transferOrderBarcodeRaw: '1', _max: { verifiedAt: new Date('2026-11-02T00:00:00Z') } }
      ] : []);
      const response = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'resource' });
      expect(response.items[0]?.arrived).toBe(expected);
      // What the kiosk shows the moment a manual arrival is cancelled.
      const unmarkedFirst = outsourced === 'pending' ? placed || verified : outsourced === 'done' || placed || verified;
      expect(response.items[0]?.arrivedWithoutManual).toBe(first ? response.items[0]?.firstProcessState ? unmarkedFirst : undefined : outsourced === 'pending' ? placed : processArrived);
    });

  it('keeps an excluded first process absent when its order is still outsourced and was placed before', async () => {
    mocks.findOutsourcedRoutingArrivalByItemId.mockResolvedValue(new Map([['row:item-a', 'pending']]));
    vi.mocked(enrichRowsWithProcessArrival).mockImplementationOnce(async (rows) => rows.map((row) => ({ ...row, arrived: true, isFirstProcess: true })));
    mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany.mockResolvedValue([
      { itemKey: 'row:item-a', state: 'excluded', recordedAt: new Date('2026-11-03T00:00:00Z') }
    ]);
    mocks.prisma.orderPlacementBranchState.findMany.mockResolvedValue([
      { manufacturingOrderBarcodeRaw: '1', shelfCodeRaw: 'A', updatedAt: new Date('2026-11-02T00:00:00Z') }
    ]);
    const response = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'resource' });
    expect(response.items[0]).toMatchObject({ firstProcessState: 'excluded', arrived: false });
  });

  it('refreshes outsourced routing on snapshot and warm reads without changing cached items or revisions', async () => {
    const snapshotStore = createStore();
    const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'resource' as const, snapshotStore, pageSize: 1 };
    mocks.findOutsourcedRoutingArrivalByItemId.mockResolvedValue(new Map([['row:item-a', 'pending']]));
    const first = await getGrindingPlanningBoard(params);
    expect(first.items[0]?.arrived).toBe(false);
    mocks.findOutsourcedRoutingArrivalByItemId.mockResolvedValue(new Map([['row:item-a', 'done']]));
    const next = await getGrindingPlanningBoard({ ...params, snapshotId: first.snapshotId });
    const warm = await getGrindingPlanningBoard(params);
    expect(next.items[0]?.arrived).toBe(true);
    expect(warm.items[0]?.arrived).toBe(true);
    expect(next.items[0]?.itemRevision).toBe(first.items[0]?.itemRevision);
    expect((snapshotStore.get(first.snapshotId)?.payload as { items: object[] }).items[0]).not.toHaveProperty('arrived');
    expect(mocks.findOutsourcedRoutingArrivalByItemId).toHaveBeenCalledTimes(3);
    expect(mocks.findOutsourcedRoutingArrivalByItemId).toHaveBeenLastCalledWith([expect.objectContaining({ itemId: 'row:item-a', productNo: '1' })]);
  });

  it.each([
    ['arrived', 'ordered', '2026-11-05T00:00:00Z', true, 'arrived'],
    ['excluded', 'received', null, false, 'excluded'],
    [null, 'ordered', '2026-11-05T00:00:00Z', true, null],
    [null, 'unordered', null, false, null],
    [null, 'ordered', null, false, null],
    [null, 'received', null, true, null],
    [null, 'partial', null, true, null],
    [null, null, null, true, null],
    ['excluded', 'ordered', '2026-11-06T00:00:01Z', true, null],
    ['excluded', 'ordered', '2026-11-05T23:59:59Z', false, 'excluded'],
    ['excluded', 'ordered', '2026-11-06T00:00:00Z', false, 'excluded']
  ] as const)('resolves first-process priority state=%s material=%s placement=%s', async (state, status, placedAt, arrived, effective) => {
    vi.mocked(enrichRowsWithProcessArrival).mockImplementationOnce(async (rows) => rows.map((row) => ({ ...row, arrived: true, isFirstProcess: true })));
    mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany.mockResolvedValue(state ? [
      { itemKey: 'row:item-a', state, recordedAt: new Date('2026-11-06T00:00:00Z') }
    ] : []);
    mocks.findMaterialArrivalStatusByPart.mockResolvedValue(new Map(status ? [['ORDER-A\tPART-A', { status, basis: 'material' }]] : []));
    if (placedAt) mocks.prisma.orderPlacementBranchState.findMany.mockResolvedValue([
      { manufacturingOrderBarcodeRaw: '1', shelfCodeRaw: 'A', updatedAt: new Date(placedAt) }
    ]);
    const result = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'resource' });
    expect(result.items[0]).toMatchObject({ isFirstProcess: true, firstProcessState: effective, arrived });
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.upsert).not.toHaveBeenCalled();
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.deleteMany).not.toHaveBeenCalled();
    const projection = mocks.projectGrindingPlanningBoard.mock.results[0]?.value.items[0];
    expect(projection).not.toHaveProperty('isFirstProcess');
    expect(projection).not.toHaveProperty('firstProcessState');
  });

  it.each([
    [null, 'unordered', '2026-11-05T00:00:00Z', true, null],
    [null, 'ordered', null, false, null],
    ['excluded', 'unordered', '2026-11-06T00:00:01Z', true, null],
    ['excluded', 'unordered', '2026-11-05T23:59:59Z', false, 'excluded']
  ] as const)('treats a phone verify match as arrived state=%s material=%s verifiedAt=%s', async (state, status, verifiedAt, arrived, effective) => {
    vi.mocked(enrichRowsWithProcessArrival).mockImplementationOnce(async (rows) => rows.map((row) => ({ ...row, arrived: true, isFirstProcess: true })));
    mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany.mockResolvedValue(state ? [
      { itemKey: 'row:item-a', state, recordedAt: new Date('2026-11-06T00:00:00Z') }
    ] : []);
    mocks.findMaterialArrivalStatusByPart.mockResolvedValue(new Map([['ORDER-A\tPART-A', { status, basis: 'material' }]]));
    mocks.prisma.mobileSlipVerifyRecord.groupBy.mockResolvedValue(verifiedAt ? [
      { transferOrderBarcodeRaw: '1', _max: { verifiedAt: new Date(verifiedAt) } }
    ] : []);
    const result = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'resource' });
    expect(result.items[0]).toMatchObject({ isFirstProcess: true, firstProcessState: effective, arrived });
    expect(mocks.prisma.mobileSlipVerifyRecord.groupBy).toHaveBeenCalledWith({
      by: ['transferOrderBarcodeRaw'],
      where: { outcome: 'match', transferOrderBarcodeRaw: { in: ['1'] } },
      _max: { verifiedAt: true }
    });
  });

  it.each([true, false])('uses first-process state only on first processes and ignores manual arrival there (%s)', async (isFirstProcess) => {
    vi.mocked(enrichRowsWithProcessArrival).mockImplementationOnce(async (rows) => rows.map((row) => ({ ...row, arrived: false, isFirstProcess })));
    mocks.prisma.productionScheduleGrindingPlanningBoardArrival.findMany.mockResolvedValue([{ itemKey: 'row:item-a', arrivalDate: new Date('2026-11-06T00:00:00.000Z') }]);
    mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany.mockResolvedValue([
      { itemKey: 'row:item-a', state: 'excluded', recordedAt: new Date('2026-11-06T00:00:00Z') }
    ]);
    const result = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'resource' });
    expect(result.items[0]).toMatchObject({ isFirstProcess, firstProcessState: isFirstProcess ? 'excluded' : null, arrived: !isFirstProcess });
  });

  it('reads first-process state by parent key for split pieces', async () => {
    const projection = mocks.projectGrindingPlanningBoard();
    mocks.projectGrindingPlanningBoard.mockReturnValue({ ...projection,
      items: [{ ...projection.items[0], itemId: 'piece:a', parentItemId: 'row:item-a' }] });
    vi.mocked(enrichRowsWithProcessArrival).mockImplementationOnce(async (rows) => rows.map((row) => ({ ...row, arrived: true, isFirstProcess: true })));
    mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany.mockResolvedValue([
      { itemKey: 'row:item-a', state: 'excluded', recordedAt: new Date('2026-11-06T00:00:00Z') }
    ]);
    const result = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'resource' });
    expect(result.items[0]).toMatchObject({ itemId: 'piece:a', arrived: false, firstProcessState: 'excluded' });
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ itemKey: { in: ['piece:a', 'row:item-a'] } })
    }));
  });

  it('uses the newer first-process record between a piece and its parent', async () => {
    const projection = mocks.projectGrindingPlanningBoard();
    mocks.projectGrindingPlanningBoard.mockReturnValue({ ...projection,
      items: [{ ...projection.items[0], itemId: 'piece:a', parentItemId: 'row:item-a' }] });
    vi.mocked(enrichRowsWithProcessArrival).mockImplementation(async (rows) => rows.map((row) => ({ ...row, arrived: true, isFirstProcess: true })));
    const findMany = mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany;
    const own = { itemKey: 'piece:a', state: 'excluded', recordedAt: new Date('2026-11-06T00:00:00Z') };
    findMany.mockResolvedValue([own, { itemKey: 'row:item-a', state: 'arrived', recordedAt: new Date('2026-11-07T00:00:00Z') }]);
    expect((await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'resource' })).items[0])
      .toMatchObject({ arrived: true, firstProcessState: 'arrived' });
    findMany.mockResolvedValue([own, { itemKey: 'row:item-a', state: 'arrived', recordedAt: new Date('2026-11-05T00:00:00Z') }]);
    expect((await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'resource' })).items[0])
      .toMatchObject({ arrived: false, firstProcessState: 'excluded' });
  });

  it('uses the latest date across the two keys and keeps arrivals on separate pieces', async () => {
    const projection = mocks.projectGrindingPlanningBoard();
    const parentItemId = 'row:item-a';
    const items = ['piece:a', 'pieceops:b:2'].map((itemId) => ({ ...projection.items[0], itemId, parentItemId }));
    mocks.projectGrindingPlanningBoard.mockReturnValue({ ...projection, allItems: items, items });
    const arrivals = mocks.prisma.productionScheduleGrindingPlanningBoardArrival;
    const record = (itemKey: string, date: string) => ({ itemKey, arrivalDate: new Date(date) });
    const own = record(items[0]!.itemId, '2026-11-06');
    arrivals.findMany.mockResolvedValue([own]);
    const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'resource' as const };
    const dates = async () => {
      vi.mocked(enrichRowsWithProcessArrival).mockImplementationOnce(async (rows) => rows.map((row) => ({ ...row, arrived: false })));
      return (await getGrindingPlanningBoard(params)).items.map(({ arrived, manualArrivalDate }) => [arrived, manualArrivalDate]);
    };
    expect(await dates()).toEqual([[true, '2026-11-06'], [false, null]]);
    expect(arrivals.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ itemKey: { in: ['piece:a', parentItemId, 'pieceops:b:2'] } })
    }));
    arrivals.findMany.mockResolvedValue([own, record(parentItemId, '2026-11-05')]);
    expect(await dates()).toEqual([[true, '2026-11-06'], [true, '2026-11-05']]);
    arrivals.findMany.mockResolvedValue([own, record(parentItemId, '2026-11-07')]);
    expect(await dates()).toEqual([[true, '2026-11-07'], [true, '2026-11-07']]);
  });

  it('keeps a newer first-process piece record over the parent record', async () => {
    const projection = mocks.projectGrindingPlanningBoard();
    const parentItemId = 'row:item-a';
    const items = ['piece:a', 'piece:b'].map((itemId) => ({ ...projection.items[0], itemId, parentItemId }));
    mocks.projectGrindingPlanningBoard.mockReturnValue({ ...projection, items });
    vi.mocked(enrichRowsWithProcessArrival).mockImplementationOnce(async (rows) =>
      rows.map((row) => ({ ...row, arrived: false, isFirstProcess: true })));
    mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany.mockResolvedValue([
      { itemKey: parentItemId, state: 'arrived', recordedAt: new Date('2026-11-07') },
      { itemKey: 'piece:a', state: 'excluded', recordedAt: new Date('2026-11-08') }
    ]);
    const result = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'resource' });
    expect(result.items.map(({ arrived, firstProcessState }) => [arrived, firstProcessState]))
      .toEqual([[false, 'excluded'], [true, 'arrived']]);

    vi.mocked(enrichRowsWithProcessArrival).mockImplementationOnce(async (rows) =>
      rows.map((row) => ({ ...row, arrived: false, isFirstProcess: true })));
    mocks.findMaterialArrivalStatusByPart.mockResolvedValue(new Map([['ORDER-A\tPART-A', { status: 'ordered', basis: 'material' }]]));
    // The parent and the cancelled piece no longer have a record. The sibling keeps the copied state.
    mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany.mockResolvedValue([
      { itemKey: 'piece:b', state: 'arrived', recordedAt: new Date('2026-11-07') }
    ]);
    const afterCancel = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'resource' });
    expect(afterCancel.items.map(({ arrived, firstProcessState }) => [arrived, firstProcessState]))
      .toEqual([[false, null], [true, 'arrived']]);
  });

  it.each(['arrived', 'excluded'] as const)('retains first-process %s across midnight and warm snapshot reads', async (state) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.mocked(enrichRowsWithProcessArrival).mockImplementation(async (rows) => rows.map((row) => ({ ...row, arrived: true, isFirstProcess: true })));
      mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany.mockResolvedValue([
        { itemKey: 'row:item-a', state, recordedAt: new Date('2026-11-05T00:00:00Z') }
      ]);
      const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'resource' as const };
      vi.setSystemTime(new Date('2026-11-06T14:59:45Z'));
      const first = await getGrindingPlanningBoard(params);
      vi.setSystemTime(new Date('2026-11-06T15:00:15Z'));
      const next = await getGrindingPlanningBoard({ ...params, snapshotId: first.snapshotId });
      for (const result of [first, next]) expect(result.items[0]).toMatchObject({ firstProcessState: state, arrived: state === 'arrived' });
      const query = mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany.mock.calls[0][0];
      expect(query.where).toEqual({ csvDashboardId: expect.any(String), siteKey: 'site-a', itemKey: { in: ['row:item-a'] } });
    } finally {
      vi.useRealTimers();
      vi.mocked(enrichRowsWithProcessArrival).mockImplementation(async (rows) => rows.map((row) => ({ ...row, arrived: true })));
    }
  });

  it('adds current process arrival to responses without mutating the saved projection', async () => {
    vi.mocked(enrichRowsWithProcessArrival).mockImplementationOnce(async (rows) => rows.map((row) => ({ ...row, arrived: false })));
    const result = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'resource' });
    expect(result.items[0]?.arrived).toBe(false);
    expect(enrichRowsWithProcessArrival).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ id: 'row:item-a', sourceRowId: 'source-row-1' })]),
      expect.objectContaining({ siteKey: 'site-a', placedProductNos: new Set() }));
    expect(mocks.projectGrindingPlanningBoard.mock.results[0]?.value.items[0]).not.toHaveProperty('arrived');
  });

  it.each(['scaw', undefined] as const)('matches GET and acknowledged revisions using dueSource=%s', async (dueSource) => {
    const actual = await vi.importActual<typeof import('../grinding-planning-board-projection.js')>('../grinding-planning-board-projection.js');
    mocks.projectGrindingPlanningBoard.mockImplementation(actual.projectGrindingPlanningBoard);
    const [detail] = await mocks.prisma.csvDashboardRow.findMany();
    const dueDetail = { ...detail, rowNotes: [], excelDueDate: new Date('2026-09-10'),
      orderSupplements: [{ plannedQuantity: 1, plannedEndDate: new Date('2026-09-20') }] };
    mocks.prisma.csvDashboardRow.findMany.mockResolvedValue([dueDetail]);
    vi.spyOn(planningSource, 'readPlanningSource').mockResolvedValueOnce({ baseWhere: { strings: ['TRUE'], values: [] } as never,
      generationToken: 'generation', rows: [mocks.sourceRow], details: new Map([[mocks.sourceRow.id, dueDetail]]), progressRows: [] });
    const snapshotStore = createStore();
    const board = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'grinding', view: 'resource', dueSource, includeLoad: false, snapshotStore });
    const item = board.items[0]!;
    expect(item.originalDueDate).toBe(dueSource === 'scaw' ? '2026-09-20' : '2026-09-10');
    mocks.prisma.$transaction.mockImplementation(async (callback) => callback(mocks.prisma));
    mocks.prisma.productionScheduleGrindingPlanningBoardOverride.upsert.mockImplementation(async ({ create }) => ({ ...create, version: 1 }));
    await expect(updateGrindingPlanningBoardPins({ siteKey: 'site-a', sourceRevision: board.sourceRevision,
      dueSource: dueSource === 'scaw' ? undefined : 'scaw', items: [{ itemId: item.itemId, itemRevision: item.itemRevision }], pinned: true
    })).rejects.toMatchObject({ statusCode: 409, code: 'STALE_PLANNING_BOARD_ITEM' });
    const result = await updateGrindingPlanningBoardPins({ siteKey: 'site-a', sourceRevision: board.sourceRevision, dueSource,
      items: [{ itemId: item.itemId, itemRevision: item.itemRevision }], pinned: true });
    const saved = result.items[0]!;
    expect(saved).toMatchObject({ originalDueDate: item.originalDueDate, effectiveDueDate: item.effectiveDueDate, orderPinned: true });
    expect(saved.itemRevision).not.toBe(item.itemRevision);
    const projected = actual.projectGrindingPlanningBoard({ rows: [mocks.sourceRow], details: new Map([[mocks.sourceRow.id,
      dueDetail]]),
      overrides: new Map([[item.itemId, { ...mocks.prisma.productionScheduleGrindingPlanningBoardOverride.upsert.mock.calls[0]![0].create, version: 1 }]]),
      ranks: { rows: new Map() }, seibanOrder: ['ORDER-A'], category: 'grinding', dueSource });
    expect(saved.itemRevision).toBe(projected.items[0]!.itemRevision);
  });

  it('matches the board read for a moved unit piece with setup, arrival and mount details', async () => {
    const actual = await vi.importActual<typeof import('../grinding-planning-board-projection.js')>('../grinding-planning-board-projection.js');
    const { readMovedLaneItems } = await import('../grinding-planning-board/read.js');
    const { getOrCreateState } = await import('../grinding-planning-board/state.js');
    const { getGrindingPlanningBoardResourceMinutes } = await import('../grinding-planning-board-resource-minutes.service.js');
    const { prisma } = await import('../../../lib/prisma.js');
    const { sessakuPieceKeyFromRow, encodeSessakuPieceKey } = await import('../sessaku-pieces/piece-key.js');
    mocks.projectGrindingPlanningBoard.mockImplementation(actual.projectGrindingPlanningBoard);
    mocks.isProductionScheduleGrindingResourceCd.mockReturnValue(false);
    mocks.isProductionScheduleCuttingResourceCd.mockReturnValue(true);
    const row = mocks.sourceRow;
    const key = sessakuPieceKeyFromRow(row.rowData);
    const [detail] = await mocks.prisma.csvDashboardRow.findMany();
    const pieceSets = new Map([[encodeSessakuPieceKey(key), { ...key, version: 1, quantityWarning: null,
      pieces: [{ id: 'p', position: 1, quantity: 1, isCompleted: false, opSplits: [] }] }]]) as Awaited<ReturnType<typeof planningSource.readPlanningSource>>['pieceSets'];
    const source = vi.spyOn(planningSource, 'readPlanningSource').mockResolvedValue({ baseWhere: {} as never,
      generationToken: 'test', rows: [row], details: new Map([[row.id, detail]]), pieceSets, progressRows: [] });
    mocks.prisma.productionScheduleSessakuPieceSet.findMany.mockResolvedValue([...pieceSets!.values()]);
    const override = { itemKey: 'piece:p', overrideResourceCd: '581', version: 3, alternateRank: 1 };
    mocks.prisma.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([override]);
    mocks.prisma.productionScheduleGrindingPlanningBoardResourceCapacity.findMany.mockResolvedValue([{ resourceCd: '581', unitSplitEnabled: true }]);
    mocks.prisma.productionScheduleGrindingPlanningBoardResourceMinutesSource.findMany.mockResolvedValue([{ resourceCd: '581' }]);
    mocks.prisma.productionScheduleGrindingPlanningBoardResourcePartMinutes.findMany.mockResolvedValue([
      { resourceCd: '581', fhincd: 'PART-A', perUnitMinutes: 37, setupMinutes: 7, ops: [] }]);
    mocks.prisma.productionScheduleGrindingPlanningBoardMount.findMany.mockResolvedValue([
      { sourceRowId: row.id, itemKey: 'piece:p', resourceCd: '581', siteKey: 'site-a', palletNo: 4 }]);
    try {
      const board = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'cutting', view: 'resource',
        includeLoad: false, includePieces: true, snapshotStore: createStore() });
      expect(board.items[0]).toMatchObject({ unitRequiredMinutes: 37, setupMinutes: 7, mountedPalletNo: 4, arrived: true, version: 3 });
      const saved = { state: await getOrCreateState('site-a', prisma), policy: await mocks.getResourceCategoryPolicy(),
        sendaiResourceCds: new Set<string>(), resourceMinutes: await getGrindingPlanningBoardResourceMinutes({ siteKey: 'site-a' }),
        overrides: new Map([[override.itemKey, override]]), ranks: { rows: new Map() } };
      const items = await readMovedLaneItems(prisma, 'site-a', 'cutting', saved as Parameters<typeof readMovedLaneItems>[3], '581', board.items);
      expect(items).toEqual(board.items);
    } finally {
      source.mockRestore();
      mocks.prisma.productionScheduleGrindingPlanningBoardMount.findMany.mockResolvedValue([]);
    }
  });

  it('returns the pallet and counting start with the mount on a cutting board', async () => {
    const projected = mocks.projectGrindingPlanningBoard();
    const countingStartedAt = new Date('2026-10-14T01:00:00Z');
    mocks.projectGrindingPlanningBoard.mockImplementation(() => structuredClone(projected));
    mocks.prisma.productionScheduleGrindingPlanningBoardMount.findMany.mockResolvedValue([
      { sourceRowId: mocks.sourceRow.id, itemKey: 'row:item-a', siteKey: 'site-a', resourceCd: '305', palletNo: 12, countingStartedAt }]);
    try {
      const result = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'cutting', view: 'resource' });
      expect(result.items[0]).toMatchObject({ mountedResourceCd: '305', mountedPalletNo: 12, countingStartedAt: countingStartedAt.toISOString() });
    } finally {
      mocks.prisma.productionScheduleGrindingPlanningBoardMount.findMany.mockResolvedValue([]);
    }
  });

  it.each([
    { name: 'an active record after the mount was deleted', expected: true },
    { name: 'no active record', active: false },
    { name: 'an unrelated source row with the same item key', sourceRowId: 'unrelated' },
    { name: 'an unrelated item on the same source row', itemKey: 'row:other' },
    { name: 'an incomplete item', isCompleted: false },
    { name: 'the grinding board', category: 'grinding' as const }
  ])('projects completion blink for $name', async ({ active = true, expected, sourceRowId, itemKey, isCompleted = true, category = 'cutting' }) => {
    const projected = mocks.projectGrindingPlanningBoard();
    const item = { ...projected.items[0]!, isCompleted };
    mocks.projectGrindingPlanningBoard.mockReturnValueOnce({ ...projected, items: [item] });
    const [detail] = await mocks.prisma.csvDashboardRow.findMany();
    vi.spyOn(planningSource, 'readPlanningSource').mockResolvedValueOnce({ baseWhere: { strings: ['TRUE'], values: [] } as never,
      generationToken: 'generation', rows: [mocks.sourceRow], details: new Map([[mocks.sourceRow.id, detail]]), progressRows: [] });
    const createdAt = new Date('2026-12-03T00:05:01.123Z');
    const readBlinks = vi.fn().mockResolvedValue(active ? [{ sourceRowId: sourceRowId ?? item.sourceRowId, itemKey: itemKey ?? item.itemId, createdAt }] : []);
    const raw = mocks.prisma.$queryRaw.getMockImplementation()!;
    mocks.prisma.$queryRaw.mockImplementation((sql, ...values) => Array.isArray(sql) && sql.join(' ').includes('SELECT b."sourceRowId", b."itemKey"')
      ? readBlinks(sql.join(' '), ...values) : raw(sql, ...values));
    const result = await getGrindingPlanningBoard({ siteKey: 'site-a', category, view: 'resource',
      includeLoad: false, snapshotStore: createStore() });
    expect(result.items[0]).toMatchObject({ itemId: item.itemId, isCompleted });
    expect(result.items[0]!.completionBlinking).toBe(expected);
    expect(result.items[0]!.completionBlinkCreatedAt).toBe(expected ? createdAt.toISOString() : undefined);
    expect(result.items[0]!.mountedResourceCd).toBeFalsy();
    if (category === 'cutting' && isCompleted) {
      expect(readBlinks).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining('b."dismissedAt" IS NULL AND (b."sourceRowId", b."itemKey") IN'),
        JSON.stringify([{ sourceRowId: item.sourceRowId, itemKey: item.itemId }])
      );
    } else {
      expect(readBlinks).not.toHaveBeenCalled();
    }
  });

  it('adds registered seibans with active blinks to a cutting completion read', async () => {
    mockProcesses(['VISIBLE', 'MOUNTED', 'UNRELATED']);
    const raw = mocks.prisma.$queryRaw.getMockImplementation()!;
    const readBlinkSeibans = vi.fn().mockResolvedValue([{ fseiban: 'MOUNTED' }, { fseiban: 'UNREGISTERED' }]);
    mocks.prisma.$queryRaw.mockImplementation((sql, ...values) => Array.isArray(sql) && sql.join(' ').includes('SELECT DISTINCT BTRIM(r."rowData"->>\'FSEIBAN\'')
      ? readBlinkSeibans(sql.join(' ')) : raw(sql, ...values));
    const source = vi.spyOn(planningSource, 'readPlanningSource').mockResolvedValue({
      baseWhere: { strings: ['TRUE'], values: [] } as never, generationToken: 'generation', rows: [], details: new Map(), progressRows: []
    });
    const params = { siteKey: 'site-a', category: 'cutting' as const, view: 'resource' as const,
      completionFilter: 'complete' as const, includeLoad: false, includeMountedSeibans: true };
    try {
      mocks.prisma.productionScheduleResourceMaster.findMany.mockClear();
      const withVisible = await getGrindingPlanningBoard({ ...params, fseibans: ['VISIBLE'] });
      expect(mocks.prisma.productionScheduleResourceMaster.findMany).toHaveBeenCalledTimes(1);
      expect(withVisible.seibanOrder).toEqual(['VISIBLE', 'MOUNTED']);
      const mountedOnly = await getGrindingPlanningBoard(params);
      expect(mountedOnly.seibanOrder).toEqual(['MOUNTED']);
      expect(source).toHaveBeenLastCalledWith(expect.objectContaining({
        fseibans: ['VISIBLE', 'MOUNTED', 'UNRELATED'], registeredFseibans: ['VISIBLE', 'MOUNTED', 'UNRELATED']
      }));
      expect(readBlinkSeibans).toHaveBeenLastCalledWith(expect.stringMatching(/FROM "ProductionScheduleGrindingPlanningBoardCompletionBlink"[\s\S]+b\."dismissedAt" IS NULL/));
    } finally { source.mockRestore(); }
  });

  it.each([
    ['manual', '2026-12-01T01:02:00.000Z'],
    ['import', '2026-12-02T03:04:00.000Z'],
    ['missing', null]
  ] as const)('returns the %s row completion timestamp', async (source, expected) => {
    const actual = await vi.importActual<typeof import('../grinding-planning-board-projection.js')>('../grinding-planning-board-projection.js');
    mocks.projectGrindingPlanningBoard.mockImplementation(actual.projectGrindingPlanningBoard);
    const [detail] = await mocks.prisma.csvDashboardRow.findMany();
    const rowDetail = { ...detail,
      productionScheduleProgress: { isCompleted: true, updatedAt: new Date(source === 'missing' ? 0 : '2026-12-01T01:02:00Z') },
      productionScheduleExternalCompletion: { isExternallyCompleted: source === 'import', updatedAt: new Date('2026-12-02T03:04:00Z') }
    };
    vi.spyOn(planningSource, 'readPlanningSource').mockResolvedValueOnce({ baseWhere: { strings: ['TRUE'], values: [] } as never,
      generationToken: 'generation', rows: [mocks.sourceRow], details: new Map([[mocks.sourceRow.id, rowDetail]]), progressRows: [] });
    const result = await getGrindingPlanningBoard({
      siteKey: 'site-a', category: 'grinding', view: 'resource', completionFilter: 'complete', includeLoad: false
    });
    expect(result.items[0]).toMatchObject({ isCompleted: true, completedAt: expected });
  });

  it('uses the piece timestamp or the last operation in each completed range', async () => {
    const projected = mocks.projectGrindingPlanningBoard();
    const piece = { ...projected.items[0], kind: 'piece', itemId: 'piece:single', pieceId: 'single', isCompleted: true, completionSource: 'manual' };
    const makeRange = (fromOpNo: number, toOpNo: number, opNos: number[]) => ({
      ...piece, itemId: `pieceops:split:${fromOpNo}`, pieceId: 'split', completionSource: null, opRange: { fromOpNo, toOpNo },
      ops: opNos.map(opNo => ({ opNo, minutes: 1 })), isCompleted: fromOpNo === 1, completedOpNos: [1, 2]
    });
    const first = makeRange(1, 2, [1, 2]);
    const second = makeRange(3, 3, [3]);
    const [detail] = await mocks.prisma.csvDashboardRow.findMany();
    const time = (day: number) => new Date(Date.UTC(2026, 11, day));
    const { sessakuPieceKeyFromRow } = await import('../sessaku-pieces/piece-key.js');
    mocks.prisma.productionScheduleSessakuPieceSet.findMany.mockResolvedValue([{ ...sessakuPieceKeyFromRow(mocks.sourceRow.rowData), pieces: [
      { id: 'single', completedAt: time(1), opSplits: [] }, { id: 'split', completedAt: null, opSplits: [] }
    ] }]);
    vi.spyOn(planningSource, 'readPlanningSource').mockResolvedValueOnce({ baseWhere: { strings: ['TRUE'], values: [] } as never,
      generationToken: 'generation', rows: [mocks.sourceRow], details: new Map([[mocks.sourceRow.id, detail]]), progressRows: [] });
    mocks.projectGrindingPlanningBoard.mockReturnValue({ ...projected, items: [piece, first, second] });
    mocks.prisma.productionScheduleSessakuPieceOpCompletion.findMany.mockResolvedValueOnce([
      { pieceId: 'split', opNo: 2, completedAt: time(2) },
      { pieceId: 'split', opNo: 1, completedAt: time(3) }
    ]);
    const result = await getGrindingPlanningBoard({
      siteKey: 'site-a', category: 'cutting', view: 'resource', includePieces: true, includeLoad: false
    });
    expect(result.items.map(item => [item.itemId, item.completedAt])).toEqual([
      [piece.itemId, time(1).toISOString()], [first.itemId, time(3).toISOString()], [second.itemId, undefined]
    ]);
  });

  it('keeps Mishima unchanged with mixed rows and separates Sendai lanes, loads and snapshots', async () => {
    const projection = await vi.importActual<typeof import('../grinding-planning-board-projection.js')>('../grinding-planning-board-projection.js');
    const policy = await vi.importActual<typeof import('../policies/resource-category-policy.service.js')>('../policies/resource-category-policy.service.js');
    mocks.projectGrindingPlanningBoard.mockImplementation(projection.projectGrindingPlanningBoard);
    mocks.getResourceCategoryPolicy.mockResolvedValue({ grindingResourceCds: [...policy.GRINDING_RESOURCE_CDS], cuttingExcludedResourceCds: [] });
    mocks.isProductionScheduleGrindingResourceCd.mockImplementation(policy.isProductionScheduleGrindingResourceCd);
    mocks.isProductionScheduleCuttingResourceCd.mockImplementation(policy.isProductionScheduleCuttingResourceCd);
    const master = [
      { resourceCd: '305', resourceGroupCd: null }, { resourceCd: '021', resourceGroupCd: 'M-1' },
      { resourceCd: 'BKPL', resourceGroupCd: ' s-1 ' }, { resourceCd: 'A5M', resourceGroupCd: 'S-2' }
    ];
    mocks.prisma.productionScheduleResourceMaster.findMany.mockResolvedValue(master);
    const rows = master.map(({ resourceCd }) => ({ ...mocks.sourceRow, id: 'plant-' + resourceCd,
      rowData: { ...mocks.sourceRow.rowData, FSIGENCD: resourceCd, FSIGENSHOYORYO: '30' } }));
    let input = rows.slice(0, 2);
    const [detail] = await mocks.prisma.csvDashboardRow.findMany();
    const source = vi.spyOn(planningSource, 'readPlanningSource').mockImplementation(async () => ({
      baseWhere: {} as never, generationToken: 'plants', rows: input, details: new Map(input.map(row => [row.id, detail])), progressRows: []
    }));
    const raw = mocks.prisma.$queryRaw.getMockImplementation()!;
    mocks.prisma.$queryRaw.mockImplementation(async (sql, ...values) => mockPlanningSourceQuery(sql, input) ?? (JSON.stringify(sql).includes('effectiveItems')
      ? input.map(({ rowData }) => ({ originalResourceCd: rowData.FSIGENCD, effectiveResourceCd: rowData.FSIGENCD,
        itemCount: 1n, unknownItemCount: 0n, requiredMinutesSum: 30 })) : raw(sql, ...values)));
    const snapshotStore = createStore();
    const params = { siteKey: 'site-a', category: 'all' as const, view: 'resource' as const, snapshotStore };
    try {
      const baseline = await getGrindingPlanningBoard(params);
      expect(baseline.resources).toEqual(['021', '305']);
      expect(baseline.items).toHaveLength(2);
      expect(baseline.load.map(row => row.resourceCd)).toEqual(['021', '305']);
      input = rows;
      mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockResolvedValue('mixed');
      const legacy = await getGrindingPlanningBoard(params);
      const mishima = await getGrindingPlanningBoard({ ...params, plant: 'mishima' });
      for (const board of [legacy, mishima]) {
        expect(board.resources).toEqual(baseline.resources);
        expect(board.items).toEqual(baseline.items);
        expect(board.load).toEqual(baseline.load);
      }
      expect(source).toHaveBeenCalledTimes(2);
      const sendai = await getGrindingPlanningBoard({ ...params, plant: 'sendai' });
      expect(sendai.resources).toEqual(['A5M', 'BKPL']);
      expect(sendai.siteKey).toBe(mishima.siteKey);
      expect(sendai.registeredFseibans).toEqual(mishima.registeredFseibans);
      const fingerprint = (id: string) => snapshotStore.get(id)!.filterFingerprint;
      expect(fingerprint(legacy.snapshotId)).toBe(fingerprint(mishima.snapshotId));
      expect(fingerprint(sendai.snapshotId)).not.toBe(fingerprint(mishima.snapshotId));
      expect(reusablePlanningPayloads.get(snapshotStore)?.get(fingerprint(sendai.snapshotId))?.request.plant).toBe('sendai');
      await expect(getGrindingPlanningBoard({ ...params, snapshotId: sendai.snapshotId, cursor: 1 })).rejects.toMatchObject({ statusCode: 409 });
      for (const [category, cd] of [['grinding', 'BKPL'], ['cutting', 'A5M']] as const) {
        const query = { ...params, plant: 'sendai' as const, category };
        const board = await getGrindingPlanningBoard(query);
        expect(board.resources).toEqual([cd]);
        expect(board.items.map(item => item.effectiveResourceCd)).toEqual([cd]);
        expect(board.load.map(row => row.resourceCd)).toEqual([cd]);
        expect((await getGrindingPlanningBoardLoad(query)).load).toEqual(board.load);
      }
    } finally { source.mockRestore(); }
  });

  it('keeps the combined list but filters all bars by registration and checks on each machine', async () => {
    const actual = await vi.importActual<typeof import('../grinding-planning-board-projection.js')>('../grinding-planning-board-projection.js');
    mocks.projectGrindingPlanningBoard.mockImplementation(actual.projectGrindingPlanningBoard);
    mocks.isProductionScheduleGrindingResourceCd.mockImplementation((cd: string) => cd === '305');
    mocks.isProductionScheduleCuttingResourceCd.mockImplementation((cd: string) => cd === '100');
    mocks.prisma.productionScheduleGrindingPlanningBoardProcessState.findMany.mockResolvedValue([
      { process: 'grinding', seibanOrder: ['A', 'C'], uncheckedFseibans: ['A'] },
      { process: 'cutting', seibanOrder: ['A', 'B'], uncheckedFseibans: [] }
    ]);
    const rows = ['305', '100'].flatMap(FSIGENCD => ['A', 'B', 'C'].map(FSEIBAN => ({
      ...mocks.sourceRow, id: FSIGENCD + FSEIBAN, rowData: { ...mocks.sourceRow.rowData, FSIGENCD, FSEIBAN }
    })));
    const [detail] = await mocks.prisma.csvDashboardRow.findMany();
    vi.spyOn(planningSource, 'readPlanningSource').mockResolvedValueOnce({
      baseWhere: {} as never, generationToken: 'all', rows, details: new Map(rows.map(row => [row.id, detail])), progressRows: []
    });
    const result = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'all', view: 'resource', includeLoad: false, snapshotStore: createStore() });
    expect(result.registeredFseibans).toEqual(['A', 'C', 'B']);
    expect(result.uncheckedFseibans).toEqual([]);
    expect(result.items.map(item => item.sourceRowId)).toEqual(['100A', '100B', '305C']);
  });

  it('projects both categories, excludes invalid resources, and retains policy maps in snapshots', async () => {
    const actual = await vi.importActual<typeof import('../grinding-planning-board-projection.js')>('../grinding-planning-board-projection.js');
    mocks.projectGrindingPlanningBoard.mockImplementation(actual.projectGrindingPlanningBoard);
    mocks.isProductionScheduleGrindingResourceCd.mockImplementation((cd: string) => cd === '305' || cd === '581');
    mocks.isProductionScheduleCuttingResourceCd.mockImplementation((cd: string) => cd === '100');
    const rows = ['305', '100', '10', null].map((cd, index) => ({ ...mocks.sourceRow, id: `source-${index}`,
      rowData: { ...mocks.sourceRow.rowData, FSIGENCD: cd } }));
    const details = await mocks.prisma.csvDashboardRow.findMany();
    mocks.prisma.csvDashboardRow.findMany.mockResolvedValue(rows.map((row) => ({ ...details[0], id: row.id })));
    mocks.prisma.$queryRaw.mockImplementation(async (sql: unknown) => {
      if (JSON.stringify(sql).includes('effectiveItems')) return rows.map((row) => ({
        originalResourceCd: row.rowData.FSIGENCD, effectiveResourceCd: row.rowData.FSIGENCD,
        itemCount: 1n, unknownItemCount: 0n, requiredMinutesSum: 30
      }));
      if (JSON.stringify(sql).includes('ProductionScheduleGrindingPlanningBoardOverride')) return [];
      return mockPlanningSourceQuery(sql, rows) ?? rows;
    });
    const snapshotStore = createStore();
    const params = { siteKey: 'site-a', category: 'all' as const, view: 'resource' as const, snapshotStore };
    const result = await getGrindingPlanningBoard(params);
    expect(result.items.map((item) => item.originalResourceCd).sort()).toEqual(['100', '305']);
    expect(result.resources).toEqual(['305', '581']);
    expect(result.resourceCategories).toEqual({ '305': 'grinding', '581': 'grinding', '100': 'cutting' });
    expect(result.load.map((entry) => entry.resourceCd).sort()).toEqual(['100', '305']);
    const cached = snapshotStore.get(result.snapshotId)!;
    delete (cached.payload as { resourceCategories?: unknown }).resourceCategories;
    const restored = await getGrindingPlanningBoard({ ...params, snapshotId: result.snapshotId });
    expect(restored.resourceCategories).toEqual(result.resourceCategories);
    const load = await getGrindingPlanningBoardLoad({ siteKey: 'site-a', category: 'all' });
    expect(load.load.map((entry) => entry.resourceCd).sort()).toEqual(['100', '305']);
  });

  it.each(['material', 'part'] as const)('keeps the status value and supplies only a substitute basis (%s)', async (basis) => {
    const projection = mocks.projectGrindingPlanningBoard.getMockImplementation()!();
    mocks.projectGrindingPlanningBoard.mockReturnValue({
      ...projection,
      items: projection.items.map((item: object) => ({ ...item, fhincd: 'PART-A' }))
    });
    mocks.findMaterialArrivalStatusByPart.mockResolvedValue(new Map([
      ['ORDER-A\tPART-A', { status: 'ordered', basis }]
    ]));
    const response = await getGrindingPlanningBoard({
      siteKey: 'site-a', category: 'grinding', view: 'seiban',
      snapshotStore: createStore()
    });
    expect(response.items[0]?.materialArrivalStatus).toBe('ordered');
    expect(response.items[0]?.materialArrivalBasis).toBe(basis === 'part' ? 'part' : undefined);
    expect(response.items[0]?.itemRevision).toBe('item-revision-a');
  });

  it.each([null, '棚A'])('attaches one shelf with its label or raw code (%s)', async (displayLabel) => {
    mocks.prisma.orderPlacementBranchState.findMany.mockResolvedValue([
      { manufacturingOrderBarcodeRaw: '1', shelfCodeRaw: 'A', updatedAt: new Date('2026-10-24T06:20:00Z') }
    ]);
    mocks.prisma.mobilePlacementShelf.findMany.mockResolvedValue([{ shelfCodeRaw: 'A', displayLabel }]);
    const response = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'all', view: 'seiban',
      snapshotStore: createStore() });
    expect(response.items[0]?.placement).toEqual({ shelves: [
      { shelfCodeRaw: 'A', label: displayLabel ?? 'A', placedAt: '2026-10-24T06:20:00.000Z' }
    ] });
  });

  it('batches only page product numbers and manufacturing orders, sorting and deduplicating shelves', async () => {
    const projection = mocks.projectGrindingPlanningBoard.getMockImplementation()!();
    const items = [' 1 ', '2', '1', '3'].map((productNo, index) => ({ ...projection.items[0], productNo, itemId: `item-${index}` }));
    mocks.projectGrindingPlanningBoard.mockReturnValue({ ...projection, items, allItems: items });
    const states = [
      { manufacturingOrderBarcodeRaw: '1', branchNo: 1, slipKind: 'manufacturing_order', shelfCodeRaw: 'A', updatedAt: new Date('2026-10-23T06:20:00Z') },
      { manufacturingOrderBarcodeRaw: '1', branchNo: 2, slipKind: 'manufacturing_order', shelfCodeRaw: 'B', updatedAt: new Date('2026-10-24T06:20:00Z') },
      { manufacturingOrderBarcodeRaw: '1', branchNo: 3, slipKind: 'manufacturing_order', shelfCodeRaw: 'A', updatedAt: new Date('2026-10-25T06:20:00Z') },
      { manufacturingOrderBarcodeRaw: '2', branchNo: 1, slipKind: 'purchase_order', shelfCodeRaw: 'C', updatedAt: new Date('2026-10-25T06:20:00Z') }
    ];
    mocks.prisma.orderPlacementBranchState.findMany.mockImplementation(async ({ where, orderBy }) => {
      expect(where).toEqual({ slipKind: 'manufacturing_order', manufacturingOrderBarcodeRaw: { in: ['1', '2'] } });
      expect(orderBy).toEqual({ updatedAt: 'desc' });
      return states.filter((state) => state.slipKind === where.slipKind && where.manufacturingOrderBarcodeRaw.in.includes(state.manufacturingOrderBarcodeRaw))
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    });
    mocks.prisma.mobilePlacementShelf.findMany.mockResolvedValue([{ shelfCodeRaw: 'A', displayLabel: '棚A' }]);
    const response = await getGrindingPlanningBoard({ siteKey: 'site-a', category: 'all', view: 'seiban', pageSize: 3,
      snapshotStore: createStore() });
    expect(response.items[0]?.placement).toEqual({ shelves: [
      { shelfCodeRaw: 'A', label: '棚A', placedAt: '2026-10-25T06:20:00.000Z' },
      { shelfCodeRaw: 'B', label: 'B', placedAt: '2026-10-24T06:20:00.000Z' }
    ] });
    expect(response.items[1]).not.toHaveProperty('placement');
    expect(response.items[2]?.placement).toEqual(response.items[0]?.placement);
    expect(mocks.prisma.orderPlacementBranchState.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.mobilePlacementShelf.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.mobilePlacementShelf.findMany).toHaveBeenCalledWith({
      where: { shelfCodeRaw: { in: ['A', 'B'] } }, select: { shelfCodeRaw: true, displayLabel: true }
    });
  });

  it('refreshes placement on snapshot and warm reads without changing revisions or cached items', async () => {
    const snapshotStore = createStore();
    const params = { siteKey: 'site-a', category: 'all' as const, view: 'seiban' as const, snapshotStore };
    const first = await getGrindingPlanningBoard(params);
    expect(first.items[0]).not.toHaveProperty('placement');
    expect(mocks.prisma.mobilePlacementShelf.findMany).not.toHaveBeenCalled();
    mocks.prisma.orderPlacementBranchState.findMany.mockResolvedValue([
      { manufacturingOrderBarcodeRaw: '1', shelfCodeRaw: 'B', updatedAt: new Date('2026-10-24T06:20:00Z') }
    ]);
    const next = await getGrindingPlanningBoard({ ...params, snapshotId: first.snapshotId });
    expect(next.items[0]?.placement?.shelves[0]?.label).toBe('B');
    expect(next.items[0]?.itemRevision).toBe(first.items[0]?.itemRevision);
    expect(next.sourceRevision).toBe(first.sourceRevision);
    expect((snapshotStore.get(first.snapshotId)?.payload as { items: object[] }).items[0]).not.toHaveProperty('placement');
    mocks.prisma.orderPlacementBranchState.findMany.mockResolvedValue([]);
    const warm = await getGrindingPlanningBoard(params);
    expect(warm.items[0]).not.toHaveProperty('placement');
    expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.orderPlacementBranchState.findMany).toHaveBeenCalledTimes(3);
  });

  it('reuses load aggregates across board-only writes on both read paths', async () => {
    const first = await getGrindingPlanningBoardLoad(request);
    mocks.prisma.productionScheduleGrindingPlanningBoardState.findUnique.mockResolvedValue({ ...mocks.state, version: 1 });
    expect(await getGrindingPlanningBoardLoad(request)).toEqual(first);
    await getGrindingPlanningBoard(request);
    const calls = mocks.prisma.$queryRaw.mock.calls.filter(([sql]) => JSON.stringify(sql).includes('effectiveItems'));
    expect(calls).toHaveLength(1);
  });

  it('accepts board-only generation changes during a load-only read', async () => {
    mocks.prisma.productionScheduleGrindingPlanningBoardState.findUnique
      .mockResolvedValueOnce(mocks.state).mockResolvedValue({ ...mocks.state, version: 1 });
    await expect(getGrindingPlanningBoardLoad({ siteKey: 'site-a', category: 'grinding' })).resolves.toHaveProperty('load');
  });

  it('omits load SQL and keeps deferred and legacy snapshots separate', async () => {
    const snapshotStore = createStore();
    const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const, snapshotStore };
    const deferred = await getGrindingPlanningBoard({ ...params, includeLoad: false });
    const loadQueries = () => mocks.prisma.$queryRaw.mock.calls.filter(([sql]) => JSON.stringify(sql).includes('effectiveItems'));
    expect(loadQueries()).toHaveLength(0);
    expect(deferred).toMatchObject({ load: [], unknownRequiredMinutesCount: 0, loadDeferred: true });
    const legacy = await getGrindingPlanningBoard(params);
    expect(legacy.load[0]).toMatchObject({ resourceCd: '305', requiredMinutes: 30 });
    expect(legacy.unknownRequiredMinutesCount).toBe(0);
    expect(legacy).not.toHaveProperty('loadDeferred');
    const again = await getGrindingPlanningBoard({ ...params, includeLoad: false });
    expect(again).toMatchObject({ load: [], unknownRequiredMinutesCount: 0, loadDeferred: true });
    const legacyAgain = await getGrindingPlanningBoard(params);
    expect(legacyAgain.load).toEqual(legacy.load);
    expect(legacyAgain.unknownRequiredMinutesCount).toBe(legacy.unknownRequiredMinutesCount);
    expect(loadQueries()).toHaveLength(1);
    expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(2);
  });

  it('reads missing-hours evidence once per board build and invalidates reusable payloads when it clears', async () => {
    const actual = await vi.importActual<typeof import('../grinding-planning-board-projection.js')>('../grinding-planning-board-projection.js');
    mocks.projectGrindingPlanningBoard.mockImplementation(actual.projectGrindingPlanningBoard);
    const baseQuery = mocks.prisma.$queryRaw.getMockImplementation()!;
    let missing = true;
    mocks.prisma.$queryRaw.mockImplementation(async (sql: unknown) => {
      const query = JSON.stringify(sql);
      if (query.includes('string_agg(')) return [{ fingerprint: 'resources', missingStandardHoursGeneration: missing ? '[1,"2026-11-14"]' : '[0,null]' }];
      if (query.includes('ProductionScheduleMissingStandardHoursProcess')) return missing ? [{
        fsezono: '1', fkojun: '710', fkoteicd: '305', sourceUpdatedAt: new Date('2026-11-10'),
        rowData: mocks.sourceRow.rowData, plannedQuantity: 2, plannedEndDate: new Date('2026-11-20')
      }] : [];
      return baseQuery(sql);
    });
    const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'resource' as const, includeLoad: false,
      snapshotStore: createStore() };
    const first = await getGrindingPlanningBoard(params);
    expect(first.items.find((item) => item.standardHoursMissing)).toMatchObject({ processOrder: '710', requiredMinutes: null, requiredMinutesKnown: false, isCompleted: false });
    await getGrindingPlanningBoard(params);
    const missingReads = () => mocks.prisma.$queryRaw.mock.calls.filter(([sql]) => JSON.stringify(sql).includes('ProductionScheduleMissingStandardHoursProcess') && !JSON.stringify(sql).includes('string_agg('));
    expect(missingReads()).toHaveLength(1);
    missing = false;
    const refreshed = await getGrindingPlanningBoard(params);
    expect(refreshed.items.some((item) => item.standardHoursMissing)).toBe(false);
    expect(missingReads()).toHaveLength(2);
    // A reader still paging the earlier list keeps that list.
    expect((await getGrindingPlanningBoard({ ...params, snapshotId: first.snapshotId, cursor: 0 })).items).toEqual(first.items);
  });

  it('returns legacy load through the separate endpoint without reading source details', async () => {
    const legacy = await getGrindingPlanningBoard({ ...request, snapshotStore: createStore() });
    mocks.prisma.$queryRaw.mockClear();
    mocks.prisma.csvDashboardRow.findMany.mockClear();
    mocks.projectGrindingPlanningBoard.mockClear();
    const load = await getGrindingPlanningBoardLoad({ siteKey: 'site-a', category: 'grinding' });
    expect(load).toEqual({ load: legacy.load, unknownRequiredMinutesCount: legacy.unknownRequiredMinutesCount });
    expect(mocks.prisma.csvDashboardRow.findMany).not.toHaveBeenCalled();
    expect(mocks.projectGrindingPlanningBoard).not.toHaveBeenCalled();
    const queries = mocks.prisma.$queryRaw.mock.calls.filter(([sql]) => !JSON.stringify(sql).includes('string_agg('));
    // includeLoad retains the full SQL path, so the first standalone read builds its own source.
    expect(queries.filter(query => JSON.stringify(query).includes('AS children'))).toHaveLength(1);
    expect(queries.some(query => JSON.stringify(query).includes('pg_current_snapshot'))).toBe(true);
    expect(queries.some(query => JSON.stringify(query).includes('ProductionSchedulePlanningSourceChange'))).toBe(true);
    expect(queries.filter((query) => JSON.stringify(query).includes('ProductionScheduleMissingStandardHoursProcess'))).toHaveLength(1);
    expect(queries.some((query) => JSON.stringify(query).includes('ProductionScheduleGrindingPlanningBoardTestBar'))).toBe(true);
  });

  it('reuses winner materialization across load requests until the leaderboard generation changes', async () => {
    const params = { siteKey: 'site-a', category: 'grinding' as const };
    const winnerQueries = () => mocks.prisma.$queryRaw.mock.calls.filter(([sql]) => JSON.stringify(sql).includes('ROW_NUMBER()') && !JSON.stringify(sql).includes('effectiveItems'));

    await getGrindingPlanningBoardLoad(params);
    await getGrindingPlanningBoardLoad(params);
    expect(winnerQueries()).toHaveLength(1);
    expect(mocks.readGrindingPlanningBoardSnapshotGenerationToken).toHaveBeenCalledTimes(3);

    mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockResolvedValue('leaderboard-generation-2');
    await getGrindingPlanningBoardLoad(params);
    expect(winnerQueries()).toHaveLength(2);
    expect(mocks.readGrindingPlanningBoardSnapshotGenerationToken).toHaveBeenCalledTimes(5);
  });

  it('shares load SQL across category, view, completion and seiban filters and refreshes after override changes', async () => {
    const query = mocks.prisma.$queryRaw.getMockImplementation()!;
    mocks.prisma.$queryRaw.mockImplementation(async (sql: unknown) => {
      if (JSON.stringify(sql).includes('AS children')) return [
        { originalResourceCd: '305', plantCode: '305', children: [[null, 1, null, true]] },
        { originalResourceCd: '581', plantCode: '581', children: [[null, 1, 30, true], [null, 1, 30, true]] }
      ];
      if (JSON.stringify(sql).includes('effectiveItems')) return [
        { originalResourceCd: '305', effectiveResourceCd: '305', itemCount: 1n, unknownItemCount: 1n, requiredMinutesSum: null },
        { originalResourceCd: '581', effectiveResourceCd: '581', itemCount: 2n, unknownItemCount: 0n, requiredMinutesSum: 60 }
      ];
      return query(sql);
    });
    mocks.isProductionScheduleGrindingResourceCd.mockImplementation((cd: string) => cd === '305');
    mocks.isProductionScheduleCuttingResourceCd.mockImplementation((cd: string) => cd === '581');
    const params = { ...request, snapshotStore: createStore() };
    const grinding = await getGrindingPlanningBoard(params);
    const cutting = await getGrindingPlanningBoardLoad({ siteKey: 'site-a', category: 'cutting' });
    expect(grinding.unknownRequiredMinutesCount).toBe(1);
    expect(cutting.load[0]).toMatchObject({ resourceCd: '581', requiredMinutes: 60 });
    await getGrindingPlanningBoard({ ...params, category: 'cutting', view: 'resource', completionFilter: 'incomplete', fseibans: ['unregistered'] });
    const loadQueries = () => mocks.prisma.$queryRaw.mock.calls.filter(([sql]) => JSON.stringify(sql).includes('effectiveItems'));
    expect(loadQueries()).toHaveLength(1);
    overrideResourceFingerprint = 'changed-override-resource';
    await getGrindingPlanningBoardLoad({ siteKey: 'site-a', category: 'grinding' });
    // Only the indexed assignments refresh on override changes.
    expect(loadQueries()).toHaveLength(1);
    expect(mocks.prisma.$queryRaw.mock.calls.filter(([sql]) => JSON.stringify(sql).includes('AS children'))).toHaveLength(1);
  });

  it('reuses a first page without a snapshot ID after one generation check', async () => {
    const snapshotStore = createStore();
    const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const, snapshotStore };
    const first = await getGrindingPlanningBoard(params);
    mocks.prisma.$queryRaw.mockClear();
    mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockClear();
    const next = await getGrindingPlanningBoard(params);
    expect(next).toEqual({ ...first, snapshotId: expect.any(String) });
    expect(next.snapshotId).not.toBe(first.snapshotId);
    expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(1);
    const queries = mocks.prisma.$queryRaw.mock.calls.filter(([sql]) => !JSON.stringify(sql).includes('string_agg('));
    expect(queries.some(query => JSON.stringify(query).includes('pg_current_snapshot'))).toBe(true);
    expect(queries.some(query => JSON.stringify(query).includes('ProductionSchedulePlanningSourceChange'))).toBe(true);
    expect(queries.some(query => JSON.stringify(query).includes('FSEZONO'))).toBe(true);
    expect(mocks.readGrindingPlanningBoardSnapshotGenerationToken).toHaveBeenCalledTimes(1);
  });

  describe('first-page background rewarm', () => {
    beforeEach(() => {
      vi.spyOn(planningSource, 'readPlanningSource');
    });
    afterEach(() => vi.mocked(planningSource.readPlanningSource).mockRestore());

    const changeGeneration = (version = 1, seibanOrder = ['ORDER-A']) => {
      overrideResourceFingerprint = `override-resources-${version}`;
      mocks.prisma.productionScheduleGrindingPlanningBoardState.findUnique.mockResolvedValue({ ...mocks.state, version });
      mockProcesses(seibanOrder);
      mocks.prisma.productionScheduleGrindingPlanningBoardOverride.aggregate.mockResolvedValue({ _count: { _all: version }, _max: { updatedAt: new Date(version) } });
    };
    const pauseMachineNames = () => {
      let release!: () => void;
      let started!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const entered = new Promise<void>((resolve) => { started = resolve; });
      mocks.resolveSeibanMachineDisplayNamesBatched.mockImplementationOnce(async () => {
        started();
        await gate;
        return { machineNames: { 'ORDER-A': 'Machine A' } };
      });
      return { entered, release };
    };

    const listOnlySite = (siteKey: string) => {
      const query = mocks.prisma.$queryRaw.getMockImplementation()!;
      mocks.prisma.$queryRaw.mockImplementation(async (sql: unknown) =>
        JSON.stringify(sql).includes('UNION') && JSON.stringify(sql).includes('ProductionScheduleGrindingPlanningBoardState')
          ? [{ siteKey }] : query(sql));
    };

    it('hits startup payload and load caches through the real readers with the UI request keys', async () => {
      vi.useFakeTimers();
      const snapshotStore = createStore();
      listOnlySite('site-a');
      const warmup = createGrindingPlanningBoardStartupWarmup({ enabled: true, delayMs: 45_000, snapshotStore });
      const create = vi.spyOn(snapshotStore, 'create');
      try {
        warmup.start();
        warmup.startRemaining();
        await vi.advanceTimersByTimeAsync(45_000);
        await warmup.stopRemaining();
        await warmup.stop();
        expect(planningSource.readPlanningSource).toHaveBeenCalledTimes(6);
        expect(mocks.prisma.$queryRaw.mock.calls.filter(([sql]) => JSON.stringify(sql).includes('AS children'))).toHaveLength(1);
        expect(create).not.toHaveBeenCalled();
        // Only the reads before the switch, grinding and cutting, fill the arrivals.
        expect(mocks.findMaterialArrivalStatusByPart).toHaveBeenCalledTimes(2);
        for (const plant of ['mishima', 'sendai'] as const) for (const category of ['grinding', 'cutting', 'all'] as const) {
          vi.mocked(planningSource.readPlanningSource).mockClear();
          mocks.projectGrindingPlanningBoard.mockClear();
          mocks.prisma.$queryRaw.mockClear();
          const response = await getGrindingPlanningBoard({
            siteKey: 'site-a', plant, category, view: 'resource', completionFilter: 'incomplete',
            includeLoad: false, includePieces: true, snapshotStore
          });
          await getGrindingPlanningBoardLoad({ siteKey: 'site-a', plant, category });
          expect(response.items).toHaveLength(plant === 'mishima' ? 1 : 0);
          expect(response.load).toEqual([]);
          expect(planningSource.readPlanningSource).not.toHaveBeenCalled();
          expect(mocks.projectGrindingPlanningBoard).not.toHaveBeenCalled();
          // The fixture rows are on a Mishima machine, so Sendai only proves the cache hit.
          if (plant === 'sendai') continue;
          const queries = mocks.prisma.$queryRaw.mock.calls.filter(([sql]) => !JSON.stringify(sql).includes('string_agg('));
          expect(queries.some(query => JSON.stringify(query).includes('AS children'))).toBe(false);
          expect(queries.some(query => JSON.stringify(query).includes('AS stamp'))).toBe(true);
          expect(queries.filter((query) => JSON.stringify(query).includes('ProductionScheduleMissingStandardHoursProcess'))).toHaveLength(1);
          expect(queries.some(query => JSON.stringify(query).includes('FSEZONO'))).toBe(true);
        }
        changeGeneration();
        await getGrindingPlanningBoardLoad({ siteKey: 'site-a', category: 'grinding' });
        expect(mocks.prisma.$queryRaw.mock.calls.some(([sql]) => JSON.stringify(sql).includes('AS children'))).toBe(false);
      } finally {
        await warmup.stopRemaining();
        await warmup.stop();
        vi.useRealTimers();
      }
    });

    it('keeps a warmed payload and announces its site when the arrivals cannot be read', async () => {
      vi.useFakeTimers();
      listOnlySite('site-a');
      mocks.findMaterialArrivalStatusByPart.mockRejectedValueOnce(new Error('connection lost'));
      const warmed = vi.fn(async () => undefined);
      setGrindingPlanningBoardWarmListener(warmed);
      const snapshotStore = createStore();
      const warmup = createGrindingPlanningBoardStartupWarmup({ enabled: true, delayMs: 45_000, snapshotStore });
      try {
        warmup.start();
        warmup.startRemaining();
        await vi.advanceTimersByTimeAsync(45_000);
        await warmup.stopRemaining();
        await warmup.stop();
        expect(warmed).toHaveBeenCalledExactlyOnceWith('site-a');
        expect(reusablePlanningPayloads.get(snapshotStore)?.size).toBe(6);
      } finally {
        setGrindingPlanningBoardWarmListener(undefined);
        vi.useRealTimers();
      }
    });

    it('stores a rebuilt payload without cursor or arrival work and reuses it on the next read', async () => {
      const snapshotStore = createStore();
      const params = { ...request, snapshotStore };
      await getGrindingPlanningBoard(params);
      changeGeneration();
      const projection = mocks.projectGrindingPlanningBoard.getMockImplementation()!();
      mocks.projectGrindingPlanningBoard.mockReturnValue({ ...projection, items: projection.items.map((item: object) => ({ ...item, itemRevision: 'rewarmed' })) });
      const create = vi.spyOn(snapshotStore, 'create');
      mocks.findMaterialArrivalStatusByPart.mockClear();
      await scheduleGrindingPlanningBoardRewarm({ ...params, delayMs: 0 });
      expect(create).not.toHaveBeenCalled();
      expect(mocks.findMaterialArrivalStatusByPart).not.toHaveBeenCalled();
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(2);
      const cached = [...reusablePlanningPayloads.get(snapshotStore)!.values()][0]!;
      expect(cached.generationToken).toBe(await readPlanningSnapshotGenerationToken(params.siteKey));
      mocks.projectGrindingPlanningBoard.mockClear();
      vi.mocked(planningSource.readPlanningSource).mockClear();
      mocks.prisma.csvDashboardRow.findMany.mockClear();
      mocks.prisma.$queryRaw.mockClear();
      const response = await getGrindingPlanningBoard(params);
      expect(response.items[0]?.itemRevision).toBe('rewarmed');
      expect(planningSource.readPlanningSource).not.toHaveBeenCalled();
      expect(mocks.projectGrindingPlanningBoard).not.toHaveBeenCalled();
      expect(mocks.prisma.csvDashboardRow.findMany).not.toHaveBeenCalled();
      const queries = mocks.prisma.$queryRaw.mock.calls.filter(([sql]) => !JSON.stringify(sql).includes('string_agg('));
      expect(queries.some(query => JSON.stringify(query).includes('FSEZONO'))).toBe(true);
      const freshStore = createStore();
      const cold = await getGrindingPlanningBoard({ ...params, snapshotStore: freshStore });
      expect(cached.payload).toEqual(freshStore.get(cold.snapshotId!)!.payload);
      expect(cached.orderedRowIds).toEqual(freshStore.get(cold.snapshotId!)!.orderedRowIds);
    });

    it.each([undefined, ['ORDER-A', 'ORDER-B', 'ORDER-B']])('recomputes selected seibans after an order write for raw filter %j', async (fseibans) => {
      const actual = await vi.importActual<typeof import('../grinding-planning-board-projection.js')>('../grinding-planning-board-projection.js');
      mocks.projectGrindingPlanningBoard.mockImplementation(actual.projectGrindingPlanningBoard);
      const rows = ['ORDER-A', 'ORDER-B', 'ORDER-C'].map((fseiban, index) => ({ ...mocks.sourceRow, id: `source-${index}`, rowData: { ...mocks.sourceRow.rowData, FSEIBAN: fseiban } }));
      const details = await mocks.prisma.csvDashboardRow.findMany();
      mocks.prisma.csvDashboardRow.findMany.mockResolvedValue(rows.map((row) => ({ ...details[0], id: row.id })));
      mocks.prisma.$queryRaw.mockImplementation(async (sql: unknown) => mockPlanningSourceQuery(sql, rows) ?? rows);
      const snapshotStore = createStore();
      const params = { ...request, snapshotStore, fseibans, includeLoad: false };
      await getGrindingPlanningBoard(params);
      changeGeneration(1, ['ORDER-B', 'ORDER-C', 'ORDER-A']);
      await scheduleGrindingPlanningBoardRewarm({ ...params, delayMs: 0 });
      const selected = fseibans ? ['ORDER-B', 'ORDER-A'] : ['ORDER-B', 'ORDER-C', 'ORDER-A'];
      const order = ['ORDER-B', 'ORDER-C', 'ORDER-A'];
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenLastCalledWith(expect.objectContaining({ selectedFseibans: new Set(order) }));
      const entries = [...reusablePlanningPayloads.get(snapshotStore)!.values()];
      expect(entries).toHaveLength(1);
      const cached = entries[0]!;
      expect(cached.request.requestedFseibans).toBeUndefined();
      expect(cached.payload.items.map((item) => item.fseiban)).toEqual(order);
      const freshStore = createStore();
      const cold = await getGrindingPlanningBoard({ ...params, snapshotStore: freshStore });
      const warm = await getGrindingPlanningBoard(params);
      expect(warm.items.map(item => item.fseiban)).toEqual(selected);
      expect(snapshotStore.get(warm.snapshotId!)!.payload).toEqual(freshStore.get(cold.snapshotId!)!.payload);
      expect(snapshotStore.get(warm.snapshotId!)!.orderedRowIds).toEqual(freshStore.get(cold.snapshotId!)!.orderedRowIds);
      expect(cached.generationToken).toBe(await readPlanningSnapshotGenerationToken(params.siteKey));
      mocks.projectGrindingPlanningBoard.mockClear();
      expect((await getGrindingPlanningBoard(params)).seibanOrder).toEqual(selected);
      expect(mocks.projectGrindingPlanningBoard).not.toHaveBeenCalled();
    });

    it('shares one projection across three filters and only refreshes changed overrides', async () => {
      const { $transaction, ...tx } = mocks.prisma;
      $transaction.mockImplementation(async callback => callback(tx));
      tx.productionScheduleGrindingPlanningBoardOverride.aggregate.mockImplementation(async () => ({
        _count: { _all: 0 }, _max: { updatedAt: overrideResourceFingerprint === 'changed' ? new Date(1) : null }
      }));
      const params = { ...request, snapshotStore: createStore(), includePieces: true, includeLoad: false, category: 'cutting' as const };
      const reads = await Promise.all([
        getGrindingPlanningBoard({ ...params, completionFilter: 'incomplete' }),
        getGrindingPlanningBoard({ ...params, completionFilter: 'complete', fseibans: ['ORDER-A'] }),
        getGrindingPlanningBoard({ ...params, completionFilter: 'complete', includeMountedSeibans: true, scheduleSource: 'dCompany', fseibans: ['ORDER-A'] })
      ]);
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(1);
      expect(reads.map(read => read.items.length)).toEqual([1, 0, 0]);
      const overrides = mocks.prisma.productionScheduleGrindingPlanningBoardOverride.findMany;
      expect(overrides).toHaveBeenCalledTimes(1);
      mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockResolvedValue('next');
      await getGrindingPlanningBoard(params);
      expect(overrides).toHaveBeenCalledTimes(1);
      overrideResourceFingerprint = 'changed';
      mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockResolvedValue('after-override');
      await getGrindingPlanningBoard(params);
      expect(overrides).toHaveBeenCalledTimes(2);
    });

    it('checks only selected piece generations and reuses the filtered payload on a repeated read', async () => {
      const snapshotStore = createStore();
      const params = { ...request, snapshotStore, includeLoad: false, includePieces: true };
      await usePieceGenerations();
      changeGeneration(1, ['ORDER-A', 'ORDER-B', 'ORDER-C', 'ORDER-D', 'ORDER-E']);
      await getGrindingPlanningBoard({ ...params, completionFilter: 'incomplete' });
      const narrow = { ...params, completionFilter: 'complete' as const, fseibans: ['ORDER-A'] };
      const first = await getGrindingPlanningBoard(narrow);
      mocks.prisma.$queryRaw.mockClear();
      const second = await getGrindingPlanningBoard(narrow);
      const generationReads = mocks.prisma.$queryRaw.mock.calls.flatMap(([sql]) =>
        JSON.stringify(sql).includes('WITH parents AS') ? [(sql as { values: unknown[] }).values.find(Array.isArray)] : []);
      expect(generationReads).toEqual([['ORDER-A']]);
      expect(snapshotStore.get(second.snapshotId!)!.payload).toBe(snapshotStore.get(first.snapshotId!)!.payload);
    });

    it('shares one rebuild even when the narrow completed list arrives first', async () => {
      const params = { ...request, snapshotStore: createStore(), includeLoad: false };
      // The import cycle gives state.ts the real reader, so the mock would make equal piece generations differ.
      await usePieceGenerations();
      const order = ['ORDER-A', 'ORDER-B', 'ORDER-C', 'ORDER-D', 'ORDER-E'];
      changeGeneration(1, order);
      await getGrindingPlanningBoard({ ...params, completionFilter: 'incomplete' });
      changeGeneration(2, order);
      mocks.projectGrindingPlanningBoard.mockClear();
      const narrow = getGrindingPlanningBoard({ ...params, completionFilter: 'complete', fseibans: ['ORDER-A'] });
      await new Promise<void>(resolve => setImmediate(resolve));
      await Promise.all([narrow,
        getGrindingPlanningBoard({ ...params, completionFilter: 'incomplete' }),
        getGrindingPlanningBoard({ ...params, completionFilter: 'complete' })]);
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(1);
    });

    it('shares one cold build between concurrent reads while creating independent cursors', async () => {
      const snapshotStore = createStore();
      const params = { ...request, snapshotStore };
      const [first, second] = await Promise.all([getGrindingPlanningBoard(params), getGrindingPlanningBoard(params)]);
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(1);
      expect(planningSource.readPlanningSource).toHaveBeenCalledTimes(1);
      expect(first.snapshotId).not.toBe(second.snapshotId);
      expect(first.items).toEqual(second.items);
    });

    const pauseLoadBuild = async (params: Parameters<typeof getGrindingPlanningBoardLoad>[0]) => {
      let release!: () => void;
      let started!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const entered = new Promise<void>(resolve => { started = resolve; });
      const { $transaction, ...client } = mocks.prisma;
      $transaction
        .mockImplementation(async callback => callback(client))
        .mockImplementationOnce(async callback => callback(client)) // cache probe
        .mockImplementationOnce(async callback => {
          started();
          await gate;
          return callback(client);
        });
      const result = getGrindingPlanningBoardLoad(params);
      await entered;
      return { result, release };
    };

    it('keeps both board permits and cache hits available while one load runs and another waits', async () => {
      const warm = await getGrindingPlanningBoardLoad(request);
      const running = await pauseLoadBuild({ ...request, plant: 'sendai' });
      const { $transaction, ...client } = mocks.prisma;
      let active = 0;
      $transaction.mockImplementation(async callback => {
        active++;
        try { return await callback(client); } finally { active--; }
      });
      const reads = $transaction.mock.calls.length;
      const miss = getGrindingPlanningBoardLoad({ ...request, category: 'cutting' });
      const hit = getGrindingPlanningBoardLoad(request);
      const a = pauseMachineNames();
      const b = pauseMachineNames();
      const tick = () => new Promise<void>(resolve => setImmediate(resolve));
      await tick();
      const probes = $transaction.mock.calls.length - reads;
      const first = getGrindingPlanningBoard({ ...request, snapshotStore: createStore(), includeLoad: false });
      const second = getGrindingPlanningBoard({ ...request, category: 'cutting', snapshotStore: createStore(), includeLoad: false });
      try {
        expect(probes).toBe(2);
        expect(await Promise.race([hit, tick()])).toEqual(warm);
        expect(await Promise.race([Promise.all([a.entered, b.entered]), tick()])).toHaveLength(2);
        expect(active).toBe(2);
      } finally {
        a.release();
        b.release();
        running.release();
        await Promise.all([first, second, hit, miss, running.result]);
      }
      expect(active).toBe(0);
    });

    it('combines only waiting loads with matching site, plant, source and category', async () => {
      const running = await pauseLoadBuild(request);
      const waiting = [
        getGrindingPlanningBoardLoad(request),
        getGrindingPlanningBoardLoad({ ...request, plant: 'mishima' }),
        getGrindingPlanningBoardLoad({ ...request, scheduleSource: 'both' }),
        getGrindingPlanningBoardLoad({ ...request, siteKey: 'site-b' }),
        getGrindingPlanningBoardLoad({ ...request, plant: 'sendai' }),
        getGrindingPlanningBoardLoad({ ...request, scheduleSource: 'general' }),
        getGrindingPlanningBoardLoad({ ...request, category: 'cutting' })
      ];
      await new Promise<void>(resolve => setImmediate(resolve));
      running.release();
      const [first, next, plant, source, ...others] = await Promise.all([running.result, ...waiting]);
      expect(next).not.toBe(first);
      expect(plant).toBe(next);
      expect(source).toBe(next);
      expect(new Set([next, ...others]).size).toBe(5);
      expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(8 + 6); // probes + builds
    });

    it('requeues only the joined load once after the waiting build fails', async () => {
      const running = await pauseLoadBuild(request);
      const owner = getGrindingPlanningBoardLoad(request);
      const joined = getGrindingPlanningBoardLoad(request);
      const results = Promise.allSettled([owner, joined]);
      await new Promise<void>(resolve => setImmediate(resolve));
      const failure = new Error('load failed');
      mocks.prisma.$transaction.mockRejectedValueOnce(failure);
      running.release();
      await running.result;
      expect(await results).toMatchObject([
        { status: 'rejected', reason: failure },
        { status: 'fulfilled', value: { load: expect.any(Array) } }
      ]);
      expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(3 + 3);
    });

    it('keeps the newer payload when an earlier read finishes last', async () => {
      const params = { ...request, snapshotStore: createStore(), includeLoad: false };
      const pause = pauseMachineNames();
      const earlier = getGrindingPlanningBoard(params);
      await pause.entered;
      changeGeneration(2);
      const newer = await getGrindingPlanningBoard(params);
      pause.release();
      expect((await earlier).boardVersion).not.toBe(newer.boardVersion);
      mocks.projectGrindingPlanningBoard.mockClear();
      expect((await getGrindingPlanningBoard(params)).boardVersion).toBe(2);
      expect(mocks.projectGrindingPlanningBoard).not.toHaveBeenCalled();
    });

    it('releases a queued reader connection and takes its state again after acquiring a permit', async () => {
      let active = 0;
      mocks.prisma.$transaction.mockImplementation(async callback => {
        active++;
        try { return await callback(mocks.prisma); } finally { active--; }
      });
      const a = pauseMachineNames();
      const b = pauseMachineNames();
      const first = getGrindingPlanningBoard({ ...request, snapshotStore: createStore(), includeLoad: false });
      await a.entered;
      const second = getGrindingPlanningBoard({ ...request, category: 'cutting', snapshotStore: createStore(), includeLoad: false });
      await b.entered;
      const params = { ...request, snapshotStore: createStore(), includeLoad: false };
      const queued = getGrindingPlanningBoard(params);
      await new Promise<void>(resolve => setImmediate(resolve));
      const held = active;
      changeGeneration(2, ['ORDER-B']);
      a.release();
      b.release();
      const [, , result] = await Promise.all([first, second, queued]);
      expect(held).toBe(2);
      expect(active).toBe(0);
      expect(result).toMatchObject({ boardVersion: 2, seibanOrder: ['ORDER-B'] });
      expect(params.snapshotStore.get(result.snapshotId!)!.generationToken)
        .toBe(await readPlanningSnapshotGenerationToken(params.siteKey, { fseibans: ['ORDER-B'] }));
    });

    it('lets a real read join a running rewarm', async () => {
      const snapshotStore = createStore();
      const params = { ...request, snapshotStore };
      await getGrindingPlanningBoard(params);
      changeGeneration();
      const pause = pauseMachineNames();
      const rewarm = scheduleGrindingPlanningBoardRewarm({ ...params, delayMs: 0 });
      await pause.entered;
      const read = getGrindingPlanningBoard(params);
      await new Promise<void>((resolve) => setImmediate(resolve));
      pause.release();
      await Promise.all([rewarm, read]);
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(2);
      expect(planningSource.readPlanningSource).toHaveBeenCalledTimes(2);
    });

    // A completion can change nothing but the piece set version, which is also what the schedule import changes.
    it.each(['completion', 'schedule import'])('does not hand a running build to a read that follows a %s', async (change) => {
      await usePieceGenerations();
      mocks.pieceSets = [pieceSet('ORDER-A')];
      mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockResolvedValue(JSON.stringify({ rowsRevision: '1' }));
      const params = { ...request, snapshotStore: createStore(), includeLoad: false };
      const pause = pauseMachineNames();
      const before = getGrindingPlanningBoard(params);
      await pause.entered;
      if (change === 'completion') mocks.pieceSets = [{ ...pieceSet('ORDER-A'), version: 2 }];
      else mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockResolvedValue(JSON.stringify({ rowsRevision: '2' }));
      mocks.resolveSeibanMachineDisplayNamesBatched.mockResolvedValue({ machineNames: { 'ORDER-A': 'Machine B' } });
      const after = getGrindingPlanningBoard({ ...params, completionFilter: 'complete' });
      await new Promise<void>((resolve) => setImmediate(resolve));
      pause.release();
      expect(JSON.stringify(await before)).toContain('Machine A');
      // A completion leaves the rows and names of the running build usable, so only its pieces are read again.
      const [name, sourceReads] = change === 'completion' ? ['Machine A', 1] : ['Machine B', 2];
      expect(JSON.stringify(await after)).toContain(name);
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(await getGrindingPlanningBoard(params))).toContain(name);
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(2);
      expect(mocks.resolveSeibanMachineDisplayNamesBatched).toHaveBeenCalledTimes(sourceReads);
    });

    it('retries a rejected shared build once and removes the failed in-flight entry', async () => {
      const params = { ...request, snapshotStore: createStore(), includeLoad: false };
      mocks.resolveSeibanMachineDisplayNamesBatched.mockRejectedValueOnce(new Error('temporary source failure'));
      const [first, joined] = await Promise.allSettled([getGrindingPlanningBoard(params), getGrindingPlanningBoard({ ...params, completionFilter: 'complete' })]);
      expect(first.status).toBe('rejected');
      expect(joined.status).toBe('fulfilled');
      expect(mocks.resolveSeibanMachineDisplayNamesBatched).toHaveBeenCalledTimes(2);
      await getGrindingPlanningBoard(params);
      expect(mocks.resolveSeibanMachineDisplayNamesBatched).toHaveBeenCalledTimes(2);
    });

    it('returns the shared starting state and refreshes on the next request', async () => {
      const params = { ...request, snapshotStore: createStore(), includeLoad: false };
      const pause = pauseMachineNames();
      const reads = Promise.allSettled([getGrindingPlanningBoard(params), getGrindingPlanningBoard(params)]);
      await pause.entered;
      await new Promise<void>((resolve) => setImmediate(resolve));
      changeGeneration();
      pause.release();
      for (const read of await reads) expect(read).toMatchObject({ status: 'fulfilled', value: { boardVersion: mocks.state.version } });
      expect(mocks.resolveSeibanMachineDisplayNamesBatched).toHaveBeenCalledTimes(1);
      expect((await getGrindingPlanningBoard(params)).boardVersion).toBe(1);
    });

    it('debounces two writes and skips a still-valid cached payload', async () => {
      vi.useFakeTimers();
      try {
        const params = { ...request, snapshotStore: createStore() };
        await getGrindingPlanningBoard(params);
        changeGeneration();
        const first = scheduleGrindingPlanningBoardRewarm(params);
        await vi.advanceTimersByTimeAsync(100);
        changeGeneration(2);
        const second = scheduleGrindingPlanningBoardRewarm(params);
        expect(second).toBe(first);
        await vi.advanceTimersByTimeAsync(199);
        expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        await Promise.all([first, second]);
        expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(2);
        const unchanged = scheduleGrindingPlanningBoardRewarm(params);
        await vi.advanceTimersByTimeAsync(200);
        await unchanged;
        expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(2);
      } finally { vi.useRealTimers(); }
    });

    it('collapses writes during a stale build into one follow-up and awaits its completion', async () => {
      const params = { ...request, snapshotStore: createStore(), includeLoad: false };
      await getGrindingPlanningBoard(params);
      changeGeneration();
      const pause = pauseMachineNames();
      const first = scheduleGrindingPlanningBoardRewarm({ ...params, delayMs: 0 });
      await pause.entered;
      changeGeneration(2);
      const second = scheduleGrindingPlanningBoardRewarm(params);
      changeGeneration(3);
      const third = scheduleGrindingPlanningBoardRewarm(params);
      expect(second).toBe(first);
      expect(third).toBe(first);
      pause.release();
      await first;
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(3);
      const cached = [...reusablePlanningPayloads.get(params.snapshotStore)!.values()][0]!;
      expect(cached.generationToken).toBe(await readPlanningSnapshotGenerationToken(params.siteKey));
      await getGrindingPlanningBoard(params);
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(3);
    });

    it('only rebuilds the three most recently used entries in the requested site and store', async () => {
      useRewarmTimers();
      try {
        const snapshotStore = createStore();
        const params = { ...request, snapshotStore, includeLoad: false };
        const filters = [
          { ...params, dueSource: 'scaw' as const },
          { ...params, completionFilter: 'incomplete' as const },
          { ...params, view: 'resource' as const },
          { ...params, category: 'all' as const }
        ];
        for (const filter of filters) {
          await getGrindingPlanningBoard(filter);
          vi.advanceTimersByTime(10);
        }
        const oldest = [...reusablePlanningPayloads.get(snapshotStore)!.values()][0]!;
        const expiresAtMs = oldest.expiresAtMs;
        await getGrindingPlanningBoard(filters[0]!);
        expect(oldest.lastUsedAtMs).toBe(Date.now());
        expect(oldest.expiresAtMs).toBe(expiresAtMs);
        await getGrindingPlanningBoard({ ...params, completionFilter: 'complete', category: 'cutting', fseibans: ['a', 'b'] });
        await getGrindingPlanningBoard({ ...params, siteKey: 'site-b' });
        const otherStore = createStore();
        await getGrindingPlanningBoard({ ...params, snapshotStore: otherStore });
        changeGeneration();
        mocks.projectGrindingPlanningBoard.mockClear();
        const pending = scheduleGrindingPlanningBoardRewarm(params);
        await vi.advanceTimersByTimeAsync(200);
        await runOutWaits();
        await pending;
        expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(3);
        const token = await readPlanningSnapshotGenerationToken(params.siteKey);
        const entries = [...reusablePlanningPayloads.get(snapshotStore)!.values()];
        expect(entries.filter((entry) => entry.generationToken === token)).toHaveLength(3);
        expect(entries.find((entry) => entry.siteKey === params.siteKey && entry.request.category === 'grinding' && entry.request.view === 'seiban' && entry.request.dueSource === 'excel')!.generationToken).not.toBe(token);
        expect(entries.find((entry) => entry.request.completionFilter === 'complete')!.generationToken).not.toBe(token);
        expect(entries.find((entry) => entry.siteKey === 'site-b')!.generationToken).not.toBe(token);
        expect([...reusablePlanningPayloads.get(otherStore)!.values()][0]!.generationToken).not.toBe(token);
      } finally { vi.useRealTimers(); }
    });

    it('rewarms three board payloads and the last used single-seiban completed list', async () => {
      useRewarmTimers();
      try {
        const snapshotStore = createStore();
        const params = { ...request, snapshotStore, includeLoad: false };
        for (const filter of [{ view: 'resource' as const }, { category: 'all' as const }, { completionFilter: 'incomplete' as const }]) await getGrindingPlanningBoard({ ...params, ...filter });
        vi.advanceTimersByTime(10);
        await getGrindingPlanningBoard({ ...params, category: 'cutting', completionFilter: 'complete', fseibans: ['seiban-b'] });
        vi.advanceTimersByTime(10);
        await getGrindingPlanningBoard({ ...params, category: 'cutting', completionFilter: 'complete', fseibans: ['seiban-a'] });
        await getGrindingPlanningBoard({ ...params, category: 'cutting', completionFilter: 'complete', view: 'resource', fseibans: ['seiban-a', 'seiban-b'] });
        changeGeneration();
        const pending = scheduleGrindingPlanningBoardRewarm(params);
        await vi.advanceTimersByTimeAsync(200);
        await runOutWaits();
        await pending;
        const token = await readPlanningSnapshotGenerationToken(params.siteKey);
        const entries = [...reusablePlanningPayloads.get(snapshotStore)!.values()];
        const rewarmed = entries.filter((entry) => entry.generationToken === token);
        expect(rewarmed.filter((entry) => entry.request.completionFilter === 'complete').map((entry) => entry.request.requestedFseibans)).toEqual([['seiban-a']]);
        expect(rewarmed.filter((entry) => entry.request.completionFilter !== 'complete')).toHaveLength(3);
      } finally { vi.useRealTimers(); }
    });

    it('gives each plant its own rewarm slots', async () => {
      useRewarmTimers();
      try {
        const snapshotStore = createStore();
        const params = { ...request, snapshotStore, includeLoad: false };
        await getGrindingPlanningBoard({ ...params, plant: 'sendai' });
        vi.advanceTimersByTime(10);
        for (const filter of [{ view: 'resource' as const }, { category: 'all' as const }, { completionFilter: 'incomplete' as const }, { category: 'cutting' as const }]) {
          await getGrindingPlanningBoard({ ...params, plant: 'mishima', ...filter });
          vi.advanceTimersByTime(10);
        }
        changeGeneration();
        const pending = scheduleGrindingPlanningBoardRewarm(params);
        await vi.advanceTimersByTimeAsync(200);
        await runOutWaits();
        await pending;
        const token = await readPlanningSnapshotGenerationToken(params.siteKey);
        const rewarmed = [...reusablePlanningPayloads.get(snapshotStore)!.values()].filter((entry) => entry.generationToken === token);
        expect(rewarmed.filter((entry) => entry.request.plant === 'mishima')).toHaveLength(3);
        expect(rewarmed.filter((entry) => entry.request.plant === 'sendai')).toHaveLength(1);
      } finally { vi.useRealTimers(); }
    });

    const flush = async () => { for (let i = 0; i < 50; i++) await new Promise<void>(resolve => setImmediate(resolve)); };
    // Lists are listed from the last used to the least, and the rewarmed lists use the seiban view.
    const cachedLists = async (categories: Array<'grinding' | 'cutting' | 'all'>) => {
      const snapshotStore = createStore();
      const params = { ...request, snapshotStore, includeLoad: false };
      for (const category of categories) await getGrindingPlanningBoard({ ...params, category });
      const now = Date.now();
      for (const entry of reusablePlanningPayloads.get(snapshotStore)!.values()) entry.lastUsedAtMs = now - categories.indexOf(entry.request.category);
      changeGeneration();
      mocks.projectGrindingPlanningBoard.mockClear();
      return params;
    };
    const rebuilt = () => mocks.projectGrindingPlanningBoard.mock.calls.flatMap(([input]) => input.view === 'seiban' ? [input.category] : []);
    const pageRead = (params: Parameters<typeof getGrindingPlanningBoard>[0]) => getGrindingPlanningBoard(params);
    const holdTerminalRead = async (readBoard: (params: Parameters<typeof getGrindingPlanningBoard>[0]) => Promise<unknown> = pageRead) => {
      let release!: () => void;
      let started!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const entered = new Promise<void>(resolve => { started = resolve; });
      const { $transaction, ...client } = mocks.prisma;
      $transaction.mockImplementationOnce(async callback => { started(); await gate; return callback(client); });
      const result = readBoard({ ...request, siteKey: 'site-b', view: 'resource', snapshotStore: createStore(), includeLoad: false });
      await entered;
      return { result, release };
    };
    const useRewarmTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const advanceRewarm = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await flush(); };
    // Longer than any wait of one round.
    const runOutWaits = async () => { await advanceRewarm(0); await vi.advanceTimersByTimeAsync(15_000); };

    it('rebuilds the saved category first even when another list was used last', async () => {
      useRewarmTimers();
      try {
        const params = await cachedLists(['grinding', 'cutting']);
        const pending = scheduleGrindingPlanningBoardRewarm({ ...params, category: 'cutting', delayMs: 0 });
        await runOutWaits();
        await pending;
        expect(rebuilt()).toEqual(['cutting', 'grinding']);
      } finally { vi.useRealTimers(); }
    });

    it('starts with the list the saved category was last read from, on either plant', async () => {
      const snapshotStore = createStore();
      const params = { ...request, snapshotStore, includeLoad: false };
      const lists = [{ category: 'grinding' as const, plant: 'mishima' as const }, { category: 'cutting' as const, plant: 'sendai' as const }, { category: 'cutting' as const, plant: 'mishima' as const }];
      const entries = () => [...reusablePlanningPayloads.get(snapshotStore)!.values()].map(entry => ({ entry, list: `${entry.request.plant} ${entry.request.category}` }));
      for (const list of lists) await getGrindingPlanningBoard({ ...params, ...list });
      const now = Date.now();
      for (const { entry, list } of entries()) entry.lastUsedAtMs = now - lists.findIndex(({ category, plant }) => `${plant} ${category}` === list);
      changeGeneration();
      useRewarmTimers();
      try {
        const pending = scheduleGrindingPlanningBoardRewarm({ ...params, category: 'cutting', delayMs: 0 });
        await runOutWaits();
        await pending;
      } finally { vi.useRealTimers(); }
      // A rebuilt list moves to the end, so this is the rebuild order.
      expect(entries().map(({ list }) => list)).toEqual(['sendai cutting', 'mishima grinding', 'mishima cutting']);
    });

    it.each([
      ['page', pageRead],
      ['changes', (params: Parameters<typeof getGrindingPlanningBoard>[0]) =>
        readBoardForChanges(params, createGrindingPlanningBoardPerformance('grinding-planning-board/changes'))]
    ])('holds the second list while a terminal %s read is running', async (_name, readBoard) => {
      useRewarmTimers();
      try {
        const params = await cachedLists(['grinding', 'cutting']);
        const read = await holdTerminalRead(readBoard);
        const pending = scheduleGrindingPlanningBoardRewarm({ ...params, delayMs: 0 });
        try {
          await vi.advanceTimersByTimeAsync(1_000);
          await flush();
          expect(rebuilt()).toEqual(['grinding']);
        } finally { read.release(); await read.result; }
        // It began before the save, so the read that follows the save is still to come.
        await advanceRewarm(600);
        expect(rebuilt()).toEqual(['grinding']);
        await advanceRewarm(2_400);
        await pending;
        expect(rebuilt()).toEqual(['grinding', 'cutting']);
      } finally { vi.useRealTimers(); }
    });

    it('moves on after fifteen seconds of an unfinished terminal read', async () => {
      useRewarmTimers();
      try {
        const params = await cachedLists(['grinding', 'cutting']);
        const read = await holdTerminalRead();
        try {
          const pending = scheduleGrindingPlanningBoardRewarm({ ...params, delayMs: 0 });
          await vi.advanceTimersByTimeAsync(0);
          await flush();
          await vi.advanceTimersByTimeAsync(14_900);
          await flush();
          expect(rebuilt()).toEqual(['grinding']);
          await vi.advanceTimersByTimeAsync(100);
          await pending;
          expect(rebuilt()).toEqual(['grinding', 'cutting']);
        } finally { read.release(); await read.result; }
      } finally { vi.useRealTimers(); }
    });

    it('drops the rest of a stale round for the newly saved category', async () => {
      useRewarmTimers();
      try {
        const params = await cachedLists(['grinding', 'all', 'cutting']);
        const read = await holdTerminalRead();
        let pending!: Promise<void>;
        try {
          pending = scheduleGrindingPlanningBoardRewarm({ ...params, category: 'grinding', delayMs: 0 });
          await vi.advanceTimersByTimeAsync(0);
          await flush();
          expect(rebuilt()).toEqual(['grinding']);
          changeGeneration(2);
          void scheduleGrindingPlanningBoardRewarm({ ...params, category: 'cutting' });
          await vi.advanceTimersByTimeAsync(50);
          await flush();
          expect(rebuilt()).toEqual(['grinding', 'cutting']);
        } finally { read.release(); await read.result; }
        await advanceRewarm(4_000);
        await pending;
        expect(rebuilt()).toEqual(['grinding', 'cutting', 'grinding', 'all']);
      } finally { vi.useRealTimers(); }
    });

    it('builds the saved list at once and the next one four seconds after the save when no terminal reads', async () => {
      useRewarmTimers();
      try {
        const params = await cachedLists(['grinding', 'cutting']);
        const pending = scheduleGrindingPlanningBoardRewarm({ ...params, delayMs: 0 });
        await advanceRewarm(0);
        expect(rebuilt()).toEqual(['grinding']);
        await advanceRewarm(3_950);
        expect(rebuilt()).toEqual(['grinding']);
        await advanceRewarm(50);
        await pending;
        expect(rebuilt()).toEqual(['grinding', 'cutting']);
      } finally { vi.useRealTimers(); }
    });

    it('starts the next list half a second after the terminal has read', async () => {
      useRewarmTimers();
      try {
        const params = await cachedLists(['grinding', 'cutting']);
        const pending = scheduleGrindingPlanningBoardRewarm({ ...params, delayMs: 0 });
        await advanceRewarm(100);
        const read = await holdTerminalRead();
        read.release();
        await read.result;
        await advanceRewarm(450);
        expect(rebuilt()).toEqual(['grinding']);
        await advanceRewarm(50);
        await pending;
        expect(rebuilt()).toEqual(['grinding', 'cutting']);
      } finally { vi.useRealTimers(); }
    });

    it('holds even the first list after a save without a category', async () => {
      useRewarmTimers();
      try {
        const params = await cachedLists(['grinding', 'cutting']);
        const pending = scheduleGrindingPlanningBoardRewarm({ ...params, category: undefined, delayMs: 0 });
        await advanceRewarm(3_950);
        expect(rebuilt()).toEqual([]);
        await advanceRewarm(50);
        await pending;
        expect(rebuilt()).toEqual(['grinding', 'cutting']);
      } finally { vi.useRealTimers(); }
    });

    it('swallows background errors and allows a later rewarm to retry', async () => {
      const params = { ...request, snapshotStore: createStore() };
      await getGrindingPlanningBoard(params);
      changeGeneration();
      mocks.resolveSeibanMachineDisplayNamesBatched.mockRejectedValueOnce(new Error('source unavailable'));
      await expect(scheduleGrindingPlanningBoardRewarm({ ...params, delayMs: 0 })).resolves.toBeUndefined();
      await scheduleGrindingPlanningBoardRewarm({ ...params, delayMs: 0 });
      const cached = [...reusablePlanningPayloads.get(params.snapshotStore)!.values()][0]!;
      expect(cached.generationToken).toBe(await readPlanningSnapshotGenerationToken(params.siteKey));
    });
  });

  it.each([
    { siteKey: 'site-b' }, { category: 'cutting' as const }, { view: 'resource' as const },
    { fseibans: ['unregistered'] }, { completionFilter: 'incomplete' as const }
  ])('does not share a first page across different filters: %j', async (changed) => {
    const snapshotStore = createStore();
    const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const, snapshotStore };
    const first = await getGrindingPlanningBoard(params);
    const next = await getGrindingPlanningBoard({ ...params, ...changed });
    expect(next.snapshotId).not.toBe(first.snapshotId);
    expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(2);
  });

  it.each(['csv', 'state', 'override', 'resource', 'machine-name', 'minute-source', 'part-minutes'])('rebuilds without a supplied ID after %s changes', async (change) => {
    const snapshotStore = createStore();
    const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const, snapshotStore };
    const first = await getGrindingPlanningBoard(params);
    const revision = { _count: { _all: 3 }, _max: { updatedAt: new Date('2026-09-12T00:00:00Z') } };
    if (change === 'csv') mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockResolvedValue('csv-2');
    if (change === 'state') mocks.prisma.productionScheduleGrindingPlanningBoardState.findUnique.mockResolvedValue({ ...mocks.state, version: 1 });
    if (change === 'override') mocks.prisma.productionScheduleGrindingPlanningBoardOverride.aggregate.mockResolvedValue(revision);
    if (change === 'resource') mocks.prisma.productionScheduleResourceMaster.aggregate.mockResolvedValue(revision);
    if (change === 'minute-source') mocks.prisma.productionScheduleGrindingPlanningBoardResourceMinutesSource.aggregate.mockResolvedValue(revision);
    if (change === 'part-minutes') mocks.prisma.productionScheduleGrindingPlanningBoardResourcePartMinutes.aggregate.mockResolvedValue(revision);
    if (change === 'machine-name') mocks.prisma.productionScheduleSeibanMachineNameSupplement.aggregate.mockResolvedValue(revision);
    const projection = mocks.projectGrindingPlanningBoard.mock.results[0]!.value;
    mocks.projectGrindingPlanningBoard.mockReturnValue({ ...projection, items: projection.items.map((item: object) => ({ ...item, itemRevision: 'changed' })) });
    const next = await getGrindingPlanningBoard(params);
    expect(next.snapshotId).not.toBe(first.snapshotId);
    expect(next.items[0]?.itemRevision).toBe('changed');
    expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(2);
  });

  it('rebuilds when the generation changed since the reusable first page was built', async () => {
    const snapshotStore = createStore();
    const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const, snapshotStore };
    await getGrindingPlanningBoard(params);
    mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockClear();
    mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockResolvedValue('leaderboard-generation-2');

    await getGrindingPlanningBoard(params);
    expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(2);
    expect(mocks.readGrindingPlanningBoardSnapshotGenerationToken).toHaveBeenCalledTimes(1);
  });

  it('retains payloads after store deletion and keeps them isolated between stores', async () => {
    const snapshotStore = createStore();
    const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const, snapshotStore };
    const first = await getGrindingPlanningBoard(params);
    snapshotStore.delete(first.snapshotId!);
    const afterDelete = await getGrindingPlanningBoard(params);
    expect(afterDelete.snapshotId).not.toBe(first.snapshotId);
    expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(1);
    const other = await getGrindingPlanningBoard({ ...params, snapshotStore: createStore() });
    expect(other.snapshotId).not.toBe(afterDelete.snapshotId);
    expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(2);
  });

  describe('completed payload cache lifetime and eviction', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-10-08T14:58:00.000Z'));
    });
    afterEach(() => vi.useRealTimers());

    it('reuses across the five-minute store TTL and JST midnight with a fresh pageable snapshot and arrival status', async () => {
      const projection = mocks.projectGrindingPlanningBoard.getMockImplementation()!();
      const items = [
        { ...projection.items[0], fhincd: 'PART-A' },
        { ...projection.items[0], itemId: 'row:item-b', fhincd: 'PART-B' }
      ];
      mocks.projectGrindingPlanningBoard.mockReturnValue({ ...projection, allItems: items, items });
      const snapshotStore = createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 5 * 60_000 });
      const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const, pageSize: 1, snapshotStore };
      const first = await getGrindingPlanningBoard(params);
      vi.advanceTimersByTime(5 * 60_000 + 1);
      expect(snapshotStore.get(first.snapshotId!)).toBeUndefined();
      await expect(getGrindingPlanningBoard({ ...params, snapshotId: first.snapshotId, cursor: 1 }))
        .rejects.toMatchObject({ code: 'STALE_PLANNING_BOARD_SNAPSHOT' });
      mocks.prisma.$queryRaw.mockClear();
      mocks.prisma.csvDashboardRow.findMany.mockClear();
      mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockClear();
      mocks.findMaterialArrivalStatusByPart.mockResolvedValue(new Map([
        ['ORDER-A\tPART-A', { status: 'ordered', basis: 'part' }]
      ]));

      const reused = await getGrindingPlanningBoard(params);
      expect(reused.snapshotId).not.toBe(first.snapshotId);
      expect(reused.items[0]).toMatchObject({ materialArrivalStatus: 'ordered', materialArrivalBasis: 'part' });
      expect(first.items[0]).not.toHaveProperty('materialArrivalStatus');
      expect(reused.nextCursor).toBe('1');
      expect(mocks.readGrindingPlanningBoardSnapshotGenerationToken).toHaveBeenCalledTimes(1);
      const continued = await getGrindingPlanningBoard({ ...params, snapshotId: reused.snapshotId, cursor: 1 });
      expect(continued.snapshotId).toBe(reused.snapshotId);
      expect(continued.items).toEqual([{ ...items[1], arrived: true, manualArrivalDate: null, arrivedWithoutManual: true, isFirstProcess: false, firstProcessState: null, waitingForPair: false }]);
      expect(continued.nextCursor).toBeNull();
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(1);
      // Each page also checks the arrival cache once.
      const queries = mocks.prisma.$queryRaw.mock.calls.filter(([sql]) => !/string_agg\(|LEFT JOIN changes ON true/.test(JSON.stringify(sql)));
      expect(queries).toHaveLength(4);
      for (const call of queries.slice(2)) expect(JSON.stringify(call)).toContain('FSEZONO');
      expect(mocks.prisma.csvDashboardRow.findMany).not.toHaveBeenCalled();
      expect(mocks.findMaterialArrivalStatusByPart).toHaveBeenCalledTimes(3);
    });

    it('rebuilds at twelve hours without extending the deadline on reuse', async () => {
      const snapshotStore = createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 5 * 60_000 });
      const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const, snapshotStore };
      await getGrindingPlanningBoard(params);
      vi.advanceTimersByTime(12 * 60 * 60_000 - 1);
      await getGrindingPlanningBoard(params);
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(1);
      mocks.prisma.$queryRaw.mockClear();
      vi.advanceTimersByTime(2);
      await getGrindingPlanningBoard(params);
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(2);
      expect(mocks.prisma.$queryRaw).toHaveBeenCalled();
    });

    it.each([false, true])('evicts the least recently used payload on entry thirty-three (touch oldest: %s)', async (touchOldest) => {
      const snapshotStore = createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 5 * 60_000 });
      const params = { category: 'grinding' as const, view: 'seiban' as const, includeLoad: false, snapshotStore };
      const first = await getGrindingPlanningBoard({ ...params, siteKey: 'site-0' });
      for (let index = 1; index < 32; index += 1) {
        vi.advanceTimersByTime(1);
        await getGrindingPlanningBoard({ ...params, siteKey: `site-${index}` });
      }
      if (touchOldest) await getGrindingPlanningBoard({ ...params, siteKey: 'site-0' });
      await getGrindingPlanningBoard({ ...params, siteKey: 'site-32' });
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(33);
      // Evicting a reusable payload must not invalidate active cursors.
      await getGrindingPlanningBoard({ ...params, siteKey: 'site-0', snapshotId: first.snapshotId });
      await getGrindingPlanningBoard({ ...params, siteKey: 'site-32' });
      if (touchOldest) await getGrindingPlanningBoard({ ...params, siteKey: 'site-0' });
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(33);
      await getGrindingPlanningBoard({ ...params, siteKey: touchOldest ? 'site-1' : 'site-0' });
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(34);
    });
  });


  it('gives a reused first page a full cursor lifetime without expiring previous readers', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      const snapshotStore = createStore();
      const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const, snapshotStore };
      const first = await getGrindingPlanningBoard(params);
      clock.mockReturnValue(Date.now() + 55_000);
      const reused = await getGrindingPlanningBoard(params);
      expect(snapshotStore.get(first.snapshotId!)).toBeDefined();
      clock.mockReturnValue(Date.now() + 10_000);
      expect(snapshotStore.get(first.snapshotId!)).toBeUndefined();
      const continued = await getGrindingPlanningBoard({ ...params, snapshotId: reused.snapshotId, cursor: 0 });
      expect(continued.items).toEqual(first.items);
      expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(1);
    } finally { clock.mockRestore(); }
  });

  it('keeps pagination independent of first-page size', async () => {
    const items = await useTwoItems();
    const snapshotStore = createStore();
    const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const, snapshotStore };
    const first = await getGrindingPlanningBoard({ ...params, pageSize: 1 });
    const larger = await getGrindingPlanningBoard({ ...params, pageSize: 2 });
    expect(larger.snapshotId).not.toBe(first.snapshotId);
    expect(larger.items).toHaveLength(2);
    const second = await getGrindingPlanningBoard({ ...params, snapshotId: first.snapshotId, cursor: 1, pageSize: 1 });
    expect(second.items).toEqual([{ ...items[1], arrived: true, manualArrivalDate: null, arrivedWithoutManual: true, isFirstProcess: false, firstProcessState: null, waitingForPair: false }]);
    expect(second.nextCursor).toBeNull();
    expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(1);
  });

  it('projects a paged board with resources, progress, and a snapshot binding', async () => {
    const snapshotStore = createStore();
    const response = await getGrindingPlanningBoard({
      siteKey: 'site-a',
      category: 'grinding',
      view: 'seiban',
      pageSize: 1,
      snapshotStore
    });

    expect(response.items).toHaveLength(1);
    expect(response.registeredFseibans).toEqual(['ORDER-A']);
    expect(response.resources).toEqual(['305', '581']);
    expect(response.load).toEqual(expect.arrayContaining([
      expect.objectContaining({
        resourceCd: '305',
        originalItemCount: 1,
        alternateItemCount: 1,
        originalRequiredMinutes: 30,
        alternateRequiredMinutes: 30
      })
    ]));
    expect(response.seibanProgress).toEqual({ 'ORDER-A': { completed: 0, total: 1 } });
    expect(response.snapshotId).toEqual(expect.any(String));
    expect(response.nextCursor).toBeNull();
    expect(mocks.readGrindingPlanningBoardSnapshotGenerationToken).toHaveBeenCalledTimes(1);

    await expect(getGrindingPlanningBoard({
      siteKey: 'other-site',
      category: 'grinding',
      view: 'seiban',
      cursor: 1,
      snapshotId: response.snapshotId,
      snapshotStore
    })).rejects.toMatchObject({ code: 'STALE_PLANNING_BOARD_SNAPSHOT' });
  });

  it('reads the state again in a read-only snapshot after ensuring the header', async () => {
    mocks.prisma.productionScheduleGrindingPlanningBoardState.findUnique
      .mockResolvedValueOnce(mocks.state)
      .mockResolvedValue({ ...mocks.state, version: 1, updatedAt: new Date('2026-09-09T00:01:00.000Z') });
    expect((await getGrindingPlanningBoard({ ...request, snapshotStore: createStore() })).boardVersion).toBe(1);
    expect(mocks.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function),
      { isolationLevel: 'RepeatableRead', timeout: 120000, maxWait: 15000 });
    expect(mocks.prisma.$executeRaw.mock.calls[0]?.[0][0]).toBe('SET TRANSACTION READ ONLY');
  });

  it('rebuilds for a CSV generation change on the next request', async () => {
    mocks.readGrindingPlanningBoardSnapshotGenerationToken
      .mockResolvedValueOnce('leaderboard-generation-before')
      .mockResolvedValue('leaderboard-generation-after');
    const params = { ...request, snapshotStore: createStore() };
    await getGrindingPlanningBoard(params);
    await getGrindingPlanningBoard(params);
    expect(mocks.readGrindingPlanningBoardSnapshotGenerationToken).toHaveBeenCalledTimes(2);
    expect(mocks.projectGrindingPlanningBoard).toHaveBeenCalledTimes(2);
  });

  it('finishes the list a reader started after the board changes and serves the new one from the next first page', async () => {
    const items = await useTwoItems();
    const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const, snapshotStore: createStore() };
    const first = await getGrindingPlanningBoard({ ...params, pageSize: 1 });
    mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockResolvedValue('leaderboard-generation-2');
    const state = { ...mocks.state, version: 1, updatedAt: new Date('2026-09-09T00:01:00.000Z') };
    mocks.prisma.productionScheduleGrindingPlanningBoardState.findUnique.mockResolvedValue(state);
    const projection = mocks.projectGrindingPlanningBoard.getMockImplementation()!();
    const changed = projection.items.map((item: { itemId: string }) => ({ ...item, itemRevision: 'changed' }));
    mocks.projectGrindingPlanningBoard.mockReturnValue({ ...projection, allItems: changed, items: changed });

    const second = await getGrindingPlanningBoard({ ...params, cursor: 1, snapshotId: first.snapshotId });
    expect(second.items).toMatchObject([{ itemId: items[1].itemId, itemRevision: items[1].itemRevision }]);
    expect({ ...second, items: [], nextCursor: null }).toEqual({ ...first, items: [], nextCursor: null });

    const refreshed = await getGrindingPlanningBoard(params);
    expect(refreshed.sourceRevision).not.toBe(first.sourceRevision);
    expect(refreshed.items.map((item) => item.itemRevision)).toEqual(['changed', 'changed']);
  });

  describe('CSV import writing during every build', () => {
    // Each read sees a newer raw-row revision and piece-set fingerprint, as during the 07:08 import.
    const importToken = async (varying: 'rowsRevision' | 'progressCount') => {
      await usePieceGenerations();
      mocks.pieceSets = [pieceSet('ORDER-A')];
      let n = 0;
      mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockImplementation(async () => {
        n += 1;
        if (varying === 'rowsRevision') mocks.pieceSets[0]!.version += 1;
        return JSON.stringify({ payloadVersion: 2, rowsRevision: varying === 'rowsRevision' ? String(n) : '1', progressCount: varying === 'progressCount' ? String(n) : '1' });
      });
    };

    it('serves the first page and a continuation when only the import-driven sources change', async () => {
      await importToken('rowsRevision');
      const items = await useTwoItems();
      const snapshotStore = createStore();
      const params = { ...request, snapshotStore };
      const first = await getGrindingPlanningBoard({ ...params, pageSize: 1 });
      expect(first.items.map((item) => item.itemId)).toEqual([items[0].itemId]);
      expect(first.nextCursor).toBe('1');
      expect(reusablePlanningPayloads.get(snapshotStore)?.size).toBe(1);
      const second = await getGrindingPlanningBoard({ ...params, cursor: 1, snapshotId: first.snapshotId });
      expect(second.items.map((item) => item.itemId)).toEqual(['row:item-b']);
      expect(second.nextCursor).toBeNull();
    });

    it('serves the load when only the raw row revision changes', async () => {
      await importToken('rowsRevision');
      await expect(getGrindingPlanningBoardLoad({ siteKey: 'site-a', category: 'grinding' })).resolves.toHaveProperty('load');
    });

    it('returns each progress generation under its own key', async () => {
      await importToken('progressCount');
      const params = { ...request, snapshotStore: createStore() };
      await getGrindingPlanningBoard(params);
      const token = () => [...reusablePlanningPayloads.get(params.snapshotStore)!.values()][0]!.generationToken;
      const first = token();
      await getGrindingPlanningBoard(params);
      expect(token()).not.toBe(first);
    });
  });

  describe('isSamePlanningGenerationIgnoringScheduleImport', () => {
    const token = planningGenerationToken;
    it('compares generations', () => {
      expect(isSamePlanningGenerationIgnoringScheduleImport(token('1'), token('1'))).toBe(true);
      expect(isSamePlanningGenerationIgnoringScheduleImport(token('1'), token('2'))).toBe(true);
      expect(isSamePlanningGenerationIgnoringScheduleImport(token('1'), token('2', '2'))).toBe(false);
      expect(isSamePlanningGenerationIgnoringScheduleImport(token('1'), token('1', '1', 2))).toBe(false);
      expect(isSamePlanningGenerationIgnoringScheduleImport('before', 'after')).toBe(false);
      expect(isSamePlanningGenerationIgnoringScheduleImport('same', 'same')).toBe(true);
    });
  });

  it('keeps the default at 160 and pages up to 3840 without reading the generation again', async () => {
    const projection = mocks.projectGrindingPlanningBoard.getMockImplementation()!();
    const items = Array.from({ length: 7841 }, (_, index) => ({ ...projection.items[0], itemId: `row:${index}` }));
    mocks.projectGrindingPlanningBoard.mockReturnValue({ ...projection, allItems: items, items });
    const snapshotStore = createStore();
    const params = { siteKey: 'site-a', category: 'grinding' as const, view: 'seiban' as const, includeLoad: false, snapshotStore };
    const first = await getGrindingPlanningBoard(params);
    expect(first.items).toHaveLength(160);
    expect(first.nextCursor).toBe('160');

    for (const [cursor, pageSize] of [[160, 3840], [4000, 3841]]) {
      vi.clearAllMocks();
      const continued = await getGrindingPlanningBoard({ ...params, cursor, pageSize, snapshotId: first.snapshotId });
      expect(continued.items).toEqual(items.slice(cursor, cursor + 3840).map((item) => ({ ...item, arrived: true, manualArrivalDate: null, arrivedWithoutManual: true, isFirstProcess: false, firstProcessState: null, waitingForPair: false })));
      expect(continued.nextCursor).toBe(String(cursor + 3840));
      expect(mocks.readGrindingPlanningBoardSnapshotGenerationToken).not.toHaveBeenCalled();
      expect(mocks.prisma.productionScheduleGrindingPlanningBoardState.findUnique).not.toHaveBeenCalled();
      expect(mocks.prisma.productionScheduleGrindingPlanningBoardOverride.aggregate).not.toHaveBeenCalled();
      expect(mocks.prisma.productionScheduleResourceMaster.aggregate).not.toHaveBeenCalled();
      expect(mocks.prisma.productionScheduleSeibanMachineNameSupplement.aggregate).not.toHaveBeenCalled();
    }
  });

  it('keeps the registered display source bounded when the database has many rows', async () => {
    const rowCount = 32_768;
    const largeRows = Array.from({ length: rowCount }, (_, index) => ({
      ...mocks.sourceRow,
      id: `source-row-${index + 1}`
    }));
    const detailIds: string[] = [];
    const rankIds: string[] = [];
    const detailBatchSizes: number[] = [];
    const rankBatchSizes: number[] = [];

    mocks.prisma.$queryRaw.mockImplementation(async (strings: unknown) => {
      const query = Array.isArray(strings) ? strings.join(' ') : JSON.stringify(strings);
      if (query.includes('ProductionScheduleGrindingPlanningBoardTestBar')) return [];
      if (query.includes('ProductionScheduleGrindingPlanningBoardState')) return [mocks.state];
      if (query.includes('ProductionScheduleGrindingPlanningBoardOverride') && !query.includes('effectiveItems')) return [];
      if (query.includes('effectiveItems')) return [{
        originalResourceCd: '305',
        effectiveResourceCd: '305',
        itemCount: 1n,
        unknownItemCount: 0n,
        requiredMinutesSum: 30
      }];
      return largeRows;
    });
    mocks.prisma.csvDashboardRow.findMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) => {
      const ids = args.where.id.in;
      detailBatchSizes.push(ids.length);
      detailIds.push(...ids);
      return ids.map((id) => ({
        id,
        updatedAt: mocks.sourceRow.updatedAt,
        rowNotes: [{ dueDate: new Date('2026-09-20T00:00:00.000Z') }],
        orderSupplements: [{ plannedQuantity: 1, plannedEndDate: new Date('2026-09-20T00:00:00.000Z') }],
        productionScheduleProgress: { isCompleted: false, updatedAt: mocks.sourceRow.updatedAt },
        productionScheduleExternalCompletion: { isExternallyCompleted: false, updatedAt: mocks.sourceRow.updatedAt },
      }));
    });
    mocks.prisma.productionScheduleOrderAssignment.findMany.mockImplementation(async (args: { where: { csvDashboardRowId: { in: string[] } } }) => {
      const ids = args.where.csvDashboardRowId.in;
      rankBatchSizes.push(ids.length);
      rankIds.push(...ids);
      return [];
    });

    const response = await getGrindingPlanningBoard({
      siteKey: 'site-a',
      category: 'grinding',
      view: 'seiban',
      pageSize: 1,
      snapshotStore: createStore()
    });

    expect(response.items).toHaveLength(1);
    expect(detailBatchSizes.every((size) => size <= 900)).toBe(true);
    expect(rankBatchSizes.every((size) => size <= 900)).toBe(true);
  });

  it('updates the shared seiban order only after validating its board revision', async () => {
    const secondSourceRow = {
      ...mocks.sourceRow,
      id: 'source-row-2',
      rowData: { ...mocks.sourceRow.rowData, FSEIBAN: 'ORDER-B' }
    };
    mocks.prisma.$queryRaw.mockImplementation(async (strings: unknown) => {
      const query = Array.isArray(strings) ? strings.join(' ') : JSON.stringify(strings);
      if (query.includes('ProductionScheduleGrindingPlanningBoardTestBar')) return [];
      if (query.includes('ProductionScheduleGrindingPlanningBoardState')) return [mocks.state];
      if (query.includes('ProductionScheduleGrindingPlanningBoardOverride') && !query.includes('effectiveItems')) return [];
      if (query.includes('effectiveItems')) return [{
        originalResourceCd: '305',
        effectiveResourceCd: '305',
        itemCount: 1n,
        unknownItemCount: 0n,
        requiredMinutesSum: 30
      }];
      return [mocks.sourceRow, secondSourceRow];
    });
    const transactionClient = {
      $executeRaw: mocks.prisma.$executeRaw,
      $queryRaw: mocks.prisma.$queryRaw,
      productionScheduleDScheduleMinutes: mocks.prisma.productionScheduleDScheduleMinutes,
      productionScheduleGrindingPlanningBoardProcessState: mocks.prisma.productionScheduleGrindingPlanningBoardProcessState,
      productionScheduleGrindingPlanningBoardState: {
        update: mocks.prisma.productionScheduleGrindingPlanningBoardState.update
      }
    };
    mocks.prisma.$transaction.mockImplementation(async (callback: (client: typeof transactionClient) => Promise<unknown>) => callback(transactionClient));
    const sourceRevision = JSON.stringify({
      boardVersion: 0,
      orderHash: createHash('sha256').update(JSON.stringify([['ORDER-A'], ['ORDER-A']])).digest('hex')
    });

    const result = await updateGrindingPlanningBoardSeibanOrder({
      process: 'grinding', siteKey: 'site-a',
      sourceRevision,
      fseibans: ['ORDER-A', 'ORDER-B']
    });

    expect(result.seibanOrder).toEqual(['ORDER-A', 'ORDER-B']);
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardState.update).toHaveBeenCalledTimes(1);
  });

  it('rejects an outdated board revision before writing the seiban order', async () => {
    const transactionClient = {
      $executeRaw: mocks.prisma.$executeRaw,
      $queryRaw: mocks.prisma.$queryRaw,
      productionScheduleDScheduleMinutes: mocks.prisma.productionScheduleDScheduleMinutes,
      productionScheduleGrindingPlanningBoardProcessState: mocks.prisma.productionScheduleGrindingPlanningBoardProcessState,
      productionScheduleGrindingPlanningBoardState: {
        update: mocks.prisma.productionScheduleGrindingPlanningBoardState.update
      }
    };
    mocks.prisma.$transaction.mockImplementation(async (callback: (client: typeof transactionClient) => Promise<unknown>) => callback(transactionClient));

    await expect(updateGrindingPlanningBoardSeibanOrder({
      process: 'grinding', siteKey: 'site-a',
      sourceRevision: JSON.stringify({ boardVersion: 99, orderHash: createHash('sha256').update(JSON.stringify([['ORDER-A'], ['ORDER-A']])).digest('hex') }),
      fseibans: ['ORDER-A']
    })).rejects.toMatchObject({ code: 'STALE_PLANNING_BOARD_ORDER' });
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardState.update).not.toHaveBeenCalled();
  });
});


describe('bulk grinding resource order service', () => {
  const revision = JSON.stringify({ boardVersion: 0, orderHash: createHash('sha256').update(JSON.stringify([['ORDER-A'], ['ORDER-A']])).digest('hex') });
  let items: Array<{ itemId: string; itemRevision: string; version: number; sourceRowId: string; fseiban: string; originalResourceCd: string; effectiveResourceCd: string; isCompleted: boolean }>;
  const writeRanks = vi.fn((sql: Prisma.Sql) => {
    const keys = sql.values[4] as string[];
    const pins = sql.values[9] as boolean[];
    const ranks = sql.values[13] as number[];
    const saved = keys.map((itemKey, i) => ({ itemKey, alternateRank: ranks[i], orderPinned: pins[i], version: 1 }));
    mocks.prisma.productionScheduleGrindingPlanningBoardOverride.findMany.mockImplementationOnce(async ({ where }) => {
      expect(where).toEqual({ csvDashboardId: sql.values[0], siteKey: 'site-a', itemKey: { in: keys } });
      return saved.reverse(); // Prisma does not guarantee the order of the reloaded rows.
    });
    return saved.length;
  });
  beforeEach(() => {
    vi.clearAllMocks();
    clearLeaderboardMaterializedWinnerCacheForTests();
    configurePersistence();
    mocks.prisma.productionScheduleDScheduleMinutes.findMany.mockResolvedValue([]);
    const second = { ...mocks.sourceRow, id: 'source-row-2', rowData: { ...mocks.sourceRow.rowData, FHINCD: 'PART-B' } };
    const rows = [mocks.sourceRow, second];
    items = rows.map((row) => ({ itemId: mocks.buildGrindingPlanningBoardRowItemId(row.rowData), itemRevision: `revision-${row.id}`,
      version: 0, sourceRowId: row.id, productNo: row.rowData.ProductNo,
      processOrder: row.rowData.FKOJUN, fhincd: row.rowData.FHINCD, fseiban: 'ORDER-A', originalResourceCd: '305', effectiveResourceCd: '305', isCompleted: false }));
    mocks.prisma.$executeRaw.mockImplementation(async (sql: Prisma.Sql | TemplateStringsArray) =>
      'sql' in sql && sql.sql.includes('INSERT INTO "ProductionScheduleGrindingPlanningBoardOverride"') ? writeRanks(sql) : 0);
    mocks.prisma.$queryRaw.mockImplementation(async (strings: unknown) => {
      const query = Array.isArray(strings) ? strings.join(' ') : JSON.stringify(strings);
      if (query.includes('overrideResourceCd') && query.includes('BTRIM')) return [];
      return query.includes('ProductionScheduleGrindingPlanningBoardState') ? [mocks.state] : rows;
    });
    mocks.prisma.csvDashboardRow.findMany.mockResolvedValue(rows.map((row) => ({ id: row.id, updatedAt: row.updatedAt,
      rowNotes: [], orderSupplements: [], productionScheduleProgress: null, productionScheduleExternalCompletion: null })));
    mocks.prisma.$transaction.mockImplementation(async (callback: (client: typeof mocks.prisma) => Promise<unknown>) => callback(mocks.prisma));
    mocks.prisma.productionScheduleGrindingPlanningBoardOverride.upsert.mockImplementation(async ({ create }) => ({ ...create, version: 1 }));
    mocks.projectGrindingPlanningBoard.mockImplementation(({ overrides }: { overrides: Map<string, { alternateRank: number; version: number; orderPinned?: boolean }> }) => ({
      allItems: items.map((item) => {
        const saved = overrides.get(item.itemId);
        return saved ? { ...item, alternateRank: saved.alternateRank, orderPinned: saved.orderPinned, version: saved.version, itemRevision: `saved-${item.itemId}` } : item;
      })
    }));
  });
  const orderCalls = () => {
    const { calls, invocationCallOrder } = mocks.prisma.$executeRaw.mock;
    return calls.flatMap((args, index) =>
      String(args[0]).trimStart().startsWith('INSERT INTO "PlanningBoardTargetChange"') ? [] : [{ args, order: invocationCallOrder[index] }]);
  };
  const request = () => ({ siteKey: 'site-a', sourceRevision: revision, resourceCd: '305',
    items: [...items].reverse().map((item) => ({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version })) });
  it('records and cancels a site-shared arrival without modifying ranks or overrides', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-11-05T15:00:00.000Z'));
      const target = items[0]!;
      const payload = { siteKey: 'site-a', itemId: target.itemId, itemRevision: target.itemRevision, overrideVersion: 0 };
      expect(await updateGrindingPlanningBoardArrival({ ...payload, recorded: true })).toEqual({
        itemId: target.itemId, manualArrivalDate: '2026-11-06'
      });
      const key = { csvDashboardId: expect.any(String), siteKey: 'site-a', itemKey: target.itemId, arrivalDate: new Date('2026-11-06T00:00:00.000Z') };
      expect(mocks.prisma.productionScheduleGrindingPlanningBoardArrival.upsert).toHaveBeenCalledWith({
        where: { csvDashboardId_siteKey_arrivalDate_itemKey: key }, create: key, update: {}
      });
      expect(await updateGrindingPlanningBoardArrival({ ...payload, recorded: false })).toEqual({ itemId: target.itemId, manualArrivalDate: null });
      expect(mocks.prisma.productionScheduleGrindingPlanningBoardArrival.deleteMany).toHaveBeenCalledWith({
        where: { csvDashboardId: expect.any(String), siteKey: 'site-a', itemKey: target.itemId }
      });
      expect(mocks.prisma.productionScheduleGrindingPlanningBoardOverride.upsert).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('reuses the latest historical arrival without creating a duplicate and cancels all dates', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-11-07T00:00:00Z'));
      const target = items[0]!;
      const payload = { siteKey: 'site-a', itemId: target.itemId, itemRevision: target.itemRevision, overrideVersion: 0 };
      const key = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: 'site-a', itemKey: target.itemId };
      let records = ['2026-11-05', '2026-11-06'].map((date) => ({ ...key, arrivalDate: new Date(`${date}T00:00:00Z`) }));
      mocks.prisma.productionScheduleGrindingPlanningBoardArrival.findFirst.mockImplementation(async ({ where, orderBy }) => {
        if (typeof where.itemKey === 'object') expect(where).toEqual({ ...key, itemKey: { in: [key.itemKey] } });
        else expect(where).toEqual(key);
        expect(orderBy).toEqual({ arrivalDate: 'desc' });
        return [...records].sort((a, b) => b.arrivalDate.getTime() - a.arrivalDate.getTime())[0] ?? null;
      });
      mocks.prisma.productionScheduleGrindingPlanningBoardArrival.deleteMany.mockImplementation(async ({ where }) => {
        records = records.filter((record) => !Object.entries(where).every(([field, value]) => record[field as keyof typeof record] === value));
        return { count: 2 };
      });
      expect(await updateGrindingPlanningBoardArrival({ ...payload, recorded: true })).toEqual({
        itemId: target.itemId, manualArrivalDate: '2026-11-06'
      });
      expect(mocks.prisma.productionScheduleGrindingPlanningBoardArrival.upsert).not.toHaveBeenCalled();
      expect(records).toHaveLength(2);
      expect(await updateGrindingPlanningBoardArrival({ ...payload, recorded: false })).toEqual({ itemId: target.itemId, manualArrivalDate: null });
      expect(mocks.prisma.productionScheduleGrindingPlanningBoardArrival.deleteMany).toHaveBeenCalledWith({ where: key });
      expect(records).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  function splitItems() {
    const parent = items[0]!;
    const target = { ...parent, itemId: 'pieceops:a:2', parentItemId: parent.itemId };
    items = [target,
      { ...target, itemId: 'piece:a' },
      { ...target, itemId: 'piece:b', isCompleted: true },
      { ...target, itemId: 'piece:c' },
      items[1]!
    ];
    mocks.prisma.productionScheduleSessakuPiece.findMany.mockResolvedValue([{
      id: 'a', pieceSet: { fseiban: 'ORDER-A', fhincd: 'PART-A', fsigencd: '305', fkojun: '1', productNo: mocks.sourceRow.rowData.ProductNo }
    }]);
    const payload = { siteKey: 'site-a', itemId: target.itemId, itemRevision: target.itemRevision, overrideVersion: 0 };
    const scope = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: payload.siteKey };
    return { parent, target, payload, scope };
  }

  it.each([false, true])('writes the piece key instead of the parent (first process=%s)', async (firstProcess) => {
    const { target, payload, scope } = splitItems();
    if (firstProcess) {
      vi.mocked(enrichRowsWithProcessArrival).mockImplementationOnce(async (rows) => rows.map((row) => ({ ...row, arrived: false, isFirstProcess: true })));
      await updateGrindingPlanningBoardFirstProcessArrival({ ...payload, state: 'arrived' });
      expect(mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.upsert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        create: { ...scope, itemKey: target.itemId, state: 'arrived', recordedAt: expect.any(Date) }
      }));
    } else {
      await updateGrindingPlanningBoardArrival({ ...payload, recorded: true });
      expect(mocks.prisma.productionScheduleGrindingPlanningBoardArrival.upsert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        create: { ...scope, itemKey: target.itemId, arrivalDate: expect.any(Date) }
      }));
    }
  });

  it('moves the latest parent arrival to every sibling when cancelling a piece', async () => {
    const { parent, target, payload, scope } = splitItems();
    const arrivalDate = new Date('2026-11-06');
    const arrivals = mocks.prisma.productionScheduleGrindingPlanningBoardArrival;
    arrivals.findFirst.mockResolvedValueOnce({ arrivalDate }).mockResolvedValueOnce({ arrivalDate });
    expect(await updateGrindingPlanningBoardArrival({ ...payload, recorded: false }))
      .toEqual({ itemId: target.itemId, manualArrivalDate: null });
    expect(arrivals.findFirst).toHaveBeenCalledWith({
      where: { ...scope, itemKey: parent.itemId }, orderBy: { arrivalDate: 'desc' }, select: { arrivalDate: true }
    });
    expect(arrivals.createMany).toHaveBeenCalledExactlyOnceWith({
      data: ['piece:a', 'piece:b', 'piece:c'].map((itemKey) => ({ ...scope, itemKey, arrivalDate })), skipDuplicates: true
    });
    expect(arrivals.deleteMany.mock.calls).toEqual([[{ where: { ...scope, itemKey: target.itemId } }], [{ where: { ...scope, itemKey: parent.itemId } }]]);
  });

  it('moves parent first-process state and timestamp to siblings without overwriting own states', async () => {
    const { parent, target, payload, scope } = splitItems();
    const state = { state: 'excluded', recordedAt: new Date('2026-11-06') };
    const arrivals = mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival;
    arrivals.findMany.mockResolvedValueOnce([{ itemKey: parent.itemId, ...state }]);
    mocks.prisma.orderPlacementBranchState.findMany.mockResolvedValueOnce([]);
    arrivals.findUnique.mockResolvedValueOnce(state);
    vi.mocked(enrichRowsWithProcessArrival).mockImplementationOnce(async (rows) => rows.map((row) => ({ ...row, arrived: false, isFirstProcess: true })));
    expect(await updateGrindingPlanningBoardFirstProcessArrival({ ...payload, state: null }))
      .toEqual({ itemId: target.itemId, firstProcessState: null });
    expect(arrivals.findUnique).toHaveBeenCalledWith({
      where: { csvDashboardId_siteKey_itemKey: { ...scope, itemKey: parent.itemId } }, select: { state: true, recordedAt: true }
    });
    expect(arrivals.createMany).toHaveBeenCalledExactlyOnceWith({
      data: ['piece:a', 'piece:b', 'piece:c'].map((itemKey) => ({ ...scope, itemKey, ...state })), skipDuplicates: true
    });
    expect(arrivals.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { ...scope, itemKey: { in: ['piece:a', 'piece:b', 'piece:c'] }, recordedAt: { lt: state.recordedAt } }, data: state
    });
    expect(arrivals.deleteMany.mock.calls).toEqual([[{ where: { ...scope, itemKey: target.itemId } }], [{ where: { ...scope, itemKey: parent.itemId } }]]);
  });

  it.each(['arrived', 'excluded', null] as const)('persists first-process state %s with locks and no arrival date', async (state) => {
    vi.mocked(enrichRowsWithProcessArrival).mockImplementationOnce(async (rows) => rows.map((row) => ({ ...row, arrived: true, isFirstProcess: true })));
    const target = items[0]!;
    const before = Date.now();
    const result = await updateGrindingPlanningBoardFirstProcessArrival({ siteKey: 'site-a', itemId: target.itemId,
      itemRevision: target.itemRevision, overrideVersion: 0, state });
    expect(result).toEqual({ itemId: target.itemId, firstProcessState: state });
    expect(mocks.acquireParentRowLocks).toHaveBeenCalledExactlyOnceWith(mocks.prisma, [target.sourceRowId]);
    const key = { csvDashboardId: expect.any(String), siteKey: 'site-a', itemKey: target.itemId };
    if (state) {
      const data = { state, recordedAt: expect.any(Date) };
      expect(mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.upsert).toHaveBeenCalledWith({
        where: { csvDashboardId_siteKey_itemKey: key }, create: { ...key, ...data }, update: data
      });
      expect(mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.upsert.mock.calls[0][0].update.recordedAt.getTime()).toBeGreaterThanOrEqual(before);
    } else expect(mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.deleteMany).toHaveBeenCalledWith({ where: key });
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardArrival.upsert).not.toHaveBeenCalled();
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardOverride.upsert).not.toHaveBeenCalled();
  });

  it.each(['revision', 'version', 'completed', 'missing', 'invalid', 'later'] as const)('rejects %s first-process writes before persistence', async (guard) => {
    const target = items[0]!;
    if (guard === 'completed') target.isCompleted = true;
    if (guard === 'missing') items = [];
    vi.mocked(enrichRowsWithProcessArrival).mockImplementationOnce(async (rows) => rows.map((row) => ({ ...row, arrived: true, isFirstProcess: false })));
    await expect(updateGrindingPlanningBoardFirstProcessArrival({ siteKey: 'site-a', state: 'arrived',
      itemId: guard === 'invalid' ? 'bad-id' : target.itemId,
      itemRevision: guard === 'revision' ? 'stale' : target.itemRevision, overrideVersion: guard === 'version' ? 99 : 0
    })).rejects.toMatchObject({ code: guard === 'invalid' ? 'INVALID_ITEM_ID' : guard === 'completed' ? 'COMPLETED_ITEM' : guard === 'later' ? 'NOT_FIRST_PROCESS' : 'STALE_PLANNING_BOARD_ITEM' });
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.upsert).not.toHaveBeenCalled();
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.deleteMany).not.toHaveBeenCalled();
    vi.mocked(enrichRowsWithProcessArrival).mockReset().mockImplementation(async (rows) => rows.map((row) => ({ ...row, arrived: true })));
  });

  it.each(['revision', 'version', 'completed', 'missing', 'invalid'] as const)('rejects %s arrival writes before persistence', async (guard) => {
    const target = items[0]!;
    if (guard === 'completed') target.isCompleted = true;
    if (guard === 'missing') items = [];
    await expect(updateGrindingPlanningBoardArrival({ siteKey: 'site-a', recorded: true,
      itemId: guard === 'invalid' ? 'bad-id' : target.itemId,
      itemRevision: guard === 'revision' ? 'stale' : target.itemRevision, overrideVersion: guard === 'version' ? 99 : 0
    })).rejects.toMatchObject({ code: guard === 'invalid' ? 'INVALID_ITEM_ID' : guard === 'completed' ? 'COMPLETED_ITEM' : 'STALE_PLANNING_BOARD_ITEM' });
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardArrival.upsert).not.toHaveBeenCalled();
  });

  it('drag reorders the full pane without duplicate ranks and keeps a hidden leading row in place', async () => {
    const { $transaction, ...transactionClient } = mocks.prisma;
    $transaction.mockImplementationOnce(async (callback: (client: typeof transactionClient) => Promise<unknown>) => callback(transactionClient));
    const hidden = { ...items[0]!, itemId: 'hidden-parent', alternateRank: 1, productNo: '1', processOrder: '5', arrived: false };
    items = items.map((item, index) => ({ ...item, alternateRank: index + 2, productNo: '1', processOrder: String(index * 10 + 10) }));
    const [target, source] = items;
    items.push(hidden);
    const result = await updateGrindingPlanningBoardResourceOrder({ siteKey: 'site-a', sourceRevision: revision,
      itemId: source!.itemId, itemRevision: source!.itemRevision, targetItemId: target!.itemId, targetItemRevision: target!.itemRevision,
      placement: 'before' });
    expect(result.items.map((item) => item.itemId)).toEqual([hidden.itemId, source!.itemId, target!.itemId]);
    expect(result.items.map((item) => item.alternateRank)).toEqual([1, 2, 3]);
    expect(new Set(result.items.map((item) => item.alternateRank)).size).toBe(3);
    expect(orderCalls()).toHaveLength(2);
    expect(orderCalls()[0]!.args[0].join(' ')).toBe('SET LOCAL jit = off');
    expect(orderCalls().some(({ args }) => String(args[0]).includes('pg_advisory_xact_lock'))).toBe(false);
    expect($transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { isolationLevel: 'ReadCommitted', timeout: 30000, maxWait: 15000 });
    const winnerQueries = mocks.prisma.$queryRaw.mock.calls.filter(([query]) => JSON.stringify(query).includes('rowData'));
    expect(winnerQueries).toHaveLength(1); // one FSEIBAN-scoped winner read; no dashboard-wide winner materialization
    expect(winnerQueries[0]![0]).toMatchObject({ values: expect.arrayContaining([['ORDER-A']]) });

    expect(result.items.find((item) => item.itemId === hidden.itemId)?.alternateRank).toBe(hidden.alternateRank);
    expect(writeRanks).toHaveBeenCalledOnce();
    expect(writeRanks.mock.calls[0]![0].values[4]).toEqual([source!.itemId, target!.itemId]); // the hidden row already has rank 1
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardOverride.upsert).not.toHaveBeenCalled();
  });

  it.each(['drag', 'bulk'] as const)('preserves the slot of a seiban hidden by scheduleSource during %s', async (method) => {
    const hiddenRow = { ...mocks.sourceRow, id: 'hidden-row', rowData: { ...mocks.sourceRow.rowData, FSEIBAN: 'HIDDEN' } };
    const hidden = { ...items[0]!, sourceRowId: hiddenRow.id, fseiban: 'HIDDEN',
      itemId: mocks.buildGrindingPlanningBoardRowItemId(hiddenRow.rowData), alternateRank: 2 };
    items = items.map((item, index) => ({ ...item, alternateRank: index * 2 + 1 }));
    const [target, source] = items;
    items.push(hidden);
    const state = { ...mocks.state, seibanOrder: ['ORDER-A', 'HIDDEN'] };
    const sourceRevision = JSON.stringify({ boardVersion: state.version,
      orderHash: createHash('sha256').update(JSON.stringify([state.seibanOrder, state.seibanOrder])).digest('hex') });
    mocks.prisma.productionScheduleGrindingPlanningBoardState.findUnique.mockResolvedValue(state);
    mockProcesses(state.seibanOrder);
    mocks.listKinds.mockResolvedValue(new Map([['ORDER-A', ['D_COMPANY']], ['HIDDEN', ['INTERNAL']]]));
    const read = mocks.prisma.$queryRaw.getMockImplementation()!;
    mocks.prisma.$queryRaw.mockImplementation(async (...args) => {
      const query = Array.isArray(args[0]) ? args[0].join(' ') : JSON.stringify(args[0]);
      if (query.includes('ProductionScheduleGrindingPlanningBoardTestBar')) return [];
      if (query.includes('ProductionScheduleGrindingPlanningBoardState')) return [state];
      const result = await read(...args);
      return query.includes('rowData') || (query.includes('CsvDashboardRow') && query.includes('FOR NO KEY UPDATE')) ? [...result, hiddenRow] : result;
    });
    const project = mocks.projectGrindingPlanningBoard.getMockImplementation()!;
    mocks.projectGrindingPlanningBoard.mockImplementation((params) => ({
      allItems: project(params).allItems.filter((item: { sourceRowId: string }) => params.rows.some((row: { id: string }) => row.id === item.sourceRowId))
    }));
    const result = method === 'drag'
      ? await updateGrindingPlanningBoardResourceOrder({ siteKey: 'site-a', scheduleSource: 'dCompany', sourceRevision,
        itemId: source!.itemId, itemRevision: source!.itemRevision, targetItemId: target!.itemId, targetItemRevision: target!.itemRevision, placement: 'before' })
      : await updateGrindingPlanningBoardResourceOrderBulk({ siteKey: 'site-a', scheduleSource: 'dCompany', sourceRevision, resourceCd: '305',
        items: [source!, target!].map((item) => ({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: 0 })) });
    expect(result.items.map((item) => item.itemId)).toEqual([source!.itemId, target!.itemId]);
    expect(writeRanks).toHaveBeenCalledOnce();
    const { values } = writeRanks.mock.calls[0]![0];
    expect(values[4]).toEqual([source!.itemId, target!.itemId]);
    expect(values[13]).toEqual([1, 3]); // the hidden row keeps rank 2 between them
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardState.update).not.toHaveBeenCalled();
    expect(state.seibanOrder).toEqual(['ORDER-A', 'HIDDEN']);
  });

  it('creates only a pin with null override semantics and returns the acknowledged item', async () => {
    const payload = request();
    const result = await updateGrindingPlanningBoardPins({ siteKey: 'site-a', sourceRevision: payload.sourceRevision, items: [payload.items[0]!], pinned: true });
    expect(result.items[0]).toMatchObject({ orderPinned: true, version: 1 });
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardOverride.upsert).toHaveBeenCalledWith({
      where: { csvDashboardId_siteKey_itemKey: { csvDashboardId: expect.any(String), siteKey: 'site-a', itemKey: payload.items[0]!.itemId } },
      create: expect.objectContaining({ orderPinned: true, overrideResourceCd: null, overrideDueDate: null, dueDateCleared: null, alternateRank: null, specialDueKind: null, specialDueExpiresAt: null }),
      update: expect.objectContaining({ orderPinned: true, version: { increment: 1 } })
    });
    expect(mocks.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'ReadCommitted', timeout: 30000, maxWait: 15000 });
  });
  it('does not create an override for an already unpinned item', async () => {
    await updateGrindingPlanningBoardPins({ ...request(), pinned: false });
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardOverride.upsert).not.toHaveBeenCalled();
  });
  it('unpins without changing other overrides and resource-order writes preserve pins', async () => {
    const previous = { itemKey: items[0]!.itemId, version: 0, orderPinned: true, entered: true, overrideResourceCd: '305',
      overrideDueDate: new Date('2026-10-19'), overrideDueDateSetAt: new Date('2026-10-18T01:00:00Z'), dueDateCleared: false, alternateRank: 7,
      specialDueKind: null, specialDueExpiresAt: null };
    mocks.prisma.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([previous]);
    // The mocked projection leaves the revision unchanged for the current override.
    mocks.projectGrindingPlanningBoard.mockReturnValue({ allItems: items });
    const payload = request();
    await updateGrindingPlanningBoardPins({ ...payload, items: [payload.items[1]!], pinned: false });
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardOverride.upsert).toHaveBeenLastCalledWith(expect.objectContaining({
      update: { orderPinned: false, entered: true, overrideResourceCd: '305', overrideDueDate: previous.overrideDueDate,
        overrideDueDateSetAt: previous.overrideDueDateSetAt, dueDateCleared: false,
        alternateRank: 7, specialDueKind: null, specialDueExpiresAt: null, version: { increment: 1 } }
    }));
    await updateGrindingPlanningBoardResourceOrderBulk(payload);
    expect(writeRanks).toHaveBeenCalledOnce();
    const { values } = writeRanks.mock.calls[0]![0];
    expect(values.slice(4, 11)).toEqual([
      payload.items.map((item) => item.itemId), [null, '305'], [null, previous.overrideDueDate.toISOString()],
      [null, previous.overrideDueDateSetAt.toISOString()], [null, false], [false, true], [false, true]
    ]);
  });
  it.each(['itemRevision', 'overrideVersion', 'completed', 'duplicate'] as const)('rejects invalid pins (%s) before any write', async (failure) => {
    const payload = { ...request(), pinned: true };
    if (failure === 'itemRevision') payload.items[0]!.itemRevision = 'stale';
    if (failure === 'overrideVersion') payload.items[0]!.overrideVersion = 99;
    if (failure === 'completed') items[0]!.isCompleted = true;
    if (failure === 'duplicate') payload.items[1] = payload.items[0]!;
    await expect(updateGrindingPlanningBoardPins(payload)).rejects.toMatchObject({ statusCode: failure === 'duplicate' ? 400 : 409 });
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardOverride.upsert).not.toHaveBeenCalled();
  });
  it('assigns ordinary row ranks in one ReadCommitted transaction and returns ordered revisions', async () => {
    const payload = request();
    const result = await updateGrindingPlanningBoardResourceOrderBulk(payload);
    expect(mocks.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'ReadCommitted', timeout: 30000, maxWait: 15000 });
    expect(result.sourceRevision).toBe(revision);
    expect(result.items.map((item) => item.itemId)).toEqual(payload.items.map((item) => item.itemId));
    expect(result.items.map((item) => item.alternateRank)).toEqual([1, 2]);
    expect(result.items.every((item) => item.version === 1 && item.itemRevision.startsWith('saved-'))).toBe(true);
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardOverride.upsert).not.toHaveBeenCalled();
    expect(writeRanks).toHaveBeenCalledOnce();
    const { sql, values } = writeRanks.mock.calls[0]![0];
    expect(values[4]).toEqual(payload.items.map((item) => item.itemId));
    expect(values[13]).toEqual([1, 2]);
    expect(sql).toContain('FROM unnest(');
    expect(sql).toContain('ON CONFLICT ("csvDashboardId", "siteKey", "itemKey") DO UPDATE SET');
    expect(sql).toContain('"version" = "ProductionScheduleGrindingPlanningBoardOverride"."version" + 1');
    expect(values[1]).toBeInstanceOf(Date);
    expect(sql).not.toContain('RETURNING');
    const reads = mocks.prisma.productionScheduleGrindingPlanningBoardOverride.findMany.mock.invocationCallOrder;
    expect(reads.filter((order) => order > writeRanks.mock.invocationCallOrder[0]!)).toHaveLength(1);
    expect(mocks.acquireParentRowLock).not.toHaveBeenCalled();
  });
  it('locks multiple parents with one SQL call in sorted row order', async () => {
    await updateGrindingPlanningBoardResourceOrderBulk(request());
    expect(orderCalls()).toHaveLength(1);
    expect(writeRanks).toHaveBeenCalledOnce();
    const parentLocks = mocks.prisma.$queryRaw.mock.calls.filter(([sql]) => Array.isArray(sql) && sql.join(' ').includes('FOR NO KEY UPDATE') && sql.join(' ').includes('CsvDashboardRow'));
    expect(parentLocks).toHaveLength(1);
    const [sql, dashboardId, rowIds] = parentLocks[0]!;
    expect(sql.join(' ')).toBe('SELECT "id" FROM "CsvDashboardRow" WHERE "csvDashboardId" =   AND "id" = ANY( ::text[]) ORDER BY "id" FOR NO KEY UPDATE');
    expect(dashboardId).toBe(PRODUCTION_SCHEDULE_DASHBOARD_ID);
    expect(rowIds).toEqual(['source-row-1', 'source-row-2']);
    const stateLockIndex = mocks.prisma.$queryRaw.mock.calls.findIndex(([query]) => Array.isArray(query) && query.join(' ').includes('FOR UPDATE') && query.join(' ').includes('ProductionScheduleGrindingPlanningBoardState'));
    const stateLockOrder = mocks.prisma.$queryRaw.mock.invocationCallOrder[stateLockIndex]!;
    const rowLockOrder = mocks.prisma.$queryRaw.mock.invocationCallOrder[mocks.prisma.$queryRaw.mock.calls.indexOf(parentLocks[0]!)]!;
    expect(stateLockOrder).toBeLessThan(rowLockOrder);
    expect(rowLockOrder).toBeLessThan(orderCalls()[0]!.order!);
  });
  it.each(['source-row-1', 'source-row-2'])('returns the existing 409 when parent %s disappears before locking', async (missingId) => {
    const read = mocks.prisma.$queryRaw.getMockImplementation()!;
    mocks.prisma.$queryRaw.mockImplementation(async (...args) => {
      const rows = await read(...args);
      const query = Array.isArray(args[0]) ? args[0].join(' ') : JSON.stringify(args[0]);
      return query.includes('CsvDashboardRow') && query.includes('FOR NO KEY UPDATE') ? rows.filter((row: { id: string }) => row.id !== missingId) : rows;
    });
    await expect(updateGrindingPlanningBoardResourceOrderBulk(request())).rejects.toMatchObject({
      statusCode: 409, code: 'STALE_PLANNING_BOARD_ITEM', message: '元行が消滅しています。再読み込みしてください'
    });
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardOverride.upsert).not.toHaveBeenCalled();
    expect(writeRanks).not.toHaveBeenCalled();
  });
  it.each(['resource', 'itemRevision', 'overrideVersion', 'sourceRevision', 'completed'] as const)('rejects %s before any rank is written', async (failure) => {
    const payload = request();
    if (failure === 'resource') payload.resourceCd = '581';
    if (failure === 'sourceRevision') payload.sourceRevision = 'stale';
    if (failure === 'itemRevision') payload.items[1]!.itemRevision = 'stale';
    if (failure === 'overrideVersion') payload.items[1]!.overrideVersion = 99;
    if (failure === 'completed') items[0]!.isCompleted = true;
    await expect(updateGrindingPlanningBoardResourceOrderBulk(payload)).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.prisma.productionScheduleGrindingPlanningBoardOverride.upsert).not.toHaveBeenCalled();
    expect(writeRanks).not.toHaveBeenCalled();
  });
  it('rejects duplicate items before a transaction', async () => {
    const payload = request(); payload.items[1] = payload.items[0]!;
    await expect(updateGrindingPlanningBoardResourceOrderBulk(payload)).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });
});
