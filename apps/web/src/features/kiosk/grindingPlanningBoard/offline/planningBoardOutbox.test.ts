import { boardTarget, movedBoardIds } from '@raspi-system/shared-types';
import { openDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { postClientLogs } from '../../../../api/domains/clients';
import { api } from '../../../../api/http';
import { keepReadFields } from '../planningBoardPieceOps';
import { planningBoardLaneBars } from '../sortGrindingPlanningBoardItems';

import { createPlanningBoardOutbox, PlanningBoardOutboxPreconditionError, project, scopeKey } from './planningBoardOutbox';
import { openOutbox } from './planningBoardOutboxRecord';

import type { Confirmed, OutboxData } from './planningBoardOutbox';
import type { GrindingPlanningBoardItem, PlanningBoardOperation } from '@raspi-system/shared-types';

vi.mock('../../../../api/domains/clients', () => ({ postClientLogs: vi.fn(async () => undefined) }));
vi.mock('../../../../api/http', () => ({ api: { get: vi.fn(), post: vi.fn() } }));

vi.mock('idb', () => ({ openDB: vi.fn() }));
vi.mock('./planningBoardOutboxCheck.worker?worker&inline', () => ({ default: class {
  constructor() { return new Worker('check'); }
} }));

const base = { devicePartition: 'd', siteKey: 's', plant: 'sendai', scheduleSource: 'both', category: 'grinding',
  board: { siteKey: 's', sourceRevision: 'v1', items: [{ itemId: 'a', itemRevision: 'r1' }] } } as unknown as Confirmed;
const rank = (id = 'a', lane = 'x') => ({ ...base, targetIds: [id], operationType: 'rank' as const,
  payload: { sourceRevision: 'v1', itemId: id, itemRevision: 'r1', laneRevisions: { [lane]: 'l1' }, alternateRank: 3 } });
const result = { sourceRevision: 'v2', laneRevisions: { x: 'l2' }, items: [{ itemId: 'a', itemRevision: 'r2', version: 2 }] };
const send = vi.fn();
const changed = vi.fn();
const canSend = vi.fn();
const current = vi.fn();
describe.each([false, true])('split=%s', writeSplitRecord => {
let boards = new Map<string, unknown>();
let boardWrites = 0;
let boardReads = 0;
const transaction = vi.fn();
const create = (split = writeSplitRecord) => createPlanningBoardOutbox('d', { writeSplitRecord: split, send, changed, canSend, current });
let stored: OutboxData | undefined;
let quota: boolean;
let marker: string | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  stored = undefined;
  boards = new Map();
  boardWrites = boardReads = 0;
  vi.mocked(api.get).mockResolvedValue({ data: { registeredFseibans: [], laneRevisions: { x: 'l2' }, ...base.board, category: base.category } });
  vi.mocked(api.post).mockImplementation(async () => ({ data: { siteKey: 's', serverTime: Date.now(), times: {} } }));
  quota = false;
  send.mockReset().mockResolvedValue(result);
  changed.mockReset();
  canSend.mockReset().mockResolvedValue(true);
  current.mockReset().mockReturnValue(true);
  marker = undefined;
  const get = async (key: string) => {
    if (key.startsWith('outbox-board:')) boardReads++;
    const value = key === 'd' ? stored : key === 'outbox-version:d' ? marker : boards.get(key);
    if (value instanceof DOMException) throw value;
    return structuredClone(value);
  };
  vi.mocked(openDB).mockResolvedValue({ get, transaction() {
    transaction();
    const next = new Map(boards);
    let staged = stored, stagedMarker = marker;
    let aborted = false;
    return { store: { get, getKey: async (key: string) => boards.has(key) ? key : undefined, delete: async (key: string) => next.delete(key), put: async (data: OutboxData | string, key: string) => {
        if (key.startsWith('outbox-board:')) { boardWrites++; next.set(key, structuredClone(data)); return; }
        if (typeof data === 'string') stagedMarker = data; else staged = structuredClone(data);
      } },
      abort() { aborted = true; },
      get done() {
        if (quota && staged !== stored) return Promise.reject(new DOMException('full', 'QuotaExceededError'));
        if (!aborted) { stored = staged; marker = stagedMarker; boards = next; }
        return Promise.resolve();
      } };
  } } as unknown as Awaited<ReturnType<typeof openDB>>);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('reopens pending and accepted boards without rewriting unchanged rows', async () => {
  const box = create();
  const items = ['b', 'a', 'c'].map(itemId => ({ ...base.board.items[0], itemId }));
  const input = { ...rank(), board: { ...base.board, items } };
  await box.enqueue(input);
  const pending = await box.read();
  const resumed = create();
  expect(await resumed.read()).toStrictEqual(pending);
  await resumed.replay();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0].operationId).toBe(pending.operations[0].operationId);
  const accepted = await resumed.read();
  expect(await create().read()).toStrictEqual(accepted);
  expect(accepted.bases[scopeKey(base)].items.map(row => row.itemId)).toEqual(['b', 'a', 'c']);
  expect(boardWrites).toBe(writeSplitRecord ? 1 : 0);
  boardWrites = 0;
  await resumed.enqueue({ ...input, board: accepted.bases[scopeKey(base)] });
  await resumed.replay();
  expect(boardWrites).toBe(0);
  expect(await create().read()).toStrictEqual(await resumed.read());
});

it('restores added, removed and reordered rows and deleted fields', async () => {
  const box = create();
  await box.enqueue({ ...rank(), board: { ...base.board, resources: ['x'], items: ['a','b','c'].map(itemId => ({ ...base.board.items[0], itemId })) } });
  await box.replay();
  const items = (await box.read()).bases[scopeKey(base)].items;
  const board = { ...base.board, items: [items[2], { ...items[0], itemId: 'new' }, items[0]] };
  await box.enqueue({ ...rank(), board });
  expect((await create().read()).bases[scopeKey(base)]).toStrictEqual(board);
  expect(boardWrites).toBe(writeSplitRecord ? 1 : 0);
});

it('defers a denial until replay', async () => {
  const publish = vi.fn();
  canSend.mockImplementationOnce(async (_, defer) => { defer(publish); return false; });
  const box = create();
  await box.enqueue(rank());
  expect(canSend).toHaveBeenCalledTimes(1);
  expect(publish).not.toHaveBeenCalled();
  await box.replay();
  expect(publish).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
});

it('checks again after a generation change', async () => {
  let generation = 1;
  const box = createPlanningBoardOutbox('d', { writeSplitRecord, send, changed, canSend, current, generation: () => generation });
  await box.enqueue(rank());
  generation++;
  canSend.mockResolvedValueOnce(false);
  await box.replay();
  expect(canSend).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalled();
});

it('expires a delayed permission before replay', async () => {
  const box = create();
  await box.enqueue(rank());
  vi.advanceTimersByTime(5000);
  canSend.mockResolvedValueOnce(false);
  await box.replay();
  expect(canSend).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalled();
});

it('switches formats with a pending edit and removes unused boards', async () => {
  const box = create();
  await box.enqueue(rank());
  const other = create(!writeSplitRecord);
  expect(await other.read()).toStrictEqual(await box.read());
  await other.enqueue(rank('b'));
  expect(await create().read()).toStrictEqual(await other.read());
  expect(boards.size).toBe(writeSplitRecord ? 0 : 1);
  await other.replay();
  expect(send.mock.calls.map(([op]) => op.sequence)).toEqual([1, 2]);
  expect(await create().read()).toStrictEqual(await other.read());
});

it('rolls back the board, queue and marker together on replacement', async () => {
  const box = create();
  await box.enqueue(rank());
  await box.replay();
  const before = structuredClone({ stored, boards, marker });
  const items = Array.from({ length: 501 }, (_, i) => ({ ...base.board.items[0], itemId: String(i) }));
  quota = true;
  await expect(box.enqueue({ ...rank(), board: { ...base.board, items } })).rejects.toThrow();
  expect({ stored, boards, marker }).toStrictEqual(before);
  quota = false;
  await box.enqueue({ ...rank(), board: { ...base.board, items } });
  expect(boards.size).toBe(writeSplitRecord ? 1 : 0);
  expect(await create().read()).toStrictEqual(await box.read());
});

it.each([['invalid'], [[]]])('reads %j as empty but refuses to overwrite it', async value => {
  stored = value as unknown as OutboxData;
  marker = 'existing';
  const box = create();
  expect((await box.read()).operations).toEqual([]);
  await expect(box.enqueue(rank())).rejects.toThrow('Invalid outbox');
  expect(stored).toBe(value);
  expect(marker).toBe('existing');
});

if (writeSplitRecord) {
  it('reads marker, queue and board in one transaction', async () => {
    await create().enqueue(rank());
    transaction.mockClear();
    expect((await create().read()).bases[scopeKey(base)]).toEqual(base.board);
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('waits for a temporarily unreadable board', async () => {
    await create().enqueue(rank());
    const [key, record] = [...boards][0];
    boards.set(key, new DOMException('busy', 'NotReadableError'));
    const pending = create().read();
    await vi.advanceTimersByTimeAsync(500);
    boards.set(key, record);
    await vi.advanceTimersByTimeAsync(500);
    expect((await pending).bases[scopeKey(base)]).toEqual(base.board);
  });

  it('saves once after a board read fails during commit', async () => {
    await create().enqueue(rank());
    const [key, record] = [...boards][0];
    boards.set(key, new DOMException('busy', 'NotReadableError'));
    const before = structuredClone(stored);
    changed.mockClear();
    const pending = create().enqueue(rank('b'));
    await vi.advanceTimersByTimeAsync(999);
    expect(stored).toEqual(before);
    expect(changed).not.toHaveBeenCalled();
    boards.set(key, record);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(changed).toHaveBeenCalledTimes(1);
    const data = await create().read();
    expect(data.operations).toMatchObject([{ sequence: 1, operationId: before!.operations[0].operationId }, { sequence: 2, targetIds: ['b'] }]);
    expect(data.bases[scopeKey(base)]).toEqual(base.board);
  });

  it('shares one large board across dependent edits after a conflict', async () => {
    const box = create();
    const items = Array.from({ length: 502 }, (_, i) => ({ ...base.board.items[0], itemId: i ? String(i) : 'a' }));
    const board = { ...base.board, category: base.category, items };
    vi.mocked(api.get).mockResolvedValue({ data: { ...structuredClone(board), registeredFseibans: [], laneRevisions: { x: 'l2' } } });
    for (const id of ['a', '1', '2']) await box.enqueue({ ...rank(id), board });
    const [first, second, third] = stored!.operations;
    first.state = 'conflict';
    second.retryAt = third.retryAt = Date.now() + 5000;
    marker = crypto.randomUUID();
    await box.replay();
    const reopened = await create().read();
    expect(reopened.originals).toStrictEqual({
      [second.sequence]: project({ ...base, board }, [first]),
      [third.sequence]: project({ ...base, board }, [first, second])
    });
    expect(reopened.bases).toStrictEqual((await box.read()).bases);
    expect(boardWrites).toBe(1);
    expect(boards.size).toBe(1);
  });

  it('reads a shared board once and deletes it only after its last reference', async () => {
    const record = () => openOutbox('d', changed, () => true);
    await record().commit(data => {
      data.bases.s = base.board;
      data.originals = { 1: base.board, 2: base.board };
    });
    expect(boardWrites).toBe(1);
    const box = record();
    const data = await box.read();
    expect(data.originals![1]).toBe(data.bases.s);
    await box.commit(d => { delete d.bases.s; delete d.originals?.[1]; });
    expect((await record().read()).originals![2]).toEqual(base.board);
    await box.commit(d => { delete d.originals?.[2]; });
    expect(boards.size).toBe(0);
  });

  it('shares cutting and all bases and restores the same changed row after five minutes', async () => {
    const writer = openOutbox('d', changed, () => true);
    const cutting = { ...base.board, category: 'cutting' as const,
      items: ['common', 'edited'].map(itemId => ({ ...base.board.items[0]!, itemId })) };
    await writer.commit(data => {
      data.bases.cutting = cutting;
      data.bases.all = { ...structuredClone(cutting), category: 'all' };
    });
    expect(boards.size).toBe(2);
    const edited = { ...cutting.items[1]!, itemRevision: 'r2' };
    await writer.commit(data => {
      data.bases.cutting = { ...cutting, items: [cutting.items[0]!, edited] };
    });
    expect(boards.size).toBe(2);
    const box = openOutbox('d', changed, () => true);
    const first = await box.read();
    expect(first.bases.cutting.items[0]).toBe(first.bases.all.items[0]);
    expect(first.bases.cutting.items[1]).toStrictEqual(edited);
    expect(first.bases.all.items[1]).toStrictEqual(cutting.items[1]);
    // Another tab changes the record.
    await openOutbox('d', changed, () => true).commit(data => { data.pairs = { s: [] }; });
    vi.setSystemTime(Date.now() + 300_000);
    const second = await box.read();
    expect(second).not.toBe(first);
    expect(second.bases.cutting.items[1]).toBe(first.bases.cutting.items[1]);
    expect(second.bases.all.items[1]).toBe(first.bases.all.items[1]);
  });

  it('neither decodes the boards again nor replaces the data when a full read finds the same record', async () => {
    const writer = openOutbox('d', changed, () => true);
    await writer.commit(data => { data.bases.s = base.board; data.resourceCapacity = { s: {} } as never; });
    await writer.commit(data => { data.bases.s = { ...base.board, snapshotId: 'next' }; });
    const box = openOutbox('d', changed, () => true);
    const first = await box.read();
    boardReads = 0;
    vi.setSystemTime(Date.now() + 300_000);
    expect(await box.read()).toBe(first);
    const own = await box.commit(data => { data.pairs = { s: [] }; });
    vi.setSystemTime(Date.now() + 300_000);
    expect(await box.read()).toBe(own);
    expect(boardReads).toBe(0);
    // A save that starts from a full read must not edit the data the screen is using.
    vi.setSystemTime(Date.now() + 300_000);
    const before = structuredClone(own);
    await box.commit(data => { data.sequence = 7; data.resourceCapacity!.s = {} as never; });
    expect(own).toStrictEqual(before);
    expect(boardReads).toBe(0);
  });

  it('keeps the rows it already has when a full read finds the same boards', async () => {
    const other = { ...base.board, siteKey: 'other', items: base.board.items.map(row => ({ ...row })) };
    const writer = openOutbox('d', changed, () => true);
    await writer.commit(data => { data.bases.s = base.board; data.bases.other = other; });
    await writer.commit(data => { data.bases.s = { ...base.board, snapshotId: 'next' }; });
    const box = openOutbox('d', changed, () => true);
    const first = await box.read();
    await writer.commit(data => { data.pairs = { s: [] }; });
    const second = await box.read();
    expect(second).not.toBe(first);
    expect(second).toStrictEqual({ ...first, pairs: { s: [] } });
    expect(second.bases.s.items).toBe(first.bases.s.items);
    expect(second.bases.other).toBe(first.bases.other);
    vi.setSystemTime(Date.now() + 300_000);
    const added = { ...base.board, siteKey: 'added', items: base.board.items.map(row => ({ ...row })) };
    const saved = await box.commit(data => { data.bases.added = added; });
    expect(saved.bases.s.items).toBe(first.bases.s.items);
    vi.setSystemTime(Date.now() + 300_000);
    expect((await box.read()).bases.added.items).toBe(added.items);
    // The rows come from memory only while the board is still stored.
    boards.delete([...boards.keys()].find(key => (boards.get(key) as { board: { siteKey: string } }).board.siteKey === 'other')!);
    vi.setSystemTime(Date.now() + 300_000);
    expect(Object.keys((await box.read()).bases)).toEqual(['s', 'added']);
  });

  it('queues a second save behind a retrying save exactly once', async () => {
    await create().enqueue(rank());
    const [key, record] = [...boards][0];
    boards.set(key, new DOMException('busy', 'NotReadableError'));
    const box = create();
    const first = box.enqueue(rank('b'));
    await vi.advanceTimersByTimeAsync(500);
    boards.set(key, record);
    const second = box.enqueue(rank('c'));
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all([first, second]);
    expect((await create().read()).operations.map(op => [op.sequence, op.targetIds])).toEqual([[1, ['a']], [2, ['b']], [3, ['c']]]);
  });

  it('skips only the confirmed lost board during save and resumes after restore', async () => {
    await create().enqueue(rank());
    const id = stored!.operations[0].operationId;
    const other = { ...base.board, siteKey: 'other' };
    await openOutbox('d', changed, () => true).commit(d => { d.bases.other = other; });
    boards.set([...boards.keys()][0], new DOMException('lost', 'UnknownError'));
    const box = create();
    const pending = box.read();
    await vi.advanceTimersByTimeAsync(15_000);
    await pending;
    marker = crypto.randomUUID();
    const saved = box.savePairs('s', []);
    await vi.advanceTimersByTimeAsync(0);
    expect(stored!.pairs).toEqual({ s: [] });
    await saved;
    const reopened = await create().read();
    expect(reopened.bases).toEqual({ other });
    expect(reopened.operations).toMatchObject([{ operationId: id }]);
    expect(boards.size).toBe(1);
    await box.restoreBase(scopeKey(base), base.board);
    await box.replay();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].operationId).toBe(id);
  });

  it('keeps the large record across a mostly unchanged fresh snapshot', async () => {
    const box = create();
    const items = Array.from({ length: 502 }, (_, i) => ({ ...base.board.items[0], itemId: i ? String(i) : 'a', fhinmei: 'old' }));
    await box.enqueue({ ...rank(), board: { ...base.board, snapshotId: 'first', items } });
    await box.replay();
    const board = structuredClone((await box.read()).bases[scopeKey(base)]);
    board.snapshotId = 'second';
    board.items[1].fhinmei = 'new';
    boardWrites = 0;
    await box.enqueue({ ...rank(), board });
    expect(boardWrites).toBe(0);
    expect((await create().read()).bases[scopeKey(base)]).toStrictEqual(board);
  });
}

if (writeSplitRecord) it.each([['broken', { board: {} }], ['unreadable', new DOMException('lost', 'UnknownError')]])('notices a %s board kept by an open page after the background check', async (_name, damage) => {
  const posted: string[][] = [];
  const workers: { onmessage?: (event: { data: string[] }) => void }[] = [];
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: string[] }) => void;
    constructor() { workers.push(this); }
    postMessage(keys: string[]) { posted.push(keys); }
    terminate() { /* nothing to stop */ }
  });
  const box = create();
  await box.enqueue(rank());
  await box.read();
  const id = stored!.operations[0].operationId;
  const key = [...boards.keys()][0];
  boards.set(key, damage);
  vi.advanceTimersByTime(300_000);
  expect((await box.read()).bases[scopeKey(base)]).toEqual(base.board);
  expect(posted).toEqual([[key]]);
  vi.advanceTimersByTime(300_000);
  await box.savePairs('s', []);
  expect(posted).toEqual([[key], [key]]);
  workers[1].onmessage!({ data: [key] });
  const pending = box.read();
  await vi.advanceTimersByTimeAsync(15_000);
  expect((await pending).bases).toEqual({});
  await box.restoreBase(scopeKey(base), base.board);
  const reopened = await create().read();
  expect(reopened.bases[scopeKey(base)]).toEqual(base.board);
  expect(reopened.operations).toMatchObject([{ operationId: id }]);
  expect(boards.has(key)).toBe(false);
  expect(boards.size).toBe(1);
});

