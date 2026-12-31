import { boardTarget, checkAlternateRows, moveAlternateRow, movedBoardIds } from '@raspi-system/shared-types';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../../../../api/http';

import { createPlanningBoardOutbox, project } from './planningBoardOutbox';
import { applyAlternateOrder, applyChecks, applySeibanOrder, checkChanges, neighbour, reinsert } from './planningBoardSeibanEdits';

import type { Confirmed, OutboxData, Result } from './planningBoardOutbox';
import type { AlternateRows, PlanningBoardOperation, PlanningBoardOperationRequest } from '@raspi-system/shared-types';

vi.mock('idb', () => ({ openDB: vi.fn() }));
vi.mock('../../../../api/domains/clients', () => ({ postClientLogs: vi.fn(async () => undefined) }));
vi.mock('../../../../api/http', () => ({ api: { get: vi.fn(), post: vi.fn() } }));

const [a, b, c] = ['1', '2', '3'].map(part => JSON.stringify(['A', part]));
const base = { devicePartition: 'd', siteKey: 's', plant: 'sendai', category: 'cutting', scheduleSource: 'both',
  board: { siteKey: 's', sourceRevision: 'v1', items: [], laneRevisions: {}, registeredFseibans: ['A', 'B', 'C'], uncheckedFseibans: [],
    alternatePartKeys: [a, b, c] } } as unknown as Confirmed;
