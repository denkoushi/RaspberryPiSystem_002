import { deleteDB, openDB } from 'idb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { getResolvedClientKey } from '../../../../api/client';
import { reportKioskException } from '../../errorTelemetry';
import { internPlanningBoard } from '../usePlanningBoardQueryData';

import { clearPlanningBoardLocalSnapshots, createPlanningBoardSnapshotStore, MAX_SAVED_PLANNING_BOARD_SCOPES, normalizeScope } from './planningBoardSnapshotStore';
import { mockSnapshotDb } from './planningBoardSnapshotTestDb';

import type { BoardSnapshot } from './planningBoardSnapshotStore';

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
  await store.save(snapshot('two'));
  expect(openDB).toHaveBeenCalledOnce();
});
it('reuses one shared database connection across store instances', async () => {
  await store.save(snapshot('one'));
  const nextStore = createPlanningBoardSnapshotStore();
  expect((await nextStore.restore())?.board.snapshotId).toBe('one');
  expect(openDB).toHaveBeenCalledOnce();
});
it('keys the atomic pair by digest and normalized scope, excluding pagination and the client key', async () => {
  const input = snapshot('one');
  expect(normalizeScope({ ...input.scope, pageSize: 2, cursor: 3, fseibans: ['b', 'a', 'b'] }))
    .toEqual({ ...input.scope, scheduleSource: 'both', completionFilter: 'all', dueSource: 'excel', fseibans: ['a', 'b'] });
  await store.save(input);
  expect(openDB).toHaveBeenCalledWith('kiosk-planning-board-offline', 1, expect.anything());
  expect(db.transaction).toHaveBeenCalledWith(['snapshots', 'lastDisplayed'], 'readwrite');
  expect(db.digest).toHaveBeenCalledWith('SHA-256', expect.anything());
  expect(db.current().devicePartition).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify([[...db.snapshots], [...db.lastDisplayed]])).not.toContain(key);
  expect(await store.restore()).toMatchObject(input);
});
it('preserves the complete generation through partial fetches and promotes only a completed response', async () => {
  await store.save(snapshot('one'));
  const { board, scope, fetchedAt } = snapshot('two');
  await store.save({ board: { ...board, nextCursor: '160' }, scope, fetchedAt, complete: false, cursor: 0, pageSize: 160, count: 160 });
  expect([...db.snapshots.values()]).toContainEqual(expect.objectContaining({ complete: false, count: 160 }));
  expect((await store.restore())?.board.snapshotId).toBe('one');
  await store.save(snapshot('two'));
  expect([...db.snapshots.keys()].some(ref => ref.endsWith(':partial'))).toBe(false);
  expect((await store.restore())?.board.snapshotId).toBe('two');
});
it.each(['schemaVersion', 'origin', 'devicePartition', 'siteKey', 'fetchedAt', 'board'] as const)('falls back inside the partition on corrupt %s', async field => {
  await store.save(snapshot('one'));
  await createPlanningBoardSnapshotStore().save(snapshot('two'));
  Object.assign(db.current(), { [field]: 'invalid' });
  expect((await store.restore())?.board.snapshotId).toBe('one');
});
it('rejects mismatched pointers, switched devices and old sites even on corruption', async () => {
  await store.save(snapshot('one'));
  vi.mocked(getResolvedClientKey).mockReturnValue('new-key');
  expect(await createPlanningBoardSnapshotStore().restore()).toBeUndefined();
  vi.mocked(getResolvedClientKey).mockReturnValue(key);
  await store.confirmSite('site-b');
  expect(await store.restore()).toBeUndefined();
  await store.save(snapshot('two', 'site-b'));
  db.current().display.renderNowMs = NaN;
  expect(await store.restore()).toBeUndefined();
  Object.assign([...db.lastDisplayed.values()][0]!, { origin: 'other' });
  expect(await store.restore()).toBeUndefined();
});
it('keeps the current pair plus only the latest generation of other scopes', async () => {
  for (const category of ['grinding', 'cutting', 'all'] as const) {
    for (const id of ['a', 'b', 'c']) await createPlanningBoardSnapshotStore().save(snapshot(category + id, 'site-a', category));
  }
  expect([...db.snapshots.values()].map(v => v.board.snapshotId)).toEqual(['grindingc', 'cuttingc', 'allb', 'allc']);
});
it('retries opening and rolls back both writes when quota is exhausted without reporting data', async () => {
  vi.mocked(openDB).mockRejectedValueOnce(new Error(key));
  await store.save(snapshot('failed'));
  await store.save(snapshot('one'));
  db.beforePut.mockImplementation((name: string) => { if (name === 'lastDisplayed') throw new DOMException(key, 'QuotaExceededError'); });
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
  await store.save(snapshot('new'));
  expect((await store.restore())?.board.snapshotId).toBe('new');
  expect(persist).toHaveBeenCalledTimes(1);
  expect(reportKioskException).toHaveBeenCalledTimes(1);
  expect(reportKioskException).toHaveBeenCalledWith('window_error', new Error('Planning board persistent storage denied'));
  db.current().fetchedAt = NaN;
  expect((await store.restore())?.board.snapshotId).toBe('good');
});
it('updates only the display pointer and keeps the previous generation independent', async () => {
  await createPlanningBoardSnapshotStore().save(snapshot('old'));
  await store.save(snapshot('new'));
  const keys = [...db.snapshots.keys()];
  db.beforePut.mockClear();
  const display = { ...db.current().display, largeScreen: true, scroll: { gantt: [320, 50] as [number, number] } };
  await store.saveDisplay(display);
  expect(db.transaction).toHaveBeenLastCalledWith('lastDisplayed', 'readwrite');
  expect(db.beforePut.mock.calls).toEqual([['lastDisplayed']]);
  expect([...db.snapshots.keys()]).toEqual(keys);
  expect(db.current().display.scroll).toEqual({});
  expect((await store.restore())?.display).toEqual(display);
  db.current().display.displayedAt = Infinity;
  expect(await store.restore()).toMatchObject(snapshot('old'));
});
it('updates lastDisplayed when switching to another saved scope offline', async () => {
  const cutting = snapshot('cut-1', 'site-a', 'cutting');
  const grinding = snapshot('grind-1', 'site-a', 'grinding');
  await store.save(cutting);
  await store.save(grinding);
  expect((await store.restore())?.board.snapshotId).toBe('grind-1');
  await store.selectScope(JSON.stringify(cutting.scope));
  expect((await createPlanningBoardSnapshotStore().restore())?.board.snapshotId).toBe('cut-1');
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
it('removes the unfinished load of a scope together with its evicted snapshot', async () => {
  const scoped = (i: number): BoardSnapshot => ({ ...snapshot(`scope-${i}`), fetchedAt: 1000 + i,
    scope: normalizeScope({ category: 'grinding', view: 'resource', includePieces: true, fseibans: [`S-${i}`] }) });
  const { board, scope, fetchedAt } = scoped(0);
  await store.save(scoped(0));
  await store.save({ board: { ...board, nextCursor: '160' }, scope, fetchedAt, complete: false, cursor: 0, pageSize: 160, count: 160 });
  for (let i = 1; i <= MAX_SAVED_PLANNING_BOARD_SCOPES; i += 1) await store.save(scoped(i));
  expect([...db.snapshots.values()].map(v => v.board.snapshotId)).not.toContain('scope-0');
});
it('restores the previous generation and keeps saving after a power cut damaged the current one', async () => {
  await store.save(snapshot('one'));
  await createPlanningBoardSnapshotStore().save(snapshot('two'));
  db.lost.add([...db.lastDisplayed.values()][0]!.current);
  store = createPlanningBoardSnapshotStore();
  expect((await store.restore())?.board.snapshotId).toBe('one');
  await store.save(snapshot('three'));
  expect([...db.snapshots.values()].map(v => v.board.snapshotId)).toEqual(['one', 'three']);
  expect((await createPlanningBoardSnapshotStore().restore())?.board.snapshotId).toBe('three');
  expect(reportKioskException).not.toHaveBeenCalledWith('window_error', new Error('Planning board snapshot save failed'));
});
it('stores a completed board while a later page or scope change starts during its check', async () => {
  const cutting = snapshot('cut-1', 'site-a', 'cutting');
  await store.save(cutting);
  await store.save(snapshot('one'));
  const { board, scope, fetchedAt } = snapshot('three');
  const partial = { board: { ...board, nextCursor: '160' }, scope, fetchedAt, complete: false as const, cursor: 0, pageSize: 160, count: 160 };
  await Promise.all([store.save(snapshot('two')), store.save(partial)]);
  expect((await createPlanningBoardSnapshotStore().restore())?.board.snapshotId).toBe('two');
  expect([...db.snapshots.values()]).toContainEqual(expect.objectContaining({ complete: false, count: 160 }));
  await store.restore();
  await Promise.all([store.save(snapshot('three')), store.selectScope(JSON.stringify(cutting.scope))]);
  expect([...db.snapshots.values()].map(v => v.board?.snapshotId)).toContain('three');
  expect((await createPlanningBoardSnapshotStore().restore())?.board.snapshotId).toBe('cut-1');
  expect(reportKioskException).not.toHaveBeenCalledWith('window_error', new Error('Planning board snapshot save failed'));
});
it('removes a damaged snapshot when the next save is for another scope', async () => {
  const other = { ...snapshot('two'), scope: normalizeScope({ category: 'grinding', view: 'resource', includePieces: true, fseibans: ['S-1'] }) };
  await store.save(snapshot('one'));
  await store.save(other);
  db.lost.add([...db.lastDisplayed.values()][0]!.current);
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
const pointer = () => [...db.lastDisplayed.values()][0]!;
const reopen = () => createPlanningBoardSnapshotStore().restore();

const deltaKey = () => pointer().current + ':delta';
const currentDelta = () => Reflect.get(db.snapshots.get(deltaKey())!, 'delta');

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

it('writes only a delta and lastDisplayed for one edit and restores cumulative row and auxiliary changes', async () => {
  const base = snapshot('one');
  base.board.items = [row('a'), row('b'), row('c')];
  base.board.machineNames = {};
  const load = { fetchedAt: 10, data: { load: [] } };
  base.auxiliary = { 'load:a': load, 'load:b': load };
  await store.save(base);
  const next = structuredClone(base);
  next.board.items[0].itemRevision = '2';
  db.beforePut.mockClear();
  await store.save(next);
  expect(db.beforePut.mock.calls).toEqual([['snapshots'], ['lastDisplayed']]);
  expect(await reopen()).toEqual({ ...db.current(), ...next });
  next.board.items = [row('c'), next.board.items[0], row('d')];
  delete next.board.machineNames;
  next.auxiliary = { 'load:b': load, 'load:c': load };
  next.display.largeScreen = true;
  next.fetchedAt = 3000;
  await store.save(next);
  expect(db.beforePut.mock.calls).toEqual([['snapshots'], ['lastDisplayed'], ['snapshots'], ['lastDisplayed']]);
  expect(db.snapshots.get(deltaKey())).toMatchObject({ delta: { auxiliary: { 'load:c': load }, removed: ['load:a'] } });
  expect(Object.keys(currentDelta().auxiliary)).toEqual(['load:c']);
  expect(await reopen()).toEqual({ ...db.current(), ...next });
  expect(db.current()).toMatchObject(base);
  expect(pointer()).not.toHaveProperty('delta');
  expect(db.snapshots.get(deltaKey())).not.toHaveProperty('complete');
});

it('refreshes only fetchedAt after verifying the base on reopen', async () => {
  const base = snapshot('one');
  await store.save(base);
  store = createPlanningBoardSnapshotStore();
  await store.restore();
  db.beforePut.mockClear();
  await store.save({ ...structuredClone(base), fetchedAt: 2000 });
  expect(db.beforePut.mock.calls).toEqual([['snapshots'], ['lastDisplayed']]);
  expect(await reopen()).toEqual({ ...db.current(), fetchedAt: 2000 });
});

it('replaces the delta at 500 changes and after a damaged base is detected', async () => {
  await store.save(snapshot('one'));
  await store.save(snapshot('two'));
  const large = snapshot('large');
  large.board.items = Array.from({ length: 500 }, (_, i) => row(String(i)));
  await store.save(large);
  expect(db.current()).toMatchObject(large);
  expect(db.snapshots.has(deltaKey())).toBe(false);
  await store.save({ ...large, fetchedAt: 3000 });
  expect(db.snapshots.has(deltaKey())).toBe(true);
  db.current().fetchedAt = NaN;
  expect(await store.restore()).toMatchObject(snapshot('two'));
  await store.save(snapshot('new'));
  expect(db.current()).toMatchObject(snapshot('new'));
  expect(pointer()).not.toHaveProperty('delta');
});

it('keeps both latest scopes across full saves and offline switches', async () => {
  const cutting = snapshot('cut', 'site-a', 'cutting');
  await store.save(snapshot('old'));
  await store.save(snapshot('new'));
  const first = pointer().current;
  await store.save(cutting);
  expect(pointer().previous).toBe(first);
  expect(pointer()).not.toHaveProperty('delta');
  expect(db.current()).toMatchObject(cutting);
  await store.save({ ...cutting, fetchedAt: 4000 });
  store = createPlanningBoardSnapshotStore();
  await store.restore();
  db.beforePut.mockClear();
  await store.selectScope(JSON.stringify(snapshot('new').scope));
  expect(await reopen()).toMatchObject(snapshot('new'));
  await store.selectScope(JSON.stringify(cutting.scope));
  expect(await reopen()).toMatchObject({ ...cutting, fetchedAt: 4000 });
  expect(db.beforePut.mock.calls).toEqual([['lastDisplayed'], ['lastDisplayed']]);
});

it('ignores damaged and mismatched deltas', async () => {
  await store.save(snapshot('one'));
  await store.save(snapshot('two'));
  const delta = currentDelta();
  delta.board.order = ['missing'];
  expect(await reopen()).toMatchObject(snapshot('one'));
  delete delta.board.order;
  delta.board.key = 'other';
  expect(await reopen()).toMatchObject(snapshot('one'));
});

it('rolls back the base and delta when switching fails', async () => {
  await store.save(snapshot('one'));
  await store.save(snapshot('two'));
  const before = structuredClone(pointer());
  db.beforePut.mockImplementation(name => { if (name === 'lastDisplayed') throw new Error('quota'); });
  await store.save(snapshot('cut', 'site-a', 'cutting'));
  expect(pointer()).toEqual(before);
  expect(db.snapshots.size).toBe(2);
  expect(db.current()).toMatchObject(snapshot('one'));
  expect(await reopen()).toMatchObject(snapshot('two'));
});

it.each(['lost', 'malformed'])('opens the base and replaces a %s delta on save', async damage => {
  await store.save(snapshot('one'));
  await store.save(snapshot('two'));
  const ref = deltaKey();
  if (damage === 'lost') db.lost.add(ref);
  else currentDelta().board.key = 'other';
  store = createPlanningBoardSnapshotStore();
  expect(await store.restore()).toMatchObject(snapshot('one'));
  await store.save(snapshot('three'));
  expect(db.current()).toMatchObject(snapshot('three'));
  expect(db.snapshots.has(ref)).toBe(false);
});

it('writes only the auxiliary timestamp for unchanged data', async () => {
  const withLoad = (fetchedAt: number) => ({ ...snapshot('one'), auxiliary: { 'load:a': { data: { load: [] }, fetchedAt } } });
  await store.save(withLoad(1));
  await store.save(withLoad(2));
  expect(currentDelta().auxiliary).toEqual({ 'load:a': { fetchedAt: 2 } });
  expect(await reopen()).toMatchObject(withLoad(2));
});

it('saves scroll without rewriting the delta', async () => {
  await store.save(snapshot('one'));
  await store.save(snapshot('two'));
  db.beforePut.mockClear();
  const display = { ...db.current().display, scroll: { gantt: [10, 20] as [number, number] } };
  await store.saveDisplay(display);
  expect(db.beforePut.mock.calls).toEqual([['lastDisplayed']]);
  expect(await reopen()).toMatchObject({ ...snapshot('two'), display });
});

it('trims bases and their deltas together without counting deltas as scopes', async () => {
  for (let i = 0; i <= MAX_SAVED_PLANNING_BOARD_SCOPES; i++) {
    const item = snapshot(String(i));
    item.scope.fseibans = [String(i)];
    await store.save(item);
    await store.save({ ...item, fetchedAt: 1001 + i });
  }
  expect(db.snapshots.size).toBe(MAX_SAVED_PLANNING_BOARD_SCOPES * 2);
  for (const ref of db.snapshots.keys()) {
    if (ref.endsWith(':delta')) expect(db.snapshots.has(ref.slice(0, -6))).toBe(true);
  }
});

it('rechecks and replaces the base after an hour despite intervening edits', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(0);
  await store.save(snapshot('one'));
  const ref = pointer().current;
  now.mockReturnValue(3500000);
  await store.save(snapshot('two'));
  expect(pointer().current).toBe(ref);
  db.lost.add(ref);
  now.mockReturnValue(3600001);
  await store.save(snapshot('three'));
  expect(db.current()).toMatchObject(snapshot('three'));
  expect(db.snapshots.has(ref)).toBe(false);
  expect(db.snapshots.has(ref + ':delta')).toBe(false);
});
