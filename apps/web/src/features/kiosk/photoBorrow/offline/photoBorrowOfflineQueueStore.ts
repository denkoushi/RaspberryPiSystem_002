import { createHaizenClientRecordId, createOfflineQueueStore } from '../../../mobile-placement/haizen/offline/haizenOfflineQueueStore';

import type { PhotoBorrowPayload } from '../../../../api/domains/tools';

export const PHOTO_BORROW_QUEUE_MAX_COUNT = 50;
export const PHOTO_BORROW_QUEUE_MAX_BYTES = 10 * 1024 * 1024;

export type PhotoBorrowQueueRecord = Omit<PhotoBorrowPayload, 'idempotencyKey'> & {
  clientRecordId: string;
  scannedAt: string;
  photoBytes: number;
  status: 'pending' | 'needs_check';
  message?: string;
};

export function resolvePhotoBorrowRecordId(key?: string) {
  return key && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)
    ? key : createHaizenClientRecordId();
}

export function createPhotoBorrowOfflineQueueStore() {
  const store = createOfflineQueueStore<PhotoBorrowQueueRecord>('kiosk-photo-borrow-offline-queue', true);
  return {
    list: store.list,
    remove: store.remove,
    async put({ clientRecordId, scannedAt, employeeTagUid, photoData, clientId, note, status, message }: Omit<PhotoBorrowQueueRecord, 'photoBytes'>) {
      const photoBytes = new TextEncoder().encode(photoData).length;
      const others = (await store.list()).filter(record => record.clientRecordId !== clientRecordId);
      if (others.length >= PHOTO_BORROW_QUEUE_MAX_COUNT ||
          others.reduce((total, record) => total + record.photoBytes, photoBytes) > PHOTO_BORROW_QUEUE_MAX_BYTES) {
        throw new Error('未送信の上限に達しました');
      }
      const record = { clientRecordId, scannedAt, employeeTagUid, photoData, clientId, note, photoBytes, status, message };
      await store.put(record);
      return record;
    }
  };
}

export const photoBorrowOfflineQueueStore = createPhotoBorrowOfflineQueueStore();
