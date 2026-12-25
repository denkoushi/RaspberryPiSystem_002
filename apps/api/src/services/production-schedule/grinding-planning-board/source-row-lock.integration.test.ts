import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../constants.js';
import { upsertProductionScheduleNote, upsertProductionScheduleProcessingType } from '../production-schedule-command.service.js';
import { lockPlanningSourceRows } from './source-row-lock.js';

const dedicated = await vi.hoisted(async () => {
  const { ciWorkerDatabaseUrl } = await import('../../../test/ci-worker-database.js');
  const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
  if (!url || ['/', '/borrow_return', '/postgres', '/template0', '/template1'].includes(new URL(url).pathname)) return false;
  vi.stubEnv('DATABASE_URL', url);
  return true;
});

describe.skipIf(!dedicated)('planning source row locks', () => {
  const ids = Array.from({ length: 64 }, () => randomUUID()).sort();
  beforeAll(async () => {
    await prisma.csvDashboard.upsert({ where: { id: csvDashboardId }, update: {}, create: {
      id: csvDashboardId, name: randomUUID(), columnDefinitions: [], templateType: 'TABLE',
      templateConfig: {}, ingestMode: 'DEDUP', dedupKeyColumns: ['FSEIBAN'], enabled: true
    } });
    await prisma.csvDashboardRow.createMany({ data: ids.map(id => ({
      id, csvDashboardId, rowData: { FSEIBAN: id }, occurredAt: new Date(), dataHash: randomUUID()
    })) });
  });
  afterAll(async () => {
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

  it.each(['note', 'processingType'])('blocks %s until the batch commits', async field => {
    const rowId = ids.at(-1)!;
    const params = { rowId, locationKey: 'site' };
    let pending: Promise<unknown> | undefined;
    try {
      await prisma.$transaction(async tx => {
        await lockPlanningSourceRows(tx, ids);
        pending = field === 'note' ? upsertProductionScheduleNote({ ...params, note: 'saved' })
          : upsertProductionScheduleProcessingType({ ...params, processingType: '' });
        await Promise.race([
          pending.then(() => { throw new Error('write finished before unlock'); }),
          vi.waitFor(async () => {
            expect(await tx.$queryRaw`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE NOT granted
              AND pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS waiting`).toEqual([{ waiting: true }]);
          }, { timeout: 3000 })
        ]);
      });
    } finally {
      await pending;
    }
    await expect(pending).resolves.toMatchObject({ success: true });
  });
});
