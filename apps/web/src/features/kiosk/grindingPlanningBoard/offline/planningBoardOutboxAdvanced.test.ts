vi.mock('../../../../api/domains/clients', () => ({ postClientLogs: vi.fn(async () => undefined) }));
import { boardTarget } from '@raspi-system/shared-types';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../../../../api/http';

import { sendAdvanced } from './planningBoardAdvancedReplay';
import { createPlanningBoardOutbox, PlanningBoardOutboxPreconditionError, project, scopeKey } from './planningBoardOutbox';
import { projectMinutes } from './planningBoardOutboxPieces';
import { sendPlanningBoardOperation } from './planningBoardOutboxSender';
import { projectDueDetail, projectPairs, pruneTestBars, resolveAliases } from './planningBoardOutboxTestBars';

import type { Confirmed, OutboxData, Result } from './planningBoardOutbox';
import type { PlanningBoardOperation, PlanningBoardOperationRequest, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

vi.mock('idb', () => ({ openDB: vi.fn() }));
vi.mock('../../../../api/http', () => ({ api: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() } }));
const base = { devicePartition: 'd', siteKey: 's', plant: 'sendai', category: 'cutting', scheduleSource: 'both',
  board: { siteKey: 's', sourceRevision: 's0', registeredFseibans: ['S'], resources: ['A'], testBars: [],
    laneRevisions: { A: '0' }, items: [{ itemId: 'i', sourceRowId: 'r', fseiban: 'S', itemRevision: 'v1', version: 1, originalDueDate: '2099-01-01' }] } } as unknown as Confirmed;
const guard = { sourceRevision: 's0', laneRevisions: { A: '0' } };
const ref = { itemId: 'test:local-a', itemRevision: 'test:local-a:1', overrideVersion: 1 };
describe.each([false, true])('split=%s', writeSplitRecord => {
let boards = new Map<string, unknown>();
let stored: OutboxData | undefined;
const send = vi.fn<(op: PlanningBoardOperation, board: Confirmed['board']) => Promise<Result>>();
const open = () => createPlanningBoardOutbox('d', { writeSplitRecord, send, changed: vi.fn(), canSend: async () => true, current: () => true });
const enqueue = (request: PlanningBoardOperationRequest, targetIds = [ref.itemId]) => open().enqueue({ ...base, ...request, targetIds });
const view = async () => {
  const data = await open().read();
  return project({ ...base, board: data.bases[scopeKey(base)] }, data.operations);
};
beforeEach(() => {
  stored = undefined;
  boards = new Map();
  vi.mocked(api.get).mockImplementation(async path => ({ data: path.endsWith('/resource-minutes')
    ? { siteKey: 's', values: [{ resourceCd: 'A', fhincd: 'F', perUnitMinutes: 99, setupMinutes: 1 }] }
    : path.endsWith('/pairs') ? { pairs: [{ id: 'other', firstPartCode: 'a', secondPartCode: 'c' }] }
    : path.endsWith('/due-detail') ? { scopeRevision: 'new', sourceGenerationToken: 'g' }
    : { ...base.board, category: 'cutting', items: [] } }));
  vi.mocked(api.post).mockResolvedValue({ data: { siteKey: 's', serverTime: Date.now(), times: {} } });
  const get = async (key: string) => structuredClone(key === 'd' ? stored : boards.get(key));
  vi.mocked(openDB).mockResolvedValue({ get, close: vi.fn(), transaction: () => ({
    store: { get, delete: async (key: string) => boards.delete(key), put: async (data: OutboxData, key: string) => {
      if (key === 'd') stored = structuredClone(data);
      else boards.set(key, structuredClone(data));
    } }, done: Promise.resolve()
  }) } as unknown as Awaited<ReturnType<typeof openDB>>);
  send.mockReset();
});
const due = { operationType: 'due-scope', payload: { scope: { kind: 'processing', processingType: 'P' },
  sourceGenerationToken: 'g', scopeRevision: 'v', fseiban: 'S', dueDate: '2099-01-02' } } as const;
const pair = { operationType: 'pair/create' as const, payload: { id: 'local-p', firstPartCode: 'a', firstPartName: 'A',
  secondPartCode: 'b', secondPartName: 'B', expectedMemberships: ['a', 'b'].map(partCode => ({ partCode, partner: null, pairId: null })) } };
const remove = { operationType: 'pair/delete' as const, payload: { id: 'local-p', expectedMemberships: [
  { partCode: 'a', partner: 'b', pairId: 'local-p' }, { partCode: 'b', partner: 'a', pairId: 'local-p' }] } };

it('drops a legacy seiban edit without a process and replays the queued due scope', async () => {
  await enqueue({ operationType: 'seiban-order', payload: { process: 'cutting', sourceRevision: 's0', fseibans: [] } }, []);
  await enqueue(due, ['r']);
  Reflect.deleteProperty(stored!.operations[0].payload, 'process');
  send.mockResolvedValueOnce({ sourceRevision: 's0', items: [], sourceGenerationToken: 'g', scopeRevision: 'next' });
  await open().replay();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0]).toMatchObject({ operationType: 'due-scope', payload: { laneCategory: 'cutting', fseiban: 'S' } });
  expect(stored!.operations).toEqual([]);
});

it('saves the selected due scope and sends its original snapshot with the operation header', async () => {
  await enqueue(due, ['r']);
  expect((await view()).items[0].effectiveDueDate).toBe(due.payload.dueDate);
  vi.mocked(api.put).mockResolvedValueOnce({ data: { success: true, sourceGenerationToken: 'g', scopeRevision: 'next' } });
  send.mockImplementationOnce(async op => {
    if (op.operationType !== 'due-scope') throw new Error();
    return sendAdvanced(op, 's0');
  });
  await open().replay();
  expect(api.put).toHaveBeenCalledWith(expect.stringContaining('/S/due-scope'), expect.objectContaining({ scopeRevision: 'v' }),
    { headers: expect.objectContaining({ 'x-planning-board-operation-id': send.mock.calls[0][0].operationId }) });
  expect((await view()).items[0].effectiveDueDate).toBe(due.payload.dueDate);
  expect(stored?.operations).toHaveLength(0);
});

it.each([due, pair, remove])('automatically cancels stale $operationType with no trusted times', async request => {
  await enqueue(request);
  send.mockRejectedValueOnce({ response: { status: 409, data: { details: { conflict: { kind: 'version_conflict', origin: 'other_terminal' } } } } });
  await open().replay();
  await open().replay();
  expect(send).toHaveBeenCalledTimes(1);
  expect(stored?.operations).toEqual([]);
  expect(stored?.decisions?.[0].action).toBe('cancel');
});

it('projects membership and rewrites both expected IDs before a queued removal', async () => {
  await enqueue(pair);
  expect(projectPairs([], stored!.operations)[0].id).toBe('local-p');
  await enqueue(remove);
  expect(projectPairs([], stored!.operations)).toEqual([]);
  send.mockResolvedValueOnce({ sourceRevision: 's0', items: [], pair: { ...pair.payload, id: 'server-p' } })
    .mockResolvedValueOnce({ sourceRevision: 's0', items: [] });
  await open().replay();
  expect(send.mock.calls[1][0].payload).toMatchObject({ id: 'server-p', expectedMemberships: [
    { pairId: 'server-p', partner: 'b' }, { pairId: 'server-p', partner: 'a' }] });
  expect(stored?.pairs?.s).toEqual([]);
  expect(stored?.pairIds).toEqual({});
});

it('migrates legacy pair aliases and retains expired aliases only while referenced', async () => {
  await enqueue(remove);
  const data = stored!;
  data.pairIds = { 'local-p': 'server-p', old: { serverId: 'unused', updatedAt: 1 } };
  pruneTestBars(data);
  expect(data.pairIds).toEqual({ 'local-p': { serverId: 'server-p', updatedAt: expect.any(Number) } });
  data.pairIds['local-p'] = { serverId: 'server-p', updatedAt: 1 };
  resolveAliases(data, data.operations[0]);
  pruneTestBars(data);
  expect(data.pairIds['local-p']).toBeDefined();
  data.operations = [];
  pruneTestBars(data);
  expect(data.pairIds).toEqual({});
});

it('advances the expected and sent due revisions together', async () => {
  await enqueue(structuredClone(due), ['r']);
  await enqueue(structuredClone(due), ['r']);
  send.mockResolvedValue({ ...guard, items: [], scopeRevision: 'next', sourceGenerationToken: 'g' });
  await open().replay();
  expect(send.mock.calls[1][0]).toMatchObject({ expected: { scopeRevision: 'next' }, payload: { scopeRevision: 'next' } });
});

