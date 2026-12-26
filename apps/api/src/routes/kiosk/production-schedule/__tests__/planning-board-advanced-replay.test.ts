import { randomUUID } from 'node:crypto';

import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import { pieceTransaction } from '../../../../services/production-schedule/sessaku-pieces/piece-operation-ledger.js';
import { stalePiece } from '../../../../services/production-schedule/grinding-planning-board/board-revision-error.js';
import { planningBoardWorkflowApp } from '../../../../test/planning-board-workflow-app.js';
import { registerSessakuPiecesRoutes } from '../sessaku-pieces.js';

import type { BoardOperation } from '../../../../services/production-schedule/grinding-planning-board/board-transaction.js';

const db = vi.hoisted(() => {
  const ledger = new Map<string, { targetKeys: string[] }>();
  const audit = vi.fn(), align = vi.fn(), piece = vi.fn(), write = vi.fn();
  const rows: object[] = [];
  const tx = {
    $executeRaw: vi.fn(), $queryRaw: async () => [],
    productionScheduleSessakuPieceAuditLog: { create: audit },
    productionScheduleGrindingPlanningBoardOperationLedger: {
      findUnique: async ({ where }: { where: { siteKey_clientDeviceId_operationId: { operationId: string } } }) =>
        ledger.get(where.siteKey_clientDeviceId_operationId.operationId),
      findFirst: async ({ where }: { where: { targetKeys: { has: string } } }) =>
        [...ledger.values()].reverse().find(row => row.targetKeys.includes(where.targetKeys.has)),
      create: async ({ data }: { data: { operationId: string; targetKeys: string[] } }) =>
        ledger.set(data.operationId, { ...data, ...{ createdAt: new Date() } })
    },
    productionScheduleSameModelResourceGroup: { findMany: async () => [{ members: [{ resourceCd: 'A' }, { resourceCd: 'B' }] }] },
    productionScheduleGrindingPlanningBoardSettingsVersion: {
      upsert: async () => ({ version: 0 }), update: async () => ({ version: 1 }), findUnique: async () => ({ version: 1 })
    },
    productionScheduleGrindingPlanningBoardResourceMinutesSource: { findMany: async () => [], createMany: async () => ({ count: 1 }) },
    productionScheduleGrindingPlanningBoardResourcePartMinutes: {
      findUnique: async () => rows[0] ?? null, findMany: async () => rows,
      upsert: async ({ create }: { create: object }) => {
        write();
        return rows[0] = { ...create, id: 'part', ops: [{ opNo: 1, minutes: 4, setupMinutes: 0, id: 'op' }] };
      }, update: vi.fn()
    },
    productionScheduleGrindingPlanningBoardResourcePartOpMinutes: { findMany: async () => [{ id: 'op', opNo: 1 }], update: vi.fn() }
  };
  return { ledger, audit, align, piece, rows, write, prisma: { ...tx, $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } };
});
vi.mock('../../../../lib/prisma.js', () => ({ prisma: db.prisma }));
vi.mock('../../../../services/production-schedule/sessaku-pieces/piece-operation-definitions.js', () => ({
  lockOperationDefinitionPieces: async () => [], reconcileOperationDefinitionPieces: vi.fn()
}));
vi.mock('../../../../services/production-schedule/grinding-planning-board/mount-auto-completion.js', () => ({ alignPlanningBoardMountTiming: db.align }));
vi.mock('../../../../services/production-schedule/sessaku-pieces/sessaku-pieces.service.js', () => ({
  splitSessakuPieces: db.piece, mergeSessakuPieces: db.piece, setSessakuPieceCompletion: db.piece, setSessakuPieceOpCompletion: db.piece,
  configureSessakuPieceOps: db.piece, clearSessakuPieceOps: db.piece, splitSessakuPieceOps: db.piece, mergeSessakuPieceOps: db.piece
}));
const app = planningBoardWorkflowApp('site');
app.register(registerSessakuPiecesRoutes, {
  requireClientDevice: async (id: string) => ({ clientDevice: { id, name: id } }),
  resolveLocationScopeContext: () => ({ siteKey: 'site' })
} as never);
afterAll(() => app.close());
beforeEach(() => {
  vi.clearAllMocks();
  db.ledger.clear();
  db.rows.length = 0;
  db.piece.mockImplementation(({ audit }: { audit: { boardOperation: BoardOperation } }) =>
    pieceTransaction(audit.boardOperation, 1)(async () => {
      if (audit.boardOperation.clientDeviceId === 'other') stalePiece('piece-set:row:parent', 2);
      return { parentItemId: 'row:parent', pieces: [], pieceSetVersion: 2, affectedItemIds: [], sourceRowId: 'r', parentIsCompleted: false, quantityWarning: null };
    }));
});
const id = randomUUID(), second = randomUUID(), itemId = 'piece:' + id;
const common = { expectedPieceSetVersion: 1, itemRevision: 'a'.repeat(64) };
const ref = { ...common, itemId };
const completion = { ...ref, intent: 'complete' };
const request = (path: string, payload: object, key?: string, device = 'one') => app.inject({
  method: !path.startsWith('pieces/') || path.endsWith('completion') ? 'PUT' : 'POST',
  url: '/kiosk/production-schedule/grinding-planning-board/' + path,
  headers: { 'x-client-key': device, ...(key ? { 'x-planning-board-operation-id': key } : {}) }, payload
});
it.each([
  ['split', { ...common, parentItemId: 'row:parent', quantities: [1, 2] }],
  ['merge', { parentItemId: 'row:parent', expectedPieceSetVersion: 1, pieceIds: [id, second], itemRevisions: { [itemId]: common.itemRevision } }],
  [id + '/completion', completion], [id + '/ops/1/completion', completion],
  ['ops/configure', { ...ref, resourceCd: 'A', minutes: [2], expectedSettingsVersion: 0, expectedOpIds: [], expectedMinutes: null }],
  ['ops/clear', { ...ref, scope: 'piece' }], ['ops/split', { ...ref, fromOpNo: 2 }], ['ops/merge', ref]
] as [string, object][])('replays pieces/%s without a second write, audit or timing adjustment', async (suffix, payload) => {
  const path = 'pieces/' + suffix;
  const first = await request(path, payload, 'one');
  expect(first.statusCode, first.body).toBe(200);
  expect((await request(path, payload, 'one')).json()).toEqual(first.json());
  expect(db.piece).toHaveBeenCalledTimes(1);
  expect(db.audit).toHaveBeenCalledTimes(1);
  expect(db.align).toHaveBeenCalledTimes(1);
  expect((await request(path, { ...payload, expectedPieceSetVersion: 3 }, 'one')).json().code).toBe('OPERATION_ID_REUSED');
  expect((await request(path, payload, 'two', 'other')).json()).toMatchObject({
    code: 'STALE_SESSAKU_PIECES', details: { conflict: { origin: 'other_terminal' } }
  });
});
const path = 'resource-minutes/value';
const value = { resourceCd: 'A', fhincd: 'F', perUnitMinutes: 4, setupMinutes: 0, ops: [{ opNo: 1, minutes: 4, setupMinutes: 0 }] };
it('requires minutes and operation IDs as preconditions only for operation IDs', async () => {
  for (const extra of [{ expectedOpIds: [] }, { expectedMinutes: null }]) {
    expect((await request(path, { ...value, ...extra }, randomUUID())).statusCode).toBe(400);
  }
  expect((await request(path, value)).statusCode).toBe(200);
  expect(db.ledger.size).toBe(0);
});
it('accepts a PR 5B minutes operation without a settings version', async () => {
  const response = await request(path, { ...value, expectedOpIds: [], expectedMinutes: null }, randomUUID());
  expect(response.statusCode, response.body).toBe(200);
  expect(db.write).toHaveBeenCalledTimes(1);
  expect(db.ledger.size).toBe(1);
});
it('replays saved minutes and attributes same-model stale writes even with identical intended values', async () => {
  const body = { ...value, expectedSettingsVersion: 0, expectedOpIds: [], expectedMinutes: null };
  const first = await request(path, body, 'one');
  expect(first.statusCode, first.body).toBe(200);
  expect((await request(path, body, 'one')).json()).toEqual(first.json());
  expect(db.write).toHaveBeenCalledTimes(1);
  for (const expectedOpIds of [[], ['op']]) {
    const response = await request(path, { ...body, resourceCd: 'B', expectedOpIds }, randomUUID(), 'other');
    expect(response.json()).toMatchObject({ code: expectedOpIds.length ? 'RESOURCE_MINUTES_CHANGED' : 'OPERATION_SET_CHANGED',
      details: { conflict: { origin: 'other_terminal' } } });
  }
});

it.each([
  ['resource-minutes/source', { resourceCd: 'A', source: 'own' }],
  ['resource-capacity', { resourceCd: 'A', dailyHours: 10 }],
  ['same-model-resource-groups', { groups: [] }]
] as [string, object][])('checks the expected version before writing %s', async (path, body) => {
  expect((await request(path, body, randomUUID())).statusCode).toBe(400);
  const stale = await request(path, { ...body, expectedSettingsVersion: 2 }, randomUUID());
  expect(stale.statusCode, stale.body).toBe(409);
  expect(stale.json()).toMatchObject({ code: 'STALE_PLANNING_BOARD_SETTINGS', details: { conflict: { kind: 'version_conflict' } } });
  expect(db.ledger.size).toBe(0);
});
