import { replaceEqualDeep } from '@tanstack/react-query';
import { openDB } from 'idb';

import { reportKioskException } from '../../errorTelemetry';
import { internPlanningBoard } from '../usePlanningBoardQueryData';

import { difference, restore } from './planningBoardDifference';
import OutboxCheckWorker from './planningBoardOutboxCheck.worker?worker&inline';
import { setStoredPlanningBoardOutboxRecords } from './planningBoardOutboxPresence';
import { pruneTestBars } from './planningBoardOutboxTestBars';
import { editTime } from './planningBoardResolution';
import { boardPrefix, isLost, OUTBOX_DB, readOrStartOver, readStored, retryLost, storedBoard } from './planningBoardStoredRead';

import type { Delta } from './planningBoardDifference';
import type { OutboxData, PairParts } from './planningBoardOutbox';
import type { GrindingPlanningBoardResponse as Board } from '@raspi-system/shared-types';
import type { DBSchema, IDBPDatabase, IDBPTransaction } from 'idb';

const empty = (): OutboxData => ({ sequence: 0, operations: [], bases: {} });
// Older tabs may write without changing the marker.
const FULL_READ_INTERVAL_MS = 300_000;
const WRITE_SPLIT_RECORD = true;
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
const records = new WeakMap<OutboxData, Split>();

function forUpdate({ bases, originals, ...rest }: OutboxData): OutboxData {
  // Boards are replaced on edit. Operations and settings are mutated in place.
  return { ...structuredClone(rest), bases: { ...bases }, ...(originals && { originals: { ...originals } }) };
}

function invalidRecord(value: unknown): value is string | unknown[] {
  return typeof value === 'string' || Array.isArray(value);
}