if (writeSplitRecord) it.each(['missing', 'broken', 'unreadable'])('resumes the original operation after a %s board is supplied again', async damage => {
  await create().enqueue(rank());
  const id = stored!.operations[0].operationId;
  if (damage === 'missing') boards.clear();
  else boards.set([...boards.keys()][0], damage === 'broken' ? { board: {} } : new DOMException('lost', 'UnknownError'));
  const box = create();
  const replay = box.replay();
  if (damage === 'unreadable') await vi.advanceTimersByTimeAsync(15_000);
  await replay;
  expect(send).not.toHaveBeenCalled();
  expect((await box.read()).bases).toEqual({});
  await box.restoreBase(scopeKey(base), base.board);
  await box.replay();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0].operationId).toBe(id);
  expect(boards.size).toBe(1);
});

it('discards a rejected check after a failed save and checks again on retry', async () => {
  const box = create();
  quota = true;
  canSend.mockRejectedValueOnce(new Error('discard'));
  await expect(box.enqueue(rank())).rejects.toThrow();
  quota = false;
  canSend.mockRejectedValueOnce(new Error('offline'));
  await box.enqueue(rank());
  await expect(box.replay()).rejects.toThrow('offline');
  expect(send).not.toHaveBeenCalled();
  await box.replay();
  expect(send).toHaveBeenCalledTimes(1);
  expect(canSend).toHaveBeenCalledTimes(3);
});

