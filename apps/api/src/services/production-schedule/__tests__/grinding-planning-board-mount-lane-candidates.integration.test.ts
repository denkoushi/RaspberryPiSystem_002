import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';

import { createPrismaClient } from '../../../lib/prisma-client.js';
import { ciWorkerDatabaseUrl } from '../../../test/ci-worker-database.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { buildGrindingPlanningBoardRowItemIdFromKey } from '../grinding-planning-board-projection.js';
import { alignPlanningBoardMountTiming } from '../grinding-planning-board/mount-auto-completion.js';
import { readLaneCandidateKeys } from '../grinding-planning-board/source.js';

// As in the lane version suite, use an explicitly dedicated DB or an isolated CI worker DB.
const testDatabaseUrl = (() => {
  const explicitUrl = process.env.TEST_DATABASE_URL?.trim();
  const url = explicitUrl || process.env.DATABASE_URL;
  if (!url) return undefined;
  try {
    const { pathname } = new URL(url);
    if (explicitUrl && !['/', '/borrow_return', '/postgres', '/template0', '/template1'].includes(pathname)) return url;
    if (url === ciWorkerDatabaseUrl()) return url;
  } catch {
    return undefined;
  }
})();
const db = testDatabaseUrl ? createPrismaClient(testDatabaseUrl) : undefined;
const describeDatabase = db ? describe : describe.skip;
const rollback = new Error('rollback');

const rowId = (fseiban: string, resourceCd: string) =>
  buildGrindingPlanningBoardRowItemIdFromKey(JSON.stringify([fseiban, 'PART', resourceCd, '10', '1']));
const keyText = (key: object) => JSON.stringify(Object.entries(key).sort(([a], [b]) => a.localeCompare(b)));

