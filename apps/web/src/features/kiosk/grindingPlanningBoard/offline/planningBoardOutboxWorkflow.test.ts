import { act, renderHook, waitFor } from '@testing-library/react';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../../../../api/http';
import { usePlanningBoardWriteQueue } from '../usePlanningBoardWriteQueue';

import { createPlanningBoardOutbox, project, scopeKey } from './planningBoardOutbox';

import type { Confirmed, OutboxData, Result } from './planningBoardOutbox';
import type { PlanningBoardOperation, PlanningBoardOperationRequest } from '@raspi-system/shared-types';

vi.mock('../../../../api/domains/clients', () => ({ postClientLogs: vi.fn(async () => undefined) }));
vi.mock('../../../../api/http', () => ({ api: { get: vi.fn(), post: vi.fn() } }));

vi.mock('idb', () => ({ openDB: vi.fn() }));

const ref = { itemId: 'i', itemRevision: 'v0', overrideVersion: 0 };
const lanes = { A: 'a', B: 'b' };
const base = { siteKey: 's', devicePartition: 'd', category: 'cutting', plant: 'sendai', scheduleSource: 'both',
  board: { siteKey: 's', items: [{ ...ref, version: 0, originalResourceCd: 'A', effectiveResourceCd: 'A', isCompleted: false }],
    registeredFseibans: ['1'], uncheckedFseibans: [], sourceRevision: 's0', laneRevisions: lanes } } as unknown as Confirmed;
const move = { operationType: 'resource-move' as const, payload: { sourceRevision: 's0', items: [ref], laneRevisions: lanes,
  move: { ...ref, expectedMountedResourceCd: null, resourceCd: 'B' } } };
const mount = { operationType: 'overrides' as const, payload: { sourceRevision: 's0', laneRevisions: { B: 'b' },
  items: [{ ...ref, expectedMountedResourceCd: null, mountedResourceCd: 'B' }] } };
const completion = (expectedCompleted: boolean): PlanningBoardOperationRequest => ({ operationType: 'completion',
  payload: { ...ref, rowId: 'r', intent: expectedCompleted ? 'incomplete' : 'complete', expectedCompleted } });
