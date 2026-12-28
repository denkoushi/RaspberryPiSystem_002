import { deleteDB, openDB } from 'idb';

import { getResolvedClientKey } from '../../../../api/client';
import { reportKioskException } from '../../errorTelemetry';
import { DEFAULT_PLANNING_BOARD_SCOPE } from '../types';

import { boardVersions, MAX_SAVED_PLANNING_BOARD_SCOPES, restoreChunks } from './planningBoardChanges';
import { DB_NAME, OLD_DB, isChipKey, matches, optionalTime, valid, validAuxiliary, validDisplay, validItems } from './planningBoardSnapshotValidation';
import { isLost, readStored } from './planningBoardStoredRead';

import type { KioskGrindingPlanningBoardQuery } from '../../../../api/client';
import type { PlanningBoardGanttMode } from '../gantt/usePersistedPlanningBoardGanttMode';
import type { PlanningBoardGanttScale } from '../gantt/usePersistedPlanningBoardGanttScale';
import type { PlanningBoardAllocation } from '../types';
import type { AlternateRows, GrindingPlanningBoardChangesResponse as Changes, GrindingPlanningBoardResponse } from '@raspi-system/shared-types';
import type { DBSchema, IDBPDatabase } from 'idb';

export { MAX_SAVED_PLANNING_BOARD_SCOPES };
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
export type Partition = { schemaVersion: 1; origin: string; devicePartition: string };
export type Identity = Partition & { siteKey: string };
type Chunk = Changes['chunks'][number];
type Part = Chunk | { name: string; data: unknown; version?: string };
export type Header = Identity & Omit<BoardSnapshot, 'board' | 'auxiliary' | 'frozenDisplay'> & {
  board: Pick<GrindingPlanningBoardResponse, 'snapshotId' | 'nextCursor'>;
  fields: Record<string, string>;
  chunkCount: number; chunks: { key: string; version: string; count: number }[];
  fieldVersions?: Changes['fieldVersions'];
  /** By slot. The chips' own name lists every part, so only the stored part carries it. */
  auxiliary: Record<string, { key: string; fetchedAt: number | null }>;
  frozen?: string;
};
const auxiliarySlot = (name: string) => isChipKey(name) ? 'chips:' : name;
export interface SnapshotDB extends DBSchema {
  snapshots: { key: string; value: Header };
  parts: { key: string; value: Part };
}

function indexEntry(ref: string, head: Header) {
  return { ...head, ref, scope: JSON.stringify(head.scope), head };
}
type Entry = ReturnType<typeof indexEntry>;
class StaleHeaders extends Error {}
const partKeys = (entry: Entry) => [...entry.chunks, ...Object.values(entry.auxiliary)].map(p => p.key)
  .concat(Object.values(entry.fields), entry.frozen ? [entry.frozen] : []);

// Read shared chunks once. Chromium aborts the batch if a large value was cut short.
async function readParts(db: IDBPDatabase<SnapshotDB>, keys: string[]) {
  const parts = new Map<string, Part | undefined>();
  if (!keys.length) return parts;
  const tx = db.transaction('parts');
  try {
    await Promise.all([tx.done, ...keys.map(async key => { parts.set(key, await tx.store.get(key)); })]);
  } catch {
    await Promise.all(keys.map(async key => {
      const { value } = await readStored(db.transaction('parts'), key);
      parts.set(key, value);
    }));
  }
  return parts;
}

