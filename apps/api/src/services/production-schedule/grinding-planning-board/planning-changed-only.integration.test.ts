import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../constants.js';
import { readSessakuPieceGeneration, type PieceIndex } from '../sessaku-pieces/piece-key.js';
import { planningOverrides } from './planning-overrides.js';
import { clearPlanningPiecesForTests } from './planning-piece-cache.js';
import { planningPieceGeneration } from './planning-piece-generation.js';
import { readSourceSnapshot } from './planning-source-delta.js';
import { readAsOf } from './read-as-of.js';
import { readOverrides } from './source.js';

const dedicated = await vi.hoisted(async () => {
  const { ciWorkerDatabaseUrl } = await import('../../../test/ci-worker-database.js');
  const url = process.env.TEST_DATABASE_URL || ciWorkerDatabaseUrl();
  if (!url || ['/borrow_return', '/postgres', '/template1'].includes(new URL(url).pathname)) return false;
  process.env.DATABASE_URL = url;
  return true;
});

const siteKey = randomUUID();
const other = siteKey + '-other';
const a = 'A-' + siteKey.slice(0, 8);
const b = 'B-' + siteKey.slice(0, 8);
const all = [a, b];
const sets = prisma.productionScheduleSessakuPieceSet;
const pieces = prisma.productionScheduleSessakuPiece;
const overrides = prisma.productionScheduleGrindingPlanningBoardOverride;
const csv = prisma.csvDashboardRow;
const logical = (fseiban: string) => ({ csvDashboardId, fseiban, fhincd: '部"品', fsigencd: '021', fkojun: '1', productNo: '12' });
const addRow = (f: string) => csv.create({ data: { csvDashboardId, dataHash: siteKey + f, occurredAt: new Date(),
  rowData: { FSEIBAN: f, FHINCD: logical(f).fhincd, FSIGENCD: '021', FKOJUN: '1', ProductNo: '12' } } });
const key = (f: string, legacy = false) => 'row:' + Buffer.from(JSON.stringify(
  [f, logical(f).fhincd, '021', '1', ...(legacy ? [] : ['12'])]
)).toString('base64url');
const add = (itemKey: string, site = siteKey) => overrides.create({ data: { csvDashboardId, siteKey: site, itemKey } });

function normalized(index: PieceIndex) {
  return { sets: index.sets.map(x => JSON.stringify(x)).sort(), links: index.links.map(x => JSON.stringify(x)).sort() };
}

type Counts = { sets: number; overrides: number; pieces: number; keys: number };
async function read(tx: Prisma.TransactionClient, fseibans = all, site = siteKey, counts?: Counts) {
  const snapshot = await readSourceSnapshot(tx);
  const aggregate = await tx.productionScheduleGrindingPlanningBoardOverride.aggregate({
    where: { csvDashboardId, siteKey: site }, _count: true, _max: { updatedAt: true }
  });
  const client = counts ? new Proxy(tx, {
    get(target, prop) {
      if (prop === '$queryRaw') return async (...args: Parameters<typeof tx.$queryRaw>) => {
        const rows = await tx.$queryRaw<unknown[]>(...args);
        const sql = JSON.stringify(args[0]);
        if (sql.includes('WITH parents AS')) counts.sets += rows.length;
        if (sql.includes('btrim(s.fseiban)')) counts.pieces += rows.length;
        if (sql.includes('ProductionScheduleGrindingPlanningBoardOverride')) counts.keys += rows.length;
        return rows;
      };
      if (prop === 'productionScheduleGrindingPlanningBoardOverride') {
        const model = target.productionScheduleGrindingPlanningBoardOverride;
        return { findMany: async (args: Prisma.ProductionScheduleGrindingPlanningBoardOverrideFindManyArgs) => {
          expect(args.where?.OR).toBeUndefined();
          const rows = await model.findMany(args);
          counts.overrides += rows.length;
          return rows;
        } };
      }
      return Reflect.get(target, prop);
    }
  }) : tx;
  let index!: PieceIndex;
  const fingerprint = await planningPieceGeneration(client, { fseibans }, snapshot, value => { index = value; });
  const rows = await planningOverrides(client, site, snapshot, {
    overrideCount: aggregate._count, overrideUpdatedAt: aggregate._max.updatedAt?.toISOString() ?? ''
  });
  return { fingerprint, index: normalized(index), rows };
}