it('recovers a lost create, then advances aliases, lane guards, versions and undo in sequence', async () => {
  const create = { ...guard, tempId: 'local-a', resourceCd: 'A', minutes: 30 };
  const edit = { ...guard, id: 'local-a', expectedVersion: 1 };
  await enqueue({ operationType: 'test-bar/create', payload: create });
  await enqueue({ operationType: 'test-bar/minutes', payload: { ...edit, minutes: 60 } });
  await enqueue({ operationType: 'test-bar/name', payload: { ...edit, partName: 'local-a' } });
  await enqueue({ operationType: 'test-bar/mount', payload: { ...edit, intent: 'mount' } });
  expect((await view()).testBars?.[0]).toMatchObject({ minutes: 60, name: 'local-a', mountedResourceCd: 'A', countingStartedAt: expect.any(String) });
  await enqueue({ operationType: 'test-bar/completion', payload: { ...edit, intent: 'complete' } });
  expect((await view()).testBars?.[0].isCompleted).toBe(true);
  await enqueue({ operationType: 'test-bar/completion', payload: { ...edit, intent: 'incomplete' } });
  await enqueue({ operationType: 'test-bar/create', payload: { ...create, tempId: 'local-b', afterItem: ref } });
  const second = { ...ref, itemId: 'test:local-b', itemRevision: 'test:local-b:1' };
  await enqueue({ operationType: 'resource-order/bulk', payload: { ...guard, resourceCd: 'A', movedIds: [ref.itemId], items: [second, ref] } });
  await enqueue({ operationType: 'resource-order', payload: { ...guard, ...ref, targetItemId: second.itemId,
    targetItemRevision: second.itemRevision, targetOverrideVersion: 1, placement: 'before' } });
  await enqueue({ operationType: 'rank', payload: { ...guard, ...ref, alternateRank: 1 } });
  await enqueue({ operationType: 'test-bar/delete', payload: edit });
  await enqueue({ operationType: 'test-bar/restore', payload: { ...edit, restoreAfterItemId: second.itemId } });
  await enqueue({ operationType: 'test-bar/delete', payload: edit });
  await open().close();
  const snapshot = await view();
  expect(snapshot.testBars?.find(b => b.itemId === ref.itemId)?.deletedAt).toBeTruthy();
  const ledger = new Map<string, Result>();
  let bars: GrindingPlanningBoardTestBar[] = [];
  send.mockImplementation(async (op, board) => {
    const saved = ledger.get(op.operationId);
    if (saved) return saved;
    let testBar: GrindingPlanningBoardTestBar | undefined;
    if (op.operationType.startsWith('test-bar/')) {
      const projected = project({ ...base, board }, [op]);
      const first = op.operationType === 'test-bar/create';
      const itemId = first ? 'test:server-' + op.sequence : 'test:server-1';
      const version = first ? 1 : (board.testBars?.find(b => b.itemId === itemId)?.version ?? 0) + 1;
      testBar = { ...projected.testBars!.at(-1)!, itemId, itemRevision: itemId + ':' + version, version };
      bars = [...bars.filter(b => b.itemId !== itemId), ...testBar.deletedAt ? [] : [testBar]];
    }
    const result = { sourceRevision: 's' + op.sequence, laneRevisions: { A: String(op.sequence) }, items: [], testBar, testBars: bars };
    ledger.set(op.operationId, result);
    if (op.sequence === 1) throw new Error('response lost');
    return result;
  });
  await open().replay();
  expect(stored?.testBarIds).toBeUndefined();
  stored!.operations[0].retryAt = 0;
  await open().replay();
  expect(send.mock.calls[0][0].operationId).toBe(send.mock.calls[1][0].operationId);
  expect(ledger.size).toBe(13);
  expect(stored?.operations).toEqual([]);
  expect(stored?.testBarIds?.['local-a']).toMatchObject({ serverId: 'server-1', serverVersion: 9 });
  const sent = send.mock.calls.slice(1).map(([op]) => op.payload);
  expect(sent[2]).toMatchObject({ id: 'server-1', expectedVersion: 2, partName: 'local-a' });
  expect(sent[6]).toMatchObject({ afterItem: { itemId: 'test:server-1', overrideVersion: 6 } });
  expect(sent[7]).toMatchObject({ movedIds: ['test:server-1'], items: [{ itemId: 'test:server-7' }, { itemId: 'test:server-1' }] });
  expect(sent[8]).toMatchObject({ itemId: 'test:server-1', targetItemId: 'test:server-7' });
  expect(sent[9]).toMatchObject({ itemId: 'test:server-1' });
  expect(sent[11]).toMatchObject({ restoreAfterItemId: 'test:server-7', expectedVersion: 7 });
  expect(sent[12]).toMatchObject({ id: 'server-1', expectedVersion: 8, laneRevisions: { A: '12' } });
  const attempted = { ...send.mock.calls[0][0], operationType: 'test-bar/delete', payload: edit, firstSentAt: 1 } as PlanningBoardOperation;
  resolveAliases(stored!, attempted);
  expect(attempted.payload).toEqual(edit);
});

it('advances only matching row and lane guards after a due change before replaying a rank and override', async () => {
  await enqueue(due, ['seiban:S', 'r']);
  const item = { itemId: 'i', itemRevision: 'v1', overrideVersion: 1 };
  await enqueue({ operationType: 'rank', payload: { ...guard, ...item, alternateRank: 2 } }, ['i']);
  await enqueue({ operationType: 'overrides', payload: { ...guard, items: [{ ...item, expectedMountedResourceCd: null }] } }, ['i']);
  const saved = { ...base.board.items[0], itemRevision: 'v2', version: 2, previousItemRevision: 'v1', previousOverrideVersion: 1 };
  vi.mocked(api.put).mockResolvedValueOnce({ data: { success: true, scopeRevision: 'next', sourceGenerationToken: 'g',
    items: [saved], previousLaneRevisions: { A: '0' }, laneRevisions: { A: '1' } } });
  send.mockImplementation(async op => {
    if (op.operationType === 'due-scope') return sendAdvanced(op, 's0');
    if (op.expected.items[0].itemRevision !== 'v2' || op.expected.laneRevisions?.A !== '1') throw new Error('stale');
    return { sourceRevision: 's0', items: [saved] };
  });
  await open().replay();
  expect(stored?.operations).toEqual([]);
  expect(send.mock.calls[2][0].payload).toMatchObject({ items: [{ itemRevision: 'v2', overrideVersion: 2 }] });
});

it('inherits the parent on processing clear and drops both planning dates on parent clear', async () => {
  const parent = '2099-02-10';
  const original = { fseiban: 'S', machineName: null, dueDate: null, processingTypeDueDates: [{ processingType: 'P', dueDate: null }],
    parts: [{ processes: [{ rowId: 'r' }], processingType: 'P', effectiveDueDate: '2099-01-01' }] };
  const snapshot = { original, alternate: { ...original, dueDate: parent, processingTypeDueDates: [{ processingType: 'P', dueDate: '2099-02-11' }] } } as unknown as Parameters<typeof projectDueDetail>[0];
  await enqueue({ ...due, payload: { ...due.payload, dueDate: '', inheritedDueDate: parent } }, ['r']);
  expect((await view()).items[0].effectiveDueDate).toBe(parent);
  expect(projectDueDetail(snapshot, stored!.operations).alternate).toMatchObject({
    processingTypeDueDates: [{ dueDate: parent }], parts: [{ effectiveDueDate: parent }] });
  await enqueue({ ...due, payload: { ...due.payload, dueDate: '', scope: { kind: 'seiban' } } }, ['r']);
  expect((await view()).items[0].effectiveDueDate).toBe('2099-01-01');
  expect(projectDueDetail(snapshot, stored!.operations).alternate).toMatchObject(original);
});

const localCreate = { operationType: 'test-bar/create', payload: { ...guard, tempId: 'local-a', resourceCd: 'A', minutes: 30 } } as const;
async function createdBar() {
  await enqueue(localCreate);
  const bar = { ...(await view()).testBars![0], itemId: 'test:server', itemRevision: 'test:server:1' };
  send.mockResolvedValueOnce({ ...guard, items: [], testBar: bar, testBars: [bar] });
  await open().replay();
  return bar;
}
async function prependBar(change: Partial<GrindingPlanningBoardTestBar> = {}) {
  const a = await createdBar();
  await open().enqueue({ ...base, board: await view(), targetIds: ['test:local-b'], operationType: 'test-bar/create',
    payload: { ...localCreate.payload, tempId: 'local-b' } });
  const b = { ...a, sequence: 2, itemId: 'test:second', itemRevision: 'test:second:1' };
  const shifted = { ...a, alternateRank: 2, version: 2, itemRevision: 'test:server:2', ...change };
  send.mockResolvedValueOnce({ ...guard, items: [], testBar: b, testBars: [b, shifted] });
  await open().replay();
  return { a: shifted, b };
}

