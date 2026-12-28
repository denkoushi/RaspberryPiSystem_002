import { replaceEqualDeep } from '@tanstack/react-query';
import { deleteDB, openDB } from 'idb';

import { getResolvedClientKey } from '../../../../api/client';
import { reportKioskException } from '../../errorTelemetry';
import { DEFAULT_PLANNING_BOARD_SCOPE } from '../types';
import { internPlanningBoard } from '../usePlanningBoardQueryData';

import { difference, restore as restoreBoard } from './planningBoardDifference';
import SnapshotWorker from './planningBoardSnapshot.worker?worker&inline';
import { checkStoredSnapshot, isChipKey, DB_NAME, matches, optionalTime, valid, validDisplay } from './planningBoardSnapshotValidation';
import { readStored } from './planningBoardStoredRead';

import type { KioskGrindingPlanningBoardQuery } from '../../../../api/client';
import type { PlanningBoardGanttMode } from '../gantt/usePersistedPlanningBoardGanttMode';
import type { PlanningBoardGanttScale } from '../gantt/usePersistedPlanningBoardGanttScale';
import type { PlanningBoardAllocation } from '../types';
import type { Delta } from './planningBoardDifference';
import type { AlternateRows, GrindingPlanningBoardResponse } from '@raspi-system/shared-types';
import type { DBSchema, IDBPDatabase } from 'idb';

export const MAX_SAVED_PLANNING_BOARD_SCOPES = 8;
export function normalizeScope(query: KioskGrindingPlanningBoardQuery) {
  return {
    plant: query.plant ?? DEFAULT_PLANNING_BOARD_SCOPE.plant,
    scheduleSource: query.scheduleSource ?? DEFAULT_PLANNING_BOARD_SCOPE.scheduleSource,
    category: query.category,
    completionFilter: query.completionFilter ?? DEFAULT_PLANNING_BOARD_SCOPE.completionFilter,
    dueSource: query.dueSource ?? DEFAULT_PLANNING_BOARD_SCOPE.dueSource,
    includePieces: query.includePieces ?? DEFAULT_PLANNING_BOARD_SCOPE.includePieces,
    view: query.view,
    fseibans: [...new Set(query.fseibans)].sort()
  };
}
export type BoardPreferences = {
  ganttEnabled: boolean; view: GrindingPlanningBoardResponse['view']; allocation: PlanningBoardAllocation;
  scale: PlanningBoardGanttScale; mode: PlanningBoardGanttMode; arrivalFilterEnabled: boolean;
  colorBySeiban: boolean; largeScreen: boolean; singleResourceCd: string | null; focusedFseiban: string | null;
  renderNowMs: number;
};
export type BoardProjection = { items: GrindingPlanningBoardResponse['items']; order: string[]; uncheckedFseibans: string[]; alternatePartKeys?: string[]; alternateRows?: AlternateRows };
export type BoardAuxiliary = Record<string, { data: unknown; fetchedAt: number | null }>;
export type Display = BoardPreferences & { displayedAt: number | null; scroll: Record<string, [number, number]> };
type BoardData = {
  board: GrindingPlanningBoardResponse; scope: ReturnType<typeof normalizeScope>; fetchedAt: number | null;
};
export type BoardSnapshot = BoardData & {
  complete: true; display: Display; auxiliary: BoardAuxiliary; frozenDisplay?: BoardProjection; hasUnconfirmedWrites: boolean;
};
type PartialBoard = BoardData & { complete: false; cursor: number; pageSize: number; count: number };
export type Partition = { schemaVersion: 1; origin: string; devicePartition: string };
export type Identity = Partition & { siteKey: string };
type Complete = Identity & BoardSnapshot;
type SnapshotDelta = Pick<BoardSnapshot, 'fetchedAt' | 'display' | 'hasUnconfirmedWrites' | 'frozenDisplay'> & {
  board: Delta; auxiliary: Record<string, { data?: unknown; fetchedAt: number | null }>; removed: string[]; count: number;
};
type Pointer = Identity & { current?: string; previous?: string; display?: Display };
export type Stored = (Identity & (BoardSnapshot | PartialBoard)) |
  // Legacy readers skip incomplete records and evict undated values first.
  { delta: SnapshotDelta; complete?: never; fetchedAt?: never };
