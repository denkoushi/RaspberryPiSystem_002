import { randomUUID } from 'node:crypto';
import { boardHeaders } from '@raspi-system/shared-types';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from './planning-board-route-test-app.js';

const save = vi.hoisted(() => vi.fn(async () => ({ sourceRevision: 'now', items: [] })));
vi.mock('../../../../services/production-schedule/grinding-planning-board/placements.js', () => ({ savePlanningBoardPlacements: save }));
vi.mock('../../../../services/production-schedule/grinding-planning-board/mount-auto-completion.js', () => ({
  alignPlanningBoardMountTiming: async () => false
}));
vi.mock('../../../../services/production-schedule/grinding-planning-board.service.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../services/production-schedule/grinding-planning-board.service.js')>(),
  scheduleGrindingPlanningBoardRewarm: vi.fn(), updateGrindingPlanningBoardOverrides: save
}));
vi.mock('../../../../services/production-schedule/grinding-planning-board/board-transaction.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../services/production-schedule/grinding-planning-board/board-transaction.js')>(),
  replayOperation: async () => undefined, boardTransaction: async (_op: unknown, run: () => Promise<unknown>) => run()
}));

const item = { itemId: 'x', itemRevision: 'rev', overrideVersion: 1, expectedMountedResourceCd: null };
const group = { resourceCd: '021', after: 'a', before: null, items: [item] };
const many = Array.from({ length: 2000 }, (_, i) => ({ ...item, itemId: String(i) }));
let app: Awaited<ReturnType<typeof createApp>>;
function send(payload: object, queued = false, path = 'placements') {
  return app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/' + path,
    headers: { 'x-client-key': 'key', ...queued ? boardHeaders(randomUUID()).headers : {} }, payload });
}

describe('PUT placements', () => {
  beforeAll(async () => { app = await createApp(async () => ({ id: 'device' })); });
  afterAll(async () => { await app.close(); });

  it.each([
    { placements: [] }, { placements: [{ ...group, items: [] }] },
    { placements: [{ ...group, after: undefined }] }, { placements: [{ ...group, before: undefined }] },
    { placements: [{ ...group, resourceCd: ' ' }] }, { placements: [{ ...group, items: [{ itemId: 'x' }] }] },
    { placements: [{ ...group, items: many }, group] }, { placements: [group, group] },
    { placements: [{ ...group, before: 'x' }] }, { placements: [{ ...group, after: 'x' }] },
    { placements: [group, { ...group, items: [{ ...item, itemId: 'a' }] }] },
    { placements: [{ ...group, items: [{ ...item, restoreRank: null }] }] },
    { restore: true, placements: [{ ...group, items: [{ ...item, restoreRank: 0 }] }] },
    { placements: [{ ...group, items: [{ ...item, itemId: 'test:x' }] }] },
    { sourceRevision: 'old', placements: [group] }
  ])('rejects invalid shape or cross-group overlap %#', async body => {
    expect((await send(body)).statusCode).toBe(400);
  });

  it.each(['overrideVersion', 'expectedMountedResourceCd'])('checks %s with and without an operation ID', async key => {
    const payload = { placements: [{ ...group, items: [{ ...item, [key]: undefined }] }] };
    expect((await send(payload, true)).statusCode).toBe(400);
    expect((await send(payload)).statusCode).toBe(key === 'expectedMountedResourceCd' ? 400 : 200);
  });

  it('records all 2000 moved revisions and accepts an explicit null restore rank', async () => {
    const items = many.map(i => ({ ...i, restoreRank: null }));
    expect((await send({ placements: [{ ...group, items }], restore: true }, true)).statusCode).toBe(200);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ siteKey: 'site-a' }), expect.objectContaining({
      operationType: 'placements', expected: Object.fromEntries(items.map(i => ['item:' + i.itemId, 'rev']))
    }));
  });

  it.each([{ due: { kind: 'restore' } }, { specialDue: null }, { resourceCd: '021' }, { alternateRank: null },
    { entered: false }, { restorePosition: { after: null, before: null, sequence: 0 } }])('guards only positional overrides %#', async change => {
    const response = await send({ sourceRevision: 'now', items: [{ ...item, ...change }] }, true, 'overrides');
    expect(response.statusCode).toBe('due' in change || 'specialDue' in change ? 200 : 400);
  });
});
