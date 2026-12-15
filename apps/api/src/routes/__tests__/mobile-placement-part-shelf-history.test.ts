import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../lib/prisma.js';
import { registerOrderPlacement } from '../../services/mobile-placement/mobile-placement-order-placement.service.js';
import { requireClientDevice } from '../kiosk/shared.js';
import { registerMobilePlacementRoutes } from '../mobile-placement/index.js';

vi.mock('../../config/env/load-dotenv.js', () => ({}));
vi.mock('../kiosk/shared.js', () => ({ requireClientDevice: vi.fn() }));
vi.mock('../../services/mobile-placement/mobile-placement-order-placement.service.js', async (original) => ({
  ...await original<typeof import('../../services/mobile-placement/mobile-placement-order-placement.service.js')>(),
  registerOrderPlacement: vi.fn()
}));

describe('mobile-placement part shelf history', () => {
  let app: ReturnType<typeof Fastify>;
  const url = '/mobile-placement/part-shelf-history';
  const headers = { 'x-client-key': 'key' };
  const post = (pick: object) => app.inject({
    method: 'POST', url: '/mobile-placement/register-order-placement', headers,
    payload: { shelfCodeRaw: 'A', manufacturingOrderBarcodeRaw: '1234', ...pick }
  });

  beforeEach(async () => {
    app = Fastify();
    await registerMobilePlacementRoutes(app);
    vi.mocked(requireClientDevice).mockResolvedValue({ clientDevice: { id: 'device', apiKey: 'key' } } as never);
    vi.mocked(registerOrderPlacement).mockResolvedValue({ event: { id: 'event' }, branchState: { id: 'branch' } } as never);
  });
  afterEach(async () => {
    await app.close();
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  it('returns aggregated shelves grouped by part with ISO dates', async () => {
    const lastPlacedAt = new Date('2026-11-01T00:00:00Z');
    vi.spyOn(prisma, '$queryRaw').mockResolvedValue([
      { fhincd: 'P1', shelfCodeRaw: 'A', count: 2, lastPlacedAt },
      { fhincd: 'P2', shelfCodeRaw: 'B', count: 3, lastPlacedAt },
      { fhincd: 'P1', shelfCodeRaw: 'C', count: 1, lastPlacedAt }
    ]);
    const response = await app.inject({ url, headers });
    expect(requireClientDevice).toHaveBeenCalledWith('key');
    expect(response.statusCode).toBe(200);
    expect(response.json().history).toEqual({
      P1: [{ shelfCodeRaw: 'A', count: 2, lastPlacedAt: lastPlacedAt.toISOString() },
        { shelfCodeRaw: 'C', count: 1, lastPlacedAt: lastPlacedAt.toISOString() }],
      P2: [{ shelfCodeRaw: 'B', count: 3, lastPlacedAt: lastPlacedAt.toISOString() }]
    });
  });

  it('checks credentials before querying history', async () => {
    const query = vi.spyOn(prisma, '$queryRaw').mockResolvedValue([]);
    vi.mocked(requireClientDevice).mockRejectedValueOnce(Object.assign(new Error('Unauthorized'), { statusCode: 401 }));
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([{}, { suggestedShelfCodes: ['A', 'B'], pickedVia: 'voice', pickMs: 0 },
    { suggestedShelfCodes: null, pickedVia: 'scan', pickMs: null }])('accepts optional pick fields %j', async (pick) => {
    expect((await post(pick)).statusCode).toBe(200);
    expect(registerOrderPlacement).toHaveBeenCalledWith(expect.objectContaining({ clientDeviceId: 'device', ...pick }));
  });

  it.each([{ suggestedShelfCodes: Array(6).fill('A') }, { pickedVia: 'unknown' }, { pickMs: -1 }])(
    'rejects invalid pick fields %j before recording', async (pick) => {
      const response = await post(pick);
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(registerOrderPlacement).not.toHaveBeenCalled();
    });
});
