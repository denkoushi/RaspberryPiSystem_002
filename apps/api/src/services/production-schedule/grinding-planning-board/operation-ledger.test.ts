import { laterChanges, readBoardTimes, recordChanges, withBoardActor } from './target-changes.js';
import { randomUUID } from 'node:crypto';

import { BOARD_OPERATED_AT, boardTarget, classifyPlanningBoardConflict } from '@raspi-system/shared-types';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { ciWorkerDatabaseUrl } from '../../../test/ci-worker-database.js';
import { BoardRevisionError } from './board-revision-error.js';
import { boardTransaction } from './board-transaction.js';
import { emptyPlanningLaneRevision, planningLaneRevisions } from './lane-revisions.js';
import { boardOperation, classifyBoardError, operationHash, pruneExpiredPlanningBoardOperationLedger, replayOrWrite } from './operation-ledger.js';

vi.mock('../../../lib/prisma.js', async () => {
  const { createPrismaClient } = await import('../../../lib/prisma-client.js');
  return { prisma: createPrismaClient(process.env.TEST_DATABASE_URL?.trim() || process.env.DATABASE_URL) };
});

const body = { sourceRevision: '1', itemId: 'a', itemRevision: 'r1', alternateRank: 1 };
const request = { operationType: 'rank', method: 'PUT', routePath: '/rank', body };
const result = { sourceRevision: '1', itemId: 'a', itemRevision: 'r2' };
const site = randomUUID();
const operation = (id: string, device = 'one') => boardOperation(id, site, device, request);
const variants = [
  { body: { ...body, alternateRank: 2 } }, { body: { ...body, itemId: 'b' } },
  { body: { ...body, itemRevision: 'r2' } }, { body: { ...body, sourceRevision: '2' } },
  { routePath: '/pins' }, { operationType: 'pins' }, { method: 'DELETE' }
];

it('canonicalizes keys but preserves targets, versions, methods and array order', () => {
  expect(operationHash(request)).toBe(operationHash({ ...request, body: Object.fromEntries(Object.entries(body).reverse()) }));
  for (const variant of variants) expect(operationHash({ ...request, ...variant })).not.toBe(operationHash(request));
  expect(operationHash({ ...request, body: [1, 2] })).not.toBe(operationHash({ ...request, body: [2, 1] }));
});

it('hashes the submitted body independently of defaults and extracts only validated revisions', () => {
  const raw = { ...request, body: { ...body, laneRevisions: { ignored: 'raw' } } };
  const make = (dueSource: string) => boardOperation('defaults', site, 'one', raw, { ...body, dueSource });
  expect(make('excel').expected).toEqual({ 'item:a': 'r1' });
  expect(make('excel').requestHash).toBe(make('scaw').requestHash);
  expect(make('excel').requestHash).not.toBe(operationHash({ ...raw, body: { ...raw.body, dueSource: 'excel' } }));
});

