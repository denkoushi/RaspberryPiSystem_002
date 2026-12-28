import { compareNullableIsoDate, planningBoardRankBand } from '@raspi-system/shared-types';
import fc from 'fast-check';
import { afterEach, expect, it, vi } from 'vitest';

import { productionFixture } from '../__perf__/fixture';
import * as ingestion from '../usePlanningBoardQueryData';

import { PlanningBoardChanges, planningBoardSeibanGroups, StaleBoardRead } from './planningBoardChanges';

import type {
  GrindingPlanningBoardChangesRequest as Request, GrindingPlanningBoardChangesResponse as Response,
  GrindingPlanningBoardFields as Fields, GrindingPlanningBoardItem as Item, GrindingPlanningBoardResponse as Board
} from '@raspi-system/shared-types';

vi.mock('../../../../api/client', () => ({ getResolvedClientKey: () => 'device' }));
afterEach(() => vi.restoreAllMocks());

function fixture(count = 30) {
  const { items, seibans, resources } = productionFixture(count, 2);
  const order = seibans.slice(0, 8);
  const process = (registeredFseibans: string[]) => ({ registeredFseibans, uncheckedFseibans: [], alternatePartKeys: [] });
  const fields: Fields = {
    siteKey: 's', category: 'all', view: 'resource', sourceRevision: 'r', boardVersion: 1,
    registeredFseibans: order, seibanOrder: order, resources, uncheckedFseibans: [], seibanProgress: {},
    processStates: { grinding: process(order), cutting: process(order.slice().reverse()) },
    resourceCategories: { '300': 'grinding', '301': 'cutting' }, load: [], loadDeferred: true, unknownRequiredMinutesCount: 0
  };
  items.forEach((item, i) => {
    item.effectiveResourceCd = i % 4 ? item.originalResourceCd : null;
    item.alternateRank = null;
  });
  items[0]!.fseiban = '';
  return { fields, items };
}

const groupKey = (item: Item) => item.fseiban || item.itemId;
const indexOf = (key: string, count: number) => [...key].reduce((n, ch) => n * 31 + ch.charCodeAt(0), 0) % count;

function server({ fields, items }: ReturnType<typeof fixture>, known: Request, count = 7, limit = Infinity): Response {
  expect(known.maxItems).toBe(3840);
  const parts = Array.from({ length: count }, () => [] as Item[]);
  for (const item of items) parts[indexOf(groupKey(item), count)]!.push(item);
  const previous = known.chunkVersions?.length === count ? known.chunkVersions : [];
  const chunks = parts.flatMap((rows, index) => {
    const version = rows.map(row => JSON.stringify(row)).sort().join('');
    return version === (previous[index] ?? '') ? [] : [{ index, version, items: rows.slice().reverse() }];
  });
  const fieldVersions = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, JSON.stringify(value)]));
  return structuredClone({
    siteKey: fields.siteKey, category: fields.category, chunkCount: count, chunks: chunks.slice(0, limit),
    fieldVersions, fields: Object.fromEntries(Object.entries(fields).filter(([key]) => known.fieldVersions?.[key] !== fieldVersions[key])),
    complete: chunks.length <= limit, version: 'constant'
  });
}

// Independent full sort in GET order, including the ties exercised by the fixture.
function full({ fields, items }: ReturnType<typeof fixture>, snapshotId: string): Board {
  const last = Number.MAX_SAFE_INTEGER;
  const sorted = items.slice().sort((a, b) => {
    const machine = a.effectiveResourceCd ?? '';
    const process = fields.resourceCategories?.[machine];
    const order = (process && fields.processStates?.[process].registeredFseibans) || fields.registeredFseibans;
    const rank = (item: Item) => order.includes(item.fseiban) ? order.indexOf(item.fseiban) : last;
    const due = (item: Item) => item.effectiveDueDate ?? item.originalDueDate ?? '9999-12-31';
    return machine.localeCompare(b.effectiveResourceCd ?? '') ||
      compareNullableIsoDate(planningBoardRankBand(a, true), planningBoardRankBand(b, true)) ||
      (a.alternateRank ?? last) - (b.alternateRank ?? last) || rank(a) - rank(b) || due(a).localeCompare(due(b)) ||
      a.fseiban.localeCompare(b.fseiban, 'ja') || a.productNo.localeCompare(b.productNo, 'ja') ||
      Number(a.processOrder) - Number(b.processOrder) || a.fhincd.localeCompare(b.fhincd, 'ja') ||
      (a.parentItemId ?? a.itemId).localeCompare(b.parentItemId ?? b.itemId, 'ja') ||
      (a.piecePosition ?? last) - (b.piecePosition ?? last) || a.itemId.localeCompare(b.itemId, 'ja');
  });
  return { ...fields, items: sorted, snapshotId, nextCursor: null };
}

