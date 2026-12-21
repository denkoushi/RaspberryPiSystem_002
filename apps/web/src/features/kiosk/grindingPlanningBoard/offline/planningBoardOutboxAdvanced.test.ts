import { openDB } from 'idb';
import { beforeEach, expect, it, vi } from 'vitest';

import { api } from '../../../../api/http';

import { sendAdvanced } from './planningBoardAdvancedReplay';
import { createPlanningBoardOutbox, PlanningBoardOutboxPreconditionError, project, projectCapacity, projectGroups, scopeKey } from './planningBoardOutbox';
import { projectMinutes } from './planningBoardOutboxPieces';
import { projectDueDetail, projectPairs, pruneTestBars, resolveAliases } from './planningBoardOutboxTestBars';

import type { Confirmed, OutboxData, Result } from './planningBoardOutbox';
import type { PlanningBoardOperation, PlanningBoardOperationRequest, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

vi.mock('idb', () => ({ openDB: vi.fn() }));
vi.mock('../../../../api/http', () => ({ api: { put: vi.fn(), post: vi.fn(), delete: vi.fn() } }));
const base = { devicePartition: 'd', siteKey: 's', plant: 'sendai', category: 'cutting', scheduleSource: 'both',
  board: { siteKey: 's', sourceRevision: 's0', registeredFseibans: ['S'], resources: ['A'], testBars: [],
    laneRevisions: { A: '0' }, items: [{ itemId: 'i', sourceRowId: 'r', fseiban: 'S', itemRevision: 'v1', version: 1, originalDueDate: '2099-01-01' }] } } as unknown as Confirmed;
const guard = { sourceRevision: 's0', laneRevisions: { A: '0' } };
const ref = { itemId: 'test:local-a', itemRevision: 'test:local-a:1', overrideVersion: 1 };
let stored: OutboxData | undefined;
const send = vi.fn<(op: PlanningBoardOperation, board: Confirmed['board']) => Promise<Result>>();
const open = () => createPlanningBoardOutbox('d', { send, changed: vi.fn(), canSend: async () => true, current: () => true });
const enqueue = (request: PlanningBoardOperationRequest, targetIds = [ref.itemId]) => open().enqueue({ ...base, ...request, targetIds });
const view = async () => {
  const data = await open().read();
  return project({ ...base, board: data.bases[scopeKey(base)] }, data.operations);
};
beforeEach(() => {
  stored = undefined;
  const get = async () => structuredClone(stored);
  vi.mocked(openDB).mockResolvedValue({ get, close: vi.fn(), transaction: () => ({
    store: { get, put: async (data: OutboxData) => { stored = structuredClone(data); } }, done: Promise.resolve()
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
    { headers: { 'x-planning-board-operation-id': send.mock.calls[0][0].operationId } });
  expect((await view()).items[0].effectiveDueDate).toBe(due.payload.dueDate);
  expect(stored?.operations).toHaveLength(0);
});

it.each([due, pair, remove])('holds a stale $operationType for comparison', async request => {
  await enqueue(request);
  send.mockRejectedValueOnce({ response: { status: 409, data: { details: { conflict: { kind: 'version_conflict', origin: 'other_terminal' } } } } });
  await open().replay();
  await open().replay();
  expect(send).toHaveBeenCalledTimes(1);
  expect(stored?.operations[0]).toMatchObject({ state: 'conflict', conflict: { origin: 'other_terminal' } });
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
  await enqueue({ operationType: 'resource-order/bulk', payload: { ...guard, resourceCd: 'A', items: [second, ref] } });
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
  expect(sent[7]).toMatchObject({ items: [{ itemId: 'test:server-7' }, { itemId: 'test:server-1' }] });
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
      expect.any(Object), { headers: { 'x-planning-board-operation-id': saved.operationId } });
  }
  await expect(enqueue({ operationType: 'piece/completion', payload: done }, ['i'])).rejects.toThrow();
  send.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'STALE_SESSAKU_PIECES' } } });
  await open().replay();
  expect((await open().read()).operations[0]).toMatchObject({ operationId: saved.operationId, state: 'conflict' });
  await expect(enqueue({ operationType: 'piece/op-completion', payload: { ...done, opNo: 1 } }, ['i'])).rejects.toThrow();
  await open().replay();
  expect(send).toHaveBeenCalledTimes(1);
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