it('undoes B then A after inserting B at the head of the same lane', async () => {
  const { a, b } = await prependBar();
  for (const [id, bar] of [['local-b', b], ['local-a', a]] as const) {
    await open().enqueue({ ...base, board: await view(), targetIds: [bar.itemId], operationType: 'test-bar/delete',
      payload: { ...guard, id, expectedVersion: 1 } });
    const deleted = { ...bar, deletedAt: new Date().toISOString(), version: bar.version + 1, itemRevision: bar.itemId + ':' + (bar.version + 1) };
    send.mockResolvedValueOnce({ ...guard, items: [], testBar: deleted, testBars: bar === b ? [a] : [] });
    await open().replay();
    expect(send.mock.calls.at(-1)![0].payload).toMatchObject({ id: bar.itemId.slice(5), expectedVersion: bar.version });
    expect(stored?.operations).toEqual([]);
  }
});

it.each([{ minutes: 90 }, { name: 'edited' }])('does not adopt a rank shift with a concurrent edit %o', async change => {
  await prependBar(change);
  expect(stored?.testBarIds?.['local-a'].serverVersion).toBe(1);
});

it('holds create undo against another terminal edit rather than adopting the refreshed version', async () => {
  const bar = await createdBar();
  const refreshed = { ...bar, version: 2, itemRevision: 'test:server:2', minutes: 90 };
  await open().enqueue({ ...base, board: { ...base.board, testBars: [refreshed] }, targetIds: [bar.itemId],
    operationType: 'test-bar/delete', payload: { ...guard, id: 'local-a', expectedVersion: 1 } });
  send.mockRejectedValueOnce({ response: { status: 409, data: { details: { conflict: { kind: 'version_conflict', origin: 'other_terminal' } } } } });
  await open().replay();
  expect(stored?.operations[0]).toMatchObject({ state: 'conflict', payload: { id: 'server', expectedVersion: 1 } });
  await open().replay();
  expect(stored?.operations).toEqual([]);
});

it('filters unrelated bars on delete and restores a tombstone after reload and another queued write', async () => {
  const bar = await createdBar();
  const deleted = { ...bar, deletedAt: new Date().toISOString(), version: 2, itemRevision: 'test:server:2' };
  await enqueue({ operationType: 'test-bar/delete', payload: { ...guard, id: 'server', expectedVersion: 1 } });
  send.mockResolvedValueOnce({ ...guard, items: [], testBar: deleted, testBars: [{ ...bar, itemId: 'test:other', resourceCd: 'B' }] });
  await open().replay();
  expect((await view()).testBars).toEqual([deleted]);
  await enqueue(pair);
  await enqueue({ operationType: 'test-bar/restore', payload: { ...guard, id: 'server', expectedVersion: 2 } });
  expect((await view()).testBars).toMatchObject([{ itemId: bar.itemId, deletedAt: null }]);
  stored!.testBarIds!['local-a'].updatedAt = stored!.deletedBars!.server.updatedAt = 1;
  pruneTestBars(stored!);
  expect(stored!.deletedBars!.server).toBeDefined();
  stored!.operations = [];
  pruneTestBars(stored!);
  expect(stored!.deletedBars).toEqual({});
  expect(stored!.testBarIds).toEqual({});
});

const piece = { parentItemId: 'parent', fhincd: 'F', itemRevision: 'v1', expectedPieceSetVersion: 1 };
const item = { ...piece, itemId: 'i' };
const done = { ...item, pieceId: 'p', intent: 'complete' as const };
const minutes = { expectedSettingsVersion: 0, resourceCd: 'A', fhincd: 'F', perUnitMinutes: 4, setupMinutes: 2, expectedMinutes: null, expectedOpIds: [] };
const changes: PlanningBoardOperationRequest[] = [
  { operationType: 'piece/split', payload: { ...piece, quantities: [1, 1] } },
  { operationType: 'piece/merge', payload: { ...piece, pieceIds: ['p', 'q'], itemRevisions: { i: 'v1' } } },
  { operationType: 'piece/ops-split', payload: { ...item, fromOpNo: 2 } },
  { operationType: 'piece/ops-merge', payload: item },
  { operationType: 'piece/ops-clear', payload: { ...item, scope: 'piece' } },
  { operationType: 'piece/ops-configure', payload: { ...item, resourceCd: 'A', minutes: [4], expectedMinutes: null, expectedOpIds: [] } },
  { operationType: 'resource-minutes/value', payload: { ...minutes, ops: [{ opNo: 1, minutes: 4 }] } }
];
it.each(changes)('restores $operationType and blocks dependent writes through conflict', async request => {
  await enqueue(request, ['i']);
  const [saved] = (await open().read()).operations;
  expect(saved.operationType).toBe(request.operationType);
  if (!('fhincd' in request.payload)) throw new Error();
  const body = saved.operationType === 'resource-minutes/value'
    ? { siteKey: 's', values: [], savedOpIds: ['op'], savedMinutes: null }
    : { parentItemId: 'parent', pieces: [], pieceSetVersion: 2 };
  const method = saved.operationType === 'resource-minutes/value' ? api.put : api.post;
  vi.mocked(method).mockResolvedValueOnce({ data: body });
  if (saved.operationType === 'resource-minutes/value' || saved.operationType === 'piece/split' ||
      saved.operationType === 'piece/merge' || saved.operationType === 'piece/ops-split' || saved.operationType === 'piece/ops-merge' ||
      saved.operationType === 'piece/ops-clear' || saved.operationType === 'piece/ops-configure') {
    await sendAdvanced(saved, 's0');
    expect(method).toHaveBeenLastCalledWith(expect.stringContaining(saved.operationType.replace('piece/', 'pieces/').replace('ops-', 'ops/')),
      expect.any(Object), { headers: expect.objectContaining({ 'x-planning-board-operation-id': saved.operationId }) });
  }
  await expect(enqueue({ operationType: 'piece/completion', payload: done }, ['i'])).rejects.toThrow();
  send.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'STALE_SESSAKU_PIECES' } } });
  await open().replay();
  expect((await open().read()).operations[0]).toMatchObject({ operationId: saved.operationId, state: 'conflict' });
  await expect(enqueue({ operationType: 'piece/op-completion', payload: { ...done, opNo: 1 } }, ['i'])).rejects.toThrow();
  await open().replay();
  expect(send).toHaveBeenCalledTimes(1);
  expect(stored?.operations).toEqual([]);
});
it('projects piece completion and undo after reopening and advances by exact item ID', async () => {
  await enqueue({ operationType: 'piece/completion', payload: done }, ['i']);
  expect((await view()).items[0].isCompleted).toBe(true);
  await enqueue({ operationType: 'piece/op-completion', payload: { ...done, opNo: 1, intent: 'incomplete' } }, ['i']);
  expect((await view()).items[0].isCompleted).toBe(false);
  const response = { parentItemId: 'parent', previousItemRevisions: { i: 'v1' }, pieceSetVersion: 2, pieces: [{ itemId: 'i', itemRevision: 'v2' }] };
  vi.mocked(api.put).mockResolvedValue({ data: response });
  send.mockImplementation(op => {
    if (op.operationType !== 'piece/completion' && op.operationType !== 'piece/op-completion') throw new Error();
    return sendAdvanced(op, 's0');
  });
  await open().replay();
  expect(send.mock.calls[1][0].payload).toMatchObject({ itemRevision: 'v2', expectedPieceSetVersion: 2 });
  expect((await open().read()).operations).toHaveLength(0);
});
it('restores minutes, projects processing and setup, then chains confirmed values', async () => {
  const snapshot = { siteKey: 's', values: [], ownSourceResourceCds: [] };
  await open().saveMinutes(snapshot);
  const board = { ...base.board, items: [{ ...base.board.items[0], fhincd: 'F', plannedQuantity: 3, effectiveResourceCd: 'A' }] };
  for (const perUnitMinutes of [4, 5]) await open().enqueue({ ...base, board, operationType: 'resource-minutes/value',
    payload: { ...minutes, perUnitMinutes }, targetIds: ['A:F'] });
  await expect(enqueue({ operationType: 'piece/completion', payload: done }, ['other'])).rejects.toThrow('保存中…');
  await expect(enqueue(override, ['i'])).rejects.toThrow('保存中…');
  const state = await open().read();
  expect(projectMinutes(state.resourceMinutes!.s, state.operations).values[0].perUnitMinutes).toBe(5);
  expect((await view()).items[0].requiredMinutes).toBe(17);
  const savedMinutes = { perUnitMinutes: 4, setupMinutes: 2, ops: [] };
  send.mockResolvedValue({ items: [], sourceRevision: 's0', minutesResult: { ...snapshot, savedOpIds: [], savedMinutes } });
  await open().replay();
  expect(send.mock.calls[1][0].expected).toMatchObject({ expectedMinutes: savedMinutes, expectedOpIds: [] });
  expect((await open().read()).operations).toHaveLength(0);
});

