import { openDB } from 'idb';

import { createReopeningDb } from '../../../lib/reopeningIndexedDb';

import type { DBSchema } from 'idb';

interface RecordDb<T> extends DBSchema {
  records: { key: string; value: T };
}
type Change<T> = { record: T | null; matches?: (current: T) => boolean };

export function createOfflineRecordStore<T>({ name, keyPath, orderBy, durable = false }: {
  name: string; keyPath: keyof T & string; orderBy: keyof T & string; durable?: boolean;
}) {
  const memory = new Map<string, T>();
  // Changes not yet committed to IndexedDB; a list() that read before them must not drop them.
  const unsaved = new Map<string, Change<T>>();
  let flushing = Promise.resolve();
  const withDb = createReopeningDb<RecordDb<T>>(async (release) => {
    if (typeof indexedDB === 'undefined') throw new Error('indexedDB unavailable');
    return openDB<RecordDb<T>>(name, 1, {
      upgrade(db) { db.createObjectStore('records', { keyPath }); },
      terminated: release
    });
  });
  async function commit(id: string, { record, matches }: Change<T>) {
    if (record) await withDb((db) => db.put('records', record));
    else if (!matches) await withDb((db) => db.delete('records', id));
    else {
      const tx = await withDb((db) => db.transaction('records', 'readwrite'));
      const current = await tx.store.get(id);
      if (current && matches(current)) await tx.store.delete(id);
      await tx.done;
    }
  }
  function settle(id: string, change: Change<T>) {
    if (unsaved.get(id) === change) unsaved.delete(id);
  }
  function flush() {
    flushing = flushing.then(async () => {
      for (const [id, change] of [...unsaved]) {
        if (unsaved.get(id) !== change) continue;
        try {
          await commit(id, change);
          settle(id, change);
        } catch {
          // Kept for the next flush. Stop here when storage cannot be opened, instead of trying once per change.
          try { await withDb(() => undefined); } catch { return; }
        }
      }
    });
    return flushing;
  }
  async function save(id: string, change: Change<T>) {
    unsaved.set(id, change);
    if (!durable) return flush();
    try { await commit(id, change); } finally { settle(id, change); }
  }
  return {
    async list(): Promise<T[]> {
      if (!durable && unsaved.size) await flush();
      try {
        const records = await withDb((db) => db.getAll('records'));
        memory.clear();
        records.forEach((record) => memory.set(String(record[keyPath]), record));
        unsaved.forEach(({ record }, id) => { if (record) memory.set(id, { ...record }); else memory.delete(id); });
      } catch (error) {
        if (durable) throw error;
      }
      return [...memory.values()].map((record) => ({ ...record }))
        .sort((a, b) => String(a[orderBy]).localeCompare(String(b[orderBy])));
    },
    async put(record: T) {
      const id = String(record[keyPath]);
      const copy = { ...record };
      memory.set(id, copy);
      await save(id, { record: copy });
    },
    async remove(id: string, matches?: (current: T) => boolean) {
      const current = memory.get(id);
      if (matches && current && !matches(current)) return;
      memory.delete(id);
      // Behind an unsaved put the stored row is stale: testing it could keep a row that was removed here.
      const pending = unsaved.get(id);
      await save(id, { record: null, matches: pending && !pending.matches ? undefined : matches });
    }
  };
}