const capacity = { settingsVersion: 0, dailyHoursByResource: {}, runsThroughBreaksResources: [] };
const source = { operationType: 'resource-minutes/source' as const, payload: { resourceCd: 'A', source: 'own' as const, expectedSettingsVersion: 0 } };
const group = { operationType: 'same-model-resource-groups' as const, payload: { groups: [{ resourceCds: ['A', 'B'] }], expectedSettingsVersion: 0 } };
const savedGroups = { siteKey: 's', settingsVersion: 0, resources: [], groups: [] };
const savedMinutes = { siteKey: 's', settingsVersion: 0, values: [], ownSourceResourceCds: [] };

it('restores site settings after reopening and advances only unsent matching versions', async () => {
  await open().saveCapacity('s', capacity);
  await open().saveMinutes(savedMinutes);
  await open().saveGroups(savedGroups);
  for (const resourceCd of ['A', 'B']) await enqueue({ operationType: 'resource-capacity',
    payload: { resourceCd, dailyHours: 10, runsThroughBreaks: true, unitSplitEnabled: true, expectedSettingsVersion: 0 } }, [resourceCd]);
  await enqueue(group, ['A']);
  await enqueue(source, ['A']);
  await enqueue(source, ['A']);
  await open().saveCapacity('s', { ...capacity, settingsVersion: 10 });
  await open().saveGroups({ ...savedGroups, settingsVersion: 10 });
  const data = await open().read();
  expect(projectCapacity(data.resourceCapacity!.s, data.operations)).toMatchObject({ settingsVersion: 0,
    dailyHoursByResource: { A: 10, B: 10 }, runsThroughBreaksResources: ['A', 'B'], unitSplitEnabledByResource: { A: true, B: true } });
  expect(projectGroups(data.sameModelResourceGroups!.s, data.operations)).toMatchObject({ groups: group.payload.groups, settingsVersion: 0 });
  expect(projectMinutes(data.resourceMinutes!.s, data.operations).ownSourceResourceCds).toEqual(['A', 'B']);
  expect(await view()).toEqual(base.board);
  const put = vi.mocked(api.put);
  for (const response of [{ ...capacity, settingsVersion: 1 }, { ...capacity, settingsVersion: 2 },
    { ...savedGroups, settingsVersion: 1, groups: group.payload.groups, resourceMinutes: { ...savedMinutes, settingsVersion: 1, previousSettingsVersion: 0 } },
    { ...savedMinutes, settingsVersion: 2 }, { ...savedMinutes, settingsVersion: 3 }]) put.mockResolvedValueOnce({ data: response });
  send.mockImplementation(op => sendAdvanced(op as Parameters<typeof sendAdvanced>[0], 's0'));
  await open().replay();
  expect(send.mock.calls.map(([op]) => op.expected.expectedSettingsVersion)).toEqual([0, 1, 0, 1, 2]);
  expect((await open().read()).operations).toEqual([]);
  expect(stored?.resourceMinutes?.s.settingsVersion).toBe(3);
});

it.each(['STALE_PLANNING_BOARD_SETTINGS', 'SAME_MODEL_MINUTES_CONFLICT'])('holds regrouping dependants after %s', async errorCode => {
  await enqueue(group, ['A']);
  await enqueue(source, ['B']);
  await expect(enqueue({ operationType: 'resource-minutes/value', payload: minutes }, ['F'])).rejects.toThrow('保存中…');
  await expect(enqueue(configure, ['i'])).rejects.toThrow('保存中…');
  await enqueue({ operationType: 'piece/completion', payload: { ...done, fhincd: 'other' } }, ['j']);
  await enqueue(group, ['B']);
  const details = { fhincds: ['F'], values: { F: { A: { perUnitMinutes: 3, setupMinutes: 0,
    ops: [{ opNo: 1, minutes: 3, setupMinutes: null }] } } } };
  send.mockRejectedValue({ response: { status: 409, data: { errorCode, details } } });
  await open().replay();
  await open().replay();
  expect(send).toHaveBeenCalledTimes(1);
  expect(stored?.operations.map(op => op.state)).toEqual([errorCode.startsWith('STALE') ? 'conflict' : 'failed', 'pending', 'pending', 'pending']);
  expect((await open().read()).operations[0].sameModelConflict).toEqual(errorCode.startsWith('STALE') ? undefined : details);
});

