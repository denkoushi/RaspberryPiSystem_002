import { deleteDB, openDB } from 'idb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { getResolvedClientKey } from '../../../../api/client';
import { reportKioskException } from '../../errorTelemetry';
import { internPlanningBoard } from '../usePlanningBoardQueryData';

import { boardVersions, PlanningBoardChanges, StaleBoardRead } from './planningBoardChanges';
import { clearPlanningBoardLocalSnapshots, createPlanningBoardSnapshotStore, MAX_SAVED_PLANNING_BOARD_SCOPES, normalizeScope } from './planningBoardSnapshotStore';
import { mockSnapshotDb } from './planningBoardSnapshotTestDb';

import type { BoardSnapshot } from './planningBoardSnapshotStore';
import type { GrindingPlanningBoardChangesRequest as Request, GrindingPlanningBoardChangesResponse as Changes } from '@raspi-system/shared-types';

vi.mock('idb', () => ({ openDB: vi.fn(), deleteDB: vi.fn() }));
vi.mock('../../../../api/client', () => ({ getResolvedClientKey: vi.fn() }));
vi.mock('../../errorTelemetry', () => ({ reportKioskException: vi.fn() }));
const key = 'client-key-private-device';
let db: ReturnType<typeof mockSnapshotDb>;
let store: ReturnType<typeof createPlanningBoardSnapshotStore>;
const snapshot = (snapshotId: string, siteKey = 'site-a', category: BoardSnapshot['scope']['category'] = 'grinding'): BoardSnapshot => ({
  scope: normalizeScope({ category, view: 'resource', includePieces: true }),
  board: { snapshotId, siteKey, category, view: 'resource', boardVersion: 1, sourceRevision: 'v1', nextCursor: null,
    items: [], registeredFseibans: [], uncheckedFseibans: [], resources: [], seibanOrder: [], seibanProgress: {}, load: [], unknownRequiredMinutesCount: 0 },
  complete: true, fetchedAt: 1000, auxiliary: {}, hasUnconfirmedWrites: false,
  display: { displayedAt: 1000, renderNowMs: 1200, ganttEnabled: true, view: 'resource', allocation: 'alternate',
    scale: 2, mode: 'forward', arrivalFilterEnabled: true, colorBySeiban: false, largeScreen: false, singleResourceCd: null, focusedFseiban: null, scroll: {} }
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getResolvedClientKey).mockReturnValue(key);
  db = mockSnapshotDb();
  store = createPlanningBoardSnapshotStore();
});
afterEach(async () => { await clearPlanningBoardLocalSnapshots(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it('closes the database and prevents stale saves after opt-out', async () => {
  await store.save(snapshot('one'));
  const connection = await vi.mocked(openDB).mock.results[0].value;
  await clearPlanningBoardLocalSnapshots();
  expect(connection.close).toHaveBeenCalledOnce();
  expect(deleteDB).toHaveBeenCalledWith('kiosk-planning-board-offline');
  expect(deleteDB).toHaveBeenCalledWith('kiosk-planning-board-offline-chunks');
  expect(deleteDB).toHaveBeenCalledTimes(2);
  await store.save(snapshot('two'));
  expect(openDB).toHaveBeenCalledOnce();
});
it('reuses one shared database connection across store instances', async () => {
  await store.save(snapshot('one'));
  const nextStore = createPlanningBoardSnapshotStore();
  expect((await nextStore.restore())?.board.snapshotId).toBe('one');
  expect(openDB).toHaveBeenCalledOnce();
});
it('keys headers and parts by digest and normalized scope, excluding pagination and the client key', async () => {
  const input = snapshot('one');
  expect(normalizeScope({ ...input.scope, pageSize: 2, cursor: 3, fseibans: ['b', 'a', 'b'] }))
    .toEqual({ ...input.scope, scheduleSource: 'both', completionFilter: 'all', dueSource: 'excel', fseibans: ['a', 'b'] });
  await store.save(input);
  expect(openDB).toHaveBeenCalledWith('kiosk-planning-board-offline-chunks', 1, expect.anything());
  expect(db.transaction).toHaveBeenCalledWith(['snapshots', 'parts'], 'readwrite', { durability: 'strict' });
  expect(db.digest).toHaveBeenCalledWith('SHA-256', expect.anything());
  expect(db.current().devicePartition).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify([[...db.snapshots], [...db.parts]])).not.toContain(key);
  expect(await store.restore()).toMatchObject(input);
});

it('leaves an existing legacy database unopened through save and restart', async () => {
  const legacy = { get: vi.fn(() => snapshot('old')), put: vi.fn() };
  const open = vi.mocked(openDB);
  const normal = open.getMockImplementation()!;
  open.mockImplementation((name, ...args) => name === 'kiosk-planning-board-offline'
    ? Promise.resolve(legacy as unknown as Awaited<ReturnType<typeof openDB>>) : normal(name, ...args));
  expect(await store.restore()).toBeUndefined();
  await store.save(snapshot('new'));
  expect(await reopen()).toMatchObject(snapshot('new'));
  expect(legacy.put).not.toHaveBeenCalled();
  expect(legacy.get).not.toHaveBeenCalled();
  expect(open).toHaveBeenCalledOnce();
  expect(deleteDB).not.toHaveBeenCalled();
});

it('keeps the complete generation until a response is complete', async () => {
  await store.save(snapshot('one'));
  const partial = snapshot('partial');
  partial.board.nextCursor = '160';
  await store.save(partial);
  expect(await reopen()).toMatchObject(snapshot('one'));
  await store.save(snapshot('two'));
  expect(await reopen()).toMatchObject(snapshot('two'));
});
it.each(['schemaVersion', 'origin', 'devicePartition', 'siteKey', 'fetchedAt', 'board'] as const)('falls back inside the partition on corrupt %s', async field => {
  await store.save(snapshot('one'));
  await createPlanningBoardSnapshotStore().save(snapshot('two'));
  Object.assign(db.current(), { [field]: 'invalid' });
  expect((await store.restore())?.board.snapshotId).toBe('one');
});
it('rejects mismatched headers, switched devices and old sites even on corruption', async () => {
  await store.save(snapshot('one'));
  vi.mocked(getResolvedClientKey).mockReturnValue('new-key');
  expect(await createPlanningBoardSnapshotStore().restore()).toBeUndefined();
  vi.mocked(getResolvedClientKey).mockReturnValue(key);
  await store.confirmSite('site-b');
  expect(await store.restore()).toBeUndefined();
  await store.save(snapshot('two', 'site-b'));
  db.current().display.renderNowMs = NaN;
  expect(await store.restore()).toBeUndefined();
  Object.assign(db.current(), { ...snapshot('two', 'site-b'), origin: 'other' });
  expect(await store.restore()).toBeUndefined();
});
it('keeps the current pair plus only the latest verified generation of other scopes', async () => {
  for (const category of ['grinding', 'cutting', 'all'] as const) {
    for (const id of ['a', 'b', 'c']) {
      store = createPlanningBoardSnapshotStore();
      await store.restore();
      await store.save(snapshot(category + id, 'site-a', category));
    }
  }
  expect([...db.snapshots.values()].map(v => v.board.snapshotId)).toEqual(['grindingc', 'cuttingc', 'allb', 'allc']);
});
it('retries opening and rolls back both writes when quota is exhausted without reporting data', async () => {
  vi.mocked(openDB).mockRejectedValueOnce(new Error(key));
  await store.save(snapshot('failed'));
  await store.save(snapshot('one'));
  db.beforePut.mockImplementation((name: string) => { if (name === 'snapshots') throw new DOMException(key, 'QuotaExceededError'); });
  await createPlanningBoardSnapshotStore().save(snapshot('two'));
  expect((await store.restore())?.board.snapshotId).toBe('one');
  expect(db.snapshots.size).toBe(1);
  expect(reportKioskException).toHaveBeenCalledTimes(2);
  for (const call of vi.mocked(reportKioskException).mock.calls) expect(call).toEqual(['window_error', new Error('Planning board snapshot save failed')]);
});
it('skips empty keys and missing Web Crypto', async () => {
  vi.mocked(getResolvedClientKey).mockReturnValue('');
  await createPlanningBoardSnapshotStore().save(snapshot('one'));
  vi.mocked(getResolvedClientKey).mockReturnValue(key);
  vi.stubGlobal('crypto', {});
  expect(await store.restore()).toBeUndefined();
  expect(openDB).not.toHaveBeenCalled();
});
it('rejects an older save which reaches IndexedDB late after a remount', async () => {
  let release!: (digest: ArrayBuffer) => void;
  db.digest.mockImplementationOnce(() => new Promise<ArrayBuffer>(resolve => { release = resolve; }));
  const delayed = store.save(snapshot('old'));
  await createPlanningBoardSnapshotStore().save(snapshot('new'));
  release(new Uint8Array(32).fill(1).buffer);
  await delayed;
  expect((await store.restore())?.board.snapshotId).toBe('new');
});
it.each(['denied', 'exception'])('persists new generations when persistence is %s', async reason => {
  const persist = vi.fn(async () => {
    if (reason === 'exception') throw new Error(key);
    return false;
  });
  await createPlanningBoardSnapshotStore().save(snapshot('good'));
  vi.stubGlobal('navigator', { storage: { persist } });
  await store.save(snapshot('new'));
  expect((await store.restore())?.board.snapshotId).toBe('new');
  expect(persist).toHaveBeenCalledTimes(1);
  expect(reportKioskException).toHaveBeenCalledTimes(1);
  expect(reportKioskException).toHaveBeenCalledWith('window_error', new Error('Planning board persistent storage denied'));
  db.current().fetchedAt = NaN;
  expect((await store.restore())?.board.snapshotId).toBe('good');
  await store.save(snapshot('new'));
  expect(persist).toHaveBeenCalledOnce();
});
it('writes one display record and keeps both headers independent', async () => {
  await createPlanningBoardSnapshotStore().save(snapshot('old'));
  await store.save(snapshot('new'));
  const keys = [...db.snapshots.keys()];
  db.beforePut.mockClear();
  const display = { ...db.current().display, largeScreen: true, scroll: { gantt: [320, 50] as [number, number] } };
  await store.saveDisplay(display);
  expect(db.beforePut.mock.calls).toEqual([['parts', expect.stringMatching(/:display$/)]]);
  expect([...db.snapshots.keys()]).toEqual(keys);
  expect(db.current().display.scroll).toEqual({});
  expect((await store.restore())?.display).toEqual(display);
  db.current().display.displayedAt = Infinity;
  expect(await store.restore()).toMatchObject(snapshot('old'));
});
it.each(['invalid', 'truncated'])('uses the header display if the display record is %s', async kind => {
  const base = snapshot('one');
  await store.save(base);
  await store.saveDisplay({ ...base.display, largeScreen: true });
  const key = db.beforePut.mock.calls.at(-1)![1];
  if (kind === 'truncated') db.lost.add(key);
  else Object.assign(db.parts.get(key)!, { data: { ...base.display, displayedAt: Infinity } });
  expect(await reopen()).toMatchObject(base);
});

it.each(['switch', 'save'])('ignores an old display after a %s even if it reappears', async kind => {
  const other = snapshot('cut', 'site-a', 'cutting');
  const base = snapshot('one');
  await store.save(other);
  await store.save(base);
  await store.saveDisplay({ ...base.display, largeScreen: true });
  const key = db.beforePut.mock.calls.at(-1)![1];
  const stale = db.parts.get(key)!;
  if (kind === 'switch') await store.selectScope(JSON.stringify(other.scope));
  else await store.save(snapshot('two'));
  db.parts.set(key, stale);
  expect(await reopen()).toMatchObject(kind === 'switch' ? other : snapshot('two'));
});

it('promotes the selected header when switching to another saved scope offline', async () => {
  const cutting = snapshot('cut-1', 'site-a', 'cutting');
  const grinding = snapshot('grind-1', 'site-a', 'grinding');
  await store.save(cutting);
  await store.save(grinding);
  expect((await store.restore())?.board.snapshotId).toBe('grind-1');
  await store.selectScope(JSON.stringify(cutting.scope));
  const reopened = createPlanningBoardSnapshotStore();
  expect((await reopened.restore())?.board.snapshotId).toBe('cut-1');
  expect(reopened.scopes.get(JSON.stringify(grinding.scope))?.board.snapshotId).toBe('grind-1');
});
it('caps retained distinct scopes per site while protecting current and previous generations', async () => {
  const total = MAX_SAVED_PLANNING_BOARD_SCOPES + 3;
  for (let i = 0; i < total; i += 1) {
    const base = snapshot(`scope-${i}`, 'site-a', 'grinding');
    await store.save({ ...base, fetchedAt: 1000 + i, scope: normalizeScope({ category: 'grinding', view: 'resource', includePieces: true, fseibans: [`S-${i}`] }) });
  }
  expect(db.snapshots.size).toBe(MAX_SAVED_PLANNING_BOARD_SCOPES);
  const kept = [...db.snapshots.values()].map(v => v.board.snapshotId);
  expect(kept).toContain(`scope-${total - 1}`);
  expect(kept).toContain(`scope-${total - 2}`);
  expect(kept).not.toContain('scope-0');
});
it('restores the previous generation and keeps saving after a power cut damaged the current one', async () => {
  await store.save(snapshot('one'));
  await createPlanningBoardSnapshotStore().save(snapshot('two'));
  db.lost.add(db.currentKey());
  store = createPlanningBoardSnapshotStore();
  expect((await store.restore())?.board.snapshotId).toBe('one');
  await store.save(snapshot('three'));
  expect([...db.snapshots.values()].map(v => v.board.snapshotId)).toEqual(['one', 'three']);
  expect((await createPlanningBoardSnapshotStore().restore())?.board.snapshotId).toBe('three');
  expect(reportKioskException).not.toHaveBeenCalledWith('window_error', new Error('Planning board snapshot save failed'));
});
it('stores a completed board while a scope change starts during its check', async () => {
  const cutting = snapshot('cut-1', 'site-a', 'cutting');
  await store.save(cutting);
  await store.save(snapshot('one'));
  await store.save(snapshot('two'));
  expect((await createPlanningBoardSnapshotStore().restore())?.board.snapshotId).toBe('two');
  await store.restore();
  await Promise.all([store.save(snapshot('three')), store.selectScope(JSON.stringify(cutting.scope))]);
  const reopened = createPlanningBoardSnapshotStore();
  expect((await reopened.restore())?.board.snapshotId).toBe('cut-1');
  expect(reopened.scopes.get(JSON.stringify(snapshot('three').scope))?.board.snapshotId).toBe('three');
  expect(reportKioskException).not.toHaveBeenCalledWith('window_error', new Error('Planning board snapshot save failed'));
});
it('removes a damaged snapshot when the next save is for another scope', async () => {
  const other = { ...snapshot('two'), scope: normalizeScope({ category: 'grinding', view: 'resource', includePieces: true, fseibans: ['S-1'] }) };
  await store.save(snapshot('one'));
  await store.save(other);
  db.lost.add(db.currentKey());
  await store.save({ ...snapshot('three'), scope: normalizeScope({ category: 'grinding', view: 'resource', includePieces: true, fseibans: ['S-2'] }) });
  expect([...db.snapshots.values()].map(v => v.board.snapshotId)).toEqual(['one', 'three']);
});
it('drops a damaged scope first when the retained scopes exceed the cap', async () => {
  const scoped = (i: number): BoardSnapshot => ({ ...snapshot(`scope-${i}`), fetchedAt: 1000 + i,
    scope: normalizeScope({ category: 'grinding', view: 'resource', includePieces: true, fseibans: [`S-${i}`] }) });
  for (let i = 0; i < MAX_SAVED_PLANNING_BOARD_SCOPES; i += 1) await store.save(scoped(i));
  db.lost.add([...db.snapshots].find(([, v]) => v.board.snapshotId === 'scope-3')![0]);
  await store.save(scoped(MAX_SAVED_PLANNING_BOARD_SCOPES));
  const kept = [...db.snapshots.values()].map(v => v.board.snapshotId);
  expect(kept).toHaveLength(MAX_SAVED_PLANNING_BOARD_SCOPES);
  expect(kept).toContain('scope-0');
  expect(kept).not.toContain('scope-3');
});

it('restores a newer board saved before chips with the previous same-scope chips', async () => {
  const auxiliary = { 'chips:{}': { fetchedAt: 1000, data: { chipsByPartKey: { a: [] } } } };
  await store.save({ ...snapshot('one'), auxiliary });
  store = createPlanningBoardSnapshotStore();
  await store.save(snapshot('intermediate'));
  await store.save(snapshot('two'));
  expect(await store.restore()).toMatchObject({ board: { snapshotId: 'two' }, auxiliary });
  await store.save(snapshot('three', 'site-a', 'cutting'));
  expect((await store.restore())?.auxiliary).toEqual({});
});

const row = (itemId: string) => ({
  itemId, itemRevision: '1', sourceRowId: itemId, fseiban: 'S', fhincd: 'F', productNo: 'P', processOrder: '1',
  fhinmei: null, isCompleted: false, progress: { completed: 0, total: 1 }
} as BoardSnapshot['board']['items'][number]);
const reopen = () => createPlanningBoardSnapshotStore().restore();

it('shares startup rows with a later page and distinguishes missing keys and array order', async () => {
  const input = snapshot('startup');
  input.board.items = [{ ...row('startup'), completedOpNos: [1, 2] }];
  await store.save(input);
  const restored = (await reopen())!.board.items[0]!;
  const page = structuredClone(input.board);
  expect(internPlanningBoard(page).items[0]).toBe(restored);
  for (const patch of [{ ops: undefined }, { completedOpNos: [2, 1] }]) {
    const incoming = { ...page.items[0]!, ...patch };
    const result = internPlanningBoard({ ...page, items: [incoming] }).items[0];
    expect(result).not.toBe(restored);
    expect(result).toStrictEqual(incoming);
  }
});

const scope = JSON.stringify(snapshot('base').scope);
const active = () => true;
const seed = async () => {
  await store.prepare(scope);
  return store.scopes.get(scope)?.board;
};
function server(size = 8, chunkCount = 4) {
  const chunks = Array.from({ length: chunkCount }, (_, index) => ({
    index, version: '1', items: Array.from({ length: size / chunkCount }, (_, j) =>
      ({ ...row(String(index + j * chunkCount)), fseiban: 'S' + index }))
  }));
  const boardFields = ({ items: _items, snapshotId: _id, nextCursor: _cursor, ...rest }: BoardSnapshot['board']) => rest;
  const fields = boardFields(snapshot('base').board);
  const versions = new Map<string, string>();
  const request = vi.fn(async (known: Request): Promise<Changes> => {
    const fieldVersions = Object.fromEntries(Object.entries(fields).map(([key, value]) => {
      const encoded = JSON.stringify(value);
      if (!versions.has(encoded)) versions.set(encoded, String(versions.size));
      return [key, versions.get(encoded)!];
    }));
    return { category: fields.category, siteKey: fields.siteKey, complete: true, chunkCount, fieldVersions,
      fields: Object.fromEntries(Object.entries(fields).filter(([key]) => known.fieldVersions?.[key] !== fieldVersions[key])),
      chunks: structuredClone(chunks.filter(c => known.chunkVersions?.[c.index] !== c.version)) };
  });
  async function read(cache: PlanningBoardChanges, load?: typeof seed) {
    const board = await cache.read(scope, request, vi.fn(), active, load);
    cache.commit(board);
    return board;
  }
  return { chunks, fields, request, read };
}

const partKeys = (head: ReturnType<typeof db.current>) => [
  ...head.chunks.map(part => part.key), ...Object.values(head.fields),
  ...Object.values(head.auxiliary).map(part => part.key), ...(head.frozen ? [head.frozen] : [])
];

function expectNoOrphans() {
  const used = [...db.snapshots.values()].flatMap(partKeys);
  expect(new Set(db.parts.keys())).toEqual(new Set(used));
}

it('reads headers and just the requested latest scope online, then restores all three offline', async () => {
  const api = server();
  const base = { ...snapshot('base'), board: await api.read(new PlanningBoardChanges()) };
  const others = [snapshot('cut', 'site-a', 'cutting'), snapshot('all', 'site-a', 'all')];
  for (const other of others) await store.save(other);
  await store.save(snapshot('previous'));
  await store.save(base);
  const target = db.current();
  const orphan = target.chunks[0]!.key + '-orphan';
  db.parts.set(orphan, { name: 'unused', data: {} });
  store = createPlanningBoardSnapshotStore();
  db.beforeGet.mockClear();
  expect(await seed()).toEqual(base.board);
  expect([...store.scopes.keys()]).toEqual([scope]);
  expect(db.beforeGet.mock.calls).toEqual([
    ...[...db.snapshots.keys()].sort().reverse().map(key => ['snapshots', key]),
    ...partKeys(target).map(key => ['parts', key])
  ]);
  db.beforeGet.mockClear();
  await store.save({ ...base, fetchedAt: 2000 });
  expect(db.beforeGet).not.toHaveBeenCalled();
  expectNoOrphans();
  store = createPlanningBoardSnapshotStore();
  expect(await store.restore()).toMatchObject({ ...base, fetchedAt: 2000 });
  expect(store.scopes.size).toBe(3);
  for (const other of others) expect(store.scopes.get(JSON.stringify(other.scope))).toMatchObject(other);
});

it('keeps a fallback for an unchecked damaged scope across a save for another scope', async () => {
  await store.save(snapshot('good'));
  await store.save(snapshot('bad'));
  db.lost.add(db.current().chunks[0]!.key);
  store = createPlanningBoardSnapshotStore();
  db.beforeGet.mockClear();
  await store.save(snapshot('cut', 'site-a', 'cutting'));
  expect(db.beforeGet.mock.calls.every(([name]) => name === 'snapshots')).toBe(true);
  store = createPlanningBoardSnapshotStore();
  expect((await store.restore())?.board.snapshotId).toBe('cut');
  expect(store.scopes.get(scope)).toMatchObject(snapshot('good'));
});

it('never reuses unchecked parts even with identical versions', async () => {
  const input = { ...snapshot('base'), board: await server().read(new PlanningBoardChanges()) };
  await store.save(input);
  const old = new Set(partKeys(db.current()));
  db.lost.add(db.current().chunks[0]!.key);
  store = createPlanningBoardSnapshotStore();
  await store.save(input);
  expect(partKeys(db.current()).some(key => old.has(key))).toBe(false);
  expect(await reopen()).toMatchObject(input);
});

it.each([1024, 4096])('writes one changed chunk, field, auxiliary and header for %i rows', async size => {
  const api = server(size, 256), cache = new PlanningBoardChanges();
  const base = snapshot('first');
  api.fields.machineNames = { A: 'x'.repeat(76000) };
  const load = { data: { load: [] }, fetchedAt: 10 };
  await store.save({ ...base, board: await api.read(cache), auxiliary: { 'load:a': load, 'load:b': load } });
  const large = db.current().fields.machineNames;
  api.fields.boardVersion++;
  const changed = api.chunks[7]!;
  changed.items[0]!.itemRevision = changed.version = '2';
  db.beforePut.mockClear();
  db.transaction.mockClear();
  const next = { ...base, board: await api.read(cache), auxiliary: {
    'load:a': { ...load, fetchedAt: 11 }, 'load:b': { ...load, data: { load: [1] } }
  } };
  await store.save(next);
  expect(db.transaction).toHaveBeenCalledTimes(1);
  expect(db.beforePut.mock.calls).toEqual([['parts', db.current().chunks[7]!.key],
    ['parts', db.current().fields.boardVersion], ['parts', db.current().auxiliary['load:b']!.key], ['snapshots', db.currentKey()]]);
  expect(large).toBeDefined();
  expect(db.current().fields.machineNames).toBe(large);
  const written = db.beforePut.mock.calls.map(([name, key]) => name === 'parts' ? db.parts.get(key) : db.snapshots.get(key));
  expect(JSON.stringify(written)).not.toContain('x'.repeat(76000));
  expect(await reopen()).toMatchObject(next);
  expectNoOrphans();
});

it('reopens cumulative inserts, removals, order, optional fields and auxiliary replacements', async () => {
  const base = snapshot('get');
  base.board.items = [row('a'), row('b'), row('c')];
  base.board.machineNames = {};
  const load = { fetchedAt: 10, data: { load: [] } };
  base.auxiliary = { 'load:a': load, 'load:b': load };
  await store.save(base);
  const next = structuredClone(base);
  next.board.items[0]!.itemRevision = '2';
  await store.save(next);
  expect(await reopen()).toMatchObject(next);
  const final = { ...next, board: { ...next.board, items: [row('c'), next.board.items[0]!, row('d')] },
    auxiliary: { 'load:b': load, 'load:c': load }, fetchedAt: 3000 };
  delete final.board.machineNames;
  await store.save(final);
  const opened = await reopen();
  expect(opened?.board).toEqual(final.board);
  expect(opened?.auxiliary).toEqual(final.auxiliary);
  expectNoOrphans();
});

it('reuses unversioned GET fields only by identity', async () => {
  const base = snapshot('get');
  const machineNames = { a: 'one' };
  base.board.machineNames = machineNames;
  await store.save(base);
  db.beforePut.mockClear();
  await store.save({ ...base, board: { ...base.board, machineNames: { ...machineNames } } });
  expect(db.beforePut.mock.calls).toEqual([['parts', db.current().fields.machineNames], ['snapshots', db.currentKey()]]);
});

it('updates only header times for shared rows and auxiliary data after reopen', async () => {
  const base = snapshot('get');
  base.auxiliary = { 'load:a': { fetchedAt: 1, data: { load: [] } } };
  await store.save(base);
  store = createPlanningBoardSnapshotStore();
  const saved = (await store.restore())!;
  db.beforePut.mockClear();
  const next = { ...saved, fetchedAt: 2000, auxiliary: { 'load:a': { ...saved.auxiliary['load:a']!, fetchedAt: 2 } } };
  await store.save(next);
  expect(db.beforePut.mock.calls).toEqual([['snapshots', db.currentKey()]]);
  expect(await reopen()).toMatchObject(next);
});

it('keeps both latest scopes across full saves and offline switches', async () => {
  const cutting = snapshot('cut', 'site-a', 'cutting');
  await store.save(snapshot('old'));
  await store.save(snapshot('new'));
  await store.save(cutting);
  await store.save({ ...cutting, fetchedAt: 4000 });
  store = createPlanningBoardSnapshotStore();
  await store.restore();
  db.beforePut.mockClear();
  await store.selectScope(scope);
  expect(await reopen()).toMatchObject(snapshot('new'));
  await store.selectScope(JSON.stringify(cutting.scope));
  expect(await reopen()).toMatchObject({ ...cutting, fetchedAt: 4000 });
  expect(db.beforePut.mock.calls.map(([name]) => name)).toEqual(['snapshots', 'snapshots']);
  expectNoOrphans();
});

it('rolls back all records when a scope switch fails', async () => {
  await store.save(snapshot('one'));
  await store.save(snapshot('two'));
  const before = structuredClone([db.snapshots, db.parts]);
  db.beforePut.mockImplementation(name => { if (name === 'snapshots') throw new Error('quota'); });
  await store.save(snapshot('cut', 'site-a', 'cutting'));
  expect([db.snapshots, db.parts]).toEqual(before);
  expect(await reopen()).toMatchObject(snapshot('two'));
  expect(reportKioskException).toHaveBeenCalledOnce();
});

it('saves scroll without rewriting chunks, frozen projection or auxiliary', async () => {
  const frozen = { ...snapshot('two'), hasUnconfirmedWrites: true,
    frozenDisplay: { items: [row('pending')], order: ['S'], uncheckedFseibans: [] } };
  await store.save(frozen);
  db.beforePut.mockClear();
  const display = { ...db.current().display, scroll: { gantt: [10, 20] as [number, number] } };
  await store.saveDisplay(display);
  expect(db.beforePut.mock.calls).toEqual([['parts', expect.stringMatching(/:display$/)]]);
  expect(await reopen()).toMatchObject({ ...frozen, display });
});

it('trims unreferenced parts and protects two generations within eight scopes', async () => {
  for (let i = 0; i <= MAX_SAVED_PLANNING_BOARD_SCOPES; i++) {
    const item = snapshot(String(i));
    item.scope.fseibans = [String(i)];
    await store.save(item);
    await store.save({ ...item, fetchedAt: 1001 + i });
    expectNoOrphans();
  }
  expect(db.snapshots.size).toBe(MAX_SAVED_PLANNING_BOARD_SCOPES + 1);
  expect(store.scopes.size).toBe(MAX_SAVED_PLANNING_BOARD_SCOPES);
  expect(db.parts.size).toBe(MAX_SAVED_PLANNING_BOARD_SCOPES * partKeys(db.current()).length);
});

it.each(['header', 'chunk', 'field', 'auxiliary'])('recovers and replaces a damaged %s', async kind => {
  const api = server();
  const cache = new PlanningBoardChanges();
  const first = { ...snapshot('one'), board: await api.read(cache),
    auxiliary: { 'load:a': { fetchedAt: 1, data: { load: [] } } } };
  await store.save(first);
  api.fields.machineNames = { A: 'changed' };
  api.chunks[0]!.version = '2';
  api.chunks[0]!.items[0]!.itemRevision = '2';
  const next = { ...first, board: await api.read(cache), auxiliary: { 'load:a': { fetchedAt: 2, data: { load: [2] } } } };
  for (const damage of ['corrupt', 'missing', 'truncated']) {
    await store.save(next);
    const head = db.current();
    const ref = kind === 'header' ? db.currentKey() : kind === 'chunk' ? head.chunks[0]!.key :
      kind === 'field' ? head.fields.machineNames! : head.auxiliary['load:a']!.key;
    if (damage === 'truncated') db.lost.add(ref);
    else if (damage === 'missing') (kind === 'header' ? db.snapshots : db.parts).delete(ref);
    else if (kind === 'header') head.chunkCount++;
    else Object.assign(db.parts.get(ref)!, kind === 'chunk' ? { version: 'other' } : { data: null });
    store = createPlanningBoardSnapshotStore();
    expect(await store.restore()).toMatchObject(first);
    await store.save(next);
    expect(await reopen()).toMatchObject(next);
    expect(db.snapshots.has(ref) || db.parts.has(ref)).toBe(false);
    expectNoOrphans();
    await store.save(first);
  }
});

it('inherits missing chips on read only from the preceding matching scope', async () => {
  const auxiliary = { 'chips:{}': { fetchedAt: 1, data: { chipsByPartKey: { a: [] } } } };
  await store.save({ ...snapshot('one'), auxiliary });
  await store.save(snapshot('two'));
  db.current().auxiliary = {};
  expect(await reopen()).toMatchObject({ board: { snapshotId: 'two' }, auxiliary });
  await store.save(snapshot('different', 'site-a', 'cutting'));
  expect((await reopen())?.auxiliary).toEqual({});
});

it('keeps the good generation when the last header is corrupt at remount', async () => {
  await store.save(snapshot('one'));
  await store.save(snapshot('two'));
  db.current().board.nextCursor = 'invalid';
  await createPlanningBoardSnapshotStore().save(snapshot('three'));
  db.lost.add(db.currentKey());
  expect(await reopen()).toMatchObject(snapshot('one'));
});

it('keeps the last commit readable while persistence is pending', async () => {
  await store.save(snapshot('one'));
  const wait = Promise.withResolvers<boolean>();
  vi.stubGlobal('navigator', { storage: { persist: () => wait.promise } });
  const pending = createPlanningBoardSnapshotStore().save(snapshot('two'));
  expect(await reopen()).toMatchObject(snapshot('one'));
  wait.resolve(true);
  await pending;
  expect(await reopen()).toMatchObject(snapshot('two'));
});

it('round trips a fixed sequence of random edits, saves and restarts', async () => {
  let state = 471;
  const random = (n: number) => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) % n);
  const api = server(64, 8);
  let cache = new PlanningBoardChanges();
  for (let step = 0; step < 50; step++) {
    const chunk = api.chunks[random(8)]!;
    chunk.version = 'v' + step;
    const action = random(3);
    if (!chunk.items.length || action === 0) chunk.items.push({ ...row('new-' + step), fseiban: 'S' + chunk.index });
    else if (action === 1) chunk.items.splice(random(chunk.items.length), 1);
    else Object.assign(chunk.items[random(chunk.items.length)]!, { alternateRank: random(20), itemRevision: chunk.version });
    api.fields.boardVersion++;
    api.fields.registeredFseibans = ['S' + random(8)];
    const input = snapshot('random');
    input.board = await api.read(cache, seed);
    input.display.largeScreen = Boolean(random(2));
    input.display.scroll = { gantt: [step, random(300)] };
    input.auxiliary['load:' + random(3)] = { data: { load: [random(100)] }, fetchedAt: step };
    await store.save(input);
    if (random(3) || step === 49) {
      cache = new PlanningBoardChanges();
      store = createPlanningBoardSnapshotStore();
      const saved = await store.restore();
      expect(saved?.board).toEqual(input.board);
      expect(saved?.display).toEqual(input.display);
      expect(saved?.auxiliary).toEqual(input.auxiliary);
      expectNoOrphans();
    }
  }
});

