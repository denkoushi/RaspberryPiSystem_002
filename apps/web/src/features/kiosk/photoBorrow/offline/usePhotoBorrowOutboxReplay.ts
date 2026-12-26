import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';

import { toolsQueryKeys } from '../../../../api/queryKeys/tools';
import { usePlanningBoardOfflineConfig } from '../../grindingPlanningBoard/offline/usePlanningBoardOfflineConfig';
import { startOutboxReplayTriggers } from '../../outboxReplayTriggers';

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
    const stop = startOutboxReplayTriggers(flush);
    return () => {
      stop();
      off();
    };
  }, [active, queryClient]);
}
