import { randomInt, randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { BOARD_OPERATED_AT, PLANNING_BOARD_OPERATION_HEADER } from '@raspi-system/shared-types';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../../services/production-schedule/constants.js';
import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

const originalDatabaseUrl = process.env.DATABASE_URL;
const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const dedicated = Boolean(testDatabaseUrl)
  && !['/borrow_return', '/postgres', '/template1', '/'].includes(new URL(testDatabaseUrl!).pathname);
let prisma: PrismaClient;
let app: FastifyInstance;
let siteKey: string;
let fseiban: string;
let orderNumber: string;
let rowId: string;
let parentKey: string;
let pieceId: string | undefined;

vi.mock('../kiosk/shared.js', () => ({
  requireClientDevice: async (key: string) => ({ clientDevice: {
    id: key, apiKey: key, name: key, location: `${siteKey} - ${key}`, siteKey,
    haizenEdgeEnabled: true, haizenScanMode: 'grinding_arrival'
  } })
}));

async function send(intent: 'complete' | 'incomplete', id: string | null, device = 'A', time = Date.now(), status = 200) {
  const response = await app.inject({
    method: 'POST', url: '/mobile-placement/grinding-completions',
    headers: { 'x-client-key': device, ...(id ? {
      [PLANNING_BOARD_OPERATION_HEADER]: id, [BOARD_OPERATED_AT]: String(time)
    } : {}) },
    payload: { orderNumber, rowId: pieceId ? `piece:${pieceId}` : rowId, intent }
  });
  expect(response.statusCode, response.body).toBe(status);
  if (status === 200) expect(response.json()).toEqual({ success: true });
  return response.json();
}

async function completed() {
  if (pieceId) return (await prisma.productionScheduleSessakuPiece.findUniqueOrThrow({ where: { id: pieceId } })).isCompleted;
  return (await prisma.productionScheduleProgress.findUnique({ where: { csvDashboardRowId: rowId } }))?.isCompleted ?? false;
}

async function scanArrival() {
  const { applyGrindingPlanningBoardScanArrival } = await import('../../services/production-schedule/grinding-planning-board/write-scan-arrival.js');
  const result = await applyGrindingPlanningBoardScanArrival({
    clientDevice: { id: 'A', name: 'A', location: `${siteKey} - A`, siteKey }, manufacturingOrderBarcodeRaw: orderNumber
  });
  expect(result.arrival).toMatchObject({ itemKey: parentKey, isFirstProcess: true });
}

async function excludeParent() {
  await prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.update({
    where: { csvDashboardId_siteKey_itemKey: { csvDashboardId, siteKey, itemKey: parentKey } },
    data: { state: 'excluded', recordedAt: new Date() }
  });
}

async function excludeTarget() {
  const { updateGrindingPlanningBoardFirstProcessArrival } = await import('../../services/production-schedule/grinding-planning-board/write-arrival.js');
  const { resolveCurrentProjectionInTransaction } = await import('../../services/production-schedule/grinding-planning-board/write.js');
  const { getResourceCategoryPolicy } = await import('../../services/production-schedule/policies/resource-category-policy.service.js');
  const itemId = pieceId ? `piece:${pieceId}` : parentKey;
  const { byItemId } = await resolveCurrentProjectionInTransaction({
    client: prisma, siteKey, sourceRowIds: [rowId], itemIds: [itemId], policy: await getResourceCategoryPolicy({ siteKey })
  });
  await updateGrindingPlanningBoardFirstProcessArrival({
    siteKey, itemId, itemRevision: byItemId.get(itemId)!.itemRevision, state: 'excluded'
  });
  if (pieceId) expect(await prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany({
    where: { siteKey }, orderBy: { recordedAt: 'asc' }, select: { itemKey: true, state: true }
  })).toEqual([{ itemKey: parentKey, state: 'arrived' }, { itemKey: itemId, state: 'excluded' }]);
}

describe.skipIf(!dedicated)('grinding completion ledger (real Postgres)', () => {
  beforeEach(async () => {
    process.env.DATABASE_URL = testDatabaseUrl;
    ({ prisma } = await import('../../lib/prisma.js'));
    const { registerGrindingCompletionRoutes } = await import('../mobile-placement/grinding-completions.js');
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { buildGrindingPlanningBoardRowItemId } = await import('../../services/production-schedule/grinding-planning-board-projection.js');
    app = Fastify();
    registerErrorHandler(app);
    await registerGrindingCompletionRoutes(app);
    siteKey = `scan-${randomUUID()}`;
    fseiban = `GS${randomUUID().slice(0, 8)}`;
    orderNumber = String(randomInt(1_000_000_000, 10_000_000_000));
    pieceId = undefined;
    const rowData = { FSEIBAN: fseiban, FHINCD: 'PART', FSIGENCD: '581', FKOJUN: '1', ProductNo: orderNumber, FSIGENSHOYORYO: '100' };
    await prisma.csvDashboard.upsert({ where: { id: csvDashboardId },
      create: { id: csvDashboardId, name: 'scan', columnDefinitions: [], templateConfig: {} }, update: {} });
    rowId = (await prisma.csvDashboardRow.create({ data: { csvDashboardId, occurredAt: new Date(), dataHash: siteKey, rowData } })).id;
    await prisma.productionScheduleOrderSupplement.create({ data: {
      csvDashboardId, csvDashboardRowId: rowId, sourceCsvDashboardId: siteKey, productNo: orderNumber,
      resourceCd: '581', processOrder: '1', plannedQuantity: 2, plannedEndDate: new Date()
    } });
    await prisma.productionScheduleGrindingPlanningBoardState.create({ data: { csvDashboardId, siteKey, seibanOrder: [fseiban] } });
    parentKey = buildGrindingPlanningBoardRowItemId(rowData);
  });

  afterEach(async () => {
    await app.close();
    await prisma.planningBoardTargetChange.deleteMany({ where: { siteKey } });
    await prisma.productionScheduleGrindingPlanningBoardOperationLedger.deleteMany({ where: { siteKey } });
    await prisma.productionScheduleSessakuPieceAuditLog.deleteMany({ where: { siteKey } });
    await prisma.productionScheduleSessakuPieceSet.deleteMany({ where: { csvDashboardId, fseiban } });
    await prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.deleteMany({ where: { siteKey } });
    await prisma.productionScheduleGrindingPlanningBoardState.deleteMany({ where: { siteKey } });
    await prisma.csvDashboardRow.deleteMany({ where: { id: rowId } });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  });

  describe.each(['row', 'piece'])('%s', kind => {
    beforeEach(async () => {
      if (kind === 'piece') {
        pieceId = randomUUID();
        await prisma.productionScheduleSessakuPieceSet.create({ data: {
          csvDashboardId, fseiban, fhincd: 'PART', fsigencd: '581', fkojun: '1', productNo: orderNumber,
          plannedQuantity: 2, nextPosition: 3, pieces: { create: [
            { id: pieceId, position: 1, quantity: 1 }, { position: 2, quantity: 1 }
          ] }
        } });
      }
      await scanArrival();
    });

    it('completes using the scanned parent arrival alone', async () => {
      await send('complete', 'inherited');
      expect(await completed()).toBe(true);
    });

    it('rejects a delayed first undo after another terminal completed again', async () => {
      const time = Date.now() - 5000;
      await send('complete', 'first', 'B', time);
      await send('incomplete', 'cancel', 'B', time + 2000);
      await send('incomplete', 'already-open', 'A', time + 1000);
      await send('complete', 'again', 'B', time + 3000);
      expect(await send('incomplete', 'offline', 'A', time + 1000, 422)).toMatchObject({ errorCode: 'GRINDING_COMPLETION_CHANGED' });
      expect(await completed()).toBe(true);
    });

    it('replays completion and undo without reversing later edits and accepts a fresh scan', async () => {
      const time = Date.now() - 5000;
      await send('complete', 'first', 'A', time);
      expect(await completed()).toBe(true);
      await send('incomplete', 'cancel', 'B', time + 1000);
      await send('complete', 'first', 'A', time);
      expect(await completed()).toBe(false);
      await send('complete', 'fresh', 'A', time + 2000);
      expect(await completed()).toBe(true);
      await send('incomplete', 'cancel', 'B', time + 1000);
      expect(await completed()).toBe(true);
    });

    it.each(['pending', null])('rejects a withdrawn arrival after offering the candidate (id %s)', async id => {
      const next = () => app.inject({ method: 'GET', headers: { 'x-client-key': 'A' },
        url: `/mobile-placement/grinding-scan-next?orderNumber=${orderNumber}` });
      expect((await next()).json()).toMatchObject({ next: 'complete', candidates: [{ rowId: pieceId ? `piece:${pieceId}` : rowId }] });
      await excludeTarget();
      expect((await next()).json()).toMatchObject({ candidates: [] });
      await send('complete', id, 'A', Date.now(), 422);
      expect(await completed()).toBe(false);
      expect(await prisma.productionScheduleGrindingPlanningBoardOperationLedger.count({ where: { siteKey } })).toBe(0);
    });

    it('accepts an already completed target without arrival', async () => {
      await send('complete', 'first');
      await excludeParent();
      await send('complete', 'again');
      expect(await completed()).toBe(true);
    });

    it('rejects a delayed first delivery after another terminal cancelled completion', async () => {
      const time = Date.now() - 5000;
      await send('complete', 'other', 'B', time + 1000);
      await send('incomplete', 'cancel', 'B', time + 2000);
      await send('complete', 'offline', 'A', time, 422);
      expect(await completed()).toBe(false);
    });
  });

  it('preserves external completion without setting manual progress', async () => {
    await scanArrival();
    await excludeParent();
    await prisma.productionScheduleExternalCompletion.create({ data: { csvDashboardId, csvDashboardRowId: rowId, isExternallyCompleted: true } });
    await send('complete', 'external');
    await send('incomplete', 'cancel', 'A', Date.now(), 409);
    expect(await completed()).toBe(false);
  });
});
