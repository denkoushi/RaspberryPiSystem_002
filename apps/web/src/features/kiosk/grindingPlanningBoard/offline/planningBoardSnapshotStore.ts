import { PRODUCTION_SCHEDULE_PLANTS } from '@raspi-system/shared-types';
import { deleteDB, openDB } from 'idb';

import { getResolvedClientKey } from '../../../../api/client';
import { reportKioskException } from '../../errorTelemetry';
import { GANTT_MODES } from '../gantt/usePersistedPlanningBoardGanttMode';
import { GANTT_SCALES } from '../gantt/usePersistedPlanningBoardGanttScale';
import { DEFAULT_PLANNING_BOARD_SCOPE, PLANNING_BOARD_ALLOCATIONS, PLANNING_BOARD_STATUSES, PLANNING_BOARD_DUE_SOURCES, PLANNING_BOARD_VIEWS } from '../types';
import { isCategory } from '../usePlanningBoardCategory';
import { isScheduleSource } from '../usePlanningBoardScheduleSource';

import { readStored } from './planningBoardStoredRead';

import type { KioskGrindingPlanningBoardQuery } from '../../../../api/client';
import type { PlanningBoardGanttMode } from '../gantt/usePersistedPlanningBoardGanttMode';
import type { PlanningBoardGanttScale } from '../gantt/usePersistedPlanningBoardGanttScale';
import type { PlanningBoardAllocation } from '../types';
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
type Display = BoardPreferences & { displayedAt: number | null; scroll: Record<string, [number, number]> };
type BoardData = {
  board: GrindingPlanningBoardResponse; scope: ReturnType<typeof normalizeScope>; fetchedAt: number | null;
};
export type BoardSnapshot = BoardData & {
  complete: true; display: Display; auxiliary: BoardAuxiliary; frozenDisplay?: BoardProjection; hasUnconfirmedWrites: boolean;
};
type PartialBoard = BoardData & { complete: false; cursor: number; pageSize: number; count: number };
type Partition = { schemaVersion: 1; origin: string; devicePartition: string };
type Identity = Partition & { siteKey: string };
type Pointer = Identity & { current?: string; previous?: string; display?: Display };
type Stored = Identity & (BoardSnapshot | PartialBoard);
interface SnapshotDB extends DBSchema {
  snapshots: { key: string; value: Stored };
  lastDisplayed: { key: string; value: Pointer };
}

const failed = () => reportKioskException('window_error', new Error('Planning board snapshot save failed'));
const time = (value: number) => Number.isFinite(value) && Number.isFinite(new Date(value).getTime());
const optionalTime = (value: number | null) => value === null || time(value);
const strings = (values: unknown) => Array.isArray(values) && values.every(value => typeof value === 'string');
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const items = (values: unknown) => Array.isArray(values) && values.every(item => record(item) &&
  ['itemId', 'itemRevision', 'sourceRowId', 'fseiban', 'fhincd', 'productNo', 'processOrder'].every(key => typeof item[key] === 'string') && (item.fhinmei === null || typeof item.fhinmei === 'string') && typeof item.isCompleted === 'boolean' &&
  record(item.progress) && Number.isFinite(item.progress.completed) && Number.isFinite(item.progress.total) &&
  (item.ops === undefined || (Array.isArray(item.ops) && item.ops.every(record))) &&
  (item.completedOpNos === undefined || (Array.isArray(item.completedOpNos) && item.completedOpNos.every(Number.isFinite))));
