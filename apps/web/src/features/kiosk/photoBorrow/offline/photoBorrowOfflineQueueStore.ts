import { createOfflineQueueStore } from '../../../mobile-placement/haizen/offline/haizenOfflineQueueStore';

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

function createPhotoBorrowUuidV4(): string {
  try {
    return crypto.randomUUID();
  } catch {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
}

export function resolvePhotoBorrowRecordId(key?: string) {
  return key && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)
    ? key : createPhotoBorrowUuidV4();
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