async function read(cache: PlanningBoardChanges, fetch: (body: Request) => Response, scope = 'board') {
  const board = await cache.read(scope, async body => fetch(body), () => {}, () => true);
  cache.commit(board);
  return board;
}

it('matches a full GET and retains untouched chunks, groups and fields through 400 edits', async () => {
  const cache = new PlanningBoardChanges(), state = fixture();
  const { fields, items } = state;
  const load = () => read(cache, body => server(state, body));
  let board = await load();
  const actions = fc.sample(fc.nat(10000), { seed: 471, numRuns: 400 });
  for (const [step, random] of actions.entries()) {
    const old = board, chunks = cache['scopes'].get('board')!.chunks, groups = planningBoardSeibanGroups(old)!;
    const index = random % items.length, item = items[index]!;
    switch (step % 14) {
      case 0: item.isCompleted = true; break;
      case 1: items[actions[step - 1]! % items.length]!.isCompleted = false; break;
      case 2: item.alternateRank = random % 6; break;
      case 3: item.effectiveResourceCd = item.effectiveResourceCd === '300' ? '301' : '300'; break;
      case 4: items.splice(index, 1, ...[2, 1].map(piecePosition => ({ ...item, kind: 'piece' as const, piecePosition,
        parentItemId: item.itemId, itemId: item.itemId + '-' + piecePosition }))); break;
      case 5: {
        const i = items.findIndex(row => row.kind === 'piece');
        const { parentItemId, ...row } = items[i]!;
        delete row.piecePosition;
        items.splice(i, 2, { ...row, kind: 'row', itemId: parentItemId! });
        break;
      }
      case 6: {
        const fseiban = 'new-' + step;
        items.push({ ...item, fseiban, itemId: fseiban });
        fields.registeredFseibans.unshift(fseiban);
        break;
      }
      case 7: fields.processStates!.cutting.registeredFseibans.reverse(); break;
      case 8: item.effectiveDueDate = '2026-11-' + (10 + random % 20); break;
      case 9: item.arrived = !item.arrived; break;
      case 10: items.splice(index, 1, { ...item, itemId: 'import-' + step, fseiban: items[0]!.fseiban }); break;
      case 11: fields.resourceCategories!['300'] = random % 2 ? 'cutting' : 'grinding'; break;
      case 12: fields.boardVersion++; break;
      case 13: break;
    }
    board = await load();
    expect(board).toEqual(full(state, board.snapshotId));
    expect(board.snapshotId).not.toBe(old.snapshotId);
    expect(board.load).toBe(old.load);
    if (step % 14 >= 12) expect(board.items).toBe(old.items);
    const next = cache['scopes'].get('board')!.chunks;
    for (const chunk of chunks) {
      if (chunk.version === next[chunk.index]!.version) expect(next[chunk.index]).toBe(chunk);
    }
    const after = planningBoardSeibanGroups({ ...board })!;
    expect(after.size).toBe(new Set(board.items.map(groupKey)).size);
    for (const row of board.items) expect(after.get(groupKey(row))?.includes(row)).toBe(true);
    for (const [key, rows] of groups) {
      const current = after.get(key);
      if (current && JSON.stringify(current) === JSON.stringify(rows)) expect(current).toBe(rows);
    }
    for (const row of old.items) {
      const same = board.items.find(other => other.itemId === row.itemId);
      if (same && JSON.stringify(row) === JSON.stringify(same)) expect(same).toBe(row);
    }
  }
});

it('replaces an earlier chunk during a split read and publishes only on adoption', async () => {
  const cache = new PlanningBoardChanges(), state = fixture();
  const old = await read(cache, body => server(state, body));
  state.items.forEach(item => { item.arrived = true; });
  let calls = 0;
  const board = await cache.read('board', async body => {
    expect(cache['scopes'].get('board')!.board).toBe(old);
    const part = server(state, body, 7, 1);
    if (++calls === 1) {
      expect(part.complete).toBe(false);
      const changed = part.chunks[0]!.items[0]!;
      state.items.find(item => item.itemId === changed.itemId)!.arrived = false;
      state.fields.boardVersion++;
    }
    if (calls > 20) throw new Error('not converging');
    return part;
  }, vi.fn(), () => true);
  expect(calls).toBeGreaterThan(2);
  expect(board).toEqual(full(state, board.snapshotId));
  expect(cache['scopes'].get('board')!.board).toBe(old);
  cache.commit(board);
  expect(cache['scopes'].get('board')!.board).toBe(board);
});