describe.each([false, true])('split=%s', writeSplitRecord => {
let boards = new Map<string, unknown>();
let stored: OutboxData | undefined;
let version: string | undefined;
const get = vi.fn(async (key: string) => key === 'd' ? structuredClone(stored) : key === 'outbox-version:d' ? version : structuredClone(boards.get(key)));
const send = vi.fn<(op: PlanningBoardOperation, board: Confirmed['board']) => Promise<Result>>();
const canSend = vi.fn<(op: PlanningBoardOperation) => Promise<boolean>>();
const create = () => createPlanningBoardOutbox('d', { writeSplitRecord, send, canSend, current: () => true, changed: vi.fn() });
const enqueue = (request: PlanningBoardOperationRequest, targetIds = ['i']) => create().enqueue({ ...base, ...request, targetIds });
const view = async () => project(base, (await create().read()).operations);

beforeEach(() => {
  stored = undefined;
  boards = new Map();
  vi.mocked(api.get).mockResolvedValue({ data: { registeredFseibans: [], laneRevisions: { x: 'l2' }, ...base.board, category: base.category } });
  vi.mocked(api.post).mockImplementation(async () => ({ data: { siteKey: 's', serverTime: Date.now(), times: {} } }));
  version = undefined;
  get.mockClear();
  vi.mocked(openDB).mockResolvedValue({ get, transaction: () => ({
    store: { get, getKey: async (key: string) => boards.has(key) ? key : undefined, delete: async (key: string) => boards.delete(key), put: async (data: OutboxData | string, key: string) => {
      if (typeof data === 'string' && key === 'outbox-version:d') version = data;
      else if (typeof data !== 'string' && key === 'd') stored = structuredClone(data);
      else boards.set(key, structuredClone(data));
    } }, done: Promise.resolve()
  }) } as unknown as Awaited<ReturnType<typeof openDB>>);
  canSend.mockReset().mockResolvedValue(true);
  send.mockReset().mockImplementation(async (op, board) => {
    const projected = project({ ...base, board }, [op]);
    return { sourceRevision: 's' + op.sequence, laneRevisions: { B: 'b' + op.sequence },
      items: projected.items.map(item => ({ ...item, version: op.sequence, itemRevision: 'v' + op.sequence })) };
  });
});

it('commits against the same marker without reading or copying unchanged items', async () => {
  const changed = vi.fn<(data: OutboxData) => void>();
  const box = createPlanningBoardOutbox('d', { writeSplitRecord, send, canSend, current: () => true, changed });
  const input = structuredClone({ ...base, ...move, targetIds: ['i'] });
  const items = input.board.items;
  const pending = box.enqueue(input);
  input.payload.move.resourceCd = 'C';
  input.board.items = [];
  await pending;
  const first = changed.mock.calls[0][0];
  const snapshot = structuredClone(first);
  expect(first.bases[scopeKey(base)].items).toBe(items);
  expect(first.operations[0].payload).toEqual(move.payload);
  get.mockClear();
  await box.enqueue({ ...base, ...mount, targetIds: ['i'] });
  expect(get.mock.calls).toEqual([['outbox-version:d']]);
  const second = changed.mock.calls[1][0];
  expect(second.bases[scopeKey(base)]).toBe(first.bases[scopeKey(base)]);
  expect(second.bases[scopeKey(base)].items[0]).toBe(items[0]);
  expect(second).toEqual(await create().read());
  const beforeReplay = structuredClone(second);
  await box.replay();
  expect(first).toEqual(snapshot);
  expect(second).toEqual(beforeReplay);
});

it('keeps an intervening write from another tab when committing', async () => {
  const box = create();
  await box.enqueue({ ...base, ...move, targetIds: ['i'] });
  await enqueue(mount);
  get.mockClear();
  await box.enqueue({ ...base, ...completion(false), targetIds: ['i'] });
  expect(get.mock.calls).toEqual([['outbox-version:d'], ['d']]);
  expect(stored!.operations.map(op => op.operationType)).toEqual(['resource-move', 'overrides', 'completion']);
});

it('reads an intervening tab update before sending and drops the early permission', async () => {
  const changed = vi.fn();
  const box = createPlanningBoardOutbox('d', { writeSplitRecord, send, canSend, current: () => true, changed });
  await box.enqueue({ ...base, ...move, targetIds: ['i'] });
  const other = create();
  await other.replay();
  get.mockClear();
  await box.replay();
  expect(get).toHaveBeenCalledWith('d');
  expect(send).toHaveBeenCalledTimes(1);
  expect((await box.read()).operations).toEqual([]);
});

it('does not postpone the full read with each commit', async () => {
  const box = create();
  const start = Date.now();
  const now = vi.spyOn(Date, 'now').mockReturnValue(start);
  try {
    await box.enqueue({ ...base, ...move, targetIds: ['i'] });
    now.mockReturnValue(start + 200_000);
    await box.savePairs('s', []);
    stored!.sequence = 10;
    now.mockReturnValue(start + 300_000);
    await box.enqueue({ ...base, ...mount, targetIds: ['i'] });
    expect(stored!.sequence).toBe(11);
  } finally { now.mockRestore(); }
});

it('polls only the marker after draining the queue and keeps the same board reference', async () => {
  const changed = vi.fn();
  const box = createPlanningBoardOutbox('d', { writeSplitRecord, send, canSend, current: () => true, changed });
  await enqueue(move);
  await box.replay();
  const data = await box.read();
  expect(data.operations).toEqual([]);
  expect(data.bases[scopeKey(base)]).toBeDefined();
  get.mockClear();
  changed.mockClear();
  await box.replay();
  await box.replay();
  expect(await box.read()).toBe(data);
  expect(get.mock.calls).toEqual(Array(3).fill(['outbox-version:d']));
  // A screen that missed the record while it was switching still gets it; the same reference redraws nothing.
  expect(changed.mock.calls.every(([value]) => value === data)).toBe(true);
  expect(changed).toHaveBeenCalledTimes(2);
});

it('sends another tab’s write on the next poll even after a previous drain', async () => {
  const box = create();
  await enqueue(move);
  await box.replay();
  const previous = version;
  await enqueue(completion(false));
  expect(version).not.toBe(previous);
  await box.replay();
  expect(send.mock.calls.map(([op]) => op.operationType)).toEqual(['resource-move', 'completion']);
  expect(stored!.operations).toEqual([]);
});

it('finds a write from a tab that does not know the marker within the full read interval', async () => {
  const box = create();
  await box.replay();
  await enqueue(move);
  version = undefined;
  await box.replay();
  expect(send).not.toHaveBeenCalled();
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 300_000);
  try { await box.replay(); } finally { now.mockRestore(); }
  expect(send).toHaveBeenCalledTimes(1);
});

it('replays a legacy queue without a marker and stamps subsequent writes', async () => {
  await enqueue(move);
  version = undefined;
  const box = create();
  const [pending] = (await box.read()).operations;
  await box.replay();
  expect(send.mock.calls[0][0].operationId).toBe(pending.operationId);
  expect(stored!.operations).toEqual([]);
  expect(version).toEqual(expect.any(String));
});

it('checks only the marker before sending and asks again after denial', async () => {
  const box = create();
  canSend.mockResolvedValueOnce(false);
  await box.enqueue({ ...base, ...move, targetIds: ['i'] });
  expect(canSend).toHaveBeenCalledTimes(1);
  get.mockClear();
  await box.replay();
  expect(get.mock.calls).toEqual([['outbox-version:d'], ['outbox-version:d']]);
  expect(send).not.toHaveBeenCalled();
  await box.replay();
  expect(send).toHaveBeenCalledTimes(1);
});

it('discards stored seiban edits without a process before projecting or replaying them', async () => {
  await enqueue({ operationType: 'seiban-order', payload: { process: 'cutting', sourceRevision: 's0', fseibans: [] } }, []);
  await enqueue({ operationType: 'seiban-checks', payload: { process: 'cutting', sourceRevision: 's0', uncheckedFseibans: ['1'] } }, []);
  await enqueue(move);
  for (const op of stored!.operations) Reflect.deleteProperty(op.payload, 'process');
  expect(await view()).toMatchObject({ registeredFseibans: ['1'], uncheckedFseibans: [] });
  await create().replay();
  expect(send.mock.calls.map(([op]) => op.operationType)).toEqual(['resource-move']);
  expect(stored!.operations).toEqual([]);
});

it('accepts moved display rows without replacing tests on unrelated lanes during replay', async () => {
  const unrelated = { itemId: 'test:other', resourceCd: 'Z' };
  const board = { ...base.board, testBars: [unrelated] as Confirmed['board']['testBars'] };
  await create().enqueue({ ...base, board, ...move, targetIds: ['i'] });
  const moved = { ...board.items[0]!, effectiveResourceCd: 'B', itemRevision: 'v1', version: 1, unitRequiredMinutes: 12, arrived: true };
  send.mockResolvedValueOnce({ sourceRevision: 's0', laneRevisions: { A: 'a1', B: 'b1' }, items: [moved] });
  await create().replay();
  expect((await create().read()).bases[scopeKey(base)]).toMatchObject({ items: [moved], testBars: [unrelated], laneRevisions: { A: 'a1', B: 'b1' } });
});

it('restores move, mount, completion and undo, then advances only committed references once', async () => {
  await enqueue(move);
  await enqueue(mount);
  expect((await view()).items[0]).toMatchObject({ effectiveResourceCd: 'B', mountedResourceCd: 'B' });
  await enqueue(completion(false));
  expect((await view()).items[0]).toMatchObject({ isCompleted: true, mountedResourceCd: null });
  await enqueue(completion(true));
  expect((await view()).items[0].isCompleted).toBe(false);
  await create().replay();
  await create().replay();
  expect(send).toHaveBeenCalledTimes(4);
  const sent = send.mock.calls.map(([op]) => op.payload);
  expect(sent[1]).toMatchObject({ laneRevisions: { B: 'b1' }, items: [{ itemRevision: 'v1', overrideVersion: 1, expectedMountedResourceCd: null }] });
  expect(sent[2]).toMatchObject({ expectedCompleted: false, itemRevision: 'v2' });
  expect(sent[3]).toMatchObject({ expectedCompleted: true, itemRevision: 'v3' });
  expect(stored!.operations).toEqual([]);
});

it.each(['unsupported', 'conflict'])('holds a %s destination and dependents but sends a separate rank', async reason => {
  await enqueue(move);
  await enqueue(mount);
  await enqueue(completion(false));
  await enqueue({ operationType: 'rank', payload: { ...ref, itemId: 'z', alternateRank: 3,
    sourceRevision: 's0', laneRevisions: { Z: 'z' } } }, ['z']);
  if (reason === 'unsupported') canSend.mockImplementation(async op => op.operationType === 'rank');
  else send.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_LANE' } } });
  send.mockResolvedValue({ sourceRevision: 's0', items: [] });
  await create().replay();
  expect(send.mock.calls.map(([op]) => op.operationType)).toEqual(reason === 'unsupported' ? ['rank'] : ['resource-move', 'rank']);
  expect(stored!.operations.map(op => op.state)).toEqual([reason === 'unsupported' ? 'pending' : 'conflict', 'pending', 'pending']);
  expect(stored!.operations[0].payload).toEqual(move.payload);
  expect((await create().read()).bases[scopeKey(base)].laneRevisions).toEqual(lanes);
});

it('projects registration and checks, arrivals and cancellation, and rebases a clamped timing step', async () => {
  await enqueue({ operationType: 'seiban-order', payload: { process: 'cutting', sourceRevision: 's0', expectedUncheckedFseibans: [], fseibans: ['2'], addByDueDate: true } }, []);
  await enqueue({ operationType: 'seiban-checks', payload: { process: 'cutting', sourceRevision: 's0', expectedUncheckedFseibans: [], uncheckedFseibans: ['1'] } }, []);
  await enqueue({ operationType: 'arrival', payload: { ...ref, recorded: true } });
  expect((await view()).items[0].arrived).toBe(true);
  await enqueue({ operationType: 'arrival', payload: { ...ref, recorded: false } });
  await enqueue({ operationType: 'first-process-arrival', payload: { ...ref, state: 'excluded' } });
  const at = (n: number) => new Date(60000 * n).toISOString();
  for (const n of [1, 2, 3]) await enqueue({ operationType: 'mount-timing', payload: {
    itemId: 'i', sourceRowId: 'r', expectedCountingStartedAt: at(n), countingStartedAt: at(n + 1) } });
  expect(await view()).toMatchObject({ registeredFseibans: ['1', '2'], uncheckedFseibans: ['1'],
    items: [{ manualArrivalDate: null, firstProcessState: 'excluded', countingStartedAt: at(4) }] });
  send.mockImplementation(async op => ({ sourceRevision: 's1', items: [], countingStartedAt: op.sequence === 6 ? at(5) : op.operationType === 'mount-timing' ? op.payload.countingStartedAt : undefined,
    ...(op.operationType === 'seiban-order' ? { seibanOrder: ['2', '1'], uncheckedFseibans: [] } : {}) }));
  await create().replay();
  expect(send).toHaveBeenCalledTimes(8);
  expect(send.mock.calls[1][0].payload).toMatchObject({ process: 'cutting', sourceRevision: 's1', expectedSeibanOrder: ['2', '1'], expectedUncheckedFseibans: [] });
  expect(send.mock.calls[6][0].payload).toMatchObject({ expectedCountingStartedAt: at(5), countingStartedAt: at(6) });
  expect(send.mock.calls[7][0].payload).toMatchObject({ expectedCountingStartedAt: at(6), countingStartedAt: at(7) });
  expect(stored!.operations).toEqual([]);
});

const row = (itemId: string, extra: object) => ({ ...ref, itemId, version: 0, fseiban: 'F', processOrder: '10', isCompleted: false, arrived: true, ...extra });
const withItems = (items: object[]) => ({ ...base, board: { ...base.board, items } }) as unknown as Confirmed;
const arrivalOp = (itemId: string, recorded: boolean) => ({ operationType: 'arrival' as const, payload: { ...ref, itemId, recorded } });

it('recomputes the pair wait after an offline arrival and its cancel, and after the send', async () => {
  const pair = withItems([row('a', { fhincd: 'A', pairPartCode: 'B', waitingForPair: true }),
    row('b', { fhincd: 'B', pairPartCode: 'A', waitingForPair: false, arrived: false, arrivedWithoutManual: false }),
    row('c', { fhincd: 'C', pairPartCode: 'Z', waitingForPair: true })]);
  const waiting = async () => project(pair, (await create().read()).operations).items.map(i => i.waitingForPair);
  await create().enqueue({ ...pair, ...arrivalOp('b', true), targetIds: ['b'] });
  expect(await waiting()).toEqual([false, false, true]);
  await create().enqueue({ ...pair, ...arrivalOp('b', false), targetIds: ['b'] });
  expect(await waiting()).toEqual([true, false, true]);
  stored = undefined;
  send.mockImplementation(async (op, board) => ({ sourceRevision: 's1', items: project({ ...pair, board }, [op]).items.filter(i => i.itemId === 'b') }));
  await create().enqueue({ ...pair, operationType: 'arrival', payload: { ...ref, itemId: 'b', recorded: true, expectedManualArrivalDate: null }, targetIds: ['b'] });
  await create().replay();
  const sent = (await create().read()).bases[scopeKey(base)].items;
  expect(sent.map(i => i.waitingForPair)).toEqual([false, false, true]);
});

it('does not count a cutting row of the counterpart part as arrived', async () => {
  const pair = withItems([row('a', { fhincd: 'A', pairPartCode: 'B', waitingForPair: false }),
    row('b', { fhincd: 'B', pairPartCode: 'A', waitingForPair: false, originalResourceCd: '305', manualArrivalDate: '2026-12-29', arrivedWithoutManual: false }),
    row('cut', { fhincd: 'B', originalResourceCd: '021' })]);
  pair.board.resourceCategories = { '305': 'grinding', '021': 'cutting' };
  await create().enqueue({ ...pair, ...arrivalOp('b', false), targetIds: ['b'] });
  expect(project(pair, (await create().read()).operations).items[0].waitingForPair).toBe(true);
});

it('does not wait for a counterpart without standard hours', async () => {
  const pair = withItems([row('a', { fhincd: 'A', pairPartCode: 'B', waitingForPair: false, arrived: false }),
    row('b', { fhincd: 'B', standardHoursMissing: true, arrived: false })]);
  await create().enqueue({ ...pair, ...arrivalOp('a', true), targetIds: ['a'] });
  expect(project(pair, (await create().read()).operations).items[0]).toMatchObject({ arrived: true, waitingForPair: false });
});

it('keeps a first process arrived after cancelling its manual arrival', async () => {
  const first = (extra: object) => withItems([row('i', { isFirstProcess: true, ...extra })]);
  const cancel = async (confirmed: Confirmed) => {
    await create().enqueue({ ...confirmed, operationType: 'first-process-arrival', payload: { ...ref, state: null }, targetIds: ['i'] });
    return project(confirmed, (await create().read()).operations).items[0].arrived;
  };
  expect(await cancel(first({ firstProcessState: 'arrived', arrivedWithoutManual: true }))).toBe(true);
  stored = undefined;
  expect(await cancel(first({ firstProcessState: 'arrived' }))).toBe(false);
  // An older snapshot has no unmarked value, but it knows the placement.
  stored = undefined;
  expect(await cancel(first({ firstProcessState: 'arrived', placement: { shelves: [] } }))).toBe(true);
});

it('keeps an unmarked arrived first process arrived when marked and then cleared offline', async () => {
  const confirmed = withItems([row('i', { isFirstProcess: true, firstProcessState: null })]);
  for (const state of ['arrived', null] as const) await create().enqueue({ ...confirmed,
    operationType: 'first-process-arrival', payload: { ...ref, state }, targetIds: ['i'] });
  expect(project(confirmed, (await create().read()).operations).items[0].arrived).toBe(true);
});

it('uses the existing direct write queue when local operation is disabled', async () => {
  const save = vi.fn(async () => ({}));
  const { result, unmount } = renderHook(() => usePlanningBoardWriteQueue({ scope: 's', items: base.board.items,
    order: [], sourceRevision: 's0', refresh: vi.fn(async () => undefined), onStart: vi.fn(), onSuccess: vi.fn(), onError: vi.fn() }));
  act(() => { result.current.enqueue({ localRequest: mount, save, apply: display => display, label: '取付', itemIds: ['i'], seibans: [] }); });
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(stored).toBeUndefined();
  unmount();
});

it.each<PlanningBoardOperationRequest>([
  { operationType: 'seiban-order', payload: { process: 'cutting', sourceRevision: 's0', expectedUncheckedFseibans: [], fseibans: ['1'] } },
  { operationType: 'seiban-checks', payload: { process: 'cutting', sourceRevision: 's0', expectedUncheckedFseibans: [], uncheckedFseibans: ['1'] } },
  { operationType: 'arrival', payload: { ...ref, recorded: false } },
  { operationType: 'first-process-arrival', payload: { ...ref, state: 'arrived' } },
  { operationType: 'mount-timing', payload: { itemId: 'i', expectedCountingStartedAt: '2026-01-01T00:00:00Z', countingStartedAt: '2026-01-01T00:01:00Z' } }
])('finishes $operationType and its dependent after conflict across restart', async request => {
  await enqueue(request);
  await enqueue(completion(false));
  send.mockRejectedValueOnce({ response: { status: 409, data: { details: { conflict: { kind: 'version_conflict', origin: 'unknown' } } } } });
  await create().replay();
  await create().replay();
  expect(stored!.operations).toEqual([]);
  expect(send.mock.calls.at(-1)![0].operationType).toBe('completion');
});

it('advances unchanged item versions through arrival, cancellation and first-process writes', async () => {
  for (const recorded of [true, false]) await enqueue({ operationType: 'arrival', payload: { ...ref, recorded, expectedManualArrivalDate: null } });
  for (const state of ['arrived', null] as const) await enqueue({ operationType: 'first-process-arrival',
    payload: { ...ref, state, expectedFirstProcessState: null } });
  send.mockImplementation(async (op, board) => ({ sourceRevision: 's0', items: project({ ...base, board }, [op]).items }));
  await create().replay();
  expect(send.mock.calls[1][0].payload).toMatchObject({ ...ref, expectedManualArrivalDate: expect.any(String) });
  expect(send.mock.calls[3][0].payload).toMatchObject({ ...ref, expectedFirstProcessState: 'arrived' });
  expect((await create().read()).bases[scopeKey(base)].items[0]).toMatchObject({ manualArrivalDate: null, firstProcessState: null });
  expect(stored!.operations).toEqual([]);
});

it('keeps the viewed order and revision together after an independent lane acknowledgement', async () => {
  await enqueue(move);
  await enqueue({ operationType: 'seiban-order', payload: { process: 'cutting', sourceRevision: 's0', expectedUncheckedFseibans: [], fseibans: [] } }, []);
  send.mockResolvedValueOnce({ sourceRevision: 'remote', items: [] }).mockRejectedValueOnce({
    response: { status: 409, data: { details: { conflict: { kind: 'version_conflict', origin: 'other_terminal' } } } } });
  await create().replay();
  expect(send.mock.calls[1][0].payload).toMatchObject({ sourceRevision: 's0', expectedSeibanOrder: ['1'] });
  expect((await create().read()).bases[scopeKey(base)]).toMatchObject({ sourceRevision: 's0', registeredFseibans: ['1'] });
  expect(stored!.operations[0].conflict?.origin).toBe('other_terminal');
});

it('advances a different item on the completed lane only when the locked previous revision agrees', async () => {
  await enqueue(completion(false));
  await enqueue({ operationType: 'rank', payload: { ...ref, itemId: 'other', sourceRevision: 's0', laneRevisions: { A: 'a' }, alternateRank: 1 } }, ['other']);
  send.mockResolvedValueOnce({ sourceRevision: 's1', items: [], previousLaneRevisions: { A: 'a' }, laneRevisions: { A: 'done' } });
  await create().replay();
  expect(send.mock.calls[1][0].payload).toMatchObject({ laneRevisions: { A: 'done' } });
  expect(stored!.operations).toEqual([]);
});
});
