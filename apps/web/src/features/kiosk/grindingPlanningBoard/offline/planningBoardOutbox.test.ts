import { openDB } from 'idb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createPlanningBoardOutbox, PlanningBoardOutboxPreconditionError, project, scopeKey } from './planningBoardOutbox';

import type { Confirmed, OutboxData } from './planningBoardOutbox';
import type { PlanningBoardOperation } from '@raspi-system/shared-types';

vi.mock('idb', () => ({ openDB: vi.fn() }));

const base = { devicePartition: 'd', siteKey: 's', plant: 'sendai', scheduleSource: 'both', category: 'grinding',
  board: { siteKey: 's', sourceRevision: 'v1', items: [{ itemId: 'a', itemRevision: 'r1' }] } } as unknown as Confirmed;
const rank = (id = 'a', lane = 'x') => ({ ...base, targetIds: [id], operationType: 'rank' as const,
  payload: { sourceRevision: 'v1', itemId: id, itemRevision: 'r1', laneRevisions: { [lane]: 'l1' }, alternateRank: 3 } });
const result = { sourceRevision: 'v2', laneRevisions: { x: 'l2' }, items: [{ itemId: 'a', itemRevision: 'r2', version: 2 }] };
const send = vi.fn();
const changed = vi.fn();
const canSend = vi.fn();
const current = vi.fn();
const create = () => createPlanningBoardOutbox('d', { send, changed, canSend, current });
let stored: OutboxData | undefined;
let quota: boolean;

beforeEach(() => {
  vi.useFakeTimers();
  stored = undefined;
  quota = false;
  send.mockReset().mockResolvedValue(result);
  changed.mockReset();
  canSend.mockReset().mockResolvedValue(true);
  current.mockReset().mockReturnValue(true);
  const get = async () => structuredClone(stored);
  vi.mocked(openDB).mockResolvedValue({ get, transaction() {
    let staged: OutboxData;
    let aborted = false;
    return { store: { get, put: async (data: OutboxData) => { staged = structuredClone(data); } },
      abort() { aborted = true; },
      get done() {
        if (quota) return Promise.reject(new DOMException('full', 'QuotaExceededError'));
        if (!aborted) stored = staged;
        return Promise.resolve();
      } };
  } } as unknown as Awaited<ReturnType<typeof openDB>>);
});
afterEach(() => { vi.useRealTimers(); });

it('publishes only after durable acceptance and leaves earlier operations intact on quota failure', async () => {
  const box = create();
  await box.enqueue(rank());
  quota = true;
  await expect(box.enqueue(rank())).rejects.toMatchObject({ name: 'QuotaExceededError' });
  expect((await box.read()).operations).toHaveLength(1);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
});

it('projects the pin with the pending bulk rank', async () => {
  const box = create();
  const items = [{ itemId: 'a', itemRevision: 'r1', orderPinned: true }];
  await box.enqueue({ ...base, targetIds: ['a'], operationType: 'resource-order/bulk',
    payload: { sourceRevision: 'v1', resourceCd: 'x', laneRevisions: { x: 'l1' }, items } });
  expect(project(base, (await box.read()).operations).items[0]).toMatchObject({ alternateRank: 1, orderPinned: true });
});

it('reopens an ambiguous send with identical id and body and serializes simultaneous replay', async () => {
  const box = create();
  await box.enqueue(rank());
  await box.enqueue(rank());
  send.mockRejectedValueOnce({ response: { status: 503 } });
  await box.replay();
  await box.replay();
  expect(send).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1000);
  await Promise.all([create().replay(), box.replay()]);
  expect(send).toHaveBeenCalledTimes(3);
  const requests = send.mock.calls.map(([op]) => op as PlanningBoardOperation);
  expect(requests[1].operationId).toBe(requests[0].operationId);
  expect(requests[1].payload).toEqual(requests[0].payload);
  expect(requests[2].payload).toMatchObject({ sourceRevision: 'v2', itemRevision: 'r2', overrideVersion: 2, laneRevisions: { x: 'l2' } });
  const data = await box.read();
  expect(data.operations).toEqual([]);
  expect(Object.values(data.bases)[0].items[0].itemRevision).toBe('r2');
});

