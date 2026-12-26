import { openDB } from 'idb';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
  restoresMove, payload: { ...guard, items: [{ ...ref, expectedMountedResourceCd: null, resourceCd }] } });
const send = vi.fn<(op: PlanningBoardOperation) => Promise<Result>>();
const canSend = vi.fn<(op: PlanningBoardOperation) => Promise<boolean>>();
describe.each([false, true])('split=%s', writeSplitRecord => {
const create = (current = () => true) => createPlanningBoardOutbox('d', { writeSplitRecord, send, canSend, current, changed: vi.fn() });
const sentUndos = () => send.mock.calls.flatMap(([op]) =>
  op.operationType === 'overrides' && op.restoresMove ? op.payload.items : []);
let stored: OutboxData | undefined;
let board: Confirmed['board'];

beforeEach(() => {
  stored = undefined;
  board = base.board;
  const boards = new Map<string, unknown>();
  const get = async (key: string) => structuredClone(key === 'd' ? stored : boards.get(key));
  vi.mocked(openDB).mockResolvedValue({ get, close: vi.fn(), transaction: () => ({
    store: { get, delete: async (key: string) => boards.delete(key), put: async (data: OutboxData, key: string) => {
      if (key === 'd') stored = structuredClone(data);
      else boards.set(key, structuredClone(data));
    } }, done: Promise.resolve()
  }) } as unknown as Awaited<ReturnType<typeof openDB>>);
  vi.mocked(api.get).mockImplementation(async () => ({ data: structuredClone(board) }));
  vi.mocked(api.post).mockImplementation(async () => ({ data: { siteKey: 's', serverTime: Date.now(), times: {} } }));
  canSend.mockReset().mockResolvedValue(true);
  send.mockReset().mockImplementation(async op => {
    const cd = op.operationType === 'resource-move' ? op.payload.move.resourceCd
      : op.operationType === 'overrides' ? op.payload.items[0]!.resourceCd ?? 'X' : 'X';
    board = { ...board, items: [{ ...board.items[0]!, effectiveResourceCd: cd, alternateRank: 1000 + op.sequence }] };
    return { ...guard, items: board.items, restorePositions: { a: { before: 'hidden-' + op.sequence, after: null, sequence: 0 } } };
  });
});

it('uses the server neighbour after two queued orders', async () => {
  const box = create();
  await box.enqueue(order);
  await box.enqueue(order);
  await box.enqueue(move());
  await box.enqueue(undo());
  await box.replay();
  expect(sentUndos()).toMatchObject([{ restorePosition: { before: 'hidden-3' } }]);
});

it.each([[400, undefined], [409, 'STALE_PLANNING_BOARD_ITEM']])('uses the server neighbour after an order is rejected with %s', async (status, errorCode) => {
  const box = create();
  await box.enqueue(order);
  await box.enqueue({ ...input, operationType: 'overrides', moveKey: 'one',
    payload: { ...guard, items: [{ ...ref, expectedMountedResourceCd: null, resourceCd: 'Y' }] } });
  await box.enqueue(undo());
  send.mockRejectedValueOnce({ response: { status, data: { errorCode } } });
  board = { ...board, items: [{ ...board.items[0]!, alternateRank: 1005 }] };
  await box.replay();
  await box.replay();
  expect(sentUndos()).toMatchObject([{ restorePosition: { before: 'hidden-2' } }]);
});

it('keeps the neighbours this device saw when the move has no server position', async () => {
  const box = create();
  const seen = { before: 'seen', after: null, sequence: 0 };
  const request = undo('lost');
  await box.enqueue({ ...request, payload: { ...request.payload, items: [{ ...request.payload.items[0]!, restorePosition: seen }] } });
  await box.replay();
  expect(sentUndos()).toMatchObject([{ restorePosition: seen }]);
});

it('removes the stale position when the move is discarded', async () => {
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
  expect(pending[0].payload.items[0]).toHaveProperty('restorePosition', undefined);
});

it.each(['accepted', 'sending'])('recovers the pre-move position after reopening with the move %s', async state => {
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
  expect(sentUndos()).toMatchObject([{ restorePosition: { before: 'hidden-2' } }]);
});

it('corrects a stale undo enqueued after the order and move have drained', async () => {
  const box = create();
  await box.enqueue(order);
  await box.enqueue(move());
  await box.replay();
  expect((await box.read()).operations).toEqual([]);
  await box.enqueue({ ...undo(), board });
  await box.replay();
  expect(sentUndos()).toMatchObject([{ restorePosition: { before: 'hidden-2' } }]);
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
  expect(sentUndos().map(i => i.restorePosition?.before)).toEqual(['hidden-3', 'hidden-2', 'hidden-1']);
});

it('pairs two queued departures across hidden bars with their accepted positions after a source sort', async () => {
  const box = create();
  const ids = ['a', 'b', 'v', 'w'];
  const all = ids.map(itemId => ({ ...row('X', 1), itemId }));
  const local = { ...input, scheduleSource: 'general' as const, board: { ...board, items: all as typeof board.items } };
  const patches = (resourceCd: string) => ['b', 'a'].map(itemId => ({ ...ref, itemId, resourceCd, expectedMountedResourceCd: null }));
  const positions = { a: { before: 'hidden1', after: null, sequence: 0 }, b: { before: 'hidden2', after: 'hidden1', sequence: 0 } };
  const moved = all.map((item, i) => i < 2 ? { ...item, effectiveResourceCd: 'Y' } : item) as typeof board.items;
  send.mockResolvedValueOnce({ ...guard, items: moved.slice(0, 2), restorePositions: positions })
    .mockResolvedValueOnce({ ...guard, items: moved.slice(2).reverse() })
    .mockResolvedValueOnce({ ...guard, items: local.board.items });
  await box.enqueue({ ...local, operationType: 'overrides', targetIds: ['b','a'], moveKey: 'auto',
    payload: { ...guard, reorderSource: 'general', items: patches('Y') } });
  await box.enqueue({ ...order, ...local, targetIds: ['w','v'], payload: { ...order.payload, items: ['w','v'].map(itemId => ({ ...ref, itemId })) } });
  await box.enqueue({ ...local, operationType: 'overrides', targetIds: ['b','a'], restoresMove: 'auto',
    payload: { ...guard, items: patches('X') } });
  await box.enqueue({ ...order, ...local, targetIds: ids, payload: { ...order.payload, items: ids.map(itemId => ({ ...ref, itemId })) } });
  await box.replay();
  expect(sentUndos().map(i => i.restorePosition)).toEqual([positions.b, positions.a]);
  expect(send.mock.calls[3]![0].targetIds).toEqual(ids);
});

it('keeps the move anchor through a queued source sort and its undo', async () => {
  const box = create();
  const ids = ['v', 'w'];
  const local = { ...input, board: { ...board, items: [...board.items, ...ids.map(itemId => ({ ...board.items[0]!, itemId }))] } };
  const sort = (keys: string[]) => ({ ...order, ...local, targetIds: keys, payload: { ...order.payload, items: keys.map(itemId => ({ ...ref, itemId })) } });
  await box.enqueue({ ...move(), ...local });
  await box.enqueue(sort(['w', 'v']));
  await box.enqueue(sort(ids));
  await box.enqueue({ ...undo(), ...local });
  await box.replay();
  expect(send.mock.calls.map(([op]) => op.targetIds)).toEqual([['a'], ['w','v'], ids, ['a']]);
  expect(sentUndos()).toMatchObject([{ restorePosition: { before: 'hidden-1' } }]);
});
});
