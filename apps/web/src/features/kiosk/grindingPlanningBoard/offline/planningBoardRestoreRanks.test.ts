import { openDB } from 'idb';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../../../../api/http';
import { placementWrites } from '../planningBoardPlacementWrites';
import { planningBoardLaneBars } from '../sortGrindingPlanningBoardItems';

import { createPlanningBoardOutbox, project, scopeKey } from './planningBoardOutbox';
import { MAX_REBUILDS } from './planningBoardResolution';

import type { Confirmed, OutboxData, Result } from './planningBoardOutbox';
import type { ResourceOrderSnapshot } from '../planningBoardPageModel';
import type { PlanningBoardWrite } from '../usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardTestBar, PlanningBoardOperation, PlanningBoardOperationRequest } from '@raspi-system/shared-types';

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

const place = (resourceCd = 'Y', restore = false) => ({ ...input, operationType: 'placements' as const,
  ...(restore ? { restoresMove: 'key' } : { moveKey: 'key' }),
  payload: { ...(restore ? { restore: true as const } : {}), placements: [{ resourceCd, after: null, before: null,
    items: [{ ...ref, expectedMountedResourceCd: null, ...(restore ? { restoreRank: 900 } : {}) }] }] } });

function mixedQueue(destinationOnly: boolean) {
  vi.mocked(api.get).mockClear();
  const item = (itemId: string, cd: string, rank: number) => ({ ...base.board.items[0]!, itemId, effectiveResourceCd: cd, alternateRank: rank });
  const source = board = { ...base.board, items: [item('a', 'X', 1), item('b', 'X', 2), item('c', 'X', 3), item('d', 'Y', 1)] };
  const revisions = { X: 'x1', Y: 'y1' };
  const refs = (ids: string) => [...ids].map(itemId => ({ ...ref, itemId }));
  const placed = { ...place(), board: source };
  const legacy = {
    'resource-move': { ...move(), board: source, targetIds: [...'dba'],
      payload: { ...guard, move: { ...move().payload.move, itemId: 'b' }, items: refs('dba') } },
    'resource-order/bulk': { ...order, board: source, targetIds: [...'ad'], payload: { ...guard, resourceCd: 'Y', items: refs('ad') } },
    overrides: { ...input, board: source, targetIds: ['b'], operationType: 'overrides' as const,
      payload: { ...guard, items: [{ ...ref, itemId: 'b', alternateRank: 4 }] } }
  };
  send.mockImplementation(async op => {
    if (op.operationType === 'placements') {
      const moved = { ...item('a', 'Y', 1_000_000), itemRevision: 'v1', version: 1 };
      board = { ...source, items: [moved, ...source.items.slice(1)], laneRevisions: revisions };
      return { sourceRevision: 's', items: [moved], ...(destinationOnly ? { laneRevisions: { Y: 'y1' } } : {}) };
    }
    const sent = 'laneRevisions' in op.payload && op.payload.laneRevisions;
    if (!sent || Object.entries(sent).some(([key, rev]) => board.laneRevisions?.[key] !== rev)) {
      throw { response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_LANE' } } };
    }
    board = { ...project({ ...base, board }, [op]), laneRevisions: { X: 'x' + op.sequence, Y: 'y' + op.sequence } };
    return { sourceRevision: 's', items: board.items, laneRevisions: board.laneRevisions };
  });
  const orderOf = (saved: Confirmed['board']) => ['X', 'Y'].map(cd =>
    planningBoardLaneBars(cd, saved.items, saved.testBars, saved.registeredFseibans).map(i => i.itemId).join(''));
  return { placed, legacy, orderOf, revisions };
}

describe.each([true, false])('destination-only reply=%s', destinationOnly => {
  it.each([
    ['resource-move', ['c', 'dba']], ['resource-order/bulk', ['bc', 'ad']], ['overrides', ['cb', 'da']]
  ] as const)('drains offline placements then %s in order after reopening', async (type, wanted) => {
    const { placed, legacy, orderOf, revisions } = mixedQueue(destinationOnly);
    const box = create();
    canSend.mockResolvedValue(false);
    await box.enqueue(placed);
    await box.enqueue(legacy[type]);
    await box.replay();
    expect(send).not.toHaveBeenCalled();
    await box.close();
    canSend.mockResolvedValue(true);
    const reopened = create();
    await reopened.replay();
    const saved = await reopened.read();
    expect(saved.operations).toHaveLength(0);
    expect(send.mock.calls.map(([op]) => op.operationType)).toEqual(['placements', type]);
    expect(send.mock.calls[1]![0]).toMatchObject({ expected: { laneRevisions: revisions }, payload: { laneRevisions: revisions } });
    expect(orderOf(saved.bases[scopeKey(base)])).toEqual(wanted);
    expect(orderOf(board)).toEqual(wanted);
    expect(api.get).toHaveBeenCalledOnce();
  });
});

it('keeps both guards after the queue drains and advances consecutive legacy writes', async () => {
  const { placed, legacy, orderOf } = mixedQueue(true);
  const box = create();
  await box.enqueue(placed);
  await box.replay();
  expect((await box.read()).operations).toHaveLength(0);
  expect(api.get).not.toHaveBeenCalled();
  const reopened = create();
  const acknowledged = (await reopened.read()).bases[scopeKey(base)];
  const bulk = legacy['resource-order/bulk'];
  Object.assign(bulk.payload.items[0]!, { itemRevision: 'v1', overrideVersion: 1 });
  await reopened.enqueue({ ...legacy.overrides, board: acknowledged });
  await reopened.enqueue({ ...bulk, board: acknowledged });
  await reopened.replay();
  expect((await reopened.read()).operations).toHaveLength(0);
  expect(send.mock.calls.map(([op]) => op.operationType)).toEqual(['placements', 'overrides', 'resource-order/bulk']);
  expect(orderOf(board)).toEqual(['cb', 'ad']);
  expect(api.get).toHaveBeenCalledOnce();
});

it('keeps a source-only order behind a paused departure', async () => {
  const { placed, orderOf } = mixedQueue(false);
  const box = create();
  await box.enqueue(placed);
  await box.enqueue({ ...order, board: placed.board, targetIds: ['c', 'b'], payload: { ...order.payload,
    laneRevisions: { X: 'x' }, items: ['c', 'b'].map(itemId => ({ ...ref, itemId })) } });
  canSend.mockImplementation(async op => op.operationType !== 'placements');
  await create().replay();
  expect(send).not.toHaveBeenCalled();
  canSend.mockResolvedValue(true);
  await create().replay();
  expect((await create().read()).operations).toHaveLength(0);
  expect(send.mock.calls[1]![0].payload).toMatchObject({ laneRevisions: { X: 'x1' } });
  expect(orderOf(board)).toEqual(['cb', 'da']);
});

it('leaves a legacy write unsent when the placement read fails', async () => {
  const { placed, legacy } = mixedQueue(false);
  const box = create();
  await box.enqueue(placed);
  await box.enqueue(legacy.overrides);
  vi.mocked(api.get).mockRejectedValueOnce(new Error('offline'));
  await box.replay();
  expect(send).toHaveBeenCalledOnce();
  const [pending] = (await create().read()).operations;
  expect(pending).toMatchObject({ state: 'pending', payload: { laneRevisions: guard.laneRevisions } });
  expect(pending!.firstSentAt).toBeUndefined();
});

it.each(['X', 'Y'])('stops before legacy writes when another terminal reorders %s', async cd => {
  const { placed, legacy } = mixedQueue(true);
  const box = create();
  await box.enqueue(placed);
  await box.enqueue(legacy.overrides);
  await box.enqueue(legacy['resource-move']);
  vi.mocked(api.get).mockImplementationOnce(async () => ({ data: { ...board,
    laneRevisions: { ...board.laneRevisions, [cd]: 'external' },
    items: board.items.map(i => i.itemId === (cd === 'X' ? 'b' : 'd') ? { ...i, alternateRank: 2_000_000 } : i) } }));
  await box.replay();
  expect(send).toHaveBeenCalledOnce();
  expect((await box.read()).operations).toMatchObject([
    { state: 'conflict', conflict: { kind: 'version_conflict' } }, { state: 'pending' }
  ]);
});

it.each([true, false])('advances both versions and uses only the available restore data (positions=%s)', async positions => {
  const box = create();
  vi.mocked(api.get).mockClear();
  await box.enqueue(place());
  await box.enqueue(place('X', true));
  send.mockResolvedValueOnce({ sourceRevision: 's', items: [{ ...board.items[0]!, itemRevision: 'v1', version: 1 }],
    restorePositions: positions ? { a: { after: 'hidden', before: null, sequence: 0 } } : undefined });
  await box.replay();
  expect(api.get).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]![0].payload).toEqual({ restore: true, placements: [{
    resourceCd: 'X', after: positions ? 'hidden' : null, before: null,
    items: [{ itemId: 'a', itemRevision: 'v1', overrideVersion: 1, expectedMountedResourceCd: null, ...positions ? {} : { restoreRank: 900 } }]
  }] });
});