it.each([['version_conflict', 'conflict'], ['business_error', 'failed'], ['operation_id_reused', 'failed']])(
  'holds %s and dependent operations while allowing independent lanes', async (kind, state) => {
    const box = create();
    await box.enqueue(rank());
    await box.enqueue(rank('b'));
    await box.enqueue(rank('c', 'z'));
    send.mockRejectedValueOnce({ response: { status: 409, data: { details: { conflict: { kind } } } } });
    await box.replay();
    await box.replay();
    expect(send).toHaveBeenCalledTimes(2);
    expect((await box.read()).operations.map(o => o.state)).toEqual([state, 'pending']);
  });

it('checks permission before sending and keeps the recovery base if acknowledgement cannot commit', async () => {
  const box = create();
  await box.enqueue(rank());
  canSend.mockResolvedValueOnce(false);
  await box.replay();
  expect(send).not.toHaveBeenCalled();
  send.mockImplementationOnce(async () => { quota = true; return result; });
  await expect(box.replay()).rejects.toThrow();
  const data = await box.read();
  expect(data.operations[0].state).toBe('sending');
  expect(Object.values(data.bases)[0].sourceRevision).toBe('v1');
});

it('does not replace unrelated expectations or resend an ambiguous operation outside the ledger window', async () => {
  const box = create();
  await box.enqueue(rank());
  await box.enqueue(rank('b', 'y'));
  send.mockResolvedValueOnce(result).mockRejectedValueOnce(new Error('disconnect'));
  await box.replay();
  const [unknown] = (await box.read()).operations;
  expect(unknown.payload).toEqual(rank('b', 'y').payload);
  canSend.mockClear().mockResolvedValue(false);
  vi.advanceTimersByTime(30 * 86_400_000);
  await box.replay();
  expect(send).toHaveBeenCalledTimes(2);
  expect((await box.read()).operations[0]).toMatchObject({ state: 'failed', error: '再送期限超過', operationId: unknown.operationId });
  expect(canSend).not.toHaveBeenCalled();
});

it('keeps the query of the original pending base across filter changes', async () => {
  const box = create();
  const input = { ...rank(), completionFilter: 'all', dueSource: 'excel' };
  await box.enqueue(input);
  await box.enqueue({ ...input, completionFilter: 'completed', dueSource: 'scaw' });
  const data = await box.read();
  expect(data.baseQueries?.[scopeKey(base)]).toEqual({ view: base.board.view, completionFilter: 'all', dueSource: 'excel' });
  expect(data.operations[0]).not.toHaveProperty('completionFilter');
});

it('rejects invalid bases before persistence with a distinct precondition error', async () => {
  const box = create();
  const input = rank();
  for (const patch of [{ devicePartition: 'other' }, { siteKey: 'other' },
    { board: { ...base.board, nextCursor: 'more' } }, { payload: { ...input.payload, laneRevisions: {} } }]) {
    await expect(box.enqueue({ ...input, ...patch })).rejects.toBeInstanceOf(PlanningBoardOutboxPreconditionError);
  }
  expect(changed).not.toHaveBeenCalled();
});

it('keeps the original pin expectations for a lane neighbour returned without a prior guard', async () => {
  const box = create();
  await box.enqueue({ ...base, targetIds: ['a', 'b'], operationType: 'resource-order',
    payload: { ...rank().payload, targetItemId: 'b', targetItemRevision: 'r1', placement: 'before' } });
  const item = { itemId: 'c', itemRevision: 'old', overrideVersion: 1 };
  await box.enqueue({ ...base, targetIds: ['c'], operationType: 'pins',
    payload: { sourceRevision: 'v1', items: [item], pinned: true } });
  send.mockResolvedValueOnce({ ...result, items: [...result.items, { itemId: 'c', itemRevision: 'new', version: 2 }] });
  await box.replay();
  expect(send.mock.calls[1][0].payload.items).toEqual([item]);
  expect(send.mock.calls[1][0].expected.items).toEqual([item]);
});

