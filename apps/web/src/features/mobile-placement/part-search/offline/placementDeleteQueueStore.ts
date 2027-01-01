import { createOfflineRecordStore } from '../../offline/offlineRecordStore';

import type { LocalPlacementRow } from '@raspi-system/slip-match-core';

export type PlacementDeleteRecord = {
  id: string;
  row: LocalPlacementRow;
  queuedAt: string;
  status: 'pending' | 'needs_check';
};

export interface PlacementDeleteQueueStore {
  subscribe(listener: () => void): () => void;
  list(): Promise<PlacementDeleteRecord[]>;
  put(record: PlacementDeleteRecord): Promise<void>;
  remove(id: string): Promise<void>;
}

export function createPlacementDeleteQueueStore(name = 'placement-delete-queue'): PlacementDeleteQueueStore {
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  const store = createOfflineRecordStore<PlacementDeleteRecord>({ name, keyPath: 'id', orderBy: 'queuedAt' });
  return {
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    list: store.list,
    async put(record) {
      await store.put(record);
      notify();
    },
    async remove(id) {
      await store.remove(id);
      notify();
    }
  };
}

export const placementDeleteQueueStore = createPlacementDeleteQueueStore();