it('replays an old move unchanged before a placement after reopening', async () => {
  const box = create();
  await box.enqueue(move());
  await box.enqueue(place('X'));
  await create().replay();
  expect(send.mock.calls.map(([op]) => op.operationType)).toEqual(['resource-move', 'placements']);
  expect(send.mock.calls[0]![0].payload).toEqual(move().payload);
});

it('waits for a pending anchor and advances its renumbered neighbour before sending', async () => {
  const box = create();
  const b = { ...board.items[0]!, itemId: 'b' };
  const source = { ...board, items: [...board.items, b] };
  await box.enqueue({ ...place(), board: source });
  await box.enqueue({ ...input, board: source, targetIds: ['b'], operationType: 'placements', payload: { placements: [
    { resourceCd: 'Y', after: 'a', before: null, items: [{ ...ref, itemId: 'b', expectedMountedResourceCd: null }] }
  ] } });
  const { operations } = await box.read();
  expect(operations[1]!.dependencyIds).toContain(operations[0]!.operationId);
  send.mockResolvedValueOnce({ sourceRevision: 's', items: [source.items[0]!, { ...b, itemRevision: 'b2', version: 2 }],
    previousItemRevisions: { b: 'v0' } });
  await box.replay();
  expect(send.mock.calls[1]![0].payload).toMatchObject({ placements: [{ after: 'a', items: [{ itemRevision: 'b2', overrideVersion: 2 }] }] });
});