it('publishes only after durable acceptance and leaves earlier operations intact on quota failure', async () => {
  const box = create();
  await box.enqueue(rank());
  const first = changed.mock.calls[0][0];
  const snapshot = structuredClone(first);
  quota = true;
  await expect(box.enqueue(rank('failed'))).rejects.toMatchObject({ name: 'QuotaExceededError' });
  expect(first).toEqual(snapshot);
  expect(changed).toHaveBeenCalledTimes(1);
  quota = false;
  stored!.sequence = 10;
  await box.enqueue(rank('next'));
  expect(stored!.sequence).toBe(11);
  expect((await box.read()).operations.map(op => op.targetIds)).toEqual([['a'], ['next']]);
  expect(send).not.toHaveBeenCalled();
});

it('reopens an unsent move and undo with the display rank outside the payload', async () => {
  const box = create();
  const items = ['left', 'a', 'hidden'].map((itemId, i) => ({ ...base.board.items[0]!, itemId,
    originalResourceCd: 'x', alternateRank: [10, 17, 31][i]!, arrived: i !== 2 }));
  const input = { ...base, board: { ...base.board, items, registeredFseibans: [] }, targetIds: ['a'] };
  const guard = { sourceRevision: 'v1', laneRevisions: { x: 'l1', y: 'l2' } };
  const ref = { itemId: 'a', itemRevision: 'r1' };
  await box.enqueue({ ...input, operationType: 'resource-move', moveKey: 'move',
    payload: { ...guard, move: { ...ref, resourceCd: 'y', expectedMountedResourceCd: null }, items: [ref] } });
  const payload = { ...guard, items: [{ ...ref, resourceCd: 'x', expectedMountedResourceCd: null }] };
  await box.enqueue({ ...input, operationType: 'overrides', restoresMove: 'move', restoreRuns: [{ resourceCd: 'x', itemIds: ['a'], after: 'left', before: 'hidden' }], payload });
  const { operations, bases } = await create().read();
  expect(operations).toHaveLength(2);
  expect(operations[1]!.payload).toEqual(payload);
  const board = project({ ...base, board: bases[scopeKey(base)]! }, operations);
  expect(planningBoardLaneBars('x', board.items, [], []).map(item => item.itemId)).toEqual(['left', 'a', 'hidden']);
  // An earlier answer may renumber the lane while this undo still waits.
  const renumbered = items.map((item, i) => ({ ...item, alternateRank: i + 1, effectiveResourceCd: i === 1 ? 'y' : null }));
  expect(planningBoardLaneBars('x', project({ ...base, board: { ...bases[scopeKey(base)]!, items: renumbered } }, operations.slice(1)).items, [], [])
    .map(item => item.itemId)).toEqual(['left', 'a', 'hidden']);
  expect(send).not.toHaveBeenCalled();
});