export interface SnapshotDB extends DBSchema {
  snapshots: { key: string; value: Stored };
  lastDisplayed: { key: string; value: Pointer };
}

async function readDelta(db: IDBPDatabase<SnapshotDB>, ref: string) {
  const { value, lost } = await readStored(db.transaction('snapshots'), ref + ':delta');
  if (!lost && value === undefined) return;
  return value && typeof value === 'object' && 'delta' in value ? value.delta ?? null : null;
}

function overlay(base: Complete, ref: string, d: SnapshotDelta | null | undefined): Complete | undefined {
  if (d === undefined) return base;
  if (!d) return;
  try {
    const { fields, unset, changed, removed, order } = d.board;
    if (d.board.key !== ref || !Array.isArray(d.removed) || !d.auxiliary || Array.isArray(d.auxiliary) ||
      typeof d.auxiliary !== 'object' || (fields !== undefined && (!fields || typeof fields !== 'object' || Array.isArray(fields) || 'items' in fields)) ||
      (changed !== undefined && !Array.isArray(changed)) ||
      [removed, unset, order].some(v => v !== undefined && (!Array.isArray(v) || !v.every(id => typeof id === 'string')))) return;
    const board = restoreBoard(base.board, d.board);
    const auxiliary = { ...base.auxiliary };
    for (const [name, entry] of Object.entries(d.auxiliary)) {
      auxiliary[name] = { data: 'data' in entry ? entry.data : base.auxiliary[name].data, fetchedAt: entry.fetchedAt };
    }
    for (const name of d.removed) {
      if (typeof name !== 'string' || !Object.hasOwn(base.auxiliary, name)) return;
      delete auxiliary[name];
    }
    const result = { ...base, board, auxiliary, fetchedAt: d.fetchedAt, display: d.display, hasUnconfirmedWrites: d.hasUnconfirmedWrites };
    if ('frozenDisplay' in d) result.frozenDisplay = d.frozenDisplay;
    else delete result.frozenDisplay;
    if (valid(result, base) && board.items.length === d.count && new Set(board.items.map(row => row.itemId)).size === d.count) return result;
  } catch { /* Ignore a malformed delta. */ }
}

const failed = () => reportKioskException('window_error', new Error('Planning board snapshot save failed'));
export async function partition(key: ReturnType<typeof getResolvedClientKey>): Promise<Partition | undefined> {
  if (!key?.trim() || !globalThis.crypto?.subtle) return;
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const devicePartition = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  return { schemaVersion: 1, origin: location.origin, devicePartition };
}

// Allocate before digest/open/persist. IndexedDB serializes overlapping readwrite
// transactions in creation order, so reject delayed older starts across remounts.
let sequence = 0;
const started = new Map<string, number>();
function begin(id: string, generation: number) {
  if ((started.get(id) ?? 0) >= generation) return false;
  started.set(id, generation);
  return true;
}
// A save reads stored snapshots before its transaction, so hold later starts until it ends.
const writes = new Map<string, Promise<void>>();

// After one failure this page checks on the main thread: another 15-second wait would hold every queued save.
let workerFailed = false;
async function checkCurrent(db: IDBPDatabase<SnapshotDB>, ref: string, identity: Identity, scopeKey?: string) {
  if (typeof Worker !== 'undefined' && !workerFailed) {
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      worker = new SnapshotWorker();
      const active = worker;
      const result = await new Promise<boolean | BoardAuxiliary | undefined>(resolve => {
        const fallback = () => resolve(undefined);
        active.onerror = active.onmessageerror = fallback;
        active.onmessage = event => resolve(typeof event.data === 'boolean' || (event.data && typeof event.data === 'object') ? event.data : undefined);
        timer = setTimeout(fallback, 15000);
        active.postMessage({ ref, identity, scopeKey });
      });
      // false is a completed check of a damaged or missing snapshot.
      if (result !== undefined) return result;
    } catch { /* Worker unavailable. Repeat the read on this connection. */ }
    finally {
      clearTimeout(timer);
      worker?.terminate();
    }
    workerFailed = true;
    reportKioskException('window_error', new Error('Planning board snapshot worker unavailable'));
  }
  return checkStoredSnapshot(db, ref, identity, scopeKey);
}

let snapshotGeneration = 0;
let dbPromise: Promise<IDBPDatabase<SnapshotDB>> | undefined;
const pendingDisplaySaves = new Set<Promise<void>>();

