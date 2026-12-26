import { randomUUID } from 'node:crypto';

import { PLANNING_BOARD_OPERATION_HEADER, PLANNING_BOARD_LOCAL_OPERATION_TYPES, classifyPlanningBoardConflict } from '@raspi-system/shared-types';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import { planningBoardWorkflowApp } from '../../../test/planning-board-workflow-app.js';
import { getGrindingPlanningBoardDueScope } from '../grinding-planning-board-due-scope.service.js';

const db = vi.hoisted(() => {
  const ledger = new Map<string, object>();
  const pairs = new Map<string, { id: string; firstPartCode: string; secondPartCode: string }>();
  const write = vi.fn();
  const rows = new Map<string, { id: string; version: number; deletedAt?: Date | null; countingStartedAt?: Date }>();
  const scopes: object[] = [];
  const empty = { findMany: async () => [], findUnique: async () => null };
  let boardVersion = 1;
  const tx = {
    productionScheduleDScheduleMinutes: empty, productionScheduleSeibanProcessingDueDate: empty,
    productionScheduleSeibanDueDate: empty, productionScheduleRowNote: empty, productionScheduleOrderSupplement: empty,
    productionScheduleProgress: empty, productionScheduleExternalCompletion: empty, productionSchedulePartProcessingType: empty,
    productionScheduleGrindingPlanningBoardDueScope: {
      findMany: async () => scopes,
      upsert: async ({ create }: { create: object }) => { write(); scopes.push({ ...create, version: 1, updatedAt: new Date() }); }
    },
    productionScheduleGrindingPlanningBoardState: { ...empty, findUnique: async () => ({ version: boardVersion, updatedAt: new Date(boardVersion) }),
      findUniqueOrThrow: async () => ({ seibanOrder: [] }), update: async () => ({ version: ++boardVersion, seibanOrder: [] }) },
    productionScheduleGrindingPlanningBoardProcessState: empty,
    productionScheduleSessakuPieceSet: { findMany: async () => [] },
    productionScheduleGrindingPlanningBoardTestBarPartName: { upsert: vi.fn() },
    productionScheduleGrindingPlanningBoardTestBar: {
      findMany: async () => [...rows.values()],
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => rows.get(where.id),
      findFirst: async ({ where }: { where: { id: string } }) => rows.get(where.id),
      create: async ({ data }: { data: object }) => {
        write();
        const row = { ...data, id: crypto.randomUUID(), version: 1 };
        rows.set(row.id, row);
        return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: object }) => {
        write();
        const before = rows.get(where.id)!;
        const row = { ...before, ...data, version: before.version + 1 };
        rows.set(row.id, row);
        return row;
      }
    },
    $executeRaw: vi.fn(), $queryRaw: async () => [{}, {}],
    csvDashboardIngestRun: { findMany: async () => [] },
    productionScheduleGrindingPlanningBoardOperationLedger: {
      findUnique: async ({ where }: { where: { siteKey_clientDeviceId_operationId: { operationId: string } } }) =>
        ledger.get(where.siteKey_clientDeviceId_operationId.operationId),
      findFirst: async ({ where }: { where: { targetKeys: { has: string } } }) =>
        [...ledger.values()].reverse().find(row => 'targetKeys' in row && (row.targetKeys as string[]).includes(where.targetKeys.has)),
      update: async ({ where, data }: { where: { siteKey_clientDeviceId_operationId: { operationId: string } }; data: object }) =>
        Object.assign(ledger.get(where.siteKey_clientDeviceId_operationId.operationId)!, data),
      create: async ({ data }: { data: { operationId: string } }) => ledger.set(data.operationId, data)
    },
    productionScheduleGrindingPlanningBoardPair: {
      findMany: async () => [...pairs.values()], findFirst: async () => [...pairs.values()][0],
      create: async ({ data }: { data: { firstPartCode: string; secondPartCode: string } }) => {
        const pair = { ...data, id: crypto.randomUUID() };
        pairs.set(pair.id, pair);
        return pair;
      },
      deleteMany: async ({ where }: { where: { id: string } }) => ({ count: Number(pairs.delete(where.id)) })
    }
  };
  const state = { id: 's', seibanOrder: [], processStates: { grinding: { seibanOrder: [] }, cutting: { seibanOrder: [] } } };
  return { state, ledger, pairs, tx, scopes, rows, write, align: vi.fn((_: string, client?: unknown) => {
    if (client !== tx) for (const row of rows.values()) row.countingStartedAt = new Date('2026-01-01T00:00:00Z');
  }), rewarm: vi.fn() };
});
vi.mock('../../../lib/prisma.js', () => ({ prisma: { ...db.tx, $transaction: (run: (tx: unknown) => unknown) => run(db.tx) } }));
vi.mock('../grinding-planning-board.service.js', async original => ({
  ...await original<typeof import('../grinding-planning-board.service.js')>(), scheduleGrindingPlanningBoardRewarm: db.rewarm
}));
vi.mock('./mount-auto-completion.js', async original => ({
  ...await original<typeof import('./mount-auto-completion.js')>(), alignPlanningBoardMountTiming: db.align
}));
vi.mock('../leaderboard/leaderboard-shell-snapshot-generation.js', () => ({ readLeaderboardShellSnapshotGenerationToken: async () => 'g' }));
vi.mock('../due-date-writeback.service.js', async original => ({
  ...await original<typeof import('../due-date-writeback.service.js')>(), listSeibanRowIdsForWriteback: async () => []
}));
vi.mock('../due-management-location-scope-adapter.service.js', () => ({
  getDueManagementSeibanDetailWithScope: async () => ({ fseiban: 'S', machineName: null, dueDate: null, parts: [] })
}));
vi.mock('./state.js', async original => ({
  ...await original<typeof import('./state.js')>(), ensurePlanningBoardState: vi.fn(), assertBoardRevision: vi.fn(),
  lockState: async () => db.state
}));
vi.mock('../policies/resource-category-policy.service.js', async original => ({
  ...await original<typeof import('../policies/resource-category-policy.service.js')>(), getResourceCategoryPolicy: async () => ({}),
  isProductionScheduleCuttingResourceCd: () => true, isProductionScheduleGrindingResourceCd: () => false
}));
vi.mock('./source.js', async original => ({
  ...await original<typeof import('./source.js')>(), readLaneCandidateKeys: async () => [], readOverrides: async () => new Map(),
  readWinnerRowsByFseibans: async () => [], readWinnerProgressRows: async () => []
}));
vi.mock('./write.js', async original => ({
  ...await original<typeof import('./write.js')>(), projectCurrentItems: () => new Map(),
  resolveCurrentProjectionInTransaction: async () => ({ masterResourceCds: new Set(['700']), state: db.state, byItemId: new Map() })
}));
vi.mock('./lane-revisions.js', async original => ({
  ...await original<typeof import('./lane-revisions.js')>(), savedPlanningLaneRevisions: () => ({})
}));

