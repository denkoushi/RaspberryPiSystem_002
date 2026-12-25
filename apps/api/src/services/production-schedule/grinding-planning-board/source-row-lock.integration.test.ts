import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../constants.js';
import { autoRankProductionScheduleOrder } from '../production-schedule-auto-rank.service.js';
import { upsertProductionScheduleDueDate, upsertProductionScheduleNote, upsertProductionScheduleOrder, upsertProductionScheduleProcessingType } from '../production-schedule-command.service.js';
import { lockArrivalSources } from './arrival-locks.js';
import { lockPlanningSourceRows } from './source-row-lock.js';
import { ensurePlanningBoardState } from './state.js';

const dedicated = await vi.hoisted(async () => {
  const { ciWorkerDatabaseUrl } = await import('../../../test/ci-worker-database.js');
  const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
  if (!url || ['/', '/borrow_return', '/postgres', '/template0', '/template1'].includes(new URL(url).pathname)) return false;
  vi.stubEnv('DATABASE_URL', url);
  return true;
});

describe.skipIf(!dedicated)('planning source row locks', () => {
  const ids = Array.from({ length: 64 }, () => randomUUID()).sort();
  const locationKey = randomUUID(), resourceCd = 'T01';
  beforeAll(async () => {
    await prisma.csvDashboard.upsert({ where: { id: csvDashboardId }, update: {}, create: {
      id: csvDashboardId, name: randomUUID(), columnDefinitions: [], templateType: 'TABLE',
      templateConfig: {}, ingestMode: 'DEDUP', dedupKeyColumns: ['FSEIBAN'], enabled: true
    } });
    await prisma.csvDashboardRow.createMany({ data: ids.map(id => ({
      id, csvDashboardId, rowData: { FSEIBAN: 'ROW-LOCK-TEST', FSIGENCD: resourceCd }, occurredAt: new Date(), dataHash: randomUUID()
    })) });
  });
  afterAll(async () => {
    await prisma.productionScheduleGrindingPlanningBoardState.deleteMany({ where: { csvDashboardId, siteKey: locationKey } });
    await prisma.dueManagementOutcomeEvent.deleteMany({ where: { csvDashboardRowId: { in: ids } } });
    await prisma.productionScheduleDueDateAuditLog.deleteMany({ where: { csvDashboardRowId: { in: ids } } });
    await prisma.csvDashboardRow.deleteMany({ where: { id: { in: ids } } });
    vi.unstubAllEnvs();
  });

  it('locks in UUID order without advisory locks', async () => {
    await prisma.$transaction(async tx => {
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "CsvDashboardRow"
        WHERE "id" = ANY(${ids}::text[]) ORDER BY "id"`;
      expect(rows.map(row => row.id)).toEqual(ids);
      for (const size of [1, ids.length]) {
        await lockPlanningSourceRows(tx, ids.slice(0, size));
        expect(await tx.$queryRaw`SELECT count(*)::int AS n FROM pg_locks
          WHERE pid = pg_backend_pid() AND locktype = 'advisory' AND granted`).toEqual([{ n: 0 }]);
      }
    });
  });

  it('makes an arrival wait for the rows only when none of them has pieces', async () => {
    await ensurePlanningBoardState(locationKey);
    const lockArrival = (pieceKeys: Parameters<typeof lockArrivalSources>[2]) => prisma.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '500ms'`;
      await lockArrivalSources(tx, locationKey, pieceKeys, ids);
    });
    await prisma.$transaction(async tx => {
      await lockPlanningSourceRows(tx, ids);
      await expect(lockArrival([])).rejects.toThrow('lock timeout');
      await lockArrival([{ fseiban: 'ROW-LOCK-TEST', fhincd: 'H', fsigencd: resourceCd, fkojun: '10', productNo: '' }]);
    });
    await lockArrival([]);
  });

  // Imports and lane writes hold these locks for up to minutes; the saves below touch none of what they write.
  it.each([
    ['note', (rowId: string) => upsertProductionScheduleNote({ rowId, locationKey, note: 'saved' })],
    ['processing type', (rowId: string) => upsertProductionScheduleProcessingType({ rowId, locationKey, processingType: '' })],
    ['due date', (rowId: string) => upsertProductionScheduleDueDate({ rowId, locationKey, dueDateText: '2026-12-26' })],
    ['order', (rowId: string) => upsertProductionScheduleOrder({ rowId, locationKey, resourceCd, orderNumber: 1 })],
    ['order removal', (rowId: string) => upsertProductionScheduleOrder({ rowId, locationKey, resourceCd, orderNumber: null })],
    ['auto rank', (rowId: string) => autoRankProductionScheduleOrder({ locationKey, resourceCd, assignments: [{ rowId, orderNumber: 2 }] })]
  ])('saves %s while an import is writing the same rows', async (name, save) => {
    await prisma.$transaction(async tx => {
      await lockPlanningSourceRows(tx, ids);
      await tx.csvDashboardRow.updateMany({ where: { id: { in: ids } }, data: { rowData: { FSEIBAN: 'ROW-LOCK-TEST', FSIGENCD: resourceCd, imported: name } } });
      const saved = save(ids.at(-1)!);
      await Promise.race([saved, new Promise((_, reject) => setTimeout(() => reject(new Error('save waited for the rows')), 3000))]);
      await saved;
    });
  });
});
