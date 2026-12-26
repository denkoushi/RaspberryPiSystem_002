import { replaceEqualDeep } from '@tanstack/react-query';
import { openDB } from 'idb';

import { reportKioskException } from '../../errorTelemetry';

import { setStoredPlanningBoardOutboxRecords } from './planningBoardOutboxPresence';
import { pruneTestBars } from './planningBoardOutboxTestBars';
import { operationTime } from './planningBoardResolution';
import { boardPrefix, isLost, readOrStartOver, readStored, retryLost } from './planningBoardStoredRead';

import type { OutboxData, PairParts } from './planningBoardOutbox';
import type { GrindingPlanningBoardResponse as Board } from '@raspi-system/shared-types';
import type { DBSchema, IDBPTransaction } from 'idb';

const empty = (): OutboxData => ({ sequence: 0, operations: [], bases: {} });
// Older tabs may write without changing the marker.
const FULL_READ_INTERVAL_MS = 300_000;
const WRITE_SPLIT_RECORD = true;
type Delta = {
  key: string; fields?: Partial<Board>; unset?: string[];
  changed?: Board['items']; removed?: string[]; order?: string[];
};
type Split = Omit<OutboxData, 'bases' | 'originals'> & {
  format: 2; bases: Record<string, Delta>; originals?: Record<string, Delta>;
};
type StoredRecord = Split | OutboxData | PairParts | { board: Board };
interface OutboxDB extends DBSchema {
  devices: { key: string; value: StoredRecord | string };
}
type Store = IDBPTransaction<OutboxDB, ['devices'], 'readwrite'>['store'];
type Source = { key: string; board?: Board };
type Sources = Map<string, Source>;
const sources = new WeakMap<OutboxData, Sources>();

function forUpdate({ bases, originals, ...rest }: OutboxData): OutboxData {
  // Boards are replaced on edit. Operations and settings are mutated in place.
  return { ...structuredClone(rest), bases: { ...bases }, ...(originals && { originals: { ...originals } }) };
}

function difference(base: Board, board: Board, key: string): Delta | undefined {
  if (base === board) return { key };
  const delta: Delta = { key };
  const fields = Object.entries(board).filter(([name, value]) =>
    name !== 'items' && (!Object.hasOwn(base, name) || base[name as keyof Board] !== value));
  if (fields.length) delta.fields = Object.fromEntries(fields);
  const unset = Object.keys(base).filter(name => !Object.hasOwn(board, name));
  if (unset.length) delta.unset = unset;
  if (base.items === board.items) return delta;
  const rows = new Map(base.items.map(row => [row.itemId, row]));
  const changed = board.items.filter(row => {
    const previous = rows.get(row.itemId);
    rows.delete(row.itemId);
    return previous !== row && replaceEqualDeep(previous, row) !== previous;
  });
  if (changed.length + rows.size >= 500) return;
  if (changed.length) delta.changed = changed;
  if (rows.size) delta.removed = [...rows.keys()];
  if (board.items.length !== base.items.length || board.items.some((row, i) => row.itemId !== base.items[i].itemId)) {
    delta.order = board.items.map(row => row.itemId);
  }
  return delta;
}

function restore(base: Board, delta: Delta): Board {
  if (Object.keys(delta).length === 1) return base;
  const board = { ...base, ...delta.fields };
  for (const name of delta.unset ?? []) Reflect.deleteProperty(board, name);
  if (delta.changed || delta.removed || delta.order) {
    const rows = new Map(base.items.map(row => [row.itemId, row]));
    for (const id of delta.removed ?? []) rows.delete(id);
    for (const row of delta.changed ?? []) rows.set(row.itemId, row);
    board.items = delta.order ? delta.order.map(id => rows.get(id)!) : [...rows.values()];
  }
  return board;
}

function invalidRecord(value: unknown): value is string | unknown[] {
  return typeof value === 'string' || Array.isArray(value);
}