const override = { operationType: 'overrides' as const, payload: { ...guard,
  items: [{ itemId: 'i', itemRevision: 'v1', overrideVersion: 1, expectedMountedResourceCd: null, mountedResourceCd: 'A' }] } };
function sendConfirmedPiece(op: PlanningBoardOperation) {
  if (op.operationType !== 'piece/completion' && op.operationType !== 'piece/op-completion' && op.operationType !== 'piece/merge') throw new Error();
  return sendAdvanced(op, 's0');
}
const changed = { ...base.board.items[0], parentItemId: 'parent', itemRevision: 'v2', version: 2 };
const reply = { sourceRevision: 's0', items: [changed] };

it('reports each saved piece by original ID and advances queued undo after its sibling saves', async () => {
  const replied = vi.fn();
  const box = createPlanningBoardOutbox('d', { writeSplitRecord, send, changed: vi.fn(), saved: replied,
    canSend: async op => op.sequence === 1, current: () => true });
  await enqueue({ operationType: 'piece/completion', payload: done }, ['i']);
  await enqueue({ operationType: 'piece/completion', payload: { ...done, itemId: 'j', pieceId: 'q' } }, ['j']);
  const firstId = stored!.operations[0].operationId;
  stored!.operations[1].originalOperationId = 'original-j';
  const a = { ...changed, pieceSetVersion: 2, isCompleted: true };
  const b = { ...a, itemId: 'j', itemRevision: 'j2', isCompleted: false };
  const saved = { ...b, itemRevision: 'j3', pieceSetVersion: 3, isCompleted: true };
  vi.mocked(api.put).mockResolvedValueOnce({ data: { parentItemId: 'parent', pieceSetVersion: 2,
    previousItemRevisions: { i: 'v1', j: 'v1' }, pieces: [a, b] } });
  send.mockImplementationOnce(sendConfirmedPiece);
  await box.replay();
  expect(replied).toHaveBeenCalledTimes(1);
  expect(replied.mock.lastCall).toMatchObject([{ operationId: firstId }, { items: expect.arrayContaining([a]) }]);
  const pending = (await open().read()).operations[0];
  if (pending.operationType !== 'piece/completion') throw new Error();
  expect(pending.payload).toMatchObject({ itemRevision: 'j2', expectedPieceSetVersion: 2 });
  await enqueue({ operationType: 'piece/completion', payload: { ...pending.payload, intent: 'incomplete' } }, ['j']);
  vi.mocked(api.put).mockResolvedValueOnce({ data: { parentItemId: 'parent', pieceSetVersion: 3,
    previousItemRevisions: { i: 'v2', j: 'j2' }, pieces: [{ ...a, pieceSetVersion: 3 }, saved] } });
  send.mockImplementationOnce(sendConfirmedPiece).mockRejectedValueOnce(new Error('offline'));
  await createPlanningBoardOutbox('d', { writeSplitRecord, send, changed: vi.fn(), saved: replied,
    canSend: async () => true, current: () => true }).replay();
  expect(replied).toHaveBeenCalledTimes(2);
  expect(replied.mock.lastCall).toMatchObject([{ originalOperationId: 'original-j' }, { items: expect.arrayContaining([saved]) }]);
  expect(send.mock.calls[2][0].payload).toMatchObject({ intent: 'incomplete', itemRevision: 'j3', expectedPieceSetVersion: 3 });
});

it('advances queued row undo through an override and a revision-only completion', async () => {
  const row = { itemId: 'i', rowId: 'r', itemRevision: 'v1', overrideVersion: 1, omitLaneRevisions: true };
  await enqueue(override, ['i']);
  await enqueue({ operationType: 'completion', payload: { ...row, intent: 'complete', expectedCompleted: false } }, ['i']);
  await enqueue({ operationType: 'completion', payload: { ...row, intent: 'incomplete', expectedCompleted: true } }, ['i']);
  const saved = { ...changed, itemRevision: 'v3', isCompleted: true };
  const replied = vi.fn();
  send.mockResolvedValueOnce(reply).mockResolvedValueOnce({ ...reply, items: [saved] })
    .mockResolvedValueOnce({ ...reply, items: [{ ...saved, itemRevision: 'v4', isCompleted: false }] });
  await createPlanningBoardOutbox('d', { writeSplitRecord, send, changed: vi.fn(), saved: replied,
    canSend: async () => true, current: () => true }).replay();
  expect(send.mock.calls[1][0].payload).toMatchObject({ itemRevision: 'v2', overrideVersion: 2 });
  expect(replied.mock.calls[1]).toMatchObject([{ operationId: send.mock.calls[1][0].operationId }, { items: [saved] }]);
  expect(send.mock.calls[2][0].payload).toMatchObject({ intent: 'incomplete', expectedCompleted: true,
    itemRevision: 'v3', overrideVersion: 2 });
  expect((await open().read()).operations).toHaveLength(0);
});

it('advances a pending piece after an override with matching revision', async () => {
  await enqueue(override, ['i']);
  await enqueue({ operationType: 'piece/completion', payload: done }, ['i']);
  send.mockResolvedValueOnce(reply).mockResolvedValueOnce(reply);
  await open().replay();
  expect(send.mock.calls[1][0]).toMatchObject({ payload: { itemRevision: 'v2', expectedPieceSetVersion: 1 },
    expected: { expectedItemRevisions: { i: 'v2' } } });
});

it('advances an override from a confirmed operation completion', async () => {
  await enqueue({ operationType: 'piece/op-completion', payload: { ...done, opNo: 1 } }, ['i']);
  await enqueue(override, ['i']);
  vi.mocked(api.put).mockResolvedValueOnce({ data: { parentItemId: 'parent', pieceSetVersion: 2,
    previousItemRevisions: { i: 'v1' }, pieces: [changed] } });
  send.mockImplementationOnce(sendConfirmedPiece).mockResolvedValueOnce(reply);
  await open().replay();
  expect(send.mock.calls[1][0].payload).toMatchObject({ items: [{ itemRevision: 'v2', overrideVersion: 2 }] });
});

it('keeps a stale sibling revision when another terminal changed it before completion', async () => {
  await enqueue({ operationType: 'piece/completion', payload: done }, ['i']);
  await enqueue({ operationType: 'piece/completion', payload: { ...done, itemId: 'j', pieceId: 'q' } }, ['j']);
  vi.mocked(api.put).mockResolvedValueOnce({ data: { parentItemId: 'parent', pieceSetVersion: 2,
    previousItemRevisions: { i: 'v1', j: 'remote' }, pieces: [changed, { ...changed, itemId: 'j' }] } });
  send.mockImplementationOnce(sendConfirmedPiece).mockRejectedValueOnce(new Error('offline'));
  await open().replay();
  expect(send.mock.calls[1][0].payload).toMatchObject({ itemRevision: 'v1', expectedPieceSetVersion: 2 });
});

it('replaces all merged pieces with the confirmed parent before the next read', async () => {
  const board = { ...base.board, items: [changed, { ...changed, itemId: 'j' }] };
  await open().enqueue({ ...base, board, targetIds: ['i', 'j'], operationType: 'piece/merge',
    payload: { ...piece, pieceIds: ['p', 'q'], itemRevisions: { i: 'v2', j: 'v2' } } });
  vi.mocked(api.post).mockResolvedValueOnce({ data: { parentItemId: 'parent', pieceSetVersion: 3,
    parentItem: { ...base.board.items[0], itemId: 'parent' }, pieces: [] } });
  send.mockImplementationOnce(sendConfirmedPiece);
  await open().replay();
  expect((await view()).items.map(i => i.itemId)).toEqual(['parent']);
});

