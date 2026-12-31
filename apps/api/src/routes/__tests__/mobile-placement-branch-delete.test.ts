import Fastify from 'fastify';
import { ZodError } from 'zod';
import { registerOrderPlacement } from '../../services/mobile-placement/mobile-placement-order-placement.service.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../lib/errors.js';
import { deleteHaizenCurrentPlacement } from '../../services/mobile-placement/haizen-placement.service.js';
import { deleteOrderPlacementBranch } from '../../services/mobile-placement/order-placement-branch.service.js';
import { requireClientDevice } from '../kiosk/shared.js';
import { registerMobilePlacementRoutes } from '../mobile-placement/index.js';

vi.mock('../../services/mobile-placement/mobile-placement-order-placement.service.js', () => ({ registerOrderPlacement: vi.fn() }));

vi.mock('../../config/env/load-dotenv.js', () => ({}));
vi.mock('../kiosk/shared.js', () => ({ requireClientDevice: vi.fn() }));
vi.mock('../../services/mobile-placement/order-placement-branch.service.js', () => ({
  deleteOrderPlacementBranch: vi.fn(), listOrderPlacementBranches: vi.fn(), moveOrderPlacementBranch: vi.fn()
}));

vi.mock('../../services/mobile-placement/haizen-placement.service.js', () => ({ deleteHaizenCurrentPlacement: vi.fn() }));

let app: ReturnType<typeof Fastify>;
beforeEach(async () => {
  vi.resetAllMocks();
  vi.mocked(requireClientDevice).mockResolvedValue({ clientDevice: { id: 'device' } } as never);
  app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    reply.code(error instanceof ZodError ? 400 : error.statusCode ?? 500).send({ message: error.message });
  });
  await registerMobilePlacementRoutes(app);
});
afterEach(async () => { await app.close(); });

describe('DELETE /mobile-placement/order-placement-branches/:id', () => {
  it('authenticates the client and returns the deleted branch', async () => {
    const deleted = { id: 'branch', manufacturingOrderBarcodeRaw: '100', branchNo: 3, shelfCodeRaw: 'A' };
    vi.mocked(deleteOrderPlacementBranch).mockResolvedValue(deleted);
    const response = await app.inject({ method: 'DELETE', url: '/mobile-placement/order-placement-branches/branch', headers: { 'x-client-key': 'test-key' } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ deleted });
    expect(requireClientDevice).toHaveBeenCalledExactlyOnceWith('test-key');
    expect(deleteOrderPlacementBranch).toHaveBeenCalledExactlyOnceWith('branch', undefined);
  });
  it('passes the observed version and returns 409 for a stale delete', async () => {
    const expectedUpdatedAt = '2026-10-28T00:00:00.000Z';
    vi.mocked(deleteOrderPlacementBranch).mockRejectedValue(new ApiError(409, '配置が更新されています'));
    const response = await app.inject({ method: 'DELETE', url: `/mobile-placement/order-placement-branches/branch?expectedUpdatedAt=${expectedUpdatedAt}` });
    expect(deleteOrderPlacementBranch).toHaveBeenCalledExactlyOnceWith('branch', new Date(expectedUpdatedAt));
    expect(response.statusCode).toBe(409);
  });
  it.each(['invalid', '', '2026-13-01T00:00:00Z'])('rejects an invalid observed version (%s)', async (value) => {
    const response = await app.inject({ method: 'DELETE', url: `/mobile-placement/order-placement-branches/branch?expectedUpdatedAt=${value}` });
    expect(response.statusCode).toBe(400);
    expect(deleteOrderPlacementBranch).not.toHaveBeenCalled();
  });
  it('returns 404 when the branch no longer exists', async () => {
    vi.mocked(deleteOrderPlacementBranch).mockRejectedValue(new ApiError(404, 'この品物はもうありません'));
    const response = await app.inject({ method: 'DELETE', url: '/mobile-placement/order-placement-branches/missing' });
    expect(response.statusCode).toBe(404);
    expect(response.json().message).toBe('この品物はもうありません');
  });
  it.each(['', '%20'])('returns 400 for an empty id (%s)', async id => {
    const response = await app.inject({ method: 'DELETE', url: `/mobile-placement/order-placement-branches/${id}` });
    expect(response.statusCode).toBe(400);
    expect(response.json().message).toBe('分配枝IDが必要です');
    expect(deleteOrderPlacementBranch).not.toHaveBeenCalled();
  });
  it('does not delete without client authentication', async () => {
    vi.mocked(requireClientDevice).mockRejectedValue(new ApiError(401, 'unauthorized'));
    const response = await app.inject({ method: 'DELETE', url: '/mobile-placement/order-placement-branches/branch' });
    expect(response.statusCode).toBe(401);
    expect(deleteOrderPlacementBranch).not.toHaveBeenCalled();
  });
});

