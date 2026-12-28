import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Prisma } from '@prisma/client';
import type { GrindingPlanningBoardItem, GrindingPlanningBoardResponse } from '@raspi-system/shared-types';

import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { buildFkojunstMailStatusKey } from '../fkojunst-mail-status-key.js';
import { refreshSupersededProductionScheduleRows } from '../superseded-order-marker.js';
import { ciWorkerDatabaseUrl } from '../../../test/ci-worker-database.js';

/**
 * This file intentionally has no localhost/database fallback. The production
 * schedule dashboard is shared by many tests and must never be modified by an
 * integration run that did not opt into an isolated database. In CI, each
 * Vitest worker owns `borrow_return_w<id>` (API_TEST_DB_PER_WORKER), which is
 * isolated enough; the same rule as sessaku-pieces.integration.test.ts.
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl() || '';
const databaseName = (() => {
  try {
    return new URL(testDatabaseUrl).pathname.replace(/^\//, '').split('?')[0] ?? '';
  } catch {
    return '';
  }
})();
const hasDedicatedDatabase = Boolean(testDatabaseUrl) && !['borrow_return', 'postgres', 'template1'].includes(databaseName);
const originalDatabaseUrl = process.env.DATABASE_URL;

type PrismaClient = import('@prisma/client').PrismaClient;
type BoardService = typeof import('../grinding-planning-board.service.js');
type CandidateService = typeof import('../grinding-planning-board-seiban-candidates.service.js');
type SnapshotStore = ReturnType<typeof import('../leaderboard/leaderboard-shell-snapshot.store.js').createInMemoryLeaderboardShellSnapshotStore>;

let dbClient: PrismaClient | undefined;
let boardService: BoardService | undefined;
let candidateService: CandidateService | undefined;
let createSnapshotStore: typeof import('../leaderboard/leaderboard-shell-snapshot.store.js').createInMemoryLeaderboardShellSnapshotStore | undefined;

if (hasDedicatedDatabase) {
  process.env.DATABASE_URL = testDatabaseUrl;
  ({ prisma: dbClient } = await import('../../../lib/prisma.js'));
  boardService = await import('../grinding-planning-board.service.js');
  candidateService = await import('../grinding-planning-board-seiban-candidates.service.js');
  ({ createInMemoryLeaderboardShellSnapshotStore: createSnapshotStore } = await import('../leaderboard/leaderboard-shell-snapshot.store.js'));
}

const describeIntegration = hasDedicatedDatabase ? describe : describe.skip;

function db(): PrismaClient {
  if (!dbClient) throw new Error('TEST_DATABASE_URL must point to a dedicated database');
  return dbClient;
}

function service(): BoardService {
  if (!boardService) throw new Error('TEST_DATABASE_URL must point to a dedicated database');
  return boardService;
}

function snapshotStore(): SnapshotStore {
  if (!createSnapshotStore) throw new Error('TEST_DATABASE_URL must point to a dedicated database');
  return createSnapshotStore({ defaultTtlMs: 60_000 });
}

function candidates(): CandidateService {
  if (!candidateService) throw new Error('TEST_DATABASE_URL must point to a dedicated database');
  return candidateService;
}

type RowSpec = {
  fseiban: string;
  fhincd?: string;
  fhinmei?: string;
  resourceCd?: string;
  processOrder?: string;
  productNo?: string;
  dueDate?: string;
  requiredMinutes?: string | null;
  plannedQuantity?: number | null;
  completed?: boolean;
  externallyCompleted?: boolean;
  rank?: number;
  splitQuantity?: number;
};

type Fixture = {
  prefix: string;
  siteKey: string;
  rowIds: string[];
  seibans: string[];
  splitIds: string[];
  resourceNames: string[];
};

const fixtures: Fixture[] = [];

async function ensureDashboard(): Promise<void> {
  await db().csvDashboard.upsert({
    where: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID },
    create: {
      id: PRODUCTION_SCHEDULE_DASHBOARD_ID,
      name: 'grinding-planning-board-integration',
      columnDefinitions: [],
      templateType: 'TABLE',
      templateConfig: {},
      ingestMode: 'DEDUP',
      dedupKeyColumns: ['FSEIBAN', 'FHINCD', 'FSIGENCD', 'FKOJUN'],
      enabled: true
    },
    update: {}
  });
}

async function createFixture(): Promise<Fixture> {
  const prefix = `grinding-board-it-${randomUUID()}`;
  const fixture: Fixture = {
    prefix,
    siteKey: `${prefix}-site`,
    rowIds: [],
    seibans: [],
    splitIds: [],
    resourceNames: [`${prefix}-305`, `${prefix}-581`, `${prefix}-1`]
  };
  await db().productionScheduleResourceMaster.createMany({
    data: [
      { resourceCd: '305', resourceName: fixture.resourceNames[0]!, resourceClassCd: 'M02', resourceGroupCd: 'IT' },
      { resourceCd: '581', resourceName: fixture.resourceNames[1]!, resourceClassCd: 'M02', resourceGroupCd: 'IT' },
      { resourceCd: '1', resourceName: fixture.resourceNames[2]!, resourceClassCd: 'M02', resourceGroupCd: 'IT' }
    ]
  });
  fixtures.push(fixture);
  return fixture;
}

function rowData(spec: RowSpec, index: number): Record<string, string> {
  return {
    FSEIBAN: spec.fseiban,
    FHINCD: spec.fhincd ?? `PART-${index}`,
    FSIGENCD: spec.resourceCd ?? '305',
    FKOJUN: spec.processOrder ?? String(index + 1),
    ProductNo: spec.productNo ?? String(index + 1),
    FHINMEI: spec.fhinmei ?? 'integration part',
    FSIGENSHOYORYO: spec.requiredMinutes === undefined ? '30' : spec.requiredMinutes ?? ''
  };
}

async function seedBoard(fixture: Fixture) {
  await db().productionScheduleGrindingPlanningBoardState.create({
    data: {
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: fixture.siteKey,
      seibanOrder: fixture.seibans, uncheckedFseibans: [], alternatePartKeys: []
    }
  });
}

async function addRows(fixture: Fixture, specs: readonly RowSpec[]): Promise<string[]> {
  for (const spec of specs) {
    if (!fixture.seibans.includes(spec.fseiban)) fixture.seibans.push(spec.fseiban);
  }
  const rows: Array<{ id: string; data: Record<string, string>; spec: RowSpec }> = [];
  for (const [index, spec] of specs.entries()) {
    const data = rowData(spec, index);
    const row = await db().csvDashboardRow.create({
      data: {
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        occurredAt: new Date('2026-09-09T00:00:00.000Z'),
        dataHash: `${fixture.prefix}-${index}-${randomUUID()}`,
        rowData: data
      },
      select: { id: true }
    });
    rows.push({ id: row.id, data, spec });
    fixture.rowIds.push(row.id);
  }

  if (rows.length > 0) {
    await db().productionScheduleOrderSupplement.createMany({
      data: rows.map(({ id, data, spec }) => ({
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        csvDashboardRowId: id,
        // The production table allows the same numeric ProductNo to recur in
        // different source imports. Keep parallel fixtures independent from
        // the source-import uniqueness key without changing winner identity.
        sourceCsvDashboardId: fixture.prefix,
        productNo: data.ProductNo!,
        resourceCd: data.FSIGENCD!,
        processOrder: data.FKOJUN!,
        plannedQuantity: spec.plannedQuantity === undefined ? 5 : spec.plannedQuantity,
        plannedEndDate: new Date(`${spec.dueDate ?? '2026-09-20'}T00:00:00.000Z`)
      }))
    });
    await db().productionScheduleRowNote.createMany({
      data: rows.map(({ id, spec }) => ({
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        csvDashboardRowId: id,
        note: 'integration fixture',
        dueDate: new Date(`${spec.dueDate ?? '2026-09-20'}T00:00:00.000Z`)
      }))
    });

    if (fixture.rowIds.length === rows.length) await seedBoard(fixture);
  }

  for (const { id, data, spec } of rows) {
    if (spec.rank !== undefined) {
      await db().productionScheduleOrderAssignment.create({
        data: {
          csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
          csvDashboardRowId: id,
          location: fixture.siteKey,
          siteKey: fixture.siteKey,
          resourceCd: data.FSIGENCD!,
          orderNumber: spec.rank
        }
      });
    }
    if (spec.completed) {
      await db().productionScheduleProgress.create({
        data: { csvDashboardRowId: id, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, isCompleted: true }
      });
    }
    if (spec.externallyCompleted) {
      await db().productionScheduleExternalCompletion.create({
        data: { csvDashboardRowId: id, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, isExternallyCompleted: true }
      });
    }
    if (spec.splitQuantity !== undefined) {
      const split = await db().productionScheduleOrderSplit.create({
        data: {
          csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
          parentCsvDashboardRowId: id,
          splitNo: 1,
          splitQuantity: spec.splitQuantity,
          dueDate: new Date(`${spec.dueDate ?? '2026-09-20'}T00:00:00.000Z`)
        },
        select: { id: true }
      });
      fixture.splitIds.push(split.id);
    }
  }
  return rows.map(({ id }) => id);
}

async function cleanupFixture(fixture: Fixture): Promise<void> {
  await db().productionScheduleGrindingPlanningBoardTestBar.deleteMany({ where: { siteKey: fixture.siteKey } });
  await db().productionScheduleGrindingPlanningBoardResourceCapacity.deleteMany({ where: { siteKey: fixture.siteKey } });
  await db().productionScheduleSessakuPieceAuditLog.deleteMany({ where: { fseiban: { in: fixture.seibans } } });
  await db().productionScheduleSessakuPieceSet.deleteMany({ where: { fseiban: { in: fixture.seibans } } });
  await db().productionScheduleSessakuPieceHistory.deleteMany({ where: { fseiban: { in: fixture.seibans } } });
  await db().productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: { siteKey: fixture.siteKey } });
  await db().productionScheduleGrindingPlanningBoardState.deleteMany({ where: { siteKey: fixture.siteKey } });
  if (fixture.splitIds.length > 0) {
    await db().productionScheduleOrderSplitAssignment.deleteMany({ where: { splitId: { in: fixture.splitIds } } });
    await db().productionScheduleOrderSplit.deleteMany({ where: { id: { in: fixture.splitIds } } });
  }
  if (fixture.rowIds.length > 0) {
    const where = { csvDashboardRowId: { in: fixture.rowIds } };
    await db().productionScheduleProgress.deleteMany({ where });
    await db().productionScheduleExternalCompletion.deleteMany({ where });
    await db().productionScheduleSeibanDueDate.deleteMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: { in: fixture.seibans } } });
    await db().productionScheduleRowNote.deleteMany({ where });
    await db().productionScheduleOrderSupplement.deleteMany({ where });
    await db().productionScheduleOrderAssignment.deleteMany({ where });
    await db().csvDashboardRow.deleteMany({ where: { id: { in: fixture.rowIds } } });
  }
  await db().kioskProductionScheduleSearchState.deleteMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, location: fixture.siteKey }
  });
  await db().productionScheduleResourceMaster.deleteMany({ where: { resourceName: { in: fixture.resourceNames } } });
}

function boardItem(response: GrindingPlanningBoardResponse, predicate: (item: GrindingPlanningBoardItem) => boolean): GrindingPlanningBoardItem {
  const item = response.items.find(predicate);
  if (!item) throw new Error(`fixture item not found in board response: ${JSON.stringify(response.items)}`);
  return item;
}

async function boardFor(fixture: Fixture, options: Partial<Parameters<BoardService['getGrindingPlanningBoard']>[0]> = {}): Promise<GrindingPlanningBoardResponse> {
  return service().getGrindingPlanningBoard({
    siteKey: fixture.siteKey,
    category: 'grinding',
    view: 'seiban',
    pageSize: 160,
    ...options
  });
}

async function updateItem(fixture: Fixture, item: GrindingPlanningBoardItem, options: { resourceCd?: string | null; due?: { kind: 'date'; date: string } | { kind: 'offsetDays'; days: number } | { kind: 'restore' }; alternateRank?: number | null; specialDue?: 'today' | 'overnight' | null }, sourceRevision: string) {
  return service().updateGrindingPlanningBoardOverrides({
    siteKey: fixture.siteKey,
    sourceRevision,
    items: [{ itemId: item.itemId, itemRevision: item.itemRevision, ...options }]
  });
}

describeIntegration('grinding planning board service real Postgres integration', () => {
  beforeEach(async () => {
    await ensureDashboard();
  });

  afterEach(async () => {
    while (fixtures.length > 0) {
      const fixture = fixtures.pop();
      if (fixture) await cleanupFixture(fixture);
    }
  });

  afterAll(async () => {
    await dbClient?.$disconnect();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  });


  it.each(['edits', 'presence', 'transactions', 'random', 'general', 'dCompany', 'registration'] as const)(
    'matches every cold page and conditional hash across %s', async scenario => {
      const { compareIncrementalBoard } = await import('./planning-source-comparison.js');
      const f = await createFixture();
      const a = randomUUID().slice(0, 12);
      const b = randomUUID().slice(0, 12);
      if (scenario === 'registration') {
        await addRows(f, Array.from({ length: 4 }, () => ({ fseiban: randomUUID().slice(0, 12) })));
      } else {
        await addRows(f, [{ fseiban: a, fhincd: a }, { fseiban: b }, { fseiban: a }, { fseiban: b }]);
      }
      await compareIncrementalBoard(db(), f, snapshotStore, scenario);
    });

  it('matches legacy winner SQL IDs, order and every hydrate field after bounded in-memory intersection', async () => {
    const f = await createFixture();
    const [loser, winner, other, progress] = await addRows(f, [
      { fseiban: `${f.prefix}-A`, fhincd: 'PART-A', processOrder: '1', productNo: '1' },
      { fseiban: `${f.prefix}-A`, fhincd: 'PART-A', processOrder: '1', productNo: '2', completed: true, splitQuantity: 2 },
      { fseiban: `${f.prefix}-B`, fhincd: 'PART-B', processOrder: '1', productNo: '3' },
      { fseiban: `${f.prefix}-A`, fhincd: 'PART-C', processOrder: '2', productNo: '1', resourceCd: '100' }
    ]);
    // The old number (ProductNo 1) has process state X: it is marked superseded and hidden; the new number (2) stays visible.
    await refreshSupersededProductionScheduleRows(db(), { statusByKey: new Map([[buildFkojunstMailStatusKey({ fkojun: '1', fkoteicd: '305', fsezono: '1' }), 'X']]) });
    const { Prisma } = await import('@prisma/client');
    const { buildProductionScheduleLeaderboardMaterializedWinners } = await import('../row-resolver/max-product-no-winner-materialization.js');
    const { prepareProductionScheduleDashboardFilters } = await import('../production-schedule-query/filters.js');
    const { fetchLeaderboardPlanningScopedParentRowIds } = await import('../leaderboard/leaderboard-row-selection.service.js');
    const { fetchLeaderboardScheduleHydratedRowsOrderedByIds } = await import('../leaderboard/leaderboard-shell-hydrate.service.js');
    const { baseWhere, winnerRowIds } = await buildProductionScheduleLeaderboardMaterializedWinners(db());
    const dashboardWhere = Prisma.sql`"CsvDashboardRow"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}`;
    expect(winnerRowIds.has(loser!)).toBe(false);
    expect(winnerRowIds.has(winner!)).toBe(true);

    for (const resourceCategory of ['grinding', undefined] as const) {
      const filters = await prepareProductionScheduleDashboardFilters({
        queryText: '', productNos: [], resourceCds: [], assignedOnlyCds: [], resourceCategory,
        hasNoteOnly: false, hasDueDateOnly: false, allowResourceOnly: true,
        locationKey: f.siteKey, siteKey: f.siteKey, planningFseibans: f.seibans
      });
      if (filters.kind === 'blocked_empty_search') throw new Error('fixture scope must be searchable');
      const legacyIds = await fetchLeaderboardPlanningScopedParentRowIds({
        leaderboardMaterializedBaseWhere: baseWhere, queryWhere: filters.queryWhere, completionFilter: 'all'
      });
      const boundedIds = await fetchLeaderboardPlanningScopedParentRowIds({
        leaderboardMaterializedBaseWhere: dashboardWhere, winnerRowIds, queryWhere: filters.queryWhere, completionFilter: 'all'
      });
      expect(boundedIds).toEqual(legacyIds);
      expect(boundedIds).toEqual((resourceCategory ? [winner!, other!] : [winner!, other!, progress!]).sort());
      expect(boundedIds).not.toContain(loser);
      // Exercise identity and planning hydration with caches disabled.
      for (const shape of [{}, { includePlanningDetails: true }]) {
        const hydrate = (where: Prisma.Sql, orderedRowIds: string[]) => fetchLeaderboardScheduleHydratedRowsOrderedByIds({
          ...shape, orderedRowIds, locationKey: f.siteKey, siteScopedGlobalRankLocation: f.siteKey,
          leaderboardMaterializedBaseWhere: where, leaderboardShellListWhere: where,
          includeRank: false, maxRows: orderedRowIds.length
        });
        const legacy = await hydrate(baseWhere, legacyIds);
        const bounded = await hydrate(dashboardWhere, boundedIds);
        expect(JSON.stringify(bounded)).toBe(JSON.stringify(legacy));
      }
    }
  });

  it('reuses first pages and observes CSV, progress, and other-terminal overrides on the next read', async () => {
    const f = await createFixture();
    await addRows(f, [{ fseiban: `${f.prefix}-ORDER`, fhincd: 'PART-A' }, { fseiban: `${f.prefix}-ORDER`, fhincd: 'PART-B' }]);
    const store = snapshotStore();
    const options = { snapshotStore: store, completionFilter: 'incomplete' as const };
    const first = await boardFor(f, options);
    expect(await boardFor(f, options)).toEqual({ ...first, snapshotId: expect.any(String) });
    const rowId = f.rowIds[0]!;
    const original = await db().csvDashboardRow.findUniqueOrThrow({ where: { id: rowId } });
    await db().csvDashboardRow.update({ where: { id: rowId }, data: { rowData: { ...(original.rowData as Record<string, string>), FHINMEI: 'changed CSV part' } } });
    const csvChanged = await boardFor(f, options);
    expect(csvChanged.snapshotId).not.toBe(first.snapshotId);
    expect(csvChanged.items.find((item) => item.sourceRowId === rowId)?.fhinmei).toBe('changed CSV part');
    await db().productionScheduleProgress.create({ data: { csvDashboardRowId: rowId, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, isCompleted: true } });
    const progressChanged = await boardFor(f, options);
    expect(progressChanged.items).toHaveLength(1);
    expect(Object.values(progressChanged.seibanProgress!)[0]).toMatchObject({ completed: 1, total: 2 });
    await updateItem(f, progressChanged.items[0]!, { resourceCd: '581' }, progressChanged.sourceRevision);
    const overridden = await boardFor(f, options);
    expect(overridden.items[0]?.effectiveResourceCd).toBe('581');
    expect(overridden.snapshotId).not.toBe(progressChanged.snapshotId);
    expect(await boardFor(f, options)).toEqual({ ...overridden, snapshotId: expect.any(String) });
  });

  it.each(['manual', 'external', 'piece', 'op range', 'source change'] as const)('clears the mount and records a blink only on completion via %s', async (cause) => {
    const fixture = await createFixture();
    const fseiban = `${fixture.prefix}-BLINK`;
    const [sourceRowId] = await addRows(fixture, [{ fseiban, fhincd: 'PART-A', resourceCd: '700', processOrder: '1', productNo: '1' }]);
    const row = { csvDashboardRowId: sourceRowId!, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID };
    const key = { sourceRowId: sourceRowId!, itemKey: 'test-mount' };
    const where = { sourceRowId_itemKey: key };
    await db().$transaction(async (tx) => {
      const piece = cause === 'piece' || cause === 'op range'
        ? (await tx.productionScheduleSessakuPieceSet.create({
          data: { csvDashboardId: row.csvDashboardId, fseiban, fhincd: 'PART-A', fsigencd: '700', fkojun: '1', productNo: '1',
            pieces: { create: { position: 1, quantity: 1 } } },
          include: { pieces: true }
        })).pieces[0]! : null;
      const mount = { ...key, pieceId: piece?.id ?? null, resourceCd: '700', opNos: cause === 'op range' ? [1, 2] : [] };
      const blinks = tx.productionScheduleGrindingPlanningBoardCompletionBlink;
      const mounts = tx.productionScheduleGrindingPlanningBoardMount;
      await mounts.create({ data: mount });
      expect(await blinks.findUnique({ where })).toBeNull();

      if (cause === 'manual') {
        await tx.productionScheduleProgress.create({ data: { ...row, isCompleted: true } });
      } else if (cause === 'external') {
        await tx.productionScheduleExternalCompletion.create({ data: { ...row, isExternallyCompleted: true } });
      } else if (cause === 'piece') {
        await tx.productionScheduleSessakuPiece.update({ where: { id: piece!.id }, data: { isCompleted: true, completedAt: new Date() } });
      } else if (cause === 'op range') {
        await tx.productionScheduleSessakuPieceOpCompletion.create({ data: { pieceId: piece!.id, opNo: 1 } });
        expect(await mounts.findUnique({ where })).toMatchObject(key);
        expect(await blinks.findUnique({ where })).toBeNull();
        await tx.productionScheduleSessakuPieceOpCompletion.create({ data: { pieceId: piece!.id, opNo: 2 } });
      } else {
        await tx.csvDashboardRow.update({ where: { id: sourceRowId! }, data: { supersededAt: new Date() } });
      }

      expect(await mounts.findUnique({ where })).toBeNull();
      const blink = await blinks.findUnique({ where });
      if (cause === 'source change') {
        expect(blink).toBeNull();
      } else {
        expect(blink).toMatchObject({ ...key, pieceId: mount.pieceId, resourceCd: '700', createdAt: expect.any(Date), dismissedAt: null });
      }

      if (cause === 'manual') {
        await blinks.update({ where, data: { createdAt: new Date(0), dismissedAt: new Date() } });
        const progress = { csvDashboardRowId: row.csvDashboardRowId };
        await tx.productionScheduleProgress.update({ where: progress, data: { isCompleted: false } });
        await mounts.create({ data: { ...mount, resourceCd: '701' } });
        await tx.productionScheduleProgress.update({ where: progress, data: { isCompleted: true } });
        expect(await mounts.findUnique({ where })).toBeNull();
        expect(await blinks.findUnique({ where })).toMatchObject({
          resourceCd: '701', dismissedAt: null, createdAt: blink!.createdAt
        });
      }
    });
  });

  it('invalidates reusable first pages when resource or machine-name masters change', async () => {
    const f = await createFixture();
    const fseiban = `${f.prefix}-ORDER`;
    await addRows(f, [{ fseiban }]);
    const store = snapshotStore();
    const options = { snapshotStore: store };
    const first = await boardFor(f, options);
    const resourceName = `${f.prefix}-584`;
    const retiredName = `${f.prefix}-582`;
    f.resourceNames.push(resourceName, retiredName);
    await db().productionScheduleResourceMaster.createMany({ data: [
      { resourceCd: '584', resourceName, resourceClassCd: 'M02', resourceGroupCd: 'IT' },
      { resourceCd: '582', resourceName: retiredName, resourceClassCd: 'M02', resourceGroupCd: 'IT' }
    ] });
    const resourcesChanged = await boardFor(f, options);
    expect(resourcesChanged.snapshotId).not.toBe(first.snapshotId);
    expect(resourcesChanged.resources).toContain('584');
    expect(resourcesChanged.resources).not.toContain('582');
    const { PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID } = await import('../constants.js');
    const supplement = await db().productionScheduleSeibanMachineNameSupplement.create({ data: { sourceCsvDashboardId: PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID, fseiban, machineName: 'New machine' } });
    try {
      const nameChanged = await boardFor(f, options);
      expect(nameChanged.items[0]?.machineName).toBe('New machine');
      expect(nameChanged.snapshotId).not.toBe(resourcesChanged.snapshotId);
    } finally {
      await db().productionScheduleSeibanMachineNameSupplement.delete({ where: { id: supplement.id } });
    }
  });

  it.each(['grinding', 'cutting'] as const)('isolates %s order, checks and alternate parts from the other process and site', async process => {
    const fixture = await createFixture();
    const { siteKey, prefix } = fixture;
    const a = `${prefix}-A`, b = `${prefix}-B`;
    await addRows(fixture, [{ fseiban: a }, { fseiban: b }]);
    const before = await boardFor(fixture, { category: process });
    expect(before.registeredFseibans).toEqual([a, b]);
    const changed = await service().updateGrindingPlanningBoardSeibanOrder({
      siteKey, process, sourceRevision: before.sourceRevision, fseibans: [b, a]
    });
    const checks = await service().updateGrindingPlanningBoardSeibanChecks({
      siteKey, process, sourceRevision: changed.sourceRevision, uncheckedFseibans: [a]
    });
    const key = JSON.stringify([b, 'PART-1', '2', '305']);
    const alternate = await service().updateGrindingPlanningBoardSeibanChecks({
      siteKey, process, sourceRevision: checks.sourceRevision, uncheckedFseibans: [a], alternateChange: { keys: [key], checked: true }
    });
    const updated = await boardFor(fixture, { category: process });
    expect(updated).toMatchObject({
      boardVersion: before.boardVersion + 3, sourceRevision: alternate.sourceRevision,
      registeredFseibans: [b, a], uncheckedFseibans: [a], alternatePartKeys: [key]
    });
    const other = await boardFor(fixture, { category: process === 'grinding' ? 'cutting' : 'grinding' });
    expect(other).toMatchObject({
      sourceRevision: updated.sourceRevision, registeredFseibans: [a, b], uncheckedFseibans: [], alternatePartKeys: []
    });
    const secondSite = { ...fixture, siteKey: `${prefix}-other-site` };
    try {
      const second = await boardFor(secondSite, { category: 'all' });
      expect(second).toMatchObject({ registeredFseibans: [], uncheckedFseibans: [], alternatePartKeys: [] });
    } finally {
      await db().productionScheduleGrindingPlanningBoardState.deleteMany({ where: { siteKey: secondSite.siteKey } });
    }
  });

  it('retrieves all 400 items from one snapshot and rejects wrong-site or changed-filter cursors', async () => {
    const fixture = await createFixture();
    await addRows(fixture, Array.from({ length: 400 }, (_, index) => ({
      fseiban: `${fixture.prefix}-400`,
      fhincd: `PART-${index}`,
      processOrder: String(index + 1),
      productNo: String(index + 1)
    })));
    const store = snapshotStore();
    const hydrateModule = await import('../leaderboard/leaderboard-shell-hydrate.service.js');
    const hydrateSpy = vi.spyOn(hydrateModule, 'fetchLeaderboardScheduleHydratedRowsOrderedByIds');
    const first = await boardFor(fixture, { snapshotStore: store });
    const all = [...first.items];
    let cursor = first.nextCursor;
    const hydrationCallsAfterFirstPage = hydrateSpy.mock.calls.length;
    expect(hydrationCallsAfterFirstPage).toBeGreaterThan(0);
    hydrateSpy.mockImplementation(async () => {
      throw new Error('continuation must use the stored snapshot payload');
    });
    while (cursor != null) {
      const page = await boardFor(fixture, { cursor: Number(cursor), snapshotId: first.snapshotId, snapshotStore: store });
      all.push(...page.items);
      cursor = page.nextCursor;
    }
    expect(hydrateSpy.mock.calls.length).toBe(hydrationCallsAfterFirstPage);
    hydrateSpy.mockRestore();
    expect(all).toHaveLength(400);
    expect(new Set(all.map((item) => item.itemId)).size).toBe(400);
    await expect(boardFor({ ...fixture, siteKey: `${fixture.siteKey}-wrong` }, { cursor: 160, snapshotId: first.snapshotId, snapshotStore: store })).rejects.toMatchObject({ code: 'STALE_PLANNING_BOARD_SNAPSHOT' });
    await expect(boardFor(fixture, { category: 'cutting', cursor: 0, snapshotId: first.snapshotId, snapshotStore: store })).rejects.toMatchObject({ code: 'STALE_PLANNING_BOARD_SNAPSHOT' });
  });

  it('keeps serving a snapshot across an in-place CSV rowData update and refreshes the item on the next first page', async () => {
    const fixture = await createFixture();
    const [updatedRow] = await addRows(fixture, [
      { fseiban: `${fixture.prefix}-IN-PLACE`, fhincd: 'PART-1', processOrder: '1', productNo: '1' },
      { fseiban: `${fixture.prefix}-IN-PLACE`, fhincd: 'PART-2', processOrder: '2', productNo: '2' }
    ]);
    const store = snapshotStore();
    const first = await boardFor(fixture, { pageSize: 1, snapshotStore: store });
    expect(first.nextCursor).toBe('1');
    const before = await db().csvDashboardRow.findUniqueOrThrow({ where: { id: updatedRow }, select: { createdAt: true, rowData: true } });
    const rowCountBefore = await db().csvDashboardRow.count({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID } });
    await db().csvDashboardRow.update({
      where: { id: updatedRow },
      data: {
        rowData: { ...(before.rowData as Record<string, unknown>), FHINMEI: 'updated in place' },
        updatedAt: new Date(Date.now() + 1_000)
      }
    });
    const after = await db().csvDashboardRow.findUniqueOrThrow({ where: { id: updatedRow }, select: { createdAt: true, rowData: true } });
    expect(after.createdAt).toEqual(before.createdAt);
    expect(await db().csvDashboardRow.count({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID } })).toBe(rowCountBefore);

    // The schedule import bumps the raw-row revision on every batch; the continuation keeps its snapshot.
    const continued = await boardFor(fixture, { cursor: 1, snapshotId: first.snapshotId, snapshotStore: store, pageSize: 1 });
    expect(continued.snapshotId).toBe(first.snapshotId);
    expect(continued.items).toHaveLength(1);
    const refreshed = await boardFor(fixture, { pageSize: 1, snapshotStore: store });
    expect(boardItem(refreshed, (item) => item.sourceRowId === updatedRow).fhinmei).toBe('updated in place');
  });

  it('finishes the list a reader started after the board state changes', async () => {
    const fixture = await createFixture();
    await addRows(fixture, [
      { fseiban: `${fixture.prefix}-STATE`, processOrder: '1', productNo: '1' },
      { fseiban: `${fixture.prefix}-STATE`, processOrder: '2', productNo: '2' }
    ]);
    const store = snapshotStore();
    const first = await boardFor(fixture, { pageSize: 1, snapshotStore: store });
    expect(first.nextCursor).toBe('1');
    const state = await db().productionScheduleGrindingPlanningBoardState.findUniqueOrThrow({
      where: { csvDashboardId_siteKey: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: fixture.siteKey } },
      select: { id: true, version: true }
    });
    await db().productionScheduleGrindingPlanningBoardState.update({
      where: { id: state.id },
      data: { version: state.version + 1 }
    });

    const second = await boardFor(fixture, { cursor: 1, snapshotId: first.snapshotId, snapshotStore: store, pageSize: 1 });
    expect(second.items).toHaveLength(1);
    expect(second.sourceRevision).toBe(first.sourceRevision);
    expect((await boardFor(fixture, { snapshotStore: store })).sourceRevision).not.toBe(first.sourceRevision);
  });

  it('finishes the list a reader started after an override changes and refuses a save made from it', async () => {
    const fixture = await createFixture();
    await addRows(fixture, [
      { fseiban: `${fixture.prefix}-OVERRIDE`, processOrder: '1', productNo: '1' },
      { fseiban: `${fixture.prefix}-OVERRIDE`, processOrder: '2', productNo: '2' }
    ]);
    const store = snapshotStore();
    const first = await boardFor(fixture, { pageSize: 1, snapshotStore: store });
    expect(first.nextCursor).toBe('1');
    const item = first.items[0];
    if (!item) throw new Error('fixture item not found');
    await updateItem(fixture, item, { resourceCd: '581' }, first.sourceRevision);

    const restarted = await boardFor(fixture, { cursor: 0, snapshotId: first.snapshotId, snapshotStore: store, pageSize: 1 });
    expect(restarted.items[0]).toMatchObject({ itemId: item.itemId, itemRevision: item.itemRevision, effectiveResourceCd: item.effectiveResourceCd });
    // The earlier list may still be read, but it cannot overwrite the newer save.
    await expect(updateItem(fixture, item, { resourceCd: null }, first.sourceRevision)).rejects.toMatchObject({ code: 'STALE_PLANNING_BOARD_ITEM' });
    const refreshed = await boardFor(fixture, { snapshotStore: store });
    expect(refreshed.items.find((row) => row.itemId === item.itemId)?.effectiveResourceCd).toBe('581');
  });

  it('keeps registered items scoped while load includes an unregistered seiban', async () => {
    const fixture = await createFixture();
    await addRows(fixture, [
      { fseiban: `${fixture.prefix}-REGISTERED`, fhincd: 'PART-REGISTERED', processOrder: '1', productNo: '1', requiredMinutes: '10' },
      { fseiban: `${fixture.prefix}-UNREGISTERED`, fhincd: 'PART-UNREGISTERED', processOrder: '1', productNo: '2', requiredMinutes: '20' }
    ]);
    await db().productionScheduleGrindingPlanningBoardProcessState.updateMany({
      where: { siteKey: fixture.siteKey, process: 'grinding' },
      data: { seibanOrder: [`${fixture.prefix}-REGISTERED`] }
    });

    const response = await boardFor(fixture);
    expect(response.registeredFseibans).toEqual([`${fixture.prefix}-REGISTERED`]);
    expect(response.items.map((item) => item.fseiban)).toEqual([`${fixture.prefix}-REGISTERED`]);
    const resourceLoad = response.load.find((entry) => entry.resourceCd === '305');
    expect(resourceLoad).toMatchObject({
      originalItemCount: 2,
      alternateItemCount: 2,
      originalRequiredMinutes: 30,
      alternateRequiredMinutes: 30,
      unfinishedItemCount: 2
    });
  });

  it('counts every registered process in progress and copies the whole seiban order', async () => {
    const progressFixture = await createFixture();
    await addRows(progressFixture, [
      { fseiban: `${progressFixture.prefix}-PROGRESS`, fhincd: 'PART-PROGRESS', resourceCd: '305', processOrder: '1', productNo: '1', completed: true },
      { fseiban: `${progressFixture.prefix}-PROGRESS`, fhincd: 'PART-PROGRESS', resourceCd: '1', processOrder: '2', productNo: '1' }
    ]);
    const progressResponse = await boardFor(progressFixture);
    expect(progressResponse.items).toHaveLength(1);
    expect(progressResponse.seibanProgress[`${progressFixture.prefix}-PROGRESS`]).toEqual({ completed: 1, total: 2 });

    const cappedFixture = await createFixture();
    await addRows(cappedFixture, Array.from({ length: 102 }, (_, index) => ({
      fseiban: `${cappedFixture.prefix}-${String(index + 1).padStart(2, '0')}`,
      fhincd: `PART-${index + 1}`,
      processOrder: '1',
      productNo: String(index + 1),
      requiredMinutes: '1'
    })));
    const cappedResponse = await boardFor(cappedFixture);
    expect(cappedResponse.registeredFseibans).toHaveLength(102);
    expect(cappedResponse.items).toHaveLength(102);
    expect(cappedResponse.load.find((entry) => entry.resourceCd === '305')).toMatchObject({
      originalItemCount: 102,
      alternateItemCount: 102,
      originalRequiredMinutes: 102,
      alternateRequiredMinutes: 102
    });
  });

  it('applies resource and due together, clears rank, preserves originals, and makes a true no-op', async () => {
    const fixture = await createFixture();
    const [rowId] = await addRows(fixture, [{ fseiban: `${fixture.prefix}-BULK`, rank: 3, dueDate: '2026-09-20' }]);
    await db().productionScheduleProgress.create({
      data: { csvDashboardRowId: rowId, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, isCompleted: false }
    });
    await db().kioskProductionScheduleSearchState.create({
      data: {
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        location: fixture.siteKey,
        state: { history: [`${fixture.prefix}-BULK`] }
      }
    });
    const before = await Promise.all([
      db().csvDashboardRow.findUniqueOrThrow({ where: { id: rowId }, select: { rowData: true, updatedAt: true } }),
      db().productionScheduleRowNote.findUniqueOrThrow({ where: { csvDashboardRowId: rowId }, select: { dueDate: true, note: true } }),
      db().productionScheduleOrderAssignment.findFirstOrThrow({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: fixture.siteKey, resourceCd: '305' }, select: { orderNumber: true, resourceCd: true } }),
      db().productionScheduleOrderSupplement.findUniqueOrThrow({ where: { csvDashboardRowId: rowId }, select: { plannedQuantity: true, plannedEndDate: true, resourceCd: true, processOrder: true } }),
      db().productionScheduleProgress.findUniqueOrThrow({ where: { csvDashboardRowId: rowId }, select: { isCompleted: true, updatedAt: true } }),
      db().kioskProductionScheduleSearchState.findUniqueOrThrow({ where: { csvDashboardId_location: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, location: fixture.siteKey } }, select: { state: true, updatedAt: true } }),
      db().productionScheduleResourceMaster.findMany({ where: { resourceName: { in: fixture.resourceNames } }, orderBy: { resourceName: 'asc' }, select: { resourceCd: true, resourceName: true, resourceClassCd: true, resourceGroupCd: true } })
    ]);
    const initial = await boardFor(fixture);
    const item = boardItem(initial, (candidate) => candidate.sourceRowId === rowId);
    expect(item.originalRank).toBe(3);
    const rankResult = await service().updateGrindingPlanningBoardRank({
      siteKey: fixture.siteKey,
      sourceRevision: initial.sourceRevision,
      itemId: item.itemId,
      itemRevision: item.itemRevision,
      overrideVersion: item.version,
      alternateRank: 4
    });
    expect(rankResult).toMatchObject({
      sourceRevision: initial.sourceRevision,
      itemId: item.itemId,
      itemRevision: expect.any(String),
      overrideVersion: 1,
      alternateRank: 4
    });
    const secondRankResult = await service().updateGrindingPlanningBoardRank({
      siteKey: fixture.siteKey,
      sourceRevision: initial.sourceRevision,
      itemId: item.itemId,
      itemRevision: rankResult.itemRevision,
      overrideVersion: rankResult.overrideVersion,
      alternateRank: 5
    });
    expect(secondRankResult).toMatchObject({
      itemId: item.itemId,
      itemRevision: expect.any(String),
      overrideVersion: 2,
      alternateRank: 5
    });
    const ranked = await boardFor(fixture);
    const rankedItem = boardItem(ranked, (candidate) => candidate.sourceRowId === rowId);
    expect(rankedItem.alternateRank).toBe(5);
    expect(rankedItem.itemRevision).toBe(secondRankResult.itemRevision);
    expect(rankedItem.version).toBe(secondRankResult.overrideVersion);

    const overrideResult = await updateItem(fixture, rankedItem, { resourceCd: '581', due: { kind: 'offsetDays', days: 2 } }, ranked.sourceRevision);
    expect(overrideResult.items).toHaveLength(1);
    expect(overrideResult.items[0]).toMatchObject({
      itemId: rankedItem.itemId,
      itemRevision: expect.any(String),
      version: 3,
      effectiveResourceCd: '581',
      effectiveDueDate: '2026-09-22',
      alternateRank: null
    });
    const changed = await boardFor(fixture);
    const changedItem = boardItem(changed, (candidate) => candidate.sourceRowId === rowId);
    expect(changedItem.effectiveResourceCd).toBe('581');
    expect(changedItem.effectiveDueDate).toBe('2026-09-22');
    expect(changedItem.alternateRank).toBeNull();
    const override = await db().productionScheduleGrindingPlanningBoardOverride.findUniqueOrThrow({ where: { csvDashboardId_siteKey_itemKey: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: fixture.siteKey, itemKey: changedItem.itemId } } });
    const versionBeforeNoop = override.version;

    await updateItem(fixture, changedItem, { resourceCd: '581', due: { kind: 'date', date: '2026-09-22' } }, changed.sourceRevision);
    const afterNoop = await db().productionScheduleGrindingPlanningBoardOverride.findUniqueOrThrow({ where: { id: override.id } });
    expect(afterNoop.version).toBe(versionBeforeNoop);
    expect(await Promise.all([
      db().csvDashboardRow.findUniqueOrThrow({ where: { id: rowId }, select: { rowData: true, updatedAt: true } }),
      db().productionScheduleRowNote.findUniqueOrThrow({ where: { csvDashboardRowId: rowId }, select: { dueDate: true, note: true } }),
      db().productionScheduleOrderAssignment.findFirstOrThrow({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: fixture.siteKey, resourceCd: '305' }, select: { orderNumber: true, resourceCd: true } }),
      db().productionScheduleOrderSupplement.findUniqueOrThrow({ where: { csvDashboardRowId: rowId }, select: { plannedQuantity: true, plannedEndDate: true, resourceCd: true, processOrder: true } }),
      db().productionScheduleProgress.findUniqueOrThrow({ where: { csvDashboardRowId: rowId }, select: { isCompleted: true, updatedAt: true } }),
      db().kioskProductionScheduleSearchState.findUniqueOrThrow({ where: { csvDashboardId_location: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, location: fixture.siteKey } }, select: { state: true, updatedAt: true } }),
      db().productionScheduleResourceMaster.findMany({ where: { resourceName: { in: fixture.resourceNames } }, orderBy: { resourceName: 'asc' }, select: { resourceCd: true, resourceName: true, resourceClassCd: true, resourceGroupCd: true } })
    ])).toEqual(before);
  });

  it('persists special due per site, orders by expiry, preserves base rank, and rejects stale updates', async () => {
    const fixture = await createFixture();
    await addRows(fixture, [
      { fseiban: `${fixture.prefix}-TODAY`, fhincd: 'PART-TODAY', productNo: '1', processOrder: '1' },
      { fseiban: `${fixture.prefix}-OVERNIGHT`, fhincd: 'PART-OVERNIGHT', productNo: '2', processOrder: '2' },
      { fseiban: `${fixture.prefix}-PLAIN`, fhincd: 'PART-PLAIN', productNo: '3', processOrder: '3' }
    ]);

    const initial = await boardFor(fixture, { view: 'resource' });
    const today = boardItem(initial, (item) => item.fseiban.endsWith('-TODAY'));
    const overnight = boardItem(initial, (item) => item.fseiban.endsWith('-OVERNIGHT'));
    const plain = boardItem(initial, (item) => item.fseiban.endsWith('-PLAIN'));

    const ranked = await service().updateGrindingPlanningBoardRank({
      siteKey: fixture.siteKey,
      sourceRevision: initial.sourceRevision,
      itemId: plain.itemId,
      itemRevision: plain.itemRevision,
      overrideVersion: plain.version,
      alternateRank: 2
    });
    const afterRank = await boardFor(fixture, { view: 'resource' });
    const rankedPlain = boardItem(afterRank, (item) => item.itemId === plain.itemId);
    expect(rankedPlain.alternateRank).toBe(2);

    const afterToday = await updateItem(fixture, today, { specialDue: 'today' }, initial.sourceRevision);
    const afterOvernight = await updateItem(fixture, overnight, { specialDue: 'overnight' }, afterToday.sourceRevision);
    expect(afterToday.items[0]).toMatchObject({ itemId: today.itemId, specialDue: { kind: 'today', expiresAt: expect.any(String) } });
    expect(afterOvernight.items.find((item) => item.itemId === overnight.itemId)).toMatchObject({ specialDue: { kind: 'overnight', expiresAt: expect.any(String) } });

    const saved = await db().productionScheduleGrindingPlanningBoardOverride.findMany({
      where: { siteKey: fixture.siteKey },
      orderBy: { itemKey: 'asc' },
      select: { itemKey: true, alternateRank: true, specialDueKind: true, specialDueExpiresAt: true }
    });
    expect(saved.filter((item) => item.specialDueKind)).toHaveLength(2);
    expect(saved.find((item) => item.itemKey === plain.itemId)?.alternateRank).toBe(2);

    const resourceBoard = await boardFor(fixture, { view: 'resource' });
    expect(resourceBoard.items.slice(0, 2).map((item) => item.itemId)).toEqual([today.itemId, overnight.itemId]);
    expect(resourceBoard.items[2]?.itemId).toBe(plain.itemId);
    const reloadedToday = boardItem(resourceBoard, (item) => item.itemId === today.itemId);
    const changedToday = await updateItem(fixture, reloadedToday, { resourceCd: '581', due: { kind: 'offsetDays', days: 1 } }, resourceBoard.sourceRevision);
    expect(changedToday.items[0]).toMatchObject({ itemId: today.itemId, specialDue: { kind: 'today' } });

    await expect(updateItem(fixture, today, { specialDue: null }, initial.sourceRevision)).rejects.toMatchObject({ code: 'STALE_PLANNING_BOARD_ITEM' });
    const current = await boardFor(fixture, { view: 'resource' });
    const currentToday = boardItem(current, (item) => item.itemId === today.itemId);
    const cleared = await updateItem(fixture, currentToday, { specialDue: null }, current.sourceRevision);
    expect(cleared.items.find((item) => item.itemId === today.itemId)).toMatchObject({ specialDue: null });

    const afterClear = await boardFor(fixture, { view: 'resource' });
    expect(boardItem(afterClear, (item) => item.itemId === plain.itemId).alternateRank).toBe(2);

    const otherSite = { ...fixture, siteKey: `${fixture.siteKey}-other` };
    try {
      await seedBoard(otherSite);
      const otherBoard = await boardFor(otherSite, { view: 'resource' });
      expect(otherBoard.items.every((item) => item.specialDue == null)).toBe(true);
    } finally {
      await db().productionScheduleGrindingPlanningBoardState.deleteMany({ where: { siteKey: otherSite.siteKey } });
    }

    expect(ranked.itemRevision).not.toBe(plain.itemRevision);
  });

  it.each(['both', 'general', 'dCompany'] as const)('resource move matches legacy two-stage writes for %s, preserving other overrides', async (scheduleSource) => {
    const fixture = await createFixture();
    await addRows(fixture, [{ fseiban: `${fixture.prefix}-A`, resourceCd: '305' }, { fseiban: `${fixture.prefix}-B`, resourceCd: '581' }]);
    const initial = await boardFor(fixture, { view: 'resource' });
    const original = boardItem(initial, (item) => item.originalResourceCd === '305');
    await updateItem(fixture, original, { due: { kind: 'date', date: '2026-12-01' }, specialDue: 'today' }, initial.sourceRevision);
    const board = await boardFor(fixture, { view: 'resource' });
    const moved = boardItem(board, (item) => item.itemId === original.itemId);
    const neighbour = boardItem(board, (item) => item.originalResourceCd === '581');
    const ref = (item: GrindingPlanningBoardItem) => ({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version });
    const before = await db().productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey: fixture.siteKey } });
    const changed = await updateItem(fixture, moved, { resourceCd: '581' }, board.sourceRevision);
    const legacy = await service().updateGrindingPlanningBoardResourceOrderBulk({ siteKey: fixture.siteKey, scheduleSource,
      sourceRevision: changed.sourceRevision, resourceCd: '581', items: [ref(neighbour), ref(changed.items[0]!)] });
    // Restore exactly the same fixture and versions, then exercise the atomic path.
    await db().productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: { siteKey: fixture.siteKey } });
    await db().productionScheduleGrindingPlanningBoardOverride.createMany({ data: before });
    const { updateGrindingPlanningBoardResourceMove } = await import('../grinding-planning-board/resource-move.js');
    const atomic = await updateGrindingPlanningBoardResourceMove({ siteKey: fixture.siteKey, scheduleSource,
      sourceRevision: board.sourceRevision, move: { ...ref(moved), resourceCd: '581' }, items: [ref(neighbour), ref(moved)] });
    expect(atomic.items).toEqual(legacy.items);
    expect(atomic.items.map((item) => [item.effectiveResourceCd, item.alternateRank])).toEqual([['581', 1], ['581', 2]]);
    expect(atomic.items[1]).toMatchObject({ effectiveDueDate: '2026-12-01', specialDue: moved.specialDue });
  });

  it.each(['moveRevision', 'neighbourRevision', 'board', 'version', 'completed', 'moveCompleted', 'resource', 'testBars'] as const)('atomic resource move rejects %s and rolls back all writes', async (failure) => {
    const fixture = await createFixture();
    await addRows(fixture, [{ fseiban: `${fixture.prefix}-A`, resourceCd: '305', completed: failure === 'moveCompleted' },
      { fseiban: `${fixture.prefix}-B`, resourceCd: failure === 'resource' ? '305' : '581', completed: failure === 'completed' }]);
    if (failure === 'testBars') {
      const { createPlanningTestBar } = await import('../grinding-planning-board/test-bars.js');
      const initial = await boardFor(fixture, { view: 'resource', completionFilter: 'all' });
      await createPlanningTestBar({ siteKey: fixture.siteKey, sourceRevision: initial.sourceRevision, resourceCd: '581', minutes: 30 });
    }
    const board = await boardFor(fixture, { view: 'resource', completionFilter: 'all' });
    const moved = boardItem(board, (item) => item.fseiban.endsWith('-A'));
    const neighbour = boardItem(board, (item) => item.fseiban.endsWith('-B'));
    const ref = (item: GrindingPlanningBoardItem) => ({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version });
    const move = { ...ref(moved), resourceCd: '581', ...(failure === 'moveRevision' ? { itemRevision: 'stale' } : {}),
      ...(failure === 'version' ? { overrideVersion: moved.version + 1 } : {}) };
    const { updateGrindingPlanningBoardResourceMove } = await import('../grinding-planning-board/resource-move.js');
    const before = await db().productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey: fixture.siteKey } });
    await expect(updateGrindingPlanningBoardResourceMove({ siteKey: fixture.siteKey,
      sourceRevision: failure === 'board' ? 'stale' : board.sourceRevision, move,
      items: [move, { ...ref(neighbour), ...(failure === 'neighbourRevision' ? { itemRevision: 'stale' } : {}) }]
    })).rejects.toMatchObject({ statusCode: 409, ...(failure === 'testBars' ? { code: 'RESOURCE_MOVE_TEST_BARS_UNSUPPORTED' } : {}) });
    expect(await db().productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey: fixture.siteKey } })).toEqual(before);
  });

  it('bulk resource order persists ranks atomically and returns current revisions', async () => {
    const fixture = await createFixture();
    await addRows(fixture, [{ fseiban: `${fixture.prefix}-A` }, { fseiban: `${fixture.prefix}-B` }]);
    const board = await boardFor(fixture, { view: 'resource' });
    const items = [...board.items].reverse();
    const result = await service().updateGrindingPlanningBoardResourceOrderBulk({ siteKey: fixture.siteKey,
      sourceRevision: board.sourceRevision, resourceCd: '305',
      items: items.map((item) => ({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version })) });
    expect(result.items.map((item) => item.itemId)).toEqual(items.map((item) => item.itemId));
    expect(result.items.map((item) => item.alternateRank)).toEqual([1, 2]);
    expect(result.items.every((item, index) => item.itemRevision !== items[index]!.itemRevision)).toBe(true);
    const refreshed = await boardFor(fixture, { view: 'resource' });
    expect(refreshed.items.map((item) => item.itemId)).toEqual(result.items.map((item) => item.itemId));
  });

  it.each(['resource', 'revision', 'board', 'version', 'completed'] as const)('bulk order rejects %s mismatch without partial writes', async (failure) => {
    const fixture = await createFixture();
    await addRows(fixture, [{ fseiban: `${fixture.prefix}-A` }, { fseiban: `${fixture.prefix}-B`, completed: failure === 'completed' }]);
    const board = await boardFor(fixture, { view: 'resource', completionFilter: 'all' });
    await expect(service().updateGrindingPlanningBoardResourceOrderBulk({ siteKey: fixture.siteKey,
      sourceRevision: failure === 'board' ? 'stale' : board.sourceRevision, resourceCd: failure === 'resource' ? '581' : '305',
      items: board.items.map((item, index) => ({ itemId: item.itemId,
        itemRevision: failure === 'revision' && index === 1 ? 'stale' : item.itemRevision,
        overrideVersion: failure === 'version' && index === 1 ? item.version + 1 : item.version }))
    })).rejects.toMatchObject({ statusCode: 409 });
    expect(await db().productionScheduleGrindingPlanningBoardOverride.count({ where: { siteKey: fixture.siteKey } })).toBe(0);
  });

  it('reorders a resource pane across seibans and reindexes hidden completed siblings atomically', async () => {
    const fixture = await createFixture();
    await addRows(fixture, [
      { fseiban: `${fixture.prefix}-A`, fhincd: 'PART-A', productNo: 'Z', processOrder: '20', dueDate: '2026-09-20' },
      { fseiban: `${fixture.prefix}-B`, fhincd: 'PART-B', productNo: 'A', processOrder: '30', dueDate: '2026-09-12' },
      { fseiban: `${fixture.prefix}-C`, fhincd: 'PART-C', productNo: 'B', processOrder: '10', dueDate: '2026-09-13' },
      { fseiban: `${fixture.prefix}-DONE`, fhincd: 'PART-DONE', productNo: 'C', processOrder: '1', dueDate: '2026-09-11', completed: true }
    ]);
    const incomplete = await boardFor(fixture, { view: 'resource', completionFilter: 'incomplete' });
    const source = boardItem(incomplete, (item) => item.fseiban.endsWith('-C'));
    const target = boardItem(incomplete, (item) => item.fseiban.endsWith('-A'));
    const result = await service().updateGrindingPlanningBoardResourceOrder({
      siteKey: fixture.siteKey,
      sourceRevision: incomplete.sourceRevision,
      itemId: source.itemId,
      itemRevision: source.itemRevision,
      overrideVersion: source.version,
      targetItemId: target.itemId,
      targetItemRevision: target.itemRevision,
      targetOverrideVersion: target.version,
      placement: 'before'
    });
    expect(result.items.map((item) => item.fseiban)).toEqual([
      `${fixture.prefix}-C`,
      `${fixture.prefix}-A`,
      `${fixture.prefix}-B`,
      `${fixture.prefix}-DONE`
    ]);
    expect(result.items.map((item) => item.alternateRank)).toEqual([1, 2, 3, 4]);
    expect(result.items.find((item) => item.fseiban.endsWith('-DONE'))?.isCompleted).toBe(true);

    const saved = await db().productionScheduleGrindingPlanningBoardOverride.findMany({
      where: { siteKey: fixture.siteKey },
      orderBy: { itemKey: 'asc' },
      select: { itemKey: true, alternateRank: true, version: true }
    });
    expect(saved).toHaveLength(4);
    const versionsBeforeNoop = saved.map((item) => ({ itemKey: item.itemKey, version: item.version }));
    const afterNoop = await service().updateGrindingPlanningBoardResourceOrder({
      siteKey: fixture.siteKey,
      sourceRevision: result.sourceRevision,
      itemId: result.items[0]!.itemId,
      itemRevision: result.items[0]!.itemRevision,
      overrideVersion: result.items[0]!.version,
      targetItemId: result.items[1]!.itemId,
      targetItemRevision: result.items[1]!.itemRevision,
      targetOverrideVersion: result.items[1]!.version,
      placement: 'before'
    });
    expect(afterNoop.items.map((item) => item.itemId)).toEqual(result.items.map((item) => item.itemId));
    expect(await db().productionScheduleGrindingPlanningBoardOverride.findMany({
      where: { siteKey: fixture.siteKey },
      orderBy: { itemKey: 'asc' },
      select: { itemKey: true, version: true }
    })).toEqual(versionsBeforeNoop);
  });

  it('reorders a parent with legacy records without changing another resource', async () => {
      const fixture = await createFixture();
      await addRows(fixture, [
        { fseiban: `${fixture.prefix}-A`, resourceCd: '305' },
        { fseiban: `${fixture.prefix}-SPLIT`, resourceCd: '581', splitQuantity: 2 },
        { fseiban: `${fixture.prefix}-OTHER`, resourceCd: '581' }
      ]);
      const initial = await boardFor(fixture, { view: 'resource' });
      const split = boardItem(initial, (item) => item.fseiban.endsWith('-SPLIT'));
      await updateItem(fixture, split, { resourceCd: '305' }, initial.sourceRevision);
      const ready = await boardFor(fixture, { view: 'resource' });
      const source = boardItem(ready, (item) => item.fseiban.endsWith('-SPLIT'));
      const target = boardItem(ready, (item) => item.fseiban.endsWith('-A'));
      const reorder = (item: GrindingPlanningBoardItem, anchor: GrindingPlanningBoardItem) => service().updateGrindingPlanningBoardResourceOrder({
        siteKey: fixture.siteKey, sourceRevision: ready.sourceRevision,
        itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version,
        targetItemId: anchor.itemId, targetItemRevision: anchor.itemRevision, targetOverrideVersion: anchor.version,
        placement: 'before'
      });
      const first = await reorder(source, target);
      expect(first.items.map((item) => item.itemId)).toEqual([source.itemId, target.itemId]);
      const second = await reorder(first.items[1]!, first.items[0]!);
      expect(second.items.map((item) => item.itemId)).toEqual([target.itemId, source.itemId]);
      await expect(reorder(source, target)).rejects.toMatchObject({ code: 'STALE_PLANNING_BOARD_ITEM' });
      const other = boardItem(ready, (item) => item.fseiban.endsWith('-OTHER'));
      expect(await db().productionScheduleGrindingPlanningBoardOverride.count({ where: { siteKey: fixture.siteKey, itemKey: other.itemId } })).toBe(0);
  });

  it('persists dense resource ranks beyond ten and rejects stale or completed order targets atomically', async () => {
    const fixture = await createFixture();
    await addRows(fixture, [
      ...Array.from({ length: 12 }, (_, index) => ({
        fseiban: `${fixture.prefix}-ACTIVE-${String(index + 1).padStart(2, '0')}`,
        fhincd: `${fixture.prefix}-PART-${index + 1}`,
        productNo: String(index + 1),
        processOrder: String(index + 1),
        dueDate: '2026-09-20'
      })),
      {
        fseiban: `${fixture.prefix}-DONE`,
        fhincd: `${fixture.prefix}-PART-DONE`,
        productNo: '13',
        processOrder: '13',
        dueDate: '2026-09-20',
        completed: true
      }
    ]);

    const initial = await boardFor(fixture, { view: 'resource', completionFilter: 'incomplete' });
    const rankedItem = boardItem(initial, (item) => item.fseiban.endsWith('-ACTIVE-11'));
    const rankResult = await service().updateGrindingPlanningBoardRank({
      siteKey: fixture.siteKey,
      sourceRevision: initial.sourceRevision,
      itemId: rankedItem.itemId,
      itemRevision: rankedItem.itemRevision,
      overrideVersion: rankedItem.version,
      alternateRank: 11
    });
    expect(rankResult.alternateRank).toBe(11);

    const ranked = await boardFor(fixture, { view: 'resource', completionFilter: 'incomplete' });
    const source = boardItem(ranked, (item) => item.fseiban.endsWith('-ACTIVE-12'));
    const target = boardItem(ranked, (item) => item.fseiban.endsWith('-ACTIVE-01'));
    const reordered = await service().updateGrindingPlanningBoardResourceOrder({
      siteKey: fixture.siteKey,
      sourceRevision: ranked.sourceRevision,
      itemId: source.itemId,
      itemRevision: source.itemRevision,
      overrideVersion: source.version,
      targetItemId: target.itemId,
      targetItemRevision: target.itemRevision,
      targetOverrideVersion: target.version,
      placement: 'before'
    });
    expect(reordered.items).toHaveLength(13);
    expect(reordered.items.map((item) => item.alternateRank)).toEqual(Array.from({ length: 13 }, (_, index) => index + 1));
    expect(reordered.items.some((item) => item.isCompleted)).toBe(true);
    expect(await db().productionScheduleGrindingPlanningBoardOverride.count({ where: { siteKey: fixture.siteKey } })).toBe(13);

    const staleTarget = reordered.items[1]!;
    const staleSource = reordered.items[0]!;
    const changedTarget = await service().updateGrindingPlanningBoardRank({
      siteKey: fixture.siteKey,
      sourceRevision: reordered.sourceRevision,
      itemId: staleTarget.itemId,
      itemRevision: staleTarget.itemRevision,
      overrideVersion: staleTarget.version,
      alternateRank: 12
    });
    expect(changedTarget.itemRevision).not.toBe(staleTarget.itemRevision);
    const savedBeforeStale = await db().productionScheduleGrindingPlanningBoardOverride.findMany({
      where: { siteKey: fixture.siteKey },
      orderBy: { itemKey: 'asc' },
      select: { itemKey: true, alternateRank: true, version: true }
    });
    await expect(service().updateGrindingPlanningBoardResourceOrder({
      siteKey: fixture.siteKey,
      sourceRevision: changedTarget.sourceRevision,
      itemId: staleSource.itemId,
      itemRevision: staleSource.itemRevision,
      overrideVersion: staleSource.version,
      targetItemId: staleTarget.itemId,
      targetItemRevision: staleTarget.itemRevision,
      targetOverrideVersion: staleTarget.version,
      placement: 'before'
    })).rejects.toMatchObject({ code: 'STALE_PLANNING_BOARD_ITEM' });
    expect(await db().productionScheduleGrindingPlanningBoardOverride.findMany({
      where: { siteKey: fixture.siteKey },
      orderBy: { itemKey: 'asc' },
      select: { itemKey: true, alternateRank: true, version: true }
    })).toEqual(savedBeforeStale);

    const latest = await boardFor(fixture, { view: 'resource' });
    const completed = boardItem(latest, (item) => item.isCompleted);
    const active = boardItem(latest, (item) => !item.isCompleted);
    await expect(service().updateGrindingPlanningBoardResourceOrder({
      siteKey: fixture.siteKey,
      sourceRevision: latest.sourceRevision,
      itemId: completed.itemId,
      itemRevision: completed.itemRevision,
      overrideVersion: completed.version,
      targetItemId: active.itemId,
      targetItemRevision: active.itemRevision,
      targetOverrideVersion: active.version,
      placement: 'before'
    })).rejects.toMatchObject({ code: 'COMPLETED_ITEM' });
    await expect(service().updateGrindingPlanningBoardResourceOrder({
      siteKey: fixture.siteKey,
      sourceRevision: latest.sourceRevision,
      itemId: active.itemId,
      itemRevision: active.itemRevision,
      overrideVersion: active.version,
      targetItemId: completed.itemId,
      targetItemRevision: completed.itemRevision,
      targetOverrideVersion: completed.version,
      placement: 'before'
    })).rejects.toMatchObject({ code: 'COMPLETED_ITEM' });
    expect(await db().productionScheduleGrindingPlanningBoardOverride.findMany({
      where: { siteKey: fixture.siteKey },
      orderBy: { itemKey: 'asc' },
      select: { itemKey: true, alternateRank: true, version: true }
    })).toEqual(savedBeforeStale);
  });

  it('rejects completed and externally completed items without writing overrides', async () => {
    const fixture = await createFixture();
    const [completedRow, externalRow] = await addRows(fixture, [
      { fseiban: `${fixture.prefix}-DONE`, completed: true, processOrder: '1' },
      { fseiban: `${fixture.prefix}-EXTERNAL`, externallyCompleted: true, processOrder: '2' }
    ]);
    const response = await boardFor(fixture);
    for (const rowId of [completedRow, externalRow]) {
      const item = boardItem(response, (candidate) => candidate.sourceRowId === rowId);
      expect(item.isCompleted).toBe(true);
      await expect(updateItem(fixture, item, { resourceCd: '581' }, response.sourceRevision)).rejects.toMatchObject({ code: 'COMPLETED_ITEM' });
    }
    expect(await db().productionScheduleGrindingPlanningBoardOverride.count({ where: { siteKey: fixture.siteKey } })).toBe(0);
  });

  it('rejects a row item id with non-string logical-key parts as invalid input', async () => {
    const fixture = await createFixture();
    const response = await boardFor(fixture);
    const itemId = `row:${Buffer.from(JSON.stringify([{ toString: null }, '', '', '']), 'utf8').toString('base64url')}`;
    await expect(service().updateGrindingPlanningBoardOverrides({
      siteKey: fixture.siteKey,
      sourceRevision: response.sourceRevision,
      items: [{ itemId, itemRevision: 0, resourceCd: '581' }]
    })).rejects.toMatchObject({ code: 'INVALID_ITEM_ID' });
  });

  it('rolls back the entire bulk mutation when one item revision is stale', async () => {
    const fixture = await createFixture();
    const [firstRow, secondRow] = await addRows(fixture, [
      { fseiban: `${fixture.prefix}-STALE`, processOrder: '1' },
      { fseiban: `${fixture.prefix}-STALE`, processOrder: '2' }
    ]);
    const response = await boardFor(fixture);
    const first = boardItem(response, (item) => item.sourceRowId === firstRow);
    const second = boardItem(response, (item) => item.sourceRowId === secondRow);
    const current = await db().csvDashboardRow.findUniqueOrThrow({ where: { id: secondRow }, select: { rowData: true } });
    await db().csvDashboardRow.update({ where: { id: secondRow }, data: { rowData: { ...(current.rowData as Record<string, unknown>), FHINMEI: 'stale fixture update' } } });
    await expect(service().updateGrindingPlanningBoardOverrides({
      siteKey: fixture.siteKey,
      sourceRevision: response.sourceRevision,
      items: [
        { itemId: first.itemId, itemRevision: first.itemRevision, resourceCd: '581' },
        { itemId: second.itemId, itemRevision: second.itemRevision, resourceCd: '581' }
      ]
    })).rejects.toMatchObject({ code: 'STALE_PLANNING_BOARD_ITEM' });
    expect(await db().productionScheduleGrindingPlanningBoardOverride.count({ where: { siteKey: fixture.siteKey } })).toBe(0);
  });

  it('serializes a piece-free save behind a resource reorder without losing override values', async () => {
    const fixture = await createFixture();
    const rowIds = await addRows(fixture, ['A', 'B', 'C'].map((suffix, index) => ({
      fseiban: `${fixture.prefix}-${suffix}`, processOrder: String(index + 1),
      dueDate: `2026-09-${11 + index}`
    })));
    const initial = await boardFor(fixture, { view: 'resource' });
    const [target, edited, source] = rowIds.map((id) => boardItem(initial, (item) => item.sourceRowId === id));
    expect(edited!.itemId).toMatch(/^row:/);
    const projectionSource = await import('../grinding-planning-board/source.js');
    const originalRead = projectionSource.readOverrides;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reorderPid = 0;
    const spy = vi.spyOn(projectionSource, 'readOverrides').mockImplementation(async (client, siteKey, itemIds) => {
      const overrides = await originalRead(client, siteKey, itemIds);
      if (siteKey === fixture.siteKey && !reorderPid) {
        const [backend] = await client.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        reorderPid = backend!.pid;
        await gate;
      }
      return overrides;
    });
    const reorder = service().updateGrindingPlanningBoardResourceOrder({
      siteKey: fixture.siteKey, sourceRevision: initial.sourceRevision,
      itemId: source!.itemId, itemRevision: source!.itemRevision,
      targetItemId: target!.itemId, targetItemRevision: target!.itemRevision, placement: 'before'
    });
    // Attach a rejection handler immediately, including when waiting for the barrier fails.
    const reordered = Promise.allSettled([reorder]);
    let saveSettled = false;
    let blocked = false;
    let save: ReturnType<typeof updateItem> | undefined;
    try {
      await vi.waitFor(() => expect(reorderPid).toBeGreaterThan(0), { timeout: 5000 });
      save = updateItem(fixture, edited!, {
        resourceCd: '581', due: { kind: 'date', date: '2026-10-01' }, specialDue: 'today'
      }, initial.sourceRevision);
      void save.then(() => { saveSettled = true; }, () => { saveSettled = true; });
      await vi.waitFor(async () => {
        const [waiting] = await db().$queryRaw<Array<{ blocked: boolean }>>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE ${reorderPid} = ANY(pg_blocking_pids(pid))
              AND query LIKE '%ProductionScheduleGrindingPlanningBoardState%'
          ) AS blocked`;
        blocked = waiting!.blocked;
        expect(blocked || saveSettled).toBe(true);
      }, { timeout: 5000, interval: 20 });
    } finally {
      release();
      await reordered;
      spy.mockRestore();
    }
    const [reorderResult] = await reordered;
    expect(reorderResult!.status).toBe('fulfilled');
    const [saveResult] = await Promise.allSettled([save!]);
    const persisted = await db().productionScheduleGrindingPlanningBoardOverride.findUniqueOrThrow({
      where: { csvDashboardId_siteKey_itemKey: {
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: fixture.siteKey, itemKey: edited!.itemId
      } }
    });
    if (saveResult!.status === 'fulfilled') {
      expect(persisted).toMatchObject({ overrideResourceCd: '581', specialDueKind: 'today', dueDateCleared: false });
      expect(persisted.overrideDueDate?.toISOString()).toBe('2026-10-01T00:00:00.000Z');
      expect(persisted.specialDueExpiresAt).not.toBeNull();
    } else {
      expect(saveResult!.reason).toMatchObject({ statusCode: 409 });
      expect(persisted).toMatchObject({ overrideResourceCd: null, overrideDueDate: null, specialDueKind: null });
    }
    expect(blocked).toBe(true);
  });

  it('serializes the same item to one success and one conflict, while distinct items both succeed', async () => {
    const fixture = await createFixture();
    const [sameRow] = await addRows(fixture, [{ fseiban: `${fixture.prefix}-CONCURRENT`, processOrder: '1' }]);
    const initial = await boardFor(fixture);
    const same = boardItem(initial, (item) => item.sourceRowId === sameRow);
    const concurrentSame = await Promise.allSettled([
      updateItem(fixture, same, { resourceCd: '581' }, initial.sourceRevision),
      updateItem(fixture, same, { resourceCd: '581' }, initial.sourceRevision)
    ]);
    expect(concurrentSame.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(concurrentSame.filter((result) => result.status === 'rejected')).toHaveLength(1);

    const separateFixture = await createFixture();
    const [firstRow, secondRow] = await addRows(separateFixture, [
      { fseiban: `${separateFixture.prefix}-CONCURRENT`, processOrder: '1' },
      { fseiban: `${separateFixture.prefix}-CONCURRENT`, processOrder: '2' }
    ]);
    const separate = await boardFor(separateFixture);
    const first = boardItem(separate, (item) => item.sourceRowId === firstRow);
    const second = boardItem(separate, (item) => item.sourceRowId === secondRow);
    const concurrentDifferent = await Promise.allSettled([
      updateItem(separateFixture, first, { resourceCd: '581' }, separate.sourceRevision),
      updateItem(separateFixture, second, { resourceCd: '581' }, separate.sourceRevision)
    ]);
    expect(concurrentDifferent.every((result) => result.status === 'fulfilled')).toBe(true);
    expect(await db().productionScheduleGrindingPlanningBoardOverride.count({ where: { siteKey: separateFixture.siteKey } })).toBe(2);
  });

  it('rejects a piece-free lane reorder whose lane revision went stale while it waited for the board lock', async () => {
    const fixture = await createFixture();
    const rowIds = await addRows(fixture, ['A', 'B', 'C'].map((suffix, index) => ({
      fseiban: `${fixture.prefix}-${suffix}`, processOrder: String(index + 1), dueDate: `2026-09-${11 + index}`
    })));
    const initial = await boardFor(fixture, { view: 'resource', includePieces: true });
    const [first, second, third] = rowIds.map((id) => boardItem(initial, (item) => item.sourceRowId === id));
    const resource = first!.effectiveResourceCd!;
    const laneRevisions = { [resource]: initial.laneRevisions![resource]! };
    const reorder = (item: GrindingPlanningBoardItem, target: GrindingPlanningBoardItem) => service().updateGrindingPlanningBoardResourceOrder({
      siteKey: fixture.siteKey, sourceRevision: initial.sourceRevision, laneRevisions,
      itemId: item.itemId, itemRevision: item.itemRevision,
      targetItemId: target.itemId, targetItemRevision: target.itemRevision, placement: 'before'
    });
    const state = await import('../grinding-planning-board/state.js');
    const originalLock = state.lockState;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let holderPid = 0;
    const spy = vi.spyOn(state, 'lockState').mockImplementation(async (client, siteKey) => {
      const locked = await originalLock(client, siteKey);
      if (siteKey === fixture.siteKey && !holderPid) {
        const [backend] = await client.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        holderPid = backend!.pid;
        await gate;
      }
      return locked;
    });
    const settled = (promise: Promise<unknown>) => Promise.allSettled([promise]).then(([result]) => result!);
    const saveA = settled(reorder(third!, first!));
    let saveB: ReturnType<typeof settled> | undefined;
    try {
      await vi.waitFor(() => expect(holderPid).toBeGreaterThan(0), { timeout: 5000 });
      saveB = settled(reorder(second!, first!));
      await vi.waitFor(async () => {
        const [waiting] = await db().$queryRaw<Array<{ blocked: boolean }>>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE ${holderPid} = ANY(pg_blocking_pids(pid))
              AND query LIKE '%ProductionScheduleGrindingPlanningBoardState%'
          ) AS blocked`;
        expect(waiting!.blocked).toBe(true);
      }, { timeout: 5000, interval: 20 });
    } finally {
      release();
      await saveA;
      spy.mockRestore();
    }
    expect((await saveA).status).toBe('fulfilled');
    const resultB = await saveB!;
    expect(resultB.status).toBe('rejected');
    expect((resultB as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409 });
  });

  it('keeps an override on a same-logical-key winner and ignores legacy record changes', async () => {
    const fixture = await createFixture();
    const [oldRow] = await addRows(fixture, [{ fseiban: `${fixture.prefix}-WINNER`, fhincd: 'PART-W', processOrder: '1', productNo: '1' }]);
    const first = await boardFor(fixture);
    const oldItem = boardItem(first, (item) => item.sourceRowId === oldRow);
    await updateItem(fixture, oldItem, { resourceCd: '581' }, first.sourceRevision);
    const [newRow] = await addRows(fixture, [{ fseiban: `${fixture.prefix}-WINNER`, fhincd: 'PART-W', processOrder: '1', productNo: '2' }]);
    // The old number has process state X: marking hides it and carries the override over to the new number.
    await refreshSupersededProductionScheduleRows(db(), { statusByKey: new Map([[buildFkojunstMailStatusKey({ fkojun: '1', fkoteicd: '305', fsezono: '1' }), 'X']]) });
    const afterWinner = await boardFor(fixture);
    const winnerItem = boardItem(afterWinner, (item) => item.fseiban === `${fixture.prefix}-WINNER`);
    expect(winnerItem.sourceRowId).toBe(newRow);
    expect(winnerItem.itemId).not.toBe(oldItem.itemId);
    expect(winnerItem.effectiveResourceCd).toBe('581');
    await db().productionScheduleRowNote.deleteMany({ where: { csvDashboardRowId: oldRow } });
    await db().productionScheduleOrderSupplement.deleteMany({ where: { csvDashboardRowId: oldRow } });
    await db().productionScheduleOrderAssignment.deleteMany({ where: { csvDashboardRowId: oldRow } });
    await db().csvDashboardRow.delete({ where: { id: oldRow } });
    const afterOldWinnerDelete = await boardFor(fixture);
    expect(boardItem(afterOldWinnerDelete, (item) => item.fseiban === `${fixture.prefix}-WINNER`)).toMatchObject({ sourceRowId: newRow, itemId: winnerItem.itemId, effectiveResourceCd: '581' });

    const splitFixture = await createFixture();
    const [parentRow] = await addRows(splitFixture, [{ fseiban: `${splitFixture.prefix}-SPLIT`, splitQuantity: 2, requiredMinutes: '100', rank: 4 }]);
    const splitId = splitFixture.splitIds[0]!;
    await db().productionScheduleOrderSplitAssignment.create({ data: {
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, splitId,
      siteKey: splitFixture.siteKey, location: splitFixture.siteKey, resourceCd: '305', orderNumber: 1
    } });
    const withLegacy = await boardFor(splitFixture);
    const parent = boardItem(withLegacy, (item) => item.sourceRowId === parentRow);
    expect(withLegacy.items).toHaveLength(1);
    expect(parent).toMatchObject({ kind: 'row', plannedQuantity: 5, requiredMinutes: 100, originalRank: 4 });
    await db().productionScheduleGrindingPlanningBoardOverride.create({ data: {
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: splitFixture.siteKey,
      itemKey: `split:${splitId}`, overrideResourceCd: '581', alternateRank: 1
    } });
    const legacyStore = snapshotStore();
    const beforeLegacyUpdate = await boardFor(splitFixture, { snapshotStore: legacyStore });
    expect(beforeLegacyUpdate.items).toEqual(withLegacy.items);
    await db().productionScheduleOrderSplit.update({ where: { id: splitId }, data: { splitQuantity: 99 } });
    const afterLegacyUpdate = await boardFor(splitFixture, { snapshotStore: legacyStore });
    expect(afterLegacyUpdate.items).toEqual(withLegacy.items);
    expect(afterLegacyUpdate.sourceRevision).toBe(beforeLegacyUpdate.sourceRevision);
    // Every first-page read issues a new snapshotId; a reader already paging must keep its snapshot.
    await expect(boardFor(splitFixture, { cursor: 0, snapshotId: beforeLegacyUpdate.snapshotId, snapshotStore: legacyStore })).resolves.toMatchObject({ items: withLegacy.items });
    await db().productionScheduleOrderSplit.delete({ where: { id: splitId } });
    await expect(updateItem(splitFixture, parent, { resourceCd: '581' }, withLegacy.sourceRevision)).resolves.toBeDefined();
  });

  it('lists due-window seiban candidates with canonical due precedence and effective completion', async () => {
    const fixture = await createFixture();
    const seiban = (label: string) => `${fixture.prefix.slice(-8)}-${label}`;
    const canonical = seiban('A');
    const done = seiban('DONE');
    const external = seiban('EXT');
    const edge = seiban('EDGE');
    const outside = seiban('OUT');
    const cutting = seiban('CUT');

    await addRows(fixture, [
      { fseiban: canonical, fhincd: 'MH-A', fhinmei: '機種Ａ', dueDate: '2026-09-20', processOrder: '1' },
      { fseiban: canonical, fhincd: 'PART-A', fhinmei: '部品Ａ', dueDate: '2026-10-11', processOrder: '2' },
      { fseiban: done, fhincd: 'PART-DONE', dueDate: '2026-09-15', completed: true },
      { fseiban: external, fhincd: 'PART-EXT', dueDate: '2026-09-15', externallyCompleted: true },
      { fseiban: edge, fhincd: 'PART-EDGE', dueDate: '2026-10-11' },
      { fseiban: outside, fhincd: 'PART-OUT', dueDate: '2026-08-10', processOrder: '1' },
      { fseiban: outside, fhincd: 'PART-OUT-2', dueDate: '2026-09-15', processOrder: '2' },
      { fseiban: cutting, fhincd: 'PART-CUT', resourceCd: '700', dueDate: '2026-09-16' }
    ]);
    await db().productionScheduleGrindingPlanningBoardProcessState.updateMany({
      where: { siteKey: fixture.siteKey }, data: { seibanOrder: [] }
    });
    expect((await boardFor(fixture)).registeredFseibans).toEqual([]);
    await db().productionScheduleSeibanDueDate.create({
      data: {
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        fseiban: canonical,
        dueDate: new Date('2026-08-11T00:00:00.000Z')
      }
    });

    const incomplete = await candidates().getGrindingPlanningBoardSeibanCandidates({
      siteKey: fixture.siteKey,
      category: 'grinding',
      completionFilter: 'incomplete',
      now: new Date('2026-09-10T15:00:00.000Z')
    });
    expect(incomplete).toMatchObject({
      today: '2026-09-11',
      rangeStart: '2026-08-11',
      rangeEnd: '2026-12-11',
      completionFilter: 'incomplete'
    });
    expect(incomplete.candidates).toEqual([
      expect.objectContaining({
        fseiban: canonical,
        machineName: '機種Ａ',
        dueDate: '2026-08-11',
        completedProcessCount: 0,
        totalProcessCount: 2,
        isCompleted: false
      }),
      expect.objectContaining({ fseiban: edge, dueDate: '2026-10-11', isCompleted: false })
    ]);
    expect(incomplete.candidates.some((candidate) => candidate.fseiban === done)).toBe(false);
    expect(incomplete.candidates.some((candidate) => candidate.fseiban === outside)).toBe(false);
    expect(incomplete.candidates.some((candidate) => candidate.fseiban === cutting)).toBe(false);

    const all = await candidates().getGrindingPlanningBoardSeibanCandidates({
      siteKey: fixture.siteKey,
      category: 'grinding',
      completionFilter: 'all',
      now: new Date('2026-09-10T15:00:00.000Z')
    });
    expect(all.candidates.map((candidate) => candidate.fseiban)).toEqual([canonical, done, external, edge]);
    expect(all.candidates.find((candidate) => candidate.fseiban === done)).toMatchObject({
      completedProcessCount: 1,
      totalProcessCount: 1,
      isCompleted: true
    });
    expect(all.candidates.find((candidate) => candidate.fseiban === external)).toMatchObject({
      completedProcessCount: 1,
      totalProcessCount: 1,
      isCompleted: true
    });

    const cuttingCandidates = await candidates().getGrindingPlanningBoardSeibanCandidates({
      siteKey: fixture.siteKey,
      category: 'cutting',
      completionFilter: 'incomplete',
      now: new Date('2026-09-10T15:00:00.000Z')
    });
    expect(cuttingCandidates.candidates.map((candidate) => candidate.fseiban)).toEqual([cutting]);

    const fseibans = Array.from({ length: 300 }, (_, index) => seiban(`BULK-${index}`));
    await addRows(fixture, fseibans.map((fseiban, index) => ({
      fseiban, fhincd: 'PART-BULK', productNo: `BULK-${index}`, dueDate: '2026-09-20'
    })));
    const current = await boardFor(fixture);
    await expect(service().updateGrindingPlanningBoardSeibanOrder({
      siteKey: fixture.siteKey, process: 'grinding', sourceRevision: current.sourceRevision, fseibans
    })).resolves.toMatchObject({ seibanOrder: fseibans });
  });

  it('windows, orders and shows seiban candidates by the Excel parts-complete date first, like the registered seiban due', async () => {
    const fixture = await createFixture();
    const seiban = (label: string) => `${fixture.prefix.slice(-8)}-${label}`;
    const excelIn = seiban('XIN');
    const excelOut = seiban('XOUT');
    const excelLater = seiban('XLATE');
    const scheduleOnly = seiban('SONLY');
    await addRows(fixture, [
      { fseiban: excelIn, fhincd: 'PART-XIN', dueDate: '2026-08-01' },
      { fseiban: excelOut, fhincd: 'PART-XOUT', dueDate: '2026-09-12' },
      { fseiban: excelLater, fhincd: 'PART-XLATE', dueDate: '2026-09-14' },
      { fseiban: scheduleOnly, fhincd: 'PART-SONLY', dueDate: '2026-09-20' }
    ]);
    const run = await db().productionScheduleDScheduleMinutesImportRun.create({ data: {
      gmailMessageId: `${fixture.prefix}-candidates`, subject: 'candidates', filename: 'fixture.xlsx',
      meetingDate: new Date('2026-09-01T00:00:00Z'), receivedAt: new Date('2026-09-01T00:00:00Z'),
      status: 'COMPLETED', warnings: [], autoRegisteredSeibans: []
    } });
    try {
      await db().productionScheduleDScheduleMinutes.createMany({ data: ([
        [excelIn, '2026-11-20'], [excelOut, '2027-01-05'], [excelLater, '2026-10-01']
      ] as const).map(([fseiban, date], sourceRow) => ({
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban, partsCompleteDate: new Date(`${date}T00:00:00Z`),
        excelChangedAt: new Date('2026-09-01T00:00:00Z'), outsourceMarks: [], surfaceSendOutDates: [],
        sourceRunId: run.id, sourceRow
      })) });

      const result = await candidates().getGrindingPlanningBoardSeibanCandidates({
        siteKey: fixture.siteKey,
        category: 'grinding',
        completionFilter: 'all',
        now: new Date('2026-09-10T15:00:00.000Z')
      });
      const mine = new Set([excelIn, excelOut, excelLater, scheduleOnly]);
      expect(result.candidates.filter((candidate) => mine.has(candidate.fseiban))
        .map(({ fseiban, dueDate }) => ({ fseiban, dueDate }))).toEqual([
        { fseiban: scheduleOnly, dueDate: '2026-09-20' },
        { fseiban: excelLater, dueDate: '2026-10-01' },
        { fseiban: excelIn, dueDate: '2026-11-20' }
      ]);
    } finally {
      await db().productionScheduleDScheduleMinutes.deleteMany({ where: { sourceRunId: run.id } });
      await db().productionScheduleDScheduleMinutesImportRun.delete({ where: { id: run.id } });
    }
  });

  it('windows, orders and shows seiban candidates by the due of every row of the seiban, like registration', async () => {
    const fixture = await createFixture();
    const seiban = (label: string) => `${fixture.prefix.slice(-8)}-${label}`;
    // Ordered by this category's rows the seibans would read A, B, C; by every row of the seiban they read B, A, C.
    const ownOnly = seiban('A-OWN');
    const earlier = seiban('B-EARLIER');
    const viaOther = seiban('C-VIAOTHER');
    // Its cutting row is due before the window but its grinding row is in it: still offered, shown by the older date.
    const otherOverdue = seiban('D-OVERDUE');
    await addRows(fixture, [
      { fseiban: otherOverdue, fhincd: 'PART-DG', dueDate: '2026-10-01' },
      { fseiban: otherOverdue, fhincd: 'PART-DC', dueDate: '2026-07-01', resourceCd: '100', processOrder: '2' },
      { fseiban: ownOnly, fhincd: 'PART-OG', dueDate: '2026-09-20' },
      { fseiban: earlier, fhincd: 'PART-EG', dueDate: '2026-10-30' },
      { fseiban: earlier, fhincd: 'PART-EC', dueDate: '2026-09-12', resourceCd: '100', processOrder: '2' },
      { fseiban: viaOther, fhincd: 'PART-VG', dueDate: '2027-02-01' },
      { fseiban: viaOther, fhincd: 'PART-VC', dueDate: '2026-09-25', resourceCd: '100', processOrder: '2' }
    ]);

    const result = await candidates().getGrindingPlanningBoardSeibanCandidates({
      siteKey: fixture.siteKey,
      category: 'grinding',
      completionFilter: 'all',
      now: new Date('2026-09-10T15:00:00.000Z')
    });
    const registered = await candidates().readSeibanRegistrationDates(db(), [ownOnly, earlier, viaOther, otherOverdue]);
    const mine = new Set([ownOnly, earlier, viaOther, otherOverdue]);
    expect(result.candidates.filter((candidate) => mine.has(candidate.fseiban))
      .map(({ fseiban, dueDate, totalProcessCount }) => ({ fseiban, dueDate, totalProcessCount }))).toEqual([
      { fseiban: otherOverdue, dueDate: registered.get(otherOverdue), totalProcessCount: 1 },
      { fseiban: earlier, dueDate: registered.get(earlier), totalProcessCount: 1 },
      { fseiban: ownOnly, dueDate: registered.get(ownOnly), totalProcessCount: 1 },
      { fseiban: viaOther, dueDate: registered.get(viaOther), totalProcessCount: 1 }
    ]);
    expect([registered.get(otherOverdue), registered.get(earlier), registered.get(ownOnly), registered.get(viaOther)])
      .toEqual(['2026-07-01', '2026-09-12', '2026-09-20', '2026-09-25']);
  });

  it('finds seiban candidates whose only date inside the window is the row note, the planned end or the seiban due', async () => {
    const fixture = await createFixture();
    const [note, planned, seibanDue] = ['NOTE', 'PLAN', 'SEIBAN'].map((label) => `${fixture.prefix.slice(-8)}-${label}`) as [string, string, string];
    const [noteRow, plannedRow] = await addRows(fixture, [
      { fseiban: note, fhincd: 'PART-N', dueDate: '2026-09-20' },
      { fseiban: planned, fhincd: 'PART-P', dueDate: '2026-09-21' },
      { fseiban: seibanDue, fhincd: 'PART-S', dueDate: '2027-06-01' }
    ]);
    await db().productionScheduleOrderSupplement.updateMany({
      where: { csvDashboardRowId: noteRow! }, data: { plannedEndDate: new Date('2027-06-01T00:00:00.000Z') }
    });
    await db().productionScheduleRowNote.updateMany({ where: { csvDashboardRowId: plannedRow! }, data: { dueDate: null } });
    await db().productionScheduleSeibanDueDate.create({ data: {
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: seibanDue, dueDate: new Date('2026-09-22T00:00:00.000Z')
    } });

    const result = await candidates().getGrindingPlanningBoardSeibanCandidates({
      siteKey: fixture.siteKey, category: 'grinding', completionFilter: 'all', now: new Date('2026-09-10T15:00:00.000Z')
    });
    expect(result.candidates.filter(({ fseiban }) => [note, planned, seibanDue].includes(fseiban))
      .map(({ fseiban, dueDate }) => [fseiban, dueDate]))
      .toEqual([[note, '2026-09-20'], [planned, '2026-09-21'], [seibanDue, '2026-09-22']]);
  });

  it('counts an overlapping order row once in seiban candidates and ignores superseded rows', async () => {
    const fixture = await createFixture();
    const overlapping = await createFixture(); // the supplement source key allows one such row per fixture
    const fseiban = `${fixture.prefix.slice(-8)}-DUP`;
    const row: RowSpec = { fseiban, fhincd: 'PART-DUP', processOrder: '1', productNo: '1', dueDate: '2026-09-25' };
    // The older of the overlapping rows is not the listed one: neither its due nor its completion may count.
    const [older, superseded] = await addRows(fixture, [
      { ...row, dueDate: '2026-09-14', completed: true },
      { fseiban, fhincd: 'PART-OLD', processOrder: '2', productNo: '2', dueDate: '2026-09-12' }
    ]);
    await addRows(overlapping, [row]);
    await db().csvDashboardRow.update({ where: { id: older! }, data: { createdAt: new Date('2026-09-01T00:00:00.000Z') } });
    await db().csvDashboardRow.update({ where: { id: superseded! }, data: { supersededAt: new Date() } });

    const result = await candidates().getGrindingPlanningBoardSeibanCandidates({
      siteKey: fixture.siteKey,
      category: 'grinding',
      completionFilter: 'all',
      now: new Date('2026-09-10T15:00:00.000Z')
    });
    expect(result.candidates.filter((candidate) => candidate.fseiban === fseiban)).toEqual([
      expect.objectContaining({ dueDate: '2026-09-25', completedProcessCount: 0, totalProcessCount: 1 })
    ]);
  });
  describe('テスト加工の棒', () => {
    const testApi = () => import('../grinding-planning-board/test-bars.js');
    const ref = (item: import('@raspi-system/shared-types').GrindingPlanningBoardBar) => ({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version });
    async function setup(resourceCd = '305', includeLoad = true) {
      const f = await createFixture();
      const lot = randomUUID().replaceAll('-', '').slice(0, 7);
      if (!['305', '581', '1'].includes(resourceCd)) {
        const name = `${f.prefix}-${resourceCd}`; f.resourceNames.push(name);
        await db().productionScheduleResourceMaster.create({ data: { resourceCd, resourceName: name, resourceClassCd: 'M02', resourceGroupCd: 'IT' } });
      }
      await addRows(f, [{ fseiban: `${lot}A`, fhincd: 'A', resourceCd, plannedQuantity: 2 },
        { fseiban: `${lot}B`, fhincd: 'B', resourceCd, plannedQuantity: 1 }]);
      const board = await boardFor(f, { category: 'all', view: 'resource', includePieces: true, includeLoad });
      return { f, board, api: await testApi(), resourceCd };
    }
    const read = (f: Fixture, extra = {}) => boardFor(f, { category: 'all', view: 'resource', includePieces: true, ...extra });
    async function make(s: Awaited<ReturnType<typeof setup>>, after?: import('@raspi-system/shared-types').GrindingPlanningBoardBar, resourceCd = s.resourceCd) {
      return s.api.createPlanningTestBar({ siteKey: s.f.siteKey, sourceRevision: (await read(s.f)).sourceRevision, resourceCd, minutes: 30, afterItem: after && ref(after) });
    }
    const lane = async (s: Awaited<ReturnType<typeof setup>>, resource = s.resourceCd) => {
      const b = await read(s.f);
      return s.api.mixedPlanningLane(b.items, b.testBars ?? [], b.seibanOrder, resource).map((item) => item.itemId);
    };
    it('inserts at the head without a selected bar', async () => {
      const s = await setup(); const result = await make(s);
      expect((await lane(s))[0]).toBe(result.testBar.itemId);
      expect(result.testBar).toMatchObject({ name: 'テスト1', minutes: 30, resourceCd: '305', kind: 'test' });
      expect(result.testBar).not.toHaveProperty('sourceRowId'); expect(result.testBar).not.toHaveProperty('fseiban');
      expect((await read(s.f)).seibanOrder).toEqual(s.board.seibanOrder);
    });
    it('inserts immediately after the selected bar on the same machine', async () => {
      const s = await setup(); const after = s.board.items[0]!; const result = await make(s, after);
      expect(await lane(s)).toEqual([after.itemId, result.testBar.itemId, s.board.items[1]!.itemId]);
    });
    it('uses the head when the selected bar belongs to another machine', async () => {
      const s = await setup(); const result = await make(s, s.board.items[0], '581');
      expect(await lane(s, '581')).toEqual([result.testBar.itemId]);
    });
    it('numbers server-side across resources without reusing deleted sequences', async () => {
      const s = await setup(); const one = await make(s);
      await s.api.mutatePlanningTestBar({ siteKey: s.f.siteKey, id: one.testBar.itemId.slice(5), sourceRevision: one.sourceRevision, expectedVersion: one.testBar.version, action: 'delete' });
      const two = await make(s, undefined, '581'); const three = await make(s);
      expect([one.testBar.name, two.testBar.name, three.testBar.name]).toEqual(['テスト1', 'テスト2', 'テスト3']);
      expect(three.nextTestBarSequence).toBe(4);
    });
    it('soft deletes and restores the same ID and slot', async () => {
      const s = await setup(); const created = await make(s, s.board.items[0]);
      const gone = await s.api.mutatePlanningTestBar({ siteKey: s.f.siteKey, id: created.testBar.itemId.slice(5), sourceRevision: created.sourceRevision, expectedVersion: created.testBar.version, action: 'delete' });
      expect((await read(s.f)).testBars).toEqual([]);
      const restored = await s.api.mutatePlanningTestBar({ siteKey: s.f.siteKey, id: created.testBar.itemId.slice(5), sourceRevision: gone.sourceRevision, expectedVersion: gone.testBar.version, action: 'restore' });
      expect(restored.testBar.itemId).toBe(created.testBar.itemId);
      expect((await lane(s))[1]).toBe(created.testBar.itemId);
    });
    it('completes manually and can return to incomplete', async () => {
      const s = await setup(); const created = await make(s);
      const completed = await s.api.mutatePlanningTestBar({ siteKey: s.f.siteKey, id: created.testBar.itemId.slice(5), sourceRevision: created.sourceRevision, expectedVersion: created.testBar.version, action: 'complete' });
      expect(completed.testBar.isCompleted).toBe(true); expect(await lane(s)).not.toContain(created.testBar.itemId);
      const undone = await s.api.mutatePlanningTestBar({ siteKey: s.f.siteKey, id: created.testBar.itemId.slice(5), sourceRevision: completed.sourceRevision, expectedVersion: completed.testBar.version, action: 'incomplete' });
      expect(undone.testBar.isCompleted).toBe(false); expect(await lane(s)).toContain(created.testBar.itemId);
    });
    it('moves tests relative to normal bars and normal bars relative to tests', async () => {
      const s = await setup(); const created = await make(s); const b = await read(s.f);
      const first = b.items[0]!, second = b.items[1]!;
      await service().updateGrindingPlanningBoardResourceOrder({ siteKey: s.f.siteKey, sourceRevision: b.sourceRevision,
        ...ref(created.testBar), targetItemId: second.itemId, targetItemRevision: second.itemRevision, targetOverrideVersion: second.version, placement: 'after' });
      expect(await lane(s)).toEqual([first.itemId, second.itemId, created.testBar.itemId]);
      const fresh = await read(s.f); const test = fresh.testBars![0]!, normal = fresh.items.find((item) => item.itemId === first.itemId)!;
      await service().updateGrindingPlanningBoardResourceOrder({ siteKey: s.f.siteKey, sourceRevision: fresh.sourceRevision, ...ref(normal),
        targetItemId: test.itemId, targetItemRevision: test.itemRevision, targetOverrideVersion: test.version, placement: 'after' });
      expect(await lane(s)).toEqual([second.itemId, test.itemId, first.itemId]);
    });
    it('accepts a mixed bulk order', async () => {
      const s = await setup(); await make(s); const b = await read(s.f); const ids = [b.items[1]!, b.testBars![0]!, b.items[0]!];
      await service().updateGrindingPlanningBoardResourceOrderBulk({ siteKey: s.f.siteKey, sourceRevision: b.sourceRevision, resourceCd: s.resourceCd, items: ids.map(ref) });
      expect(await lane(s)).toEqual(ids.map((item) => item.itemId));
    });
    it('rejects moving a test to a different machine', async () => {
      const s = await setup(); const a = await make(s); const other = await make(s, undefined, '581');
      const b = await read(s.f); const source = b.testBars!.find((item) => item.itemId === a.testBar.itemId)!;
      await expect(service().updateGrindingPlanningBoardResourceOrder({ siteKey: s.f.siteKey, sourceRevision: b.sourceRevision, ...ref(source),
        targetItemId: other.testBar.itemId, targetItemRevision: other.testBar.itemRevision, targetOverrideVersion: other.testBar.version, placement: 'after' })).rejects.toMatchObject({ statusCode: 409, code: 'RESOURCE_ORDER_PANE_MISMATCH' });
      await expect(service().updateGrindingPlanningBoardResourceOrderBulk({ siteKey: s.f.siteKey, sourceRevision: b.sourceRevision, resourceCd: '581', items: [ref(source)] })).rejects.toMatchObject({ statusCode: 409 });
    });
    it('rejects old board and test versions with STALE errors', async () => {
      const s = await setup(); const a = await make(s);
      await expect(s.api.createPlanningTestBar({ siteKey: s.f.siteKey, sourceRevision: s.board.sourceRevision, resourceCd: s.resourceCd, minutes: 30 })).rejects.toMatchObject({ statusCode: 409, code: 'STALE_PLANNING_BOARD_ORDER' });
      await expect(s.api.mutatePlanningTestBar({ siteKey: s.f.siteKey, id: a.testBar.itemId.slice(5), sourceRevision: a.sourceRevision, expectedVersion: 0, action: 'delete' })).rejects.toMatchObject({ statusCode: 409, code: 'STALE_TEST_BAR' });
    });
    it.each([4, 1441, 5.5])('rejects invalid minutes %s', async (minutes) => {
      const s = await setup(); await expect(s.api.createPlanningTestBar({ siteKey: s.f.siteKey, sourceRevision: s.board.sourceRevision, resourceCd: s.resourceCd, minutes })).rejects.toMatchObject({ statusCode: 400 });
    });
    it('keeps the test ID after CSV reimport replaces the winner', async () => {
      const s = await setup(); const a = await make(s); const old = s.board.items[0]!;
      const dashboard = await db().csvDashboard.findUniqueOrThrow({ where: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID } });
      const row = await db().csvDashboardRow.findUniqueOrThrow({ where: { id: old.sourceRowId } });
      const incoming = { ...row.rowData as Record<string, string>, ProductNo: '9999999999' };
      const columns = Object.keys(incoming);
      try {
        await db().csvDashboard.update({ where: { id: dashboard.id }, data: { enabled: true, ingestMode: 'DEDUP', dateColumnName: null,
          dedupKeyColumns: ['FSEIBAN', 'FHINCD', 'FSIGENCD', 'FKOJUN'], columnDefinitions: columns.map((name) => ({ internalName: name, displayName: name, csvHeaderCandidates: [name], dataType: 'string' })) } });
        const { CsvDashboardIngestor } = await import('../../csv-dashboard/csv-dashboard-ingestor.js');
        await new CsvDashboardIngestor().ingestFromGmail(dashboard.id, `${columns.join(',')}\n${Object.values(incoming).join(',')}\n`, undefined, s.f.siteKey);
        const fresh = await read(s.f); expect(fresh.items.find((item) => item.itemId === old.itemId)?.sourceRowId).not.toBe(old.sourceRowId);
        expect(fresh.testBars![0]!.itemId).toBe(a.testBar.itemId);
      } finally {
        const rows = await db().csvDashboardRow.findMany({ where: { csvDashboardId: dashboard.id, rowData: { path: ['FSEIBAN'], equals: old.fseiban } }, select: { id: true } });
        s.f.rowIds.push(...rows.map((entry) => entry.id));
        await db().csvDashboardIngestRun.deleteMany({ where: { messageSubject: s.f.siteKey } });
        await db().csvDashboard.update({ where: { id: dashboard.id }, data: { enabled: dashboard.enabled, ingestMode: dashboard.ingestMode,
          dateColumnName: dashboard.dateColumnName, dedupKeyColumns: dashboard.dedupKeyColumns, columnDefinitions: dashboard.columnDefinitions as Prisma.InputJsonValue } });
      }
    });
    it.each(['auto', 'completion', 'override'] as const)('reads all pages and deferred load as of the start across %s', async change => {
      const { f } = await setup(change === 'auto' ? '761' : '305', false);
      const { siteKey } = f;
      const pieces = await import('../grinding-planning-board/planning-piece-cache.js');
      const source = await import('../grinding-planning-board/source.js');
      const state = await import('../grinding-planning-board/state.js');
      const loads = await import('../grinding-planning-board-load-summary.js');
      const { clearPlanningSourcesForTests } = await import('../grinding-planning-board/planning-source-cache.js');
      const { readGrindingPlanningBoardLoadSummary: summarize } = loads;
      const store = snapshotStore();
      const params = { snapshotStore: store, pageSize: 1 };
      const load = () => service().getGrindingPlanningBoardLoad({ siteKey, category: 'all' });
      const full = async () => {
        clearPlanningSourcesForTests();
        const uncached = vi.spyOn(loads, 'readGrindingPlanningBoardLoadSummary')
          .mockImplementation(input => summarize({ ...input, cache: undefined }));
        try {
          return await read(f, { snapshotStore: snapshotStore() });
        } finally { uncached.mockRestore(); }
      };
      if (change === 'auto') {
        vi.stubEnv('SESSAKU_PIECES_CREATE_ENABLED', 'true');
        await db().productionScheduleGrindingPlanningBoardResourceCapacity.create({
          data: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, resourceCd: '761', dailyHours: 8, unitSplitEnabled: true }
        });
      }
      let release!: () => void;
      const committed = new Promise<void>(resolve => { release = resolve; });
      try {
        const before = await full();
        expect(before.items).toHaveLength(2);
        const parent = before.items.find(item => item.fhincd === 'A')!;
        clearPlanningSourcesForTests();
        // Hold the standalone load just before SQL. The board will reach a different boundary.
        let ready!: () => void;
        const waiting = new Promise<void>(resolve => { ready = resolve; });
        vi.spyOn(loads, 'readGrindingPlanningBoardLoadSummary').mockImplementationOnce(async input => {
          ready();
          await committed;
          return summarize({ ...input, cache: undefined });
        });
        const deferred = load();
        await Promise.race([waiting, deferred.then(() => { throw new Error('load missed the barrier'); })]);
        const { preparePlanningPieces } = pieces;
        let splitDuringRead = 0;
        const { readOverrides } = source;
        const { readPlanningSnapshotGenerationDetails } = state;
        if (change === 'auto') {
          vi.spyOn(pieces, 'preparePlanningPieces').mockImplementationOnce(async (...args) => {
            const { autoSplitSessakuUnits } = await import('../sessaku-pieces/auto-unit-split.service.js');
            splitDuringRead = (await autoSplitSessakuUnits({ siteKey })).splitCount;
            return preparePlanningPieces(...args);
          });
        } else if (change === 'completion') {
          vi.spyOn(state, 'readPlanningSnapshotGenerationDetails').mockImplementationOnce(async (...args) => {
            const generation = await readPlanningSnapshotGenerationDetails(...args);
            await db().productionScheduleProgress.create({ data: {
              csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, csvDashboardRowId: parent.sourceRowId, isCompleted: true
            } });
            return generation;
          });
        } else {
          vi.spyOn(source, 'readOverrides').mockImplementationOnce(async (...args) => {
            await updateItem(f, parent, { resourceCd: '581' }, before.sourceRevision);
            return readOverrides(...args);
          });
        }
        const first = await read(f, params).finally(release);
        expect(splitDuringRead).toBe(change === 'auto' ? 1 : 0);
        expect(first.nextCursor).toBe('1');
        const second = await read(f, { ...params, cursor: 1, snapshotId: first.snapshotId });
        expect(second.snapshotId).toBe(first.snapshotId);
        expect(second.nextCursor).toBeNull();
        for (const page of [first, second]) {
          expect(page).toEqual({ ...before, items: [before.items[page === first ? 0 : 1]],
            snapshotId: first.snapshotId, nextCursor: page.nextCursor });
        }
        expect(await deferred).toEqual({ load: before.load, unknownRequiredMinutesCount: before.unknownRequiredMinutesCount });
        const next = await read(f, { snapshotStore: store });
        expect(next.items).not.toEqual(before.items);
        const fresh = await full();
        expect(next).toEqual({ ...fresh, snapshotId: next.snapshotId });
        expect(await load()).toEqual({ load: fresh.load, unknownRequiredMinutesCount: fresh.unknownRequiredMinutesCount });
        expect(store.get(next.snapshotId!)!.generationToken).toBe(await state.readPlanningSnapshotGenerationToken(siteKey));
        expect(store.get(first.snapshotId!)!.generationToken).not.toBe(store.get(next.snapshotId!)!.generationToken);
      } finally {
        release();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
      }
    });

    it.each(['split', 'auto', 'merge'] as const)('preserves the relative slot after %s on an arbitrary enabled resource', async (mode) => {
      const s = await setup('761'); vi.stubEnv('SESSAKU_PIECES_CREATE_ENABLED', 'true');
      try {
        await db().productionScheduleGrindingPlanningBoardResourceCapacity.create({ data: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: s.f.siteKey, resourceCd: '761', dailyHours: 8, unitSplitEnabled: true } });
        const a = await make(s, s.board.items[0]); const before = await read(s.f); const parent = before.items[0]!;
        const pieces = await import('../sessaku-pieces/sessaku-pieces.service.js');
        if (mode === 'auto') {
          await db().productionScheduleOrderSupplement.updateMany({ where: { csvDashboardRowId: before.items[1]!.sourceRowId }, data: { plannedQuantity: 2 } });
          const { autoSplitSessakuUnits } = await import('../sessaku-pieces/auto-unit-split.service.js');
          expect((await autoSplitSessakuUnits({ siteKey: s.f.siteKey })).splitCount).toBe(2);
        } else {
          await pieces.splitSessakuPieces({ siteKey: s.f.siteKey, parentItemId: parent.itemId, itemRevision: parent.itemRevision, expectedPieceSetVersion: parent.pieceSetVersion ?? 0, quantities: [1, 1] });
          if (mode === 'merge') {
            const split = (await read(s.f)).items.filter((item) => item.parentItemId === parent.itemId);
            await pieces.mergeSessakuPieces({ siteKey: s.f.siteKey, parentItemId: parent.itemId, pieceIds: split.map((item) => item.pieceId!), expectedPieceSetVersion: split[0]!.pieceSetVersion!, itemRevisions: Object.fromEntries(split.map((item) => [item.itemId, item.itemRevision])) });
          }
        }
        const fresh = await read(s.f); const ordered = await lane(s); const testAt = ordered.indexOf(a.testBar.itemId);
        const parentPieces = fresh.items.filter((item) => item.parentItemId === parent.itemId || item.itemId === parent.itemId);
        expect(parentPieces.length).toBeGreaterThan(0);
        expect(parentPieces.every((item) => ordered.indexOf(item.itemId) < testAt)).toBe(true);
        expect(testAt).toBe(ordered.length - (mode === 'auto' ? 3 : 2));
      } finally { vi.unstubAllEnvs(); }
    });
    it('adds to both list and deferred load, excluding complete and deleted tests', async () => {
      const s = await setup(); const baseline = (await read(s.f)).load.find((load) => load.resourceCd === s.resourceCd)!;
      const a = await make(s); const b = await read(s.f);
      const load = b.load.find((load) => load.resourceCd === s.resourceCd)!;
      expect(load.originalRequiredMinutes).toBe((baseline.originalRequiredMinutes ?? 0) + 30);
      expect(load.alternateRequiredMinutes).toBe((baseline.alternateRequiredMinutes ?? 0) + 30);
      expect((await service().getGrindingPlanningBoardLoad({ siteKey: s.f.siteKey, category: 'all' })).load).toEqual(b.load);
      const complete = await s.api.mutatePlanningTestBar({ siteKey: s.f.siteKey, id: a.testBar.itemId.slice(5), sourceRevision: b.sourceRevision, expectedVersion: a.testBar.version, action: 'complete' });
      expect((await read(s.f)).load.find((load) => load.resourceCd === s.resourceCd)).toEqual(baseline);
      const pending = await s.api.mutatePlanningTestBar({ siteKey: s.f.siteKey, id: a.testBar.itemId.slice(5), sourceRevision: complete.sourceRevision, expectedVersion: complete.testBar.version, action: 'incomplete' });
      await s.api.mutatePlanningTestBar({ siteKey: s.f.siteKey, id: a.testBar.itemId.slice(5), sourceRevision: pending.sourceRevision, expectedVersion: pending.testBar.version, action: 'delete' });
      expect((await service().getGrindingPlanningBoardLoad({ siteKey: s.f.siteKey, category: 'all' })).load.find((load) => load.resourceCd === s.resourceCd)).toEqual(baseline);
    });
    it('keeps tests independent of seiban selection and schedule-source filters', async () => {
      const s = await setup(); const a = await make(s);
      const filtered = await read(s.f, { fseibans: ['not-registered'], scheduleSource: 'general' });
      expect(filtered.items).toEqual([]); expect(filtered.testBars!.map((item) => item.itemId)).toContain(a.testBar.itemId);
    });
    it('hides tests and prevents mutations from another site', async () => {
      const s = await setup(); const a = await make(s); const other = await setup(); const otherBoard = await read(other.f);
      expect(otherBoard.testBars).toEqual([]);
      await expect(s.api.mutatePlanningTestBar({ siteKey: other.f.siteKey, id: a.testBar.itemId.slice(5), sourceRevision: otherBoard.sourceRevision, expectedVersion: a.testBar.version, action: 'delete' })).rejects.toMatchObject({ statusCode: 404 });
    });
  });

});
