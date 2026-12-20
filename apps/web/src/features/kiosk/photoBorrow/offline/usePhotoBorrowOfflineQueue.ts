import { useEffect, useState, useSyncExternalStore } from 'react';

import { hasStoredPhotoBorrowOutboxRecords, subscribePhotoBorrowOutboxPresence } from './photoBorrowOutboxPresence';
import { photoBorrowOutboxRunner } from './photoBorrowOutboxRunner';

import type { PhotoBorrowQueueRecord } from './photoBorrowOfflineQueueStore';

export function usePhotoBorrowOfflineQueue(enabled: boolean) {
  const [records, setRecords] = useState<PhotoBorrowQueueRecord[]>([]);
  const hasStoredRecords = useSyncExternalStore(subscribePhotoBorrowOutboxPresence, hasStoredPhotoBorrowOutboxRecords);
  const active = enabled || hasStoredRecords;
  useEffect(() => {
    if (!active) return;
    const off = photoBorrowOutboxRunner.subscribe(setRecords);
    void photoBorrowOutboxRunner.refresh().catch(error => console.warn('Photo borrow queue unavailable', error));
    return off;
  }, [active]);
  return {
    pending: active ? records.filter(record => record.status === 'pending') : [],
    needsCheck: active ? records.filter(record => record.status === 'needs_check') : []
  };
}
