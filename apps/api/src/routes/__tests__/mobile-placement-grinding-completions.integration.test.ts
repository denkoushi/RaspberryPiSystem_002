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

async function currentItem() {
  const { resolveCurrentProjectionInTransaction } = await import('../../services/production-schedule/grinding-planning-board/write.js');
  const { getResourceCategoryPolicy } = await import('../../services/production-schedule/policies/resource-category-policy.service.js');
  const itemId = pieceId ? `piece:${pieceId}` : parentKey;
  const { byItemId } = await resolveCurrentProjectionInTransaction({
    client: prisma, siteKey, sourceRowIds: [rowId], itemIds: [itemId], policy: await getResourceCategoryPolicy({ siteKey })
  });
  return byItemId.get(itemId)!;
}

async function excludeTarget() {
  const { itemId, itemRevision } = await currentItem();
  const { updateGrindingPlanningBoardFirstProcessArrival } = await import('../../services/production-schedule/grinding-planning-board/write-arrival.js');
  await updateGrindingPlanningBoardFirstProcessArrival({ siteKey, itemId, itemRevision, state: 'excluded' });
  if (pieceId) expect(await prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany({
    where: { siteKey }, orderBy: { recordedAt: 'asc' }, select: { itemKey: true, state: true }
  })).toEqual([{ itemKey: parentKey, state: 'arrived' }, { itemKey: itemId, state: 'excluded' }]);
}

async function boardItem() {
  const { readPlanningItemsWithArrival } = await import('../../services/production-schedule/grinding-planning-board/read.js');
  const { createGrindingPlanningBoardPerformance } = await import('../../services/production-schedule/grinding-planning-board-performance.js');
  const [item] = await readPlanningItemsWithArrival([await currentItem()], siteKey, createGrindingPlanningBoardPerformance('grinding-planning-board'));
  return item!;
}

async function saveFirstProcess(state: 'excluded' | 'arrived', time?: number, expectedFirstProcessState: 'excluded' | 'arrived' | null = null,
  operationId?: string) {
  const { withBoardActor } = await import('../../services/production-schedule/grinding-planning-board/target-changes.js');
  const { updateGrindingPlanningBoardFirstProcessArrival } = await import('../../services/production-schedule/grinding-planning-board/write-arrival.js');
  const { itemId, itemRevision } = await currentItem();
  const headers = time === undefined ? {} : { [BOARD_OPERATED_AT]: String(time) };
  return withBoardActor({ headers }, siteKey, 'first-process-arrival', () =>
    updateGrindingPlanningBoardFirstProcessArrival({ siteKey, itemId, itemRevision, state, expectedFirstProcessState },
      operationId ? { siteKey, clientDeviceId: siteKey, operationId, operationType: 'first-process-arrival', routePath: 'test',
        expected: {}, requestHash: operationId, replayed: false, responseStatus: 200 } : undefined));
}

async function verifyAt(time: number) {
  await prisma.clientDevice.create({ data: { id: siteKey, name: siteKey, apiKey: siteKey } });
  await prisma.mobileSlipVerifyRecord.create({ data: {
    clientDeviceId: siteKey, clientVerifyId: randomUUID(), verifiedAt: new Date(time), outcome: 'match',
    transferOrderBarcodeRaw: orderNumber, actualOrderBarcodeRaw: orderNumber, actualFseibanRaw: fseiban
  } });
}

async function splitIntoPieces() {
  pieceId = randomUUID();
  await prisma.productionScheduleSessakuPieceSet.create({ data: {
    csvDashboardId, fseiban, fhincd: 'PART', fsigencd: '581', fkojun: '1', productNo: orderNumber,
    plannedQuantity: 2, nextPosition: 3, pieces: { create: [
      { id: pieceId, position: 1, quantity: 1 }, { position: 2, quantity: 1 }
    ] }
  } });
}

async function scanner(name: string) {
  const id = `${siteKey}-${name}`;
  await prisma.clientDevice.upsert({ where: { id }, create: { id, name: id, apiKey: id }, update: {} });
  return id;
}