it('advances only matching lane revisions for another bar and base after piece completion', async () => {
  await open().enqueue({ ...base, board: { ...base.board, laneRevisions: { A: '0', B: 'old' } }, targetIds: ['i'],
    operationType: 'piece/completion', payload: done });
  await enqueue({ ...override, payload: { ...override.payload, laneRevisions: { A: '0', B: 'old' },
    items: [{ ...override.payload.items[0], itemId: 'other' }] } }, ['other']);
  vi.mocked(api.put).mockResolvedValueOnce({ data: { parentItemId: 'parent', pieceSetVersion: 2, pieces: [changed],
    previousLaneRevisions: { A: '0', B: 'remote' }, laneRevisions: { A: '1', B: 'new' } } });
  send.mockImplementationOnce(sendConfirmedPiece).mockResolvedValueOnce(reply);
  await open().replay();
  expect(api.put).toHaveBeenLastCalledWith(expect.stringContaining('/pieces/p/completion'),
    expect.objectContaining({ laneCategory: 'cutting' }), expect.anything());
  expect(send.mock.calls[1][0].payload).toMatchObject({ laneRevisions: { A: '1', B: 'old' } });
  expect((await open().read()).bases[scopeKey(base)]?.laneRevisions).toMatchObject({ A: '1', B: 'old' });
});

it.each(['completion', 'piece/completion', 'piece/op-completion', 'piece/split', 'piece/merge', 'piece/ops-split', 'piece/ops-merge'] as const)(
  'reopens after %s and reads only for a later guarded order', async operationType => {
    vi.mocked(api.get).mockClear();
    const row = { ...base.board.items[0], itemId: 'parent', effectiveResourceCd: 'A', isCompleted: false };
    const first = { ...row, itemId: 'i', parentItemId: 'parent', pieceId: 'p', pieceSetVersion: 1 };
    const other = { ...row, itemId: 'other', alternateRank: 5 };
    const target = operationType === 'completion' || operationType === 'piece/split' ? row : first;
    const board = { ...base.board, category: base.category, items: [target, other] };
    const common = { ...base, board, completionFilter: 'incomplete', dueSource: 'excel', targetIds: [target.itemId] };
    const box = open();
    send.mockImplementation(sendPlanningBoardOperation);
    let visible = [other] as Confirmed['board']['items'];
    if (operationType === 'completion') {
      await box.enqueue({ ...common, operationType, payload: { rowId: 'r', itemId: 'parent', itemRevision: 'v1',
        overrideVersion: 1, intent: 'complete', expectedCompleted: false, omitLaneRevisions: true } });
      vi.mocked(api.put).mockResolvedValueOnce({ data: { itemId: 'parent', itemRevision: 'v2', overrideVersion: 1,
        sourceRevision: 's0', isCompleted: true } });
    } else {
      if (operationType === 'piece/completion') await box.enqueue({ ...common, operationType, payload: { ...done, omitLaneRevisions: true } });
      else if (operationType === 'piece/op-completion') await box.enqueue({ ...common, operationType, payload: { ...done, opNo: 1, omitLaneRevisions: true } });
      else if (operationType === 'piece/ops-split') await box.enqueue({ ...common, operationType, payload: { ...item, fromOpNo: 2, omitLaneRevisions: true } });
      else if (operationType === 'piece/ops-merge') await box.enqueue({ ...common, operationType, payload: { ...item, omitLaneRevisions: true } });
      else if (operationType === 'piece/split') await box.enqueue({ ...common, operationType,
        payload: { ...piece, quantities: [1, 1], omitLaneRevisions: true } });
      else await box.enqueue({ ...common, operationType,
        payload: { ...piece, pieceIds: ['p', 'q'], itemRevisions: { i: 'v1' }, omitLaneRevisions: true } });
      const pieces = operationType === 'piece/merge' ? [] : [{ ...first, itemRevision: 'v2', isCompleted: operationType.endsWith('completion') }];
      const parentItem = pieces.length ? undefined : { ...row, itemRevision: 'v2', effectiveResourceCd: 'B' };
      visible = [...visible, ...pieces.filter(i => !i.isCompleted), ...(parentItem ? [parentItem] : [])];
      vi.mocked(operationType.endsWith('completion') ? api.put : api.post).mockResolvedValueOnce({
        data: { parentItemId: 'parent', pieceSetVersion: 2, parentItem, pieces, previousItemRevisions: { [target.itemId]: 'v1' } }
      });
    }
    await box.replay();
    const saved = await box.read();
    expect(saved.operations).toEqual([]);
    expect(api.get).not.toHaveBeenCalled();
    expect(operationType.endsWith('completion') ? api.put : api.post).toHaveBeenLastCalledWith(expect.any(String),
      expect.objectContaining({ omitLaneRevisions: true }), expect.anything());
    await box.close();
    const reopened = open();
    await reopened.enqueue({ ...common, board: saved.bases[scopeKey(base)], operationType: 'resource-order/bulk', targetIds: ['other'],
      payload: { ...guard, resourceCd: 'A', items: [{ itemId: 'other', itemRevision: 'v1', overrideVersion: 1 }] } });
    vi.mocked(api.get).mockResolvedValueOnce({ data: { ...board, items: visible, laneRevisions: { A: 'after' } } });
    send.mockResolvedValueOnce({ sourceRevision: 's0', items: [], laneRevisions: { A: 'ordered' } });
    await reopened.replay();
    expect(api.get).toHaveBeenCalledOnce();
    expect(send.mock.calls[1][0]).toMatchObject({ expected: { laneRevisions: { A: 'after' } }, payload: { laneRevisions: { A: 'after' } } });
    expect((await reopened.read()).operations).toEqual([]);
  });

it('holds a guarded rank when another terminal changed the lane after piece completion', async () => {
  const before = { ...changed, itemRevision: 'v1', effectiveResourceCd: 'A', isCompleted: false };
  const other = { ...before, itemId: 'other', parentItemId: 'elsewhere' };
  const board = { ...base.board, category: base.category, items: [before, other] };
  await open().enqueue({ ...base, board, targetIds: ['i'], operationType: 'piece/completion', payload: { ...done, omitLaneRevisions: true } });
  await enqueue({ operationType: 'rank', payload: { ...guard, itemId: 'other', itemRevision: 'v1', overrideVersion: 2, alternateRank: 2 } }, ['other']);
  const completed = { ...before, itemRevision: 'v2', isCompleted: true };
  vi.mocked(api.put).mockResolvedValueOnce({ data: { parentItemId: 'parent', pieceSetVersion: 2, pieces: [completed] } });
  vi.mocked(api.get).mockResolvedValueOnce({ data: { ...board, items: [completed, { ...other, alternateRank: 7 }], laneRevisions: { A: 'remote' } } });
  send.mockImplementationOnce(sendConfirmedPiece);
  await open().replay();
  expect(send).toHaveBeenCalledOnce();
  expect((await open().read()).operations).toMatchObject([{ state: 'conflict', error: 'STALE_PLANNING_BOARD_LANE' }]);
});

it('holds a guarded rank when the completion reply carries a sibling another terminal had changed', async () => {
  const before = { ...changed, itemRevision: 'v1', effectiveResourceCd: 'A', isCompleted: false };
  const sibling = { ...before, itemId: 'sibling' };
  const other = { ...before, itemId: 'other', parentItemId: 'elsewhere' };
  const board = { ...base.board, category: base.category, items: [before, sibling, other] };
  await open().enqueue({ ...base, board, targetIds: ['i'], operationType: 'piece/completion', payload: { ...done, omitLaneRevisions: true } });
  await enqueue({ operationType: 'rank', payload: { ...guard, itemId: 'other', itemRevision: 'v1', overrideVersion: 2, alternateRank: 2 } }, ['other']);
  const completed = { ...before, itemRevision: 'v2', isCompleted: true };
  const moved = { ...sibling, itemRevision: 'v3', alternateRank: 9 };
  vi.mocked(api.put).mockResolvedValueOnce({ data: { parentItemId: 'parent', pieceSetVersion: 2, pieces: [completed, moved],
    previousItemRevisions: { i: 'v1', sibling: 'remote' } } });
  vi.mocked(api.get).mockClear();
  send.mockImplementationOnce(sendConfirmedPiece);
  await open().replay();
  // The old guard is kept, so the server refuses the rank instead of the reread accepting the sibling's change.
  expect(api.get).not.toHaveBeenCalled();
  expect(send.mock.calls[1][0].payload).toMatchObject({ laneRevisions: guard.laneRevisions });
});

