import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID } from '../constants.js';
import { ProductionScheduleCustomerScawSyncService } from '../customer-scaw-sync.service.js';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';

async function cleanup(): Promise<void> {
  await prisma.productionScheduleFseibanCustomerScaw.deleteMany({
    where: { sourceCsvDashboardId: PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID },
  });
  await prisma.csvDashboardIngestRun.deleteMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID },
  });
  await prisma.csvDashboard.deleteMany({ where: { id: PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID } });
}

describe('ProductionScheduleCustomerScawSyncService', () => {
  const service = new ProductionScheduleCustomerScawSyncService();

  beforeEach(async () => {
    await cleanup();
    await prisma.csvDashboard.create({
      data: {
        id: PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID,
        name: 'ProductionSchedule_CustomerScaw_Test',
        ingestMode: 'APPEND',
        columnDefinitions: [],
        templateType: 'TABLE',
        templateConfig: { rowsPerPage: 10, fontSize: 14, displayColumns: [] },
      },
    });
  });

  afterAll(cleanup);

  it('見出しだけの CSV(追加 0 行)の取り込みでは、お客様名の対応表を消さずに残す', async () => {
    const ingestRun = await prisma.csvDashboardIngestRun.create({
      data: {
        csvDashboardId: PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID,
        status: 'COMPLETED',
        rowsProcessed: 0,
        rowsAdded: 0,
        rowsSkipped: 0,
        startedAt: new Date('2026-04-18T04:00:00.000Z'),
        completedAt: new Date('2026-04-18T04:00:10.000Z'),
      },
    });
    await prisma.productionScheduleFseibanCustomerScaw.create({
      data: {
        sourceCsvDashboardId: PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID,
        fseiban: 'KEEP',
        customerName: '残すお客様',
      },
    });

    const result = await service.syncFromCustomerScawDashboard({ ingestRunId: ingestRun.id });

    expect(result).toMatchObject({ upserted: 0, pruned: 0 });
    const rows = await prisma.productionScheduleFseibanCustomerScaw.findMany({
      where: { sourceCsvDashboardId: PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID },
    });
    expect(rows.map((row) => ({ fseiban: row.fseiban, customerName: row.customerName }))).toEqual([
      { fseiban: 'KEEP', customerName: '残すお客様' },
    ]);
  });
});