it('keeps only resources in the saved board or its existing test bars', async () => {
  const box = create();
  const bars = ['x', 'y', 'z'].map(resourceCd => ({ resourceCd, itemId: resourceCd }));
  const board = { ...base.board, resources: ['x'], testBars: [bars[1]] } as unknown as Confirmed['board'];
  await box.enqueue({ ...rank(), board });
  send.mockResolvedValueOnce({ ...result, testBars: bars });
  await box.replay();
  expect((await box.read()).bases[scopeKey(base)].testBars).toEqual(bars.slice(0, 2));
});

it('does not count a cancelled send as an attempt', async () => {
  const box = create();
  await box.enqueue(rank());
  current.mockReturnValue(false);
  await box.replay();
  expect((await box.read()).operations[0]).toMatchObject({ state: 'pending', attempts: 0 });
  expect(send).not.toHaveBeenCalled();
});

it('advances same-lane consecutive relative reorders only when neighbours changed solely by one rank step', async () => {
  const box = create();
  const board = {
    ...base.board,
    items: [
      { itemId: 'a', itemRevision: 'ra1', version: 1, alternateRank: 1, orderPinned: false },
      { itemId: 'b', itemRevision: 'rb1', version: 1, alternateRank: 2, orderPinned: false },
      { itemId: 'z', itemRevision: 'rz1', version: 1, alternateRank: 3, orderPinned: false },
      { itemId: 'w', itemRevision: 'rw1', version: 1, alternateRank: 4, orderPinned: false }
    ]
  } as unknown as Confirmed['board'];
  await box.enqueue({ ...base, board, targetIds: ['a', 'b', 'z', 'w'], operationType: 'resource-order',
    payload: { sourceRevision: 'v1', laneRevisions: { x: 'l1' }, itemId: 'b', itemRevision: 'rb1', overrideVersion: 1,
      targetItemId: 'a', targetItemRevision: 'ra1', targetOverrideVersion: 1, placement: 'before' } });
  await box.enqueue({ ...base, board, targetIds: ['a', 'b', 'z', 'w'], operationType: 'resource-order',
    payload: { sourceRevision: 'v1', laneRevisions: { x: 'l1' }, itemId: 'z', itemRevision: 'rz1', overrideVersion: 1,
      targetItemId: 'w', targetItemRevision: 'rw1', targetOverrideVersion: 1, placement: 'after' } });
  send.mockResolvedValueOnce({
    sourceRevision: 'v2', laneRevisions: { x: 'l2' },
    items: [
      { itemId: 'b', itemRevision: 'rb2', version: 2, alternateRank: 1, orderPinned: false },
      { itemId: 'a', itemRevision: 'ra2', version: 2, alternateRank: 2, orderPinned: false },
      // z changed only by one rank step -> safe to advance
      { itemId: 'z', itemRevision: 'rz2', version: 2, alternateRank: 4, orderPinned: false },
      // w also had orderPinned changed by another terminal -> must NOT advance
      { itemId: 'w', itemRevision: 'rw2', version: 2, alternateRank: 3, orderPinned: true }
    ]
  });
  await box.replay();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].payload).toMatchObject({
    sourceRevision: 'v2', laneRevisions: { x: 'l2' },
    itemRevision: 'rz2', overrideVersion: 2,
    targetItemRevision: 'rw1', targetOverrideVersion: 1
  });
});

it('marks malformed server responses as failed without infinite retries', async () => {
  const box = create();
  await box.enqueue(rank());
  send.mockResolvedValueOnce({ sourceRevision: 'v2' });
  await box.replay();
  expect((await box.read()).operations[0]).toMatchObject({ state: 'failed', error: '未確認の応答' });
  await box.replay();
  expect(send).toHaveBeenCalledTimes(1);
});