it('keeps the guard of a lane that a sibling was moved into elsewhere, even after a later completion there', async () => {
  const before = { ...changed, itemRevision: 'v1', effectiveResourceCd: 'A', isCompleted: false };
  const sibling = { ...before, itemId: 'sibling' };
  const row = { ...before, itemId: 'row', sourceRowId: 'row', parentItemId: undefined, effectiveResourceCd: 'B' };
  const other = { ...row, itemId: 'other', sourceRowId: 'other' };
  const lanes = { A: '0', B: '0' };
  const board = { ...base.board, category: base.category, resources: ['A', 'B'], laneRevisions: lanes, items: [before, sibling, row, other] };
  await open().enqueue({ ...base, board, targetIds: ['i'], operationType: 'piece/completion', payload: { ...done, omitLaneRevisions: true } });
  await open().enqueue({ ...base, board, targetIds: ['row'], operationType: 'completion', payload: { rowId: 'row', itemId: 'row', itemRevision: 'v1',
    overrideVersion: 2, expectedCompleted: false, intent: 'complete', omitLaneRevisions: true } });
  await open().enqueue({ ...base, board, targetIds: ['other'], operationType: 'rank',
    payload: { sourceRevision: 's0', laneRevisions: { B: '0' }, itemId: 'other', itemRevision: 'v1', overrideVersion: 2, alternateRank: 2 } });
  const completed = { ...before, itemRevision: 'v2', isCompleted: true };
  vi.mocked(api.put).mockResolvedValueOnce({ data: { parentItemId: 'parent', pieceSetVersion: 2,
    pieces: [completed, { ...sibling, itemRevision: 'v3', effectiveResourceCd: 'B' }], previousItemRevisions: { i: 'v1', sibling: 'remote' } } })
    .mockResolvedValueOnce({ data: { itemId: 'row', itemRevision: 'v2', overrideVersion: 2, isCompleted: true, sourceRevision: 's0' } });
  vi.mocked(api.get).mockClear();
  send.mockImplementationOnce(sendConfirmedPiece).mockImplementationOnce(sendPlanningBoardOperation);
  await open().replay();
  expect(api.get).not.toHaveBeenCalled();
  expect(send.mock.calls.map(([op]) => op.operationType)).toEqual(['piece/completion', 'completion', 'rank']);
  expect(send.mock.calls[2][0].payload).toMatchObject({ laneRevisions: { B: '0' } });
});

it('replays piece completion, consecutive rows and queued undo without lane reads', async () => {
  const a = { ...base.board.items[0], effectiveResourceCd: 'A', isCompleted: false };
  const b = { ...a, itemId: 'b', sourceRowId: 'b' };
  const part = { ...a, itemId: 'part', parentItemId: 'parent' };
  const board = { ...base.board, items: [a, b, part] };
  const row = (item: typeof a, expectedCompleted: boolean) => open().enqueue({ ...base, board, targetIds: [item.itemId],
    operationType: 'completion', payload: { rowId: item.sourceRowId, itemId: item.itemId, itemRevision: item.itemRevision,
      overrideVersion: item.version, expectedCompleted, intent: expectedCompleted ? 'incomplete' : 'complete', omitLaneRevisions: true } });
  await open().enqueue({ ...base, board, targetIds: ['part'], operationType: 'piece/completion',
    payload: { ...done, itemId: 'part', omitLaneRevisions: true } });
  await row(a, false);
  await row(b, false);
  await row(b, true);
  vi.mocked(api.get).mockClear();
  vi.mocked(api.put).mockResolvedValueOnce({ data: { parentItemId: 'parent', pieceSetVersion: 2, pieces: [{ ...part, isCompleted: true }] } });
  for (const [itemId, isCompleted] of [['i', true], ['b', true], ['b', false]] as const) {
    vi.mocked(api.put).mockResolvedValueOnce({ data: { itemId, itemRevision: isCompleted ? 'saved' : 'undone',
      overrideVersion: 2, isCompleted, sourceRevision: 's0' } });
  }
  send.mockImplementation(sendPlanningBoardOperation);
  await open().replay();
  expect(send.mock.calls.map(([op]) => op.operationType)).toEqual(['piece/completion', 'completion', 'completion', 'completion']);
  expect(send.mock.calls[3][0].payload).toMatchObject({ expectedCompleted: true, itemRevision: 'saved', overrideVersion: 2, omitLaneRevisions: true });
  expect(api.get).not.toHaveBeenCalled();
  expect((await view()).items.find(row => row.itemId === 'b')).toMatchObject({ isCompleted: false, itemRevision: 'undone' });
});

it.each([false, true])('retries the persisted completion body unchanged (omit=%s)', async omit => {
  const payload = { ...done, ...(omit ? { omitLaneRevisions: true } : {}) };
  await enqueue({ operationType: 'piece/completion', payload }, ['i']);
  vi.mocked(api.put).mockClear().mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({
    data: { parentItemId: 'parent', pieceSetVersion: 2, pieces: [changed] }
  });
  send.mockImplementation(sendConfirmedPiece);
  await open().replay();
  stored!.operations[0].retryAt = 0;
  await open().replay();
  const [first, retry] = vi.mocked(api.put).mock.calls;
  expect(first[1]).toEqual({ itemId: 'i', itemRevision: 'v1', expectedPieceSetVersion: 1, intent: 'complete',
    laneCategory: 'cutting', ...(omit ? { omitLaneRevisions: true } : {}) });
  expect(retry).toEqual(first);
  expect((await open().read()).operations).toEqual([]);
});

it('holds a confirmed minutes edit across scopes until each scope is freshly reloaded', async () => {
  const board = { ...base.board, snapshotId: 'before', items: [{ ...changed, fhincd: ' F ' }] };
  await open().enqueue({ ...base, board, operationType: 'resource-minutes/value', payload: minutes, targetIds: ['A:F'] });
  send.mockResolvedValueOnce({ items: [], sourceRevision: 's0', minutesResult: { siteKey: 's', ownSourceResourceCds: [], values: [] } });
  await open().replay();
  const request = { ...base, board, operationType: 'piece/completion' as const, payload: done, targetIds: ['i'] };
  const otherScope = { ...request, category: 'all' as const, board: { ...board, category: 'all' as const, snapshotId: 'other-old' } };
  await expect(open().enqueue(request)).rejects.toBeInstanceOf(PlanningBoardOutboxPreconditionError);
  await expect(open().enqueue({ ...base, board, ...override, targetIds: ['i'] })).rejects.toThrow('保存中…');
  // A pre-existing snapshot from another scope must not clear the hold for either scope.
  await expect(open().enqueue(otherScope)).rejects.toBeInstanceOf(PlanningBoardOutboxPreconditionError);
  await expect(open().enqueue(request)).rejects.toBeInstanceOf(PlanningBoardOutboxPreconditionError);
  const firstStale = (await open().read()).staleBoardParts!.s.F;
  // A newer minutes confirmation after reload started must remain held against the earlier reload token.
  await open().enqueue({ ...base, board, operationType: 'resource-minutes/value', payload: { ...minutes, perUnitMinutes: 5 }, targetIds: ['A:F'] });
  send.mockResolvedValueOnce({ items: [], sourceRevision: 's0', minutesResult: { siteKey: 's', ownSourceResourceCds: [], values: [] } });
  await open().replay();
  await open().markBoardFresh(scopeKey(base), 'after-first', firstStale);
  await expect(open().enqueue({ ...request, board: { ...board, snapshotId: 'after-first' } })).rejects.toBeInstanceOf(PlanningBoardOutboxPreconditionError);
  const latestStale = (await open().read()).staleBoardParts!.s.F;
  await open().markBoardFresh(scopeKey(base), 'after-a', latestStale);
  // Another tab holding either the same or a distinct pre-confirmation snapshot in the same scope must remain rejected.
  await expect(open().enqueue(request)).rejects.toBeInstanceOf(PlanningBoardOutboxPreconditionError);
  await expect(open().enqueue({ ...request, board: { ...board, snapshotId: 'before-tab-b' } })).rejects.toBeInstanceOf(PlanningBoardOutboxPreconditionError);
  await expect(open().enqueue(otherScope)).rejects.toBeInstanceOf(PlanningBoardOutboxPreconditionError);
  // Once that tab's fresh snapshot (or a subsequent periodic reload registered by the tab) is marked fresh, offline enqueue succeeds.
  await open().markBoardFresh(scopeKey(base), 'after-periodic-reload', latestStale);
  await open().enqueue({ ...request, board: { ...board, snapshotId: 'after-periodic-reload' } });
  expect((await open().read()).operations).toHaveLength(1);
});