async function readHeader(db: IDBPDatabase<SnapshotDB>, ref: string, device: Partition, id: string) {
  const { value: head } = await readStored(db.transaction('snapshots'), ref);
  if (!head) return;
  try {
    const { chunks, chunkCount, fieldVersions, auxiliary, frozen, fields } = head;
    const entry = indexEntry(ref, head);
    if (!matches(head, device) || head.board.nextCursor !== null || !optionalTime(head.fetchedAt) ||
      typeof head.siteKey !== 'string' || !head.siteKey || !ref.endsWith(JSON.stringify([head.siteKey, head.scope])) ||
      !Array.isArray(chunks) || !chunkCount || chunks.length !== chunkCount || (!fieldVersions && chunkCount !== 1) ||
      (frozen !== undefined && (typeof frozen !== 'string' || !frozen)) ||
      [fields, auxiliary].some(v => !v || typeof v !== 'object' || Array.isArray(v)) ||
      partKeys(entry).some(key => !key.startsWith(id + ':'))) return;
    return entry;
  } catch { /* Skip this header. */ }
}

function decode(entry: Entry, device: Partition, parts: Map<string, Part | undefined>) {
  try {
    const { chunks, fieldVersions, auxiliary, frozen, fields, ...base } = entry.head;
    const rows = chunks.map(({ key, version, count }, i) => {
      const chunk = parts.get(key);
      if (!chunk || !('index' in chunk) || chunk.index !== i || typeof version !== 'string' ||
        chunk.version !== version || !Array.isArray(chunk.items) || chunk.items.length !== count) throw new Error('Invalid chunk');
      return chunk;
    });
    const data = (key: string, name: string, version?: string) => {
      const part = parts.get(key);
      if (!part || !('name' in part) || part.name !== name || !('data' in part) || part.version !== version) throw new Error('Invalid part');
      return part.data;
    };
    const values = Object.fromEntries(Object.entries(fields).map(([name, key]) => [name, data(key, 'field:' + name, fieldVersions?.[name])]));
    const board = { ...base.board, ...values, items: rows.flatMap(chunk => chunk.items) } as GrindingPlanningBoardResponse;
    const snapshot = { ...base, board, auxiliary: Object.fromEntries(Object.entries(auxiliary).map(([slot, { key, fetchedAt }]) => {
      const part = parts.get(key), name = part && 'name' in part ? part.name : '';
      if (auxiliarySlot(name) !== slot) throw new Error('Invalid part');
      return [name, { data: data(key, name), fetchedAt }];
    })),
      frozenDisplay: frozen ? data(frozen, 'frozen') as BoardProjection : undefined };
    if (!valid(snapshot, { ...device, siteKey: entry.siteKey }) ||
      new Set(board.items.map(item => item.itemId)).size !== board.items.length) return;
    if (fieldVersions && (typeof fieldVersions !== 'object' || Array.isArray(fieldVersions) ||
      Object.keys(fields).some(k => typeof fieldVersions[k] !== 'string') ||
      Object.keys(fieldVersions).some(k => !Object.hasOwn(fields, k)))) return;
    restoreChunks(board, rows, fieldVersions);
    return { entry, snapshot };
  } catch { /* Skip this generation. */ }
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

let snapshotGeneration = 0;
let dbPromise: Promise<IDBPDatabase<SnapshotDB>> | undefined;
const pendingDisplaySaves = new Set<Promise<void>>();

function openSnapshotDb(): Promise<IDBPDatabase<SnapshotDB>> {
  if (!dbPromise) {
    const release = () => { if (dbPromise === opening) dbPromise = undefined; };
    const opening = openDB<SnapshotDB>(DB_NAME, 1, {
      upgrade(database) { database.createObjectStore('snapshots'); database.createObjectStore('parts'); },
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
    await Promise.all([deleteDB(DB_NAME), deleteDB(OLD_DB)]);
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
  let entries: Entry[] = [];
  let refs: string[] = [];
  let partIds: string[] = [];
  let ready: Promise<void> | undefined;
  let revision = 0;
  const scopes = new Map<string, BoardSnapshot>();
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
  async function load(offline: boolean): Promise<BoardSnapshot | undefined> {
    const attempt = ++revision;
    try {
      if (pendingDisplaySaves.size) await Promise.all([...pendingDisplaySaves]);
      const connection = await connect();
      if (!connection) return;
      const { db, device, id } = connection;
      const own = (ref: string) => ref.startsWith(id + ':');
      const keys = (await db.getAllKeys('snapshots')).filter(own).sort().reverse();
      const ids = (await db.getAllKeys('parts')).filter(own);
      const headers = (await Promise.all(keys.map(ref => readHeader(db, ref, device, id)))).filter(v => v !== undefined);
      const parts = offline && await readParts(db, [...new Set(headers.flatMap(partKeys))]);
      const display = offline && (await readStored(db.transaction('parts'), id + ':display')).value;
      if (attempt !== revision || generation !== snapshotGeneration || key !== getResolvedClientKey()) return;
      refs = keys;
      partIds = ids;
      scopes.clear();
      entries = headers;
      if (!parts) return;
      const good = headers.map(entry => decode(entry, device, parts)).filter(v => v !== undefined);
      const [current, previous] = good;
      entries = good.map(value => value.entry);
      if (current && previous?.entry.scope === current.entry.scope) inheritChips(current.snapshot, previous.snapshot);
      if (current && display && typeof display === 'object' && 'name' in display && display.name === current.entry.ref &&
        validDisplay(display.data as Display)) current.snapshot.display = display.data as Display;
      for (const { entry, snapshot } of good.reverse()) scopes.set(entry.scope, snapshot);
      return current?.snapshot;
    } catch { failed(); }
  }
  function restore() {
    const result = load(true);
    ready = result.then(() => undefined);
    return result;
  }
  function prepare(scope?: string) {
    ready ??= load(false).then(() => undefined);
    if (scope) ready = ready.then(async () => {
      if (scopes.has(scope)) return;
      const connection = await connect();
      if (!connection) return;
      const { db, device } = connection;
      for (const entry of entries.filter(e => e.scope === scope)) {
        const result = decode(entry, device, await readParts(db, partKeys(entry)));
        if (!entries.includes(entry) || generation !== snapshotGeneration || key !== getResolvedClientKey()) return;
        if (result) { scopes.set(scope, result.snapshot); return; }
        entries = entries.filter(e => e !== entry);
      }
    }).catch(() => { failed(); });
    return ready;
  }
  function inheritChips(input: BoardSnapshot, previous?: BoardSnapshot) {
    if (previous && !Object.keys(input.auxiliary).some(isChipKey)) {
      const chips = Object.entries(previous.auxiliary).filter(([name]) => isChipKey(name));
      input.auxiliary = { ...input.auxiliary, ...Object.fromEntries(chips) };
    }
  }
  // A server-confirmed change invalidates the old site even if a later page fails.
  async function confirmSite(siteKey: string) {
    const order = ++sequence;
    try {
      const connection = await connect();
      if (!connection || !siteKey) return;
      const { db, id } = connection;
      await inOrder(id, order, async () => {
        await prepare();
        if (!entries.some(entry => entry.siteKey !== siteKey) || generation !== snapshotGeneration || key !== getResolvedClientKey()) return;
        scopes.clear();
        const tx = db.transaction(['snapshots', 'parts'], 'readwrite');
        void tx.done.catch(() => undefined);
        await Promise.all([...refs.map(ref => tx.objectStore('snapshots').delete(ref)),
          ...partIds.map(key => tx.objectStore('parts').delete(key))]);
        await tx.done;
        revision++;
        entries = []; refs = []; partIds = [];
      });
    } catch { failed(); }
  }
  async function save(input: BoardSnapshot | string) {
    const order = ++sequence;
    try {
      const connection = await connect();
      if (!connection) return;
      await inOrder(connection.id, order, async () => {
        await prepare();
        const snapshot = typeof input === 'string' ? scopes.get(input) : input;
        if (!snapshot) return;
        await (persistence ??= requestPersistence());
        if (generation !== snapshotGeneration || key !== getResolvedClientKey()) return;
        try { await write(connection, snapshot); }
        catch (error) {
          if (!(error instanceof StaleHeaders)) throw error;
          ready = undefined;
          await prepare();
          if (generation === snapshotGeneration && key === getResolvedClientKey()) await write(connection, snapshot);
        }
      });
    } catch { failed(); }
  }
  async function write({ db, device, id }: Connection, input: BoardSnapshot) {
    const siteKey = input.board.siteKey;
    const identity = { ...device, siteKey };
    const snapshot = { ...input, ...identity };
    if (!siteKey || !valid(snapshot, identity, true)) throw new Error('Invalid snapshot');
    const scope = JSON.stringify(input.scope);
    const sameSite = entries.filter(entry => entry.siteKey === siteKey);
    const old = sameSite.find(entry => entry.scope === scope);
    const before = old && scopes.get(scope);
    if (old && old === entries[0]) {
      inheritChips(snapshot, before);
      if (!before && !Object.keys(snapshot.auxiliary).some(isChipKey)) {
        for (const [slot, link] of Object.entries(old.auxiliary)) {
          if (!isChipKey(slot)) continue;
          const { value } = await readStored(db.transaction('parts'), link.key);
          if (generation !== snapshotGeneration || key !== getResolvedClientKey()) return;
          if (!value || typeof value !== 'object' || !('name' in value) || !isChipKey(value.name)) continue;
          const chip = { data: value.data, fetchedAt: link.fetchedAt };
          if (validAuxiliary(value.name, chip)) snapshot.auxiliary = { ...snapshot.auxiliary, [value.name]: chip };
        }
      }
    }
    const { board, auxiliary, frozenDisplay, ...base } = snapshot;
    const { items, snapshotId, nextCursor, ...fields } = board;
    const versions = boardVersions(board);
    const pending = new Map<string, Part>();
    const add = (part: Part) => {
      const key = id + ':' + crypto.randomUUID();
      pending.set(key, part);
      return key;
    };
    const source = versions?.chunks ?? [{ index: 0, items, version: '' }];
    const reusable = before && old?.chunks.length === source.length && (versions ? boardVersions(before.board) : before.board.items === items);
    const chunks = source.map(({ index, items, version }) => {
      const prior = old?.chunks[index];
      if (reusable && prior && prior.version === version) return prior;
      if (!validItems(items)) throw new Error('Invalid rows');
      return { key: add({ index, items, version }), version, count: items.length };
    });
    const frozen = frozenDisplay && before?.frozenDisplay === frozenDisplay ? old?.frozen : undefined;
    const head: Header = { ...base, board: { snapshotId, nextCursor }, chunks, chunkCount: chunks.length, fieldVersions: versions?.fieldVersions,
      fields: Object.fromEntries(Object.entries(fields).map(([name, data]) => {
        const prior = old?.fields[name];
        const version = versions?.fieldVersions[name];
        const unchanged = versions ? version !== undefined && old?.fieldVersions?.[name] === version
          : !old?.fieldVersions && before?.board[name as keyof GrindingPlanningBoardResponse] === data;
        return [name, before && prior && unchanged ? prior : add({ name: 'field:' + name, data, version })];
      })),
      frozen: frozen ?? (frozenDisplay && add({ name: 'frozen', data: frozenDisplay })),
      auxiliary: Object.fromEntries(Object.entries(auxiliary).map(([name, value]) => {
        if (!optionalTime(value.fetchedAt)) throw new Error('Invalid time');
        const slot = auxiliarySlot(name), prior = old?.auxiliary[slot];
        if (prior && before?.auxiliary[name]?.data === value.data) return [slot, { ...prior, fetchedAt: value.fetchedAt }];
        if (!validAuxiliary(name, value)) throw new Error('Invalid auxiliary');
        return [slot, { key: add({ name, data: value.data }), fetchedAt: value.fetchedAt }];
      })) };
    // Sort by commit order, independent of the server clock or a missing last header.
    const serial = Number(refs[0]?.slice(id.length + 1, id.length + 17) ?? 0) + 1;
    const ref = id + ':' + String(serial).padStart(16, '0') + ':' + crypto.randomUUID() + JSON.stringify([siteKey, input.scope]);
    const seen = new Set([scope]);
    const keep = [indexEntry(ref, head)];
    // An unchecked latest generation may still need its predecessor on the next offline boot.
    const fallback = new Set<string>();
    for (const entry of sameSite) {
      if (keep.length === 1 || !seen.has(entry.scope) || fallback.delete(entry.scope)) {
        if (!scopes.has(entry.scope) && (keep.length === 1 || !seen.has(entry.scope))) fallback.add(entry.scope);
        keep.push(entry);
      }
      seen.add(entry.scope);
    }
    const evicted = keep.slice(2).filter(entry => entry.scope !== scope && entry.scope !== keep[1]?.scope)
      .sort((a, b) => (a.fetchedAt ?? -Infinity) - (b.fetchedAt ?? -Infinity));
    while (seen.size > MAX_SAVED_PLANNING_BOARD_SCOPES) seen.delete(evicted.shift()!.scope);
    const next = keep.filter(entry => seen.has(entry.scope));
    const retained = new Set(next.map(entry => entry.ref));
    const used = new Set(next.flatMap(partKeys));
    // Flush before the next save: a power cut must not damage both generations.
    const tx = db.transaction(['snapshots', 'parts'], 'readwrite', { durability: 'strict' });
    try {
      const heads = tx.objectStore('snapshots'), parts = tx.objectStore('parts');
      const keys = (await heads.getAllKeys()).filter(key => key.startsWith(id + ':')).sort().reverse();
      if (keys.length !== refs.length || keys.some((key, i) => refs[i] !== key)) throw new StaleHeaders();
      if (entries[0]?.scope !== scope) {
        // Do not evict a good scope to retain an unreadable one.
        try { await Promise.all(entries.map(entry => heads.get(entry.ref))); }
        catch (error) { if (isLost(error)) throw new StaleHeaders(); throw error; }
      }
      await Promise.all([
        ...[...pending].map(([key, value]) => parts.put(value, key)), heads.put(head, ref),
        ...refs.filter(key => !retained.has(key)).map(key => heads.delete(key)),
        ...partIds.filter(key => !used.has(key)).map(key => parts.delete(key))
      ]);
      await tx.done;
      revision++;
      entries = next;
      refs = [...retained];
      partIds = [...used];
      for (const [key, value] of scopes) if (!seen.has(key) || value.board.siteKey !== siteKey) scopes.delete(key);
      scopes.set(scope, snapshot);
    } catch (error) {
      try { tx.abort(); } catch { /* Already aborted. */ }
      await tx.done.catch(() => undefined);
      throw error;
    }
  }
  function saveDisplay(display: Display) {
    const current = entries[0];
    const task = (async () => {
      try {
        const connection = await connect();
        if (!connection || !current || !validDisplay(display)) return;
        const tx = connection.db.transaction(['snapshots', 'parts'], 'readwrite');
        void tx.done.catch(() => undefined);
        if ((await tx.objectStore('snapshots').getAllKeys()).filter(ref => ref.startsWith(connection.id + ':')).sort().at(-1) !== current.ref) return;
        const displayKey = connection.id + ':display';
        await tx.objectStore('parts').put({ name: current.ref, data: display }, displayKey);
        await tx.done;
        if (!partIds.includes(displayKey)) partIds.push(displayKey);
        const saved = scopes.get(current.scope);
        if (saved && entries[0] === current) scopes.set(current.scope, { ...saved, display });
      } catch { failed(); }
    })();
    pendingDisplaySaves.add(task);
    void task.finally(() => { pendingDisplaySaves.delete(task); });
    return task;
  }
  const latest = () => entries[0] && scopes.get(entries[0].scope);
  return { restore, prepare, latest, save, saveDisplay, selectScope: (scope: string) => save(scope), confirmSite, scopes };
}
