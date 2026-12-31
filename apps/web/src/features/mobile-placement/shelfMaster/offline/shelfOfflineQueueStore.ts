import { createOfflineRecordStore } from '../../offline/offlineRecordStore';

export type ShelfQueueRecord = {
  id: string;
  shelfCodeRaw: string;
  displayLabel: string | null;
  photo: { contentType: 'image/jpeg'; dataBase64: string };
  createdAt: string;
  stage: 'unregistered' | 'registered';
  status: 'pending' | 'needs_check';
  message?: string;
};

export interface ShelfOfflineQueueStore {
  list(): Promise<ShelfQueueRecord[]>;
  put(record: ShelfQueueRecord): Promise<void>;
  remove(id: string): Promise<void>;
}

export function createShelfOfflineQueueStore(): ShelfOfflineQueueStore {
  return createOfflineRecordStore<ShelfQueueRecord>({ name: 'shelf-offline-queue', keyPath: 'id', orderBy: 'createdAt' });
}

export function createShelfClientRecordId(): string {
  try { return crypto.randomUUID(); } catch {
    // UUID v4 shape for browsers without randomUUID (including non-secure contexts).
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
      const value = Math.floor(Math.random() * 16);
      return (character === 'x' ? value : (value & 3) | 8).toString(16);
    });
  }
}

export const shelfOfflineQueueStore = createShelfOfflineQueueStore();