async function delayedScan(clientDeviceId: string, scannedAt: number, clientRecordId: string = randomUUID()) {
  const { applyGrindingPlanningBoardScanArrival } = await import('../../services/production-schedule/grinding-planning-board/write-scan-arrival.js');
  return applyGrindingPlanningBoardScanArrival({
    clientDevice: { id: clientDeviceId, name: 'A', location: `${siteKey} - A`, siteKey }, manufacturingOrderBarcodeRaw: orderNumber,
    edgeRecord: { clientDeviceId, clientRecordId, scannedAt: new Date(scannedAt).toISOString() }
  });
}

async function saveArrival(recorded: boolean, time: number) {
  const { withBoardActor } = await import('../../services/production-schedule/grinding-planning-board/target-changes.js');
  const { updateGrindingPlanningBoardArrival } = await import('../../services/production-schedule/grinding-planning-board/write-arrival.js');
  const { itemId, itemRevision } = await currentItem();
  await withBoardActor({ headers: { [BOARD_OPERATED_AT]: String(time) } }, siteKey, 'arrival', () =>
    updateGrindingPlanningBoardArrival({ siteKey, itemId, itemRevision, recorded }));
}

const changedAfterScan = { resolutionStatus: 'UNRESOLVED', arrival: { reason: 'ARRIVAL_CHANGED_AFTER_SCAN' } };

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
    await prisma.orderPlacementBranchState.deleteMany({ where: { manufacturingOrderBarcodeRaw: orderNumber, shelfCodeRaw: siteKey } });
    await prisma.orderPlacementEvent.deleteMany({ where: { clientDeviceId: siteKey } });
    await prisma.mobileSlipVerifyRecord.deleteMany({ where: { clientDeviceId: siteKey } });
    await prisma.haizenScanEvent.deleteMany({ where: { clientDeviceId: { startsWith: `${siteKey}-` } } });
    await prisma.clientDevice.deleteMany({ where: { id: { startsWith: `${siteKey}-` } } });
    await prisma.productionScheduleGrindingPlanningBoardArrival.deleteMany({ where: { siteKey } });
    await prisma.clientDevice.deleteMany({ where: { id: siteKey } });
    await prisma.planningBoardTargetChange.deleteMany({ where: { siteKey } });
    await prisma.productionScheduleGrindingPlanningBoardOperationLedger.deleteMany({ where: { siteKey } });
    await prisma.productionScheduleSessakuPieceAuditLog.deleteMany({ where: { siteKey } });
    await prisma.productionScheduleSessakuPieceSet.deleteMany({ where: { csvDashboardId, fseiban } });
    await prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.deleteMany({ where: { siteKey } });
    await prisma.productionScheduleGrindingPlanningBoardState.deleteMany({ where: { siteKey } });
    await prisma.csvDashboardRow.deleteMany({ where: { dataHash: { startsWith: siteKey } } });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  });

  it.each([-1000, 1000])('G4 compares placement time (%i ms from exclusion) and keeps shelf time', async offset => {
    const time = Date.now() - 5000;
    await saveFirstProcess('excluded', time);
    await prisma.clientDevice.create({ data: { id: siteKey, name: siteKey, apiKey: siteKey } });
    const branch = { manufacturingOrderBarcodeRaw: orderNumber, shelfCodeRaw: siteKey, branchNo: 1 };
    const event = await prisma.orderPlacementEvent.create({ data: {
      ...branch, clientDeviceId: siteKey, placedAt: new Date(time + offset)
    } });
    const saved = await prisma.orderPlacementBranchState.create({ data: { ...branch, lastEventId: event.id } });
    const item = await boardItem();
    expect(item.placement?.shelves[0]?.placedAt).toBe(saved.updatedAt.toISOString());
    expect(item).toMatchObject({ firstProcessState: offset > 0 ? null : 'excluded', arrived: offset > 0 });
    // Clearing the exclusion is not a recorded arrival: the scanner still asks for one first.
    const { readRecordedArrivals } = await import('../../services/production-schedule/grinding-planning-board/write-scan-arrival.js');
    expect((await readRecordedArrivals(siteKey, [item], prisma))(item)).toBe(false);
    expect(await saveFirstProcess('arrived', time + 2000, offset > 0 ? null : 'excluded')).toMatchObject({ firstProcessState: 'arrived' });
  });

  it.each([null, 'missing'])('uses updatedAt when the placement event is %s', async lastEventId => {
    const time = Date.now() - 5000;
    await saveFirstProcess('excluded', time);
    const branch = await prisma.orderPlacementBranchState.create({ data: {
      manufacturingOrderBarcodeRaw: orderNumber, shelfCodeRaw: siteKey, branchNo: 1,
      lastEventId: lastEventId ? randomUUID() : null, updatedAt: new Date(time - 1000)
    } });
    expect((await boardItem()).firstProcessState).toBe('excluded');
    await prisma.orderPlacementBranchState.update({ where: { id: branch.id }, data: { updatedAt: new Date(time + 1000) } });
    expect((await boardItem()).firstProcessState).toBeNull();
  });

  it.each([-1000, 1000])('G7 compares board operation time (%i ms from match) and echoes the submitted state', async offset => {
    const time = Date.now() - 5000;
    await verifyAt(time);
    expect(await saveFirstProcess('excluded', time + offset)).toMatchObject({ firstProcessState: 'excluded' });
    expect(await boardItem()).toMatchObject({ firstProcessState: offset < 0 ? null : 'excluded', arrived: offset < 0 });
    if (offset < 0) {
      await saveFirstProcess('arrived', time + 2000);
      expect(await prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findFirstOrThrow({ where: { siteKey } }))
        .toMatchObject({ state: 'arrived', recordedAt: new Date(time + 2000) });
    }
  });

  it('records receipt time without the board operation header', async () => {
    const before = Date.now();
    await saveFirstProcess('excluded');
    const { recordedAt } = await prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findFirstOrThrow({ where: { siteKey } });
    expect(recordedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(recordedAt.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it.each([['row', 5000], ['row', -5000], ['piece', 5000]] as const)(
    'compares a delayed %s scan with an exclusion (%i ms from the scan)', async (kind, offset) => {
      if (kind === 'piece') await splitIntoPieces();
      const time = Date.now() - 20_000;
      await saveFirstProcess('excluded', time + offset);
      const device = await scanner('A');
      const recordId = randomUUID();
      const result = await delayedScan(device, time, recordId);
      expect(result).toMatchObject(offset > 0 ? changedAfterScan : { resolutionStatus: 'RESOLVED' });
      expect(await delayedScan(device, time, recordId)).toEqual(result);
      const rows = await prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany({ where: { siteKey } });
      expect(rows.map(({ state, recordedAt }) => ({ state, recordedAt }))).toEqual([offset > 0
        ? { state: 'excluded', recordedAt: new Date(time + offset) } : { state: 'arrived', recordedAt: new Date(time) }]);
    });

  it('keeps an undone arrival when another device sends an older scan', async () => {
    const time = Date.now() - 20_000;
    const [device, other, recordId] = [await scanner('A'), await scanner('B'), randomUUID()];
    expect(await delayedScan(device, time, recordId)).toMatchObject({ resolutionStatus: 'RESOLVED' });
    const undo = await app.inject({ method: 'POST', url: '/mobile-placement/grinding-arrival-undos',
      headers: { 'x-client-key': device, [BOARD_OPERATED_AT]: String(time + 5000) },
      payload: { orderNumber, arrivalRecordId: recordId } });
    expect(undo.statusCode, undo.body).toBe(200);
    expect(await delayedScan(other, time + 2000)).toMatchObject(changedAfterScan);
    expect(await prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.count({ where: { siteKey } })).toBe(0);
  });

  it('keeps a later cancellation of a process that is not the first', async () => {
    await prisma.csvDashboardRow.create({ data: { csvDashboardId, occurredAt: new Date(), dataHash: `${siteKey}-prior`,
      rowData: { FSEIBAN: fseiban, FHINCD: 'PART', FSIGENCD: '1', FKOJUN: '0', ProductNo: orderNumber } } });
    const time = Date.now() - 20_000;
    await saveArrival(true, time - 5000);
    await saveArrival(false, time + 5000);
    expect(await delayedScan(await scanner('A'), time)).toMatchObject(changedAfterScan);
    expect(await prisma.productionScheduleGrindingPlanningBoardArrival.count({ where: { siteKey } })).toBe(0);
  });

  it('does not mark the next process when the scanned one was completed before the delivery', async () => {
    await prisma.csvDashboardRow.create({ data: { csvDashboardId, occurredAt: new Date(), dataHash: `${siteKey}-next`,
      rowData: { FSEIBAN: fseiban, FHINCD: 'PART', FSIGENCD: '581', FKOJUN: '2', ProductNo: orderNumber } } });
    const time = Date.now() - 20_000;
    await saveFirstProcess('arrived', time - 5000);
    await send('complete', 'done', 'B', time + 5000);
    expect(await delayedScan(await scanner('A'), time))
      .toMatchObject({ resolutionStatus: 'UNRESOLVED', arrival: { reason: 'PROCESS_COMPLETED_AFTER_SCAN' } });
    expect(await prisma.productionScheduleGrindingPlanningBoardArrival.count({ where: { siteKey } })).toBe(0);
  });

  it('rejects a cancellation older than a rescan of the arrived process', async () => {
    const time = Date.now() - 20_000;
    await delayedScan(await scanner('A'), time);
    await delayedScan(await scanner('B'), time + 4000);
    await expect(saveFirstProcess('excluded', time + 2000, 'arrived', randomUUID())).rejects.toMatchObject({ code: 'STALE_PLANNING_BOARD' });
  });

  it('keeps the arrival of a later process when a scan is undone before another device rescanned it', async () => {
    await prisma.csvDashboardRow.create({ data: { csvDashboardId, occurredAt: new Date(), dataHash: `${siteKey}-prior`,
      rowData: { FSEIBAN: fseiban, FHINCD: 'PART', FSIGENCD: '1', FKOJUN: '0', ProductNo: orderNumber } } });
    const time = Date.now() - 20_000;
    const [device, recordId] = [await scanner('A'), randomUUID()];
    await delayedScan(device, time, recordId);
    await delayedScan(await scanner('B'), time + 4000);
    const undo = await app.inject({ method: 'POST', url: '/mobile-placement/grinding-arrival-undos',
      headers: { 'x-client-key': device, [BOARD_OPERATED_AT]: String(time + 2000) },
      payload: { orderNumber, arrivalRecordId: recordId } });
    expect(undo.statusCode, undo.body).toBe(422);
    expect(await prisma.productionScheduleGrindingPlanningBoardArrival.count({ where: { siteKey } })).toBe(1);
  });

  describe.each(['row', 'piece'])('%s', kind => {
    beforeEach(async () => {
      if (kind === 'piece') await splitIntoPieces();
      await scanArrival();
    });

    it('a later match uncovers only an arrival recorded under the exclusion', async () => {
      const { readRecordedArrivals } = await import('../../services/production-schedule/grinding-planning-board/write-scan-arrival.js');
      const item = await currentItem();
      const time = Date.now() - 5000;
      await prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.updateMany({
        where: { siteKey }, data: { recordedAt: new Date(time - 1000) }
      });
      await saveFirstProcess('excluded', time, 'arrived');
      expect((await readRecordedArrivals(siteKey, [item], prisma))(item)).toBe(false);
      await verifyAt(time + 1000);
      // The piece still has its parent's arrival; the row's own arrival was replaced by the exclusion.
      expect((await readRecordedArrivals(siteKey, [item], prisma))(item)).toBe(kind === 'piece');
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