it('preserves business error details and treats unrecognized codes conservatively', async () => {
  await expect(classifyBoardError(new ApiError(409, 'completed', { id: 1 }, 'COMPLETED_ITEM'), operation('x')))
    .rejects.toMatchObject({ details: { id: 1, conflict: { kind: 'business_error', origin: 'unknown' } } });
  expect(classifyPlanningBoardConflict('RESOURCE_ORDER_PANE_MISMATCH')).toBe('business_error');
  expect(classifyPlanningBoardConflict('STALE_PLANNING_BOARD_ANCHOR')).toBe('version_conflict');
  expect(classifyPlanningBoardConflict('NEW_CODE')).toBe('unknown');
});

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const dedicated = url && !['/borrow_return', '/postgres', '/template1', '/'].includes(new URL(url).pathname);
describe.skipIf(!dedicated)('PostgreSQL operation ledger', () => {
  const ledger = prisma.productionScheduleGrindingPlanningBoardOperationLedger;
  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM "PlanningBoardTargetChange" WHERE "siteKey" = ${site}`;
    await ledger.deleteMany({ where: { siteKey: site } });
    await prisma.clientDevice.deleteMany({ where: { apiKey: site } });
    await prisma.$disconnect();
  });

  it('records legacy and ID writes atomically and never moves a timestamp backwards', async () => {
    const keys = ['legacy', 'new', 'rolled-back'];
    const write = (time: number, index: number, id?: string) => withBoardActor({ headers: { [BOARD_OPERATED_AT]: String(time) } },
      id ?? 'legacy', 'rank', () => boardTransaction(id ? operation(id) : undefined, async tx => {
        await recordChanges(tx, site, 'rank', [keys[index]]);
        if (index === 2) throw new Error('write failed');
        return result;
      }));
    const time = Date.now() - 10_000;
    await write(time, 0);
    await write(time, 1, 'new-id');
    await write(time - 1, 1, 'older-id');
    await expect(write(time, 2, 'bad-id')).rejects.toThrow('write failed');
    expect((await readBoardTimes(site, keys)).times).toEqual({ legacy: time, new: time });
  });

  it('does not hold a device back by its own later change', async () => {
    const time = Date.now() - 10_000;
    const as = <T>(device: string | undefined, at: number, run: () => Promise<T>) =>
      withBoardActor({ headers: { [BOARD_OPERATED_AT]: String(at) } }, device, 'rank', run);
    await as('one', time, () => prisma.$transaction(tx => recordChanges(tx, site, 'rank', ['mine'])));
    await as(undefined, time, () => prisma.$transaction(tx => recordChanges(tx, site, 'rank', ['unknown'])));
    const later = (device?: string) => as(device, time - 1, () => prisma.$transaction(tx => laterChanges(tx, site, ['mine', 'unknown'])));
    expect(await later('one')).toEqual(['unknown']);
    expect((await later('two')).sort()).toEqual(['mine', 'unknown']);
    expect((await later()).sort()).toEqual(['mine', 'unknown']);
    expect((await readBoardTimes(site, ['mine', 'unknown'], 'one')).own).toEqual(['mine']);
    expect((await readBoardTimes(site, ['mine', 'unknown'])).own).toEqual([]);
  });

  it('serializes simultaneous writes and replays after a lost response before checking stale versions', async () => {
    const write = vi.fn(async () => {
      if (write.mock.calls.length > 1) throw new ApiError(409, 'stale');
      return result;
    });
    const ops = [operation('same'), operation('same')];
    expect(await Promise.all(ops.map(op => boardTransaction(op, write)))).toEqual([result, result]);
    expect(ops.filter(op => op.replayed)).toHaveLength(1);
    expect(await boardTransaction(operation('same'), write)).toEqual(result);
    expect(write).toHaveBeenCalledTimes(1);
    expect(await ledger.count({ where: { siteKey: site, operationId: 'same' } })).toBe(1);
    for (const variant of variants) {
      const op = boardOperation('same', site, 'one', { ...request, ...variant });
      await expect(boardTransaction(op, write)).rejects.toMatchObject({ statusCode: 409, code: 'OPERATION_ID_REUSED' });
    }
  });

  it.each([false, true])('rechecks a concurrent winner when discovery fails (changed body: %s)', async changed => {
    const id = 'discovery-' + changed;
    const retry = boardOperation(id, site, 'one', changed ? { ...request, body: { ...body, alternateRank: 2 } } : request);
    let release!: () => void;
    const discovered = new Promise<void>(resolve => { release = resolve; });
    let pending!: Promise<unknown>;
    const winner = boardTransaction(operation(id), async () => {
      pending = replayOrWrite(retry, async () => {
        release();
        throw new ApiError(404, 'target disappeared');
      }).catch(error => error);
      await discovered;
      return result;
    });
    await winner;
    if (changed) expect(await pending).toMatchObject({ code: 'OPERATION_ID_REUSED' });
    else expect(await pending).toEqual(result);
  });

  it('keeps the discovery error if there is no winner', async () => {
    const missing = new ApiError(404, 'missing');
    await expect(replayOrWrite(operation('missing'), async () => { throw missing; })).rejects.toBe(missing);
  });

  it('cannot attribute an empty lane after X → Y → X to a prior terminal', async () => {
    const laneRevisions = planningLaneRevisions([], [], () => [], ['1']);
    const [lane] = Object.keys(laneRevisions);
    expect(laneRevisions[lane!]).toBe(emptyPlanningLaneRevision);
    const prior = operation('empty');
    prior.expected = { ['lane:' + lane]: 'occupied' };
    await boardTransaction(prior, async () => ({ sourceRevision: '1', laneRevisions }));
    const stale = new BoardRevisionError('stale', 'STALE_PLANNING_BOARD_LANE', 'lane:' + lane, emptyPlanningLaneRevision);
    await expect(classifyBoardError(stale, operation('later', 'two'))).rejects.toMatchObject({
      details: { conflict: { kind: 'version_conflict', origin: 'unknown' } }
    });
  });

  it('rolls back business writes for failures and stale versions and permits retry', async () => {
    for (const error of [new Error('interrupted'), new ApiError(409, 'stale', undefined, 'STALE_PLANNING_BOARD')]) {
      await expect(boardTransaction(operation('failed'), async tx => {
        await tx.clientDevice.create({ data: { name: 'ledger-test', apiKey: site } });
        throw error;
      })).rejects.toBe(error);
      expect(await prisma.clientDevice.count({ where: { apiKey: site } })).toBe(0);
      expect(await ledger.count({ where: { siteKey: site, operationId: 'failed' } })).toBe(0);
    }
    await boardTransaction(operation('failed'), async () => result);
  });

  it('requires a matching latest revision and a different confirmed terminal', async () => {
    await boardTransaction(operation('prior'), async () => result);
    for (const [device, revision, origin] of [['two', 'r2', 'other_terminal'], ['one', 'r2', 'unknown'], ['two', 'csv', 'unknown']]) {
      const error = new BoardRevisionError('stale', 'STALE_PLANNING_BOARD_ITEM', 'item:a', revision);
      await expect(classifyBoardError(error, operation('next', device))).rejects.toMatchObject({
        details: { conflict: { kind: 'version_conflict', origin } }
      });
      expect(error.details?.conflict).not.toHaveProperty('lastUpdatedByClientDeviceId');
    }
  });

  it.each(['resource-order', 'resource-order/bulk'])('replays %s on a real test-bar lane', async operationType => {
    const { PRODUCTION_SCHEDULE_DASHBOARD_ID: csvDashboardId } = await import('../constants.js');
    const { boardRevision, getOrCreateState } = await import('./state.js');
    const { projectPlanningTestBar } = await import('./test-bars.js');
    const { updateGrindingPlanningBoardResourceOrder, updateGrindingPlanningBoardResourceOrderBulk } = await import('./write.js');
    const scope = { siteKey: site, csvDashboardId };
    await prisma.csvDashboard.upsert({ where: { id: csvDashboardId },
      create: { id: csvDashboardId, name: 'ledger', columnDefinitions: [], templateConfig: {} }, update: {} });
    const state = await prisma.productionScheduleGrindingPlanningBoardState.create({ data: { ...scope, seibanOrder: [] } });
    try {
      const [a, b] = await Promise.all([1, 2].map(async sequence => projectPlanningTestBar(
        await prisma.productionScheduleGrindingPlanningBoardTestBar.create({ data: {
          ...scope, sequence, resourceCd: '1', minutes: 10, alternateRank: sequence
        } }))));
      const common = { siteKey: site, sourceRevision: boardRevision(await getOrCreateState(site, prisma)) };
      const single = { ...common, itemId: b.itemId, itemRevision: b.itemRevision,
        targetItemId: a.itemId, targetItemRevision: a.itemRevision, placement: 'before' as const };
      const bulk = { ...common, resourceCd: '1', movedIds: [a.itemId], items: [b, a] };
      const send = () => {
        const op = boardOperation(operationType.replace('/', '-'), site, 'one', { operationType, method: 'PUT', routePath: '/' + operationType,
          body: operationType === 'resource-order' ? single : bulk });
        return operationType === 'resource-order' ? updateGrindingPlanningBoardResourceOrder(single, op)
          : updateGrindingPlanningBoardResourceOrderBulk(bulk, op);
      };
      const first = await send();
      const target = boardTarget('order', operationType === 'resource-order' ? b.itemId : a.itemId);
      const times = await readBoardTimes(site, [boardTarget('order', b.itemId), boardTarget('order', a.itemId)]);
      expect(Object.keys(times.times)).toEqual([target]);
      expect(await send()).toEqual(first);
      expect((await prisma.productionScheduleGrindingPlanningBoardState.findUniqueOrThrow({ where: { id: state.id } })).version)
        .toBe(state.version + 1);
    } finally {
      await prisma.productionScheduleGrindingPlanningBoardTestBar.deleteMany({ where: scope });
      await prisma.productionScheduleGrindingPlanningBoardState.delete({ where: { id: state.id } });
    }
  });

  it('rechecks the mixed-lane transaction after a null probe and leaves legacy requests unrecorded', async () => {
    const op = operation('mixed');
    expect(await boardTransaction(op, async () => null)).toBeNull();
    expect(await boardTransaction(op, async () => result)).toEqual(result);
    const legacy = vi.fn(async () => result);
    await boardTransaction(undefined, legacy);
    await boardTransaction(undefined, legacy);
    expect(legacy).toHaveBeenCalledTimes(2);
  });
});

it('retains the entire 30-day window including the boundary', async () => {
  const prune = vi.spyOn(prisma, '$executeRaw').mockResolvedValue(1);
  const remove = vi.spyOn(prisma.productionScheduleGrindingPlanningBoardOperationLedger, 'deleteMany')
    .mockResolvedValue({ count: 1 });
  try {
    await pruneExpiredPlanningBoardOperationLedger(new Date('2026-12-21T12:00:00Z'));
    expect(prune.mock.calls[0][1]).toEqual(new Date('2026-09-22T12:00:00Z'));
    expect(remove).toHaveBeenCalledWith({ where: { createdAt: { lt: new Date('2026-11-21T12:00:00Z') } } });
  } finally {
    prune.mockRestore();
    remove.mockRestore();
  }
});
