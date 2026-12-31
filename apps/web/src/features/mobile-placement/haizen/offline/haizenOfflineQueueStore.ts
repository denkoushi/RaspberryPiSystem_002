import { createOfflineRecordStore } from '../../offline/offlineRecordStore';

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

export function createOfflineQueueStore<T extends Pick<HaizenQueueRecord, 'clientRecordId' | 'scannedAt'>>(
  name: string, durable = false
): OfflineQueueStore<T> {
  return createOfflineRecordStore<T>({ name, keyPath: 'clientRecordId', orderBy: 'scannedAt', durable });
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
