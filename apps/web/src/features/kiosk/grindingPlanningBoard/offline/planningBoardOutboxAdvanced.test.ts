import { openDB } from 'idb';
import { beforeEach, expect, it, vi } from 'vitest';

import { api } from '../../../../api/http';

import { sendAdvanced } from './planningBoardAdvancedReplay';
import { createPlanningBoardOutbox, project, scopeKey } from './planningBoardOutbox';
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