const matches = (a: Partition, b: Partition) => a.schemaVersion === 1 && a.origin === b.origin && a.devicePartition === b.devicePartition;
function validDisplay(d: Display) {
  return !!d && time(d.renderNowMs) && optionalTime(d.displayedAt) && GANTT_SCALES.includes(d.scale) &&
    GANTT_MODES.includes(d.mode) && PLANNING_BOARD_VIEWS.includes(d.view) &&
    PLANNING_BOARD_ALLOCATIONS.includes(d.allocation) && [d.ganttEnabled, d.arrivalFilterEnabled, d.largeScreen, d.colorBySeiban].every(v => typeof v === 'boolean') &&
    [d.singleResourceCd, d.focusedFseiban].every(v => v === null || typeof v === 'string') &&
    record(d.scroll) && Object.values(d.scroll).every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite));
}
function validAuxiliary(key: string, value: BoardAuxiliary[string]) {
  if (!value || !optionalTime(value.fetchedAt) || !record(value.data)) return false;
  const data = value.data;
  switch (key.split(':')[0]) {
    case 'load': return Array.isArray(data.load);
    case 'resources': return strings(data.resources) && Array.isArray(data.resourceItems) && record(data.resourceNameMap);
    case 'resource-minutes': return Array.isArray(data.values) && data.values.every(record) && strings(data.ownSourceResourceCds);
    case 'same-model-resource-groups': return typeof data.siteKey === 'string' && Array.isArray(data.groups) &&
      data.groups.every(group => record(group) && strings(group.resourceCds)) && Array.isArray(data.resources) && data.resources.every(record);
    case 'resource-capacity': return record(data.dailyHoursByResource) && strings(data.runsThroughBreaksResources);
    case 'd-schedule-minutes': return Array.isArray(data.rows) && data.rows.every(record);
    case 'uptime': return Array.isArray(data.resources);
    case 'chips': return record(data.chipsByPartKey) && Object.values(data.chipsByPartKey).every(Array.isArray);
    case 'candidates': return Array.isArray(data.candidates);
    case 'due-detail': return record(data.original) && record(data.alternate);
    default: return false;
  }
}
function valid(snapshot: Stored | undefined, identity: Identity): snapshot is Identity & BoardSnapshot {
  if (!snapshot || snapshot.complete !== true || !matches(snapshot, identity) || snapshot.siteKey !== identity.siteKey) return false;
  const { board, scope, frozenDisplay, auxiliary } = snapshot;
  return !!board && !!scope && optionalTime(snapshot.fetchedAt) && validDisplay(snapshot.display) && typeof snapshot.hasUnconfirmedWrites === 'boolean' &&
    PRODUCTION_SCHEDULE_PLANTS.includes(scope.plant) && isScheduleSource(scope.scheduleSource) &&
    PLANNING_BOARD_STATUSES.includes(scope.completionFilter) && PLANNING_BOARD_DUE_SOURCES.includes(scope.dueSource) &&
    isCategory(scope.category) && PLANNING_BOARD_VIEWS.includes(scope.view) &&
    typeof scope.includePieces === 'boolean' && strings(scope.fseibans) && board.category === scope.category && board.view === scope.view &&
    board.siteKey === identity.siteKey && board.nextCursor === null && typeof board.snapshotId === 'string' &&
    typeof board.sourceRevision === 'string' && Number.isFinite(board.boardVersion) && items(board.items) &&
    [board.registeredFseibans, board.uncheckedFseibans, board.seibanOrder, board.resources].every(strings) && record(board.seibanProgress) &&
    (board.plantRegisteredFseibans === undefined || strings(board.plantRegisteredFseibans)) &&
    (board.resourceCategories === undefined || record(board.resourceCategories)) && (board.machineNames === undefined || record(board.machineNames)) &&
    (board.testBars === undefined || (Array.isArray(board.testBars) && board.testBars.every(record))) &&
    record(auxiliary) && Object.entries(auxiliary).every(([key, value]) => validAuxiliary(key, value)) &&
    (frozenDisplay === undefined || (!!frozenDisplay && items(frozenDisplay.items) && strings(frozenDisplay.order) && strings(frozenDisplay.uncheckedFseibans) &&
      (frozenDisplay.alternatePartKeys === undefined || strings(frozenDisplay.alternatePartKeys)) &&
      (frozenDisplay.alternateRows === undefined || record(frozenDisplay.alternateRows) && Object.values(frozenDisplay.alternateRows).every(strings))));
}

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