it('projects the pin with the pending bulk rank', async () => {
  const box = create();
  const items = [{ itemId: 'a', itemRevision: 'r1', orderPinned: true }];
  await box.enqueue({ ...base, targetIds: ['a'], operationType: 'resource-order/bulk',
    payload: { sourceRevision: 'v1', resourceCd: 'x', laneRevisions: { x: 'l1' }, items } });
  expect(project(base, (await box.read()).operations).items[0]).toMatchObject({ alternateRank: 1, orderPinned: true });
});

it('projects the pin with a pending move to another resource', async () => {
  const box = create();
  const ref = { itemId: 'a', itemRevision: 'r1' };
  await box.enqueue({ ...base, targetIds: ['a'], operationType: 'resource-move',
    payload: { sourceRevision: 'v1', laneRevisions: { x: 'l1' }, items: [{ ...ref, orderPinned: true }],
      move: { ...ref, resourceCd: 'y', expectedMountedResourceCd: null } } });
  expect(project(base, (await box.read()).operations).items[0])
    .toMatchObject({ effectiveResourceCd: 'y', alternateRank: 1, orderPinned: true });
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
  'resolves %s and dependent operations after independent lanes', async (kind, state) => {
    const box = create();
    await box.enqueue(rank());
    await box.enqueue(rank('b'));
    await box.enqueue(rank('c', 'z'));
    send.mockRejectedValueOnce({ response: { status: 409, data: { details: { conflict: { kind } } } } });
    await box.replay();
    expect((await box.read()).operations.map(o => o.state)).toEqual([state, 'pending']);
    await box.replay();
    expect(send).toHaveBeenCalledTimes(state === 'conflict' ? 3 : 2);
    expect((await box.read()).operations).toEqual([]);
  });

it('checks permission before sending and keeps the recovery base if acknowledgement cannot commit', async () => {
  const box = create();
  canSend.mockResolvedValueOnce(false);
  await box.enqueue(rank());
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
  const other = (await create().read()).bases[scopeKey(base)];
  other.items.push({ itemId: 'b', itemRevision: 'r1' } as typeof base.board.items[number]);
  if (writeSplitRecord) {
    // A stored board never changes under its key.
    boards.set('outbox-board:d:other', { board: other });
    Object.assign(stored!.bases, { [scopeKey(base)]: { key: 'outbox-board:d:other' } });
  }
  else stored!.bases[scopeKey(base)] = other;
  marker = crypto.randomUUID();
  send.mockResolvedValueOnce(result).mockRejectedValueOnce(new Error('disconnect'));
  await box.replay();
  const [unknown] = (await box.read()).operations;
  expect(unknown.payload).toEqual(rank('b', 'y').payload);
  canSend.mockClear().mockResolvedValue(false);
  vi.advanceTimersByTime(30 * 86_400_000);
  await box.replay();
  expect(send).toHaveBeenCalledTimes(2);
  expect((await box.read()).operations[0].operationId).toBe(unknown.operationId);
  canSend.mockResolvedValue(true);
  vi.mocked(api.get).mockResolvedValueOnce({ data: { ...base.board, category: base.category, registeredFseibans: [],
    items: [{ itemId: 'b', itemRevision: 'new', version: 1 }], laneRevisions: { y: 'new' } } });
  await box.replay();
  expect(send.mock.calls[2][0].operationId).not.toBe(unknown.operationId);
  expect((await box.read()).operations).toEqual([]);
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

it.each([[{}, {}], [{ machineName: 'M', arrived: true }, { machineName: null }]])('advances same-lane consecutive relative reorders only when neighbours changed solely by one rank step (read %j)', async (read, unread) => {
  const box = create();
  const board = {
    ...base.board,
    items: [
      { itemId: 'a', itemRevision: 'ra1', version: 1, alternateRank: 1, orderPinned: false },
      { itemId: 'b', itemRevision: 'rb1', version: 1, alternateRank: 2, orderPinned: false },
      { itemId: 'z', itemRevision: 'rz1', version: 1, alternateRank: 3, orderPinned: false },
      { itemId: 'w', itemRevision: 'rw1', version: 1, alternateRank: 4, orderPinned: false }
    ].map(row => ({ ...row, ...read }))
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
    ].map(row => ({ ...row, ...unread }))
  });
  await box.replay();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].payload).toMatchObject({
    sourceRevision: 'v2', laneRevisions: { x: 'l2' },
    itemRevision: 'rz2', overrideVersion: 2,
    targetItemRevision: 'rw1', targetOverrideVersion: 1
  });
});

it('retries malformed 2xx with the same ID until a readable success', async () => {
  const box = create();
  await box.enqueue(rank());
  send.mockResolvedValueOnce({ sourceRevision: 'v2' });
  await box.replay();
  expect(stored!.operations[0]).toMatchObject({ error: '未確認の応答', unreadableCount: 1 });
  await box.replay();
  expect(send).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1000);
  await box.replay();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].operationId).toBe(send.mock.calls[0][0].operationId);
  expect(stored!.operations).toEqual([]);
  expect(stored!.decisions).toBeUndefined();
});

