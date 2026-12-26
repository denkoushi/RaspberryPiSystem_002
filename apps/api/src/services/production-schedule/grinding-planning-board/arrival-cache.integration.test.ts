import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import { prisma } from '../../../lib/prisma.js';
import {
  PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId,
  PRODUCTION_SCHEDULE_FKOBAINO_DASHBOARD_ID as sourceCsvDashboardId,
  PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID as mailId
} from '../constants.js';
import { createGrindingPlanningBoardPerformance } from '../grinding-planning-board-performance.js';
import * as cache from './arrival-cache.js';
import { readPlanningItemsWithArrival } from './read.js';

const dedicated = await vi.hoisted(async () => {
  const { ciWorkerDatabaseUrl } = await import('../../../test/ci-worker-database.js');
  const url = process.env.TEST_DATABASE_URL || ciWorkerDatabaseUrl();
  if (!url || ['/borrow_return', '/postgres', '/template1'].includes(new URL(url).pathname)) return false;
  process.env.DATABASE_URL = url;
  return true;
});

it.skipIf(!dedicated)('matches direct board reads after each schedule, completion, mail and purchase commit', async () => {
  const siteKey = randomUUID();
  const fseiban = 'AR' + siteKey.slice(-10);
  const page = ['A', 'B'].map(letter => ({
    itemId: randomUUID(), sourceRowId: randomUUID(), fseiban, productNo: fseiban + letter,
    fhincd: letter + fseiban, processOrder: '20'
  } as GrindingPlanningBoardItem));
  const first = page[0]!;
  const ids: string[] = [];
  let runId = '';
  const prepare = vi.spyOn(cache, 'prepareArrivalCache');
  const read = () => readPlanningItemsWithArrival(page, siteKey, createGrindingPlanningBoardPerformance('arrival-test'));
  async function check() {
    const actual = await read();
    expect(await prepare.mock.results.at(-1)!.value).toBeDefined();
    prepare.mockResolvedValueOnce(undefined);
    expect(actual).toStrictEqual(await read());
    return actual;
  }
  async function add(dashboard: string, rowData: Record<string, string>, sourceIngestRunId?: string) {
    const row = await prisma.csvDashboardRow.create({ data: {
      csvDashboardId: dashboard, dataHash: randomUUID(), occurredAt: new Date(), rowData, sourceIngestRunId
    } });
    ids.push(row.id);
    return row.id;
  }
  async function buy(item: GrindingPlanningBoardItem) {
    return prisma.purchaseOrderLookupRow.create({ data: {
      sourceCsvDashboardId, seiban: fseiban, purchaseOrderNo: item.productNo, purchasePartName: 'material',
      purchasePartCodeRaw: item.fhincd + '(A)', purchasePartCodeNormalized: item.fhincd,
      purchasePartCodeMatchKey: item.fhincd, purchaseStatus: 'R'
    } });
  }
  try {
    for (const id of [csvDashboardId, mailId]) {
      await prisma.csvDashboard.upsert({ where: { id }, update: {},
        create: { id, name: 'arrival-' + id, columnDefinitions: [], templateConfig: {} } });
    }
    expect((await check())[0]?.isFirstProcess).toBe(true);
    const csvDashboardRowId = await add(csvDashboardId, {
      FSEIBAN: fseiban, FHINCD: first.fhincd, ProductNo: first.productNo, FSIGENCD: '021', FKOJUN: '10'
    });
    expect((await check())[0]?.arrived).toBe(false);
    await prisma.productionScheduleProgress.create({ data: { csvDashboardId, csvDashboardRowId, isCompleted: true } });
    expect((await check())[0]?.arrived).toBe(true);
    await prisma.productionScheduleProgress.delete({ where: { csvDashboardRowId } });
    expect((await check())[0]?.arrived).toBe(false);
    await prisma.productionScheduleExternalCompletion.create({
      data: { csvDashboardId, csvDashboardRowId, isExternallyCompleted: true }
    });
    expect((await check())[0]?.arrived).toBe(true);
    const mail = { FSEZONO: first.productNo, FKOTEICD: '1143016000', FKOJUN: '15', FKOJUNST: 'R' };
    const id = await add(mailId, mail);
    expect((await check())[0]).toMatchObject({ arrived: false, lslhSurface: true });
    await prisma.csvDashboardRow.update({ where: { id }, data: { rowData: { ...mail, FKOJUNST: 'C' } } });
    expect((await check())[0]?.arrived).toBe(true);
    await prisma.productionScheduleExternalCompletion.delete({ where: { csvDashboardRowId } });
    expect((await check())[0]?.arrived).toBe(false);
    // Mail rows of a running import count only once the import itself completes.
    const run = await prisma.csvDashboardIngestRun.create({ data: { csvDashboardId: mailId, status: 'PROCESSING' } });
    runId = run.id;
    await add(mailId, { FSEZONO: first.productNo, FKOTEICD: '587', FKOJUN: '10', FKOJUNST: 'C', FUPDTEDT: '12/25/2026 10:00:00' }, run.id);
    expect((await check())[0]?.arrived).toBe(false);
    await prisma.csvDashboardIngestRun.update({ where: { id: run.id }, data: { status: 'COMPLETED', completedAt: new Date() } });
    expect((await check())[0]?.arrived).toBe(true);
    const purchase = await buy(first);
    expect((await check()).map(i => i.materialArrivalStatus)).toEqual(['ordered', undefined]);
    await buy(page[1]!);
    expect((await check()).map(i => i.materialArrivalStatus)).toEqual(['ordered', 'ordered']);
    await prisma.purchaseOrderLookupRow.update({ where: { id: purchase.id }, data: { purchaseStatus: 'C' } });
    expect((await check()).map(i => i.materialArrivalStatus)).toEqual(['received', 'ordered']);
  } finally {
    prepare.mockRestore();
    await prisma.purchaseOrderLookupRow.deleteMany({ where: { sourceCsvDashboardId, seiban: fseiban } });
    await prisma.csvDashboardRow.deleteMany({ where: { id: { in: ids } } });
    await prisma.csvDashboardIngestRun.deleteMany({ where: { id: runId } });
  }
});