async function check(site = siteKey) {
  await readAsOf(async tx => {
    const scopes = [[a], all];
    const warm = [];
    for (const fseibans of scopes) {
      const actual = await read(tx, fseibans, site);
      let index!: PieceIndex;
      expect(actual.fingerprint).toBe(await readSessakuPieceGeneration(tx, { fseibans }, value => { index = value; }));
      expect(actual.index).toEqual(normalized(index));
      expect(actual.rows).toEqual(await readOverrides(tx, site));
      warm.push(actual);
    }
    for (const [i, fseibans] of scopes.entries()) {
      clearPlanningPiecesForTests();
      expect(warm[i]).toEqual(await read(tx, fseibans, site));
    }
  });
}

describe.skipIf(!dedicated)('planning changes in repeatable read', () => {
  beforeEach(async () => {
    clearPlanningPiecesForTests();
    await prisma.csvDashboard.upsert({ where: { id: csvDashboardId }, update: {},
      create: { id: csvDashboardId, name: 'changes', columnDefinitions: [], templateConfig: {} } });
    await addRow(a);
    await addRow(b);
  });

  afterEach(async () => {
    clearPlanningPiecesForTests();
    await overrides.deleteMany({ where: { csvDashboardId, siteKey: { in: [siteKey, other] } } });
    await pieces.deleteMany({ where: { pieceSet: { csvDashboardId, fseiban: a } } });
    await sets.deleteMany({ where: { csvDashboardId, fseiban: { in: all } } });
    await csv.deleteMany({ where: { csvDashboardId, dataHash: { in: all.map(f => siteKey + f) } } });
  });

  it('matches cold and legacy SQL across parent, source, piece and CSV edits', async () => {
    await check();
    const parent = await sets.create({ data: logical(a) });
    await check();
    const source = await sets.create({ data: logical(b) });
    await check();
    const child = await pieces.create({ data: { pieceSetId: source.id, position: 1, quantity: 1 } });
    await check();
    const link = await pieces.create({ data: { pieceSetId: parent.id, position: 1, quantity: 1, sourcePieceId: child.id } });
    await check();
    await sets.update({ where: { id: source.id }, data: { version: { increment: 1 } } });
    await check();
    await csv.deleteMany({ where: { csvDashboardId, dataHash: siteKey + a } });
    await check();
    await addRow(a);
    await check();
    await pieces.delete({ where: { id: link.id } });
    await check();
    await sets.update({ where: { id: parent.id }, data: { sourcePieceSetId: source.id } });
    await check();
    await sets.delete({ where: { id: parent.id } });
    await check();
    await sets.delete({ where: { id: source.id } });
    await check();
  }, 30000);

  it('matches all override key formats, spaces, separate sites and deleted pieces', async () => {
    const parent = await sets.create({ data: logical(a) });
    const piece = await pieces.create({ data: { pieceSetId: parent.id, position: 1, quantity: 1 } });
    await add(key(b));
    await check();
    await check(other);
    await add(key(b), other);
    await check(other);
    await check();
    for (const itemKey of [key(a), key(a, true), key(' ' + a + ' '), key('\t' + a + '　'),
      'piece:' + piece.id, 'pieceops:' + piece.id + ':2']) {
      const { id } = await add(itemKey);
      await check();
      await overrides.update({ where: { id }, data: { alternateRank: 3 } });
      await check();
      await overrides.delete({ where: { id } });
      await check();
    }
    const orphan = await add('piece:' + piece.id);
    await check();
    await pieces.delete({ where: { id: piece.id } });
    await check();
    await overrides.delete({ where: { id: orphan.id } });
    await check();
  }, 30000);

  it('reads only one changed lane, keeps unchanged objects and leaves previous maps intact', async () => {
    for (const f of all) {
      const set = await sets.create({ data: logical(f) });
      const piece = await pieces.create({ data: { pieceSetId: set.id, position: 1, quantity: 1 } });
      await add('piece:' + piece.id);
    }
    const first = await add(key(a));
    await add(key(a, true));
    await add(key(b));
    const before = await readAsOf(tx => read(tx));
    await sets.updateMany({ where: { csvDashboardId, fseiban: a }, data: { version: 2 } });
    await overrides.update({ where: { id: first.id }, data: { version: 2 } });
    const counts = { sets: 0, overrides: 0, pieces: 0, keys: 0 };
    const after = await readAsOf(tx => read(tx, all, siteKey, counts));
    expect(counts).toEqual({ sets: 1, overrides: 3, pieces: 1, keys: 1 });
    expect(after.fingerprint).not.toBe(before.fingerprint);
    expect(before.rows.get(key(a))!.version).toBe(1);
    expect(after.rows.get(key(a))!.version).toBe(2);
    expect(after.rows.get(key(b))).toBe(before.rows.get(key(b)));
    expect(after.rows.get(key(a, true))).toBe(before.rows.get(key(a, true)));
    await readAsOf(tx => read(tx, [a], siteKey, counts));
    expect(counts).toEqual({ sets: 1, overrides: 3, pieces: 1, keys: 1 });
  });

  it('finds newly added rows even when another lane loses a row in the same read interval', async () => {
    const old = await add(key(b));
    await check();
    await add(key(a));
    await check();
    await overrides.delete({ where: { id: old.id } });
    await add(key(' ' + a, true));
    await check();
  });

  it('reads piece and operation overrides by exact keys for a large lane', async () => {
    const set = await sets.create({ data: logical(a) });
    const data = Array.from({ length: 60 }, (_, i) => ({ pieceSetId: set.id, position: i + 1, quantity: 1 }));
    const many = await pieces.createManyAndReturn({ data });
    await add(key(b));
    await check();
    const keys = many.flatMap(p => ['piece:' + p.id, 'pieceops:' + p.id + ':2']);
    await overrides.createMany({ data: keys.map(itemKey => ({ csvDashboardId, siteKey, itemKey })) });
    const counts = { sets: 0, overrides: 0, pieces: 0, keys: 0 };
    const after = await readAsOf(tx => read(tx, all, siteKey, counts));
    expect(counts).toEqual({ sets: 0, overrides: 120, pieces: 60, keys: 120 });
    expect(after.rows).toEqual(await readOverrides(prisma, siteKey));
    await overrides.updateMany({ where: { csvDashboardId, siteKey, itemKey: keys[0]! }, data: { version: 2 } });
    await check();
    await overrides.deleteMany({ where: { csvDashboardId, siteKey, itemKey: keys[1]! } });
    await check();
  }, 30000);

  it('sees a late commit without leaking it to an older transaction or publishing backwards', async () => {
    const set = await sets.create({ data: logical(a) });
    const row = await add(key(a));
    const before = await readAsOf(tx => read(tx));
    await readAsOf(async old => {
      await readSourceSnapshot(old);
      await prisma.$transaction(async writer => {
        await writer.productionScheduleSessakuPieceSet.update({ where: { id: set.id }, data: { version: 2 } });
        await writer.productionScheduleGrindingPlanningBoardOverride.update({ where: { id: row.id }, data: { version: 2 } });
        expect(await readAsOf(tx => read(tx))).toEqual(before);
      });
      const after = await readAsOf(tx => read(tx));
      expect(after.fingerprint).not.toBe(before.fingerprint);
      expect(after.rows.get(key(a))!.version).toBe(2);
      expect(await read(old)).toEqual(before);
      const counts = { sets: 0, overrides: 0, pieces: 0, keys: 0 };
      expect(await readAsOf(tx => read(tx, all, siteKey, counts))).toEqual(after);
      expect(counts).toEqual({ sets: 0, overrides: 0, pieces: 0, keys: 0 });
    });
  });
});