const DB_NAME = 'kiosk-planning-board-offline';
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
      const keys = (await tx.objectStore('snapshots').getAllKeys()).filter(ref => ref.startsWith(prefix));
      const entries = await Promise.all(keys.map(async ref => [ref, (await readStored(db.transaction('snapshots'), ref)).value] as const));
      if (key !== getResolvedClientKey()) return;
      scopes.clear();
      scopeRefs.clear();
      let current: BoardSnapshot | undefined;
      let currentKey: string | undefined;
      let previous: BoardSnapshot | undefined;
      let previousKey: string | undefined;
      for (const [ref, snapshot] of entries) {
        if (!valid(snapshot, pointer)) continue;
        if (ref === pointer.current) {
          current = pointer.display && validDisplay(pointer.display) ? { ...snapshot, display: pointer.display } : snapshot;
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
    const checkedRef = input.complete ? (await db.get('lastDisplayed', id))?.current : undefined;
    const usable = typeof checkedRef === 'string' && valid((await readStored(db.transaction('snapshots'), checkedRef)).value, identity);
    if (key !== getResolvedClientKey()) return;
    if (input.complete) currentRef = undefined;
    const snapshot = { ...input, ...identity };
    if (!identity.siteKey || !optionalTime(input.fetchedAt) || (input.complete && !valid(snapshot, identity))) { failed(); return; }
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
      if (input.complete) {
        // A pointer moved since the check refers to a snapshot stored just now.
        const previous = typeof pointer.current === 'string' && (usable || pointer.current !== checkedRef) ? pointer.current :
          typeof pointer.previous === 'string' && pointer.previous.startsWith(sitePrefix) ? pointer.previous : undefined;
        const ref = scope + crypto.randomUUID();
        nextRef = ref;
        await snapshots.put(snapshot, ref);
        await pointers.put({ ...identity, current: ref, previous, display: input.display }, id);
        for (const other of await snapshots.getAllKeys()) {
          if (other === ref || other === previous || !other.startsWith(prefix)) continue;
          if (!other.startsWith(sitePrefix) || other.startsWith(scope) || (other === checkedRef && !usable) || (previous && other.startsWith(previous.slice(0, previous.lastIndexOf(':') + 1)) && !other.endsWith(':partial'))) {
            await snapshots.delete(other);
          }
        }
      } else {
        await snapshots.put(snapshot, partial);
        await pointers.put(pointer, id);
      }
      await tx.done;
      if (nextRef) currentRef = nextRef;
    } catch (error) {
      try { tx.abort(); } catch { /* Already aborted. */ }
      await tx.done.catch(() => undefined);
      throw error;
    }
    if (input.complete) await trimScopes(db, id);
  }
  async function trimScopes(db: IDBPDatabase<SnapshotDB>, id: string) {
    const complete = (await db.getAllKeys('snapshots')).filter(ref => ref.startsWith(id + ':') && !ref.endsWith(':partial'));
    if (complete.length <= MAX_SAVED_PLANNING_BOARD_SCOPES) return;
    const ranked = await Promise.all(complete.map(async ref => ({ ref, fetchedAt: (await readStored(db.transaction('snapshots'), ref)).value?.fetchedAt ?? -Infinity })));
    ranked.sort((a, b) => a.fetchedAt - b.fetchedAt);
    const tx = db.transaction(['snapshots', 'lastDisplayed'], 'readwrite');
    const pointer = await tx.objectStore('lastDisplayed').get(id);
    const others = ranked.filter(({ ref }) => ref !== pointer?.current && ref !== pointer?.previous);
    for (const { ref } of others.slice(0, complete.length - MAX_SAVED_PLANNING_BOARD_SCOPES)) await tx.objectStore('snapshots').delete(ref);
    await tx.done;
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
        const { value: target } = await readStored(db.transaction('snapshots'), ref);
        if (key !== getResolvedClientKey()) return;
        const tx = db.transaction(['snapshots', 'lastDisplayed'], 'readwrite');
        const pointers = tx.objectStore('lastDisplayed');
        const pointer = await pointers.get(id);
        const stored = await tx.objectStore('snapshots').getKey(ref);
        if (stored && pointer && matches(pointer, device) && pointer.siteKey === selected.board.siteKey && valid(target, pointer) && pointer.current !== ref) {
          const previous = typeof pointer.current === 'string' ? pointer.current : pointer.previous;
          await pointers.put({ ...pointer, current: ref, previous, display: selected.display }, id);
          currentRef = ref;
        }
        await tx.done;
      });
    } catch { failed(); }
  }
  return { restore, save, saveDisplay, selectScope, confirmSite, scopes };
}