describeDatabase('mount auto-completion lane candidates (PostgreSQL)', () => {
  afterAll(async () => { await db?.$disconnect(); });

  it('reads every mounted machine in one call with the same keys as machine by machine', async () => {
    try {
      await db!.$transaction(async (tx) => {
        await tx.csvDashboard.upsert({
          where: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID }, update: {},
          create: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID, name: 'Production schedule', columnDefinitions: [], templateConfig: {} }
        });
        const override = (siteKey: string, itemKey: string, overrideResourceCd: string) =>
          ({ csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, itemKey, overrideResourceCd });
        await tx.productionScheduleGrindingPlanningBoardOverride.createMany({ data: [
          override('site', rowId('S1', 'X'), ' m1 '),
          override('site', rowId('S2', 'X'), 'M1'),
          override('site', rowId('S3', 'Y'), 'm2'),
          // A piece missing from the piece sets is a stale reference on either path.
          override('site', 'piece:00000000-0000-4000-8000-000000000000', 'M2'),
          override('site', rowId('S4', 'Z'), 'M3'),
          override('other', rowId('S5', 'X'), 'M1')
        ] });
        const together = await readLaneCandidateKeys(tx, 'site', ['M1', 'M2'], []);
        const machineByMachine = [
          ...await readLaneCandidateKeys(tx, 'site', ['M1'], []),
          ...await readLaneCandidateKeys(tx, 'site', ['M2'], [])
        ];
        expect(together.map(keyText).sort()).toEqual(machineByMachine.map(keyText).sort());
        expect(together.map(({ fseiban }) => fseiban).sort()).toEqual(['S1', 'S2', 'S3']);
        throw rollback;
      });
    } catch (error) {
      if (error !== rollback) throw error;
    }
  });

  it('starts a moved mount only at the counting head as ranks and special due change', async () => {
    try {
      await db!.$transaction(async (tx) => {
        const csvDashboardId = PRODUCTION_SCHEDULE_DASHBOARD_ID;
        const siteKey = randomUUID();
        const board = { csvDashboardId, siteKey };
        const resourceCd = '700';
        const seibanOrder = ['entered', 'split', 'moved', 'ordinary'].map(name => `${siteKey.slice(0, 8)}-${name}`);
        const [entered, split, moved, ordinary] = seibanOrder;
        await tx.csvDashboard.upsert({
          where: { id: csvDashboardId }, update: {},
          create: { id: csvDashboardId, name: 'Production schedule', columnDefinitions: [], templateConfig: {} }
        });
        await tx.productionScheduleGrindingPlanningBoardState.create({
          data: { ...board, seibanOrder, uncheckedFseibans: [], alternatePartKeys: [] }
        });
        const now = new Date();
        await tx.csvDashboardRow.createMany({ data: seibanOrder.map(fseiban => ({
          csvDashboardId, dataHash: fseiban, occurredAt: now,
          rowData: { FSEIBAN: fseiban, FHINCD: 'PART', FSIGENCD: fseiban === moved ? '701' : resourceCd,
            FKOJUN: '10', ProductNo: '1', FSIGENSHOYORYO: '30' }
        })) });
        await tx.productionScheduleRowSeen.createMany({
          data: seibanOrder.map(dataHash => ({ dataHash, lastSeenAt: now })), skipDuplicates: true
        });
        const { id: sourceRowId } = await tx.csvDashboardRow.findFirstOrThrow({ where: { csvDashboardId, dataHash: moved! } });
        const { pieces } = await tx.productionScheduleSessakuPieceSet.create({
          data: { csvDashboardId, fseiban: split!, fhincd: 'PART', fsigencd: resourceCd, fkojun: '10', productNo: '1',
            pieces: { create: [{ position: 1, quantity: 1 }, { position: 2, quantity: 1 }] } },
          include: { pieces: true }
        });
        const itemKey = rowId(moved!, '701');
        const enteredKey = rowId(entered!, resourceCd);
        const overrides = tx.productionScheduleGrindingPlanningBoardOverride;
        await overrides.createMany({ data: [
          { ...board, itemKey: enteredKey, entered: true, alternateRank: 2 },
          { ...board, itemKey: rowId(split!, resourceCd), entered: true, alternateRank: 1 },
          { ...board, itemKey, overrideResourceCd: resourceCd, entered: true, alternateRank: 4 },
          { ...board, itemKey: rowId(ordinary!, resourceCd), alternateRank: 1 }
        ] });
        const test = await tx.productionScheduleGrindingPlanningBoardTestBar.create({
          data: { ...board, resourceCd, sequence: 1, minutes: 10, alternateRank: 6 }
        });
        const mounts = tx.productionScheduleGrindingPlanningBoardMount;
        const where = { sourceRowId_itemKey: { sourceRowId, itemKey } };
        await mounts.create({ data: { sourceRowId, itemKey, siteKey, resourceCd, mountedAt: now } });
        const checkStart = async (starts: boolean) => {
          // Alignment only starts clocks, so give each ordering a fresh clock.
          await mounts.update({ where, data: { countingStartedAt: null } });
          expect(await alignPlanningBoardMountTiming(siteKey, tx)).toBe(starts);
          expect((await mounts.findUniqueOrThrow({ where })).countingStartedAt).toEqual(starts ? expect.any(Date) : null);
        };
        await checkStart(false); // entered row
        // Another terminal swaps the entered mark after the candidates were read: the old head still holds the mount back.
        const swapped = new Proxy(tx, { get: (target, name) => name === 'productionScheduleSessakuPieceSet' ? new Proxy(target[name], {
          get: (table, method) => method !== 'findMany' ? Reflect.get(table, method) : async (...args: Parameters<typeof table.findMany>) => {
            await overrides.updateMany({ where: { ...board, itemKey: enteredKey }, data: { entered: false } });
            await overrides.updateMany({ where: { ...board, itemKey: rowId(ordinary!, resourceCd) }, data: { entered: true } });
            return table.findMany(...args);
          } }) : Reflect.get(target, name) });
        await mounts.update({ where, data: { countingStartedAt: null } });
        expect(await alignPlanningBoardMountTiming(siteKey, swapped)).toBe(false);
        await overrides.updateMany({ where: { ...board, itemKey: enteredKey }, data: { entered: true } });
        await overrides.updateMany({ where: { ...board, itemKey: rowId(ordinary!, resourceCd) }, data: { entered: false } });
        await overrides.updateMany({ where: { ...board, itemKey: enteredKey }, data: { alternateRank: 5 } });
        await checkStart(true);
        await tx.productionScheduleGrindingPlanningBoardTestBar.update({ where: { id: test.id }, data: { alternateRank: 3 } });
        await checkStart(false); // test bar
        await overrides.updateMany({ where: { ...board, itemKey }, data: { alternateRank: 2 } });
        await checkStart(true); // the pieces inherit rank 1 but not their parent's entered flag
        const pieceKey = `piece:${pieces[0]!.id}`;
        await overrides.create({ data: { ...board, itemKey: pieceKey, entered: true, alternateRank: 1 } });
        await checkStart(false);
        await overrides.updateMany({ where: { ...board, itemKey: { in: [enteredKey, pieceKey, itemKey] } },
          data: { entered: false } });
        await overrides.updateMany({ where: { ...board, itemKey }, data: { alternateRank: null } });
        await checkStart(false); // unranked, behind the test bar
        await overrides.updateMany({ where: { ...board, itemKey },
          data: { specialDueKind: 'today', specialDueExpiresAt: new Date(now.getTime() + 86_400_000) } });
        await checkStart(true);
        throw rollback;
      }, { timeout: 30_000 });
    } catch (error) {
      if (error !== rollback) throw error;
    }
  });
});