const testBar = (id: string, alternateRank: number, version = 1) => ({
  kind: 'test', itemId: 'test:' + id, itemRevision: 'test:' + id + ':' + version, version, sequence: 1,
  resourceCd: 'Y', alternateRank, isCompleted: false, deletedAt: null
}) as GrindingPlanningBoardTestBar;

const createTest = (tempId: string, after?: string) => ({ ...input, board, targetIds: ['test:' + tempId],
  operationType: 'test-bar/create' as const, payload: { ...guard, resourceCd: 'Y', tempId, minutes: 30,
    afterItem: after ? { ...ref, itemId: after } : undefined } });

it('replays bulk, pinned placement, test minutes and alternate checks after reopening', async () => {
  const box = create();
  const source = board = { ...base.board, registeredFseibans: ['S'], testBars: [testBar('t', 100)] };
  const key = JSON.stringify(['S', 'part', 'product', 'Y']);
  await box.enqueue({ ...order, board: source });
  await box.enqueue({ ...place(), board: source, payload: { placements: [{ ...place().payload.placements[0]!,
    before: 'test:t', items: [{ ...ref, expectedMountedResourceCd: null, orderPinned: true }] }] } });
  await box.enqueue({ ...input, board: source, targetIds: ['test:t'], operationType: 'test-bar/minutes',
    payload: { ...guard, laneRevisions: { Y: 'y' }, id: 't', minutes: 45, expectedVersion: 1 } });
  await box.enqueue({ ...input, board: source, targetIds: [], operationType: 'seiban-checks', payload: {
    process: 'grinding', sourceRevision: 's', uncheckedFseibans: [], expectedUncheckedFseibans: [],
    alternateChange: { keys: [key], checked: true } } });
  await box.close();
  const reopened = create();
  send.mockImplementation(async op => {
    if (op.operationType === 'resource-order/bulk') {
      board = { ...source, items: [{ ...source.items[0]!, itemRevision: 'bulk', version: 1 }], laneRevisions: { X: 'x1', Y: 'y1' } };
    } else if (op.operationType === 'placements') {
      board = { ...board, items: [{ ...board.items[0]!, itemRevision: 'pin', version: 2, orderPinned: true,
        effectiveResourceCd: 'Y', alternateRank: 50 }], laneRevisions: { X: 'x2', Y: 'y2' } };
      return { sourceRevision: 's', items: board.items };
    }
    return { ...board, ...(op.operationType === 'seiban-checks' ? { seibanOrder: ['S'], uncheckedFseibans: [], alternatePartKeys: [key] } : {}) };
  });
  await reopened.replay();
  expect(send.mock.calls.map(([op]) => op.operationType)).toEqual(['resource-order/bulk','placements','test-bar/minutes','seiban-checks']);
  expect(send.mock.calls[1]![0].payload).toMatchObject({ placements: [{ items: [{ orderPinned: true, itemRevision: 'bulk', overrideVersion: 1 }] }] });
  expect(send.mock.calls[2]![0].payload).toMatchObject({ laneRevisions: { Y: 'y2' } });
  expect(send.mock.calls[3]![0].payload).toMatchObject({ expectedAlternatePartKeys: [], expectedSeibanOrder: ['S'] });
  const data = await reopened.read();
  expect(data.operations).toHaveLength(0);
  expect(data.bases[scopeKey(base)]!.items[0]!.orderPinned).toBe(true);
});