const app = planningBoardWorkflowApp(randomUUID());
afterAll(() => app.close());
beforeEach(async () => { db.scopes.length = 0; due.scopeRevision = (await getGrindingPlanningBoardDueScope({ siteKey: 'site', fseiban: 'S' })).scopeRevision; vi.clearAllMocks(); db.rows.clear(); db.pairs.clear(); db.ledger.clear(); });
function fromOtherTerminal(id: string) {
  Object.assign(db.ledger.get(id)!, { clientDeviceId: 'other', createdAt: new Date() });
}
const send = (method: 'POST' | 'PUT' | 'DELETE', path: string, payload: object, id?: string) =>
  app.inject({ method, url: '/kiosk/production-schedule/grinding-planning-board/' + path,
    headers: id ? { [PLANNING_BOARD_OPERATION_HEADER]: id } : {}, payload });
const bar = 'test-bars/' + randomUUID();
const mutation = { expectedVersion: 1, sourceRevision: 'v' };
const due = { scope: { kind: 'seiban' }, sourceGenerationToken: 'g', scopeRevision: 'a'.repeat(64), dueDate: '2099-01-01' };

it('accepts the original due snapshot after creating and editing an unrelated test bar', async () => {
  const created = await send('POST', 'test-bars', { sourceRevision: 'v', minutes: 30, resourceCd: '700' }, randomUUID());
  expect(created.statusCode, created.body).toBe(200);
  const path = 'test-bars/' + created.json().testBar.itemId.slice(5) + '/minutes';
  const edited = await send('PUT', path, { ...mutation, minutes: 60 }, randomUUID());
  expect(edited.statusCode, edited.body).toBe(200);
  const saved = await send('PUT', 'seiban/S/due-scope', due, randomUUID());
  expect(saved.statusCode, saved.body).toBe(200);
  expect(db.scopes).toHaveLength(1);
});

