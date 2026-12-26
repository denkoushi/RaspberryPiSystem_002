vi.mock('../../../../api/domains/clients', () => ({ postClientLogs: vi.fn(async () => undefined) }));
import { boardTarget } from '@raspi-system/shared-types';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../../../../api/http';

import { sendAdvanced } from './planningBoardAdvancedReplay';
import { createPlanningBoardOutbox, project, projectCapacity, projectGroups, scopeKey } from './planningBoardOutbox';
import { projectMinutes } from './planningBoardOutboxPieces';

import type { Confirmed, OutboxData, Result } from './planningBoardOutbox';
import type { PlanningBoardOperation, PlanningBoardOperationRequest } from '@raspi-system/shared-types';

vi.mock('idb', () => ({ openDB: vi.fn() }));
vi.mock('../../../../api/http', () => ({ api: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() } }));
const base = { devicePartition: 'd', siteKey: 's', plant: 'sendai', category: 'cutting', scheduleSource: 'both',
  board: { siteKey: 's', sourceRevision: 's0', registeredFseibans: ['S'], resources: ['A'], testBars: [],
    laneRevisions: { A: '0' }, items: [{ itemId: 'i', sourceRowId: 'r', fseiban: 'S', itemRevision: 'v1', version: 1, originalDueDate: '2099-01-01' }] } } as unknown as Confirmed;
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

const piece = { parentItemId: 'parent', fhincd: 'F', itemRevision: 'v1', expectedPieceSetVersion: 1 };
const item = { ...piece, itemId: 'i' };
const done = { ...item, pieceId: 'p', intent: 'complete' as const };
const minutes = { expectedSettingsVersion: 0, resourceCd: 'A', fhincd: 'F', perUnitMinutes: 4, setupMinutes: 2, expectedMinutes: null, expectedOpIds: [] };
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

const stale = { response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_SETTINGS' } } };
const accepted = { sourceRevision: 's0', items: [] };
async function settle(latest: Record<string, unknown>, times: Record<string, number>, failure: unknown = stale) {
  stored!.operations[0].operatedAt = 20;
  const board = vi.mocked(api.get).getMockImplementation()!;
  vi.mocked(api.get).mockImplementation(async (path, config) => {
    const name = Object.keys(latest).find(key => path.endsWith('/' + key));
    return name ? { data: latest[name] } : board(path, config);
  });
  vi.mocked(api.post).mockImplementation(async (_, body) => ({ data: { siteKey: 's', serverTime: Date.now(),
    times: Object.fromEntries(Object.entries(times).filter(([key]) => (body as { keys: string[] }).keys.includes(key))) } }));
  send.mockRejectedValueOnce(failure).mockResolvedValue(accepted);
  await open().replay();
  await open().replay();
  expect(stored!.operations).toEqual([]);
  return send.mock.calls.slice(1).map(([op]) => op.payload);
}
const capacityEdit = { operationType: 'resource-capacity' as const, payload: { resourceCd: 'A', dailyHours: 10 as const, runsThroughBreaks: true, expectedSettingsVersion: 0 } };

it.each([
  ['keeps only the newer field', { dailyHoursByResource: { A: 12 } }, { dailyHours: 30 }, [{ resourceCd: 'A', runsThroughBreaks: true, expectedSettingsVersion: 7 }]],
  ['replaces older values', { dailyHoursByResource: { A: 12 } }, { dailyHours: 10 }, [{ ...capacityEdit.payload, expectedSettingsVersion: 7 }]],
  ['gives way without a recorded time', { dailyHoursByResource: { A: 12 }, runsThroughBreaksResources: ['A'] }, {}, []]
])('settles capacity and %s', async (_, change, times, expected) => {
  await open().saveCapacity('s', capacity);
  await enqueue(capacityEdit, ['A']);
  expect(await settle({ 'resource-capacity': { ...capacity, ...change, settingsVersion: 7 } },
    Object.fromEntries(Object.entries(times).map(([field, time]) => [boardTarget('capacity', 'A', field), time])))).toEqual(expected);
});

it.each([[10, 1], [30, 0]])('settles the minutes source against a change at %i', async (time, sent) => {
  await enqueue(source, ['A']);
  expect(await settle({ 'resource-minutes': { ...savedMinutes, settingsVersion: 7, sameModelResourceGroups: [{ resourceCds: ['A', 'B'] }] } },
    { [boardTarget('minutes-source', 'B')]: time })).toEqual(sent ? [{ ...source.payload, expectedSettingsVersion: 7 }] : []);
});

it.each([
  ['keeps groups made elsewhere', [['C', 'D']], {}, [['C', 'D'], ['A', 'B']]],
  ['takes a machine from an older group', [['B', 'C', 'D']], { B: 10 }, [['C', 'D'], ['A', 'B']]],
  ['leaves a newer group', [['B', 'C']], { B: 30 }, undefined],
  ['leaves a group already saved', [['A', 'B']], {}, undefined]
])('settles machine groups and %s', async (_, current, times, expected) => {
  await open().saveGroups(savedGroups);
  await enqueue(group, ['A']);
  const payloads = await settle({ 'same-model-resource-groups': { ...savedGroups, settingsVersion: 7, groups: current.map(resourceCds => ({ resourceCds })) } },
    Object.fromEntries(Object.entries(times).map(([cd, time]) => [boardTarget('same-model', cd), time])));
  expect(payloads).toEqual(expected ? [{ groups: expected.map(resourceCds => ({ resourceCds })), expectedSettingsVersion: 7 }] : []);
});

it.each([[{ B: 5 }, 'B'], [{ A: 5, B: 5 }, 'A'], [{}, 'A']])('joins machines with the latest minutes %o', async (times, winner) => {
  await open().saveGroups(savedGroups);
  await enqueue(group, ['A']);
  const value = { perUnitMinutes: 3, setupMinutes: 0, ops: [] };
  const payloads = await settle({ 'same-model-resource-groups': { ...savedGroups, settingsVersion: 7 } },
    Object.fromEntries(Object.entries(times).map(([cd, time]) => [boardTarget('minutes', 'F', cd), time])),
    { response: { status: 409, data: { errorCode: 'SAME_MODEL_MINUTES_CONFLICT', details: { fhincds: ['F'], values: { F: { B: value, A: value } } } } } });
  expect(payloads).toEqual([{ ...group.payload, expectedSettingsVersion: 7, resolutions: { F: winner } }]);
});
});
