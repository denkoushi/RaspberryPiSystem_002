import { randomUUID } from 'node:crypto';

import { BOARD_OPERATED_AT, PLANNING_BOARD_OPERATION_HEADER, classifyPlanningBoardConflict } from '@raspi-system/shared-types';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import { planningBoardWorkflowApp } from '../../../test/planning-board-workflow-app.js';
import { ciWorkerDatabaseUrl } from '../../../test/ci-worker-database.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../constants.js';
import { buildGrindingPlanningBoardRowItemId } from '../grinding-planning-board-projection.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { splitSessakuUnitsForSeibans } from '../sessaku-pieces/auto-unit-split.scheduler.js';
import { boardLaneRevisions, resourceSeibanOrder } from './lane-revisions.js';
import * as timing from './mount-auto-completion.js';
import { boardRevision, readState } from './state.js';
import { resolveCurrentProjectionInTransaction } from './write.js';

vi.mock('../../../lib/prisma.js', async () => {
  const { createPrismaClient } = await import('../../../lib/prisma-client.js');
  return { prisma: createPrismaClient(process.env.TEST_DATABASE_URL?.trim() || process.env.DATABASE_URL) };
});
vi.mock('../sessaku-pieces/auto-unit-split.scheduler.js', () => ({ splitSessakuUnitsForSeibans: vi.fn() }));
vi.mock('../grinding-planning-board.service.js', async original => ({
  ...await original<typeof import('../grinding-planning-board.service.js')>(), scheduleGrindingPlanningBoardRewarm: vi.fn()
}));