it('seeds the first read with saved field and chunk versions and receives only the edited chunk', async () => {
  const api = server();
  const before = await api.read(new PlanningBoardChanges());
  await store.save({ ...snapshot('base'), board: before });
  store = createPlanningBoardSnapshotStore();
  const cache = new PlanningBoardChanges();
  const changed = api.chunks[2]!;
  changed.version = '2';
  changed.items[0]!.itemRevision = '2';
  api.fields.machineNames = { A: 'updated' };
  api.request.mockClear();
  const next = await api.read(cache, seed);
  const restored = store.scopes.get(scope)!.board;
  expect(api.request).toHaveBeenCalledOnce();
  expect(api.request.mock.calls[0]![0]).toMatchObject({
    chunkVersions: ['1', '1', '1', '1'], fieldVersions: boardVersions(before)!.fieldVersions
  });
  await expect(api.request.mock.results[0]!.value).resolves.toMatchObject({ chunks: [changed] });
  expect(boardVersions(next)!.chunks[0]).toBe(boardVersions(restored)!.chunks[0]);
  expect(next.items[0]).toBe(restored.items[0]);
  const full = await api.read(new PlanningBoardChanges());
  expect(next).toEqual({ ...full, snapshotId: next.snapshotId });
  await store.save({ ...snapshot('base'), board: next });
  expect((await reopen())?.board).toEqual(next);
});

