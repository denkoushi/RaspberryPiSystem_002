import { isAxiosError } from 'axios';

import { getResolvedClientKey, photoBorrow } from '../../../../api/client';
import { getApiErrorMessage } from '../../../../api/errors';
import { isKioskOffline } from '../../connectivity/kioskConnectivityState';
import { isRetryableLoanError } from '../../loan/offline/loanOutboxRunner';

import { photoBorrowOfflineQueueStore, resolvePhotoBorrowRecordId } from './photoBorrowOfflineQueueStore';
import { setStoredPhotoBorrowOutboxRecords } from './photoBorrowOutboxPresence';

import type { PhotoBorrowQueueRecord } from './photoBorrowOfflineQueueStore';
import type { PhotoBorrowPayload } from '../../../../api/domains/tools';

export const PHOTO_BORROW_OUTBOX_TIMEOUT_MS = 15_000;

const offline = () => (typeof navigator !== 'undefined' && navigator.onLine === false) || isKioskOffline();

function send({ employeeTagUid, photoData, clientId, note }: PhotoBorrowPayload, idempotencyKey: string) {
  return photoBorrow({ employeeTagUid, photoData, clientId, note, idempotencyKey }, getResolvedClientKey(), {
    timeout: PHOTO_BORROW_OUTBOX_TIMEOUT_MS
  });
}

export function createPhotoBorrowOutboxRunner(store = photoBorrowOfflineQueueStore) {
  const listeners = new Set<(records: PhotoBorrowQueueRecord[]) => void>();
  const sentListeners = new Set<() => void>();
  const inFlight = new Set<string>();
  let storageTail = Promise.resolve();
  let draining: Promise<void> | undefined;

  function withStorage<T>(operation: () => Promise<T>) {
    const result = storageTail.then(operation);
    storageTail = result.then(() => undefined, () => undefined);
    return result;
  }

  async function put(record: Omit<PhotoBorrowQueueRecord, 'photoBytes'>) {
    const saved = await store.put(record);
    setStoredPhotoBorrowOutboxRecords(true);
    return saved;
  }

  async function refreshUnlocked() {
    const records = await store.list();
    setStoredPhotoBorrowOutboxRecords(records.length > 0);
    listeners.forEach(listener => listener(records));
    return records;
  }

  async function drainLoop() {
    while (!offline()) {
      const next = await withStorage(async () => {
        const records = await refreshUnlocked();
        const candidate = records.find(item => item.status === 'pending' && !inFlight.has(item.clientRecordId));
        if (candidate) inFlight.add(candidate.clientRecordId);
        return candidate;
      });
      if (!next) break;
      try {
        await send(next, next.clientRecordId);
      } catch (error) {
        if (isRetryableLoanError(error)) {
          inFlight.delete(next.clientRecordId);
          break;
        }
        if (!isAxiosError(error)) {
          inFlight.delete(next.clientRecordId);
          throw error;
        }
        const status = error.response?.status;
        if (!status || status < 400 || status >= 500) {
          inFlight.delete(next.clientRecordId);
          throw error;
        }
        const message = getApiErrorMessage(error, '', { responseOnly: true }).trim();
        await withStorage(async () => {
          const current = (await store.list()).find(item => item.clientRecordId === next.clientRecordId);
          if (current) {
            await put({
              ...current, status: 'needs_check',
              message: message || '登録内容を確認してください'
            });
          }
          await refreshUnlocked();
        }).finally(() => {
          inFlight.delete(next.clientRecordId);
        });
        continue;
      }
      await withStorage(async () => {
        await store.remove(next.clientRecordId);
        await refreshUnlocked();
      }).finally(() => {
        inFlight.delete(next.clientRecordId);
      });
      sentListeners.forEach(listener => listener());
    }
  }

  function flush() {
    if (!draining) {
      draining = drainLoop().finally(() => {
        draining = undefined;
      });
    }
    return draining;
  }

  return {
    async submit(input: PhotoBorrowPayload, scannedAt = new Date().toISOString()) {
      const clientRecordId = resolvePhotoBorrowRecordId(input.idempotencyKey);
      if (!offline()) {
        try {
          const loan = await send(input, clientRecordId);
          sentListeners.forEach(listener => listener());
          return { status: 'sent', loan } as const;
        } catch (error) {
          if (!isRetryableLoanError(error)) throw error;
        }
      }
      return withStorage(async () => {
        const record = await put({ ...input, clientRecordId, scannedAt, status: 'pending' });
        await refreshUnlocked();
        return { status: 'pending', record } as const;
      });
    },
    flush,
    refresh: () => withStorage(refreshUnlocked),
    async retry(id: string) {
      const updated = await withStorage(async () => {
        const record = (await store.list()).find(item => item.clientRecordId === id);
        if (record?.status !== 'needs_check') return false;
        await put({ ...record, status: 'pending', message: undefined });
        await refreshUnlocked();
        return true;
      });
      if (updated) await flush();
    },
    remove: (id: string) => withStorage(async () => {
      await store.remove(id);
      await refreshUnlocked();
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