it('advances proven item expectations and recovery bases across overlapping scheduleSource scopes', async () => {
  const box = create();
  const bothBoard = { ...base.board, sourceRevision: 'v1', laneRevisions: { x: 'l1' },
    items: [{ itemId: 'a', itemRevision: 'r1', version: 1, alternateRank: 1 }] } as unknown as Confirmed['board'];
  const generalScope = { ...base, scheduleSource: 'general' as const, board: bothBoard };
  await box.enqueue({ ...base, board: bothBoard, targetIds: ['a'], operationType: 'rank',
    payload: { sourceRevision: 'v1', itemId: 'a', itemRevision: 'r1', overrideVersion: 1, laneRevisions: { x: 'l1' }, alternateRank: 2 } });
  await box.enqueue({ ...generalScope, targetIds: ['a'], operationType: 'pins',
    payload: { sourceRevision: 'v1', items: [{ itemId: 'a', itemRevision: 'r1', overrideVersion: 1 }], pinned: true } });
  send.mockResolvedValueOnce({
    sourceRevision: 'v2', laneRevisions: { x: 'l2' },
    items: [{ itemId: 'a', itemRevision: 'r2', version: 2, alternateRank: 2 }]
  });
  await box.replay();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].payload).toMatchObject({
    sourceRevision: 'v2',
    items: [{ itemId: 'a', itemRevision: 'r2', overrideVersion: 2 }]
  });
  expect((await box.read()).bases[scopeKey(generalScope)].items[0]).toMatchObject({ itemRevision: 'r2', version: 2 });
});

it('advances test-bar revisions shifted solely by a preceding relative reorder in a mixed lane', async () => {
  const box = create();
  const board = {
    ...base.board,
    resources: ['x'],
    items: [
      { itemId: 'a', itemRevision: 'ra1', version: 1, alternateRank: 1 },
      { itemId: 'b', itemRevision: 'rb1', version: 1, alternateRank: 3 }
    ],
    testBars: [
      { kind: 'test', itemId: 'test:1', itemRevision: 'rt1', version: 1, resourceCd: 'x', alternateRank: 2, minutes: 30 }
    ]
  } as unknown as Confirmed['board'];
  await box.enqueue({ ...base, board, targetIds: ['a', 'b', 'test:1'], operationType: 'resource-order',
    payload: { sourceRevision: 'v1', laneRevisions: { x: 'l1' }, itemId: 'b', itemRevision: 'rb1', overrideVersion: 1,
      targetItemId: 'a', targetItemRevision: 'ra1', targetOverrideVersion: 1, placement: 'before' } });
  await box.enqueue({ ...base, board, targetIds: ['b', 'a', 'test:1'], operationType: 'resource-order/bulk',
    payload: { sourceRevision: 'v1', resourceCd: 'x', laneRevisions: { x: 'l1' }, items: [
      { itemId: 'b', itemRevision: 'rb1', overrideVersion: 1 },
      { itemId: 'test:1', itemRevision: 'rt1', overrideVersion: 1 },
      { itemId: 'a', itemRevision: 'ra1', overrideVersion: 1 }
    ] } });
  send.mockResolvedValueOnce({
    sourceRevision: 'v2', laneRevisions: { x: 'l2' },
    items: [
      { itemId: 'b', itemRevision: 'rb2', version: 2, alternateRank: 1 },
      { itemId: 'a', itemRevision: 'ra2', version: 2, alternateRank: 2 }
    ],
    testBars: [
      { kind: 'test', itemId: 'test:1', itemRevision: 'rt2', version: 2, resourceCd: 'x', alternateRank: 3, minutes: 30 }
    ]
  });
  await box.replay();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].payload.items).toEqual([
    { itemId: 'b', itemRevision: 'rb2', overrideVersion: 2 },
    { itemId: 'test:1', itemRevision: 'rt2', overrideVersion: 2 },
    { itemId: 'a', itemRevision: 'ra2', overrideVersion: 2 }
  ]);
});
