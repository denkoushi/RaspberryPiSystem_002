import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import pg from 'pg';
import ts from 'typescript';
import { afterAll, describe, expect, it, vi } from 'vitest';

import type { Prisma } from '@prisma/client';

import { ApiError } from '../../../lib/errors.js';
import { createPrismaClient } from '../../../lib/prisma-client.js';
import { isSerializationFailure } from '../../../lib/serialization-failure.js';
import {
  PRODUCTION_SCHEDULE_DASHBOARD_ID,
  PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID,
  PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID
} from '../constants.js';
import {
  buildGrindingPlanningBoardRowItemId,
  normalizeGrindingPlanningBoardResourceCd
} from '../grinding-planning-board-projection.js';
import { saveGrindingPlanningBoardResourcePartMinutes } from '../grinding-planning-board-resource-minutes.service.js';
import { replaceMissingStandardHoursProcesses } from '../missing-standard-hours-process.js';
import { mapToCreateInputs, runSeibanMachineNameSupplementReplacementTransaction } from '../seiban-machine-name-supplement-sync.pipeline.js';
import { lockOperationDefinitionPieces } from '../sessaku-pieces/piece-operation-definitions.js';
import { sessakuPieceKeyFromRow } from '../sessaku-pieces/piece-key.js';
import { lockSessakuPieceSourceRows, synchronizeSessakuPieceSources } from '../sessaku-pieces/piece-sync.js';
import { refreshSupersededProductionScheduleRows, statusByKeyFromDedupedMailRows } from '../superseded-order-marker.js';

// As in the board integration suite, use an explicitly dedicated DB or an isolated CI worker DB.
const testDatabaseUrl = (() => {
  const workerId = process.env.VITEST_POOL_ID;
  const explicitUrl = process.env.TEST_DATABASE_URL?.trim();
  const url = explicitUrl || process.env.DATABASE_URL;
  if (!url) return undefined;
  try {
    const { pathname } = new URL(url);
    if (explicitUrl && !['/', '/borrow_return', '/postgres', '/template0', '/template1'].includes(pathname)) return url;
    if (process.env.CI === 'true' && process.env.API_TEST_DB_PER_WORKER === '1' &&
        /^[1-9]\d*$/.test(workerId ?? '') && pathname === `/borrow_return_w${workerId}`) return url;
  } catch {
    return undefined;
  }
})();

const db = testDatabaseUrl ? createPrismaClient(testDatabaseUrl) : undefined;
const describeDatabase = db ? describe : describe.skip;
const lanes = ['MAIN', 'NEXT', 'THIRD', 'LATER', 'OTHER', '未設定'] as const;
const primarySite = 'site-a';
const otherSite = 'site-b';
const day = new Date('2026-12-07T00:00:00Z');
const nextDay = new Date('2026-12-08T00:00:00Z');
const sourceData = { FSEIBAN: 'SEIBAN-A', FHINCD: 'PART-日本', FSIGENCD: '　main\t', FKOJUN: '100', ProductNo: '01' };

function laneKeys(resources: readonly string[], sites = [primarySite]): string[] {
  return sites.flatMap((site) => resources.map((resource) => `${site}/${resource}`));
}

async function createRow(tx: Prisma.TransactionClient, csvDashboardId: string, rowData = sourceData) {
  const row = await tx.csvDashboardRow.create({ data: { csvDashboardId, occurredAt: day, rowData } });
  return { sourceRowId: row.id, itemKey: buildGrindingPlanningBoardRowItemId(rowData) };
}

