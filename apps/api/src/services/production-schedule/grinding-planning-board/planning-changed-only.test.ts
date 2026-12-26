import type { Prisma } from '@prisma/client';
import { afterEach, expect, it, vi } from 'vitest';
import { logger } from '../../../lib/logger.js';
import { REUSABLE_PLANNING_PAYLOAD_TTL_MS } from './planning-cache-snapshot.js';
import { clearPlanningOverridesForTests, planningOverrides } from './planning-overrides.js';
import { clearPlanningPieceGenerationForTests, planningPieceGeneration } from './planning-piece-generation.js';

vi.mock('../../../lib/prisma.js', () => ({ prisma: {} }));
vi.mock('../../../lib/logger.js', () => ({ logger: { warn: vi.fn() } }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  clearPlanningOverridesForTests();
  clearPlanningPieceGenerationForTests();
});

const itemKey = 'row:' + Buffer.from(JSON.stringify(['A', 'H', '1', '1'])).toString('base64url');
const dates = () => ({ createdAt: new Date('2026-12-01'), updatedAt: new Date('2026-12-02') });
const row = { itemKey, version: 1, ...dates() };
const updated = { itemKey, version: 2, ...dates() };
const change = { source: 'ProductionScheduleGrindingPlanningBoardOverride', fseiban: 'A', previousSeenAt: null };

function fixture() {
  const query = vi.fn().mockResolvedValue([]);
  const findMany = vi.fn().mockResolvedValue([row]);
  const client = {
    $queryRaw: query,
    productionScheduleGrindingPlanningBoardOverride: { findMany }
  } as unknown as Prisma.TransactionClient;
  const read = (overrideUpdatedAt = 'a', snapshot = '1:1:') =>
    planningOverrides(client, 'site', snapshot, { overrideCount: 1, overrideUpdatedAt });
  return { query, findMany, client, read };
}

it('reloads when the generation changes without a logged override', async () => {
  const { findMany, read } = fixture();
  await read();
  findMany.mockResolvedValue([updated]);
  expect((await read('b')).get(itemKey)).toEqual(updated);
  expect(logger.warn).toHaveBeenCalledOnce();
});

it('keeps one copy of the names and dates that repeat across rows', async () => {
  const { findMany, read } = fixture();
  findMany.mockResolvedValue(['piece:a', 'piece:b'].map(key => ({ ...row, itemKey: key, ...dates() })));
  const [first, second] = (await read()).values();
  expect(second.createdAt).toBe(first.createdAt);
  expect(second.updatedAt).toBe(first.updatedAt);
  expect(second).toEqual({ ...first, itemKey: 'piece:b' });
});

it('discards an incomplete replacement and compares the full copy at expiry', async () => {
  const { query, findMany, read } = fixture();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1);
  await read();
  query.mockResolvedValueOnce([change]);
  findMany.mockResolvedValueOnce([]).mockResolvedValue([updated]);
  expect((await read()).get(itemKey)).toEqual(updated);
  expect(logger.warn).toHaveBeenCalledOnce();
  findMany.mockResolvedValue([row]);
  clock.mockReturnValue(1 + REUSABLE_PLANNING_PAYLOAD_TTL_MS);
  expect((await read()).get(itemKey)).toEqual(row);
  expect(logger.warn).toHaveBeenCalledTimes(2);
});

it('checks expired piece lanes against the database even without logged changes', async () => {
  const { query, client } = fixture();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1);
  const read = () => planningPieceGeneration(client, { fseibans: ['A'] }, '1:1:');
  const empty = await read();
  expect(await read()).toBe(empty);
  expect(query).toHaveBeenCalledTimes(2);
  clock.mockReturnValue(1 + REUSABLE_PLANNING_PAYLOAD_TTL_MS);
  query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ lane: 'A', parent: null, text: '["A", "H", "R", "1", "", "id", 1]' }]);
  expect(await read()).not.toBe(empty);
  expect(logger.warn).toHaveBeenCalledOnce();
});

it('returns each concurrent result but publishes only the first completed replacement', async () => {
  const { query, findMany, read } = fixture();
  await read();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  query.mockImplementationOnce(async () => { await gate; return [change]; }).mockResolvedValueOnce([change]);
  const slow = read('b', '2:2:');
  const newest = { itemKey, version: 3, ...dates() };
  findMany.mockResolvedValueOnce([newest]).mockResolvedValueOnce([updated]);
  expect((await read('c', '3:3:')).get(itemKey)).toBe(newest);
  release();
  expect((await slow).get(itemKey)).toBe(updated);
  expect((await read('c', '3:3:')).get(itemKey)).toBe(newest);
  expect(findMany).toHaveBeenCalledTimes(3);
});

it('bypasses the piece cache without a repeatable-read snapshot and leaves its snapshot intact', async () => {
  const { client, query } = fixture();
  const scope = { fseibans: ['A'] };
  const warm = await planningPieceGeneration(client, scope, '1:1:');
  query.mockResolvedValueOnce([{ fingerprint: 'direct' }]);
  expect(await planningPieceGeneration(client, scope)).toBe('direct');
  expect(await planningPieceGeneration(client, scope, '3:3:')).toBe(warm);
  expect(query).toHaveBeenCalledTimes(3);
  expect(query.mock.calls[2]![1]).toBe('1:1:');
});

it('recovers a new row after an offsetting deletion without a full read or warning', async () => {
  const { query, findMany, read } = fixture();
  await read();
  const added = { itemKey: 'row:' + Buffer.from(JSON.stringify([' A', 'H', '1', '1'])).toString('base64url'), version: 1, ...dates() };
  query.mockResolvedValueOnce([change]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ itemKey: added.itemKey }]);
  findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([added]);
  expect(await read('b')).toEqual(new Map([[added.itemKey, added]]));
  expect(findMany.mock.calls.slice(1).map(([args]) => args.where.itemKey.in)).toEqual([[itemKey], [added.itemKey]]);
  expect(logger.warn).not.toHaveBeenCalled();
});