it('commits configured minutes and operation IDs together with the piece response', async () => {
  const resourceMinutes = { siteKey: 's', ownSourceResourceCds: ['A'], savedOpIds: ['new'], savedOpNos: [1],
    savedMinutes: { perUnitMinutes: 4, setupMinutes: 0, ops: [{ opNo: 1, minutes: 4 }] },
    values: [{ resourceCd: 'A', fhincd: 'F', perUnitMinutes: 4, ops: [{ id: 'new', opNo: 1, minutes: 4 }] }] };
  await open().saveMinutes({ siteKey: 's', ownSourceResourceCds: [], values: [] });
  await enqueue({ operationType: 'piece/ops-configure', payload: { ...item, resourceCd: 'A', minutes: [4],
    expectedMinutes: null, expectedOpIds: [] } }, ['i']);
  vi.mocked(api.post).mockResolvedValueOnce({ data: { parentItemId: 'parent', pieceSetVersion: 2, pieces: [changed], resourceMinutes } });
  send.mockImplementationOnce(op => {
    if (op.operationType !== 'piece/ops-configure') throw new Error();
    return sendAdvanced(op, 's0');
  });
  await open().replay();
  expect((await open().read()).resourceMinutes?.s).toEqual(resourceMinutes);
});

async function resolveWith(board: Confirmed['board'], times: Record<string, number>, detail?: unknown) {
  Object.assign(stored!.operations[0], { state: 'conflict', operatedAt: 20 });
  vi.mocked(api.get).mockResolvedValueOnce({ data: { ...board, category: 'cutting' } });
  if (detail) vi.mocked(api.get).mockResolvedValueOnce({ data: detail });
  vi.mocked(api.post).mockImplementationOnce(async (_, body) => ({ data: { siteKey: 's', serverTime: Date.now(),
    times: Object.fromEntries(Object.entries(times).filter(([key]) => (body as { keys: string[] }).keys.includes(key))) } }));
  send.mockResolvedValue({ ...guard, items: [] });
  await open().replay();
  expect(stored!.operations).toEqual([]);
}

it.each(['name','delete'] as const)('compares test bar %s against independent minutes and order', async action => {
  const bar = { ...ref, kind: 'test', minutes: 10, version: 1, resourceCd: 'A', partName: 'old' } as GrindingPlanningBoardTestBar;
  const board = { ...base.board, testBars: [bar] };
  await open().enqueue({ ...base, board, targetIds: [ref.itemId], operationType: action === 'name' ? 'test-bar/name' : 'test-bar/delete',
    payload: { ...guard, id: 'local-a', expectedVersion: 1, partName: 'new' } });
  await resolveWith({ ...board, testBars: [{ ...bar, minutes: 40, version: 2 }] }, {
    [boardTarget('test-bar', bar.itemId, 'minutes')]: 30, [boardTarget('test-bar', bar.itemId, 'name')]: 10 });
  if (action === 'name') {
    expect(send.mock.calls[0][0].payload).toMatchObject({ partName: 'new', expectedVersion: 2 });
    expect(send.mock.calls[0][1].testBars![0].minutes).toBe(40);
  } else {
    expect(send).not.toHaveBeenCalled();
    expect(stored!.decisions![0].comparisons[0].serverTime).toBe(30);
  }
});

it.each(['completion','split'] as const)('keeps piece A %s after piece B completes', async action => {
  const items = ['a','b'].map(id => ({ ...changed, itemId: 'piece:' + id, pieceId: id, isCompleted: false, pieceSetVersion: 1, quantity: 2 }));
  const board = { ...base.board, items };
  const request: PlanningBoardOperationRequest = action === 'completion'
    ? { operationType: 'piece/completion', payload: { ...done, itemId: 'piece:a', pieceId: 'a' } }
    : { operationType: 'piece/split', payload: { ...piece, targetPieceId: 'a', quantities: [1,1] } };
  await open().enqueue({ ...base, board, ...request, targetIds: ['piece:a'] });
  await resolveWith({ ...board, items: items.map(i => ({ ...i, isCompleted: i.pieceId === 'b', pieceSetVersion: 2 })) },
    { [boardTarget('completion','piece:b')]: 30 });
  expect(send.mock.calls[0][0].payload).toMatchObject({ expectedPieceSetVersion: 2, itemRevision: 'v2' });
  expect(send.mock.calls[0][1].items[1].isCompleted).toBe(true);
});

it.each(['other scope','item gone','piece split','individual','clear all','same scope','unrecorded change'])('checks due dates for %s', async scenario => {
  const clear = scenario === 'clear all', individual = scenario === 'individual';
  const scope = clear ? { kind: 'seiban' as const } : { kind: 'processing' as const, processingType: 'X' };
  await enqueue({ ...due, payload: { ...due.payload, scope, dueDate: clear ? '' : due.payload.dueDate,
    scopeDates: { seiban: null, 'processing:X': null, 'processing:Y': null } } }, ['r']);
  const applies = ['other scope','item gone','piece split'].includes(scenario);
  const board = scenario === 'unrecorded change' ? { ...base.board, items: [{ ...changed, effectiveDueDate: '2099-03-04' }] }
    : scenario === 'item gone' ? { ...base.board, items: [] }
    : scenario === 'piece split' ? { ...base.board, items: base.board.items.map(i => ({ ...i, itemId: 'piece:new' })) } : base.board;
  await resolveWith(board, {
    [boardTarget('due-scope', 'processing:Y', 'S')]: 30,
    ...(scenario === 'same scope' ? { [boardTarget('due-scope', 'processing:X', 'S')]: 25 } : {}),
    ...(individual ? { [boardTarget('due', 'i')]: 31 } : {})
  }, { scopeRevision: applies ? 'next' : 'v', sourceGenerationToken: 'g', alternate: {
    dueDate: null, processingTypeDueDates: [{ processingType: 'X', dueDate: null }, { processingType: 'Y', dueDate: '2099-12-31' }] } });
  expect(send).toHaveBeenCalledTimes(applies ? 1 : 0);
  if (clear) expect(stored!.decisions![0].comparisons).toContainEqual(expect.objectContaining({ serverTime: 30, accepted: false }));
});

it('checks a later minutes edit even after the original values return', async () => {
  await enqueue({ operationType: 'resource-minutes/value', payload: minutes }, ['i']);
  await resolveWith(base.board, { [boardTarget('minutes','F','A')]: 30 }, { siteKey: 's', values: [] });
  expect(send).not.toHaveBeenCalled();
  expect(stored!.decisions![0].comparisons).toMatchObject([{ serverTime: 30, accepted: false }]);
});

it.each([['PIECE_LIMIT_EXCEEDED', 400], ['PIECE_QUANTITY_CONFLICT', 400], ['COMPLETED_PIECE', 409], [undefined, 400],
  ['SESSAKU_PIECES_CREATE_DISABLED', 403]] as const)('tells once, before dropping it, that the server refused a split with %s (%i)', async (errorCode, status) => {
  const refused = vi.fn(), error = { response: { status, data: { errorCode } } };
  const store = () => createPlanningBoardOutbox('d', { writeSplitRecord, send, changed: vi.fn(), canSend: async () => true, current: () => true, refused });
  await store().enqueue({ ...base, operationType: 'piece/split', payload: { ...piece, quantities: [1, 1] }, targetIds: ['i'] });
  send.mockRejectedValueOnce(error);
  await store().replay();
  expect(refused.mock.calls.map(call => call[1])).toEqual([{ error }]);
  await store().replay();
  await store().replay();
  expect(refused).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
  expect(stored?.operations).toEqual([]);
});

it.each([['401', { response: { status: 401 } }], ['429', { response: { status: 429 } }], ['500', { response: { status: 500 } }],
  ['a lost connection', new Error('network')]] as const)('tells nothing and keeps the edit to send again after %s', async (_name, error) => {
  const refused = vi.fn();
  const store = createPlanningBoardOutbox('d', { writeSplitRecord, send, changed: vi.fn(), canSend: async () => true, current: () => true, refused });
  await store.enqueue({ ...base, operationType: 'piece/split', payload: { ...piece, quantities: [1, 1] }, targetIds: ['i'] });
  send.mockRejectedValueOnce(error);
  await store.replay();
  expect(refused).not.toHaveBeenCalled();
  expect(stored?.operations).toHaveLength(1);
});

