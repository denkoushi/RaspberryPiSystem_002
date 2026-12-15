import { openDB, type IDBPDatabase } from 'idb';

import type { ShelfPick } from '../../../../api/domains/mobile-placement';

export type HaizenQueueRecord = ShelfPick & {
  clientRecordId: string;
  slipKind: 'manufacturing_order' | 'purchase_order';
  number: string;
  shelfCode: string;
  branchNo?: number;
  scannedAt: string;
  status: 'pending' | 'needs_check';
  message?: string;
};

interface OfflineQueueStore<T> {
  list(): Promise<T[]>;
  put(record: T): Promise<void>;
  remove(id: string): Promise<void>;
}

export type HaizenOfflineQueueStore = OfflineQueueStore<HaizenQueueRecord>;
type QueueDb<T> = IDBPDatabase<{ records: { key: string; value: T } }>;

export function createOfflineQueueStore<T extends Pick<HaizenQueueRecord, 'clientRecordId' | 'scannedAt'>>(
  name: string, durable = false
): OfflineQueueStore<T> {
  const memory = new Map<string, T>();
  let dbPromise: Promise<QueueDb<T>> | null = null;
  let memoryOnly = false;
  // Writes not yet committed to IndexedDB; a list() that read before them must not drop them (null = removed).
  const writing = new Map<string, T | null>();
  async function write(id: string, record: T | null, commit: (db: QueueDb<T>) => Promise<unknown>) {
    writing.set(id, record);
    try { await commit(await getDb()); } catch (error) {
      if (durable) throw error;
      memoryOnly = true;
    } finally {
      if (writing.get(id) === record) writing.delete(id);
    }
  }
  function getDb(): Promise<QueueDb<T>> {
    if (memoryOnly || typeof indexedDB === 'undefined') return Promise.reject(new Error('indexedDB unavailable'));
    dbPromise ??= openDB(name, 1, {
      upgrade(db) { db.createObjectStore('records', { keyPath: 'clientRecordId' }); }
    });
    return dbPromise;
  }
  return {
    async list() {
      try {
        const db = await getDb();
        const records = await db.getAll('records');
        memory.clear();
        records.forEach((record) => memory.set(record.clientRecordId, record));
        writing.forEach((record, id) => { if (record) memory.set(id, { ...record }); else memory.delete(id); });
      } catch (error) {
        if (durable) throw error;
        memoryOnly = true;
      }
      return [...memory.values()].map((record) => ({ ...record })).sort((a, b) => a.scannedAt.localeCompare(b.scannedAt));
    },
    async put(record) {
      memory.set(record.clientRecordId, { ...record });
      await write(record.clientRecordId, record, (db) => db.put('records', record));
    },
    async remove(id) {
      memory.delete(id);
      await write(id, null, (db) => db.delete('records', id));
    }
  };
}

export function createHaizenOfflineQueueStore(): HaizenOfflineQueueStore {
  return createOfflineQueueStore('haizen-offline-queue');
}

export function createHaizenClientRecordId(): string {
  try { return crypto.randomUUID(); } catch {
    // UUID v4 shape for browsers without randomUUID (including non-secure contexts).
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
      const value = Math.floor(Math.random() * 16);
      return (character === 'x' ? value : (value & 3) | 8).toString(16);
    });
  }
}

export const haizenOfflineQueueStore = createHaizenOfflineQueueStore();