describe('DELETE /mobile-placement/haizen-current/:id', () => {
  it('authenticates the client and deletes the identified Zero2W placement', async () => {
    const deleted = { id: 'current', manufacturingOrderBarcodeRaw: '100', shelfCodeRaw: 'A' };
    vi.mocked(deleteHaizenCurrentPlacement).mockResolvedValue(deleted);
    const response = await app.inject({ method: 'DELETE', url: '/mobile-placement/haizen-current/current', headers: { 'x-client-key': 'test-key' } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ deleted });
    expect(requireClientDevice).toHaveBeenCalledExactlyOnceWith('test-key');
    expect(deleteHaizenCurrentPlacement).toHaveBeenCalledExactlyOnceWith('current', undefined);
    expect(deleteOrderPlacementBranch).not.toHaveBeenCalled();
  });
  it('passes the displayed version to the Zero2W deletion and reports conflicts', async () => {
    vi.mocked(deleteHaizenCurrentPlacement).mockRejectedValue(new ApiError(409, '配置が更新されています'));
    const stamp = '2026-12-30T01:00:00Z';
    const response = await app.inject({ method: 'DELETE', url: '/mobile-placement/haizen-current/current?expectedUpdatedAt=' + stamp });
    expect(response.statusCode).toBe(409);
    expect(deleteHaizenCurrentPlacement).toHaveBeenCalledExactlyOnceWith('current', new Date(stamp));
  });
  it('returns the existing 404 message for a missing placement', async () => {
    vi.mocked(deleteHaizenCurrentPlacement).mockRejectedValue(new ApiError(404, 'この品物はもうありません'));
    const response = await app.inject({ method: 'DELETE', url: '/mobile-placement/haizen-current/missing' });
    expect(response.statusCode).toBe(404);
    expect(response.json().message).toBe('この品物はもうありません');
  });
  it.each(['', '%20'])('rejects an empty id (%s)', async id => {
    const response = await app.inject({ method: 'DELETE', url: `/mobile-placement/haizen-current/${id}` });
    expect(response.statusCode).toBe(400);
    expect(response.json().message).toBe('配膳記録IDが必要です');
    expect(deleteHaizenCurrentPlacement).not.toHaveBeenCalled();
  });
  it('does not delete without client authentication', async () => {
    vi.mocked(requireClientDevice).mockRejectedValue(new ApiError(401, 'unauthorized'));
    const response = await app.inject({ method: 'DELETE', url: '/mobile-placement/haizen-current/current' });
    expect(response.statusCode).toBe(401);
    expect(deleteHaizenCurrentPlacement).not.toHaveBeenCalled();
  });
});


describe('POST /mobile-placement/register-order-placement stamp schema', () => {
  const payload = { manufacturingOrderBarcodeRaw: '100', shelfCodeRaw: 'shelf' };
  it.each([undefined, 0, 1, 5])('accepts branchNo %s and passes it to the service', async (branchNo) => {
    vi.mocked(registerOrderPlacement).mockResolvedValue({ event: { id: 'event' }, branchState: { id: 'branch', branchNo: branchNo ?? 1 }, action: 'moved', resolvedRowId: null } as never);
    const response = await app.inject({ method: 'POST', url: '/mobile-placement/register-order-placement', payload: { ...payload, branchNo } });
    expect(response.statusCode).toBe(200);
    expect(registerOrderPlacement).toHaveBeenCalledWith(expect.objectContaining({ ...payload, branchNo }));
    expect(response.json()).toMatchObject({ action: 'moved', branchState: { branchNo: branchNo ?? 1 } });
  });
  it.each([-1, 6, 0.5, '1', null])('rejects invalid branchNo %s', async (branchNo) => {
    const response = await app.inject({ method: 'POST', url: '/mobile-placement/register-order-placement', payload: { ...payload, branchNo } });
    expect(response.statusCode).toBe(400);
    expect(registerOrderPlacement).not.toHaveBeenCalled();
  });
  it('returns stale with the unchanged current branch state', async () => {
    const branchState = { id: 'current', branchNo: 2, shelfCodeRaw: 'current shelf' };
    vi.mocked(registerOrderPlacement).mockResolvedValue({
      event: { id: 'history', branchNo: 0, shelfCodeRaw: 'shelf', actionType: 'CREATE_BRANCH' },
      branchState, action: 'stale', resolvedRowId: null
    } as never);
    const response = await app.inject({ method: 'POST', url: '/mobile-placement/register-order-placement', payload: { ...payload, branchNo: 0 } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ action: 'stale', branchState, event: { id: 'history', branchNo: 0 } });
  });
});