it('distinguishes expected-state conflicts from workflow constraints', () => {
  for (const code of ['STALE_PLANNING_BOARD_MOUNT', 'STALE_PLANNING_BOARD_COMPLETION', 'STALE_PLANNING_BOARD_ORDER']) {
    expect(classifyPlanningBoardConflict(code)).toBe('version_conflict');
  }
  for (const code of ['NOT_FIRST_PROCESS', 'EXTERNALLY_COMPLETED_ITEM', 'PLANNING_BOARD_MOUNT_MINUTES_UNKNOWN']) {
    expect(classifyPlanningBoardConflict(code)).toBe('business_error');
  }
});

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const dedicated = url && !['/borrow_return', '/postgres', '/template1', '/'].includes(new URL(url).pathname);
describe.skipIf(!dedicated)('PostgreSQL planning workflow', () => {
  const siteKey = randomUUID();
  const app = planningBoardWorkflowApp(siteKey);
  const rowId = randomUUID();
  const fseiban = siteKey.slice(0, 10);
  const rowData = { FSEIBAN: fseiban, FHINCD: 'PART', FKOJUN: '1', FSIGENCD: '700', ProductNo: '1', FHINMEI: 'Part', FSIGENSHOYORYO: '30' };
  const itemId = buildGrindingPlanningBoardRowItemId(rowData);
  const neighbourId = randomUUID();
  const secondSeiban = siteKey.slice(-10);
  const neighbourData = { ...rowData, FSEIBAN: secondSeiban, FSIGENCD: '701', ProductNo: '2', FHINCD: 'NEXT' };
  const neighbourKey = buildGrindingPlanningBoardRowItemId(neighbourData);
  const ledger = prisma.productionScheduleGrindingPlanningBoardOperationLedger;
  const mounts = prisma.productionScheduleGrindingPlanningBoardMount;
  const read = async () => {
    const projection = await resolveCurrentProjectionInTransaction({ client: prisma, siteKey, sourceRowIds: [rowId, neighbourId],
      itemIds: [itemId], policy: await getResourceCategoryPolicy({ siteKey }) });
    const item = projection.byItemId.get(itemId)!;
    const other = projection.byItemId.get(neighbourKey)!;
    return { neighbour: { itemId: neighbourKey, itemRevision: other.itemRevision, overrideVersion: other.version }, ref: { itemId, itemRevision: item.itemRevision, overrideVersion: item.version },
      laneRevisions: boardLaneRevisions(['700', '701'], [item, other], [], resourceSeibanOrder(projection.state, projection.policy)), sourceRevision: boardRevision(projection.state) };
  };
  const request = (path: string, payload: object, id?: string, method: 'POST' | 'DELETE' | 'PUT' = 'PUT', device = siteKey, operatedAt?: number) =>
    app.inject({ method, url: '/kiosk/production-schedule/' + (path === 'completion' ? rowId : 'grinding-planning-board') + '/' + path,
      headers: id ? { [PLANNING_BOARD_OPERATION_HEADER]: id, 'x-client-key': device, ...(operatedAt ? { [BOARD_OPERATED_AT]: String(operatedAt) } : {}) } : {}, payload });
  async function twice(path: string, payload: object, method: 'POST' | 'DELETE' | 'PUT' = 'PUT') {
    const id = randomUUID();
    const send = () => request(path, payload, id, method);
    const [first, second] = await Promise.all([send(), send()]);
    expect(first.statusCode, path + first.body).toBe(200);
    expect(second.json()).toEqual(first.json());
    expect((await send()).json()).toEqual(first.json());
    expect((await request(path, { ...payload, changed: true }, id, method)).json().code).toBe('OPERATION_ID_REUSED');
    expect(await ledger.count({ where: { siteKey, operationId: id } })).toBe(1);
    return first.json();
  }
  beforeAll(async () => {
    await prisma.csvDashboard.upsert({ where: { id: csvDashboardId }, update: {}, create: { id: csvDashboardId,
      name: 'workflow', columnDefinitions: [], templateType: 'TABLE', templateConfig: {}, ingestMode: 'DEDUP', dedupKeyColumns: ['FSEIBAN'] } });
    await prisma.csvDashboardRow.create({ data: { id: rowId, csvDashboardId, occurredAt: new Date(), rowData, dataHash: siteKey } });
    await prisma.productionScheduleOrderSupplement.create({ data: { csvDashboardId, csvDashboardRowId: rowId, sourceCsvDashboardId: siteKey,
      productNo: '1', resourceCd: '700', processOrder: '1', plannedQuantity: 5, plannedEndDate: new Date() } });
    await prisma.csvDashboardRow.create({ data: { id: neighbourId, csvDashboardId, occurredAt: new Date(), rowData: neighbourData, dataHash: neighbourId } });
    await prisma.productionScheduleOrderSupplement.create({ data: { csvDashboardId, csvDashboardRowId: neighbourId, sourceCsvDashboardId: siteKey,
      productNo: '2', resourceCd: '701', processOrder: '1', plannedQuantity: 5, plannedEndDate: new Date() } });
    await prisma.productionScheduleResourceMaster.createMany({ data: ['700', '701'].map(resourceCd => ({
      resourceCd, resourceName: siteKey, resourceGroupCd: 'IT', resourceClassCd: 'M02' })), skipDuplicates: true });
    await prisma.productionScheduleGrindingPlanningBoardState.create({ data: { siteKey, csvDashboardId, seibanOrder: [fseiban], uncheckedFseibans: [] } });
  });
  afterAll(async () => {
    await app.close();
    await prisma.productionScheduleGrindingPlanningBoardArrival.deleteMany({ where: { siteKey } });
    await prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.deleteMany({ where: { siteKey } });
    await ledger.deleteMany({ where: { siteKey } });
    await prisma.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: { siteKey } });
    await prisma.productionScheduleGrindingPlanningBoardState.deleteMany({ where: { siteKey } });
    await prisma.productionScheduleResourceMaster.deleteMany({ where: { resourceName: siteKey } });
    await prisma.csvDashboardRow.deleteMany({ where: { id: { in: [rowId, neighbourId] } } });
    await prisma.$disconnect();
  });

  it('runs both seiban split triggers once per save', async () => {
    const sourceRevision = boardRevision(await readState(prisma, siteKey));
    const align = vi.spyOn(timing, 'alignPlanningBoardMountTiming');
    const empty = await twice('seiban-order', { process: 'cutting', sourceRevision, expectedSeibanOrder: [fseiban], expectedUncheckedFseibans: [], fseibans: [] });
    expect(align).toHaveBeenCalledTimes(1);
    align.mockRestore();
    const order = await twice('seiban-order', { process: 'cutting', sourceRevision: empty.sourceRevision, expectedSeibanOrder: [], expectedUncheckedFseibans: [], fseibans: [fseiban] }, 'POST');
    const hidden = await twice('seiban-checks', { process: 'cutting', sourceRevision: order.sourceRevision, expectedSeibanOrder: [fseiban], expectedUncheckedFseibans: [], uncheckedFseibans: [fseiban] });
    const stale = await request('seiban-checks', { process: 'cutting', sourceRevision: hidden.sourceRevision, expectedSeibanOrder: [fseiban], expectedUncheckedFseibans: [], uncheckedFseibans: [] }, 'stale');
    expect(stale.json().details.conflict.kind).toBe('version_conflict');
    await twice('seiban-checks', { process: 'cutting', sourceRevision: hidden.sourceRevision, expectedSeibanOrder: [fseiban], expectedUncheckedFseibans: [fseiban], uncheckedFseibans: [] });
    expect(splitSessakuUnitsForSeibans).toHaveBeenCalledTimes(2);
  });

  it('refuses an older edit after another terminal changed the same seiban and put it back', async () => {
    const guard = { process: 'cutting', sourceRevision: boardRevision(await readState(prisma, siteKey)) };
    const remote = randomUUID(), older = Date.now() - 60_000;
    const edit = (expected: string[], unchecked: string[], device: string, at?: number) => request('seiban-checks', { ...guard,
      expectedSeibanOrder: [fseiban], expectedUncheckedFseibans: expected, uncheckedFseibans: unchecked }, randomUUID(), 'PUT', device, at);
    const order = (expected: string[], unchecked: string[], fseibans: string[], at?: number) => request('seiban-order', { ...guard,
      expectedSeibanOrder: expected, expectedUncheckedFseibans: unchecked, fseibans }, randomUUID(), 'PUT', siteKey, at);
    expect((await edit([], [fseiban], remote)).statusCode).toBe(200);
    expect((await edit([fseiban], [], remote)).statusCode).toBe(200);
    const stale = await edit([], [fseiban], siteKey, older);
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().details.conflict.kind).toBe('version_conflict');
    expect((await readState(prisma, siteKey)).processStates.cutting.uncheckedFseibans).toEqual([]);
    expect((await edit([], [fseiban], remote)).statusCode).toBe(200);
    // Removing the seiban edits the order, so the later check does not hold it back.
    const removed = await order([fseiban], [fseiban], [], older);
    expect(removed.statusCode, removed.body).toBe(200);
    expect((await order([], [], [fseiban])).statusCode).toBe(200);
  });

  it('checks arrivals and preserves legacy writes', async () => {
    const { ref } = await read();
    const checkRemote = async (path: string, payload: object, method: 'PUT' | 'DELETE') => {
      const saved = await twice(path, payload, method);
      const stale = await request(path, payload, randomUUID(), method, randomUUID());
      expect(stale.statusCode, stale.body).toBe(409);
      expect(stale.json().details.conflict).toMatchObject({ kind: 'version_conflict', origin: 'other_terminal' });
      return saved;
    };
    expect((await request('arrival', ref, randomUUID())).statusCode).toBe(400);
    const arrived = await checkRemote('arrival', { ...ref, expectedManualArrivalDate: null }, 'PUT');
    await checkRemote('arrival', { ...ref, expectedManualArrivalDate: arrived.manualArrivalDate }, 'DELETE');
    await checkRemote('first-process-arrival', { ...ref, state: 'arrived', expectedFirstProcessState: null }, 'PUT');
    expect((await request('arrival', { itemId, itemRevision: ref.itemRevision })).statusCode).toBe(200);
    expect((await request('arrival', { ...ref, overrideVersion: 99, expectedManualArrivalDate: null }, 'old')).json().details.conflict.kind).toBe('version_conflict');
  });

  it.each([
    { path: 'arrival', on: {}, off: {}, expected: 'expectedManualArrivalDate', result: 'manualArrivalDate' },
    { path: 'first-process-arrival', on: { state: 'arrived' }, off: { state: null }, expected: 'expectedFirstProcessState', result: 'firstProcessState' }
  ])('refuses an older $path after another terminal pressed it and took it back', async ({ path, on, off, expected, result }) => {
    const { ref } = await read();
    const remote = randomUUID(), now = Date.now();
    const where = { siteKey, itemKey: itemId };
    const count = () => path === 'arrival' ? prisma.productionScheduleGrindingPlanningBoardArrival.count({ where })
      : prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.count({ where });
    const press = (before: unknown, device: string, at: number) =>
      request(path, { ...ref, ...on, [expected]: before }, randomUUID(), 'PUT', device, at);
    const cancel = (before: unknown, device: string, at: number) =>
      request(path, { ...ref, ...off, [expected]: before }, randomUUID(), path === 'arrival' ? 'DELETE' : 'PUT', device, at);
    await prisma.productionScheduleGrindingPlanningBoardArrival.deleteMany({ where });
    await prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.deleteMany({ where });
    await prisma.$executeRaw`DELETE FROM "PlanningBoardTargetChange" WHERE "siteKey" = ${siteKey}`;

    const pressed = await press(null, remote, now - 40_000);
    expect(pressed.statusCode, pressed.body).toBe(200);
    const cancelled = await cancel(pressed.json()[result], remote, now - 30_000);
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    const older = await press(null, siteKey, now - 50_000);
    expect(older.statusCode, older.body).toBe(409);
    expect(older.json().details.conflict.kind).toBe('version_conflict');
    expect(await count()).toBe(0);

    const newer = await press(null, siteKey, now - 20_000);
    expect(newer.statusCode, newer.body).toBe(200);
    // The same value again: only the time shows that this cancel is older than the press.
    const olderCancel = await cancel(newer.json()[result], remote, now - 25_000);
    expect(olderCancel.statusCode, olderCancel.body).toBe(409);
    expect(await count()).toBe(1);
  });

  it('checks explicit seiban state across independent writes and detects a remote order change', async () => {
    const initial = await read();
    await twice('seiban-order', { process: 'cutting', sourceRevision: initial.sourceRevision, expectedSeibanOrder: [fseiban],
      expectedUncheckedFseibans: [], fseibans: [fseiban, secondSeiban] });
    const { ref, laneRevisions, sourceRevision } = await read();
    const item = { ...ref, expectedMountedResourceCd: null, entered: false };
    const entry = await twice('overrides', { entryOrder: true, sourceRevision, laneRevisions, items: [item] });
    expect(entry.sourceRevision).not.toBe(sourceRevision);
    const guard = { process: 'cutting', sourceRevision, expectedSeibanOrder: [fseiban, secondSeiban], expectedUncheckedFseibans: [] };
    await twice('seiban-checks', { ...guard, uncheckedFseibans: [] });
    const alternateChange = { keys: [JSON.stringify([fseiban, 'PART', '1', '700'])], checked: true };
    const checks = { ...guard, uncheckedFseibans: [], alternateChange };
    expect((await request('seiban-checks', checks, randomUUID())).statusCode).toBe(400);
    await twice('seiban-checks', { ...checks, expectedAlternatePartKeys: [] });
    const remote = randomUUID();
    const staleAlternate = await request('seiban-checks', { ...checks, expectedAlternatePartKeys: [] }, randomUUID(), 'PUT', remote);
    expect(staleAlternate.json().details.conflict.origin).toBe('other_terminal');
    await twice('seiban-order', { ...guard, fseibans: [secondSeiban, fseiban] });
    const fresh = await read();
    const independent = await request('overrides', { sourceRevision, laneRevisions: fresh.laneRevisions,
      items: [{ ...fresh.ref, expectedMountedResourceCd: null, resourceCd: null }] }, randomUUID(), 'PUT', remote);
    expect(independent.statusCode, independent.body).toBe(200);
    const stale = await request('seiban-order', { ...guard, sourceRevision: independent.json().sourceRevision, fseibans: [fseiban] }, randomUUID(), 'PUT', remote);
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().details.conflict.origin).toBe('other_terminal');
    expect((await readState(prisma, siteKey)).processStates.cutting.seibanOrder).toEqual([secondSeiban, fseiban]);

    const [key] = alternateChange.keys;
    const move = (host: string, device: string, operatedAt?: number) => request('seiban-checks', { ...guard, uncheckedFseibans: [],
      expectedSeibanOrder: [secondSeiban, fseiban], expectedAlternatePartKeys: [key], alternateMove: { key, host, keys: [key] } }, randomUUID(), 'PUT', device, operatedAt);
    const moved = await move(secondSeiban, remote);
    expect(moved.statusCode, moved.body).toBe(200);
    expect((await move(fseiban, siteKey, Date.now() - 60_000)).json().details.conflict.kind).toBe('version_conflict');
    expect((await readState(prisma, siteKey)).processStates.cutting.alternateRows).toEqual({ [secondSeiban]: [key] });
  });

  it('requires lane, override and mount guards only for local overrides', async () => {
    const { ref, sourceRevision, laneRevisions } = await read();
    const item = { ...ref, resourceCd: null, expectedMountedResourceCd: null };
    for (const body of [{ sourceRevision, items: [item] },
      { sourceRevision, laneRevisions, items: [{ ...item, overrideVersion: undefined }] },
      { sourceRevision, laneRevisions, items: [{ ...item, expectedMountedResourceCd: undefined }] }]) {
      expect((await request('overrides', body, randomUUID())).statusCode).toBe(400);
    }
    expect((await request('overrides', { sourceRevision, items: [{ itemId, itemRevision: ref.itemRevision, resourceCd: null }] })).statusCode).toBe(200);
  });

  it.each([false, true])('keeps the omitted revision usable after a no-op order (operation ID %s)', async withId => {
    const order = ({ ref, sourceRevision, laneRevisions }: Awaited<ReturnType<typeof read>>) =>
      request('resource-order/bulk', { sourceRevision, laneRevisions, resourceCd: '700', items: [ref] }, withId ? randomUUID() : undefined);
    expect((await order(await read())).statusCode).toBe(200);
    const before = await read();
    const response = await order(before);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().items).toEqual([]);
    expect(response.json().laneRevisions['700']).toBe(before.laneRevisions['700']);
    const completed = await request('completion', { ...before.ref, intent: 'complete', expectedCompleted: false }, withId ? randomUUID() : undefined);
    expect(completed.statusCode, completed.body).toBe(200);
    expect(completed.json().isCompleted).toBe(true);
    const restored = await request('completion', { itemId, itemRevision: completed.json().itemRevision, overrideVersion: completed.json().overrideVersion,
      intent: 'incomplete', expectedCompleted: true }, withId ? randomUUID() : undefined);
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restored.json().isCompleted).toBe(false);
  });

  it('rejects a changed destination without touching either lane and replays move, mount and shift', async () => {
    const before = await read();
    const { ref, laneRevisions, sourceRevision } = before;
    const move = { sourceRevision, laneRevisions, items: [ref], move: { ...ref, resourceCd: '701', expectedMountedResourceCd: null } };
    const stale = await request('resource-move', { ...move, laneRevisions: { ...laneRevisions, '701': '0'.repeat(64) } }, 'moved');
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().details.conflict).toEqual({ kind: 'version_conflict', origin: 'unknown' });
    expect(await read()).toEqual(before);
    await twice('resource-move', move);
    const after = await read();
    expect(after.neighbour).toEqual(before.neighbour);
    await twice('overrides', { sourceRevision, laneRevisions: after.laneRevisions,
      items: [{ ...after.ref, mountedResourceCd: '701', expectedMountedResourceCd: null }] });
    const mount = await mounts.findFirstOrThrow({ where: { siteKey } });
    const shifted = await request('mount-timing', { itemId, sourceRowId: rowId,
      expectedCountingStartedAt: new Date(0).toISOString(), countingStartedAt: new Date().toISOString() }, 'old-time');
    expect(shifted.json().details.conflict).toEqual({ kind: 'version_conflict', origin: 'unknown' });
    await twice('mount-timing', { itemId, sourceRowId: rowId, expectedCountingStartedAt: mount.countingStartedAt!.toISOString(),
      countingStartedAt: new Date(Date.now() - 10000).toISOString() });
  });

  it('rolls back completion, timing and ledger on alignment failure and checks both expectations', async () => {
    const { ref } = await read();
    const body = { ...ref, expectedCompleted: false, intent: 'complete' };
    const missing = await request('completion', { ...body, itemId: 'missing' }, randomUUID());
    expect(missing.statusCode).toBe(409);
    expect(missing.json().code).toBe('SOURCE_ITEM_MISSING');
    for (const patch of [{ expectedCompleted: true }, { overrideVersion: 99 }, { itemRevision: 'stale' }]) {
      const stale = await request('completion', { ...body, ...patch }, randomUUID());
      expect(stale.json().details.conflict.kind).toBe('version_conflict');
    }
    if (!await mounts.findFirst({ where: { siteKey } })) {
      await mounts.create({ data: { siteKey, sourceRowId: rowId, itemKey: itemId, resourceCd: '700', opNos: [], mountedAt: new Date() } });
    }
    const before = await mounts.findFirstOrThrow({ where: { siteKey } });
    vi.spyOn(timing, 'alignPlanningBoardMountTiming').mockImplementationOnce(async (_, tx) => {
      await tx!.productionScheduleGrindingPlanningBoardMount.deleteMany({ where: { siteKey } });
      throw new Error('alignment failed');
    });
    const failed = await request('completion', body, 'rollback');
    expect(failed.json().message).toContain('alignment failed');
    expect(await mounts.findFirst({ where: { siteKey } })).toEqual(before);
    expect((await read()).ref).toEqual(ref);
    expect(await ledger.count({ where: { siteKey, operationId: 'rollback' } })).toBe(0);
    const previous = await read();
    const saved = await twice('completion', body);
    const completed = await read();
    expect(saved.previousLaneRevisions['701']).toEqual(previous.laneRevisions['701']);
    expect(saved.laneRevisions['701']).toEqual(completed.laneRevisions['701']);
    await twice('resource-order/bulk', { sourceRevision: saved.sourceRevision, resourceCd: '701',
      laneRevisions: saved.laneRevisions, items: [completed.neighbour] });
    expect(saved.isCompleted).toBe(true);
    expect(saved.itemRevision).toEqual((await read()).ref.itemRevision);
    const restored = await twice('completion', { ...(await read()).ref, intent: 'incomplete', expectedCompleted: true });
    expect(restored.isCompleted).toBe(false);
    expect((await request('completion', { intent: 'incomplete' })).statusCode).toBe(200);
  });

  it('checks and completes the row without reading its lane when the lane revisions are omitted', async () => {
    const cache = await import('./planning-source-cache.js');
    const lane = vi.spyOn(cache, 'readLaneWinners');
    try {
      for (const complete of [true, false]) {
        const body = { ...(await read()).ref, intent: complete ? 'complete' : 'incomplete', expectedCompleted: !complete, omitLaneRevisions: true };
        lane.mockClear();
        const stale = await request('completion', { ...body, itemRevision: 'stale' }, randomUUID());
        expect(stale.json().details.conflict.kind).toBe('version_conflict');
        const saved = await twice('completion', body);
        expect(lane).not.toHaveBeenCalled();
        expect(saved).not.toHaveProperty('laneRevisions');
        expect(saved).not.toHaveProperty('previousLaneRevisions');
        expect(saved.isCompleted).toBe(complete);
        expect(saved.itemRevision).toEqual((await read()).ref.itemRevision);
      }
    } finally {
      lane.mockRestore();
    }
  });
});
