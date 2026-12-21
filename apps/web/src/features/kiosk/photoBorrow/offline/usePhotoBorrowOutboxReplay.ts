import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';

import { toolsQueryKeys } from '../../../../api/queryKeys/tools';
import { isKioskOffline, subscribeKioskOffline } from '../../connectivity/kioskConnectivityState';
import { usePlanningBoardOfflineConfig } from '../../grindingPlanningBoard/offline/usePlanningBoardOfflineConfig';

import { hasStoredPhotoBorrowOutboxRecords, subscribePhotoBorrowOutboxPresence } from './photoBorrowOutboxPresence';
import { photoBorrowOutboxRunner } from './photoBorrowOutboxRunner';

export function usePhotoBorrowOutboxReplay() {
  const queryClient = useQueryClient();
  const { localOperationEnabled } = usePlanningBoardOfflineConfig();
  const hasStoredRecords = useSyncExternalStore(subscribePhotoBorrowOutboxPresence, hasStoredPhotoBorrowOutboxRecords);
  const active = localOperationEnabled || hasStoredRecords;
  useEffect(() => {
    if (!active) return;
    const off = photoBorrowOutboxRunner.onSent(() => {
      void queryClient.invalidateQueries({ queryKey: toolsQueryKeys.loansAll });
    });
    const flush = () => {
      void photoBorrowOutboxRunner.flush().catch(error => console.warn('Photo borrow offline replay failed', error));
    };
    let wasOffline = isKioskOffline();
    const unsubscribe = subscribeKioskOffline(() => {
      const offline = isKioskOffline();
      if (wasOffline && !offline) flush();
      wasOffline = offline;
    });
    flush();
    const timer = window.setInterval(flush, 30_000);
    window.addEventListener('online', flush);
    return () => {
      unsubscribe();
      off();
      window.clearInterval(timer);
      window.removeEventListener('online', flush);
    };
  }, [active, queryClient]);
}