it.each(['missing', 'damaged', 'device', 'site', 'GET'])('sends no versions for a %s mismatch or unusable seed', async reason => {
  const api = server();
  if (reason !== 'missing') {
    const input = snapshot('base');
    if (reason !== 'GET') input.board = await api.read(new PlanningBoardChanges());
    await store.save(input);
    if (reason === 'damaged') db.parts.delete(db.current().chunks[0]!.key);
    if (reason === 'device') vi.mocked(getResolvedClientKey).mockReturnValue('other');
    if (reason === 'site') await store.confirmSite('site-b');
  }
  api.request.mockClear();
  store = createPlanningBoardSnapshotStore();
  await api.read(new PlanningBoardChanges(), seed);
  expect(api.request.mock.calls[0]![0]).toEqual({ maxItems: 3840 });
});

it('shares startup between overlapping reads and never installs the stale seed', async () => {
  const api = server();
  await store.save({ ...snapshot('base'), board: await api.read(new PlanningBoardChanges()) });
  store = createPlanningBoardSnapshotStore();
  const cache = new PlanningBoardChanges();
  api.request.mockClear();
  const slow = api.read(cache, seed);
  const latest = api.read(cache, seed);
  await expect(slow).rejects.toBeInstanceOf(StaleBoardRead);
  await latest;
  expect(api.request).toHaveBeenCalledOnce();
  expect(api.request.mock.calls[0]![0].chunkVersions).toEqual(['1', '1', '1', '1']);
  api.chunks[0]!.version = 'newer';
  await api.read(cache, seed);
  await api.read(cache, seed);
  expect(api.request.mock.calls.at(-1)![0].chunkVersions![0]).toBe('newer');
});