async function unpack(value: StoredRecord | string | undefined, get: (key: string) => ReturnType<Store['get']>): Promise<OutboxData> {
  if (invalidRecord(value)) throw new Error('Invalid outbox');
  if (!value) return empty();
  if ('board' in value) throw new Error('Invalid outbox');
  if (!('format' in value)) return value;
  const { format, bases, originals, ...rest } = value;
  if (format !== 2) throw new Error('Unknown outbox format');
  const data: OutboxData = { ...rest, bases: {}, ...(originals && { originals: {} }) };
  const loaded: Sources = new Map();
  const refs: Sources = new Map();
  for (const [name, entries] of Object.entries({ bases, originals })) {
    for (const [id, delta] of Object.entries<Delta>(entries ?? {})) {
      if (!loaded.has(delta.key)) {
        const record = await get(delta.key);
        const board = record && typeof record === 'object' && 'board' in record ? record.board : undefined;
        const valid = board && typeof board.siteKey === 'string' && Array.isArray(board.items) && board.items.every(row => typeof row?.itemId === 'string');
        loaded.set(delta.key, { key: delta.key, board: valid ? board : undefined });
      }
      const ref = loaded.get(delta.key)!;
      refs.set(name + id, ref);
      if (ref.board) {
        const restored = restore(ref.board, delta);
        if (restored.items.every(Boolean)) (name === 'bases' ? data.bases : data.originals as Record<string, Board>)[id] = restored;
      }
    }
  }
  sources.set(data, refs);
  return data;
}

async function writeRecord(store: Store, device: string, data: OutboxData, previous: OutboxData, split = WRITE_SPLIT_RECORD) {
  const old = sources.get(previous);
  const unused = new Set(Array.from(old?.values() ?? [], ref => ref.key));
  if (split) {
    const refs: Sources = new Map();
    const byBoard = new Map<Board, Source>();
    const byScope = new Map<string, Source[]>();
    const scope = (board: Board) => JSON.stringify([board.siteKey, board.category, board.view]);
    function remember(ref: Source) {
      if (!ref.board) return;
      byBoard.set(ref.board, ref);
      const key = scope(ref.board);
      const group = byScope.get(key) ?? [];
      if (!group.some(other => other.key === ref.key)) byScope.set(key, [ref, ...group.slice(0, 2)]);
    }
    old?.forEach(remember);
    const { bases, originals, ...rest } = data;
    const record: Split = { ...rest, format: 2, bases: {}, ...(originals && { originals: {} }) };
    for (const [name, entries] of Object.entries({ bases, originals })) {
      for (const [id, board] of Object.entries<Board>(entries ?? {})) {
        if (!board) continue;
        const slot = name + id;
        const candidates = [byBoard.get(board), old?.get(slot), ...(byScope.get(scope(board)) ?? [])];
        let delta: Delta | undefined;
        for (const ref of new Set(candidates)) {
          if (!ref?.board) continue;
          delta = difference(ref.board, board, ref.key);
          if (!delta) continue;
          unused.delete(ref.key);
          refs.set(slot, ref);
          break;
        }
        if (!delta) {
          const key = boardPrefix(device) + crypto.randomUUID();
          await store.put({ board }, key);
          const ref = { key, board };
          remember(ref);
          refs.set(slot, ref);
          delta = { key };
        }
        (name === 'bases' ? record.bases : record.originals!)[id] = delta;
      }
    }
    sources.set(data, refs);
    await store.put(record, device);
  } else await store.put(data, device);
  for (const key of unused) if (key.startsWith(boardPrefix(device))) await store.delete(key);
}