async function fixture(tx: Prisma.TransactionClient, csvDashboardId?: string) {
  // The production dashboard id is fixed, and other suites in the same worker DB may have left it behind.
  // Delete someone else's dashboard (and its rows) only in a CI per-worker database.
  if (csvDashboardId) {
    const existing = await tx.csvDashboard.findUnique({ where: { id: csvDashboardId }, select: { name: true } });
    const disposable = /^\/borrow_return_w[1-9]\d*$/.test(new URL(testDatabaseUrl!).pathname);
    if (existing && existing.name !== 'Lane version test' && !disposable) {
      throw new Error(`Refusing to delete existing dashboard ${csvDashboardId}; use a disposable TEST_DATABASE_URL`);
    }
    await tx.csvDashboard.deleteMany({ where: { id: csvDashboardId } });
  }
  csvDashboardId ??= randomUUID();
  await tx.csvDashboard.create({
    data: { id: csvDashboardId, name: 'Lane version test', columnDefinitions: [], templateConfig: {} }
  });
  await tx.productionScheduleGrindingPlanningBoardLaneVersion.createMany({
    data: [
      { csvDashboardId, siteKey: '', resourceCd: '' },
      ...[primarySite, otherSite].flatMap((siteKey) => lanes.map((resourceCd) => ({ csvDashboardId, siteKey, resourceCd })))
    ], skipDuplicates: true
  });
  return {
    tx,
    csvDashboardId,
    site: { csvDashboardId, siteKey: primarySite },
    row: await createRow(tx, csvDashboardId)
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
type Mutation = () => Promise<unknown>;

async function withFixture(run: (fixture: Fixture) => Promise<void>, timeout?: number, csvDashboardId?: string): Promise<void> {
  if (!db) throw new Error('An isolated test database is required');
  const rollback = new Error('Roll back test fixture');
  try {
    await db.$transaction(async (tx) => {
      await run(await fixture(tx, csvDashboardId));
      throw rollback;
    }, { timeout });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

async function versions({ tx, csvDashboardId }: Fixture): Promise<Record<string, bigint>> {
  const rows = await tx.productionScheduleGrindingPlanningBoardLaneVersion.findMany({ where: { csvDashboardId } });
  return Object.fromEntries(rows.map(({ siteKey, resourceCd, version }) => [`${siteKey}/${resourceCd}`, version]));
}

/** Compare the full snapshot, including the other site, other lanes, and the reserved row. */
async function expectBump(f: Fixture, keys: readonly string[], mutate: Mutation) {
  await flushLaneChanges(f.tx);
  const before = await versions(f);
  const expected = { ...before };
  for (const key of new Set(keys)) expected[key] += 1n;
  await mutate();
  expect(await versions(f)).toEqual(before);
  // Exercise the deferred trigger while the disposable fixture can still roll back.
  await flushLaneChanges(f.tx);
  expect(await versions(f)).toEqual(expected);
}

async function flushLaneChanges(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`SET CONSTRAINTS public.planning_board_lane_flush IMMEDIATE`;
  await tx.$executeRaw`SET CONSTRAINTS public.planning_board_lane_flush DEFERRED`;
}

function withA2Fixture(run: (f: Fixture) => Promise<void>) {
  return withFixture(async (f) => {
    await flushLaneChanges(f.tx);
    await run(f);
  }, undefined, PRODUCTION_SCHEDULE_DASHBOARD_ID);
}

async function expectBumpAndRollback(f: Fixture, keys: readonly string[], mutate: Mutation, keep = false) {
  await flushLaneChanges(f.tx);
  const before = await versions(f);
  await f.tx.$executeRaw`SAVEPOINT lane_write`;
  await expectBump(f, keys, mutate);
  if (!keep) {
    await f.tx.$executeRaw`ROLLBACK TO SAVEPOINT lane_write`;
    expect(await versions(f)).toEqual(before);
  }
  await f.tx.$executeRaw`RELEASE SAVEPOINT lane_write`;
}

async function withTwoConnections(run: (f: Fixture, a: pg.Client, b: pg.Client) => Promise<void>, csvDashboardId?: string) {
  const f = await db!.$transaction((tx) => fixture(tx, csvDashboardId));
  const a = new pg.Client({ connectionString: testDatabaseUrl });
  const b = new pg.Client({ connectionString: testDatabaseUrl });
  try {
    await Promise.all([a.connect(), b.connect()]);
    await run(f, a, b);
  } finally {
    await Promise.all([a.end(), b.end()]);
    await db!.productionScheduleGrindingPlanningBoardMount.deleteMany({ where: { sourceRow: { csvDashboardId: f.csvDashboardId } } });
    await db!.productionScheduleGrindingPlanningBoardCompletionBlink.deleteMany({ where: { sourceRow: { csvDashboardId: f.csvDashboardId } } });
    await db!.csvDashboard.delete({ where: { id: f.csvDashboardId } });
  }
}

async function waitForBlockedWriter(observer: pg.Client, pid: number) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const { rows: [row] } = await observer.query<{ waiting: boolean }>(
      'SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS waiting', [pid]
    );
    if (row.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('The second writer did not wait for the first transaction');
}

afterAll(async () => {
  await db?.$disconnect();
});

describeDatabase('planning board lane versions (PostgreSQL)', () => {

  it('BoardState bumps every lane at its site for order/check changes', () => withFixture(async (f) => {
    const { tx, site } = f;
    const model = tx.productionScheduleGrindingPlanningBoardState;
    const where = { csvDashboardId_siteKey: site };
    await expectBump(f, laneKeys(lanes), () => model.create({ data: { ...site, seibanOrder: ['SEIBAN-A'] } }));
    await expectBump(f, laneKeys(lanes), () => model.update({ where, data: { uncheckedFseibans: ['SEIBAN-A'] } }));
    await expectBump(f, [], () => model.update({ where, data: { version: { increment: 1 }, updatedAt: nextDay } }));
    await expectBump(f, laneKeys(lanes), () => model.update({ where, data: { seibanOrder: ['SEIBAN-B'] } }));
    await expectBump(f, laneKeys(lanes), () => model.delete({ where }));
  }));

  it('Override bumps the original, previous effective and new lanes', () => withFixture(async (f) => {
    const { tx, site, row: { itemKey } } = f;
    const model = tx.productionScheduleGrindingPlanningBoardOverride;
    const where = { csvDashboardId_siteKey_itemKey: { ...site, itemKey } };
    await expectBump(f, laneKeys(['MAIN', 'NEXT']), () => model.create({ data: { ...site, itemKey, overrideResourceCd: 'next' } }));
    await expectBump(f, laneKeys(['MAIN', 'NEXT', 'THIRD']), () => model.update({ where, data: { overrideResourceCd: 'THIRD' } }));
    await expectBump(f, [], () => model.update({ where, data: { version: { increment: 1 }, updatedAt: nextDay } }));
    await expectBump(f, laneKeys(['MAIN', 'THIRD']), () => model.delete({ where }));
  }));

  it('TestBar bumps both resources on a move, including the blank lane', () => withFixture(async (f) => {
    const { tx, site } = f;
    const model = tx.productionScheduleGrindingPlanningBoardTestBar;
    const where = { csvDashboardId_siteKey_sequence: { ...site, sequence: 1 } };
    await expectBump(f, laneKeys(['MAIN']), () => model.create({
      data: { ...site, sequence: 1, resourceCd: '　main\t ', minutes: 10, alternateRank: 1 }
    }));
    await expectBump(f, laneKeys(['MAIN', '未設定']), () => model.update({ where, data: { resourceCd: '　\t' } }));
    await expectBump(f, [], () => model.update({ where, data: { version: { increment: 1 }, updatedAt: nextDay } }));
    await expectBump(f, laneKeys(['未設定']), () => model.delete({ where }));
  }));

  it('Arrival follows the effective lane at its site', () => withFixture(async (f) => {
    const { tx, site, row: { itemKey } } = f;
    const model = tx.productionScheduleGrindingPlanningBoardArrival;
    const ref = { ...site, itemKey };
    await tx.productionScheduleGrindingPlanningBoardOverride.create({ data: { ...ref, overrideResourceCd: 'NEXT' } });
    await expectBump(f, laneKeys(['NEXT']), () => model.create({ data: { ...ref, arrivalDate: day } }));
    await expectBump(f, laneKeys(['NEXT']), () => model.updateMany({ where: ref, data: { arrivalDate: nextDay } }));
    await expectBump(f, [], () => model.updateMany({ where: ref, data: { createdAt: nextDay } }));
    await expectBump(f, laneKeys(['NEXT']), () => model.deleteMany({ where: ref }));
  }));

  it('FirstProcessArrival follows the effective lane; recordedAt affects display priority', () => withFixture(async (f) => {
    const { tx, site, row: { itemKey } } = f;
    const ref = { ...site, itemKey };
    const model = tx.productionScheduleGrindingPlanningBoardFirstProcessArrival;
    const where = { csvDashboardId_siteKey_itemKey: ref };
    await tx.productionScheduleGrindingPlanningBoardOverride.create({ data: { ...ref, overrideResourceCd: 'NEXT' } });
    await expectBump(f, laneKeys(['NEXT']), () => model.create({ data: { ...ref, state: 'arrived', recordedAt: day } }));
    await expectBump(f, laneKeys(['NEXT']), () => model.update({ where, data: { recordedAt: nextDay } }));
    await expectBump(f, [], () => model.update({ where, data: { state: 'arrived', recordedAt: nextDay } }));
    await expectBump(f, laneKeys(['NEXT']), () => model.delete({ where }));
  }));

  it('Mount bumps displayed and recorded lanes at all sites', () => withFixture(async (f) => {
    const { tx, site, row } = f;
    const model = tx.productionScheduleGrindingPlanningBoardMount;
    const where = { sourceRowId_itemKey: row };
    await tx.productionScheduleGrindingPlanningBoardOverride.create({
      data: { ...site, itemKey: row.itemKey, overrideResourceCd: 'NEXT' }
    });
    const affected = [...laneKeys(['MAIN'], [primarySite, otherSite]), ...laneKeys(['NEXT'])];
    await expectBump(f, affected, () => model.create({ data: { ...row, siteKey: primarySite, resourceCd: 'MAIN', mountedAt: day } }));
    await expectBump(f, affected, () => model.update({ where, data: { countingStartedAt: nextDay } }));
    await expectBump(f, [], () => model.update({ where, data: { countingStartedAt: nextDay } }));
    await expectBump(f, affected, () => model.delete({ where }));
  }));

  it('CompletionBlink bumps its recorded lane and per-site effective lanes', () => withFixture(async (f) => {
    const { tx, site, row } = f;
    const model = tx.productionScheduleGrindingPlanningBoardCompletionBlink;
    const where = { sourceRowId_itemKey: row };
    await tx.productionScheduleGrindingPlanningBoardOverride.create({
      data: { ...site, itemKey: row.itemKey, overrideResourceCd: 'NEXT' }
    });
    const affected = [
      ...laneKeys(['THIRD'], [primarySite, otherSite]),
      ...laneKeys(['NEXT']),
      ...laneKeys(['MAIN'], [otherSite])
    ];
    await expectBump(f, affected, () => model.create({ data: { ...row, resourceCd: 'THIRD' } }));
    await expectBump(f, affected, () => model.update({ where, data: { dismissedAt: nextDay } }));
    await expectBump(f, [], () => model.update({ where, data: { createdAt: nextDay } }));
    await expectBump(f, affected, () => model.delete({ where }));
  }));

  it('DueScope bumps all lanes of the old and new seiban at its site', () => withFixture(async (f) => {
    const { tx, site, csvDashboardId, row } = f;
    const model = tx.productionScheduleGrindingPlanningBoardDueScope;
    const fseiban = sourceData.FSEIBAN;
    const nextSeiban = 'SEIBAN-B';
    await createRow(tx, csvDashboardId, { ...sourceData, FSIGENCD: 'THIRD', ProductNo: '02' });
    await createRow(tx, csvDashboardId, { ...sourceData, FSEIBAN: nextSeiban, FSIGENCD: 'LATER' });
    await tx.productionScheduleGrindingPlanningBoardOverride.create({
      data: { ...site, itemKey: row.itemKey, overrideResourceCd: 'NEXT' }
    });
    const scope = { scopeKey: 'seiban', scopeKind: 'seiban', dueDate: day };
    const before = { ...site, fseiban, scopeKey: scope.scopeKey };
    const after = { ...before, fseiban: nextSeiban };
    const affected = laneKeys(['MAIN', 'NEXT', 'THIRD']);
    await expectBump(f, affected, () => model.create({ data: { ...site, fseiban, ...scope } }));
    await expectBump(f, [], () => model.update({
      where: { csvDashboardId_siteKey_fseiban_scopeKey: before }, data: { version: { increment: 1 }, updatedAt: nextDay }
    }));
    await expectBump(f, [...affected, ...laneKeys(['LATER'])], () => model.update({
      where: { csvDashboardId_siteKey_fseiban_scopeKey: before }, data: { fseiban: nextSeiban }
    }));
    await expectBump(f, laneKeys(['LATER']), () => model.delete({ where: { csvDashboardId_siteKey_fseiban_scopeKey: after } }));
  }));

  it('a legacy row key reaches all product numbers sharing its four fields', () => withFixture(async (f) => {
    const { tx, csvDashboardId, site, row } = f;
    const second = await createRow(tx, csvDashboardId, { ...sourceData, ProductNo: '02' });
    await tx.productionScheduleGrindingPlanningBoardOverride.createMany({
      data: [
        { ...site, itemKey: row.itemKey, overrideResourceCd: 'NEXT' },
        { ...site, itemKey: second.itemKey, overrideResourceCd: 'THIRD' }
      ]
    });
    const { fseiban, fhincd, fsigencd, fkojun } = sessakuPieceKeyFromRow(sourceData);
    const itemKey = `row:${Buffer.from(JSON.stringify([fseiban, fhincd, fsigencd, fkojun])).toString('base64url')}`;
    await expectBump(f, laneKeys(['MAIN', 'NEXT', 'THIRD']), () => tx.productionScheduleGrindingPlanningBoardOverride.create({
      data: { ...site, itemKey, alternateRank: 1 }
    }));
  }));

  it('a piece-range override follows inheritance, moves and later-process links', () => withFixture(async (f) => {
    const { tx, csvDashboardId, site, row } = f;
    const laterData = { ...sourceData, FSIGENCD: 'LATER', FKOJUN: '200' };
    await createRow(tx, csvDashboardId, laterData);
    const source = await tx.productionScheduleSessakuPieceSet.create({ data: { csvDashboardId, ...sessakuPieceKeyFromRow(sourceData) } });
    const later = await tx.productionScheduleSessakuPieceSet.create({
      data: { csvDashboardId, ...sessakuPieceKeyFromRow(laterData), sourcePieceSetId: source.id }
    });
    const piece = await tx.productionScheduleSessakuPiece.create({ data: { pieceSetId: source.id, position: 1, quantity: 1 } });
    await tx.productionScheduleSessakuPiece.create({
      data: { pieceSetId: later.id, position: 1, quantity: 1, sourcePieceId: piece.id }
    });
    await tx.productionScheduleSessakuPieceOpSplit.create({
      data: { pieceId: piece.id, fromOpNo: 20, sourceResourceCd: 'OTHER', leadingSourceResourceCd: 'MAIN' }
    });
    const model = tx.productionScheduleGrindingPlanningBoardOverride;
    await model.create({ data: { ...site, itemKey: row.itemKey, overrideResourceCd: 'NEXT' } });
    const itemKey = `pieceops:${piece.id}:20`;
    await expectBump(f, laneKeys(['MAIN', 'NEXT', 'THIRD', 'LATER']), () => model.create({
      data: { ...site, itemKey, overrideResourceCd: 'THIRD' }
    }));
    await expectBump(f, laneKeys(['MAIN', 'THIRD', 'LATER']), () => model.update({
      where: { csvDashboardId_siteKey_itemKey: { ...site, itemKey } }, data: { orderPinned: true }
    }));
  }));

  it('deleting a pieceops override after removing its split only bumps related lanes', () => withFixture(async (f) => {
    const { tx, csvDashboardId, site, row } = f;
    const set = await tx.productionScheduleSessakuPieceSet.create({ data: { csvDashboardId, ...sessakuPieceKeyFromRow(sourceData) } });
    const piece = await tx.productionScheduleSessakuPiece.create({ data: { pieceSetId: set.id, position: 1, quantity: 1 } });
    const split = await tx.productionScheduleSessakuPieceOpSplit.create({
      data: { pieceId: piece.id, fromOpNo: 20, sourceResourceCd: 'OTHER', leadingSourceResourceCd: 'MAIN' }
    });
    const overrides = tx.productionScheduleGrindingPlanningBoardOverride;
    await overrides.create({ data: { ...site, itemKey: row.itemKey, overrideResourceCd: 'NEXT' } });
    const ref = { ...site, itemKey: `pieceops:${piece.id}:20` };
    await overrides.create({ data: { ...ref, overrideResourceCd: 'THIRD' } });
    await tx.productionScheduleSessakuPieceOpSplit.delete({ where: { id: split.id } });
    await expectBump(f, laneKeys(['MAIN', 'NEXT', 'THIRD']), () => overrides.deleteMany({ where: ref }));
  }));

  it('native upsert bumps the old and new lanes on conflict', () => withFixture(async (f) => {
    const { tx, site, row } = f;
    const upsert = (resourceCd: string) => tx.$executeRaw`
      INSERT INTO "ProductionScheduleGrindingPlanningBoardOverride"
        (id, "csvDashboardId", "siteKey", "itemKey", "overrideResourceCd", "updatedAt")
      VALUES (${randomUUID()}, ${site.csvDashboardId}, ${site.siteKey}, ${row.itemKey}, ${resourceCd}, now())
      ON CONFLICT ("csvDashboardId", "siteKey", "itemKey")
      DO UPDATE SET "overrideResourceCd" = EXCLUDED."overrideResourceCd", version = "ProductionScheduleGrindingPlanningBoardOverride".version + 1
    `;
    await expectBump(f, laneKeys(['MAIN', 'NEXT']), () => upsert('NEXT'));
    await expectBump(f, laneKeys(['MAIN', 'NEXT', 'THIRD']), () => upsert('THIRD'));
  }));

  it('resolves an override quickly with 60000 unrelated CSV rows on the same dashboard', () => withFixture(async (f) => {
    await f.tx.$executeRaw`
      INSERT INTO "CsvDashboardRow" (id, "csvDashboardId", "occurredAt", "rowData", "updatedAt")
      SELECT ${f.csvDashboardId} || '-' || n, ${f.csvDashboardId}, now(),
             jsonb_build_object('FSEIBAN', 'unrelated-' || n, 'FHINCD', 'PART', 'FSIGENCD', 'OTHER', 'FKOJUN', '100', 'ProductNo', '01'),
             now()
      FROM generate_series(1, 60000) n
    `;
    await f.tx.$executeRaw`ANALYZE "CsvDashboardRow"`;
    const { id } = await f.tx.productionScheduleGrindingPlanningBoardOverride.create({
      data: { ...f.site, itemKey: f.row.itemKey }
    });
    await flushLaneChanges(f.tx);
    const before = await versions(f);
    const writeStarted = performance.now();
    await f.tx.$executeRaw`
      UPDATE "ProductionScheduleGrindingPlanningBoardOverride" SET "orderPinned" = true WHERE id = ${id}
    `;
    const writeMs = performance.now() - writeStarted;
    expect(await versions(f)).toEqual(before);
    const flushStarted = performance.now();
    await f.tx.$executeRaw`SET CONSTRAINTS public.planning_board_lane_flush IMMEDIATE`;
    const flushMs = performance.now() - flushStarted;
    console.info(`Override update and lane flush with 60000 unrelated CSV rows: update ${writeMs} ms, flush ${flushMs} ms`);
    expect(writeMs).toBeLessThan(200);
    expect(flushMs).toBeLessThan(200);
    const [lane] = laneKeys(['MAIN']);
    expect(await versions(f)).toEqual({ ...before, [lane]: before[lane] + 1n });
  }, 20_000));

  it('checks lane keys with the empty search path used when restoring a dump', () => withFixture(async ({ tx, csvDashboardId }) => {
    await tx.$executeRaw`SET LOCAL search_path = ''`;
    await tx.$executeRaw`
      INSERT INTO public."ProductionScheduleGrindingPlanningBoardLaneVersion" ("csvDashboardId", "siteKey", "resourceCd")
      VALUES (${csvDashboardId}, 'restore', 'RESTORED')
    `;
    // Also exercise a trigger's helper calls with the restricted caller search path.
    await tx.$executeRaw`
      INSERT INTO public."ProductionScheduleGrindingPlanningBoardTestBar"
        (id, "csvDashboardId", "siteKey", sequence, "resourceCd", minutes, "alternateRank", "updatedAt")
      VALUES (${randomUUID()}, ${csvDashboardId}, 'restore', 1, 'RESTORED', 5, 1, now())
    `;
    await flushLaneChanges(tx);
    const [lane] = await tx.$queryRaw<Array<{ version: bigint }>>`
      SELECT version FROM public."ProductionScheduleGrindingPlanningBoardLaneVersion"
      WHERE "csvDashboardId" = ${csvDashboardId} AND "siteKey" = 'restore'
    `;
    expect(lane.version).toBe(1n);
    await expect(tx.$executeRaw`
      INSERT INTO public."ProductionScheduleGrindingPlanningBoardLaneVersion" ("csvDashboardId", "siteKey", "resourceCd")
      VALUES (${csvDashboardId}, '', 'INVALID')
    `).rejects.toThrow(/PSPlanningLaneVersion_resource_key/);
  }));

  it('ReadCommitted saves after another connection advances the same lane', () => withTwoConnections(async (f, a, b) => {
    const { csvDashboardId, site: { siteKey }, row: { itemKey } } = f;
    await a.query(`INSERT INTO "ProductionScheduleGrindingPlanningBoardState"
      (id, "csvDashboardId", "siteKey", "seibanOrder", "updatedAt")
      VALUES ($1, $2, $3, '["SEIBAN-A"]'::jsonb, now())`, [randomUUID(), csvDashboardId, siteKey]);
    await a.query(`INSERT INTO "ProductionScheduleGrindingPlanningBoardOverride"
      (id, "csvDashboardId", "siteKey", "itemKey", "updatedAt")
      VALUES ($1, $2, $3, $4, now())`, [randomUUID(), csvDashboardId, siteKey, itemKey]);
    await a.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    await a.query(`SELECT id FROM "ProductionScheduleGrindingPlanningBoardState"
      WHERE "csvDashboardId" = $1 AND "siteKey" = $2 FOR UPDATE`, [csvDashboardId, siteKey]);
    const read = async () => (await a.query<{ version: string }>(`
      SELECT version::text FROM "ProductionScheduleGrindingPlanningBoardLaneVersion"
      WHERE "csvDashboardId" = $1 AND "siteKey" = $2 AND "resourceCd" = 'MAIN'`, [csvDashboardId, siteKey])).rows[0].version;
    const before = BigInt(await read());
    await b.query(`INSERT INTO "ProductionScheduleGrindingPlanningBoardArrival"
      (id, "csvDashboardId", "siteKey", "itemKey", "arrivalDate")
      VALUES ($1, $2, $3, $4, CURRENT_DATE)`, [randomUUID(), csvDashboardId, siteKey, itemKey]);
    await a.query(`UPDATE "ProductionScheduleGrindingPlanningBoardOverride" SET "orderPinned" = true
      WHERE "csvDashboardId" = $1 AND "siteKey" = $2 AND "itemKey" = $3`, [csvDashboardId, siteKey, itemKey]);
    await a.query('COMMIT');
    expect(BigInt(await read())).toBe(before + 2n);
  }));

  it('Arrival advances the destination lane after a concurrent Override move commits', () => withTwoConnections(async (f, a, b) => {
    const { csvDashboardId, site: { siteKey }, row: { itemKey } } = f;
    await a.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    await a.query(`INSERT INTO "ProductionScheduleGrindingPlanningBoardArrival"
      (id, "csvDashboardId", "siteKey", "itemKey", "arrivalDate")
      VALUES ($1, $2, $3, $4, CURRENT_DATE)`, [randomUUID(), csvDashboardId, siteKey, itemKey]);
    await b.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    await b.query(`INSERT INTO "ProductionScheduleGrindingPlanningBoardOverride"
      (id, "csvDashboardId", "siteKey", "itemKey", "overrideResourceCd", "updatedAt")
      VALUES ($1, $2, $3, $4, 'NEXT', now())`, [randomUUID(), csvDashboardId, siteKey, itemKey]);
    await b.query('COMMIT');
    const before = await versions({ ...f, tx: db! });
    await a.query('COMMIT');
    const main = `${siteKey}/MAIN`, next = `${siteKey}/NEXT`;
    expect(await versions({ ...f, tx: db! })).toEqual({
      ...before, [main]: before[main] + 1n, [next]: before[next] + 1n
    });
  }));

  it('CompletionBlink dismissal advances the displayed lane at a concurrently registered site', () => withTwoConnections(async (f, a, b) => {
    const { csvDashboardId, row: { sourceRowId, itemKey } } = f;
    await db!.productionScheduleProgress.create({ data: { csvDashboardId, csvDashboardRowId: sourceRowId, isCompleted: true } });
    await db!.productionScheduleGrindingPlanningBoardCompletionBlink.create({
      data: { sourceRowId, itemKey, resourceCd: 'THIRD' }
    });
    await a.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    await a.query(`UPDATE "ProductionScheduleGrindingPlanningBoardCompletionBlink" SET "dismissedAt" = now()
      WHERE "sourceRowId" = $1 AND "itemKey" = $2`, [sourceRowId, itemKey]);
    await b.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    await b.query(`UPDATE "ProductionScheduleGrindingPlanningBoardLaneVersion" SET version = version + 1
      WHERE "csvDashboardId" = $1 AND "siteKey" = '' AND "resourceCd" = ''`, [csvDashboardId]);
    await b.query(`INSERT INTO "ProductionScheduleGrindingPlanningBoardLaneVersion" ("csvDashboardId", "siteKey", "resourceCd")
      VALUES ($1, 'new-site', 'MAIN')`, [csvDashboardId]);
    await b.query('COMMIT');
    expect((await versions({ ...f, tx: db! }))['new-site/MAIN']).toBe(0n);
    await a.query('COMMIT');
    expect((await versions({ ...f, tx: db! }))['new-site/MAIN']).toBe(1n);
  }));

  it('returns ApiError 409 when the deferred lane flush deadlocks at COMMIT', async () => {
    const csvDashboardId = PRODUCTION_SCHEDULE_DASHBOARD_ID;
    const siteKey = `lane-deadlock-${randomUUID()}`;
    const dbClient = db!;
    const laneVersions = dbClient.productionScheduleGrindingPlanningBoardLaneVersion;
    const states = dbClient.productionScheduleGrindingPlanningBoardState;
    const blocker = new pg.Client({ connectionString: testDatabaseUrl });
    let saved: Promise<unknown> | undefined;
    const { count: createdDashboard } = await dbClient.csvDashboard.createMany({
      data: [{ id: csvDashboardId, name: 'Lane version test', columnDefinitions: [], templateConfig: {} }], skipDuplicates: true
    });
    const { count: createdGate } = await laneVersions.createMany({
      data: [{ csvDashboardId, siteKey: '', resourceCd: '' }], skipDuplicates: true
    });
    try {
      await laneVersions.create({ data: { csvDashboardId, siteKey, resourceCd: 'MAIN' } });
      const state = await states.create({ data: { csvDashboardId, siteKey, seibanOrder: ['SEIBAN-A'], uncheckedFseibans: [] } });
      vi.doMock('../../../lib/prisma.js', () => ({ prisma: dbClient }));
      const { boardRevision } = await import('../grinding-planning-board/state.js');
      const { updateGrindingPlanningBoardSeibanOrder } = await import('../grinding-planning-board/write.js');
      await blocker.connect();
      await blocker.query('BEGIN');
      await blocker.query("SET LOCAL statement_timeout = '4s'");
      await blocker.query(`SELECT 1 FROM "ProductionScheduleGrindingPlanningBoardLaneVersion"
        WHERE "csvDashboardId" = $1 AND "siteKey" = $2 AND "resourceCd" = 'MAIN' FOR NO KEY UPDATE`, [csvDashboardId, siteKey]);

      const writer = Promise.withResolvers<number>();
      saved = updateGrindingPlanningBoardSeibanOrder({
        siteKey, sourceRevision: boardRevision(state), fseibans: []
      }, async (tx) => {
        const [row] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        writer.resolve(row.pid);
      }).then(() => undefined, (error: unknown) => error);
      const pid = await Promise.race([writer.promise, saved.then((error) => { throw error; })]);
      await waitForBlockedWriter(blocker, pid);
      expect((await blocker.query('SELECT query FROM pg_stat_activity WHERE pid = $1', [pid])).rows[0].query).toBe('COMMIT');
      // The service already holds the gate and waits for MAIN. Close the cycle from the later waiter.
      await blocker.query(`SELECT 1 FROM "ProductionScheduleGrindingPlanningBoardLaneVersion"
        WHERE "csvDashboardId" = $1 AND "siteKey" = '' AND "resourceCd" = '' FOR NO KEY UPDATE`, [csvDashboardId]);
      await blocker.query('COMMIT');
      const error = await saved;
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ statusCode: 409, code: 'STALE_PLANNING_BOARD_ORDER' });
      expect(await states.findUnique({ where: { id: state.id } })).toMatchObject({ version: state.version, seibanOrder: ['SEIBAN-A'] });
    } finally {
      await blocker.end();
      await saved;
      vi.doUnmock('../../../lib/prisma.js');
      await states.deleteMany({ where: { csvDashboardId, siteKey } });
      await laneVersions.deleteMany({ where: { csvDashboardId, siteKey } });
      if (createdDashboard) await dbClient.csvDashboard.delete({ where: { id: csvDashboardId } });
      else if (createdGate) await laneVersions.deleteMany({ where: { csvDashboardId, siteKey: '', resourceCd: '' } });
    }
  });

  it('a donor due-date change advances the missing-standard-hours process lane', () => withFixture(async (f) => {
    const { csvDashboardId, row: { sourceRowId }, tx } = f;
    const productNo = randomUUID().slice(0, 24);
    await tx.csvDashboardRow.update({ where: { id: sourceRowId }, data: { rowData: { ...sourceData, ProductNo: productNo } } });
    await createRow(tx, csvDashboardId, { ...sourceData, FSIGENCD: 'NEXT' });
    const note = await tx.productionScheduleRowNote.create({
      data: { csvDashboardId, csvDashboardRowId: sourceRowId, note: '', dueDate: day }
    });
    await tx.productionScheduleMissingStandardHoursProcess.create({
      data: { csvDashboardId, csvDashboardRowId: sourceRowId, fsezono: productNo, fkojun: '200', fkoteicd: 'NEXT', statusCode: 'S', sourceUpdatedAt: day }
    });
    await expectBump(f, laneKeys(['MAIN', 'NEXT'], [primarySite, otherSite]), async () => {
      await tx.productionScheduleRowNote.update({ where: { id: note.id }, data: { dueDate: nextDay } });
      // The shared-source triggers are added in a later migration. Exercise their flush input here.
      await tx.$executeRaw`SELECT queue_planning_board_lane_changes(jsonb_build_array(jsonb_build_object('row_id', ${sourceRowId}::text)))`;
    });
  }, undefined, PRODUCTION_SCHEDULE_DASHBOARD_ID));

  it('a CSV required-minutes change advances the current load swap lane', () => withFixture(async (f) => {
    const { csvDashboardId, row: { sourceRowId }, tx } = f;
    const rowData = { ...sourceData, ProductNo: randomUUID().slice(0, 24), FSIGENSHOYORYO: '30' };
    await tx.csvDashboardRow.update({ where: { id: sourceRowId }, data: { rowData } });
    await tx.productionScheduleExternalCompletion.create({
      data: { csvDashboardId, csvDashboardRowId: sourceRowId, loadResourceCdFromFkojunstResourceSwap: 'NEXT' }
    });
    await expectBump(f, laneKeys(['MAIN', 'NEXT'], [primarySite, otherSite]), async () => {
      await tx.csvDashboardRow.update({ where: { id: sourceRowId }, data: { rowData: { ...rowData, FSIGENSHOYORYO: '60' } } });
      await tx.$executeRaw`
        SELECT queue_planning_board_lane_changes(jsonb_build_array(jsonb_build_object('key', planning_board_lane_csv_key("rowData"))))
        FROM "CsvDashboardRow" WHERE id = ${sourceRowId}
      `;
    });
  }, undefined, PRODUCTION_SCHEDULE_DASHBOARD_ID));

  it('commits opposite Override and Mount writes across sites without a deadlock', () => withTwoConnections(async (f, a, b) => {
    const next = await createRow(db!, f.csvDashboardId, { ...sourceData, FSIGENCD: 'NEXT' });
    for (const client of [a, b]) {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await client.query("SET LOCAL statement_timeout = '4s'");
    }
    const override = (client: pg.Client, site: string, itemKey: string) => client.query(`
      INSERT INTO "ProductionScheduleGrindingPlanningBoardOverride"
        (id, "csvDashboardId", "siteKey", "itemKey", "orderPinned", "updatedAt")
      VALUES ($1, $2, $3, $4, true, now())`, [randomUUID(), f.csvDashboardId, site, itemKey]);
    const mount = (client: pg.Client, site: string, row: typeof f.row, resource: string) => client.query(`
      INSERT INTO "ProductionScheduleGrindingPlanningBoardMount" ("sourceRowId", "itemKey", "siteKey", "resourceCd")
      VALUES ($1, $2, $3, $4)`, [row.sourceRowId, row.itemKey, site, resource]);
    await override(a, primarySite, f.row.itemKey);
    await override(b, otherSite, next.itemKey);
    await mount(a, primarySite, next, 'NEXT');
    await mount(b, otherSite, f.row, 'MAIN');
    const commits = await Promise.all([a.query('COMMIT'), b.query('COMMIT')]);
    expect(commits.map(({ command }) => command)).toEqual(['COMMIT', 'COMMIT']);
    expect(await versions({ ...f, tx: db! })).toMatchObject({
      [`${primarySite}/MAIN`]: 2n, [`${otherSite}/NEXT`]: 2n,
      [`${primarySite}/NEXT`]: 1n, [`${otherSite}/MAIN`]: 1n
    });
  }));

  it('TestBar waits for a lane registration and bumps the newly registered lane', () => withTwoConnections(async (f, a, b) => {
    const { rows: [{ pid }] } = await b.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await a.query('BEGIN');
    await a.query(`
      SELECT 1 FROM "ProductionScheduleGrindingPlanningBoardLaneVersion"
      WHERE "csvDashboardId" = $1 AND "siteKey" = '' AND "resourceCd" = '' FOR UPDATE`, [f.csvDashboardId]);
    await a.query(`
      INSERT INTO "ProductionScheduleGrindingPlanningBoardLaneVersion" ("csvDashboardId", "siteKey", "resourceCd")
      VALUES ($1, $2, 'NEW')`, [f.csvDashboardId, primarySite]);
    await b.query("SET statement_timeout = '4s'");
    const saved = b.query(`
      INSERT INTO "ProductionScheduleGrindingPlanningBoardTestBar"
        (id, "csvDashboardId", "siteKey", sequence, "resourceCd", minutes, "alternateRank", "updatedAt")
      VALUES ($1, $2, $3, 1, 'NEW', 5, 1, now())`, [randomUUID(), f.csvDashboardId, primarySite])
      .then(() => undefined, (error: unknown) => ({ error }));
    let failure: { error: unknown } | undefined;
    try {
      await waitForBlockedWriter(a, pid);
      await a.query('COMMIT');
    } finally {
      await a.query('ROLLBACK');
      failure = await saved;
    }
    if (failure) throw failure.error;
    expect((await versions({ ...f, tx: db! }))[`${primarySite}/NEW`]).toBe(1n);
  }));

  it('TRUNCATE advances every registered lane and leaves the gate version intact', () => withFixture(async (f) => {
    await expectBump(f, laneKeys(lanes, [primarySite, otherSite]), () =>
      f.tx.$executeRaw`TRUNCATE "ProductionScheduleGrindingPlanningBoardTestBar"`
    );
  }));

  it('an unresolved key bumps every registered lane at its site', () => withFixture(async (f) => {
    await expectBump(f, laneKeys(lanes), () => f.tx.productionScheduleGrindingPlanningBoardOverride.create({
      data: { ...f.site, itemKey: 'row:invalid!', overrideResourceCd: 'MISSING' }
    }));
  }));

  it('an FK cascade detects a deleted mount whose piece reference no longer resolves', () => withFixture(async (f) => {
    const { tx, csvDashboardId, row } = f;
    const set = await tx.productionScheduleSessakuPieceSet.create({ data: { csvDashboardId, ...sessakuPieceKeyFromRow(sourceData) } });
    const piece = await tx.productionScheduleSessakuPiece.create({ data: { pieceSetId: set.id, position: 1, quantity: 1 } });
    await tx.productionScheduleGrindingPlanningBoardMount.create({
      data: { sourceRowId: row.sourceRowId, itemKey: `piece:${piece.id}`, pieceId: piece.id, resourceCd: 'MAIN' }
    });
    await expectBump(f, laneKeys(lanes, [primarySite, otherSite]), () => tx.productionScheduleSessakuPiece.delete({ where: { id: piece.id } }));
  }));

  it('direct SQL deduplicates lane bumps at commit and discards rolled-back writes', () =>
    withTwoConnections(async (f, client) => {
      const { csvDashboardId } = f;
      const read = () => versions({ ...f, tx: db! });
      const before = await read();
      const insert = () => client.query(`
        INSERT INTO "ProductionScheduleGrindingPlanningBoardTestBar"
            (id, "csvDashboardId", "siteKey", sequence, "resourceCd", minutes, "alternateRank", "updatedAt")
        VALUES ($2, $1, $5, 1, 'MAIN', 5, 1, now()),
               ($3, $1, $5, 2, 'main', 5, 2, now()),
               ($4, $1, $5, 3, 'UNREGISTERED', 5, 3, now())
      `, [csvDashboardId, randomUUID(), randomUUID(), randomUUID(), primarySite]);
      await client.query('BEGIN');
      await client.query('SAVEPOINT before_bars');
      await insert();
      await client.query('ROLLBACK TO SAVEPOINT before_bars');
      expect((await client.query(
        'SELECT 1 FROM "ProductionScheduleGrindingPlanningBoardTestBar" WHERE "csvDashboardId" = $1', [csvDashboardId]
      )).rowCount).toBe(0);
      expect((await client.query('COMMIT')).command).toBe('COMMIT');
      expect(await read()).toEqual(before);
      await client.query('BEGIN');
      await insert();
      await client.query(`
        UPDATE "ProductionScheduleGrindingPlanningBoardTestBar"
        SET minutes = minutes + 1 WHERE "csvDashboardId" = $1
      `, [csvDashboardId]);
      expect(await read()).toEqual(before);
      expect((await client.query('COMMIT')).command).toBe('COMMIT');
      expect(await read()).toEqual({ ...before, [laneKeys(['MAIN'])[0]]: before[laneKeys(['MAIN'])[0]] + 1n });
    })
  );

  it('normalizes resource codes the same way as the projection', () => withFixture(async ({ tx }) => {
    for (const value of ['　abC\t ', ' 021 ', '　\t', '\uFEFFx\u2029', ' Ａß ', '', null]) {
      const [row] = await tx.$queryRaw<Array<{ resourceCd: string }>>`
        SELECT planning_board_lane_resource_cd(${value}::text) AS "resourceCd"
      `;
      expect(row.resourceCd).toBe(normalizeGrindingPlanningBoardResourceCd(value) ?? '未設定');
    }
  }));

  it('matches every captured dependency to its enabled handler, event and transition tables', async () => {
    const events = [
      { type: 4, oldTable: null, newTable: 'new_rows' },
      { type: 8, oldTable: 'old_rows', newTable: null },
      { type: 16, oldTable: 'old_rows', newTable: 'new_rows' },
      { type: 32, oldTable: null, newTable: null }
    ];
    const expected = Object.entries(dependencies).flatMap(([table, dependency]) =>
      'handler' in dependency ? events.map((event) => ({ table, handler: dependency.handler, ...event })) : []
    );
    const actual = await db!.$queryRaw<typeof expected>`
      SELECT c.relname::text AS "table", p.proname::text AS handler, t.tgtype::int AS type,
             t.tgoldtable::text AS "oldTable", t.tgnewtable::text AS "newTable"
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE NOT t.tgisinternal AND t.tgenabled IN ('O', 'A')
        AND n.nspname = current_schema()
        AND (t.tgname LIKE 'planning_lane_version_%' OR t.tgname LIKE 'planning_board_lane_a%')
    `;
    const compare = (a: (typeof expected)[number], b: (typeof expected)[number]) =>
      a.table.localeCompare(b.table) || a.type - b.type;
    expect(actual.sort(compare)).toEqual(expected.sort(compare));
    const [flush] = await db!.$queryRaw<Array<{ valid: boolean }>>`
      SELECT t.tgtype = 5 AND t.tgdeferrable AND t.tginitdeferred AND t.tgenabled IN ('O', 'A')
        AND p.proname = 'flush_planning_board_lane_changes' AS valid
      FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE t.tgrelid = '"PlanningBoardLaneChange"'::regclass AND t.tgname = 'planning_board_lane_flush'
    `;
    expect(flush?.valid).toBe(true);
  });

  describe('A2 shared sources', () => {
    const bothSites = [primarySite, otherSite];
    const mainLanes = laneKeys(['MAIN'], bothSites);
    const allLanes = laneKeys(lanes, bothSites);

    it('captures production CSV replacement, hide, restore and retention during PROCESSING', () => withA2Fixture(async (f) => {
      const { tx, csvDashboardId, site, row } = f;
      const run = await tx.csvDashboardIngestRun.create({ data: { csvDashboardId, status: 'PROCESSING' } });
      const where = { id: row.sourceRowId };
      await tx.productionScheduleGrindingPlanningBoardOverride.create({
        data: { ...site, itemKey: row.itemKey, overrideResourceCd: 'LATER' }
      });
      const affected = [...mainLanes, ...laneKeys(['LATER'])];
      await expectBumpAndRollback(f, [...affected, ...laneKeys(['NEXT'], bothSites)], () => tx.csvDashboardRow.update({
        where, data: { sourceIngestRunId: run.id, rowData: { ...sourceData, FSIGENCD: 'NEXT' } }
      }));
      for (const supersededReason of ['DROPPED_RESOURCE', 'ORDER_STATUS_X'] as const) {
        await expectBumpAndRollback(f, affected, () => tx.csvDashboardRow.update({
          where, data: { supersededAt: day, supersededReason }
        }), true);
        await expectBumpAndRollback(f, affected, () => tx.csvDashboardRow.update({
          where, data: { supersededAt: null, supersededReason: null }
        }), true);
      }
      await expectBumpAndRollback(f, affected, () => tx.csvDashboardRow.delete({ where }));
    }));

    it('does not bump on a CSV rewrite with identical content and new provenance', () => withA2Fixture(async (f) => {
      const run = await f.tx.csvDashboardIngestRun.create({ data: { csvDashboardId: f.csvDashboardId, status: 'PROCESSING' } });
      await expectBumpAndRollback(f, [], () => f.tx.csvDashboardRow.update({
        where: { id: f.row.sourceRowId },
        data: { rowData: sourceData, occurredAt: nextDay, sourceIngestRunId: run.id, sourceRowOrdinal: 2, updatedAt: nextDay }
      }));
    }));

    it.each([20, 21])('flushes %i distinct change keys with one queue row', (count) => withA2Fixture(async (f) => {
      const { tx, csvDashboardId } = f;
      const rows: Array<{ data: typeof sourceData; id: string }> = [];
      for (let i = 0; i < 22; i += 1) {
        const data = { ...sourceData, FSEIBAN: `THRESHOLD-${i}` };
        rows.push({ data, id: (await createRow(tx, csvDashboardId, data)).sourceRowId });
      }
      await flushLaneChanges(tx);
      const write = (index: number, value: number) => tx.csvDashboardRow.update({
        where: { id: rows[index].id }, data: { rowData: { ...rows[index].data, value } }
      });
      const queued = () => tx.$queryRaw<Array<{ count: number }>>`
        SELECT count(*)::int AS count FROM "PlanningBoardLaneChange"
      `;
      await expectBumpAndRollback(f, count === 20 ? mainLanes : allLanes, async () => {
        for (let i = 0; i < count; i += 1) await write(i, 1);
        expect(await queued()).toEqual([{ count: 1 }]);
        await write(count === 20 ? 0 : 21, 2);
        expect(await queued()).toEqual([{ count: 1 }]);
      }, true);
      expect(await queued()).toEqual([{ count: 0 }]);
    }));

    it.each([
      ['CSV rows', 20], ['CSV rows', 21], ['shared due dates', 20], ['shared due dates', 21]
    ] as const)('bounds one statement with %s and %i keys', (source, count) => withA2Fixture(async (f) => {
      const { tx, csvDashboardId } = f;
      const rowData = Array.from({ length: count }, (_, i) => ({ ...sourceData, FSEIBAN: `BULK-${i}` }));
      if (source === 'shared due dates') {
        await tx.csvDashboardRow.createMany({ data: rowData.map((rowData) => ({ csvDashboardId, occurredAt: day, rowData })) });
      }
      await expectBumpAndRollback(f, count === 20 ? mainLanes : allLanes, async () => {
        if (source === 'CSV rows') {
          await tx.csvDashboardRow.createMany({ data: rowData.map((rowData) => ({ csvDashboardId, occurredAt: day, rowData })) });
        } else {
          await tx.productionScheduleSeibanDueDate.createMany({
            data: rowData.map(({ FSEIBAN: fseiban }) => ({ csvDashboardId, fseiban, dueDate: day }))
          });
        }
        const [{ queued }] = await tx.$queryRaw<Array<{ queued: string }>>`
          SELECT current_setting('planning_board.lane_changes', true) AS queued
        `;
        if (count === 21) expect(queued).toBe('all');
        else expect(JSON.parse(queued)).toHaveLength(20);
      });
    }));

    it('ignores CSV rows and publication on other dashboards, even with registered lanes', () => withA2Fixture(async (f) => {
      const unrelated = await fixture(f.tx);
      const current = await versions(unrelated);
      await expectBumpAndRollback(f, [], async () => {
        const run = await f.tx.csvDashboardIngestRun.create({
          data: { csvDashboardId: unrelated.csvDashboardId, status: 'COMPLETED', rowSeenRecordedAt: day, completedAt: day }
        });
        const where = { id: unrelated.row.sourceRowId };
        await f.tx.csvDashboardRow.update({ where, data: { supersededAt: day, sourceIngestRunId: run.id } });
        await f.tx.csvDashboardRow.delete({ where });
        await f.tx.csvDashboardIngestRun.delete({ where: { id: run.id } });
      }, true);
      expect(await versions(unrelated)).toEqual(current);
    }));

    it('resolves RowSeen by hash and skips time changes within the same JST day', () => withA2Fixture(async (f) => {
      const { tx, row } = f;
      const dataHash = randomUUID();
      await tx.csvDashboardRow.update({ where: { id: row.sourceRowId }, data: { dataHash } });
      await flushLaneChanges(tx);
      const seen = tx.productionScheduleRowSeen;
      const where = { dataHash };
      await expectBumpAndRollback(f, [], () => seen.create({ data: { dataHash: randomUUID(), lastSeenAt: day } }));
      await expectBumpAndRollback(f, mainLanes, () => seen.create({ data: { dataHash, lastSeenAt: day } }), true);
      await expectBumpAndRollback(f, [], () => seen.update({ where, data: { lastSeenAt: new Date('2026-12-07T14:59:00Z') } }));
      await expectBumpAndRollback(f, mainLanes, () => seen.update({ where, data: { lastSeenAt: new Date('2026-12-07T15:00:00Z') } }));
      await expectBumpAndRollback(f, mainLanes, () => seen.delete({ where }));
    }));

    it('bumps all sites on ingest publication, cutoff changes and completed-run prune', () => withA2Fixture(async (f) => {
      const { tx, csvDashboardId } = f;
      const runs = tx.csvDashboardIngestRun;
      const run = await runs.create({ data: { csvDashboardId, status: 'PROCESSING', messageId: randomUUID() } });
      const where = { id: run.id };
      await expectBumpAndRollback(f, [], () => runs.update({ where, data: { status: 'FAILED', completedAt: day } }));
      await expectBumpAndRollback(f, allLanes, () => runs.update({
        where, data: { status: 'COMPLETED', rowSeenRecordedAt: day, completedAt: day }
      }), true);
      await expectBumpAndRollback(f, [], () => runs.update({ where, data: { rowsAdded: 3 } }));
      await expectBumpAndRollback(f, allLanes, () => runs.update({ where, data: { sourceReceivedAt: nextDay } }));
      await expectBumpAndRollback(f, allLanes, () => runs.delete({ where }));
    }));

    it('captures manual completion, CSV progress upsert and uncompletion across the logical order', () => withA2Fixture(async (f) => {
      const { tx, csvDashboardId, row } = f;
      await createRow(tx, csvDashboardId, { ...sourceData, FSIGENCD: 'NEXT', FKOJUN: '200' });
      await flushLaneChanges(tx);
      const keys = laneKeys(['MAIN', 'NEXT'], bothSites);
      const data = { csvDashboardId, csvDashboardRowId: row.sourceRowId, isCompleted: true };
      const where = { csvDashboardRowId: row.sourceRowId };
      const progress = tx.productionScheduleProgress;
      await expectBumpAndRollback(f, keys, () => progress.create({ data }), true);
      await expectBumpAndRollback(f, keys, () => progress.upsert({
        where, create: data, update: { isCompleted: false, updatedAt: nextDay }
      }));
      await expectBumpAndRollback(f, [], () => progress.update({ where, data: { isCompleted: true, updatedAt: nextDay } }));
      await expectBumpAndRollback(f, keys, () => progress.delete({ where }));
    }));

    it('captures external completion, piece placement and both resource swap ends', () => withA2Fixture(async (f) => {
      const { tx, csvDashboardId, row, site } = f;
      const set = await tx.productionScheduleSessakuPieceSet.create({ data: { csvDashboardId, ...sessakuPieceKeyFromRow(sourceData) } });
      const piece = await tx.productionScheduleSessakuPiece.create({ data: { pieceSetId: set.id, position: 1, quantity: 1 } });
      await tx.productionScheduleGrindingPlanningBoardOverride.create({
        data: { ...site, itemKey: `piece:${piece.id}`, overrideResourceCd: 'LATER' }
      });
      const external = tx.productionScheduleExternalCompletion;
      const where = { csvDashboardRowId: row.sourceRowId };
      const affected = [...mainLanes, ...laneKeys(['LATER']), ...laneKeys(['NEXT'], bothSites)];
      await expectBumpAndRollback(f, affected, () => external.create({
        data: { ...where, csvDashboardId, isExternallyCompleted: true, loadResourceCdFromFkojunstResourceSwap: 'NEXT' }
      }), true);
      await expectBumpAndRollback(f, [...affected, ...laneKeys(['THIRD'], bothSites)], () => external.update({
        where, data: { loadResourceCdFromFkojunstResourceSwap: 'THIRD' }
      }));
      await expectBumpAndRollback(f, affected, () => external.delete({ where }));
    }));

    it('limits OrderAssignment to old/new siteKey and location, including moved parents', () => withA2Fixture(async (f) => {
      const { tx, csvDashboardId, row, site } = f;
      const target = await createRow(tx, csvDashboardId, { ...sourceData, FSIGENCD: 'THIRD', ProductNo: '02' });
      await flushLaneChanges(tx);
      await tx.productionScheduleGrindingPlanningBoardOverride.create({
        data: { ...site, itemKey: row.itemKey, overrideResourceCd: 'NEXT' }
      });
      const model = tx.productionScheduleOrderAssignment;
      const id = randomUUID();
      const first = laneKeys(['MAIN', 'NEXT']);
      await expectBumpAndRollback(f, first, () => model.create({
        data: { id, csvDashboardId, csvDashboardRowId: row.sourceRowId, siteKey: primarySite,
          location: 'device-at-site-a', resourceCd: 'MAIN', orderNumber: 1 }
      }), true);
      await expectBumpAndRollback(f, [...first, ...laneKeys(['THIRD'], bothSites)], () => model.update({
        where: { id }, data: { location: otherSite, csvDashboardRowId: target.sourceRowId, resourceCd: 'THIRD' }
      }));
      await expectBumpAndRollback(f, first, () => model.delete({ where: { id } }));
    }));

    it.each([
      ['RowNote', (f: Fixture, id: string) => f.tx.productionScheduleRowNote.create({
        data: { id, csvDashboardId: f.csvDashboardId, csvDashboardRowId: f.row.sourceRowId, note: 'memo', dueDate: day }
      })],
      ['OrderSupplement', (f: Fixture, id: string) => f.tx.productionScheduleOrderSupplement.create({
        data: { id, csvDashboardId: f.csvDashboardId, csvDashboardRowId: f.row.sourceRowId,
          sourceCsvDashboardId: randomUUID(), productNo: '01', resourceCd: 'MAIN', processOrder: '100', plannedEndDate: day }
      })]
    ] as const)('captures %s changes and moves to a different parent', (table, create) => withA2Fixture(async (f) => {
      const { tx, csvDashboardId, row, site } = f;
      const target = await createRow(tx, csvDashboardId, { ...sourceData, FSIGENCD: 'THIRD', ProductNo: '02' });
      await flushLaneChanges(tx);
      await tx.productionScheduleGrindingPlanningBoardOverride.create({
        data: { ...site, itemKey: row.itemKey, overrideResourceCd: 'NEXT' }
      });
      const id = randomUUID();
      const first = [...mainLanes, ...laneKeys(['NEXT'])];
      await expectBumpAndRollback(f, first, () => create(f, id), true);
      const move = table === 'RowNote'
        ? () => tx.productionScheduleRowNote.update({ where: { id }, data: { csvDashboardRowId: target.sourceRowId } })
        : () => tx.productionScheduleOrderSupplement.update({ where: { id }, data: { csvDashboardRowId: target.sourceRowId } });
      await expectBumpAndRollback(f, [...first, ...laneKeys(['THIRD'], bothSites)], move);
    }));

    it.each(['DScheduleMinutes', 'KindMembership', 'SeibanDueDate', 'SeibanProcessingDueDate'] as const)(
      'captures %s by seiban on both sites', (writer) => withA2Fixture(async (f) => {
        const { tx, csvDashboardId, row, site } = f;
        await createRow(tx, csvDashboardId, { ...sourceData, FSIGENCD: 'NEXT', FHINCD: 'second-part' });
        await createRow(tx, csvDashboardId, { ...sourceData, FSIGENCD: 'OTHER', FSEIBAN: 'SEIBAN-B' });
        await flushLaneChanges(tx);
        await tx.productionScheduleGrindingPlanningBoardOverride.create({
          data: { ...site, itemKey: row.itemKey, overrideResourceCd: 'LATER' }
        });
        const scope = { csvDashboardId, fseiban: sourceData.FSEIBAN };
        const run = await tx.productionScheduleDScheduleMinutesImportRun.create({
          data: { gmailMessageId: randomUUID(), subject: 'minutes', filename: 'minutes.xlsx', meetingDate: day,
            receivedAt: day, originalFilePath: '/minutes.xlsx', status: 'COMPLETED', warnings: [], autoRegisteredSeibans: {} }
        });
        const writers: Record<typeof writer, Mutation> = {
          DScheduleMinutes: () => tx.productionScheduleDScheduleMinutes.create({
            data: { ...scope, partsCompleteDate: day, excelChangedAt: day, outsourceMarks: [],
              surfaceSendOutDates: {}, sourceRunId: run.id, sourceRow: 1 }
          }),
          KindMembership: () => tx.productionScheduleDScheduleMinutesKindMembership.create({
            data: { ...scope, kind: 'D_COMPANY', lastSourceRunId: run.id, lastMeetingDate: day }
          }),
          SeibanDueDate: () => tx.productionScheduleSeibanDueDate.create({ data: { ...scope, dueDate: day } }),
          SeibanProcessingDueDate: () => tx.productionScheduleSeibanProcessingDueDate.create({
            data: { ...scope, dueDate: day, processingType: 'ALUMITE' }
          })
        };
        await expectBumpAndRollback(f, [...laneKeys(['MAIN', 'NEXT'], bothSites), ...laneKeys(['LATER'])], writers[writer], true);
        if (writer !== 'KindMembership') return;
        // Re-importing the same membership from a newer run only moves the run pointer.
        const newer = await tx.productionScheduleDScheduleMinutesImportRun.create({
          data: { gmailMessageId: randomUUID(), subject: 'minutes', filename: 'minutes.xlsx', meetingDate: nextDay,
            receivedAt: nextDay, originalFilePath: '/minutes.xlsx', status: 'COMPLETED', warnings: [], autoRegisteredSeibans: {} }
        });
        await expectBumpAndRollback(f, [], () => tx.productionScheduleDScheduleMinutesKindMembership.updateMany({
          where: scope, data: { lastSourceRunId: newer.id, lastMeetingDate: nextDay }
        }));
      })
    );

    it('detects the PieceSet and PieceHistory ProductNo moves made by carry-over', () => withA2Fixture(async (f) => {
      const { tx, csvDashboardId, row, site } = f;
      const key = { csvDashboardId, ...sessakuPieceKeyFromRow(sourceData) };
      const from = await tx.productionScheduleSessakuPieceSet.create({ data: key });
      const history = await tx.productionScheduleSessakuPieceHistory.create({ data: key });
      await tx.productionScheduleGrindingPlanningBoardOverride.create({
        data: { ...site, itemKey: row.itemKey, overrideResourceCd: 'NEXT' }
      });
      const successor = await createRow(tx, csvDashboardId, { ...sourceData, ProductNo: '02' });
      await flushLaneChanges(tx);
      await tx.productionScheduleGrindingPlanningBoardOverride.create({
        data: { ...site, itemKey: successor.itemKey, overrideResourceCd: 'THIRD' }
      });
      const affected = [...mainLanes, ...laneKeys(['NEXT', 'THIRD'])];
      await expectBumpAndRollback(f, affected, () => tx.productionScheduleSessakuPieceSet.update({
        where: { id: from.id }, data: { productNo: '02' }
      }));
      await expectBumpAndRollback(f, affected, () => tx.productionScheduleSessakuPieceHistory.update({
        where: { id: history.id }, data: { productNo: '02' }
      }));
    }));

    it('uses a scope fallback for retention cascades after the referenced parent disappears', () => withA2Fixture(async (f) => {
      const { tx, csvDashboardId, row } = f;
      await tx.productionScheduleProgress.create({
        data: { csvDashboardId, csvDashboardRowId: row.sourceRowId, isCompleted: true }
      });
      await flushLaneChanges(tx);
      await expectBumpAndRollback(f, allLanes, () => tx.csvDashboardRow.delete({ where: { id: row.sourceRowId } }));
    }));

    it('commits a RowNote while an override transaction stays open', () =>
      withTwoConnections(async (f, board, note) => {
        const { csvDashboardId, site, row } = f;
        const other = await createRow(db!, csvDashboardId, { ...sourceData, FSEIBAN: 'SEIBAN-B', FSIGENCD: 'OTHER' });
        const read = () => versions({ ...f, tx: db! });
        const expected = await read();
        await board.query('BEGIN');
        await board.query(`
          INSERT INTO "ProductionScheduleGrindingPlanningBoardOverride"
            (id, "csvDashboardId", "siteKey", "itemKey", "overrideResourceCd", "updatedAt")
          VALUES ($1, $2, $3, $4, 'NEXT', now())
        `, [randomUUID(), csvDashboardId, site.siteKey, row.itemKey]);
        expect(await read()).toEqual(expected);

        await note.query('BEGIN');
        await note.query("SET LOCAL lock_timeout = '1500ms'");
        await note.query(`
          INSERT INTO "ProductionScheduleRowNote" (id, "csvDashboardId", "csvDashboardRowId", note, "updatedAt")
          VALUES ($1, $2, $3, 'memo', now())
        `, [randomUUID(), csvDashboardId, other.sourceRowId]);
        expect((await note.query('COMMIT')).command).toBe('COMMIT');
        for (const key of laneKeys(['OTHER'], bothSites)) expected[key] += 1n;
        expect(await read()).toEqual(expected);

        expect((await board.query('COMMIT')).command).toBe('COMMIT');
        for (const key of laneKeys(['MAIN', 'NEXT'])) expected[key] += 1n;
        expect(await read()).toEqual(expected);
      }, PRODUCTION_SCHEDULE_DASHBOARD_ID)
    );

    it('commits when a multi-row completion clears mounts and waits for a later locked row', () =>
      withTwoConnections(async (f, sync, note) => {
        const { csvDashboardId, row } = f;
        const later = await createRow(db!, csvDashboardId, { ...sourceData, FSEIBAN: 'SEIBAN-B', FSIGENCD: 'NEXT' });
        await db!.productionScheduleGrindingPlanningBoardMount.createMany({
          data: [
            { ...row, siteKey: primarySite, resourceCd: 'MAIN', mountedAt: day },
            { ...later, siteKey: primarySite, resourceCd: 'NEXT', mountedAt: day }
          ]
        });
        await db!.productionScheduleExternalCompletion.createMany({
          data: [
            { csvDashboardId, csvDashboardRowId: row.sourceRowId },
            { csvDashboardId, csvDashboardRowId: later.sourceRowId }
          ]
        });
        const [{ pid }] = (await sync.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows;
        for (const client of [sync, note]) {
          await client.query('BEGIN');
          await client.query("SET LOCAL statement_timeout = '5s'");
        }
        await note.query(`
          SELECT 1 FROM "ProductionScheduleGrindingPlanningBoardMount" WHERE "sourceRowId" = $1 FOR UPDATE
        `, [later.sourceRowId]);
        // The outer update consumes the first completion so its mount trigger runs first.
        const batch = sync.query(`
          WITH first_completion AS (
            UPDATE "ProductionScheduleExternalCompletion" SET "isExternallyCompleted" = true
            WHERE "csvDashboardRowId" = $1 RETURNING "csvDashboardRowId"
          )
          UPDATE "ProductionScheduleExternalCompletion" e SET "isExternallyCompleted" = true
          FROM first_completion WHERE e."csvDashboardRowId" = $2
        `, [row.sourceRowId, later.sourceRowId]).then((result) => ({ result }), (error: unknown) => ({ error }));
        try {
          await waitForBlockedWriter(note, pid);
          await note.query(`
            INSERT INTO "ProductionScheduleRowNote" (id, "csvDashboardId", "csvDashboardRowId", note, "updatedAt")
            VALUES ($1, $2, $3, 'later', now())
          `, [randomUUID(), csvDashboardId, later.sourceRowId]);
          expect((await note.query('COMMIT')).command).toBe('COMMIT');
          const outcome = await batch;
          if ('error' in outcome) throw outcome.error;
          expect(outcome.result.rowCount).toBe(1);
          expect((await sync.query('COMMIT')).command).toBe('COMMIT');
          expect(await db!.productionScheduleGrindingPlanningBoardMount.count({
            where: { sourceRowId: { in: [row.sourceRowId, later.sourceRowId] } }
          })).toBe(0);
        } finally {
          await note.query('ROLLBACK');
          await batch;
        }
      }, PRODUCTION_SCHEDULE_DASHBOARD_ID)
    );

    it('commits a multi-row SQL write once per lane and lets a board save through before commit', () =>
      withTwoConnections(async (f, csv, board) => {
        const { csvDashboardId } = f;
        const read = () => versions({ ...f, tx: db! });
        const before = await read();
        await csv.query('BEGIN');
        try {
          await csv.query(`
            INSERT INTO "CsvDashboardRow" (id, "csvDashboardId", "occurredAt", "rowData", "updatedAt")
            VALUES ($1, $3, now(), $4::jsonb, now()), ($2, $3, now(), $4::jsonb, now())
          `, [randomUUID(), randomUUID(), csvDashboardId, JSON.stringify(sourceData)]);
          await csv.query(`
            UPDATE "CsvDashboardRow" SET "supersededAt" = now() WHERE id = $1
          `, [f.row.sourceRowId]);
          expect(await read()).toEqual(before);
          await board.query("SET lock_timeout = '250ms'");
          await board.query(`
            INSERT INTO "ProductionScheduleGrindingPlanningBoardTestBar"
              (id, "csvDashboardId", "siteKey", sequence, "resourceCd", minutes, "alternateRank", "updatedAt")
            VALUES ($1, $2, $3, 1, 'MAIN', 5, 1, now())
          `, [randomUUID(), csvDashboardId, primarySite]);
          const afterSave = { ...before, [mainLanes[0]]: before[mainLanes[0]] + 1n };
          expect(await read()).toEqual(afterSave);
          await csv.query('COMMIT');
          for (const key of mainLanes) afterSave[key] += 1n;
          expect(await read()).toEqual(afterSave);
        } finally {
          await csv.query('ROLLBACK');
        }
      }, PRODUCTION_SCHEDULE_DASHBOARD_ID)
    );

    it.each(['csv', 'board'] as const)('commits a CSV update and an override save with %s writing first', (first) =>
      withTwoConnections(async (f, csv, board) => {
        const override = await db!.productionScheduleGrindingPlanningBoardOverride.create({
          data: { ...f.site, itemKey: f.row.itemKey, overrideResourceCd: 'NEXT' }
        });
        const read = () => versions({ ...f, tx: db! });
        const before = await read();
        await Promise.all([csv.query('BEGIN'), board.query('BEGIN')]);
        await Promise.all([csv.query("SET LOCAL statement_timeout = '5s'"), board.query("SET LOCAL statement_timeout = '5s'")]);
        const editCsv = () => csv.query(`
          UPDATE "CsvDashboardRow" SET "rowData" = "rowData" || '{"testField":1}'::jsonb WHERE id = $1
        `, [f.row.sourceRowId]);
        const saveBoard = () => board.query(`
          UPDATE "ProductionScheduleGrindingPlanningBoardOverride" SET "overrideResourceCd" = 'THIRD' WHERE id = $1
        `, [override.id]);
        for (const write of first === 'csv' ? [editCsv, saveBoard] : [saveBoard, editCsv]) await write();
        expect(await read()).toEqual(before);
        expect((await board.query('COMMIT')).command).toBe('COMMIT');
        expect((await csv.query('COMMIT')).command).toBe('COMMIT');
        const after = await read();
        expect(after[`${primarySite}/MAIN`]).toBe(before[`${primarySite}/MAIN`] + 2n);
        expect(after[`${otherSite}/MAIN`]).toBe(before[`${otherSite}/MAIN`] + 1n);
      }, PRODUCTION_SCHEDULE_DASHBOARD_ID)
    );

    it('prelocks the carry-over target before marking a mounted row', () =>
      withTwoConnections(async (f, csv) => {
        const successor = await createRow(db!, f.csvDashboardId, { ...sourceData, ProductNo: '02' });
        const note = await db!.productionScheduleRowNote.create({
          data: { csvDashboardId: f.csvDashboardId, csvDashboardRowId: f.row.sourceRowId, note: 'carry' }
        });
        await db!.productionScheduleGrindingPlanningBoardMount.create({
          data: { ...f.row, resourceCd: 'MAIN', siteKey: primarySite, mountedAt: day }
        });
        await csv.query('BEGIN');
        await csv.query("SET LOCAL statement_timeout = '5s'");
        await csv.query('SELECT id FROM "CsvDashboardRow" WHERE id = $1 FOR UPDATE', [successor.sourceRowId]);
        await csv.query(`
          UPDATE "CsvDashboardRow" SET "rowData" = "rowData" || '{"testField":1}'::jsonb WHERE id = $1
        `, [successor.sourceRowId]);
        const markerStarted = Promise.withResolvers<number>();
        const marking = db!.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
          const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
          markerStarted.resolve(pid);
          return refreshSupersededProductionScheduleRows(tx, { statusByKey: statusByKeyFromDedupedMailRows([
            { fkojun: '100', fkoteicd: 'MAIN', fsezono: '01', statusCode: 'X' }
          ]) });
        }).then((result) => ({ result }), (error: unknown) => {
          markerStarted.reject(error);
          return { error };
        });
        try {
          await waitForBlockedWriter(csv, await markerStarted.promise);
          expect((await csv.query('COMMIT')).command).toBe('COMMIT');
          const outcome = await marking;
          if ('error' in outcome) throw outcome.error;
          expect(outcome.result.carriedOver?.rowNotes).toBe(1);
          expect(await db!.productionScheduleRowNote.findUnique({ where: { id: note.id } }))
            .toMatchObject({ csvDashboardRowId: successor.sourceRowId });
        } finally {
          await csv.query('ROLLBACK');
          await marking;
        }
      }, PRODUCTION_SCHEDULE_DASHBOARD_ID)
    );

    it('bumps a lane inserted by another connection before the seiban due-date commit', () =>
      withTwoConnections(async (f, csv) => {
        const fseiban = `S${randomUUID().slice(0, 12)}`;
        await db!.csvDashboardRow.update({
          where: { id: f.row.sourceRowId }, data: { rowData: { ...sourceData, FSEIBAN: fseiban } }
        });
        vi.doMock('../../../lib/prisma.js', () => ({ prisma: db! }));
        const { upsertProductionScheduleSeibanDueDate } = await import('../due-management-command.service.js');
        const transaction = db!.$transaction.bind(db!);
        const read = () => versions({ ...f, tx: db! });
        let afterInsert: Awaited<ReturnType<typeof read>> | undefined;
        const beforeCommit = async (
          work: (tx: Prisma.TransactionClient) => Promise<unknown>,
          options: { isolationLevel: Prisma.TransactionIsolationLevel }
        ) => transaction(async (tx) => {
          const result = await work(tx);
          const [isolation] = await tx.$queryRaw<Array<{ transaction_isolation: string }>>`SHOW transaction_isolation`;
          expect(isolation.transaction_isolation).toBe('read committed');
          await csv.query(`
            INSERT INTO "CsvDashboardRow" (id, "csvDashboardId", "occurredAt", "rowData", "updatedAt")
            VALUES ($1, $2, now(), $3::jsonb, now())
          `, [randomUUID(), f.csvDashboardId, JSON.stringify({ ...sourceData, FSEIBAN: fseiban, FHINCD: 'NEW-PART', FSIGENCD: 'NEXT' })]);
          afterInsert = await read();
          return result;
        }, options);
        const spy = vi.spyOn(db!, '$transaction').mockImplementationOnce(beforeCommit as NonNullable<typeof db>['$transaction']);
        try {
          await expect(upsertProductionScheduleSeibanDueDate({
            fseiban, locationKey: primarySite, dueDateText: '2026-12-07'
          })).resolves.toMatchObject({ affectedRows: 1 });
          expect(afterInsert).toBeDefined();
          const expected = { ...afterInsert! };
          for (const key of laneKeys(['MAIN', 'NEXT'], bothSites)) expected[key] += 1n;
          expect(await read()).toEqual(expected);
        } finally {
          spy.mockRestore();
          vi.doUnmock('../../../lib/prisma.js');
          await db!.productionScheduleDueDateAuditLog.deleteMany({ where: { fseiban } });
          await db!.productionScheduleSeibanDueDate.deleteMany({ where: { csvDashboardId: f.csvDashboardId, fseiban } });
        }
      }, PRODUCTION_SCHEDULE_DASHBOARD_ID)
    );

    it('retries a Serializable due-date transaction when the deferred lane bump conflicts at commit', () =>
      withTwoConnections(async (f, board) => {
        vi.doMock('../../../lib/prisma.js', () => ({ prisma: db! }));
        const { runDueDateTransaction } = await import('../due-date-transaction.js');
        const transaction = db!.$transaction.bind(db!);
        let commitError: unknown;
        const override = await db!.productionScheduleGrindingPlanningBoardOverride.create({
          data: { ...f.site, itemKey: f.row.itemKey, overrideResourceCd: 'NEXT' }
        });
        const read = () => versions({ ...f, tx: db! });
        const before = await read();
        const key = { csvDashboardId: f.csvDashboardId, fseiban: sourceData.FSEIBAN };
        let attempts = 0;
        let finishedCallbacks = 0;
        const captureCommitError = async (
          work: (tx: Prisma.TransactionClient) => Promise<unknown>,
          options: { isolationLevel: Prisma.TransactionIsolationLevel }
        ) => transaction(work, options).catch((error: unknown) => {
          commitError = error;
          throw error;
        });
        const spy = vi.spyOn(db!, '$transaction').mockImplementationOnce(
          captureCommitError as NonNullable<typeof db>['$transaction']
        );
        try {
          await runDueDateTransaction(async (tx) => {
            attempts += 1;
            const [isolation] = await tx.$queryRaw<Array<{ transaction_isolation: string }>>`SHOW transaction_isolation`;
            expect(isolation.transaction_isolation).toBe('serializable');
            await tx.productionScheduleSeibanDueDate.create({ data: { ...key, dueDate: day } });
            if (attempts === 1) {
              await board.query(`
                UPDATE "ProductionScheduleGrindingPlanningBoardOverride" SET "overrideResourceCd" = 'THIRD' WHERE id = $1
              `, [override.id]);
            }
            finishedCallbacks += 1;
          });
          expect(attempts).toBe(2);
          expect(finishedCallbacks).toBe(2);
          expect(isSerializationFailure(commitError)).toBe(true);
          expect(await db!.productionScheduleSeibanDueDate.findMany({ where: key })).toHaveLength(1);
          expect((await read())[`${primarySite}/MAIN`]).toBe(before[`${primarySite}/MAIN`] + 2n);
        } finally {
          spy.mockRestore();
          vi.doUnmock('../../../lib/prisma.js');
          await db!.productionScheduleSeibanDueDate.deleteMany({ where: key });
        }
      }, PRODUCTION_SCHEDULE_DASHBOARD_ID)
    );
  });
});

const a1Handler = { handler: 'bump_planning_board_lane_versions' };
const a2Handler = { handler: 'queue_planning_board_shared_change' };
const a3Handler = { handler: 'queue_planning_board_lane_a3_source' };

// A table needs either the trigger contract or a reason why its changes do not advance a lane.
const dependencies: Record<string, { handler: string; unversioned?: string } | { excluded: string }> = {
  CsvDashboard: { excluded: 'Source configuration and dashboard identity, with FK cascades on data tables.' },
  CsvDashboardIngestRun: {
    ...a2Handler,
    unversioned: 'Status-mail publication refreshes arrival and pair-wait display on the next read, without save conflicts or notices.'
  },
  CsvDashboardRawRevision: { excluded: 'Fetch and cache generation; publication uses IngestRun and RowSeen.' },
  CsvDashboardRow: {
    handler: 'queue_planning_board_csv_row_change',
    unversioned: 'Status-mail arrival, pair-wait, LSLH star and send-out destination are display-only and excluded from save checks.'
  },
  ProductionScheduleRowSeen: { handler: 'queue_planning_board_row_seen_change' },
  ProductionScheduleGrindingPlanningBoardArrival: a1Handler,
  ProductionScheduleGrindingPlanningBoardCompletionBlink: a1Handler,
  ProductionScheduleGrindingPlanningBoardDueScope: a1Handler,
  ProductionScheduleGrindingPlanningBoardFirstProcessArrival: a1Handler,
  ProductionScheduleGrindingPlanningBoardMount: {
    ...a1Handler, unversioned: 'Elapsed time and display expiration derived from the clock have no stored change.'
  },
  ProductionScheduleGrindingPlanningBoardOverride: a1Handler,
  ProductionScheduleGrindingPlanningBoardState: a1Handler,
  ProductionScheduleGrindingPlanningBoardTestBar: a1Handler,
  ProductionScheduleGrindingPlanningBoardLaneVersion: { excluded: 'Output of the flush and lane registration.' },
  PlanningBoardLaneChange: { excluded: 'Transaction-local flush signal with a separately checked deferred trigger.' },
  ProductionScheduleDScheduleMinutes: a2Handler,
  ProductionScheduleDScheduleMinutesKindMembership: a2Handler,
  ProductionScheduleExternalCompletion: a2Handler,
  ProductionScheduleOrderAssignment: a2Handler,
  ProductionScheduleOrderSupplement: a2Handler,
  ProductionScheduleProgress: { ...a2Handler, unversioned: 'updatedAt alone leaves completion unchanged.' },
  ProductionScheduleRowNote: a2Handler,
  ProductionScheduleSeibanDueDate: a2Handler,
  ProductionScheduleSeibanProcessingDueDate: a2Handler,
  ProductionScheduleSessakuPieceSet: a3Handler,
  ProductionScheduleSessakuPiece: { ...a3Handler, unversioned: 'completedAt alone leaves completion unchanged.' },
  ProductionScheduleSessakuPieceOpCompletion: { ...a3Handler, unversioned: 'completedAt alone leaves completion unchanged.' },
  ProductionScheduleSessakuPieceOpSplit: a3Handler,
  ProductionScheduleSessakuPieceHistory: a3Handler,
  ProductionSchedulePartProcessingType: a3Handler,
  ProductionScheduleGrindingPlanningBoardPair: a3Handler,
  ProductionScheduleSameModelResourceGroup: a3Handler,
  ProductionScheduleSameModelResourceMember: a3Handler,
  ProductionScheduleGrindingPlanningBoardResourceMinutesSource: a3Handler,
  ProductionScheduleGrindingPlanningBoardResourcePartMinutes: a3Handler,
  ProductionScheduleGrindingPlanningBoardResourcePartOpMinutes: a3Handler,
  ProductionScheduleGrindingPlanningBoardResourceCapacity: a3Handler,
  ProductionScheduleResourceCategoryConfig: a3Handler,
  ProductionScheduleResourceMaster: a3Handler,
  ProductionScheduleMissingStandardHoursProcess: a3Handler,
  ProductionScheduleSeibanMachineNameSupplement: a3Handler,
  Alert: { excluded: 'Operational notification and ingest bookkeeping.' },
  ClientDevice: { excluded: 'Resolves the site identity for requests and scans.' },
  DepartmentMasterEntry: { excluded: 'LSLH send-out destination label only.' },
  DueManagementOperatorDecisionEvent: { excluded: 'Due-management learning event.' },
  DueManagementOutcomeEvent: { excluded: 'Due-management learning event.' },
  DueManagementProposalEvent: { excluded: 'Due-management learning event.' },
  KioskProductionScheduleSearchState: { excluded: 'Separate kiosk search preferences.' },
  MobilePlacementShelf: { excluded: 'Placement display attached after projection.' },
  MobileSlipVerifyRecord: { excluded: 'Slip verification display attached after projection.' },
  OrderPlacementBranchState: { excluded: 'Placement display; explicit planning arrivals use board arrival tables.' },
  ProductionScheduleAccessPasswordAttempt: { excluded: 'Access policy for a separate settings route.' },
  ProductionScheduleAccessPasswordConfig: { excluded: 'Access policy for a separate settings route.' },
  ProductionScheduleActualHoursFeature: { excluded: 'Actual-hours evidence for due management.' },
  ProductionScheduleDScheduleMinutesImportRun: { excluded: 'Import bookkeeping; the published inputs are Minutes and KindMembership.' },
  ProductionScheduleDueDateAuditLog: { excluded: 'Audit trail; effective dates come from RowNote and due tables.' },
  ProductionScheduleFkojunstMailStatus: { excluded: 'Raw mail status; completion and load swaps are materialized into ExternalCompletion.' },
  ProductionScheduleFkojunstResourceSwapEvidence: { excluded: 'Evidence materialized into ExternalCompletion.' },
  ProductionScheduleFkojunstStatus: { excluded: 'Legacy leaderboard display; planning uses ExternalCompletion and missing-hours evidence.' },
  ProductionScheduleGlobalRank: { excluded: 'Legacy rank; planning reads OrderAssignment.' },
  ProductionScheduleGlobalRankTemporaryOverride: { excluded: 'Legacy temporary rank; planning reads OrderAssignment.' },
  ProductionScheduleGlobalRowRank: { excluded: 'Legacy row rank; planning reads OrderAssignment.' },
  ProductionScheduleGrindingPlanningBoardTestBarPartName: { excluded: 'Name suggestions; the saved bar name is on TestBar.' },
  ProductionScheduleLoadBalanceClass: { excluded: 'Separate load-balancing settings.' },
  ProductionScheduleLoadBalanceTransferRule: { excluded: 'Separate load-balancing settings.' },
  ProductionScheduleOrderSplit: { excluded: 'Legacy order split; board pieces use SessakuPieceSet.' },
  ProductionSchedulePartNameLookup: { excluded: 'Part-name lookup for non-board queries; board labels are projected from source rows.' },
  ProductionSchedulePartNameLookupState: { excluded: 'Part-name lookup generation.' },
  ProductionSchedulePartPriority: { excluded: 'Separate due-management priority.' },
  ProductionScheduleProcessChangeResidualEvidence: { excluded: 'Status-mail evidence materialization for due management.' },
  ProductionScheduleProcessChangeResidualSnapshot: { excluded: 'Status-mail evidence materialization for due management.' },
  ProductionScheduleProcessingTypeOption: { excluded: 'Settings labels; due-scope matching reads PartProcessingType.' },
  ProductionScheduleResourceCapacityBase: { excluded: 'Separate load-balancing capacity; board uses its own capacity settings.' },
  ProductionScheduleResourceCodeMapping: { excluded: 'Legacy leaderboard mapping; planning resolves lanes from row and board override.' },
  ProductionScheduleResourceMonthlyCapacity: { excluded: 'Separate load-balancing capacity.' },
  ProductionScheduleResourceWorkCalendar: { excluded: 'Separate load-balancing calendar; board uses its own capacity settings.' },
  ProductionScheduleSessakuPieceAuditLog: { excluded: 'Piece operation audit trail; projection reads the underlying piece tables.' },
  PurchaseOrderLookupRow: {
    excluded: 'Purchase arrival and pair-wait are display-only and excluded from save checks. Refresh on the next read without notices.'
  },
  Site: { excluded: 'Site identity, used for future lane registration and site-scoped writes.' },
  pg_attribute: { excluded: 'Retention reads the FK catalog to avoid deleting referenced source rows.' },
  pg_constraint: { excluded: 'Retention reads the FK catalog to avoid deleting referenced source rows.' },
  pg_locks: { excluded: 'Detects waiting foreground work during background auto-splitting.' }
};

const writerSources = [
  'grinding-planning-board-due-scope.service.ts',
  'production-schedule-command.service.ts',
  'progress-sync-from-csv.service.ts',
  'external-completion/fkojunst-external-completion-sync.repository.ts',
  'dropped-resource-marker.ts',
  'superseded-order-marker.ts',
  'retention/production-schedule-cleanup.service.ts',
  'superseded-order-carry-over.ts',
  'production-schedule-auto-rank.service.ts',
  'order-assignment/order-assignment-release.repository.ts',
  'd-schedule-minutes/apply-d-schedule-minutes.service.ts',
  'd-schedule-minutes/auto-register-d-schedule-minutes.service.ts',
  'order-supplement-sync.pipeline.ts',
  'shared-schedule-fields.repository.ts',
  'due-date-writeback.service.ts',
  'due-management-command.service.ts',
  'empty-row-note.ts',
  'same-model-resource-groups.service.ts',
  'grinding-planning-board-resource-minutes.service.ts',
  'grinding-planning-board-resource-capacity.service.ts',
  'production-schedule-settings.service.ts',
  'missing-standard-hours-process.ts',
  'seiban-machine-name-supplement-sync.pipeline.ts'
];

it('requires a dependency inventory decision for Prisma and fixed SQL in the board and its writers', () => {
  const src = fileURLToPath(new URL('../../../', import.meta.url));
  const schema = readFileSync(join(src, '../prisma/schema.prisma'), 'utf8');
  const delegates = new Map<string, string>();
  const tables = new Map<string, string>();
  for (const [, model, definition] of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
    const table = definition.match(/@@map\("([^"]+)"\)/)?.[1] ?? model;
    delegates.set(model[0].toLowerCase() + model.slice(1), model);
    tables.set(table.toLowerCase(), model);
  }
  const schedule = join(src, 'services/production-schedule');
  const pending = [
    ...['grinding-planning-board', 'sessaku-pieces'].flatMap((directory) =>
      readdirSync(join(schedule, directory)).filter((file) => file.endsWith('.ts')).map((file) => join(schedule, directory, file))),
    ...writerSources.map((name) => join(schedule, name)),
    ...['services/csv-dashboard/csv-dashboard-ingestor.ts', 'services/csv-dashboard/csv-dashboard-retention-sweep.ts',
      'routes/kiosk/production-schedule/grinding-planning-board.ts', 'routes/kiosk/production-schedule/sessaku-pieces.ts',
      'scripts/import-resource-groupcd.ts'].map((name) => join(src, name))
  ];
  const visited = new Set<string>();
  const missing = new Set<string>();
  const referenced = new Set<string>();
  for (const file of pending) {
    if (visited.has(file) || /(?:\/__tests__\/|\.(?:test|spec)\.ts$)/.test(file)) continue;
    visited.add(file);
    const record = (table: string) => {
      referenced.add(table);
      if (!Object.hasOwn(dependencies, table)) missing.add(`${relative(src, file)}: ${table}`);
    };
    const code = readFileSync(file, 'utf8');
    // SQL fragments in the same module can introduce a CTE that another fragment reads.
    const ctes = new Set([...code.matchAll(/("?[A-Za-z_]\w*"?)\s*(?:\([^()]*\)\s*)?\bAS\s+(?:(?:NOT\s+)?MATERIALIZED\s+)?\(/gi)]
      .map(([, name]) => name.replaceAll('"', '').toLowerCase()));
    const scanSql = (sql: string, fixedQuery: boolean) => {
      const relations = /\b(FROM|JOIN|UPDATE|INTO|TRUNCATE(?:\s+TABLE)?)\s+(?:(?:ONLY|LATERAL)\s+)?(?:(?:"?\w+"?)\s*\.\s*)?("[\w]+"|\w+)(?![\w"])/gi;

      const relationSql = sql.replace(/\bIS\s+(?:NOT\s+)?DISTINCT\s+FROM\b/gi, 'IS DISTINCT');
      for (const match of relationSql.matchAll(relations)) {
        const [, operation, raw] = match;
        const name = raw.replaceAll('"', '');
        const lower = name.toLowerCase();
        if (ctes.has(lower) || ['false', 'true', 'null', 'set'].includes(lower)) continue;
        if (/^(?:FROM|JOIN)$/i.test(operation) && /^\s*\(/.test(relationSql.slice(match.index + match[0].length))) continue;
        const table = tables.get(lower);
        if (table || raw.startsWith('"') || name.startsWith('pg_') || fixedQuery) record(table ?? name);
      }
    };
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
    const follow = (specifier: ts.Expression | undefined) => {
      if (!specifier || !ts.isStringLiteral(specifier) || !specifier.text.startsWith('.')) return;
      const target = resolve(dirname(file), specifier.text.replace(/\.js$/, '.ts'));
      if (target.startsWith(src + sep) && target.endsWith('.ts') && existsSync(target)) pending.push(target);
    };
    const visit = (node: ts.Node) => {
      const parent = node.parent;
      if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) follow(node.moduleSpecifier);
      if (ts.isExportDeclaration(node) && !node.isTypeOnly) follow(node.moduleSpecifier);
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) follow(node.arguments[0]);
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const name = ts.isPropertyAccessExpression(node) ? node.name.text :
          ts.isStringLiteral(node.argumentExpression) ? node.argumentExpression.text : '';
        const table = delegates.get(name);
        const method = ts.isPropertyAccessExpression(node.parent) ? node.parent.name.text : '';
        if (table && (/^(?:find.*|create.*|update.*|delete.*|upsert|count|aggregate|groupBy)$/.test(method) ||
            /^(?:prisma|tx|db|client|executor|transaction|context\.(?:prisma|db))$/.test(node.expression.getText(source)))) record(table);
      }
      if (!parent) { ts.forEachChild(node, visit); return; }
      const fixedQuery = (ts.isTaggedTemplateExpression(parent) && /(?:\.sql|\$queryRaw|\$executeRaw)$/.test(parent.tag.getText(source))) ||
        (ts.isCallExpression(parent) && /(?:\$queryRawUnsafe|\$executeRawUnsafe)$/.test(parent.expression.getText(source)) &&
          parent.arguments[0] === node);
      if (ts.isTemplateExpression(node)) {
        const sql = node.head.text + node.templateSpans.map((span) => {
          const embedded = span.expression;
          const raw = ts.isCallExpression(embedded) && embedded.expression.getText(source) === 'Prisma.raw' &&
            embedded.arguments[0] && ts.isStringLiteralLike(embedded.arguments[0]) ? embedded.arguments[0].text : ' $expression ';
          return raw + span.literal.text;
        }).join('');
        scanSql(sql, fixedQuery);
      }
      if (ts.isStringLiteralLike(node)) scanSql(node.text, fixedQuery);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  expect([...missing].sort()).toEqual([]);
  expect([...referenced]).toEqual(expect.arrayContaining([
    'ProductionScheduleSessakuPieceOpSplit', 'ProductionScheduleSameModelResourceMember', 'CsvDashboardRow',
    'ProductionScheduleGrindingPlanningBoardResourcePartOpMinutes', 'MobileSlipVerifyRecord'
  ]));
});

describeDatabase('A3 planning board lane sources (PostgreSQL)', () => {
  const bothSites = [primarySite, otherSite];
  const main = laneKeys(['MAIN'], bothSites);
  const setKey = (f: Fixture, data = sourceData) => ({ csvDashboardId: f.csvDashboardId, ...sessakuPieceKeyFromRow(data) });
  const newPiece = (f: Fixture, data = sourceData) => f.tx.productionScheduleSessakuPiece.create({
    data: { position: 1, quantity: 2, pieceSet: { create: setKey(f, data) } }
  });

  it('captures PieceSet changes and a cascade with an old piece placement', () => withFixture(async (f) => {
    const { tx, site } = f;
    const piece = await newPiece(f);
    await tx.productionScheduleGrindingPlanningBoardOverride.create({
      data: { ...site, itemKey: `pieceops:${piece.id}:2`, overrideResourceCd: 'THIRD' }
    });
    await tx.productionScheduleSessakuPieceOpSplit.create({
      data: { pieceId: piece.id, fromOpNo: 2, sourceResourceCd: 'MAIN' }
    });
    const affected = [...main, ...laneKeys(['THIRD'])];
    await expectBumpAndRollback(f, affected, () => tx.productionScheduleSessakuPieceSet.update({
      where: { id: piece.pieceSetId }, data: { plannedQuantity: 3 }
    }));
    await expectBumpAndRollback(f, [], () => tx.productionScheduleSessakuPieceSet.update({
      where: { id: piece.pieceSetId }, data: { autoUnitSplitHeldAt: day, version: { increment: 1 } }
    }));
    await expectBumpAndRollback(f, affected, () => tx.productionScheduleSessakuPieceSet.delete({
      where: { id: piece.pieceSetId }
    }));
    expect(await tx.productionScheduleSessakuPiece.count({ where: { id: piece.id } })).toBe(1);
  }));

  it('follows sourcePieceSetId and sourcePieceId through separate later resources', () => withFixture(async (f) => {
    const { tx, site } = f;
    const piece = await newPiece(f);
    const later = await tx.productionScheduleSessakuPieceSet.create({
      data: { ...setKey(f, { ...sourceData, FSIGENCD: 'LATER' }), sourcePieceSetId: piece.pieceSetId }
    });
    const inherited = await tx.productionScheduleSessakuPiece.create({
      data: { position: 1, quantity: 2, sourcePiece: { connect: { id: piece.id } },
        pieceSet: { create: setKey(f, { ...sourceData, FSIGENCD: 'NEXT' }) } }
    });
    await tx.productionScheduleGrindingPlanningBoardOverride.create({
      data: { ...site, itemKey: `piece:${inherited.id}`, overrideResourceCd: 'THIRD' }
    });
    const affected = [...main, ...laneKeys(['LATER', 'NEXT'], bothSites), ...laneKeys(['THIRD'])];
    await expectBumpAndRollback(f, affected, () => tx.productionScheduleSessakuPiece.update({
      where: { id: piece.id }, data: { isCompleted: true, completedAt: day }
    }));
    await expectBumpAndRollback(f, laneKeys(['LATER'], bothSites), () => tx.productionScheduleSessakuPieceSet.update({
      where: { id: later.id }, data: { sourcePieceSetId: null }
    }));
  }));

  it('captures quantity and progress from the CSV piece synchronization writer', () => withA2Fixture(async (f) => {
    const { tx, csvDashboardId, row } = f;
    const piece = await newPiece(f);
    await tx.productionScheduleOrderSupplement.create({
      data: { csvDashboardId, csvDashboardRowId: row.sourceRowId, plannedQuantity: 4,
        sourceCsvDashboardId: PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID,
        productNo: sourceData.ProductNo, resourceCd: 'MAIN', processOrder: sourceData.FKOJUN }
    });
    await expectBumpAndRollback(f, main, async () => {
      const keys = await lockSessakuPieceSourceRows(tx, [row.sourceRowId]);
      await synchronizeSessakuPieceSources(tx, keys);
      const current = await tx.productionScheduleSessakuPieceSet.findUniqueOrThrow({
        where: { id: piece.pieceSetId }, include: { pieces: true }
      });
      expect(current.plannedQuantity).toBe(4);
      expect(current.pieces.reduce((total, item) => total + item.quantity, 0)).toBe(4);
    });
  }));

  it('captures operation evidence and both deleted and added range placements', () => withFixture(async (f) => {
    const { tx, site } = f;
    const piece = await newPiece(f);
    const range = await tx.productionScheduleSessakuPieceOpSplit.create({
      data: { pieceId: piece.id, fromOpNo: 2, sourceResourceCd: 'MAIN' }
    });
    await tx.productionScheduleGrindingPlanningBoardOverride.createMany({ data: [
      { ...site, itemKey: `pieceops:${piece.id}:2`, overrideResourceCd: 'NEXT' },
      { ...site, itemKey: `pieceops:${piece.id}:3`, overrideResourceCd: 'THIRD' }
    ] });
    const affected = [...main, ...laneKeys(['NEXT'])];
    const evidence = { pieceId: piece.id, opNo: 2 };
    await expectBumpAndRollback(f, affected, () => tx.productionScheduleSessakuPieceOpCompletion.create({
      data: { ...evidence, completedAt: day }
    }), true);
    await expectBumpAndRollback(f, [], () => tx.productionScheduleSessakuPieceOpCompletion.update({
      where: { pieceId_opNo: evidence }, data: { completedAt: nextDay }
    }));
    await expectBumpAndRollback(f, affected, () => tx.productionScheduleSessakuPieceOpCompletion.delete({
      where: { pieceId_opNo: evidence }
    }));
    await expectBumpAndRollback(f, [...affected, ...laneKeys(['THIRD'])], () => tx.productionScheduleSessakuPieceOpSplit.update({
      where: { id: range.id }, data: { fromOpNo: 3 }
    }));
  }));

  it('captures history without a live set', () => withFixture(async (f) => {
    const { tx, site, row } = f;
    await tx.productionScheduleGrindingPlanningBoardOverride.create({
      data: { ...site, itemKey: row.itemKey, overrideResourceCd: 'NEXT' }
    });
    await expectBumpAndRollback(f, [...main, ...laneKeys(['NEXT'])], () =>
      tx.productionScheduleSessakuPieceHistory.create({ data: setKey(f) })
    );
  }));

  it('scopes same-model changes to old and new members and peers at the site', () => withFixture(async (f) => {
    const { tx } = f;
    const groups = tx.productionScheduleSameModelResourceGroup;
    const old = await groups.create({ data: { siteKey: primarySite, members: {
      create: [{ resourceCd: 'MAIN' }, { resourceCd: 'NEXT' }]
    } } });
    const replacement = await groups.create({ data: { siteKey: primarySite, members: { create: [{ resourceCd: 'LATER' }] } } });
    await expectBumpAndRollback(f, laneKeys(['MAIN', 'NEXT', 'THIRD', 'LATER']), () =>
      tx.productionScheduleSameModelResourceMember.update({
        where: { siteKey_resourceCd: { siteKey: primarySite, resourceCd: 'MAIN' } },
        data: { groupId: replacement.id, resourceCd: 'THIRD' }
      })
    );
    await expectBumpAndRollback(f, laneKeys(['MAIN', 'NEXT']), () => groups.delete({ where: { id: old.id } }));
  }));

  it('tracks each minutes source, operation definition and range placement independently of 021/022', () => withFixture(async (f) => {
    const { tx, site } = f;
    await tx.productionScheduleGrindingPlanningBoardLaneVersion.createMany({
      data: ['021', '022'].map((resourceCd) => ({ ...site, resourceCd }))
    });
    const piece = await newPiece(f);
    await tx.productionScheduleSessakuPieceOpSplit.create({
      data: { pieceId: piece.id, fromOpNo: 2, sourceResourceCd: '021', leadingSourceResourceCd: '021' }
    });
    await tx.productionScheduleGrindingPlanningBoardOverride.create({
      data: { ...site, itemKey: `pieceops:${piece.id}:2`, overrideResourceCd: 'NEXT' }
    });
    const affected = laneKeys(['021', 'MAIN', 'NEXT']);
    await expectBumpAndRollback(f, affected, () => tx.productionScheduleGrindingPlanningBoardResourceMinutesSource.create({
      data: { ...site, resourceCd: '021', source: 'own' }
    }));
    const value = await tx.productionScheduleGrindingPlanningBoardResourcePartMinutes.create({
      data: { ...site, resourceCd: '021', fhincd: sourceData.FHINCD, perUnitMinutes: 4, setupMinutes: 0,
        ops: { create: { opNo: 2, minutes: 4 } } }
    });
    await expectBumpAndRollback(f, affected, () => tx.productionScheduleGrindingPlanningBoardResourcePartMinutes.update({
      where: { id: value.id }, data: { perUnitMinutes: 5 }
    }));
    await expectBumpAndRollback(f, affected, () => tx.productionScheduleGrindingPlanningBoardResourcePartOpMinutes.update({
      where: { partMinutesId_opNo: { partMinutesId: value.id, opNo: 2 } }, data: { minutes: 5 }
    }));
    await expectBumpAndRollback(f, laneKeys(['022']), () => tx.productionScheduleGrindingPlanningBoardResourceCapacity.create({
      data: { ...site, resourceCd: '022', dailyHours: 10, unitSplitEnabled: true }
    }));
  }));

  it('keeps the unset minutes source separate from a split whose leading source is null', () => withFixture(async (f) => {
    const { tx, site } = f;
    const piece = await newPiece(f);
    await tx.productionScheduleSessakuPieceOpSplit.create({
      data: { pieceId: piece.id, fromOpNo: 2, sourceResourceCd: 'OTHER', leadingSourceResourceCd: null }
    });
    await tx.productionScheduleGrindingPlanningBoardOverride.create({
      data: { ...site, itemKey: `pieceops:${piece.id}:2`, overrideResourceCd: 'NEXT' }
    });
    await expectBumpAndRollback(f, laneKeys(['未設定']), () =>
      tx.productionScheduleGrindingPlanningBoardResourceMinutesSource.create({
        data: { ...site, resourceCd: '未設定', source: 'own' }
      })
    );
    await expectBumpAndRollback(f, laneKeys(['MAIN', 'NEXT', 'OTHER']), () =>
      tx.productionScheduleGrindingPlanningBoardResourceMinutesSource.create({
        data: { ...site, resourceCd: 'OTHER', source: 'own' }
      })
    );
  }));

  it('publishes the minutes writer to split placements in two seibans with the same part', () => withA2Fixture(async (f) => {
    const { tx, site } = f;
    for (const [fseiban, destination] of [[sourceData.FSEIBAN, 'NEXT'], ['SEIBAN-B', 'LATER']]) {
      const piece = await newPiece(f, { ...sourceData, FSEIBAN: fseiban });
      await tx.productionScheduleSessakuPieceOpSplit.create({
        data: { pieceId: piece.id, fromOpNo: 2, sourceResourceCd: '021', leadingSourceResourceCd: '021' }
      });
      await tx.productionScheduleGrindingPlanningBoardOverride.create({
        data: { ...site, itemKey: `pieceops:${piece.id}:2`, overrideResourceCd: destination }
      });
    }
    await tx.productionScheduleGrindingPlanningBoardResourcePartMinutes.create({
      data: { ...site, resourceCd: '021', fhincd: sourceData.FHINCD, perUnitMinutes: 4, setupMinutes: 0,
        ops: { create: { opNo: 2, minutes: 4 } } }
    });
    await expectBumpAndRollback(f, laneKeys(['MAIN', 'NEXT', 'LATER']), async () => {
      const keys = await lockOperationDefinitionPieces(tx, sourceData.FHINCD);
      const result = await saveGrindingPlanningBoardResourcePartMinutes(tx, {
        siteKey: site.siteKey, resourceCd: '021', fhincd: sourceData.FHINCD,
        perUnitMinutes: 5, setupMinutes: 0, ops: [{ opNo: 2, minutes: 5 }]
      }, keys);
      expect(result.minutes?.ops).toEqual([{ opNo: 2, minutes: 5, setupMinutes: null }]);
    });
  }));

  it('scopes old/new part processing types to matching parts rather than the entire seiban', () => withFixture(async (f) => {
    const { tx, csvDashboardId } = f;
    await createRow(tx, csvDashboardId, { ...sourceData, FSIGENCD: 'NEXT', FHINCD: 'SAME-SEIBAN' });
    await createRow(tx, csvDashboardId, { ...sourceData, FSEIBAN: 'SEIBAN-B', FSIGENCD: 'THIRD', FHINCD: 'OTHER-PART' });
    await tx.csvDashboardRow.createMany({
      data: Array.from({ length: 21 }, (_, i) => ({
        csvDashboardId, occurredAt: day, rowData: { ...sourceData, FSEIBAN: `SAME-PART-${i}`, FSIGENCD: 'LATER' }
      }))
    });
    const value = await tx.productionSchedulePartProcessingType.create({
      data: { csvDashboardId, fhincd: sourceData.FHINCD, processingType: 'N' }
    });
    await expectBumpAndRollback(f, laneKeys(['MAIN', 'THIRD', 'LATER'], bothSites), () =>
      tx.productionSchedulePartProcessingType.update({ where: { id: value.id }, data: { fhincd: 'OTHER-PART' } })
    );
  }));

  it('scopes Pair edits, arrivals and completion to the counterpart lane at the same site', () => withA2Fixture(async (f) => {
    const { tx, site, row } = f;
    const counterpart = await createRow(tx, f.csvDashboardId, { ...sourceData, FHINCD: 'PAIR', FSIGENCD: 'NEXT' });
    await tx.productionScheduleGrindingPlanningBoardOverride.create({
      data: { ...site, itemKey: counterpart.itemKey, overrideResourceCd: 'THIRD' }
    });
    const pairs = tx.productionScheduleGrindingPlanningBoardPair;
    await expectBumpAndRollback(f, laneKeys(['MAIN', 'NEXT', 'THIRD']), () => pairs.create({
      data: { ...site, firstPartCode: sourceData.FHINCD, firstPartName: 'A', secondPartCode: 'PAIR', secondPartName: 'B' }
    }), true);
    await expectBumpAndRollback(f, laneKeys(['MAIN', 'NEXT', 'THIRD']), () =>
      pairs.deleteMany({ where: site })
    );
    await expectBumpAndRollback(f, laneKeys(['MAIN', 'NEXT', 'THIRD']), () =>
      tx.productionScheduleGrindingPlanningBoardArrival.create({
        data: { ...site, itemKey: row.itemKey, arrivalDate: day }
      })
    );
    await expectBumpAndRollback(f, laneKeys(['MAIN', 'NEXT', 'THIRD']), () =>
      tx.productionScheduleGrindingPlanningBoardFirstProcessArrival.create({
        data: { ...site, itemKey: row.itemKey, state: 'arrived', recordedAt: day }
      })
    );
    const source = { csvDashboardId: f.csvDashboardId, csvDashboardRowId: row.sourceRowId };
    const pairedLanes = [...main, ...laneKeys(['NEXT', 'THIRD'])];
    await createRow(tx, f.csvDashboardId, { ...sourceData, FKOJUN: '200', FSIGENCD: 'LATER' });
    await createRow(tx, f.csvDashboardId, {
      ...sourceData, FHINCD: 'PAIR', FKOJUN: '200', FSIGENCD: 'OTHER', ProductNo: '02'
    });
    const completionLanes = [...pairedLanes, ...laneKeys(['LATER'], bothSites), ...laneKeys(['OTHER'])];
    await expectBumpAndRollback(f, completionLanes, () => tx.productionScheduleProgress.create({
      data: { ...source, isCompleted: true }
    }));
    const piece = await newPiece(f);
    await expectBumpAndRollback(f, pairedLanes, () => tx.productionScheduleSessakuPiece.update({
      where: { id: piece.id }, data: { isCompleted: true, completedAt: day }
    }));
    await expectBumpAndRollback(f, main, () => tx.productionScheduleSessakuPiece.update({
      where: { id: piece.id }, data: { quantity: 3 }
    }));
    await expectBumpAndRollback(f, laneKeys(['MAIN']), () => tx.productionScheduleGrindingPlanningBoardOverride.create({
      data: { ...site, itemKey: row.itemKey, orderPinned: true }
    }));
    await expectBumpAndRollback(f, main, () => tx.productionScheduleRowNote.create({
      data: { ...source, note: 'memo', dueDate: day }
    }));
    await expectBumpAndRollback(f, laneKeys(['MAIN']), () => tx.productionScheduleOrderAssignment.create({
      data: { ...source, siteKey: site.siteKey, location: site.siteKey, resourceCd: 'MAIN', orderNumber: 1 }
    }));
  }));

  it('scopes category changes to the affected site and resource master changes to old/new codes', () => withFixture(async (f) => {
    const { tx, site } = f;
    const categories = tx.productionScheduleResourceCategoryConfig;
    await expectBumpAndRollback(f, laneKeys(lanes), () => categories.create({
      data: { csvDashboardId: site.csvDashboardId, location: site.siteKey, cuttingExcludedResourceCds: ['MAIN'] }
    }));
    const value = await tx.productionScheduleResourceMaster.create({
      data: { resourceCd: 'MAIN', resourceName: randomUUID(), resourceClassCd: 'A', resourceGroupCd: 'B' }
    });
    await expectBumpAndRollback(f, laneKeys(['MAIN', 'NEXT'], bothSites), () =>
      tx.productionScheduleResourceMaster.update({ where: { id: value.id }, data: { resourceCd: 'NEXT' } })
    );
    await expectBumpAndRollback(f, main, () => tx.productionScheduleResourceMaster.update({
      where: { id: value.id }, data: { resourceGroupCd: 'S-1' }
    }));
    await expectBumpAndRollback(f, [], () => tx.productionScheduleResourceMaster.update({
      where: { id: value.id }, data: { resourceName: randomUUID(), resourceClassCd: 'C', groupCd: 'D' }
    }));
  }));

  it('scopes changes in missing-hours evidence to its resources even when a donor is absent', () => withFixture(async (f) => {
    const { tx, csvDashboardId, row } = f;
    const later = await createRow(tx, csvDashboardId, { ...sourceData, FSEIBAN: 'SEIBAN-B', FSIGENCD: 'NEXT', ProductNo: '02' });
    const evidence = await tx.productionScheduleMissingStandardHoursProcess.create({
      data: { csvDashboardId, csvDashboardRowId: row.sourceRowId, fsezono: '01', fkojun: '200', fkoteicd: 'THIRD',
        statusCode: 'S', sourceUpdatedAt: day }
    });
    await expectBumpAndRollback(f, laneKeys(['THIRD', 'LATER'], bothSites), () =>
      tx.productionScheduleMissingStandardHoursProcess.update({ where: { id: evidence.id }, data: {
        csvDashboardRowId: later.sourceRowId, fsezono: '02', fkoteicd: 'LATER'
      } })
    );
    await expectBumpAndRollback(f, laneKeys(['THIRD'], bothSites), () =>
      tx.productionScheduleMissingStandardHoursProcess.update({ where: { id: evidence.id }, data: {
        csvDashboardRowId: randomUUID()
      } })
    );
  }));

  it('captures raw supplementary quantities read by a missing-hours item', () => withA2Fixture(async (f) => {
    const { tx, row, csvDashboardId } = f;
    const supplementId = PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID;
    await tx.csvDashboard.upsert({
      where: { id: supplementId }, update: {},
      create: { id: supplementId, name: 'Supplement', columnDefinitions: [], templateConfig: {} }
    });
    await tx.productionScheduleMissingStandardHoursProcess.create({
      data: { csvDashboardId, csvDashboardRowId: row.sourceRowId, fsezono: '01', fkojun: '200', fkoteicd: 'NEXT',
        statusCode: 'S', sourceUpdatedAt: day }
    });
    const match = { ProductNo: '01', FKOJUN: '200', FSIGENCD: 'NEXT', FSEIZANSU: '2' };
    const unrelated = [
      ...Array.from({ length: 21 }, (_, i) => ({ ...match, ProductNo: `UNMATCHED-${i}` })),
      { ...match, FKOJUN: '201' }, { ...match, FSIGENCD: 'THIRD' }, { ...match, FHINCD: 'OTHER-PART' },
    ];
    const insert = (rows: (typeof unrelated)[number][]) => tx.csvDashboardRow.createMany({
      data: rows.map((rowData) => ({ csvDashboardId: supplementId, occurredAt: day, rowData }))
    });
    await expectBumpAndRollback(f, [], () => insert(unrelated));
    await expectBumpAndRollback(f, laneKeys(['NEXT'], bothSites), () => insert([...unrelated, match]));
  }));

  it('captures old/new seiban machine names from the configured supplement feed', () => withA2Fixture(async (f) => {
    const { tx, csvDashboardId } = f;
    await createRow(tx, csvDashboardId, { ...sourceData, FSEIBAN: 'SEIBAN-B', FSIGENCD: 'LATER' });
    const value = await tx.productionScheduleSeibanMachineNameSupplement.create({ data: {
      sourceCsvDashboardId: PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID,
      fseiban: sourceData.FSEIBAN, machineName: 'A'
    } });
    await expectBumpAndRollback(f, laneKeys(['MAIN', 'LATER'], bothSites), () =>
      tx.productionScheduleSeibanMachineNameSupplement.update({ where: { id: value.id }, data: { fseiban: 'SEIBAN-B' } })
    );
  }));

  it('leaves lane versions unchanged when missing standard hours are synchronized twice', () => withA2Fixture(async (f) => {
    const { tx, csvDashboardId } = f;
    await createRow(tx, csvDashboardId, { ...sourceData, FSEIBAN: 'SEIBAN-B', ProductNo: '02', FSIGENCD: 'NEXT' });
    const sync = () => replaceMissingStandardHoursProcesses(tx, [{
      sourceRowId: 'status-mail-row', fsezono: '01', fkojun: '200', fkoteicd: 'NEXT', statusCode: 'S',
      sourceUpdatedAt: day, hasUnparseableDate: false
    }]);
    await expectBump(f, laneKeys(['NEXT'], bothSites), sync);
    const model = tx.productionScheduleMissingStandardHoursProcess;
    const first = await model.findMany({ where: { csvDashboardId } });
    expect(first).toHaveLength(1);
    await expectBump(f, [], sync);
    expect(await model.findMany({ where: { csvDashboardId } })).toEqual(first);
  }));

  it('leaves lane versions unchanged when the machine-name supplement is synchronized twice', () =>
    withTwoConnections(async (f) => {
      const source = PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID;
      const model = db!.productionScheduleSeibanMachineNameSupplement;
      const where = { sourceCsvDashboardId: source };
      const read = () => versions({ ...f, tx: db! });
      const createInputs = mapToCreateInputs(new Map([[sourceData.FSEIBAN, '機種 A']]), source);
      const sync = () => runSeibanMachineNameSupplementReplacementTransaction(db!, { scanned: 1, createInputs });
      try {
        await model.deleteMany({ where });
        const before = await read();
        expect(await sync()).toEqual({ scanned: 1, normalized: 1, upserted: 1, pruned: 0 });
        const after = await read();
        expect(after).toEqual({ ...before, ...Object.fromEntries(main.map((key) => [key, before[key] + 1n])) });
        const row = await model.findFirstOrThrow({ where });
        expect(await sync()).toEqual({ scanned: 1, normalized: 1, upserted: 0, pruned: 0 });
        expect(await read()).toEqual(after);
        expect(await model.findFirstOrThrow({ where })).toEqual(row);
      } finally {
        await model.deleteMany({ where });
      }
    }, PRODUCTION_SCHEDULE_DASHBOARD_ID)
  );

  it('resolves part and pair keys before COMMIT with 60000 unrelated production rows', () =>
    withTwoConnections(async (f, writer, observer) => {
      await createRow(db!, f.csvDashboardId, { ...sourceData, FHINCD: 'PAIR', FSIGENCD: 'NEXT' });
      await writer.query(`
        INSERT INTO "CsvDashboardRow" (id, "csvDashboardId", "occurredAt", "rowData", "updatedAt")
        SELECT $1 || '-' || n, $1, now(),
               jsonb_build_object('FSEIBAN', 'unrelated-' || n, 'FHINCD', 'OTHER-PART', 'FSIGENCD', 'OTHER', 'FKOJUN', '100', 'ProductNo', '01'),
               now()
        FROM generate_series(1, 60000) n
      `, [f.csvDashboardId]);
      await writer.query('ANALYZE "CsvDashboardRow"');
      const read = () => versions({ ...f, tx: db! });
      const writes = [
        ['PartProcessingType', `
          INSERT INTO "ProductionSchedulePartProcessingType" (id, "csvDashboardId", fhincd, "processingType", "updatedAt")
          VALUES ($1, $2, $3, 'N', now())
        `, [randomUUID(), f.csvDashboardId, sourceData.FHINCD], main],
        ['Pair', `
          INSERT INTO "ProductionScheduleGrindingPlanningBoardPair"
            (id, "csvDashboardId", "siteKey", "firstPartCode", "firstPartName", "secondPartCode", "secondPartName")
          VALUES ($1, $2, $3, $4, 'A', 'PAIR', 'B')
        `, [randomUUID(), f.csvDashboardId, primarySite, sourceData.FHINCD], laneKeys(['MAIN', 'NEXT'])]
      ] as const;
      for (const [label, sql, values, affected] of writes) {
        const before = await read();
        await writer.query('BEGIN');
        try {
          const writeStarted = performance.now();
          await writer.query(sql, [...values]);
          const writeMs = performance.now() - writeStarted;
          const { rows: [queued] } = await writer.query<{ size: number }>(`
            SELECT jsonb_array_length(current_setting('planning_board.lane_a3')::jsonb->0->'keys') AS size
          `);
          expect(queued.size).toBe(label === 'Pair' ? 2 : 1);
          expect(await read()).toEqual(before);
          // The searching statement has finished and another transaction can still take the gate.
          const gate = await observer.query(`
            SELECT 1 FROM "ProductionScheduleGrindingPlanningBoardLaneVersion"
            WHERE "csvDashboardId" = $1 AND "siteKey" = '' AND "resourceCd" = ''
            FOR NO KEY UPDATE NOWAIT
          `, [f.csvDashboardId]);
          expect(gate.rowCount).toBe(1);
          const commitStarted = performance.now();
          await writer.query('COMMIT');
          const commitMs = performance.now() - commitStarted;
          console.info(`${label} with 60000 unrelated CSV rows: statement ${writeMs} ms, COMMIT ${commitMs} ms`);
          expect(commitMs).toBeLessThan(200);
          expect(await read()).toEqual({ ...before, ...Object.fromEntries(affected.map((key) => [key, before[key] + 1n])) });
        } finally {
          await writer.query('ROLLBACK');
          if (label === 'PartProcessingType') {
            await db!.productionSchedulePartProcessingType.deleteMany({ where: { id: values[0] } });
          }
        }
      }
    }, PRODUCTION_SCHEDULE_DASHBOARD_ID)
  );

  it.each(['lane_changes', 'lane_targets', 'dashboard scope'])('skips piece, operation and split queues after %s covers the lanes',
    (coveredBy) => withA2Fixture(async (f) => {
      const { tx, csvDashboardId } = f;
      const piece = await newPiece(f);
      await flushLaneChanges(tx);
      if (coveredBy === 'lane_changes') {
        await tx.csvDashboardIngestRun.create({ data: { csvDashboardId, status: 'COMPLETED', completedAt: day } });
      } else if (coveredBy === 'lane_targets') {
        await tx.$executeRaw`SELECT queue_planning_board_lane_changes('{"all_lanes":true}'::jsonb)`;
      } else {
        await tx.$executeRaw`SELECT queue_planning_board_lane_a3(jsonb_build_array(
          jsonb_build_object('dashboard', ${csvDashboardId}::text, 'kind', 'scope')))`;
      }
      const pending = () => tx.$queryRaw<Array<{ shared: string; board: string; a3: string }>>`
        SELECT current_setting('planning_board.lane_changes', true) AS shared,
        current_setting('planning_board.lane_targets', true) AS board,
        current_setting('planning_board.lane_a3', true) AS a3`;
      const before = await pending();
      if (coveredBy === 'lane_changes') expect(before[0].shared).toBe('all');
      else if (coveredBy === 'lane_targets') expect(before[0].board).toBe('all');
      else expect(JSON.parse(before[0].a3)).toEqual([{ kind: 'scope', site: null, dashboard: csvDashboardId }]);
      await tx.productionScheduleSessakuPiece.update({
        where: { id: piece.id }, data: { isCompleted: true, completedAt: day }
      });
      await tx.productionScheduleSessakuPieceOpCompletion.create({ data: { pieceId: piece.id, opNo: 1 } });
      await tx.productionScheduleSessakuPieceOpSplit.create({
        data: { pieceId: piece.id, fromOpNo: 2, sourceResourceCd: 'MAIN' }
      });
      expect(await pending()).toEqual(before);
    })
  );

  it.each([20, 21])('bounds a multi-row piece sync with %i logical changes', (count) => withFixture(async (f) => {
    const { tx, csvDashboardId } = f;
    await tx.productionScheduleSessakuPieceSet.createMany({ data: Array.from({ length: count }, (_, index) =>
      setKey(f, { ...sourceData, ProductNo: String(index) }))
    });
    await expectBumpAndRollback(f, count === 20 ? main : laneKeys(lanes, bothSites), async () => {
      await tx.$executeRaw`UPDATE "ProductionScheduleSessakuPieceSet" SET "plannedQuantity" = 3 WHERE "csvDashboardId" = ${csvDashboardId}`;
      const [queue] = await tx.$queryRaw<Array<{ count: number }>>`SELECT count(*)::int AS count FROM "PlanningBoardLaneChange"`;
      expect(queue.count).toBe(1);
    });
  }));

  it('lets another save commit while a multi-row piece write holds its transaction open', () =>
    withTwoConnections(async (f, sync, board) => {
      const read = () => versions({ ...f, tx: db! });
      const before = await read();
      const set = await db!.productionScheduleSessakuPieceSet.create({ data: setKey(f) });
      const afterSet = await read();
      expect(afterSet).toEqual({ ...before, ...Object.fromEntries(main.map((key) => [key, before[key] + 1n])) });
      await sync.query('BEGIN');
      try {
        await sync.query(`
          INSERT INTO "ProductionScheduleSessakuPiece" (id, "pieceSetId", position, quantity, "updatedAt")
          VALUES ($1, $3, 1, 1, now()), ($2, $3, 2, 1, now())
        `, [randomUUID(), randomUUID(), set.id]);
        expect(await read()).toEqual(afterSet);
        await board.query("SET lock_timeout = '250ms'");
        await board.query(`
          INSERT INTO "ProductionScheduleGrindingPlanningBoardTestBar"
            (id, "csvDashboardId", "siteKey", sequence, "resourceCd", minutes, "alternateRank", "updatedAt")
          VALUES ($1, $2, $3, 1, 'MAIN', 5, 1, now())
        `, [randomUUID(), f.csvDashboardId, primarySite]);
        const afterSave = { ...afterSet, [main[0]]: afterSet[main[0]] + 1n };
        expect(await read()).toEqual(afterSave);
        await sync.query('COMMIT');
        expect(await read()).toEqual({ ...afterSave, ...Object.fromEntries(main.map((key) => [key, afterSave[key] + 1n])) });
      } finally {
        await sync.query('ROLLBACK');
      }
    })
  );
  it('backfills only missing current lane keys and preserves existing versions on rerun', () =>
    withTwoConnections(async (f, client) => {
      const sql = readFileSync(new URL(
        '../../../../prisma/migrations/20261208120000_planning_board_lane_version_a3/migration.sql', import.meta.url
      ), 'utf8');
      const backfill = sql.slice(sql.indexOf('-- Refresh the A1 candidates'))
        .replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
      await client.query('BEGIN');
      try {
        await client.query(`
          INSERT INTO "CsvDashboardRow" (id, "csvDashboardId", "occurredAt", "rowData")
          VALUES ($1, $2, now(), '{"FSIGENCD":"A3-BACKFILL"}')
        `, [randomUUID(), f.csvDashboardId]);
        await client.query(`
          UPDATE "ProductionScheduleGrindingPlanningBoardLaneVersion" SET version = 9
          WHERE "csvDashboardId" = $1 AND "siteKey" = $2 AND "resourceCd" = 'MAIN'
        `, [f.csvDashboardId, primarySite]);
        const read = async () => (await client.query<{ resourceCd: string; version: string }>(`
          SELECT "resourceCd", version FROM "ProductionScheduleGrindingPlanningBoardLaneVersion"
          WHERE "csvDashboardId" = $1 AND "siteKey" = $2 AND "resourceCd" IN ('MAIN', 'A3-BACKFILL')
          ORDER BY "resourceCd"
        `, [f.csvDashboardId, primarySite])).rows;
        const existing = [{ resourceCd: 'MAIN', version: '9' }];
        expect(await read()).toEqual(existing);
        for (let run = 0; run < 2; run += 1) {
          await client.query(backfill);
          expect(await read()).toEqual([{ resourceCd: 'A3-BACKFILL', version: '0' }, ...existing]);
          await client.query('DROP TABLE pg_temp.planning_board_lane_a3_candidates');
        }
      } finally {
        await client.query('ROLLBACK');
      }
    })
  );
});

describeDatabase('B1 board reads (PostgreSQL)', () => {
  it('registers empty destinations at zero and serves them with both and filtered schedule sources', () =>
    withTwoConnections(async ({ csvDashboardId, row }) => {
      const client = db!;
      const siteKey = `lane-b1-${randomUUID()}`;
      const emptyCode = `B1-${randomUUID().slice(0, 8).toUpperCase()}`;
      const laneTable = client.productionScheduleGrindingPlanningBoardLaneVersion;
      const { id: resourceId } = await client.productionScheduleResourceMaster.create({
        data: { resourceCd: `\u3000${emptyCode.toLowerCase()}\t`, resourceName: emptyCode, resourceClassCd: '', resourceGroupCd: '' }
      });
      vi.resetModules();
      vi.doMock('../../../lib/prisma.js', () => ({ prisma: client }));
      try {
        await client.productionScheduleGrindingPlanningBoardState.create({
          data: { csvDashboardId, siteKey, seibanOrder: [sourceData.FSEIBAN], uncheckedFseibans: [] }
        });
        expect(await laneTable.count({ where: { csvDashboardId, siteKey } })).toBe(0);
        const { getGrindingPlanningBoard } = await import('../grinding-planning-board/read.js');
        const params = { siteKey, category: 'all' as const, view: 'resource' as const, includePieces: true, includeLoad: false };
        const both = await getGrindingPlanningBoard({ ...params, scheduleSource: 'both' });
        expect(both.resources).toContain(emptyCode);
        expect(both.items).toEqual(expect.arrayContaining([
          expect.objectContaining({ itemId: row.itemKey, originalResourceCd: 'MAIN', effectiveResourceCd: 'MAIN' })
        ]));
        expect(both.laneVersions).toMatchObject({ [emptyCode]: '0', MAIN: '0', 未設定: '0' });
        for (const scheduleSource of ['general', 'dCompany'] as const) {
          const filtered = await getGrindingPlanningBoard({ ...params, scheduleSource });
          expect(filtered.laneVersions).toEqual(both.laneVersions);
          expect(filtered.laneRevisions).toBeUndefined(); // Legacy hashes are still only for the combined board.
        }
        const registered = await laneTable.findMany({ where: { csvDashboardId, siteKey } });
        expect(Object.fromEntries(registered.map(({ resourceCd, version }) => [resourceCd, version.toString()])))
          .toEqual(both.laneVersions);
        expect((await getGrindingPlanningBoard({ ...params, fseibans: [sourceData.FSEIBAN] })).laneVersions).toBeUndefined();
      } finally {
        vi.doUnmock('../../../lib/prisma.js');
        vi.resetModules();
        await client.productionScheduleGrindingPlanningBoardState.deleteMany({ where: { csvDashboardId, siteKey } });
        await laneTable.deleteMany({ where: { csvDashboardId, siteKey } });
        await client.productionScheduleResourceMaster.delete({ where: { id: resourceId } });
      }
    }, PRODUCTION_SCHEDULE_DASHBOARD_ID)
  );

  it('publishes the lane bump from a committed manual arrival and invalidates the old cursor', () =>
    withTwoConnections(async ({ csvDashboardId, row }, writer) => {
      const client = db!;
      const siteKey = primarySite;
      await client.productionScheduleGrindingPlanningBoardState.create({
        data: { csvDashboardId, siteKey, seibanOrder: [sourceData.FSEIBAN], uncheckedFseibans: [] }
      });
      const second = await createRow(client, csvDashboardId, { ...sourceData, FHINCD: 'PART-NEXT', FSIGENCD: 'NEXT', ProductNo: '02' });
      vi.resetModules();
      vi.doMock('../../../lib/prisma.js', () => ({ prisma: client }));
      try {
        const { getGrindingPlanningBoard, warmGrindingPlanningBoardPayload } = await import('../grinding-planning-board/read.js');
        const params = { siteKey, category: 'all' as const, view: 'resource' as const, includePieces: true, includeLoad: false };
        await warmGrindingPlanningBoardPayload(params);
        const before = await getGrindingPlanningBoard({ ...params, pageSize: 1 });
        expect(before.nextCursor).toBe('1');
        const sameVersion = await getGrindingPlanningBoard({ ...params, snapshotId: before.snapshotId, cursor: 1, pageSize: 1 });
        expect(new Set([...before.items, ...sameVersion.items].map((item) => item.itemId))).toEqual(new Set([row.itemKey, second.itemKey]));
        expect(sameVersion.laneVersions).toEqual(before.laneVersions);

        await writer.query(`
          INSERT INTO "ProductionScheduleGrindingPlanningBoardArrival"
            (id, "csvDashboardId", "siteKey", "itemKey", "arrivalDate")
          VALUES ($1, $2, $3, $4, $5)
        `, [randomUUID(), csvDashboardId, siteKey, row.itemKey, '2026-12-08']);
        await expect(getGrindingPlanningBoard({ ...params, snapshotId: before.snapshotId, cursor: 1, pageSize: 1 }))
          .rejects.toMatchObject({ statusCode: 409, code: 'STALE_PLANNING_BOARD_SNAPSHOT' });
        const after = await getGrindingPlanningBoard(params);
        expect(after.laneVersions).toEqual({ ...before.laneVersions, MAIN: (BigInt(before.laneVersions!.MAIN!) + 1n).toString() });
        const afterItem = after.items.find((item) => item.itemId === row.itemKey);
        expect(afterItem?.manualArrivalDate).toBe('2026-12-08');
        expect(after.sourceRevision).toBe(before.sourceRevision);
        expect(after.laneRevisions).toEqual(before.laneRevisions);
        const beforeItem = [...before.items, ...sameVersion.items].find((item) => item.itemId === row.itemKey);
        expect(afterItem?.itemRevision).toBe(beforeItem?.itemRevision);
        expect(afterItem?.placementRevision).toBe(beforeItem?.placementRevision);
      } finally {
        vi.doUnmock('../../../lib/prisma.js');
        vi.resetModules();
      }
    }, PRODUCTION_SCHEDULE_DASHBOARD_ID)
  );
});
