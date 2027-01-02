import { createRequire } from 'node:module';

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
      { fhincd: 'P1(A)-001', shelfCodeRaw: 'A', count: 2, lastPlacedAt: new Date(0) },
      { fhincd: 'P1', shelfCodeRaw: 'A', count: 1, lastPlacedAt },
      { fhincd: 'P1-2', shelfCodeRaw: 'A', count: 1, lastPlacedAt: new Date(1) },
      { fhincd: 'P2', shelfCodeRaw: 'B', count: 3, lastPlacedAt },
      { fhincd: 'P1', shelfCodeRaw: 'C', count: 1, lastPlacedAt }
    ]);
    const response = await app.inject({ url, headers });
    expect(requireClientDevice).toHaveBeenCalledWith('key');
    expect(response.statusCode).toBe(200);
    expect(response.json().history).toEqual({
      P1: [{ shelfCodeRaw: 'A', count: 4, lastPlacedAt: lastPlacedAt.toISOString() },
        { shelfCodeRaw: 'C', count: 1, lastPlacedAt: lastPlacedAt.toISOString() }],
      P2: [{ shelfCodeRaw: 'B', count: 3, lastPlacedAt: lastPlacedAt.toISOString() }]
    });
  });

  it('excludes stale, unchanged and corrected placements through minute ten', async () => {
    const query = vi.spyOn(prisma, '$queryRaw').mockResolvedValue([]);
    await app.inject({ url, headers });
    // Run the window functions with integer minutes in Node's in-memory SQLite.
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`
        CREATE TABLE OrderPlacementEvent(id, slip_kind DEFAULT 'manufacturing_order', manufacturingOrderBarcodeRaw, branchNo, createdAt,
          actionType, shelfCodeRaw, placedAt, is_stale DEFAULT NULL, scheduleSnapshot DEFAULT '{"FHINCD":"P"}');
        INSERT INTO OrderPlacementEvent(id, manufacturingOrderBarcodeRaw, branchNo, createdAt,
          actionType, shelfCodeRaw, placedAt, is_stale) VALUES
          (0,'MO',1,0,'CREATE_BRANCH','old',0,NULL),
          (1,'MO',1,1,'CREATE_BRANCH','A',1,NULL),
          (2,'MO',1,2,'MOVE_BRANCH','B',11,0),
          (3,'MO',1,3,'MOVE_BRANCH','stale',5,NULL),
          (4,'MO',1,4,'MOVE_BRANCH','B',17,0),
          (5,'MO',1,5,'MOVE_BRANCH','C',22,0),
          (6,'MO',1,6,'MOVE_BRANCH','C',31,0),
          (7,'MO',2,2,'CREATE_BRANCH','D',2,NULL),
          (8,'MO',3,2,'CREATE_BRANCH','picked-up',2,0),
          (9,'MO',4,2,'CREATE_BRANCH','tombstone-stale',2,1);
      `);
      const sql = String(query.mock.calls[0]![0]).replace('BTRIM', 'TRIM').replace('::int', '')
        .replace("CURRENT_TIMESTAMP - INTERVAL '365 days'", '0').replace("INTERVAL '10 minutes'", '10');
      expect(db.prepare(sql).all()).toEqual([
        { fhincd: 'P', shelfCodeRaw: 'B', count: 1, lastPlacedAt: 11 },
        { fhincd: 'P', shelfCodeRaw: 'C', count: 1, lastPlacedAt: 22 },
        { fhincd: 'P', shelfCodeRaw: 'D', count: 1, lastPlacedAt: 2 },
        // A branch later removed from its shelf (picked up) was still a real placement.
        { fhincd: 'P', shelfCodeRaw: 'picked-up', count: 1, lastPlacedAt: 2 }
      ]);
    } finally { db.close(); }
  });

  it('checks credentials before querying history', async () => {
    const query = vi.spyOn(prisma, '$queryRaw').mockResolvedValue([]);
    vi.mocked(requireClientDevice).mockRejectedValueOnce(Object.assign(new Error('Unauthorized'), { statusCode: 401 }));
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([{}, { pickedVia: 'picker' }, { suggestedShelfCodes: ['A', 'B'], pickedVia: 'voice', pickMs: 0 },
    { suggestedShelfCodes: null, pickedVia: 'scan', pickMs: null }])('accepts optional pick fields %j', async (pick) => {
    expect((await post(pick)).statusCode).toBe(200);
    expect(registerOrderPlacement).toHaveBeenCalledWith(expect.objectContaining({ clientDeviceId: 'device', ...pick }));
  });

  it.each([{ suggestedShelfCodes: Array(6).fill('A') }, { pickedVia: 'unknown' }, { pickMs: -1 }])(
    'discards invalid pick fields %j and records the placement', async (pick) => {
      const response = await post(pick);
      expect(response.statusCode).toBe(200);
      expect(registerOrderPlacement).toHaveBeenCalledWith(expect.objectContaining({
        shelfCodeRaw: 'A', [Object.keys(pick)[0]!]: undefined
      }));
    });
});