it.each(['own', 'other', 'mismatch', 'legacy'])('guards a queued test edit after a placement returns one rank revision (%s)', async change => {
  const previousItemRevisions: Record<string, string> = {};
  if (change === 'own' || change === 'mismatch') previousItemRevisions['test:t'] = change === 'own' ? 'test:t:1' : 'other';
  const box = create();
  await box.enqueue(createTest('local-t'));
  send.mockResolvedValueOnce({ ...guard, items: [], testBar: testBar('t', 1), testBars: [testBar('t', 1)] });
  await box.replay();
  send.mockClear();
  board = { ...board, testBars: [testBar('t', 1)] };
  await box.enqueue({ ...place(), board, payload: { placements: [{ ...place().payload.placements[0]!, before: 'test:t' }] } });
  await box.enqueue({ ...input, board, targetIds: ['test:t'], operationType: 'test-bar/minutes',
    payload: { ...guard, laneRevisions: { Y: 'y' }, id: 't', minutes: 45, expectedVersion: 1 } });
  send.mockImplementationOnce(async () => {
    board = { ...board, items: [{ ...board.items[0]!, effectiveResourceCd: 'Y', alternateRank: 100_000 }],
      testBars: [testBar('t', 200_000, 2)], laneRevisions: { X: 'x1', Y: 'y1' } };
    return { ...board, previousItemRevisions: change === 'legacy' ? undefined : previousItemRevisions };
  });
  await box.replay();
  expect((await box.read()).testBarIds?.['local-t']?.serverVersion).toBe(change === 'own' ? 2 : 1);
  if (change === 'own') expect(send.mock.calls[1]![0].payload).toMatchObject({ expectedVersion: 2, laneRevisions: { Y: 'y1' } });
  else {
    expect(send).toHaveBeenCalledOnce();
    expect((await box.read()).operations).toMatchObject([{ state: 'conflict', payload: { expectedVersion: 1 } }]);
  }
});

it('resolves a queued neighbour and a later undo after a local create', async () => {
  const box = create();
  const tempId = 'local-1', id = 'test:' + tempId;
  await box.enqueue({ ...input, targetIds: [id], operationType: 'test-bar/create',
    payload: { ...guard, tempId, resourceCd: 'Y', minutes: 30 } });
  const queued = place();
  await box.enqueue({ ...queued, payload: { placements: [{ ...queued.payload.placements[0]!, after: id }] } });
  const { operations } = await box.read();
  expect(operations[1]!.dependencyIds).toContain(operations[0]!.operationId);
  const bar = testBar('server', 1);
  send.mockResolvedValueOnce({ ...guard, items: [], testBar: bar, testBars: [bar] })
    .mockResolvedValueOnce({ ...guard, items: [] });
  await box.replay();
  expect(send.mock.calls[1]![0].payload).toMatchObject({ placements: [{ after: bar.itemId }] });
  const restore = place('Y', true);
  await box.enqueue({ ...restore, restoreRuns: [{ resourceCd: 'Y', itemIds: ['a'], after: null, before: id }],
    payload: { restore: true, placements: [{ ...restore.payload.placements[0]!, before: id }] } });
  expect((await box.read()).operations[0]).toMatchObject({ payload: { placements: [{ before: bar.itemId }] }, restoreRuns: [{ before: bar.itemId }] });
});

