import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { registerErrorHandler } from '../../../../plugins/error-handler.js';
import { prisma } from '../../../../lib/prisma.js';
import { ApiError } from '../../../../lib/errors.js';
const mocks = vi.hoisted(() => ({ split: vi.fn(), merge: vi.fn(), opSplit: vi.fn(), opMerge: vi.fn(), completion: vi.fn(), opCompletion: vi.fn(), autoSplit: vi.fn(), wake: vi.fn(), align: vi.fn(), rewarm: vi.fn() }));
vi.mock('../../../../services/production-schedule/grinding-planning-board.service.js', () => ({ scheduleGrindingPlanningBoardRewarm: mocks.rewarm }));
vi.mock('../../../../services/production-schedule/sessaku-pieces/sessaku-pieces.service.js', () => ({ splitSessakuPieces: mocks.split, mergeSessakuPieces: mocks.merge, splitSessakuPieceOps: mocks.opSplit, mergeSessakuPieceOps: mocks.opMerge, setSessakuPieceCompletion: mocks.completion, setSessakuPieceOpCompletion: mocks.opCompletion }));
vi.mock('../../../../services/production-schedule/sessaku-pieces/auto-unit-split.service.js', () => ({ autoSplitSessakuUnits: mocks.autoSplit }));
vi.mock('../../../../services/production-schedule/sessaku-pieces/auto-unit-split.scheduler.js', () => ({ wakeSessakuAutoUnitSplit: mocks.wake }));
vi.mock('../../../../services/production-schedule/grinding-planning-board/mount-auto-completion.js', () => ({ alignPlanningBoardMountTiming: mocks.align }));
import { registerSessakuPiecesRoutes } from '../sessaku-pieces.js';
vi.mock('../../../../lib/prisma.js', () => ({ prisma: { productionScheduleSessakuPieceAuditLog: { create: vi.fn() } } }));
const base = '/kiosk/production-schedule/grinding-planning-board/pieces';
async function app(authenticated = true, logs: unknown[] = []) {
  const instance = Fastify({ logger: { stream: { write: (line: string) => { logs.push(JSON.parse(line)); } } } });
  registerErrorHandler(instance);
  await registerSessakuPiecesRoutes(instance, { requireClientDevice: async () => { if (!authenticated) throw new ApiError(401, 'unauthorized'); return { clientDevice: { id: 'device-1', name: 'terminal', location: 'site__terminal' } }; }, resolveLocationScopeContext: () => ({ siteKey: 'server-site' }) } as never);
  return instance;
}
afterEach(() => vi.resetAllMocks());
describe('sessaku piece routes', () => {
  it.each([undefined, 'excel', 'scaw', 'invalid'])('validates dueSource=%s for piece split', async (dueSource) => {
    const instance = await app(); mocks.split.mockResolvedValue({ pieceSetVersion: 1 });
    try {
      const payload = { parentItemId: 'row:parent', quantities: [2, 3], expectedPieceSetVersion: 0, itemRevision: 'a'.repeat(64),
        ...(dueSource === undefined ? {} : { dueSource }) };
      const response = await instance.inject({ method: 'POST', url: `${base}/split`, payload });
      expect(response.statusCode).toBe(dueSource === 'invalid' ? 400 : 200);
      if (dueSource === 'invalid') expect(mocks.split).not.toHaveBeenCalled();
      else expect(mocks.split).toHaveBeenCalledWith(expect.objectContaining({ dueSource: dueSource ?? 'excel' }));
    } finally { await instance.close(); }
  });
  it('uses authenticated site scope and forwards the split contract', async () => {
    const instance = await app(); mocks.split.mockResolvedValue({ pieceSetVersion: 1 });
    const payload = { parentItemId: 'row:parent', quantities: [2, 3], expectedPieceSetVersion: 0, itemRevision: 'a'.repeat(64), siteKey: 'untrusted' };
    expect((await instance.inject({ method: 'POST', headers: { 'x-client-key': 'test-client' }, url: `${base}/split`, payload })).statusCode).toBe(200);
    expect(mocks.split).toHaveBeenCalledWith({ ...payload, dueSource: 'excel', siteKey: 'server-site', audit: expect.objectContaining({ requestedQuantities: [2, 3], actorClientDeviceId: 'device-1', actorDeviceName: expect.any(String), requestId: expect.any(String) }) }); await instance.close();
  });
  it.each([[0, 5], [-1, 6], [1.5, 3.5], [5]])('rejects invalid quantities %j', async (...quantities) => {
    const instance = await app();
    expect((await instance.inject({ method: 'POST', headers: { 'x-client-key': 'test-client' }, url: `${base}/split`, payload: { parentItemId: 'row:parent', quantities, expectedPieceSetVersion: 0, itemRevision: 'a'.repeat(64) } })).statusCode).toBe(400);
    expect(mocks.split).not.toHaveBeenCalled();
    expect(prisma.productionScheduleSessakuPieceAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ requestedQuantities: quantities, outcome: 'rejected', httpStatus: 400 }) });
    await instance.close();
  });
  it('requires authentication and preserves gate errors', async () => {
    const denied = await app(false); expect((await denied.inject({ method: 'POST', headers: { 'x-client-key': 'test-client' }, url: `${base}/split`, payload: {} })).statusCode).toBe(401);
    expect(prisma.productionScheduleSessakuPieceAuditLog.create).not.toHaveBeenCalled(); await denied.close();
    const instance = await app(); mocks.split.mockRejectedValue(new ApiError(403, 'disabled', undefined, 'SESSAKU_PIECES_CREATE_DISABLED'));
    expect((await instance.inject({ method: 'POST', headers: { 'x-client-key': 'test-client' }, url: `${base}/split`, payload: { parentItemId: 'row:parent', quantities: [2, 3], expectedPieceSetVersion: 0, itemRevision: 'a'.repeat(64) } })).statusCode).toBe(403);
    expect(prisma.productionScheduleSessakuPieceAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ requestedQuantities: [2, 3], outcome: 'rejected', httpStatus: 403 }) });
    await instance.close();
  });
  it.each([true, false])('records uncomplete for an invalid incomplete request (authenticated=%s)', async (authenticated) => {
    const logs: unknown[] = [];
    const instance = await app(authenticated, logs);
    const response = await instance.inject({ method: 'PUT', url: `${base}/${randomUUID()}/completion`, payload: { intent: 'incomplete', expectedPieceSetVersion: 'invalid' } });
    expect(response.statusCode).toBe(authenticated ? 400 : 401);
    if (authenticated) {
      expect(prisma.productionScheduleSessakuPieceAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'uncomplete', httpStatus: 400, errorCode: 'VALIDATION_ERROR' }) });
    } else {
      expect(prisma.productionScheduleSessakuPieceAuditLog.create).not.toHaveBeenCalled();
      expect(logs).toContainEqual(expect.objectContaining({ event: 'sessaku_piece.auth_failed', outcome: 'rejected', action: 'uncomplete', httpStatus: 401 }));
    }
    expect(mocks.completion).not.toHaveBeenCalled();
    await instance.close();
  });
  it.each([null, [], 'invalid', {}, { intent: 'unknown' }])('safely defaults action for body %j', async (body) => {
    const instance = await app();
    expect((await instance.inject({ method: 'PUT', url: `${base}/${randomUUID()}/completion`, headers: { 'content-type': 'application/json' }, payload: JSON.stringify(body) })).statusCode).toBe(400);
    expect(prisma.productionScheduleSessakuPieceAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'complete', httpStatus: 400 }) });
    await instance.close();
  });
  it('validates merge identity and completion intent', async () => {
    const instance = await app(); const pieceId = randomUUID();
    expect((await instance.inject({ method: 'POST', headers: { 'x-client-key': 'test-client' }, url: `${base}/merge`, payload: { parentItemId: 'row:parent', pieceIds: [pieceId, pieceId], expectedPieceSetVersion: 1, itemRevisions: {} } })).statusCode).toBe(400);
    mocks.completion.mockResolvedValue({ parentIsCompleted: false });
    const payload = { intent: 'incomplete', expectedPieceSetVersion: 2, itemRevision: 'a'.repeat(64) };
    expect((await instance.inject({ method: 'PUT', headers: { 'x-client-key': 'test-client' }, url: `${base}/${pieceId}/completion`, payload })).statusCode).toBe(200);
    expect(mocks.completion).toHaveBeenCalledWith({ ...payload, dueSource: 'excel', siteKey: 'server-site', pieceId, audit: expect.objectContaining({ action: 'uncomplete' }) }); await instance.close();
  });
  it.each([true, false])('rewarms the saved category only after a successful piece completion (saved=%s)', async (saved) => {
    const instance = await app();
    if (saved) mocks.completion.mockResolvedValue({ parentIsCompleted: false });
    else mocks.completion.mockRejectedValue(new ApiError(409, 'stale', undefined, 'STALE_SESSAKU_PIECES'));
    const payload = { intent: 'complete', expectedPieceSetVersion: 2, itemRevision: 'a'.repeat(64), laneCategory: 'cutting' };
    try {
      expect((await instance.inject({ method: 'PUT', url: `${base}/${randomUUID()}/completion`, payload })).statusCode).toBe(saved ? 200 : 409);
      if (saved) expect(mocks.rewarm).toHaveBeenCalledExactlyOnceWith({ siteKey: 'server-site', category: 'cutting' });
      else expect(mocks.rewarm).not.toHaveBeenCalled();
    } finally { await instance.close(); }
  });
  it('returns an immediate stop response and wakes without splitting', async () => {
    const instance = await app();
    mocks.autoSplit.mockResolvedValue({ splitCount: 2, skippedCount: 1, hasMore: false });
    const response = await instance.inject({ method: 'POST', url: `${base}/auto-unit-split` });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ splitCount: 0, skippedCount: 0, hasMore: false });
    expect(mocks.autoSplit).not.toHaveBeenCalled();
    expect(mocks.wake).toHaveBeenCalledOnce();
    expect((await instance.inject({ method: 'POST', url: `${base}/auto-unit-split`, payload: { limit: 9999 } })).statusCode).toBe(400);
    await instance.close();
    const denied = await app(false);
    expect((await denied.inject({ method: 'POST', url: `${base}/auto-unit-split` })).statusCode).toBe(401);
    await denied.close();
  });
  it('does not start a route audit for an automatic no-op', async () => {
    const instance = await app();
    mocks.autoSplit.mockResolvedValue({ splitCount: 0, skippedCount: 0, hasMore: false });
    expect((await instance.inject({ method: 'POST', url: `${base}/auto-unit-split` })).json()).toEqual({ splitCount: 0, skippedCount: 0, hasMore: false });
    expect(prisma.productionScheduleSessakuPieceAuditLog.create).not.toHaveBeenCalled();
    await instance.close();
  });
  it('validates operation identity and completion intent and ignores an untrusted site', async () => {
    const instance = await app(); const pieceId = randomUUID();
    const payload = { intent: 'incomplete', expectedPieceSetVersion: 2, itemRevision: 'a'.repeat(64), siteKey: 'untrusted' };
    mocks.opCompletion.mockResolvedValue({ parentIsCompleted: false });
    expect((await instance.inject({ method: 'PUT', url: `${base}/${pieceId}/ops/20/completion`, payload })).statusCode).toBe(200);
    expect(mocks.opCompletion).toHaveBeenCalledWith({ intent: 'incomplete', dueSource: 'excel', expectedPieceSetVersion: 2, itemRevision: payload.itemRevision,
      siteKey: 'server-site', pieceId, opNo: 20, audit: expect.objectContaining({ action: 'op_uncomplete' }) });
    expect(mocks.align).toHaveBeenCalledExactlyOnceWith('server-site');
    expect(mocks.opCompletion.mock.invocationCallOrder[0]).toBeLessThan(mocks.align.mock.invocationCallOrder[0]!);
    for (const opNo of ['0', '21', '1.5', 'x']) {
      expect((await instance.inject({ method: 'PUT', url: `${base}/${pieceId}/ops/${opNo}/completion`, payload })).statusCode).toBe(400);
    }
    expect((await instance.inject({ method: 'PUT', url: `${base}/${pieceId}/ops/1/completion`, payload: { ...payload, intent: 'unknown' } })).statusCode).toBe(400);
    await instance.close();
    const denied = await app(false);
    expect((await denied.inject({ method: 'PUT', url: `${base}/${pieceId}/ops/1/completion`, payload })).statusCode).toBe(401);
    await denied.close();
  });

  it.each(['split', 'merge'] as const)('forwards operation %s and records authenticated scope and audit', async (action) => {
    const instance = await app();
    const pieceId = randomUUID();
    const itemId = `pieceops:${pieceId}:3`;
    const service = action === 'split' ? mocks.opSplit : mocks.opMerge;
    const result = { parentItemId: 'row:parent', pieceSetVersion: 4, pieces: [{ itemId }] };
    service.mockResolvedValue(result);
    const payload = { itemId, expectedPieceSetVersion: 3, itemRevision: 'a'.repeat(64), dueSource: 'scaw', siteKey: 'untrusted',
      ...(action === 'split' ? { fromOpNo: 5 } : {}) };
    try {
      const response = await instance.inject({ method: 'POST', url: `${base}/ops/${action}`, payload });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(result);
      expect(service).toHaveBeenCalledWith({ ...payload, siteKey: 'server-site', audit: expect.objectContaining({
        action: `op_${action}`, pieceIds: [pieceId], expectedVersion: 3, itemRevision: payload.itemRevision,
        actorClientDeviceId: 'device-1', actorDeviceName: expect.any(String), requestId: expect.any(String)
      }) });
      expect(prisma.productionScheduleSessakuPieceAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        action: `op_${action}`, siteKey: 'server-site', actorClientDeviceId: 'device-1', pieceIds: [pieceId],
        expectedVersion: 3, itemRevision: payload.itemRevision, outcome: 'success', httpStatus: 200
      }) });
    } finally { await instance.close(); }
  });

  it.each(['split', 'merge'] as const)('rejects unauthenticated operation %s before service or audit', async (action) => {
    const instance = await app(false);
    try {
      expect((await instance.inject({ method: 'POST', url: `${base}/ops/${action}`, payload: {} })).statusCode).toBe(401);
      expect(mocks.opSplit).not.toHaveBeenCalled();
      expect(mocks.opMerge).not.toHaveBeenCalled();
      expect(prisma.productionScheduleSessakuPieceAuditLog.create).not.toHaveBeenCalled();
    } finally { await instance.close(); }
  });

  it.each(['split', 'merge'] as const)('preserves stale revision conflicts and audits operation %s', async (action) => {
    const instance = await app();
    const service = action === 'split' ? mocks.opSplit : mocks.opMerge;
    service.mockRejectedValue(new ApiError(409, 'stale', undefined, 'STALE_SESSAKU_PIECES'));
    const payload = { itemId: `pieceops:${randomUUID()}:3`, expectedPieceSetVersion: 2, itemRevision: 'a'.repeat(64),
      ...(action === 'split' ? { fromOpNo: 4 } : {}) };
    try {
      const response = await instance.inject({ method: 'POST', url: `${base}/ops/${action}`, payload });
      expect(response.statusCode).toBe(409);
      expect(prisma.productionScheduleSessakuPieceAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        action: `op_${action}`, outcome: 'rejected', httpStatus: 409, errorCode: 'STALE_SESSAKU_PIECES'
      }) });
    } finally { await instance.close(); }
  });

  it.each([
    ['split', { fromOpNo: 0 }], ['split', { fromOpNo: 21 }], ['split', { fromOpNo: 2.5 }], ['split', { fromOpNo: undefined }],
    ['split', { itemId: 'piece:not-a-uuid' }], ['merge', { itemId: 'row:parent' }],
    ['merge', { itemId: `pieceops:${randomUUID()}:0` }], ['merge', { expectedPieceSetVersion: -1 }],
    ['split', { itemRevision: 'invalid' }], ['merge', { dueSource: 'invalid' }]
  ])('validates operation %s input %j', async (action, invalid) => {
    const instance = await app();
    const payload = { itemId: `piece:${randomUUID()}`, fromOpNo: 3, expectedPieceSetVersion: 1, itemRevision: 'a'.repeat(64), ...invalid };
    try {
      expect((await instance.inject({ method: 'POST', url: `${base}/ops/${action}`, payload })).statusCode).toBe(400);
      expect(mocks.opSplit).not.toHaveBeenCalled();
      expect(mocks.opMerge).not.toHaveBeenCalled();
      expect(prisma.productionScheduleSessakuPieceAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        action: `op_${action}`, outcome: 'rejected', httpStatus: 400, errorCode: 'VALIDATION_ERROR'
      }) });
    } finally { await instance.close(); }
  });

  it.each(['piece', 'pieceops'] as const)('accepts %s item identity for operation completion', async (prefix) => {
    const instance = await app();
    const pieceId = randomUUID();
    const itemId = `${prefix}:${pieceId}${prefix === 'pieceops' ? ':3' : ''}`;
    mocks.opCompletion.mockResolvedValue({ pieceSetVersion: 2 });
    const payload = { itemId, intent: 'complete', expectedPieceSetVersion: 1, itemRevision: 'a'.repeat(64) };
    try {
      expect((await instance.inject({ method: 'PUT', url: `${base}/${pieceId}/ops/3/completion`, payload })).statusCode).toBe(200);
      expect(mocks.opCompletion).toHaveBeenCalledWith(expect.objectContaining({ ...payload, pieceId, opNo: 3, siteKey: 'server-site' }));
    } finally { await instance.close(); }
  });

  it('rejects malformed completion item identity', async () => {
    const instance = await app();
    try {
      expect((await instance.inject({ method: 'PUT', url: `${base}/${randomUUID()}/ops/3/completion`, payload: {
        itemId: 'pieceops:invalid:3', intent: 'complete', expectedPieceSetVersion: 1, itemRevision: 'a'.repeat(64)
      } })).statusCode).toBe(400);
      expect(mocks.opCompletion).not.toHaveBeenCalled();
    } finally { await instance.close(); }
  });

});