async function unpack(value: StoredRecord | string | undefined, get: (key: string) => ReturnType<Store['get']>,
  has: (key: string) => Promise<boolean>, latest?: OutboxData): Promise<OutboxData> {
  if (invalidRecord(value)) throw new Error('Invalid outbox');
  if (!value) return empty();
  if ('board' in value) throw new Error('Invalid outbox');
  if (!('format' in value)) {
    const groups: Record<string, Board>[] = [value.bases, value.originals ?? {}];
    for (const entries of groups) {
      for (const board of Object.values(entries ?? {})) if (Array.isArray(board?.items)) internPlanningBoard(board);
    }
    return value;
  }
  const { format, bases, originals, ...rest } = value;
  if (format !== 2) throw new Error('Unknown outbox format');
  const known = new Map(Array.from((latest && sources.get(latest))?.values() ?? [], ref => [ref.key, ref.board]));
  // A key always names the same board, so one this page already has only needs to be still stored.
  // Decoding it again would stop the screen, and whatever refers to the earlier copy would keep that one too.
  const loaded: Sources = new Map();
  for (const [key, board] of known) if (board && await has(key)) loaded.set(key, { key, board });
  const record = latest && records.get(latest);
  if (record && loaded.size === known.size && replaceEqualDeep(record, value) === record) return latest;
  const data: OutboxData = { ...rest, bases: {}, ...(originals && { originals: {} }) };
  const refs: Sources = new Map();
  for (const [name, entries] of Object.entries({ bases, originals })) {
    for (const [id, delta] of Object.entries<Delta>(entries ?? {})) {
      if (!loaded.has(delta.key)) {
        const record = await get(delta.key);
        const board = storedBoard(record);
        loaded.set(delta.key, { key: delta.key, board: board && (known.get(delta.key) ?? internPlanningBoard(board)) });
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
  records.set(data, value);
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
    records.set(data, record);
    await store.put(record, device);
  } else await store.put(data, device);
  for (const key of unused) if (key.startsWith(boardPrefix(device))) await store.delete(key);
}

export function openOutbox(devicePartition: string, changed: (data: OutboxData) => void,
  validProcess: (op: OutboxData['operations'][number]) => boolean, writeSplitRecord?: boolean) {
  let closed = false;
  let connection: Promise<IDBPDatabase<OutboxDB>> | undefined;
  function connect() {
    if (closed) return Promise.reject(new DOMException('The outbox is closed', 'InvalidStateError'));
    if (!connection) {
      const release = () => { if (connection === opening) connection = undefined; };
      const opening = openDB<OutboxDB>(OUTBOX_DB, 1, {
        upgrade(database) { if (!database.objectStoreNames.contains('devices')) database.createObjectStore('devices'); },
        // The browser can drop the connection. The next read or write opens another.
        terminated: release
      }).catch((error: unknown) => { release(); throw error; });
      connection = opening;
    }
    return connection;
  }
  async function begin<Mode extends 'readonly' | 'readwrite' = 'readonly'>(mode?: Mode, options?: IDBTransactionOptions) {
    const start = (database: IDBPDatabase<OutboxDB>) => ({ database, tx: database.transaction('devices', mode, options) });
    const opened = connect();
    const database = await opened;
    try { return start(database); }
    catch (error) {
      // The connection was dropped before `terminated` arrived. No transaction exists yet, so nothing can be applied twice.
      if (closed || !(error instanceof DOMException) || error.name !== 'InvalidStateError') throw error;
      if (connection === opened) connection = undefined;
      return start(await connect());
    }
  }
  async function close() {
    closed = true;
    (await connection?.catch(() => undefined))?.close();
  }
  const versionKey = 'outbox-version:' + devicePartition;
  let cached: { version: string | undefined; data: OutboxData; readAt: number } | undefined;
  let latest: OutboxData | undefined;
  const needsFullRead = ({ readAt }: { readAt: number }) => Math.abs(Date.now() - readAt) >= FULL_READ_INTERVAL_MS;
  // Board keys are immutable. Only a read that exhausted all retries can authorize skipping one.
  const confirmedLost = new Set<string>();
  // Boards a background check found damaged. The next full read reads them again instead of trusting the key.
  const damaged = new Set<string>();
  let checker: Worker | undefined;
  function checkBoards(data: OutboxData) {
    const keys = new Set<string>();
    sources.get(data)?.forEach(ref => { if (ref.board) keys.add(ref.key); });
    if (!keys.size || typeof Worker === 'undefined') return;
    checker?.terminate();
    checker = undefined;
    try {
      const worker = checker = new OutboxCheckWorker();
      const finish = () => { worker.terminate(); if (checker === worker) checker = undefined; };
      worker.onerror = worker.onmessageerror = finish;
      worker.onmessage = ({ data: lost }: MessageEvent<string[]>) => {
        finish();
        if (!Array.isArray(lost) || !lost.length) return;
        lost.forEach(key => damaged.add(key));
        cached = undefined;
      };
      worker.postMessage([...keys]);
    } catch { checker = undefined; /* Not available. The next full read checks again. */ }
  }
  async function retryBoard(key: string) {
    const retry = async () => readStored((await begin()).tx, key);
    const result = await retryLost<Awaited<ReturnType<typeof retry>>>({ lost: true }, retry);
    if (result.lost) confirmedLost.add(key);
    return result.value;
  }
  async function read(poll = true, retried = false): Promise<OutboxData> {
    const expired = !!cached && needsFullRead(cached);
    if (expired) cached = undefined;
    const { database, tx } = await begin('readonly', { durability: 'strict' });
    let first: typeof tx | undefined = tx;
    let invalid = false;
    let refused: unknown;
    async function expand(value: StoredRecord | string | undefined, store?: Pick<Store, 'get'> & { getKey(key: string): Promise<unknown> }) {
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
          const stored = await readStored((await begin()).tx, key);
          if (!stored.lost) return stored.value;
        }
        return retryBoard(key);
      }, async key => {
        if (damaged.delete(key)) return false;
        try { return await store?.getKey(key) !== undefined; }
        catch (error) {
          if (!isLost(error)) throw error;
          store = undefined;
          return false;
        }
      }, latest);
    }
    let stored;
    try {
      stored = await readOrStartOver<StoredRecord>(
        mode => {
          try {
            const opened = first ?? database.transaction('devices', mode, { durability: 'strict' });
            first = undefined;
            return opened;
          } catch (error) { refused = error; throw error; }
        }, devicePartition, empty(),
        () => reportKioskException('window_error', new Error('Planning board outbox lost')), versionKey, { expand, cached: poll || cached?.version ? cached : undefined });
    } catch (error) {
      // Dropped while waiting to read a damaged value again. No transaction was made, so start over once.
      if (retried || closed || error !== refused || !(error instanceof DOMException) || error.name !== 'InvalidStateError') throw error;
      return read(poll, true);
    }
    const { value, version, reused, versionLost } = stored;
    if (reused) return value as OutboxData;
    const data = await expand(value);
    if (expired) checkBoards(data);
    setStoredPlanningBoardOutboxRecords(data.operations.length > 0);
    for (const [siteKey, capacity] of Object.entries(data.resourceCapacity ?? {})) capacity.siteKey = siteKey;
    // Older seiban edits have no explicit process. Discard them before projection or replay.
    if (!data.operations.every(validProcess)) return commit();
    // Any commit writes a new marker. Without one, every poll would read the whole record again.
    if (versionLost) try { return await commit(); } catch { return data; }
    cached = invalid ? undefined : { version, data, readAt: Date.now() };
    latest = cached?.data;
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
    const expired = !!cached && needsFullRead(cached);
    const { tx } = await begin('readwrite', { durability: 'strict' });
    try {
      const marker = update && cached?.version ? await tx.store.get(versionKey) : undefined;
      const previous = cached?.version && cached.version === marker && !needsFullRead(cached) ? cached : undefined;
      const source = previous?.data ?? await unpack(await tx.store.get(devicePartition), async key => {
        if (checked.has(key)) return checked.get(key);
        try { return await tx.store.get(key); }
        catch (error) { if (isLost(error)) unreadable = key; throw error; }
      }, async key => {
        if (checked.has(key)) return checked.get(key) !== undefined;
        if (damaged.delete(key)) return false;
        try { return await tx.store.getKey(key) !== undefined; }
        catch (error) { if (isLost(error)) unreadable = key; throw error; }
      }, latest);
      const data = forUpdate(source);
      for (const [siteKey, capacity] of Object.entries(data.resourceCapacity ?? {})) capacity.siteKey = siteKey;
      data.operations = data.operations.filter(validProcess);
      for (const item of data.operations) item.operatedAt ??= editTime(item);
      update?.(data);
      pruneTestBars(data);
      const version = crypto.randomUUID();
      await tx.store.put(version, versionKey);
      await writeRecord(tx.store, devicePartition, data, source, writeSplitRecord);
      await tx.done;
      cached = { version, data, readAt: previous?.readAt ?? Date.now() };
      latest = data;
      if (expired) checkBoards(data);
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
  return { begin, close, read, commit };
}
