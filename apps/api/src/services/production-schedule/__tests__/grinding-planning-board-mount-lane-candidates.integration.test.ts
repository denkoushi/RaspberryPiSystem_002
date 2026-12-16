import { afterAll, describe, expect, it } from 'vitest';

import { createPrismaClient } from '../../../lib/prisma-client.js';
import { ciWorkerDatabaseUrl } from '../../../test/ci-worker-database.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { buildGrindingPlanningBoardRowItemIdFromKey } from '../grinding-planning-board-projection.js';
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
});
