import { openDB } from 'idb';
import { beforeEach, expect, it, vi } from 'vitest';

import { api } from '../../../../api/http';

import { createPlanningBoardOutbox } from './planningBoardOutbox';

import type { Confirmed, OutboxData, Result } from './planningBoardOutbox';
import type { PlanningBoardOperation } from '@raspi-system/shared-types';

vi.mock('../../../../api/domains/clients', () => ({ postClientLogs: vi.fn(async () => undefined) }));
vi.mock('../../../../api/http', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock('idb', () => ({ openDB: vi.fn() }));

const ref = { itemId: 'a', itemRevision: 'v0', overrideVersion: 0 };
const guard = { sourceRevision: 's', laneRevisions: { X: 'x', Y: 'y' } };
const row = (effectiveResourceCd: string, alternateRank: number) => ({
  ...ref, version: 0, originalResourceCd: 'X', effectiveResourceCd, alternateRank, isCompleted: false
});
const base = { devicePartition: 'd', siteKey: 's', plant: 'sendai', category: 'grinding', scheduleSource: 'both',
  board: { ...guard, siteKey: 's', category: 'grinding', registeredFseibans: [], items: [row('X', 900)] }
} as unknown as Confirmed;
const input = { ...base, targetIds: ['a'] };
const order = { ...input, operationType: 'resource-order/bulk' as const, payload: { ...guard, resourceCd: 'X', items: [ref] } };
const move = (moveKey = 'one', resourceCd = 'Y') => ({ ...input, operationType: 'resource-move' as const, moveKey,
  payload: { ...guard, move: { ...ref, expectedMountedResourceCd: null, resourceCd }, items: [ref] } });
const undo = (restoresMove = 'one', resourceCd: string | null = null) => ({ ...input, operationType: 'overrides' as const,
  restoresMove, payload: { ...guard, items: [{ ...ref, expectedMountedResourceCd: null, resourceCd, restoreRank: 1 }] } });
const send = vi.fn<(op: PlanningBoardOperation) => Promise<Result>>();
const canSend = vi.fn<(op: PlanningBoardOperation) => Promise<boolean>>();
const create = (current = () => true) => createPlanningBoardOutbox('d', { send, canSend, current, changed: vi.fn() });
const sentUndos = () => send.mock.calls.flatMap(([op]) =>
  op.operationType === 'overrides' && op.restoresMove ? op.payload.items : []);
let stored: OutboxData | undefined;
let board: Confirmed['board'];

beforeEach(() => {
  stored = undefined;
  board = base.board;
  const get = async () => structuredClone(stored);
  vi.mocked(openDB).mockResolvedValue({ get, close: vi.fn(), transaction: () => ({
    store: { get, put: async (data: OutboxData) => { stored = structuredClone(data); } }, done: Promise.resolve()
  }) } as unknown as Awaited<ReturnType<typeof openDB>>);
  vi.mocked(api.get).mockImplementation(async () => ({ data: structuredClone(board) }));
  vi.mocked(api.post).mockImplementation(async () => ({ data: { siteKey: 's', serverTime: Date.now(), times: {} } }));
  canSend.mockReset().mockResolvedValue(true);
  send.mockReset().mockImplementation(async op => {
    const cd = op.operationType === 'resource-move' ? op.payload.move.resourceCd
      : op.operationType === 'overrides' ? op.payload.items[0]!.resourceCd ?? 'X' : 'X';
    board = { ...board, items: [{ ...board.items[0]!, effectiveResourceCd: cd, alternateRank: 1000 + op.sequence }] };
    return { ...guard, items: board.items };
  });
});

it('uses the last accepted rank after two queued orders', async () => {
  const box = create();
  await box.enqueue(order);
  await box.enqueue(order);
  await box.enqueue(move());
  await box.enqueue(undo());
  await box.replay();
  expect(sentUndos()).toMatchObject([{ restoreRank: 1002 }]);
});

it.each([[400, undefined], [409, 'STALE_PLANNING_BOARD_ITEM']])('uses the refreshed lane rank after an order is rejected with %s', async (status, errorCode) => {
  const box = create();
  await box.enqueue(order);
  await box.enqueue({ ...input, operationType: 'overrides', moveKey: 'one',
    payload: { ...guard, items: [{ ...ref, expectedMountedResourceCd: null, resourceCd: 'Y' }] } });
  await box.enqueue(undo());
  send.mockRejectedValueOnce({ response: { status, data: { errorCode } } });
  board = { ...board, items: [{ ...board.items[0]!, alternateRank: 1005 }] };
  await box.replay();
  await box.replay();
  expect(sentUndos()).toMatchObject([{ restoreRank: 1005 }]);
});

it('removes the stale rank when the move is discarded', async () => {
  const box = create();
  await box.enqueue(move());
  await box.enqueue(undo());
  send.mockRejectedValueOnce({ response: { status: 400 } });
  canSend.mockImplementation(async op => op.operationType === 'resource-move');
  await box.replay();
  await box.replay();
  const pending = (await box.read()).operations;
  expect(pending).toMatchObject([{ restoresMove: 'one', state: 'pending' }]);
  if (pending[0]?.operationType !== 'overrides') throw new Error();
  expect(pending[0].payload.items[0]).not.toHaveProperty('restoreRank');
});

it.each(['accepted', 'sending'])('recovers the pre-move rank after reopening with the move %s', async state => {
  const box = create(() => state !== 'sending' || !stored?.operations.some(op =>
    op.operationType === 'resource-move' && op.state === 'sending'));
  await box.enqueue(order);
  await box.enqueue(move());
  if (state === 'sending') await box.enqueue(undo());
  await box.replay();
  if (state === 'sending') expect(stored!.operations[0]).toMatchObject({ state: 'sending' });
  await box.close();
  const reopened = create();
  if (state === 'accepted') await reopened.enqueue({ ...undo(), board });
  await reopened.replay();
  expect(sentUndos()).toMatchObject([{ restoreRank: 1001 }]);
});

it('corrects a stale undo enqueued after the order and move have drained', async () => {
  const box = create();
  await box.enqueue(order);
  await box.enqueue(move());
  await box.replay();
  expect((await box.read()).operations).toEqual([]);
  await box.enqueue({ ...undo(), board });
  await box.replay();
  expect(sentUndos()).toMatchObject([{ restoreRank: 1001 }]);
});

it('pairs each undo with its own departure even for repeated X to Y moves', async () => {
  const box = create();
  await box.enqueue(move());
  await box.enqueue(move('two', 'X'));
  await box.enqueue(move('three'));
  await box.enqueue(undo('three'));
  await box.enqueue(undo('two', 'Y'));
  await box.enqueue(undo());
  await box.replay();
  expect(sentUndos().map(i => i.restoreRank)).toEqual([1002, 1001, 900]);
});
