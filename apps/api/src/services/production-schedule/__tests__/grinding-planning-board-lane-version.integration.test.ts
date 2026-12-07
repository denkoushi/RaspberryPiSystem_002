import { randomUUID } from 'node:crypto';

import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

import type { Prisma } from '@prisma/client';

import { createPrismaClient } from '../../../lib/prisma-client.js';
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

async function fixture(tx: Prisma.TransactionClient) {
  const csvDashboardId = randomUUID();
  await tx.csvDashboard.create({
    data: { id: csvDashboardId, name: 'Lane version test', columnDefinitions: [], templateConfig: {} }
  });
  await tx.productionScheduleGrindingPlanningBoardLaneVersion.createMany({
    data: [
      { csvDashboardId, siteKey: '', resourceCd: '' },
      ...[primarySite, otherSite].flatMap((siteKey) => lanes.map((resourceCd) => ({ csvDashboardId, siteKey, resourceCd })))
    ]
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

async function withFixture(run: (fixture: Fixture) => Promise<void>, timeout?: number): Promise<void> {
  if (!db) throw new Error('An isolated test database is required');
  const rollback = new Error('Roll back test fixture');
  try {
    await db.$transaction(async (tx) => {
      await run(await fixture(tx));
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
  const expected = await versions(f);
  for (const key of new Set(keys)) expected[key] += 1n;
  await mutate();
  expect(await versions(f)).toEqual(expected);
}

async function withTwoConnections(run: (f: Fixture, a: pg.Client, b: pg.Client) => Promise<void>) {
  const f = await db!.$transaction(fixture);
  const a = new pg.Client({ connectionString: testDatabaseUrl });
  const b = new pg.Client({ connectionString: testDatabaseUrl });
  try {
    await Promise.all([a.connect(), b.connect()]);
    await run(f, a, b);
  } finally {
    await Promise.all([a.end(), b.end()]);
    await db!.productionScheduleGrindingPlanningBoardMount.deleteMany({ where: { sourceRow: { csvDashboardId: f.csvDashboardId } } });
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
    await expectBump(f, laneKeys(['MAIN']), async () => {
      const [result] = await f.tx.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Triggers: Array<{ 'Trigger Name': string; Time: number }> }> }>>`
        EXPLAIN (ANALYZE, FORMAT JSON) UPDATE "ProductionScheduleGrindingPlanningBoardOverride"
        SET "orderPinned" = true WHERE id = ${id}
      `;
      const trigger = result['QUERY PLAN'][0].Triggers.find((entry) => entry['Trigger Name'] === 'planning_lane_version_update');
      expect(trigger).toBeDefined();
      console.info(`Override lane trigger with 60000 unrelated CSV rows: ${trigger!.Time} ms`);
      expect(trigger!.Time).toBeLessThan(200);
    });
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

  it('serializes opposite Override and Mount writes across sites without a deadlock', () => withTwoConnections(async (f, a, b) => {
    const next = await createRow(db!, f.csvDashboardId, { ...sourceData, FSIGENCD: 'NEXT' });
    const { rows: [{ pid }] } = await b.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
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
    const second = override(b, otherSite, next.itemKey).then(async () => {
      await mount(b, otherSite, f.row, 'MAIN');
      await b.query('COMMIT');
    }).then(() => undefined, (error: unknown) => ({ error }));
    let failure: { error: unknown } | undefined;
    try {
      await waitForBlockedWriter(a, pid);
      await mount(a, primarySite, next, 'NEXT');
      await a.query('COMMIT');
    } finally {
      await a.query('ROLLBACK');
      failure = await second;
    }
    if (failure) throw failure.error;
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

  it('direct SQL deduplicates a multi-row write and rolls back its bump with the data', async () => {
    const client = new pg.Client({ connectionString: testDatabaseUrl });
    await client.connect();
    try {
      await client.query('BEGIN');
      const dashboard = randomUUID();
      await client.query(`
        INSERT INTO "CsvDashboard" (id, name, "columnDefinitions", "templateConfig", "updatedAt")
        VALUES ($1, 'Lane SQL test', '[]', '{}', now())
      `, [dashboard]);
      await client.query(`
        INSERT INTO "ProductionScheduleGrindingPlanningBoardLaneVersion" ("csvDashboardId", "siteKey", "resourceCd")
        VALUES ($1, 'site', 'MAIN'), ($1, 'site', 'OTHER'), ($1, '', '')
      `, [dashboard]);
      const read = async () => (await client.query<{ resourceCd: string; version: string }>(`
        SELECT "resourceCd", version::text FROM "ProductionScheduleGrindingPlanningBoardLaneVersion"
        WHERE "csvDashboardId" = $1 ORDER BY "resourceCd"
      `, [dashboard])).rows;
      await client.query('SAVEPOINT before_bars');
      await client.query(`
        INSERT INTO "ProductionScheduleGrindingPlanningBoardTestBar"
            (id, "csvDashboardId", "siteKey", sequence, "resourceCd", minutes, "alternateRank", "updatedAt")
        VALUES ($2, $1, 'site', 1, 'MAIN', 5, 1, now()),
               ($3, $1, 'site', 2, 'main', 5, 2, now()),
               ($4, $1, 'site', 3, 'UNREGISTERED', 5, 3, now())
      `, [dashboard, randomUUID(), randomUUID(), randomUUID()]);
      expect(await read()).toEqual([
        { resourceCd: '', version: '0' }, { resourceCd: 'MAIN', version: '1' }, { resourceCd: 'OTHER', version: '0' }
      ]);
      await client.query(`
        UPDATE "ProductionScheduleGrindingPlanningBoardTestBar"
        SET minutes = minutes + 1 WHERE "csvDashboardId" = $1
      `, [dashboard]);
      expect(await read()).toEqual([
        { resourceCd: '', version: '0' }, { resourceCd: 'MAIN', version: '2' }, { resourceCd: 'OTHER', version: '0' }
      ]);
      await client.query('ROLLBACK TO SAVEPOINT before_bars');
      expect(await read()).toEqual([
        { resourceCd: '', version: '0' }, { resourceCd: 'MAIN', version: '0' }, { resourceCd: 'OTHER', version: '0' }
      ]);
      const bars = await client.query('SELECT 1 FROM "ProductionScheduleGrindingPlanningBoardTestBar" WHERE "csvDashboardId" = $1', [dashboard]);
      expect(bars.rowCount).toBe(0);
    } finally {
      await client.end();
    }
  });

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