function anchored(after: string | null, before: string | null, restore = false) {
  const request = place('Y', restore);
  return { ...request, board, payload: { ...request.payload, placements: [{ ...request.payload.placements[0]!, after, before }] },
    restoreRuns: restore ? [{ resourceCd: 'Y', itemIds: ['a'], after, before }] : undefined };
}

describe.each(['rejected', 'expired', 'unconfirmed', 'rebuild limit', 'delete'])('create removed by %s', reason => {
  it.each(['before', 'after', 'between'].flatMap(side => [false, true].map(restore => ({ side, restore }))))(
    'keeps the $side slot (undo=$restore)', async ({ side, restore }) => {
      const box = create();
      const rows = ['b', 'c'].map((itemId, i) => ({ ...board.items[0]!, itemId, effectiveResourceCd: 'Y', alternateRank: 10 + i }));
      board = { ...board, items: [...board.items, ...rows] };
      const ids = side === 'between' ? ['local-t', 'local-u'] : ['local-t'];
      for (const id of ids) await box.enqueue(createTest(id, side === 'between' ? 'b' : side === 'after' ? 'c' : undefined));
      if (reason === 'delete') {
        for (const id of ids) await box.enqueue({ ...input, board, operationType: 'test-bar/delete', targetIds: ['test:' + id],
          payload: { ...guard, id, expectedVersion: 1 } });
        const bars = ids.map((_, i) => testBar('saved-' + i, side === 'after' ? 12 : side === 'between' ? 11 - i : 1));
        const items = rows.map((item, i) => ({ ...item, alternateRank: side === 'between' ? 9 + 3 * i : item.alternateRank }));
        bars.forEach((bar, i) => send.mockResolvedValueOnce({ ...guard, items, testBar: bar, testBars: bars.slice(0, i + 1) }));
        bars.forEach((bar, i) => send.mockResolvedValueOnce({ ...guard, items, testBar: { ...bar, deletedAt: 'now' }, testBars: bars.slice(i + 1) }));
      }
      const t = 'test:local-t';
      await box.enqueue(anchored(side === 'before' ? null : side === 'between' ? 'test:local-u' : t, side === 'after' ? null : t, restore));
      await box.close();
      if (reason !== 'delete') for (const op of stored!.operations.filter(o => o.operationType === 'test-bar/create')) {
        Object.assign(op, reason === 'expired' ? { state: 'sending', firstSentAt: 1 }
          : reason === 'unconfirmed' ? { state: 'failed', error: '未確認の応答', unreadableCount: 10 }
          : reason === 'rebuild limit' ? { state: 'conflict', rebuildCount: MAX_REBUILDS } : { state: 'failed', error: '400' });
      }
      const reopened = create();
      canSend.mockImplementation(async op => op.operationType !== 'placements');
      await reopened.replay();
      const expected = { after: side === 'before' ? null : side === 'between' ? 'b' : 'c',
        before: side === 'after' ? null : side === 'between' ? 'c' : 'b' };
      const pending = (await reopened.read()).operations;
      expect(pending).toMatchObject([{ payload: { placements: [expected] } }]);
      if (restore) expect(pending[0]!.restoreRuns).toMatchObject([expected]);
      canSend.mockResolvedValue(true);
      await reopened.replay();
      expect(send.mock.calls.at(-1)?.[0]).toMatchObject({ operationType: 'placements', payload: { placements: [expected] } });
    });
});

it.each([false, true])('allows two null anchors only when the remaining lane is empty (empty=%s)', async empty => {
  const box = create();
  await box.enqueue(createTest('local-t'));
  await box.enqueue(anchored(null, 'test:local-t'));
  send.mockRejectedValueOnce({ response: { status: 400 } });
  await box.replay();
  if (!empty) board = { ...board, items: [...board.items, { ...board.items[0]!, itemId: 'new', effectiveResourceCd: 'Y' }] };
  canSend.mockImplementation(async op => op.operationType !== 'placements');
  await box.replay();
  if (!empty) expect((await box.read()).operations).toMatchObject([{ state: 'conflict' }]);
  canSend.mockResolvedValue(true);
  await box.replay();
  if (empty) expect(send.mock.calls[1]?.[0].payload).toMatchObject({ placements: [{ after: null, before: null }] });
  else expect(send).toHaveBeenCalledOnce();
});

