import { useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { useCallback, useEffect, useRef } from 'react';

import {
  useKioskProductionScheduleSearchState,
  useUpdateKioskProductionScheduleSearchState
} from '../../../api/hooks';
import { productionScheduleQueryKeys } from '../../../api/queryKeys/productionSchedule';

import { normalizeHistoryList } from './useProductionScheduleQueryParams';

export type KioskSharedSearchHistoryOperation = { type: 'add' | 'remove'; value: string };

export const SHARED_HISTORY_MAX_RETRIES = 2;

export function applySharedHistoryOperation(history: string[], operation: KioskSharedSearchHistoryOperation) {
  const current = normalizeHistoryList(history);
  return operation.type === 'add'
    ? normalizeHistoryList([operation.value, ...current])
    : current.filter((item) => item !== operation.value);
}

/**
 * 生産スケジュールの共有 search-state（履歴のみサーバ永続）の読み取りと書き込み。
 * 手動順番ページの {@link useSharedSearchHistory} と同じ If-Match / 409 収束を、URL 状態なしで使う。
 */
export function useKioskSharedSearchHistoryActions(options?: {
  pauseRefetch?: boolean;
  refetchIntervalMs?: number | false;
}) {
  const queryClient = useQueryClient();
  const searchStateQuery = useKioskProductionScheduleSearchState({
    pauseRefetch: options?.pauseRefetch,
    refetchIntervalMs: options?.refetchIntervalMs
  });
  const updateMutation = useUpdateKioskProductionScheduleSearchState();
  const etagRef = useRef<string | null>(null);

  useEffect(() => {
    const etag = searchStateQuery.data?.etag ?? null;
    if (etag) {
      etagRef.current = etag;
    }
  }, [searchStateQuery.data?.etag]);

  const sharedHistory = normalizeHistoryList(searchStateQuery.data?.state?.history ?? []);

  const writeHistory = useCallback(
    async (nextHistory: string[], operation: KioskSharedSearchHistoryOperation, attempt = 0): Promise<void> => {
      if (!etagRef.current) {
        await searchStateQuery.refetch();
      }
      const ifMatch = etagRef.current;
      if (!ifMatch) {
        return;
      }

      try {
        const result = await updateMutation.mutateAsync({
          state: { history: nextHistory },
          ifMatch
        });
        if (result.etag) {
          etagRef.current = result.etag;
        }
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.searchStateAll }),
          queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.progressOverviewAll })
        ]).catch(() => {});
      } catch (error) {
        if (isAxiosError(error) && error.response?.status === 409 && attempt < SHARED_HISTORY_MAX_RETRIES) {
          const details = (error.response?.data?.details ?? {}) as {
            state?: { history?: string[] };
            updatedAt?: string | null;
            etag?: string | null;
          };
          const rebasedHistory = applySharedHistoryOperation(details.state?.history ?? [], operation);
          if (details.etag) {
            etagRef.current = details.etag;
          }
          await writeHistory(rebasedHistory, operation, attempt + 1);
          return;
        }
        throw error;
      }
    },
    [queryClient, searchStateQuery, updateMutation]
  );

  const addSeibanToHistory = useCallback(
    async (fseiban: string) => {
      const trimmed = fseiban.trim();
      if (!trimmed.length) {
        return;
      }
      const { data: fresh } = await searchStateQuery.refetch();
      if (fresh?.etag) {
        etagRef.current = fresh.etag;
      }
      const operation = { type: 'add', value: trimmed } as const;
      await writeHistory(applySharedHistoryOperation(fresh?.state?.history ?? [], operation), operation);
    },
    [searchStateQuery, writeHistory]
  );

  const removeSeibanFromHistory = useCallback(
    async (fseiban: string) => {
      const { data: fresh } = await searchStateQuery.refetch();
      if (fresh?.etag) {
        etagRef.current = fresh.etag;
      }
      const operation = { type: 'remove', value: fseiban } as const;
      await writeHistory(applySharedHistoryOperation(fresh?.state?.history ?? [], operation), operation);
    },
    [searchStateQuery, writeHistory]
  );

  return {
    sharedHistory,
    searchStateQuery,
    historyWriting: updateMutation.isPending,
    addSeibanToHistory,
    removeSeibanFromHistory
  };
}