it.each([0, 4])('advances source only from the proven implicit own baseline %i', async previousSettingsVersion => {
  await enqueue({ operationType: 'resource-minutes/value', payload: minutes }, ['F']);
  await enqueue(source, ['A']);
  send.mockResolvedValueOnce({ sourceRevision: 's0', items: [], minutesResult: { ...savedMinutes, previousSettingsVersion, settingsVersion: previousSettingsVersion + 1 } })
    .mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_SETTINGS' } } });
  await open().replay();
  expect(stored?.operations[0].expected.expectedSettingsVersion).toBe(previousSettingsVersion === 0 ? 1 : 0);
});

const configure = { operationType: 'piece/ops-configure' as const, payload: { ...item, resourceCd: 'A', minutes: [4],
  expectedSettingsVersion: 0, expectedMinutes: null, expectedOpIds: [] } };
const valueWrite = { operationType: 'resource-minutes/value' as const, payload: minutes };

it.each([source, group, valueWrite, configure])('holds mount timing behind $operationType', async request => {
  await enqueue(request, ['A']);
  await enqueue({ operationType: 'mount-timing', payload: { itemId: 'j', expectedCountingStartedAt: '2026-01-01T00:00:00Z',
    countingStartedAt: '2026-01-01T00:01:00Z' } }, ['j']);
  send.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_SETTINGS' } } });
  await open().replay();
  expect(send).toHaveBeenCalledTimes(1);
  expect(stored?.operations[1].state).toBe('pending');
});

it.each([valueWrite, configure])('advances only source scope for $operationType and retains piece baselines', async next => {
  await enqueue(source, ['A']);
  await enqueue(next, ['F']);
  await enqueue(group, ['B']);
  send.mockResolvedValueOnce({ sourceRevision: 's0', items: [], minutesResult: { ...savedMinutes, settingsVersion: 1 } })
    .mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_SETTINGS' } } });
  await open().replay();
  expect(send.mock.calls[1][0].expected).toMatchObject({ expectedSettingsVersion: 1, expectedMinutes: null, expectedOpIds: [] });
  expect(send.mock.calls[1][0].payload).toMatchObject({ expectedSettingsVersion: 1 });
  expect(stored?.operations[1].expected.expectedSettingsVersion).toBe(0);
});

it('advances an independent part after implicit own creation', async () => {
  await enqueue(valueWrite, ['F']);
  await enqueue({ ...configure, payload: { ...configure.payload, fhincd: 'G' } }, ['i']);
  send.mockResolvedValueOnce({ sourceRevision: 's0', items: [], minutesResult: { ...savedMinutes, previousSettingsVersion: 0, settingsVersion: 1 } })
    .mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_SETTINGS' } } });
  await open().replay();
  expect(send.mock.calls[1][0].expected).toMatchObject({ expectedSettingsVersion: 1, expectedPieceSetVersion: 1 });
});

it.each([valueWrite, group])('replays a late draft after accepted $operationType', async prior => {
  await enqueue(prior, ['A']);
  const minutesResult = { ...savedMinutes, previousSettingsVersion: 0, settingsVersion: 1 };
  send.mockResolvedValueOnce({ sourceRevision: 's0', items: [], minutesResult,
    groupsResult: prior === group ? { ...savedGroups, groups: group.payload.groups, settingsVersion: 1 } : undefined });
  await open().replay();
  expect(stored?.operations).toEqual([]);

  await enqueue({ ...valueWrite, payload: { ...minutes, fhincd: 'G' } }, ['G']);
  if (prior === group) send.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_SETTINGS' } } });
  else send.mockResolvedValueOnce({ sourceRevision: 's0', items: [], minutesResult: { ...minutesResult, previousSettingsVersion: 1 } });
  await open().replay();
  const expectedSettingsVersion = prior === group ? 0 : 1;
  expect(send.mock.calls[1][0]).toMatchObject({ payload: { expectedSettingsVersion }, expected: { expectedSettingsVersion } });
  expect(stored?.operations.map(op => op.state)).toEqual(prior === group ? ['conflict'] : []);
});

it('ignores capacity edits from another site', async () => {
  await enqueue({ operationType: 'resource-capacity', payload: { resourceCd: 'A', dailyHours: 10,
    runsThroughBreaks: true, unitSplitEnabled: true, expectedSettingsVersion: 0 } }, ['A']);
  expect(projectCapacity({ ...capacity, siteKey: 'other' }, (await open().read()).operations))
    .toMatchObject({ ...capacity, unitSplitEnabledByResource: {} });
});