it('retries the identical placement and operation ID after losing the first response', async () => {
  const box = create();
  await box.enqueue(createTest('local-t'));
  await box.enqueue(anchored(null, 'test:local-t', true));
  const bar = testBar('saved', 1);
  send.mockResolvedValueOnce({ ...guard, items: [], testBar: bar, testBars: [bar] }).mockRejectedValueOnce(new Error('network'));
  await box.replay();
  const first = structuredClone(send.mock.calls[1]![0]);
  expect(first.payload).toMatchObject({ placements: [{ before: bar.itemId }] });
  await box.close();
  stored!.operations[0]!.retryAt = 0;
  await create().replay();
  expect(send.mock.calls[2]![0].operationId).toBe(first.operationId);
  expect(send.mock.calls[2]![0].payload).toEqual(first.payload);
});

it('rebuilds reversed placement anchors after a 409 with a new ID and the same time', async () => {
  const box = create();
  const rows = ['b','c','d'].map((itemId, i) => ({ ...board.items[0]!, itemId, effectiveResourceCd: 'Y', alternateRank: i + 1 }));
  const source = { ...board, items: [...board.items, ...rows] };
  await box.enqueue({ ...place(), board: source, payload: { placements: [{ ...place().payload.placements[0]!, after: 'b', before: 'c' }] } });
  board = { ...source, testBars: [testBar('t', 2)], items: source.items.map(i => i.itemId === 'c' ? { ...i, alternateRank: 0 } : i) };
  send.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_ANCHOR' } } });
  await box.replay();
  await box.replay();
  const [first, second] = send.mock.calls.map(([op]) => op);
  expect(second!.operationId).not.toBe(first!.operationId);
  expect(second!.stamp).toEqual(first!.stamp);
  expect(second!.payload).toMatchObject({ placements: [{ after: 'b', before: 'test:t' }] });
});

it.each([['place','a','completed'], ['place','a','moved'], ['place','b','completed'], ['drop','a','completed'], ['drop','a','moved'], ['drop','b','completed']])(
  'sends a correction only with the bar moved to another machine, also on undo (%s, %s %s elsewhere)', async (route, id, change) => {
  const rows = ['b','c','d'].map((itemId, i) => ({ ...board.items[0]!, itemId, effectiveResourceCd: 'Y', alternateRank: i + 1 }));
  const source = { ...board, items: [...board.items, ...rows] };
  const queued: PlanningBoardWrite[] = [];
  const origin: ResourceOrderSnapshot = { resourceCd: 'X', itemIds: ['a'] };
  // The screen shows b after c and d, so its rank follows with the move.
  const writes = placementWrites(write => { queued.push(write); return true; }, { current: source.items }, [], [], true, ['placements']);
  const shown = ['c','a','d','b'];
  if (route === 'drop') writes.drop(source.items[0]!, { resourceCd: 'Y', itemIds: shown }, origin, vi.fn(), vi.fn());
  else writes.place({ label: '資源CD', itemIds: ['a'], seibans: [], apply: d => d, save: vi.fn(), localRequest: { operationType: 'resource-move', moveKey: 'one',
    payload: { ...guard, move: { ...ref, expectedMountedResourceCd: null, resourceCd: 'Y' }, items: shown.map(itemId => ({ ...ref, itemId })) } } }, origin);
  queued[0]!.onSaved!({}, new Map());
  const sent = (op: PlanningBoardOperationRequest) => op.operationType === 'placements' ? op.payload.placements.flatMap(g => g.items.map(i => i.itemId)).sort() : [];
  for (const op of [queued[0]!.localRequest!, origin.undoPlacement!]) {
    expect(sent(op)).toEqual(['a','b']);
    stored = undefined;
    send.mockClear();
    const box = create();
    const at = op === origin.undoPlacement ? { ...source, items: source.items.map(i => i.itemId === 'a' ? { ...i, effectiveResourceCd: 'Y', alternateRank: 1.5 } : i) } : source;
    await box.enqueue({ ...input, ...op, board: at, targetIds: ['a','b'] });
    board = { ...at, items: at.items.map(i => i.itemId !== id ? i
      : { ...i, itemRevision: 'other', ...change === 'moved' ? { effectiveResourceCd: 'Z', alternateRank: 1 } : { isCompleted: true } }) };
    send.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_ITEM' } } });
    await box.replay();
    await box.replay();
    expect(send.mock.calls.slice(1).flatMap(([next]) => sent(next))).toEqual(id === 'a' ? [] : ['a']);
  }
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
