import { selfInspectionQueryKeys } from '../../api/queryKeys/selfInspection';

import { areRequiredSelfInspectionSlotsFilled } from './selfInspectionEntrySlots';
import { isSelfInspectionSessionSeedPending } from './selfInspectionSessionPlaceholder';

import type { SelfInspectionLotEntryDto, SelfInspectionSessionDetailDto } from './types';
import type { QueryClient } from '@tanstack/react-query';

/** 保存後に同一セッションの全 entryIndex キャッシュへ件数メタを同期する */
export function applySelfInspectionEntrySaveToSessionCache(
  previous: SelfInspectionSessionDetailDto | undefined,
  savedEntry: SelfInspectionLotEntryDto,
  queryEntryIndex: number | null | undefined,
  mode: 'operator' | 'inspector' = 'operator'
): SelfInspectionSessionDetailDto | undefined {
  if (!previous) {
    return previous;
  }

  const entryIndex = savedEntry.entryIndex;
  const focusedEntry = queryEntryIndex === entryIndex ? savedEntry : (previous.focusedEntry ?? null);
  if (mode === 'inspector') {
    // 検査員の保存応答で更新できるのは検査員 entry のみ。進捗や判定の集計は再取得で更新する。
    const entries = [
      ...previous.entries.filter((row) => row.entryIndex !== entryIndex),
      { ...savedEntry, values: [] }
    ].sort((left, right) => left.entryIndex - right.entryIndex);
    return { ...previous, entries, focusedEntry };
  }

  const hasIndex = previous.entries.some((row) => row.entryIndex === entryIndex);
  const entries = hasIndex
    ? previous.entries.map((row) =>
        row.entryIndex === entryIndex
          ? {
              ...row,
              id: savedEntry.id,
              updatedAt: savedEntry.updatedAt,
              persistenceStatus: savedEntry.persistenceStatus,
              createdByEmployeeId: savedEntry.createdByEmployeeId,
              createdByEmployeeNameSnapshot: savedEntry.createdByEmployeeNameSnapshot,
              measuringInstrumentId: savedEntry.measuringInstrumentId,
              measuringInstrumentManagementNumberSnapshot:
                savedEntry.measuringInstrumentManagementNumberSnapshot,
              measuringInstrumentNameSnapshot: savedEntry.measuringInstrumentNameSnapshot,
              measuringInstrumentTagUidSnapshot: savedEntry.measuringInstrumentTagUidSnapshot,
              instrumentUsages: savedEntry.instrumentUsages,
              values: []
            }
          : row
      )
    : [
        ...previous.entries,
        {
          id: savedEntry.id,
          entryIndex: savedEntry.entryIndex,
          entrySlotKind: savedEntry.entrySlotKind,
          entrySlotLabel: savedEntry.entrySlotLabel,
          persistenceStatus: savedEntry.persistenceStatus,
              createdByEmployeeId: savedEntry.createdByEmployeeId,
              createdByEmployeeNameSnapshot: savedEntry.createdByEmployeeNameSnapshot,
              measuringInstrumentId: savedEntry.measuringInstrumentId,
              measuringInstrumentManagementNumberSnapshot:
                savedEntry.measuringInstrumentManagementNumberSnapshot,
              measuringInstrumentNameSnapshot: savedEntry.measuringInstrumentNameSnapshot,
              measuringInstrumentTagUidSnapshot: savedEntry.measuringInstrumentTagUidSnapshot,
              instrumentUsages: savedEntry.instrumentUsages,
              createdAt: savedEntry.createdAt,
          updatedAt: savedEntry.updatedAt,
          values: []
        }
      ].sort((left, right) => left.entryIndex - right.entryIndex);

  const completedEntryCount = entries.filter((entry) => entry.persistenceStatus !== 'draft').length;
  const previousFocusedPendingCount =
    previous.focusedEntry?.entryIndex === entryIndex && previous.focusedEntry.persistenceStatus !== 'draft'
      ? previous.focusedEntry.values.filter((value) => value.reviewStatus === 'PENDING').length
      : 0;
  const savedPendingCount =
    savedEntry.persistenceStatus !== 'draft'
      ? savedEntry.values.filter((value) => value.reviewStatus === 'PENDING').length
      : 0;
  const pendingReviewCount = Math.max(
    0,
    (previous.pendingReviewCount ?? 0) - previousFocusedPendingCount + savedPendingCount
  );

  const nextSessionForStatus = {
    ...previous,
    entries,
    completedEntryCount,
    pendingReviewCount,
    focusedEntry
  };
  const hasAnyLotEntry = entries.length > 0;
  const status = previous.completedAt
    ? 'completed'
    : !hasAnyLotEntry
      ? 'not_started'
      : completedEntryCount > 0 &&
          pendingReviewCount > 0 &&
          areRequiredSelfInspectionSlotsFilled(nextSessionForStatus)
        ? 'review_pending'
        : 'in_progress';

  return {
    ...previous,
    entries,
    completedEntryCount,
    pendingReviewCount,
    status,
    focusedEntry
  };
}

export function patchSelfInspectionSessionCachesAfterEntrySave(
  queryClient: QueryClient,
  sessionId: string,
  savedEntry: SelfInspectionLotEntryDto,
  mode: 'operator' | 'inspector' = 'operator',
  partition?: string
): boolean {
  const queries = queryClient.getQueryCache().findAll({
    queryKey: mode === 'inspector'
      ? selfInspectionQueryKeys.inspectorSessionEntriesAll(sessionId)
      : selfInspectionQueryKeys.sessionEntriesAll(sessionId)
  });

  let needsApprovalStateRefresh = false;
  for (const query of queries) {
    if (query.queryKey[3] !== partition) continue;
    // 仮表示中の entry はサーバー取得で置き換えるまで触らない（取得完了を書き込み再開の合図にするため）。
    if (isSelfInspectionSessionSeedPending(query.state) || (partition && query.state.dataUpdatedAt === 0)) continue;
    const keyEntryIndex = query.queryKey[2];
    const queryEntryIndex =
      typeof keyEntryIndex === 'number' && Number.isFinite(keyEntryIndex) ? keyEntryIndex : null;
    queryClient.setQueryData<SelfInspectionSessionDetailDto>(query.queryKey, (previous) => {
      if (savedEntry.persistenceStatus === 'confirmed' && previous?.recordApprovalWorkflowStartedAt &&
          !previous.recordApprovalRequiredAt) {
        needsApprovalStateRefresh = true;
      }
      return applySelfInspectionEntrySaveToSessionCache(previous, savedEntry, queryEntryIndex, mode);
    });
  }

  if (!partition && queries.length === 0) {
    queryClient.setQueryData<SelfInspectionSessionDetailDto>(
      mode === 'inspector'
        ? selfInspectionQueryKeys.inspectorSession(sessionId, savedEntry.entryIndex)
        : selfInspectionQueryKeys.session(sessionId, savedEntry.entryIndex),
      (previous) => applySelfInspectionEntrySaveToSessionCache(previous, savedEntry, savedEntry.entryIndex, mode)
    );
  }
  return needsApprovalStateRefresh;
}
