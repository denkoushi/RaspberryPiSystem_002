import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config/env/load-dotenv.js', () => ({}));
vi.mock('../kiosk/shared.js', () => ({ requireClientDevice: vi.fn() }));
vi.mock('../../services/mobile-placement/haizen-overview.service.js', () => ({ getHaizenMaterialView: vi.fn(), listHaizenOverview: vi.fn() }));
vi.mock('../../services/mobile-placement/haizen-material-arrival.service.js', () => ({ listHaizenMaterialArrival: vi.fn() }));
vi.mock('../../services/mobile-placement/schedule-seiban-status.service.js', () => ({ listHaizenUnplacedParts: vi.fn(), listScheduleSeibans: vi.fn(), getScheduleSeiban: vi.fn() }));
import { requireClientDevice } from '../kiosk/shared.js';
import { getHaizenMaterialView, listHaizenOverview } from '../../services/mobile-placement/haizen-overview.service.js';
import { listHaizenMaterialArrival } from '../../services/mobile-placement/haizen-material-arrival.service.js';
import { listHaizenUnplacedParts } from '../../services/mobile-placement/schedule-seiban-status.service.js';
import { registerMobilePlacementRoutes } from '../mobile-placement/index.js';

const syncUrl = '/mobile-placement/haizen-overview/sync';
afterEach(() => vi.resetAllMocks());
describe('haizen overview routes', () => {
  it('authenticates both endpoints and exempts both from rate limits', async () => {
    const app = Fastify();
    await app.register(rateLimit, { max: 1 });
    await registerMobilePlacementRoutes(app);
    vi.mocked(requireClientDevice).mockResolvedValue({} as never);
    const part = { fseiban: 'BA1', productNo: '1', fhincd: 'P1', fhinmei: '部品', verified: false, machineName: null, dueDate: null };
    vi.mocked(listHaizenUnplacedParts).mockResolvedValue([part]);
    vi.mocked(listHaizenOverview).mockResolvedValue({ rows: [], truncated: false });
    try {
      for (const url of ['/mobile-placement/haizen-overview', '/mobile-placement/haizen-overview/unplaced-parts']) {
        for (let i = 0; i < 2; i++) {
          const result = await app.inject({ url, headers: { 'x-client-key': 'key' } });
          expect(result.statusCode).toBe(200);
          expect(result.json()).toEqual(url.endsWith('unplaced-parts') ? [part] : { rows: [], truncated: false });
        }
      }
      expect(requireClientDevice).toHaveBeenCalledWith('key');
    } finally { await app.close(); }
  });
  it('does not read data when authentication fails', async () => {
    const app = Fastify();
    await registerMobilePlacementRoutes(app);
    vi.mocked(requireClientDevice).mockRejectedValue(Object.assign(new Error('Unauthorized'), { statusCode: 401 }));
    try {
      for (const url of ['/mobile-placement/haizen-overview', '/mobile-placement/haizen-overview/unplaced-parts']) expect((await app.inject({ url })).statusCode).toBe(401);
      expect((await app.inject({ method: 'POST', url: syncUrl, payload: {} })).statusCode).toBe(401);
      expect(listHaizenOverview).not.toHaveBeenCalled();
      expect(listHaizenUnplacedParts).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it('syncs unchanged, edited and emptied buckets and resets invalid versions', async () => {
    const app = Fastify();
    await registerMobilePlacementRoutes(app);
    const sync = async (versions?: unknown) => {
      const response = await app.inject({ method: 'POST', url: syncUrl, headers: { 'x-client-key': 'key' }, payload: { unplaced: versions ?? [] } });
      expect(response.statusCode).toBe(200);
      expect(Object.keys(response.json())).toEqual(['unplaced']);
      return response.json().unplaced;
    };
    const part = { fseiban: 'BA1', productNo: '1', fhincd: 'P1', fhinmei: '部品', verified: false, machineName: null, dueDate: null };
    vi.mocked(requireClientDevice).mockResolvedValue({} as never);
    vi.mocked(listHaizenUnplacedParts).mockResolvedValue([part]);
    try {
      const initial = await sync();
      expect(initial.changes).toHaveLength(256);
      const versions = initial.changes.map((change: { version: string }) => change.version);
      versions.push(initial.orderVersion);
      expect(await sync(versions)).toEqual({ changes: [] });
      expect(await sync(versions.slice(1))).toEqual(initial);
      expect(await sync([...versions.slice(0, -1), 'broken'])).toEqual(initial);
      expect(await sync('broken')).toEqual(initial);
      const edited = { ...part, verified: true };
      vi.mocked(listHaizenUnplacedParts).mockResolvedValue([edited]);
      const delta = await sync(versions);
      expect(delta.changes).toHaveLength(1);
      expect(delta.changes[0].items).toEqual([edited]);
      vi.mocked(listHaizenUnplacedParts).mockResolvedValue([]);
      const empty = await sync(versions);
      expect(empty.order).toEqual([]);
      expect(empty.changes).toEqual([{ index: delta.changes[0].index, version: expect.any(String), items: [] }]);
    } finally { await app.close(); }
  });
  it('collects over 6000 unique pairs from both lists and accepts legacy clients', async () => {
    const app = Fastify();
    await registerMobilePlacementRoutes(app);
    const url = '/mobile-placement/haizen-material-arrival';
    const headers = { 'x-client-key': 'key' };
    const parts = Array.from({ length: 6001 }, (_, i) => ({ fseiban: 'BA1', fhincd: `P${i}` }));
    const placed = { fseiban: 'BA2', fhincd: 'P1' };
    vi.mocked(requireClientDevice).mockResolvedValue({} as never);
    vi.mocked(listHaizenUnplacedParts).mockResolvedValue(parts.map(pair => ({
      ...pair, productNo: pair.fhincd, fhinmei: '', verified: false, machineName: null, dueDate: null
    })));
    vi.mocked(listHaizenOverview).mockResolvedValue({ rows: [parts[0], placed, { ...placed, fhincd: null }], truncated: false } as never);
    const items = [{ ...placed, status: 'ordered' as const, basis: 'material' as const }];
    vi.mocked(listHaizenMaterialArrival).mockResolvedValue({ items });
    try {
      const result = await app.inject({ method: 'POST', url: syncUrl, headers, payload: { placed: [], unplaced: [], material: [] } });
      expect(result.statusCode).toBe(200);
      expect(listHaizenOverview).toHaveBeenCalledTimes(1);
      expect(listHaizenUnplacedParts).toHaveBeenCalledTimes(1);
      expect(listHaizenMaterialArrival).toHaveBeenCalledExactlyOnceWith([...parts, placed]);
      expect(result.json().material.changes.flatMap((change: { items: typeof items }) => change.items)).toEqual(items);
      const legacy = await app.inject({ method: 'POST', url, headers, payload: { parts } });
      expect(legacy.json()).toEqual({ items });
    } finally { await app.close(); }
  });
  it('keeps both lists on material failure and sends one bucket after deleting a placement', async () => {
    const app = Fastify();
    await registerMobilePlacementRoutes(app);
    const sync = (payload: object) => app.inject({ method: 'POST', url: syncUrl, headers: { 'x-client-key': 'key' }, payload });
    vi.mocked(requireClientDevice).mockResolvedValue({} as never);
    vi.mocked(listHaizenUnplacedParts).mockResolvedValue([]);
    vi.mocked(listHaizenOverview).mockResolvedValue({ rows: [{ fseiban: 'A', fhincd: '1' }], truncated: true } as never);
    vi.mocked(listHaizenMaterialArrival).mockRejectedValue(new Error('offline'));
    try {
      const initial = (await sync({ placed: [], unplaced: [], material: [] })).json();
      expect(initial).toMatchObject({ placed: { truncated: true }, unplaced: { full: true }, material: { error: true } });
      const versions = initial.placed.changes.map((change: { version: string }) => change.version);
      vi.mocked(listHaizenOverview).mockResolvedValue({ rows: [], truncated: false });
      const next = (await sync({ placed: [...versions, initial.placed.orderVersion] })).json();
      expect(next).toEqual({ placed: expect.objectContaining({ truncated: false, changes: [expect.objectContaining({ items: [] })] }) });
      expect(listHaizenUnplacedParts).toHaveBeenCalledTimes(1);
    } finally { await app.close(); }
  });
  it('returns material arrival for posted parts', async () => {
    const app = Fastify();
    await registerMobilePlacementRoutes(app);
    vi.mocked(requireClientDevice).mockResolvedValue({} as never);
    const items = [{ fseiban: 'BA1', fhincd: 'P1', status: 'ordered', basis: 'material' }];
    vi.mocked(listHaizenMaterialArrival).mockResolvedValue({ items } as never);
    try {
      const parts = [{ fseiban: 'BA1', fhincd: 'P1' }];
      const result = await app.inject({ method: 'POST', url: '/mobile-placement/haizen-material-arrival', headers: { 'x-client-key': 'key' }, payload: { parts } });
      expect(result.statusCode).toBe(200);
      expect(result.json()).toEqual({ items });
      expect(listHaizenMaterialArrival).toHaveBeenCalledWith(parts);
    } finally { await app.close(); }
  });
  it('authenticates material view and validates the schedule source using the device site', async () => {
    const app = Fastify();
    await app.register(rateLimit, { max: 1 });
    await registerMobilePlacementRoutes(app);
    const url = '/mobile-placement/haizen-material-view';
    try {
      vi.mocked(requireClientDevice).mockRejectedValueOnce(Object.assign(new Error('Unauthorized'), { statusCode: 401 }));
      expect((await app.inject({ url })).statusCode).toBe(401);
      vi.mocked(requireClientDevice).mockResolvedValue({ clientDevice: { siteKey: ' site-a ' } } as never);
      const headers = { 'x-client-key': 'key' };
      expect((await app.inject({ url: `${url}?scheduleSource=invalid`, headers })).statusCode).not.toBe(200);
      expect(getHaizenMaterialView).not.toHaveBeenCalled();
      const result = { seibanOrder: ['B', 'A'], excludedFseibans: ['C'] };
      vi.mocked(getHaizenMaterialView).mockResolvedValue(result);
      expect((await app.inject({ url, headers })).json()).toEqual(result);
      expect((await app.inject({ url: `${url}?scheduleSource=dCompany`, headers })).json()).toEqual(result);
      expect(vi.mocked(getHaizenMaterialView).mock.calls).toEqual([['site-a', 'both'], ['site-a', 'dCompany']]);
    } finally { await app.close(); }
  });
  it('rejects material arrival without a client key and with too many parts', async () => {
    const app = Fastify();
    await registerMobilePlacementRoutes(app);
    try {
      vi.mocked(requireClientDevice).mockRejectedValue(Object.assign(new Error('Unauthorized'), { statusCode: 401 }));
      const unauthorized = await app.inject({ method: 'POST', url: '/mobile-placement/haizen-material-arrival', payload: { parts: [] } });
      expect(unauthorized.statusCode).toBe(401);
      expect(listHaizenMaterialArrival).not.toHaveBeenCalled();
      vi.mocked(requireClientDevice).mockResolvedValue({} as never);
      const parts = Array.from({ length: 50_001 }, (_, i) => ({ fseiban: 'BA1', fhincd: `P${i}` }));
      const tooMany = await app.inject({ method: 'POST', url: '/mobile-placement/haizen-material-arrival', headers: { 'x-client-key': 'key' }, payload: { parts } });
      // 本番では error-handler が ZodError を 400 にする。この最小構成では既定の 500。
      expect(tooMany.statusCode).not.toBe(200);
      expect(listHaizenMaterialArrival).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
});