it.each([
  ['PUT', 'seiban/S/due-scope', due, { dueDate: '2099-01-02' }],
  ['POST', 'test-bars', { sourceRevision: 'v', minutes: 30, resourceCd: '700' }, { minutes: 60 }],
  ['PUT', 'rank', { itemId: 'test:' + bar.slice(10), itemRevision: 'test:' + bar.slice(10) + ':1', overrideVersion: 1,
    sourceRevision: 'v', alternateRank: 1 }, { alternateRank: 2 }],
  ['DELETE', bar, mutation, { expectedVersion: 2 }],
  ['POST', bar + '/restore', mutation, { restoreAfterItemId: 'other' }],
  ['PUT', bar + '/completion', { ...mutation, intent: 'complete' }, { intent: 'incomplete' }],
  ['PUT', bar + '/mount', { ...mutation, intent: 'mount' }, { intent: 'unmount' }],
  ['PUT', bar + '/minutes', { ...mutation, minutes: 30 }, { minutes: 60 }],
  ['PUT', bar + '/name', { ...mutation, partName: 'A' }, { partName: 'B' }]
] as const)('replays %s %s without repeating post-write effects', async (method, path, body, change) => {
  const id = randomUUID();
  if (path.startsWith(bar) || path === 'rank') {
    const row = { id: bar.slice(10), version: 1, resourceCd: '700', minutes: 30, alternateRank: path === 'rank' ? 2 : 1,
      sequence: 1, deletedAt: path.endsWith('restore') ? new Date() : null };
    db.rows.set(row.id, row);
  }
  const first = await send(method, path, body, id);
  if (path.endsWith('due-scope')) {
    fromOtherTerminal(id);
    expect(first.json().scopeRevision).not.toBe(due.scopeRevision);
    expect((await send(method, path, body, randomUUID())).json().details.conflict.origin).toBe('other_terminal');
  }
  if (path === 'test-bars') expect(db.rows.size).toBe(1);
  if (path.endsWith('/mount')) expect(first.json().testBar?.countingStartedAt).toBe('2026-01-01T00:00:00.000Z');
  expect(first.statusCode, first.body).toBe(200);
  expect((await send(method, path, body, id)).json()).toEqual(first.json());
  expect((await send(method, path, { ...body, ...change }, id)).json().code).toBe('OPERATION_ID_REUSED');
  if (path.includes('/')) {
    const other = path.replace(bar, 'test-bars/' + randomUUID()).replace('/S/', '/T/');
    expect((await send(method, other, body, id)).json().code).toBe('OPERATION_ID_REUSED');
  }
  expect(db.write).toHaveBeenCalledTimes(1);
  expect(db.align).toHaveBeenCalledTimes(1);
  expect(db.rewarm).toHaveBeenCalledTimes(1);
  expect(db.ledger.size).toBe(1);
  if (path.startsWith(bar)) {
    fromOtherTerminal(id);
    expect((await send(method, path, body, randomUUID())).json().details.conflict.origin).toBe('other_terminal');
  }
});

it('compares both pair memberships, including new IDs for the same codes, and preserves legacy writes', async () => {
  const pair = { firstPartCode: 'A', firstPartName: 'a', secondPartCode: 'B', secondPartName: 'b' };
  const body = { ...pair, expectedMemberships: ['A', 'B'].map(partCode => ({ partCode, partner: null, pairId: null })) };
  expect((await send('POST', 'pairs', pair, randomUUID())).statusCode).toBe(400);
  const id = randomUUID();
  const created = await send('POST', 'pairs', body, id);
  expect(created.statusCode, created.body).toBe(200);
  expect((await send('POST', 'pairs', body, id)).json()).toEqual(created.json());
  expect((await send('POST', 'pairs', { ...body, firstPartName: 'changed' }, id)).json().code).toBe('OPERATION_ID_REUSED');
  fromOtherTerminal(id);
  expect((await send('POST', 'pairs', body, randomUUID())).json().details.conflict.origin).toBe('other_terminal');
  const pairId = created.json().pair.id;
  const remove = { expectedMemberships: [{ partCode: 'A', partner: 'B', pairId }, { partCode: 'B', partner: 'A', pairId }] };
  const key = randomUUID();
  const path = 'pairs/' + pairId;
  expect((await send('DELETE', path, remove, key)).json()).toEqual({ deleted: true });
  const legacy = await send('POST', 'pairs', pair);
  expect(legacy.statusCode).toBe(200);
  expect((await send('DELETE', path, remove, key)).json()).toEqual({ deleted: true });
  expect((await send('DELETE', path, body, key)).json().code).toBe('OPERATION_ID_REUSED');
  expect((await send('DELETE', path, remove, randomUUID())).json().details.conflict.kind).toBe('version_conflict');
  expect(db.pairs.size).toBe(1);
  expect((await send('DELETE', 'pairs/' + legacy.json().pair.id, {})).json()).toEqual({ deleted: true });
  expect((await send('POST', 'test-bars', { sourceRevision: 'v', minutes: 30, resourceCd: '700' })).statusCode).toBe(200);
  expect((await send('PUT', 'seiban/S/due-scope', due)).statusCode).toBe(200);
  expect(db.ledger.size).toBe(2);
});

it('advertises the ten advanced routes and classifies stale versions', () => {
  expect(PLANNING_BOARD_LOCAL_OPERATION_TYPES.filter(t => /^(test-bar\/|pair\/|due-scope)/.test(t))).toHaveLength(10);
  for (const code of ['STALE_PLANNING_DUE_SCOPE', 'STALE_TEST_BAR', 'STALE_PLANNING_PAIRS']) {
    expect(classifyPlanningBoardConflict(code)).toBe('version_conflict');
  }
});

it('keeps a committed mount when post-commit timing fails and never retries alignment', async () => {
  db.rows.set(bar.slice(10), { id: bar.slice(10), version: 1, ...{ resourceCd: '700', minutes: 30, sequence: 1 } });
  db.align.mockImplementationOnce(() => { throw new Error('timing'); });
  const id = randomUUID();
  const mount = () => send('PUT', bar + '/mount', { ...mutation, intent: 'mount' }, id);
  const first = await mount();
  expect(first.statusCode).toBe(200);
  expect(first.json().testBar.mountedResourceCd).toBe('700');
  expect((await mount()).json()).toEqual(first.json());
  expect(db.align).toHaveBeenCalledTimes(1);
});