it('resets changed chunk counts, clears empty chunks and drops vanished fields', async () => {
  const cache = new PlanningBoardChanges(), state = fixture();
  await read(cache, body => server(state, body));
  state.items.splice(5);
  delete state.fields.resourceCategories;
  const board = await read(cache, body => server(state, body, 4));
  expect(board).toEqual(full(state, board.snapshotId));
  expect(board).not.toHaveProperty('resourceCategories');
  state.items.length = 0;
  const empty = await read(cache, body => server(state, body, 4));
  expect(empty.items).toEqual([]);
  expect(planningBoardSeibanGroups(empty)?.size).toBe(0);
});

it.each(['siteKey', 'category'] as const)('starts over without versions on a changed %s', async field => {
  const cache = new PlanningBoardChanges(), state = fixture();
  await read(cache, body => server(state, body));
  if (field === 'siteKey') state.fields.siteKey = 'other';
  else state.fields.category = 'cutting';
  const fetch = vi.fn((body: Request) => server(state, body));
  const board = await read(cache, fetch);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1]![0]).toEqual({ maxItems: 3840 });
  expect(board).toEqual(full(state, board.snapshotId));
});

it.each([true, false])('retries duplicate IDs only once (persistent=%s)', async persistent => {
  const cache = new PlanningBoardChanges(), state = fixture();
  const old = await read(cache, body => server(state, body));
  const fetch = vi.fn((body: Request) => {
    const result = server(state, body);
    const item = state.items[0]!;
    const index = (indexOf(groupKey(item), 7) + 1) % 7;
    if (persistent || body.chunkVersions) {
      result.chunks = result.chunks.filter(chunk => chunk.index !== index);
      result.chunks.push({ index, version: 'bad', items: [item] });
    }
    return result;
  });
  const attempt = read(cache, fetch);
  if (persistent) {
    await expect(attempt).rejects.toThrow();
    expect(cache['scopes'].get('board')!.board).toBe(old);
  } else expect((await attempt).items).toEqual(old.items);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1]![0]).toEqual({ maxItems: 3840 });
});

it('keeps only the eight most recently adopted scopes and shares equal rows across categories', async () => {
  const cache = new PlanningBoardChanges(), state = fixture();
  const load = (scope: string) => read(cache, body => server(state, body), scope);
  const first = await load('0');
  state.fields.category = 'cutting';
  state.items[0]!.fhinmei = 'variant';
  const other = await load('1');
  const find = (board: Board, i: number) => board.items.find(row => row.itemId === state.items[i]!.itemId);
  expect(find(first, 0)).not.toBe(find(other, 0));
  expect(find(first, 1)).toBe(find(other, 1));
  for (let i = 2; i < 8; i++) await load(String(i));
  state.fields.category = 'all';
  await load('0');
  await load('8');
  expect(cache['scopes'].size).toBe(8);
  expect(cache['scopes'].has('1')).toBe(false);
  expect(cache['scopes'].has('0')).toBe(true);
});

it('interns only the same changed chunk at four times the board size', async () => {
  const intern = vi.spyOn(ingestion, 'internPlanningBoardItem');
  for (const size of [100, 400]) {
    const cache = new PlanningBoardChanges(), state = fixture(size);
    state.items.forEach((item, i) => { item.fseiban = i < 2 ? 'A' : 'B'; });
    await read(cache, body => server(state, body));
    intern.mockClear();
    state.items[0]!.arrived = true;
    await read(cache, body => server(state, body));
    expect(intern).toHaveBeenCalledTimes(2);
  }
});

it('drops an unadopted full refresh when a newer read starts from the same saved versions', async () => {
  const cache = new PlanningBoardChanges(), state = fixture();
  const before = await read(cache, body => server(state, body));
  state.items[0]!.arrived = true;
  const pending = await cache.read('board', async body => server(state, body), () => {}, () => true);
  const latest = await read(cache, body => {
    expect(body.chunkVersions).toEqual(cache['scopes'].get('board')!.chunks.map(chunk => chunk.version));
    expect(cache['scopes'].get('board')!.board).toBe(before);
    return server(state, body);
  });
  expect(() => cache.commit(pending)).toThrow(StaleBoardRead);
  expect(cache['scopes'].get('board')!.board).toBe(latest);
});
