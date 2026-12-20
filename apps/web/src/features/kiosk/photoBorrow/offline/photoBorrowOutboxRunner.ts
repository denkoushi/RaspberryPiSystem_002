import { isAxiosError } from 'axios';

import { getResolvedClientKey, photoBorrow } from '../../../../api/client';
import { getApiErrorMessage } from '../../../../api/errors';
import { isRetryableHttpError } from '../../../../lib/retryable-http-error';
import { isKioskOffline } from '../../connectivity/kioskConnectivityState';

import { photoBorrowOfflineQueueStore, resolvePhotoBorrowRecordId } from './photoBorrowOfflineQueueStore';
import { setStoredPhotoBorrowOutboxRecords } from './photoBorrowOutboxPresence';

import type { PhotoBorrowQueueRecord } from './photoBorrowOfflineQueueStore';
import type { PhotoBorrowPayload } from '../../../../api/domains/tools';

export const PHOTO_BORROW_OUTBOX_TIMEOUT_MS = 15_000;

export function isRetryablePhotoBorrowError(error: unknown) {
  return !(isAxiosError(error) && error.code === 'ERR_CANCELED') && isRetryableHttpError(error);
}

const offline = () => (typeof navigator !== 'undefined' && navigator.onLine === false) || isKioskOffline();

function send({ employeeTagUid, photoData, clientId, note }: PhotoBorrowPayload, idempotencyKey: string) {
  return photoBorrow({ employeeTagUid, photoData, clientId, note, idempotencyKey }, getResolvedClientKey(), {
    timeout: PHOTO_BORROW_OUTBOX_TIMEOUT_MS
  });
}

export function createPhotoBorrowOutboxRunner(store = photoBorrowOfflineQueueStore) {
  const listeners = new Set<(records: PhotoBorrowQueueRecord[]) => void>();
  const sentListeners = new Set<() => void>();
  let tail = Promise.resolve();
  function enqueue<T>(operation: () => Promise<T>) {
    const result = tail.then(operation);
    tail = result.then(() => undefined, () => undefined);
    return result;
  }

  async function put(record: Omit<PhotoBorrowQueueRecord, 'photoBytes'>) {
    const saved = await store.put(record);
    setStoredPhotoBorrowOutboxRecords(true);
    return saved;
  }

  async function refresh() {
    const records = await store.list();
    setStoredPhotoBorrowOutboxRecords(records.length > 0);
    listeners.forEach(listener => listener(records));
    return records;
  }

  async function drain() {
    if (offline()) return;
    // The shared store lists records in scannedAt order.
    for (const record of await refresh()) {
      if (offline()) break;
      if (record.status !== 'pending') continue;
      try {
        await send(record, record.clientRecordId);
      } catch (error) {
        if (isRetryablePhotoBorrowError(error)) break;
        if (!isAxiosError(error)) throw error;
        const status = error.response?.status;
        if (!status || status < 400 || status >= 500) throw error;
        const message = getApiErrorMessage(error, '', { responseOnly: true }).trim();
        await put({
          ...record, status: 'needs_check',
          message: message || '登録内容を確認してください'
        });
        await refresh();
        continue;
      }
      await store.remove(record.clientRecordId);
      sentListeners.forEach(listener => listener());
      await refresh();
    }
  }

  return {
    submit(input: PhotoBorrowPayload, scannedAt = new Date().toISOString()) {
      const clientRecordId = resolvePhotoBorrowRecordId(input.idempotencyKey);
      return enqueue(async () => {
        if (!offline()) {
          try {
            const loan = await send(input, clientRecordId);
            sentListeners.forEach(listener => listener());
            return { status: 'sent', loan } as const;
          } catch (error) {
            if (!isRetryablePhotoBorrowError(error)) throw error;
          }
        }
        const record = await put({ ...input, clientRecordId, scannedAt, status: 'pending' });
        await refresh();
        return { status: 'pending', record } as const;
      });
    },
    flush: () => enqueue(drain),
    refresh: () => enqueue(refresh),
    retry: (id: string) => enqueue(async () => {
      const record = (await store.list()).find(item => item.clientRecordId === id);
      if (record?.status !== 'needs_check') return;
      await put({ ...record, status: 'pending', message: undefined });
      await refresh();
      await drain();
    }),
    remove: (id: string) => enqueue(async () => {
      await store.remove(id);
      await refresh();
    }),
    subscribe(listener: (records: PhotoBorrowQueueRecord[]) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    onSent(listener: () => void) {
      sentListeners.add(listener);
      return () => { sentListeners.delete(listener); };
    }
  };
}

export const photoBorrowOutboxRunner = createPhotoBorrowOutboxRunner();
