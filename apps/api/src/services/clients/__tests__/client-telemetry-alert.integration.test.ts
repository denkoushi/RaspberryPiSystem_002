import { randomUUID } from 'node:crypto';
import { afterAll, expect, it, vi } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import { storeClientLogs } from '../client-telemetry.service.js';

vi.mock('../kiosk-deploy-window.js', () => ({ deployWindowEndedAt: async () => null }));

const app = await vi.hoisted(async () => {
  const { ciWorkerDatabaseUrl } = await import('../../../test/ci-worker-database.js');
  const database = ciWorkerDatabaseUrl() || process.env.TEST_DATABASE_URL?.trim();
  if (!database) return null;
  const url = new URL(database);
  if (['/', '/borrow_return', '/postgres', '/template0', '/template1'].includes(url.pathname)) return null;
  const name = 'telemetry-' + (await import('node:crypto')).randomUUID();
  url.searchParams.set('application_name', name);
  url.searchParams.set('connection_limit', '3');
  vi.stubEnv('DATABASE_URL', url.toString());
  return name;
});

afterAll(() => { vi.unstubAllEnvs(); });

it.skipIf(!app).each([
  { category: 'storage_health', signal: 'root_filesystem_read_only' },
  { category: 'kiosk_ui_error', kind: 'render_crash' }
])('queues one Slack delivery for simultaneous $category reports', async context => {
  const clientId = randomUUID();
  const clientKey = randomUUID();
  const deliverNotice = vi.fn();
  const report = () => storeClientLogs({
    clientKey, clientId, requestId: randomUUID(), deliverNotice,
    logs: [{ level: 'ERROR', message: 'test', context }]
  });
  const where = { source: { path: ['clientId'], equals: clientId } };
  const pending: ReturnType<typeof report>[] = [];
  await prisma.clientDevice.create({ data: { name: clientId, apiKey: clientKey, statusClientId: clientId } });
  try {
    await prisma.$transaction(async tx => {
      // Before the fix both inserts wait here. With the fix one insert waits and the other request waits for its advisory lock.
      await tx.$executeRaw`LOCK TABLE "Alert" IN SHARE MODE`;
      pending.push(report(), report());
      await vi.waitFor(async () => {
        await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`;
        const [row] = await tx.$queryRaw<{ waiting: number }[]>`
          SELECT count(DISTINCT pid)::int AS waiting FROM pg_locks
          WHERE NOT granted AND pid IN (SELECT pid FROM pg_stat_activity WHERE application_name = ${app})
            AND (locktype = 'advisory' OR relation = '"Alert"'::regclass)`;
        expect(row.waiting).toBe(2);
      }, { timeout: 3000 });
    });
    await Promise.all(pending);
    expect(deliverNotice).toHaveBeenCalledTimes(2);
    expect(await prisma.alert.findMany({ where, include: { deliveries: true } })).toMatchObject([
      { deliveries: [{ channel: 'SLACK', status: 'PENDING' }] }
    ]);
  } finally {
    await Promise.allSettled(pending);
    await prisma.alert.deleteMany({ where });
    await prisma.clientLog.deleteMany({ where: { clientId } });
    await prisma.clientDevice.delete({ where: { apiKey: clientKey } });
  }
});
