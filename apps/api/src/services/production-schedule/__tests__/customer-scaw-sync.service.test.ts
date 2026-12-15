import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID, PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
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

const prodRowIds: string[] = [];
let createdProdDashboard = false;

async function seedProductionRow(fseiban: string, fhinmei: string): Promise<void> {
  const id = randomUUID();
  await prisma.csvDashboardRow.create({
    data: {
      id,
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
      occurredAt: new Date('2026-12-01T00:00:00Z'),
      dataHash: id,
      rowData: { ProductNo: id, FSEIBAN: fseiban, FHINCD: 'MH01', FHINMEI: fhinmei, FSIGENCD: 'MC01', FKOJUN: '10' },
    },
  });
  prodRowIds.push(id);
}

/** CSV(FANKENMEI と Customer)を1回分取り込んだ形にして同期する。 */
async function syncCsv(hour: number, rows: Array<{ fankenmei: string; customer: string }>) {
  const startedAt = new Date(Date.UTC(2026, 11, 1, hour, 0, 0));
  const completedAt = new Date(Date.UTC(2026, 11, 1, hour, 0, 10));
  const ingestRun = await prisma.csvDashboardIngestRun.create({
    data: {
      csvDashboardId: PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID,
      status: 'COMPLETED',
      rowsProcessed: rows.length,
      rowsAdded: rows.length,
      rowsSkipped: 0,
      startedAt,
      completedAt,
    },
  });
  for (const [i, row] of rows.entries()) {
    const id = randomUUID();
    await prisma.csvDashboardRow.create({
      data: {
        id,
        csvDashboardId: PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID,
        occurredAt: startedAt,
        dataHash: id,
        createdAt: new Date(startedAt.getTime() + (i + 1) * 100),
        rowData: { FANKENMEI: row.fankenmei, Customer: row.customer },
      },
    });
  }
  return service.syncFromCustomerScawDashboard({ ingestRunId: ingestRun.id });
}

async function readScawRows() {
  const rows = await prisma.productionScheduleFseibanCustomerScaw.findMany({
    where: { sourceCsvDashboardId: PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID },
    orderBy: { fseiban: 'asc' },
  });
  return rows;
}

const service = new ProductionScheduleCustomerScawSyncService();

describe('ProductionScheduleCustomerScawSyncService', () => {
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

  afterAll(async () => {
    await cleanup();
    await prisma.csvDashboardRow.deleteMany({ where: { id: { in: prodRowIds } } });
    if (createdProdDashboard) {
      await prisma.csvDashboard.delete({ where: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID } });
    }
  });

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

  describe('取り込みごとに足していく', () => {
    beforeEach(async () => {
      await prisma.csvDashboardRow.deleteMany({ where: { id: { in: prodRowIds } } });
      prodRowIds.length = 0;
      if (!(await prisma.csvDashboard.findUnique({ where: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID } }))) {
        await prisma.csvDashboard.create({
          data: {
            id: PRODUCTION_SCHEDULE_DASHBOARD_ID,
            name: 'ProductionSchedule_Test',
            ingestMode: 'APPEND',
            columnDefinitions: [],
            templateType: 'TABLE',
            templateConfig: { rowsPerPage: 10, fontSize: 14, displayColumns: [] },
          },
        });
        createdProdDashboard = true;
      }
      await seedProductionRow('SCAW-A', 'ALPHA UNIT');
      await seedProductionRow('SCAW-B', 'BETA UNIT');
    });

    it('1回目に入った製番は、2回目の CSV に無くても残る', async () => {
      await syncCsv(1, [
        { fankenmei: 'ALPHA UNIT', customer: '甲社' },
        { fankenmei: 'BETA UNIT', customer: '乙社' },
      ]);
      const result = await syncCsv(2, [{ fankenmei: 'BETA UNIT', customer: '乙社' }]);

      expect(result).toMatchObject({ upserted: 0, pruned: 0 });
      expect((await readScawRows()).map((r) => [r.fseiban, r.customerName])).toEqual([
        ['SCAW-A', '甲社'],
        ['SCAW-B', '乙社'],
      ]);
    });

    it('同じ製番・同じ客先名を2回取り込んでも行は1つで updatedAt は変わらない', async () => {
      await syncCsv(1, [{ fankenmei: 'ALPHA UNIT', customer: '甲社' }]);
      const [first] = await readScawRows();
      await syncCsv(2, [{ fankenmei: 'ALPHA UNIT', customer: '甲社' }]);
      const rows = await readScawRows();

      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).toBe(first?.id);
      expect(rows[0]?.updatedAt.getTime()).toBe(first?.updatedAt.getTime());
    });

    it('同じ製番が既にあれば、客先名が違っても新しい CSV の値は捨てて先の値を残す', async () => {
      await syncCsv(1, [{ fankenmei: 'ALPHA UNIT', customer: '甲社' }]);
      const result = await syncCsv(2, [{ fankenmei: 'ALPHA UNIT', customer: '丙社' }]);

      expect(result).toMatchObject({ upserted: 0, pruned: 0 });
      expect((await readScawRows()).map((r) => [r.fseiban, r.customerName])).toEqual([['SCAW-A', '甲社']]);
    });

    it('既にある製番を残したまま、次の CSV の新しい製番を足す', async () => {
      await syncCsv(1, [{ fankenmei: 'ALPHA UNIT', customer: '甲社' }]);
      const result = await syncCsv(2, [{ fankenmei: 'BETA UNIT', customer: '乙社' }]);

      expect(result).toMatchObject({ upserted: 1, pruned: 0 });
      expect((await readScawRows()).map((r) => [r.fseiban, r.customerName])).toEqual([
        ['SCAW-A', '甲社'],
        ['SCAW-B', '乙社'],
      ]);
    });

    it('CSV に行があっても一致する製番が無い回は、対応表を残す', async () => {
      await syncCsv(1, [{ fankenmei: 'ALPHA UNIT', customer: '甲社' }]);
      const result = await syncCsv(2, [{ fankenmei: 'NO MATCH UNIT', customer: '丁社' }]);

      expect(result).toMatchObject({ matchedFseibans: 0, upserted: 0, pruned: 0 });
      expect((await readScawRows()).map((r) => [r.fseiban, r.customerName])).toEqual([['SCAW-A', '甲社']]);
    });
  });
});