it('tells nothing about a refused setting', async () => {
  const refused = vi.fn();
  const store = createPlanningBoardOutbox('d', { writeSplitRecord, send, changed: vi.fn(), canSend: async () => true, current: () => true, refused });
  await store.enqueue({ ...base, operationType: 'resource-capacity', payload: { expectedSettingsVersion: 1, dailyHoursByResource: {}, runsThroughBreaksResources: [] }, targetIds: [] });
  send.mockRejectedValueOnce({ response: { status: 400, data: {} } });
  await store.replay();
  expect(send).toHaveBeenCalledTimes(1);
  expect(refused).not.toHaveBeenCalled();
});

const stale = { response: { status: 409, data: { errorCode: 'STALE_SESSAKU_PIECES' } } };
const unsplit = { ...piece, parentItemId: 'i' };
const bar = { ...base.board.items[0], originalResourceCd: 'A', orderPinned: false, isCompleted: false };
const three = ['i', 'j', 'k'].map(itemId => ({ ...bar, itemId }));
const pins = { operationType: 'pins', payload: { ...guard, pinned: true, items: [{ itemId: 'i', itemRevision: 'v1', overrideVersion: 1 }, { itemId: 'j', itemRevision: 'v1', overrideVersion: 1 }] } };
const reorder = { operationType: 'resource-order', payload: { ...guard, resourceCd: 'A', movedIds: ['k'],
  items: ['k', 'i', 'j'].map(itemId => ({ itemId, itemRevision: 'v1', overrideVersion: 1, orderPinned: false })) } };
const split: PlanningBoardOperationRequest = { operationType: 'piece/split', payload: { ...unsplit, quantities: [1, 1] } };
it.each([
  ['the row is gone', split, [], {}, stale, 1, 1],
  ['the row is gone, though this edit is the later one', split, [], { [boardTarget('piece', 'i')]: 1 }, stale, 1, 1],
  ['another terminal changed it later', split, base.board.items, { [boardTarget('piece', 'i')]: Number.MAX_SAFE_INTEGER }, stale, 1, 1],
  ['the board already has the wanted value', { operationType: 'piece/completion', payload: done }, [{ ...base.board.items[0], isCompleted: true }], {}, stale, 0, 1],
  ['the test bar is already deleted', { operationType: 'test-bar/delete', payload: { id: 'x', ...guard, expectedVersion: 1 } }, [], {}, { response: { status: 409, data: { errorCode: 'STALE_TEST_BAR' } } }, 0, 1],
  ['the test bar is already restored', { operationType: 'test-bar/restore', payload: { id: 'x', ...guard, expectedVersion: 1 } }, [{ ...base.board.items[0], itemId: 'test:x', kind: 'test' }], {}, stale, 0, 1],
  ['the piece left the board before its completion', { operationType: 'piece/completion', payload: done }, [], {}, stale, 1, 1],
  ['the row was split before its completion', { operationType: 'completion', payload: { rowId: 'r', itemId: 'i', itemRevision: 'v1', overrideVersion: 1, intent: 'complete', expectedCompleted: false } }, [{ ...base.board.items[0], itemId: 'piece:a', parentItemId: 'i', quantity: 1 }], { [boardTarget('completion', 'i')]: 1 }, stale, 1, 1],
  ['only a neighbour in the lane was completed', reorder, [2, 3, 1].map((alternateRank, i) => ({ ...three[i], alternateRank, isCompleted: i === 1 })), { [boardTarget('order', 'k')]: 1 }, stale, 0, 1],
  ['the seiban is already added', { operationType: 'seiban-order', payload: { process: 'cutting', ...guard, fseibans: ['S'], expectedSeibanOrder: [], addByDueDate: true, movedIds: ['S'] } }, base.board.items, {}, stale, 0, 1],
  ['the checked part left the board', { operationType: 'seiban-checks', payload: { process: 'cutting', ...guard, uncheckedFseibans: [], alternateMove: { key: '["S","gone"]', host: 'S', keys: ['["S","gone"]'] } } }, base.board.items, {}, stale, 1, 1],
  ['every item is already pinned', pins, three.map(item => ({ ...item, orderPinned: true })), {}, stale, 0, 1],
  ['one item is already pinned and the other is gone', pins, [{ ...three[0], orderPinned: true }], {}, stale, 1, 1],
  ['the moved item went to another machine', reorder, three.map(item => item.itemId === 'k' ? { ...item, effectiveResourceCd: 'B' } : item), { [boardTarget('order', 'k')]: 1 }, stale, 1, 1],
  ['the resend saves it', split, base.board.items, {}, stale, 0, 2],
  ['the reply is unconfirmed', split, [], {}, undefined, 0, 0]
] as const)('tells a conflict only when the edit lost to another change: %s', async (_name, request, items, times, error, told, sent) => {
  const refused = vi.fn();
  const store = () => createPlanningBoardOutbox('d', { writeSplitRecord, send, changed: vi.fn(), canSend: async () => true, current: () => true, refused });
  const own = 'items' in request.payload ? { ...base, board: { ...base.board, items: three } } as unknown as Confirmed : base;
  await store().enqueue({ ...own, ...request as PlanningBoardOperationRequest, targetIds: ['i'] });
  vi.mocked(api.get).mockResolvedValue({ data: { ...base.board, category: 'cutting', items } });
  vi.mocked(api.post).mockResolvedValue({ data: { siteKey: 's', serverTime: Date.now(), times } });
  send.mockRejectedValueOnce(error).mockResolvedValue({ ...guard, items: [] });
  if (!error) Object.assign(stored!.operations[0], { state: 'failed', error: '未確認の応答', unreadableCount: 10 });
  for (let i = 0; i < 3; i++) await store().replay();
  expect(refused.mock.calls.map(call => call[1])).toEqual(Array(told).fill('conflict'));
  expect(stored?.operations).toEqual([]);
  expect(send).toHaveBeenCalledTimes(sent);
});

const later = { [boardTarget('pin', 'j')]: Number.MAX_SAFE_INTEGER };
const move = { operationType: 'resource-move', payload: { ...guard, move: { itemId: 'i', itemRevision: 'v1', overrideVersion: 1, resourceCd: 'A', expectedMountedResourceCd: null },
  items: ['j', 'k', 'i'].map(itemId => ({ itemId, itemRevision: 'v1', overrideVersion: 1 })) } };
const addByDueDate = { operationType: 'seiban-order', payload: { process: 'cutting', movedIds: ['S', 'T'], sourceRevision: 's0', expectedUncheckedFseibans: [], fseibans: ['S', 'T'], addByDueDate: true } };
it.each([
  ['one item lost and the rest is sent', pins, three, later, 1, ['partial']],
  ['one item is already as wanted', pins, three.map(item => ({ ...item, orderPinned: item.itemId === 'j' })), {}, 1, []],
  ['rebuilt twice without losing more', pins, three, later, 2, ['partial']],
  ['one item was completed on another terminal', pins, three.map(item => ({ ...item, isCompleted: item.itemId === 'j' })), {}, 2, ['partial']],
  ['one item left the board', pins, three.filter(item => item.itemId !== 'j'), {}, 2, ['partial']],
  ['only a neighbour of the moved item was completed', reorder, three.map(item => ({ ...item, isCompleted: item.itemId === 'i' })), {}, 1, []],
  ['only another row of the lane the item moved to was completed', move, three.map(item => ({ ...item, isCompleted: item.itemId === 'j' })), {}, 1, []],
  ['one seiban to add is already registered', addByDueDate, base.board.items, { [boardTarget('order', 'S', 'cutting')]: Number.MAX_SAFE_INTEGER }, 1, []]
] as const)('tells that only part was saved: %s', async (_name, request, items, times, rebuilds, told) => {
  const refused = vi.fn();
  const store = () => createPlanningBoardOutbox('d', { writeSplitRecord, send, changed: vi.fn(), canSend: async () => true, current: () => true, refused });
  await store().enqueue({ ...base, board: { ...base.board, items: three } as unknown as Confirmed['board'], ...request as unknown as PlanningBoardOperationRequest, targetIds: ['i', 'j'] });
  vi.mocked(api.get).mockResolvedValue({ data: { ...base.board, category: 'cutting', items } });
  vi.mocked(api.post).mockResolvedValue({ data: { siteKey: 's', serverTime: Date.now(), times } });
  for (let i = 0; i < rebuilds; i++) send.mockRejectedValueOnce(stale);
  send.mockResolvedValue({ ...guard, items: [] });
  for (let i = 0; i < 3; i++) {
    for (const op of stored!.operations) op.retryAt = undefined; // skip the backoff between rebuilds
    await store().replay();
  }
  expect(refused.mock.calls.map(call => call[1])).toEqual(told);
  expect(stored?.operations).toEqual([]);
  expect(send).toHaveBeenCalledTimes(rebuilds + 1);
});
});