function openSnapshotDb(): Promise<IDBPDatabase<SnapshotDB>> {
  if (!dbPromise) {
    const release = () => { if (dbPromise === opening) dbPromise = undefined; };
    const opening = openDB<SnapshotDB>(DB_NAME, 1, {
      upgrade(database) { database.createObjectStore('snapshots'); database.createObjectStore('lastDisplayed'); },
      blocking() {
        release();
        void opening.then(db => db.close());
      },
      terminated: release
    }).catch(error => { release(); throw error; });
    dbPromise = opening;
  }
  return dbPromise;
}

async function closeSnapshotDb() {
  const pending = dbPromise;
  dbPromise = undefined;
  (await pending?.catch(() => undefined))?.close();
}

export { closeSnapshotDb as resetPlanningBoardSnapshotDbForTests };

export async function clearPlanningBoardLocalSnapshots(): Promise<boolean> {
  // Invalidate pending saves from providers being unmounted during opt-out.
  snapshotGeneration++;
  try {
    await closeSnapshotDb();
    // One browser profile serves one kiosk, so delete the entire database.
    await deleteDB(DB_NAME);
    return true;
  } catch {
    return false;
  }
}

export function createPlanningBoardSnapshotStore() {
  const generation = snapshotGeneration;
  const key = getResolvedClientKey();
  let partitionPromise: ReturnType<typeof partition> | undefined;
  let persistence: Promise<void> | undefined;
  let currentRef: string | undefined;
  let verified: { ref: string; base: Complete; at: number } | undefined;
  const damagedDeltas = new Set<string>();
  const scopes = new Map<string, BoardSnapshot>();
  const scopeRefs = new Map<string, string>();
  async function requestPersistence() {
    try {
      if (!navigator.storage?.persist || await navigator.storage.persist()) return;
    } catch { /* Best-effort IndexedDB remains available. */ }
    reportKioskException('window_error', new Error('Planning board persistent storage denied'));
  }
  type Connection = NonNullable<Awaited<ReturnType<typeof connect>>>;
  async function connect() {
    const device = await (partitionPromise ??= partition(key));
    if (generation !== snapshotGeneration || !device || key !== getResolvedClientKey()) return;
    const db = await openSnapshotDb();
    if (generation !== snapshotGeneration || key !== getResolvedClientKey()) return;
    return { db, device, id: JSON.stringify([device.origin, device.devicePartition]) };
  }
  async function inOrder(id: string, order: number, write: () => Promise<void>) {
    if (!begin(id, order)) return;
    const run = (writes.get(id) ?? Promise.resolve()).then(async () => {
      if (generation === snapshotGeneration && key === getResolvedClientKey()) await write();
    });
    writes.set(id, run.catch(() => undefined));
    await run;
  }
  async function restore(): Promise<BoardSnapshot | undefined> {
    try {
      if (pendingDisplaySaves.size) await Promise.all([...pendingDisplaySaves]);
      const connection = await connect();
      if (!connection) return;
      const { db, device, id } = connection;
      const tx = db.transaction(['snapshots', 'lastDisplayed'], 'readonly');
      const pointer = await tx.objectStore('lastDisplayed').get(id);
      if (!pointer || !matches(pointer, device) || typeof pointer.siteKey !== 'string' || !pointer.siteKey) return;
      const prefix = id + ':' + JSON.stringify([1, pointer.siteKey]) + ':';
      const keys = (await tx.objectStore('snapshots').getAllKeys()).filter(ref => ref.startsWith(prefix) && !ref.endsWith(':delta'));
      const entries = await Promise.all(keys.map(async ref => {
        const [{ value }, delta] = await Promise.all([readStored(db.transaction('snapshots'), ref), readDelta(db, ref)]);
        return { ref, base: value, delta };
      }));
      if (key !== getResolvedClientKey()) return;
      verified = undefined;
      scopes.clear();
      scopeRefs.clear();
      let current: BoardSnapshot | undefined;
      let currentKey: string | undefined;
      let previous: BoardSnapshot | undefined;
      let previousKey: string | undefined;
      for (const { ref, base, delta } of entries) {
        if (!valid(base, pointer)) continue;
        internPlanningBoard(base.board);
        const restored = overlay(base, ref, delta);
        if (!restored) damagedDeltas.add(ref);
        const snapshot = restored ?? base;
        if (ref === pointer.current) {
          if (restored) verified = { ref, base, at: Date.now() };
          current = restored && pointer.display && validDisplay(pointer.display) ? { ...snapshot, display: pointer.display } : snapshot;
          currentKey = ref;
        } else if (ref === pointer.previous) {
          previous = snapshot;
          previousKey = ref;
        } else {
          const scopeKey = JSON.stringify(snapshot.scope);
          scopes.set(scopeKey, snapshot);
          scopeRefs.set(scopeKey, ref);
        }
      }
      if (previous && previousKey) {
        const scopeKey = JSON.stringify(previous.scope);
        scopes.set(scopeKey, previous);
        scopeRefs.set(scopeKey, previousKey);
      }
      if (current && currentKey) {
        const scopeKey = JSON.stringify(current.scope);
        if (previous && JSON.stringify(previous.scope) === scopeKey && !Object.keys(current.auxiliary).some(isChipKey)) {
          const chips = Object.entries(previous.auxiliary).filter(([key]) => isChipKey(key));
          current = { ...current, auxiliary: { ...current.auxiliary, ...Object.fromEntries(chips) } };
        }
        scopes.set(scopeKey, current);
        scopeRefs.set(scopeKey, currentKey);
      }
      return current ?? previous;
    } catch { failed(); }
  }
  // A server-confirmed change invalidates the old pointer even when a later page fails.
  async function confirmSite(siteKey: string) {
    const order = ++sequence;
    try {
      const connection = await connect();
      if (!connection || !siteKey) return;
      const { db, device, id } = connection;
      await inOrder(id, order, async () => {
        const tx = db.transaction(['snapshots', 'lastDisplayed'], 'readwrite');
        const pointers = tx.objectStore('lastDisplayed');
        const old = await pointers.get(id);
        if (old && matches(old, device) && old.siteKey !== siteKey) await pointers.put({ ...device, siteKey }, id);
        await tx.done;
      });
    } catch { failed(); }
  }
  async function save(input: BoardSnapshot | PartialBoard) {
    const order = ++sequence;
    try {
      const connection = await connect();
      if (!connection) return;
      await (persistence ??= requestPersistence());
      await inOrder(connection.id, order, () => write(connection, input));
    } catch { failed(); }
  }
  async function write({ db, device, id }: Connection, input: BoardSnapshot | PartialBoard) {
    const identity = { ...device, siteKey: input.board.siteKey };
    const checked = input.complete ? await db.get('lastDisplayed', id) : undefined;
    const checkedRef = checked?.current;
    const snapshot = { ...input, ...identity };
    if (!identity.siteKey || !optionalTime(input.fetchedAt) || (input.complete && !valid(snapshot, identity))) { failed(); return; }
    const base = verified && verified.ref === checkedRef && Math.abs(Date.now() - verified.at) < 3600000 ? verified.base : undefined;
    const missingChips = input.complete && !Object.keys(input.auxiliary).some(isChipKey);
    const prior = checkedRef && missingChips && !damagedDeltas.has(checkedRef) ? await readDelta(db, checkedRef) : undefined;
    const latest = base && checkedRef ? overlay(base, checkedRef, prior) : undefined;
    if (checkedRef && (prior === null || (base && !latest))) damagedDeltas.add(checkedRef);
    const delta = snapshot.complete && base && checkedRef && !damagedDeltas.has(checkedRef) && checked && matches(checked, device) && checked.siteKey === identity.siteKey &&
      base.siteKey === identity.siteKey && JSON.stringify(base.scope) === JSON.stringify(snapshot.scope)
      ? difference(base.board, snapshot.board, checkedRef) : undefined;
    const usable = !delta && typeof checkedRef === 'string' && await checkCurrent(db, checkedRef, identity, missingChips ? JSON.stringify(input.scope) : undefined);
    if (generation !== snapshotGeneration || key !== getResolvedClientKey()) return;
    if (input.complete) currentRef = undefined;
    const tx = db.transaction(['snapshots', 'lastDisplayed'], 'readwrite');
    let nextRef: string | undefined;
    try {
      const pointers = tx.objectStore('lastDisplayed');
      const snapshots = tx.objectStore('snapshots');
      const old = await pointers.get(id);
      const sameSite = old && matches(old, device) && old.siteKey === identity.siteKey;
      const pointer: Pointer = sameSite ? old : identity;
      const prefix = id + ':';
      const sitePrefix = prefix + JSON.stringify([1, identity.siteKey]) + ':';
      const scope = sitePrefix + JSON.stringify(input.scope) + ':';
      const partial = scope + 'partial';
      if (snapshot.complete && delta && base && pointer.current === delta.key && await snapshots.getKey(delta.key)) {
        if (missingChips && latest) {
          const chips = Object.entries(latest.auxiliary).filter(([name]) => isChipKey(name));
          snapshot.auxiliary = { ...Object.fromEntries(chips), ...snapshot.auxiliary };
        }
        const { auxiliary, fetchedAt, display, hasUnconfirmedWrites } = snapshot;
        const changed: SnapshotDelta['auxiliary'] = {};
        for (const [name, entry] of Object.entries(auxiliary)) {
          const old = base.auxiliary[name];
          if (!old || replaceEqualDeep(old.data, entry.data) !== old.data) changed[name] = entry;
          else if (old.fetchedAt !== entry.fetchedAt) changed[name] = { fetchedAt: entry.fetchedAt };
        }
        await snapshots.put({ delta: { board: delta, count: snapshot.board.items.length, fetchedAt, display, hasUnconfirmedWrites,
          ...('frozenDisplay' in snapshot && { frozenDisplay: snapshot.frozenDisplay }),
          auxiliary: changed, removed: Object.keys(base.auxiliary).filter(name => !Object.hasOwn(auxiliary, name)) } }, delta.key + ':delta');
        pointer.display = display;
        if (await snapshots.getKey(partial)) await snapshots.delete(partial);
        await pointers.put(pointer, id);
        await tx.done;
        currentRef = delta.key;
        remember(delta.key, snapshot);
        return;
      }
      if (input.complete) {
        // A pointer moved since the check refers to a snapshot stored just now.
        const previous = typeof pointer.current === 'string' && (usable || pointer.current !== checkedRef) ? pointer.current :
          typeof pointer.previous === 'string' && pointer.previous.startsWith(sitePrefix) ? pointer.previous : undefined;
        if (checkedRef && damagedDeltas.has(checkedRef) && pointer.current === checkedRef) await snapshots.delete(checkedRef + ':delta');
        const ref = scope + crypto.randomUUID();
        nextRef = ref;
        if (snapshot.complete && pointer.current === checkedRef && typeof usable === 'object') {
          const chips = checkedRef && !damagedDeltas.has(checkedRef) && prior && prior.board?.key === checkedRef
            ? Object.entries(prior.auxiliary ?? {}).filter(([name, entry]) => isChipKey(name) && entry && typeof entry === 'object')
            : [];
          const auxiliary = { ...usable, ...snapshot.auxiliary };
          if (chips.length && Array.isArray(prior?.removed)) {
            for (const name of prior.removed) if (typeof name === 'string' && isChipKey(name)) delete auxiliary[name];
          }
          for (const [name, entry] of chips) auxiliary[name] = { data: 'data' in entry ? entry.data : usable[name]?.data, fetchedAt: entry.fetchedAt };
          snapshot.auxiliary = valid({ ...snapshot, auxiliary }, identity) ? auxiliary : { ...usable, ...snapshot.auxiliary };
        }
        await snapshots.put(snapshot, ref);
        await pointers.put({ ...identity, current: ref, previous, display: input.display }, id);
        for (const other of await snapshots.getAllKeys()) {
          if (other.endsWith(':delta') || other === ref || other === previous || !other.startsWith(prefix)) continue;
          if (!other.startsWith(sitePrefix) || other.startsWith(scope) || (other === checkedRef && !usable) || (previous && other.startsWith(previous.slice(0, previous.lastIndexOf(':') + 1)) && !other.endsWith(':partial'))) {
            await snapshots.delete(other);
            await snapshots.delete(other + ':delta');
          }
        }
      } else {
        await snapshots.put(snapshot, partial);
        await pointers.put(pointer, id);
      }
      await tx.done;
      if (!sameSite) { scopes.clear(); scopeRefs.clear(); }
      if (nextRef && snapshot.complete) {
        currentRef = nextRef;
        verified = { ref: nextRef, base: snapshot, at: Date.now() };
        remember(nextRef, snapshot);
      }
    } catch (error) {
      try { tx.abort(); } catch { /* Already aborted. */ }
      await tx.done.catch(() => undefined);
      throw error;
    }
    if (input.complete) await trimScopes(db, id);
  }
  function remember(ref: string, snapshot: BoardSnapshot) {
    const scope = JSON.stringify(snapshot.scope);
    scopes.set(scope, snapshot);
    scopeRefs.set(scope, ref);
  }
  async function trimScopes(db: IDBPDatabase<SnapshotDB>, id: string) {
    const complete = (await db.getAllKeys('snapshots')).filter(ref => ref.startsWith(id + ':') && !ref.endsWith(':partial') && !ref.endsWith(':delta'));
    if (complete.length <= MAX_SAVED_PLANNING_BOARD_SCOPES) return;
    const ranked = await Promise.all(complete.map(async ref => {
      const { value } = await readStored(db.transaction('snapshots'), ref);
      const delta = value && await readDelta(db, ref);
      return { ref, fetchedAt: (delta?.board?.key === ref ? delta.fetchedAt : value?.fetchedAt) ?? -Infinity };
    }));
    ranked.sort((a, b) => a.fetchedAt - b.fetchedAt);
    const tx = db.transaction(['snapshots', 'lastDisplayed'], 'readwrite');
    const pointer = await tx.objectStore('lastDisplayed').get(id);
    const others = ranked.filter(({ ref }) => ref !== pointer?.current && ref !== pointer?.previous);
    for (const { ref } of others.slice(0, complete.length - MAX_SAVED_PLANNING_BOARD_SCOPES)) {
      await tx.objectStore('snapshots').delete(ref);
      await tx.objectStore('snapshots').delete(ref + ':delta');
      // An interrupted load of this scope would otherwise never be deleted.
      await tx.objectStore('snapshots').delete(ref.slice(0, ref.lastIndexOf(':') + 1) + 'partial');
    }
    await tx.done;
    const retained = new Set(await db.getAllKeys('snapshots'));
    for (const [scope, ref] of scopeRefs) {
      if (!retained.has(ref)) { scopes.delete(scope); scopeRefs.delete(scope); }
    }
  }
  function saveDisplay(display: Display) {
    const task = (async () => {
      try {
        const connection = await connect();
        if (!connection || !currentRef || !validDisplay(display) || key !== getResolvedClientKey()) return;
        const { db, device, id } = connection;
        const tx = db.transaction('lastDisplayed', 'readwrite');
        const pointers = tx.objectStore('lastDisplayed');
        const pointer = await pointers.get(id);
        if (pointer && matches(pointer, device) && pointer.current === currentRef) {
          await pointers.put({ ...pointer, display }, id);
        }
        await tx.done;
      } catch { failed(); }
    })();
    pendingDisplaySaves.add(task);
    void task.finally(() => { pendingDisplaySaves.delete(task); });
    return task;
  }
  async function selectScope(scopeKey: string) {
    const ref = scopeRefs.get(scopeKey);
    const selected = scopes.get(scopeKey);
    if (!ref || !selected) return;
    const order = ++sequence;
    try {
      const connection = await connect();
      if (!connection) return;
      const { db, device, id } = connection;
      await inOrder(id, order, async () => {
        const [{ value: target }, delta] = await Promise.all([readStored(db.transaction('snapshots'), ref), readDelta(db, ref)]);
        if (key !== getResolvedClientKey()) return;
        const tx = db.transaction(['snapshots', 'lastDisplayed'], 'readwrite');
        const pointers = tx.objectStore('lastDisplayed');
        const pointer = await pointers.get(id);
        const stored = await tx.objectStore('snapshots').getKey(ref);
        if (stored && pointer && matches(pointer, device) && pointer.siteKey === selected.board.siteKey && valid(target, pointer) && pointer.current !== ref) {
          const previous = typeof pointer.current === 'string' ? pointer.current : pointer.previous;
          await pointers.put({ ...pointer, current: ref, previous, display: selected.display }, id);
          await tx.done;
          internPlanningBoard(target.board);
          if (!overlay(target, ref, delta)) damagedDeltas.add(ref);
          verified = { ref, base: target, at: Date.now() };
          currentRef = ref;
        }
        await tx.done;
      });
    } catch { failed(); }
  }
  return { restore, save, saveDisplay, selectScope, confirmSite, scopes };
}
