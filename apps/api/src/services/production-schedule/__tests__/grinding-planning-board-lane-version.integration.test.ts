import { randomUUID } from 'node:crypto';

import pg from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';

import type { Prisma } from '@prisma/client';

import { ApiError } from '../../../lib/errors.js';
import { createPrismaClient } from '../../../lib/prisma-client.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import {
  buildGrindingPlanningBoardRowItemId,
  normalizeGrindingPlanningBoardResourceCd
} from '../grinding-planning-board-projection.js';
import { sessakuPieceKeyFromRow } from '../sessaku-pieces/piece-key.js';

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

async function fixture(tx: Prisma.TransactionClient, csvDashboardId: string = randomUUID()) {
  await tx.csvDashboard.upsert({
    where: { id: csvDashboardId }, update: {},
    create: { id: csvDashboardId, name: 'Lane version test', columnDefinitions: [], templateConfig: {} }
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

describeDatabase('planning board lane versions (PostgreSQL)', () => {
  afterAll(async () => {
    await db?.$disconnect();
  });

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

  it('has enabled statement triggers and the correct transition tables for every A1 source', async () => {
    const tables = [
      'Arrival', 'CompletionBlink', 'DueScope', 'FirstProcessArrival', 'Mount', 'Override', 'State', 'TestBar'
    ].map((suffix) => `ProductionScheduleGrindingPlanningBoard${suffix}`);
    const events = [
      { type: 4, oldTable: null, newTable: 'new_rows' },
      { type: 8, oldTable: 'old_rows', newTable: null },
      { type: 16, oldTable: 'old_rows', newTable: 'new_rows' },
      { type: 32, oldTable: null, newTable: null }
    ];
    const actual = await db!.$queryRaw<Array<{ table: string; type: number; oldTable: string | null; newTable: string | null }>>`
      SELECT c.relname::text AS "table", t.tgtype::int AS type,
             t.tgoldtable::text AS "oldTable", t.tgnewtable::text AS "newTable"
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE NOT t.tgisinternal AND t.tgenabled IN ('O', 'A')
        AND n.nspname = current_schema() AND p.proname = 'bump_planning_board_lane_versions'
      ORDER BY c.relname COLLATE "C", t.tgtype
    `;
    expect(actual).toEqual(tables.flatMap((table) => events.map((event) => ({ table, ...event }))));
  });
});