const same = (left?: string[], right?: string[]) => JSON.stringify(left) === JSON.stringify(right);
describe.each([false, true])('split=%s', writeSplitRecord => {
let stored: OutboxData | undefined;
let server: { order: string[]; unchecked: string[]; keys: string[]; rows: AlternateRows };
let version: number;
const send = vi.fn<(op: PlanningBoardOperation) => Promise<Result>>();
const open = () => createPlanningBoardOutbox('d', { writeSplitRecord, send, changed: vi.fn(), canSend: async () => true, current: () => true });
const checks = (uncheckedFseibans: string[], expectedUncheckedFseibans: string[] = []): PlanningBoardOperationRequest => ({ operationType: 'seiban-checks',
  payload: { sourceRevision: 'v1', process: 'cutting', expectedUncheckedFseibans, uncheckedFseibans } });
const order = (fseibans: string[], rest: { movedIds?: string[]; addByDueDate?: true }): PlanningBoardOperationRequest => ({ operationType: 'seiban-order',
  payload: { sourceRevision: 'v1', process: 'cutting', expectedUncheckedFseibans: [], fseibans, ...rest } });
const alternate = (keys: string[], movedIds: string[]): PlanningBoardOperationRequest => ({ operationType: 'seiban-checks',
  payload: { sourceRevision: 'v1', process: 'cutting', expectedUncheckedFseibans: [], uncheckedFseibans: [],
    alternateOrder: { keys, movedIds, expectedKeys: [a, b, c] } } });

/** Every edit is made from the same screen, before the previous one is drawn. */
async function edit(...requests: PlanningBoardOperationRequest[]) {
  for (const request of requests) await open().enqueue({ ...base, ...request, targetIds: [] });
  const shown = project(base, (await open().read()).operations);
  for (let i = 0; i < 6 && stored!.operations.length; i++) await open().replay();
  expect(stored!.operations).toEqual([]);
  return { order: shown.registeredFseibans, unchecked: shown.uncheckedFseibans, keys: shown.alternatePartKeys, rows: shown.alternateRows ?? {} };
}

beforeEach(() => {
  stored = undefined;
  version = 1;
  server = { order: ['A', 'B', 'C'], unchecked: [], keys: [a, b, c], rows: {} };
  const boards = new Map<string, unknown>();
  const get = async (key: string) => structuredClone(key === 'd' ? stored : boards.get(key));
  vi.mocked(openDB).mockResolvedValue({ get, transaction: () => ({
    store: { get, delete: async (key: string) => boards.delete(key), put: async (data: OutboxData, key: string) => {
      if (key === 'd') stored = structuredClone(data);
      else boards.set(key, structuredClone(data));
    } }, done: Promise.resolve()
  }) } as unknown as Awaited<ReturnType<typeof openDB>>);
  vi.mocked(api.get).mockReset().mockImplementation(async () => ({ data: { ...base.board, category: 'cutting', sourceRevision: 'v' + version,
    registeredFseibans: server.order, uncheckedFseibans: server.unchecked, alternatePartKeys: server.keys } }));
  vi.mocked(api.post).mockReset().mockImplementation(async () => ({ data: { siteKey: 's', serverTime: Date.now(), times: {} } }));
  send.mockReset().mockImplementation(async op => {
    if (op.operationType !== 'seiban-order' && op.operationType !== 'seiban-checks') throw new Error();
    const p = op.payload;
    if (!same(p.expectedSeibanOrder, server.order) || !same(p.expectedUncheckedFseibans, server.unchecked) ||
        ('alternateOrder' in p && !same(p.alternateOrder?.expectedKeys, server.keys)) ||
        ('alternateMove' in p && !same(p.expectedAlternatePartKeys, server.keys))) {
      throw { response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD' } } };
    }
    if ('fseibans' in p) server.order = p.addByDueDate ? [...server.order, ...p.fseibans] : p.fseibans;
    else if (p.alternateOrder) server.keys = p.alternateOrder.keys;
    else if (p.alternateMove) server.rows = moveAlternateRow(server.rows, p.alternateMove);
    else if (p.alternateChange) {
      const { keys, checked } = p.alternateChange;
      server.rows = checkAlternateRows(server.rows, server.keys, p.alternateChange);
      server.keys = checked ? [...server.keys, ...keys] : server.keys.filter(key => !keys.includes(key));
    }
    else server.unchecked = p.uncheckedFseibans;
    version++;
    return { sourceRevision: 'v' + version, seibanOrder: server.order, uncheckedFseibans: server.unchecked, alternatePartKeys: server.keys, alternateRows: server.rows, items: [] };
  });
});

it('keeps both checks changed in quick succession', async () => {
  const shown = await edit(checks(['A']), checks(['B']));
  expect(server.unchecked).toEqual(['A', 'B']);
  expect(shown.unchecked).toEqual(server.unchecked);
  expect(send).toHaveBeenCalledTimes(2);
});

it('ends on the last of three changes to one check', async () => {
  const shown = await edit(checks(['A']), checks([], ['A']), checks(['A']));
  expect(server.unchecked).toEqual(['A']);
  expect(shown.unchecked).toEqual(['A']);
});

it('keeps both seiban moves made in quick succession', async () => {
  const shown = await edit(order(['B', 'A', 'C'], { movedIds: ['B'] }), order(['C', 'A', 'B'], { movedIds: ['C'] }));
  expect(server.order).toEqual(['B', 'C', 'A']);
  expect(shown.order).toEqual(server.order);
});

it('still reaches the top past a hidden seiban when the move is rebuilt after another terminal added one', async () => {
  server.order = ['A', 'B', 'C', 'D'];
  await edit(order(['C', 'B', 'A'], { movedIds: ['C', 'B'] }));
  expect(server.order).toEqual(['C', 'B', 'A', 'D']);
});

it('keeps a seiban added just before a move', async () => {
  const shown = await edit(order(['D'], { addByDueDate: true }), order(['C', 'A', 'B'], { movedIds: ['C'] }));
  expect(server.order).toEqual(['C', 'A', 'B', 'D']);
  expect(shown.order).toEqual(server.order);
});

it('keeps both part moves made in quick succession', async () => {
  await edit(alternate([b, a, c], [b]), alternate([c, a, b], [c]));
  expect(server.keys).toEqual([b, c, a]);
});

it('keeps what another terminal unchecked while replaying a quick pair', async () => {
  server.unchecked = ['C'];
  await edit(checks(['A']), checks(['B']));
  expect([...server.unchecked].sort()).toEqual(['A', 'B', 'C']);
});

it('drops an older edit refused because another terminal changed the seiban and put it back', async () => {
  send.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_ORDER' } } });
  vi.mocked(api.post).mockImplementation(async () => ({ data: { siteKey: 's', serverTime: Date.now(),
    times: { [boardTarget('checks', 'A', 'cutting')]: Date.now() + 60_000 }, own: [] } }));
  await edit(checks(['A']));
  expect(server.unchecked).toEqual([]);
  expect(send).toHaveBeenCalledTimes(1);
});

it.each([true, false])('compares against a later change made by this device: %s', async mine => {
  server.unchecked = ['C'];
  const key = boardTarget('checks', 'A', 'cutting');
  vi.mocked(api.post).mockImplementation(async () => ({ data: { siteKey: 's', serverTime: Date.now(),
    times: { [key]: Date.now() + 60_000 }, own: mine ? [key] : [] } }));
  await edit(checks(['A']));
  expect(server.unchecked).toEqual(mine ? ['C', 'A'] : ['C']);
});

const check = (keys: string[], checked: boolean): PlanningBoardOperationRequest => ({ operationType: 'seiban-checks',
  payload: { sourceRevision: 'v1', process: 'cutting', expectedUncheckedFseibans: [], uncheckedFseibans: [],
    alternateChange: { keys, checked, rows: { A: [a, b, c] } } } });
const move = (key: string, host: string, keys: string[]): PlanningBoardOperationRequest => ({ operationType: 'seiban-checks',
  payload: { sourceRevision: 'v1', process: 'cutting', expectedUncheckedFseibans: [], uncheckedFseibans: [], alternateMove: { key, host, keys } } });

it('draws the same rows before and after saving, and expects the checks left by the earlier edit when moving', async () => {
  const shown = await edit(check([c], false), move(a, 'B', [a]), move(b, 'B', [a, b]));
  expect(server.rows).toEqual({ A: [c], B: [a, b] });
  expect(shown.rows).toEqual(server.rows);
  expect(shown.keys).toEqual(server.keys);
  expect(send).toHaveBeenCalledTimes(3);
});

it.each([[b, { B: [a], C: [b] }], [a, { C: [a] }]])('resolves a move against a later move of %s by another terminal', async (other, rows) => {
  send.mockImplementationOnce(async () => {
    server.rows = { C: [other] };
    throw { response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_ORDER' } } };
  });
  vi.mocked(api.post).mockImplementation(async url => ({ data: url.endsWith('target-times')
    ? { siteKey: 's', serverTime: Date.now(), own: [], times: { [boardTarget('alternate', other, 'cutting')]: Date.now() + 60_000 } }
    : {} }));
  const current = await vi.mocked(api.get).getMockImplementation()!('');
  vi.mocked(api.get).mockImplementation(async () => ({ data: { ...current.data, sourceRevision: 'v1', alternateRows: server.rows } }));
  await edit(move(a, 'B', [a]));
  expect(server.rows).toEqual(rows);
});

it('sends a move above a borrowed row again after another terminal changed the board', async () => {
  const other = JSON.stringify(['B', '1']);
  server.keys = [a, b, c, other];
  server.rows = { A: [other] };
  const current = await vi.mocked(api.get).getMockImplementation()!('');
  vi.mocked(api.get).mockImplementation(async () => ({ data: { ...current.data, sourceRevision: 'v1', alternatePartKeys: server.keys, alternateRows: server.rows } }));
  send.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_ORDER' } } });
  const from = { ...base, board: { ...base.board, alternatePartKeys: server.keys, alternateRows: server.rows } } as Confirmed;
  await open().enqueue({ ...from, ...move(a, 'A', [a, other, b, c]), targetIds: [] });
  for (let i = 0; i < 6 && stored!.operations.length; i++) await open().replay();
  expect(server.rows).toEqual({ A: [a, other, b, c] });
});
});

/** The expressions used before the lookups moved to Set / Map. */
const slow = {
  neighbour(ids: string[], wanted: string[], id: string, preferAfter = false) {
    const at = wanted.indexOf(id);
    for (let step = 1; step < wanted.length; step++) {
      for (const delta of preferAfter ? [-step, step] : [step, -step]) {
        const target = wanted[at + delta];
        if (ids.includes(target)) return { target, after: delta < 0 };
      }
    }
  },
  reinsert(ids: string[], wanted: string[], moved: string[], before?: string[]) {
    const displaced = new Set(before ? movedBoardIds(before, ids) : []);
    const result = ids.filter(id => !moved.includes(id));
    for (const id of wanted) {
      if (!moved.includes(id)) continue;
      const near = slow.neighbour(result.filter(key => !displaced.has(key)), wanted, id, true) ?? slow.neighbour(result, wanted, id, true);
      result.splice(near ? result.indexOf(near.target) + Number(near.after) : result.length, 0, id);
    }
    return result;
  }
};

it('answers as the array lookups did, with repeated and unknown ids', () => {
  let seed = 1;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const list = () => Array.from({ length: random(8) }, () => 'ABCDEFG'[random(7)]);
  for (let run = 0; run < 2000; run++) {
    const current = list(), next = list(), moved = list(), expected = list(), id = 'ABCDEFGH'[random(8)];
    for (const after of [false, true]) expect(neighbour(current, next, id, after)).toEqual(slow.neighbour(current, next, id, after));
    for (const before of [undefined, expected]) {
      expect(reinsert(current, next, moved, before)).toEqual(slow.reinsert(current, next, moved, before));
    }
    const op = { payload: { expectedUncheckedFseibans: expected, uncheckedFseibans: next } } as unknown as Parameters<typeof checkChanges>[0];
    expect(checkChanges(op)).toEqual({ unchecked: next.filter(key => !expected.includes(key)), checked: expected.filter(key => !next.includes(key)) });
    expect(applyChecks(current, { unchecked: next, checked: moved }))
      .toEqual([...current.filter(key => !moved.includes(key)), ...next.filter(key => !current.includes(key))]);
    const order = { fseibans: next, movedIds: moved, expectedSeibanOrder: expected } as Parameters<typeof applySeibanOrder>[1];
    expect(applySeibanOrder(current, order)).toEqual(!moved.length ? next : slow.reinsert(
      current.filter(key => !expected.includes(key) || next.includes(key)), next,
      moved.filter(key => current.includes(key) || !expected.includes(key))));
    expect(applyAlternateOrder(current, { keys: next, movedIds: moved, expectedKeys: expected })).toEqual(!moved.length ? next : slow.reinsert(
      current.filter(key => next.includes(key)), next, moved.filter(key => current.includes(key))));
  }
});