it('counts legacy unreadable results separately from network losses and stops at ten', async () => {
  const box = create();
  await box.enqueue(rank());
  const op = stored!.operations[0];
  Object.assign(op, { state: 'failed', error: '未確認の応答', attempts: 20, firstSentAt: Date.now() });
  marker = crypto.randomUUID();
  send.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({});
  for (let i = 0; i < 10; i++) {
    expect(stored!.operations[0].operationId).toBe(op.operationId);
    await box.replay();
    vi.advanceTimersByTime(300000);
  }
  expect(send).toHaveBeenCalledTimes(10);
  expect(stored!.operations).toEqual([]);
  expect(stored!.decisions).toMatchObject([{ originalOperationId: op.operationId, action: 'unconfirmed' }]);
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

it.each(['overrides', 'placements'] as const)('keeps read-only values that the %s reply leaves out, in every scope', async operationType => {
  const box = create();
  const read = { machineName: 'M', materialArrivalStatus: 'arrived', arrived: true, placement: { shelves: [] },
    waitingForPair: true, pairPartCode: 'P', lslhSurface: true };
  const board = { ...base.board, laneRevisions: { x: 'l1' },
    items: [{ itemId: 'a', itemRevision: 'r1', version: 1, effectiveResourceCd: 'x', ...read }] } as unknown as Confirmed['board'];
  const ref = { itemId: 'a', itemRevision: 'r1', overrideVersion: 1 };
  const payload = operationType === 'overrides' ? { sourceRevision: 'v1', laneRevisions: { x: 'l1' }, items: [{ ...ref, resourceCd: 'y' }] }
    : { placements: [{ resourceCd: 'y', after: null, before: null, items: [{ ...ref, expectedMountedResourceCd: null }] }] };
  const other = { ...base, scheduleSource: 'general' as const, board };
  await box.enqueue({ ...base, board, targetIds: ['a'], operationType, payload } as Parameters<typeof box.enqueue>[0]);
  await box.enqueue({ ...other, targetIds: ['a'], operationType: 'pins', payload: { sourceRevision: 'v1', items: [ref], pinned: true } });
  const saved = { itemRevision: 'r2', version: 2, effectiveResourceCd: 'y' };
  send.mockResolvedValueOnce({ sourceRevision: 'v2', items: [{ itemId: 'a', ...saved, machineName: null, lslhSurface: false }] })
    .mockRejectedValueOnce({ response: { status: 503 } });
  await box.replay();
  const { bases } = await box.read();
  for (const scope of [base, other]) expect(bases[scopeKey(scope)].items[0]).toMatchObject({ ...read, ...saved });
});

it('sends pins and placements in the order they were made, whatever their lanes', async () => {
  const box = create();
  const board = { ...base.board, items: [['a', 'x'], ['b', 'y'], ['c', 'y'], ['d', 'z']].map(([itemId, effectiveResourceCd]) =>
    ({ itemId, itemRevision: 'r1', version: 1, effectiveResourceCd })) } as unknown as Confirmed['board'];
  const ref = (itemId: string) => ({ itemId, itemRevision: 'r1', overrideVersion: 1 });
  const pin = (itemId: string) => box.enqueue({ ...base, board, targetIds: [itemId], operationType: 'pins', payload: { sourceRevision: 'v1', items: [ref(itemId)], pinned: true } });
  await pin('a');
  await box.enqueue({ ...base, board, targetIds: ['b'], operationType: 'placements',
    payload: { placements: [{ resourceCd: 'y', after: 'c', before: null, items: [{ ...ref('b'), expectedMountedResourceCd: null }] }] } });
  await pin('d');
  send.mockRejectedValueOnce(new Error('lost'));
  await box.replay();
  await box.replay();
  expect(send.mock.calls.map(([op]) => op.targetIds[0])).toEqual(['a']);
  vi.setSystemTime(Date.now() + 60_000);
  send.mockImplementation(async op => ({ sourceRevision: 'v2', items: [{ itemId: op.targetIds[0], itemRevision: 'r2', version: 2 }] }));
  await box.replay();
  expect(send.mock.calls.map(([op]) => op.targetIds[0])).toEqual(['a', 'a', 'b', 'd']);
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

const deviceTime = (hm: string) => Date.parse('2026-12-22T' + hm + ':00+09:00');
function remote(ids: string[], completed = false) {
  return { ...base.board, category: base.category, registeredFseibans: ['s'], laneRevisions: { x: 'new' },
    items: ids.map((itemId, index) => ({ itemId, itemRevision: 'new-' + itemId, version: 4, alternateRank: index + 1,
      fseiban: 's', effectiveResourceCd: 'x', originalResourceCd: 'x', isCompleted: completed })) } as Confirmed['board'];
}
it.each([['09:20','10:05',false], ['10:05','09:20',true], ['09:20','09:20',false], ['','09:20',false]])(
  'compares Sendai %s against Mishima %s even for a previous-page conflict', async (local, other, apply) => {
    const box = create();
    await box.enqueue({ ...rank(), board: remote(['a', 'b']) });
    const item = stored!.operations[0];
    item.state = 'conflict';
    marker = crypto.randomUUID();
    item.stamp = { page: 'previous', tick: 1 };
    item.operatedAt = local ? deviceTime(local) : undefined;
    vi.mocked(api.get).mockResolvedValueOnce({ data: remote(['b', 'a']) });
    // Without a stored time, only a device clock that disagrees with the server leaves the edit undated.
    const serverTime = Date.now() + (local ? 0 : 3600_000);
    vi.mocked(api.post).mockResolvedValueOnce({ data: { siteKey: 's', serverTime, times: {} } });
    await (await import('./planningBoardResolution')).readTimes('s', []);
    vi.mocked(api.post).mockResolvedValueOnce({ data: { siteKey: 's', serverTime,
      times: { [boardTarget('order', 'a')]: deviceTime(other) } } });
    await box.replay();
    expect(stored!.operations).toEqual([]);
    expect(send).toHaveBeenCalledTimes(Number(apply));
    if (apply) expect(send.mock.calls[0][0]).toMatchObject({ operatedAt: deviceTime(local),
      payload: { itemRevision: 'new-a', overrideVersion: 4, alternateRank: 3 } });
    expect(stored!.decisions![0].action).toBe(apply ? 'reapply' : 'cancel');
  });

it.each([[-60_000, true], [60_000, false]])('compares an edit from an earlier page by its recovered time (other edit at %s ms)', async (other, apply) => {
  const box = create();
  await box.enqueue({ ...rank(), board: remote(['a', 'b']) });
  const item = stored!.operations[0], made = item.createdAt;
  marker = crypto.randomUUID();
  Object.assign(item, { state: 'conflict', stamp: { page: 'previous', tick: 1 }, operatedAt: undefined });
  vi.advanceTimersByTime(600_000);
  vi.mocked(api.get).mockResolvedValueOnce({ data: remote(['b', 'a']) });
  vi.mocked(api.post).mockResolvedValue({ data: { siteKey: 's', serverTime: Date.now(),
    times: { [boardTarget('order', 'a')]: made + other } } });
  await box.replay();
  expect(send).toHaveBeenCalledTimes(Number(apply));
  expect(stored!.decisions![0]).toMatchObject({ action: apply ? 'reapply' : 'cancel', operatedAt: made });
});

it('sends a queued position without guessing a rank with the resource change', async () => {
  const box = create();
  const patch = { itemId: 'a', itemRevision: 'r1', resourceCd: 'y', restorePosition: { before: 'hidden', after: null, sequence: 0 } };
  await box.enqueue({ ...base, targetIds: ['a'], operationType: 'overrides',
    payload: { sourceRevision: 'v1', laneRevisions: { x: 'old', y: 'old' }, items: [patch] } });
  expect(project(base, (await box.read()).operations).items[0]).toMatchObject({ effectiveResourceCd: 'y', alternateRank: null });
  await box.replay();
  expect(send.mock.calls[0][0].payload.items).toMatchObject([patch]);
});

it('retains only arrivals still in the lane after resolution, even at the visible end', async () => {
  const box = create(), ids = ['a', 'b', 'c'];
  await box.enqueue({ ...base, board: remote(ids), operationType: 'resource-order/bulk', targetIds: ids,
    payload: { resourceCd: 'x', sourceRevision: 'v1', laneRevisions: { x: 'old' }, arrivedIds: ['b', 'c'],
      items: ids.map(itemId => ({ itemId, itemRevision: 'old' })) } });
  stored!.operations[0].state = 'conflict';
  marker = crypto.randomUUID();
  vi.mocked(api.get).mockResolvedValueOnce({ data: remote(['a', 'b']) });
  await box.replay();
  expect(send.mock.calls[0][0].payload.arrivedIds).toEqual(['b']);
});

it('preserves remote order and moves only the bulk LCS difference', async () => {
  const box = create(), ids = ['a','b','c','d','e'];
  await box.enqueue({ ...base, board: remote(ids), operationType: 'resource-order/bulk', targetIds: ids,
    payload: { resourceCd: 'x', sourceRevision: 'v1', laneRevisions: { x: 'old' },
      items: ['b','c','a','d','e'].map(itemId => ({ itemId, itemRevision: 'old' })) } });
  stored!.operations[0].state = 'conflict';
  marker = crypto.randomUUID();
  vi.mocked(api.get).mockResolvedValueOnce({ data: remote(['a','c','e','b','d']) });
  await box.replay();
  expect(send.mock.calls[0][0].payload.items.map((i: {itemId:string}) => i.itemId)).toEqual(['c','a','e','b','d']);
});

it('uses the next neighbour when the target disappeared and skips a completed source', async () => {
  for (const completed of [false, true]) {
    const box = create();
    await box.enqueue({ ...base, board: remote(['a','b','c','d']), operationType: 'resource-order', targetIds: ['a','c'],
      payload: { ...rank().payload, targetItemId: 'c', targetItemRevision: 'old', placement: 'after' } });
    stored!.operations[0].state = 'conflict';
    marker = crypto.randomUUID();
    vi.mocked(api.get).mockResolvedValueOnce({ data: remote(['a','b','d'], completed) });
    send.mockClear();
    await box.replay();
    expect(send).toHaveBeenCalledTimes(completed ? 0 : 1);
    if (!completed) expect(send.mock.calls[0][0].payload).toMatchObject({ targetItemId: 'd', placement: 'before' });
    expect(stored!.operations).toEqual([]);
  }
});

it('keeps the changed remote resource and applies only the due date', async () => {
  const box = create();
  await box.enqueue({ ...base, board: remote(['a']), operationType: 'overrides', targetIds: ['a'],
    payload: { sourceRevision: 'v1', laneRevisions: { x: 'old' },
      items: [{ itemId: 'a', itemRevision: 'old', resourceCd: 'local', due: { kind: 'date', date: '2027-01-01' } }] } });
  stored!.operations[0].state = 'conflict';
  marker = crypto.randomUUID();
  const current = remote(['a']);
  current.items[0].effectiveResourceCd = 'other';
  vi.mocked(api.get).mockResolvedValueOnce({ data: current });
  await box.replay();
  const patch = send.mock.calls[0][0].payload.items[0];
  expect(patch.resourceCd).toBeUndefined();
  expect(patch.due.date).toBe('2027-01-01');
  expect(stored!.decisions![0]).toMatchObject({ reason: 'partial reapply',
    comparisons: [{ accepted: false, key: boardTarget('resourceCd', 'a') }, { accepted: true, key: boardTarget('due', 'a') }] });
});

it('replays a sparse swap around untouched bars and preserves the other device’s order', async () => {
  const box = create();
  const ids = Array.from({ length: 50 }, (_, i) => String(i + 1));
  await box.enqueue({ ...base, board: remote(ids), operationType: 'overrides', targetIds: ['3', '50'],
    payload: { entryOrder: true, movedIds: ['3', '50'], sourceRevision: 'v1', laneRevisions: { x: 'old' }, items: [
      { itemId: '50', itemRevision: 'new-50', alternateRank: 3 },
      { itemId: '3', itemRevision: 'new-3', alternateRank: 50 }] } });
  Object.assign(stored!.operations[0], { state: 'conflict', operatedAt: deviceTime('10:05') });
  marker = crypto.randomUUID();
  const latest = [...ids];
  latest.splice(19, 2, '21', '20');
  const board = remote(latest);
  board.items.forEach((item, index) => { item.alternateRank = index + 2; });
  board.items[0]!.itemRevision = 'latest-1';
  vi.mocked(api.get).mockResolvedValueOnce({ data: board });
  await box.replay();
  const { items, movedIds, laneRevisions } = send.mock.calls[0][0].payload;
  expect(items).toContainEqual(expect.objectContaining({ itemId: '1', itemRevision: 'latest-1', overrideVersion: 4,
    expectedMountedResourceCd: null, alternateRank: 1 }));
  expect(movedIds).toEqual(['50', '3']);
  expect(laneRevisions).toEqual({ x: 'new' });
  const ranks = new Map(board.items.map(item => [item.itemId, item.alternateRank]));
  for (const patch of items) ranks.set(patch.itemId, patch.alternateRank);
  latest[2] = '50';
  latest[49] = '3';
  expect([...ranks.keys()].sort((a, b) => ranks.get(a)! - ranks.get(b)!)).toEqual(latest);
});

it('gives up a rebuilt move that would renumber more bars than one save takes', async () => {
  const box = create();
  const ids = Array.from({ length: 2100 }, (_, i) => String(i + 1));
  await box.enqueue({ ...base, board: remote(ids), operationType: 'overrides', targetIds: ['2100'],
    payload: { entryOrder: true, movedIds: ['2100'], sourceRevision: 'v1', laneRevisions: { x: 'old' }, items: [
      { itemId: '2100', itemRevision: 'new-2100', alternateRank: 11 }] } });
  Object.assign(stored!.operations[0], { state: 'conflict', operatedAt: deviceTime('10:05') });
  marker = crypto.randomUUID();
  const board = remote(ids);
  board.items.forEach((item, index) => { item.alternateRank = index + 1; });
  vi.mocked(api.get).mockResolvedValueOnce({ data: board });
  await box.replay();
  expect(send).not.toHaveBeenCalled();
  expect(stored!.operations).toEqual([]);
  expect(stored!.decisions).toEqual([expect.objectContaining({ operationType: 'overrides', action: 'cancel', reason: 'too many rank changes' })]);
});

it.each([['another machine', 'z', undefined], ['the wanted machine', 'y', 1], ['already in position', 'y', undefined]])(
  'keeps the rank of a moved item only in the lane it was made for: %s', async (_, resourceCd, alternateRank) => {
    const box = create();
    const at = (cd: string, revision?: string) => {
      const board = remote(['a', 'b']);
      board.items[0].effectiveResourceCd = cd;
      board.items[1].effectiveResourceCd = 'y';
      if (revision) for (const item of board.items) item.itemRevision = revision;
      return board;
    };
    await box.enqueue({ ...base, board: at('x', 'old'), operationType: 'overrides', targetIds: ['a', 'b'],
      payload: { entryOrder: true, movedIds: ['a'], sourceRevision: 'v1', laneRevisions: { x: 'old', y: 'old' }, items: [
        { itemId: 'a', itemRevision: 'old', resourceCd: 'y', alternateRank: 1, due: { kind: 'date', date: '2027-01-01' } },
        { itemId: 'b', itemRevision: 'old', alternateRank: 2 }] } });
    Object.assign(stored!.operations[0], { state: 'conflict', operatedAt: deviceTime('10:05') });
    marker = crypto.randomUUID();
    const latest = at(resourceCd);
    if (alternateRank) {
      latest.items[0].alternateRank = 2;
      latest.items[1].alternateRank = 1;
    }
    vi.mocked(api.get).mockResolvedValueOnce({ data: latest });
    vi.mocked(api.post).mockResolvedValueOnce({ data: { siteKey: 's', serverTime: Date.now(),
      times: { [boardTarget('order', 'a')]: deviceTime('09:20') } } });
    await box.replay();
    const items = send.mock.calls[0][0].payload.items;
    expect(items[0]).toMatchObject({ itemId: 'a', due: { kind: 'date', date: '2027-01-01' } });
    expect(items[0].resourceCd).toBeUndefined();
    expect(items[0].alternateRank).toBe(alternateRank);
    expect(items.map((i: { itemId: string }) => i.itemId)).toEqual(alternateRank ? ['a', 'b'] : ['a']);
  });

it('retains a legacy failure on read failure, then drains dependent operations', async () => {
  const box = create();
  await box.enqueue(rank());
  await box.enqueue(rank());
  Object.assign(stored!.operations[0], { state: 'failed', error: 'COMPLETED_ITEM', stamp: undefined });
  vi.mocked(api.get).mockRejectedValueOnce(new Error('offline'));
  stored!.operations[1].operatedAt = 2;
  marker = crypto.randomUUID();
  vi.mocked(api.post).mockResolvedValue({ data: { siteKey: 's', serverTime: Date.now(), times: { [boardTarget('order', 'a')]: 1 } } });
  await box.replay();
  expect(stored!.operations).toHaveLength(2);
  expect(stored!.decisions).toBeUndefined();
  vi.advanceTimersByTime(5000);
  await box.replay();
  expect(send).toHaveBeenCalledOnce();
  expect(stored!.operations).toEqual([]);
  expect(stored!.decisions!.map(d => d.action)).toEqual(['cancel','reapply']);
});

it.each([401,403,408,429,503])('retains the original operation and backs off on %i', async status => {
  const box = create();
  await box.enqueue(rank());
  send.mockRejectedValueOnce({ response: { status } });
  await box.replay();
  await box.replay();
  expect(send).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(2000);
  await box.replay();
  expect(send.mock.calls[0][0].operationId).toBe(send.mock.calls[1][0].operationId);
  expect(stored!.operations).toEqual([]);
});

it.each([[true, 1], [false, 0]])('checks the board after a 404 without a code (row present: %s)', async (present, resent) => {
  const box = create();
  await box.enqueue(rank());
  send.mockRejectedValueOnce({ response: { status: 404 } });
  await box.replay();
  await box.replay();
  expect(send).toHaveBeenCalledOnce();
  expect(stored!.operations).toHaveLength(1);
  if (!present) vi.mocked(api.get).mockResolvedValueOnce({ data: { ...base.board, category: base.category, registeredFseibans: [], items: [] } });
  vi.advanceTimersByTime(2000);
  await box.replay();
  expect(send).toHaveBeenCalledTimes(1 + resent);
  expect(stored!.operations).toEqual([]);
});

it('dates a same-page offline edit by server time and monotonic elapsed time', async () => {
  const { operationTime, readTimes, stamp } = await import('./planningBoardResolution');
  const mark = stamp();
  vi.advanceTimersByTime(3600_000);
  const serverTime = deviceTime('10:20');
  vi.mocked(api.post).mockResolvedValueOnce({ data: { siteKey: 's', serverTime, times: {} } });
  await readTimes('s', []);
  expect(operationTime(mark)).toBe(deviceTime('09:20'));
  expect(operationTime({ ...mark, page: 'old-page' })).toBeUndefined();
});

it('dates an edit from an earlier page by the device clock only while it agrees with the server', async () => {
  const { editTime, readTimes } = await import('./planningBoardResolution');
  const op = { createdAt: Date.now(), stamp: { page: 'earlier-page', tick: 1 } };
  vi.advanceTimersByTime(600_000);
  const sync = async (ahead: number) => {
    vi.mocked(api.post).mockResolvedValueOnce({ data: { siteKey: 's', serverTime: Date.now() + ahead, times: {} } });
    await readTimes('s', []);
  };
  await sync(2_000);
  expect(editTime(op)).toBe(op.createdAt + 2_000);
  expect(editTime({ ...op, stamp: undefined })).toBeUndefined();
  expect(editTime({ ...op, createdAt: Date.now() + 1 })).toBeUndefined();
  await sync(61_000);
  expect(editTime(op)).toBeUndefined();
  await sync(-61_000);
  expect(editTime(op)).toBeUndefined();
});

it.each([true, false])('sends an edit from an earlier page with the time it was made (clock agrees: %s)', async agrees => {
  const box = create({ syncClock: true });
  await box.enqueue(rank());
  const item = stored!.operations[0], made = item.createdAt;
  marker = crypto.randomUUID();
  item.stamp = { page: 'earlier-page', tick: 1 };
  item.operatedAt = undefined;
  vi.advanceTimersByTime(600_000);
  const { readTimes } = await import('./planningBoardResolution');
  vi.mocked(api.post).mockResolvedValueOnce({ data: { siteKey: 's', serverTime: Date.now() + (agrees ? 0 : 3600_000), times: {} } });
  await readTimes('s', []);
  await box.replay();
  expect(send.mock.calls[0][0].operatedAt).toBe(agrees ? made : undefined);
});

it('backs off if a rebuilt operation conflicts again', async () => {
  const box = create();
  await box.enqueue(rank());
  stored!.operations[0].state = 'conflict';
  marker = crypto.randomUUID();
  send.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_ITEM' } } });
  await box.replay();
  await box.replay();
  expect(send).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(2000);
  await box.replay();
  expect(send).toHaveBeenCalledTimes(2);
  expect(stored!.operations).toEqual([]);
});

it('retains the original view for a previously sent dependent', async () => {
  const box = create();
  await box.enqueue(rank());
  await box.enqueue(rank());
  const [first, next] = stored!.operations;
  Object.assign(first, { state: 'failed', error: 'COMPLETED_ITEM' });
  Object.assign(next, { firstSentAt: Date.now(), retryAt: Date.now() + 5000 });
  marker = crypto.randomUUID();
  await box.replay();
  expect((await create().read()).originals![next.sequence].items[0].itemRevision).toBe('r1');
});

it('projects pins into the baseline for a later undo', async () => {
  const box = create();
  for (const pinned of [true, false]) await box.enqueue({ ...base, operationType: 'pins', targetIds: ['a'],
    payload: { sourceRevision: 'v1', items: [{ itemId: 'a', itemRevision: 'r1' }], pinned } });
  const [first, next] = stored!.operations;
  Object.assign(first, { state: 'failed', error: 'COMPLETED_ITEM' });
  next.retryAt = Date.now() + 5000;
  marker = crypto.randomUUID();
  await box.replay();
  expect((await create().read()).originals![next.sequence].items[0].orderPinned).toBe(true);
});

it.each([[1, 2, false], [undefined, 2, false], [3, 2, true], [undefined, undefined, true]] as const)(
  'resolves mount after mount and undo (Sendai %s, Mishima %s)', async (local, other, accepted) => {
    const box = create();
    await box.enqueue({ ...base, board: remote(['a']), operationType: 'overrides', targetIds: ['a'],
      payload: { sourceRevision: 'v1', laneRevisions: { x: 'old' },
        items: [{ itemId: 'a', itemRevision: 'old', mountedResourceCd: 'x' }] } });
    const op = stored!.operations[0];
    Object.assign(op, { state: 'conflict', stamp: undefined, operatedAt: local });
    marker = crypto.randomUUID();
    const key = boardTarget('mountedResourceCd','a');
    vi.mocked(api.get).mockResolvedValueOnce({ data: remote(['a']) });
    vi.mocked(api.post).mockResolvedValueOnce({ data: { siteKey: 's', serverTime: Date.now(), times: other ? { [key]: other } : {} } });
    await box.replay();
    expect(send).toHaveBeenCalledTimes(Number(accepted));
    expect(stored!.decisions![0]).toMatchObject({ originalOperationId: op.operationId, action: accepted ? 'reapply' : 'cancel',
      comparisons: [{ key, accepted, operatedAt: local ?? null, serverTime: other ?? null }] });
    expect(postClientLogs).toHaveBeenLastCalledWith(expect.objectContaining({ logs: [expect.objectContaining({ context: stored!.decisions![0] })] }));
  });

it('keeps A C D B when A was dragged past B and B moved to the end', async () => {
  const box = create(), ids = ['a','b','c','d'], wanted = ['b','a','c','d'];
  expect(movedBoardIds(ids, wanted, ['c'])).toEqual(movedBoardIds(ids, wanted));
  expect(movedBoardIds(ids, wanted, ['a','c'])).toEqual(['a']);
  await box.enqueue({ ...base, board: remote(ids), operationType: 'resource-order/bulk', targetIds: ids,
    payload: { resourceCd: 'x', sourceRevision: 'v1', laneRevisions: { x: 'old' }, movedIds: ['a'],
      items: wanted.map(itemId => ({ itemId, itemRevision: 'old' })) } });
  stored!.operations[0].state = 'conflict';
  marker = crypto.randomUUID();
  const current = remote(['a','c','d','b']);
  vi.mocked(api.get).mockResolvedValueOnce({ data: current });
  await box.replay();
  expect(send).not.toHaveBeenCalled();
  expect((await create().read()).bases[scopeKey(base)].items).toEqual(current.items);
  expect(stored!.decisions![0].comparisons.map(c => c.key)).toEqual([boardTarget('order','a')]);
});

it.each(['COMPLETED_ITEM','STALE_PLANNING_BOARD_ITEM'])('cancels coded 403 %s and continues', async errorCode => {
  const box = create();
  await box.enqueue(rank());
  await box.enqueue({ ...base, operationType: 'pins', targetIds: ['a'], payload: {
    sourceRevision: 'v1', items: [{ itemId: 'a', itemRevision: 'r1' }], pinned: true } });
  send.mockRejectedValueOnce({ response: { status: 403, data: { errorCode } } });
  await box.replay();
  await box.replay();
  expect(send.mock.calls.map(([op]) => op.sequence)).toEqual([1,2]);
  expect(stored!.decisions![0]).toMatchObject({ action: 'cancel', reason: errorCode });
  expect(stored!.operations).toEqual([]);
});

it('stops after ten rebuilds and drains the dependent', async () => {
  const box = create();
  await box.enqueue(rank());
  await box.enqueue({ ...base, operationType: 'pins', targetIds: ['a'], payload: {
    sourceRevision: 'v1', items: [{ itemId: 'a', itemRevision: 'r1' }], pinned: true } });
  const first = stored!.operations[0];
  first.state = 'conflict';
  marker = crypto.randomUUID();
  for (let i = 0; i < 10; i++) {
    send.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_ITEM' } } });
    await box.replay();
    vi.advanceTimersByTime(300000);
  }
  expect(send.mock.calls.map(([op]) => op.sequence)).toEqual([...Array(10).fill(1), 2]);
  expect(stored!.operations).toEqual([]);
  expect(stored!.decisions![0]).toMatchObject({ originalOperationId: first.operationId, reason: 'rebuild limit', action: 'cancel' });
});

it('limits comparison details to 50 without limiting the applied items', async () => {
  const ids = Array.from({length: 51}, (_, i) => String(i)), board = remote(ids);
  const box = create();
  await box.enqueue({ ...base, board, operationType: 'pins', targetIds: ids, payload: {
    sourceRevision: 'v1', items: board.items, pinned: true } });
  stored!.operations[0].state = 'conflict';
  marker = crypto.randomUUID();
  vi.mocked(api.get).mockResolvedValueOnce({ data: board });
  await box.replay();
  expect(send.mock.calls[0][0].payload.items).toHaveLength(51);
  expect(stored!.decisions![0].comparisons.map(c => c.key)).toEqual(ids.slice(0,50).map(id => boardTarget('pin',id)));
});
});

const mount = { mountedResourceCd: 'x', mountedPalletNo: 1, countingStartedAt: 't' };
const mounted = { itemId: 'a', effectiveResourceCd: 'x', isCompleted: false, entered: true, ...mount } as unknown as GrindingPlanningBoardItem;
const silent = { itemId: 'a', effectiveResourceCd: 'x', isCompleted: false } as unknown as GrindingPlanningBoardItem;

it('keeps the read mount when the reply says nothing about it', () => {
  expect(keepReadFields(silent, mounted)).toMatchObject(mount);
});

it.each([{ mountedPalletNo: null }, { countingStartedAt: null }])('takes %j of the same mount from the reply', cleared => {
  expect(keepReadFields({ ...silent, mountedResourceCd: 'x', ...cleared }, mounted)).toMatchObject({ ...mount, ...cleared });
});

it.each([{ mountedResourceCd: null }, { mountedResourceCd: 'y' }, { effectiveResourceCd: 'y' }, { entered: false }, { isCompleted: true }])(
  'does not bring back the read mount over %j', change => {
    const row = keepReadFields({ ...silent, ...change }, mounted);
    expect(row.mountedResourceCd).toBe('mountedResourceCd' in change ? change.mountedResourceCd : undefined);
    expect([row.mountedPalletNo, row.countingStartedAt]).toEqual([undefined, undefined]);
  });

it.each([[2, { y: 5 }], [3, undefined]])('keeps minutes per destination only for the same quantity (%s)', (quantity, minutes) => {
  const read = { ...silent, quantity: 2, ownRequiredMinutesByResource: { y: 5 } };
  expect(keepReadFields({ ...silent, quantity }, read).ownRequiredMinutesByResource).toStrictEqual(minutes);
});