export function openOutbox(devicePartition: string, changed: (data: OutboxData) => void,
  validProcess: (op: OutboxData['operations'][number]) => boolean, writeSplitRecord?: boolean) {
  const db = openDB<OutboxDB>('kiosk-planning-board-outbox', 1, {
    upgrade(database) { if (!database.objectStoreNames.contains('devices')) database.createObjectStore('devices'); }
  });
  const versionKey = 'outbox-version:' + devicePartition;
  let cached: { version: string | undefined; data: OutboxData; readAt: number } | undefined;
  const needsFullRead = ({ readAt }: { readAt: number }) => Math.abs(Date.now() - readAt) >= FULL_READ_INTERVAL_MS;
  // Board keys are immutable. Only a read that exhausted all retries can authorize skipping one.
  const confirmedLost = new Set<string>();
  async function retryBoard(key: string) {
    const database = await db;
    const retry = () => readStored(database.transaction('devices'), key);
    const result = await retryLost<Awaited<ReturnType<typeof retry>>>({ lost: true }, retry);
    if (result.lost) confirmedLost.add(key);
    return result.value;
  }
  async function read(poll = true) {
    if (cached && needsFullRead(cached)) cached = undefined;
    const database = await db;
    let invalid = false;
    async function expand(value: StoredRecord | string | undefined, store?: { get(key: string): ReturnType<Store['get']> }) {
      if (invalidRecord(value)) {
        invalid = true;
        return empty();
      }
      return unpack(value, async key => {
        if (store) {
          try { return await store.get(key); }
          catch (error) {
            if (!isLost(error)) throw error;
            store = undefined; // Chromium aborted the transaction.
          }
        } else {
          const first = await readStored(database.transaction('devices'), key);
          if (!first.lost) return first.value;
        }
        return retryBoard(key);
      });
    }
    const { value, version, reused, versionLost } = await readOrStartOver<StoredRecord>(
      mode => database.transaction('devices', mode, { durability: 'strict' }), devicePartition, empty(),
      () => reportKioskException('window_error', new Error('Planning board outbox lost')), versionKey, { expand, cached: poll || cached?.version ? cached : undefined });
    if (reused) return value as OutboxData;
    const data = await expand(value);
    setStoredPlanningBoardOutboxRecords(data.operations.length > 0);
    for (const [siteKey, capacity] of Object.entries(data.resourceCapacity ?? {})) capacity.siteKey = siteKey;
    // Older seiban edits have no explicit process. Discard them before projection or replay.
    if (!data.operations.every(validProcess)) return commit();
    // Any commit writes a new marker. Without one, every poll would read the whole record again.
    if (versionLost) try { return await commit(); } catch { return data; }
    cached = invalid ? undefined : { version, data, readAt: Date.now() };
    return data;
  }
  // Keep later writes behind a commit even while its transaction is closed for retries.
  let writes = Promise.resolve();
  function commit(update?: (data: OutboxData) => void) {
    const pending = writes.then(() => save(update));
    writes = pending.then(() => undefined, () => undefined);
    return pending;
  }
  async function save(update?: (data: OutboxData) => void, checked = new Map<string, StoredRecord | string | undefined>()): Promise<OutboxData> {
    let unreadable: string | undefined;
    const tx = (await db).transaction('devices', 'readwrite', { durability: 'strict' });
    try {
      const marker = update && cached?.version ? await tx.store.get(versionKey) : undefined;
      const previous = cached?.version && cached.version === marker && !needsFullRead(cached) ? cached : undefined;
      const source = previous?.data ?? await unpack(await tx.store.get(devicePartition), async key => {
        if (checked.has(key)) return checked.get(key);
        try { return await tx.store.get(key); }
        catch (error) { if (isLost(error)) unreadable = key; throw error; }
      });
      const data = previous ? forUpdate(source) : source;
      for (const [siteKey, capacity] of Object.entries(data.resourceCapacity ?? {})) capacity.siteKey = siteKey;
      data.operations = data.operations.filter(validProcess);
      for (const item of data.operations) item.operatedAt ??= operationTime(item.stamp);
      update?.(data);
      pruneTestBars(data);
      const version = crypto.randomUUID();
      await tx.store.put(version, versionKey);
      await writeRecord(tx.store, devicePartition, data, source, writeSplitRecord);
      await tx.done;
      cached = { version, data, readAt: previous?.readAt ?? Date.now() };
      setStoredPlanningBoardOutboxRecords(data.operations.length > 0); changed(data);
      return data;
    } catch (error) {
      cached = undefined;
      try { tx.abort(); } catch { /* already aborted */ }
      await tx.done.catch(() => undefined);
      if (unreadable !== undefined) {
        // Only immutable board values survive the retry. Read the latest queue before applying update.
        checked.set(unreadable, confirmedLost.has(unreadable) ? undefined : await retryBoard(unreadable));
        return save(update, checked);
      }
      throw error;
    }
  }
  return { db, read, commit };
}
