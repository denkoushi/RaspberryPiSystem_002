import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { purgeLeaderboardBoardCacheForScheduleRow } from '../../features/kiosk/leaderOrderBoard/cache/purgeLeaderboardBoardCacheForScheduleRow';
import { patchSelfInspectionSessionCachesAfterEntrySave } from '../../features/part-measurement/mergeSelfInspectionSessionAfterEntrySave';
import {
  isSelfInspectionSessionSeedPending,
  resolveSelfInspectionSessionPlaceholderData,
  resolveSelfInspectionUnsavedEntryInitialData
} from '../../features/part-measurement/selfInspectionSessionPlaceholder';
import { tabletQuery, useTabletInspection } from '../../features/part-measurement/tabletInspectionContext';
import { isRetryableHttpError } from '../../lib/retryable-http-error';
import { useMountedRef } from '../../lib/useMountedRef';
import {
  resolveOrCreateSelfInspectionSession,
  listSelfInspectionSessions,
  listSelfInspectionOutOfToleranceReviews,
  listSelfInspectionRecordApprovals,
  getSelfInspectionRecordApprovalSession,
  getSelfInspectionSession,
  getSelfInspectionInspectorMeasurementSession,
  createSelfInspectionEntry,
  updateSelfInspectionEntry,
  upsertSelfInspectionDraftEntry,
  createSelfInspectionInspectorEntry,
  updateSelfInspectionInspectorEntry,
  saveSelfInspectionInspectorJudgements,
  completeSelfInspectionSession,
  approveSelfInspectionOutOfToleranceReview,
  approveSelfInspectionRecordApproval,
  getSelfInspectionRegistrationPolicy,
  updateSelfInspectionRegistrationPolicy,
  resolveSelfInspectionRecordApprovalApprover,
  authenticateSelfInspectionMeasurementActor,
  verifyKioskSelfInspectionRecordApprovalAccessPassword,
  resetSelfInspectionSession,
  invalidateSelfInspectionItem,
  listSelfInspectionInvalidations,
  getSelfInspectionInvalidation
} from '../client';
import { isNotFoundQueryError } from '../isNotFoundQueryError';
import { productionScheduleQueryKeys } from '../queryKeys/productionSchedule';
import { selfInspectionQueryKeys } from '../queryKeys/selfInspection';

import type { SelfInspectionSessionDetailDto, SelfInspectionStatus } from '../../features/part-measurement/types';
import type { ProductionSchedulePlant } from '@raspi-system/shared-types';

export function useSelfInspectionSessions(
  params?: {
    productNo?: string;
    resourceCd?: string;
    processGroup?: 'cutting' | 'grinding';
    plant?: ProductionSchedulePlant;
    status?: SelfInspectionStatus;
  },
  options?: { enabled?: boolean; pauseRefetch?: boolean; refetchIntervalMs?: number | false }
) {
  const interval =
    options?.pauseRefetch ? false : (options?.refetchIntervalMs !== undefined ? options.refetchIntervalMs : 30000);
  const tablet = useTabletInspection();
  const scope = params?.plant ? tablet : undefined;
  const query = useQuery({
    ...tabletQuery(useQueryClient(), selfInspectionQueryKeys.sessions(params), () => listSelfInspectionSessions(params),
      scope, params?.status === 'in_progress' || params?.status === 'review_pending'
        ? { kind: 'list', status: params.status, resourceCd: params.resourceCd } : undefined),
    placeholderData: (previousData) => scope ? undefined : previousData,
    refetchInterval: interval,
    enabled: options?.enabled ?? true
  });
  return scope?.data.revoked(query.error) ? { ...query, data: undefined } : query;
}

export function useSelfInspectionInvalidations(
  params?: Parameters<typeof listSelfInspectionInvalidations>[0],
  options?: { enabled?: boolean; refetchIntervalMs?: number | false }
) {
  return useQuery({
    queryKey: selfInspectionQueryKeys.invalidations(params),
    queryFn: () => listSelfInspectionInvalidations(params),
    refetchInterval: options?.refetchIntervalMs ?? 30000,
    enabled: options?.enabled ?? true
  });
}

export function useSelfInspectionInvalidation(
  id: string | null | undefined,
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: selfInspectionQueryKeys.invalidation(id),
    queryFn: () => getSelfInspectionInvalidation(id!),
    enabled: Boolean(id) && (options?.enabled ?? true)
  });
}

export function useInvalidateSelfInspectionItem() {
  const queryClient = useQueryClient();
  const scope = useTabletInspection();
  return useMutation({
    mutationFn: (payload: Parameters<typeof invalidateSelfInspectionItem>[0]) =>
      invalidateSelfInspectionItem(payload),
    onSuccess: async (invalidation) => {
      if (scope && invalidation.sessionId) scope.data.clearTabletSession(scope, queryClient, invalidation.sessionId);
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionsAll });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionAll });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.inspectorSessionAll });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.recordApprovalsAll });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.recordApprovalSessionAll });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.invalidationsAll });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.invalidationAll });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.outOfToleranceReviewsAll });
      // 永続snapshotを先に破棄し、直後の再取得が削除前キャッシュをhydrateしないようにする。
      await purgeLeaderboardBoardCacheForScheduleRow(invalidation.scheduleRowId);
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.scheduleAll });
    }
  });
}

export function useSelfInspectionOutOfToleranceReviews(options?: { plant?: ProductionSchedulePlant; enabled?: boolean; refetchIntervalMs?: number | false }) {
  return useQuery({
    queryKey: options?.plant
      ? [...selfInspectionQueryKeys.outOfToleranceReviewsAll, options.plant]
      : selfInspectionQueryKeys.outOfToleranceReviewsAll,
    queryFn: () => listSelfInspectionOutOfToleranceReviews(options?.plant),
    refetchInterval: options?.refetchIntervalMs ?? 30000,
    enabled: options?.enabled ?? true
  });
}

export function useSelfInspectionRegistrationPolicy(options?: {
  enabled?: boolean;
  refetchIntervalMs?: number | false;
}) {
  return useQuery({
    queryKey: selfInspectionQueryKeys.registrationPolicyAll,
    queryFn: () => getSelfInspectionRegistrationPolicy(),
    refetchInterval: options?.refetchIntervalMs ?? 30000,
    enabled: options?.enabled ?? true
  });
}

export function useUpdateSelfInspectionRegistrationPolicy() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof updateSelfInspectionRegistrationPolicy>[0]) =>
      updateSelfInspectionRegistrationPolicy(payload),
    onSuccess: (policy) => {
      queryClient.setQueryData(selfInspectionQueryKeys.registrationPolicyAll, policy);
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.registrationPolicyAll });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.recordApprovalsAll });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.recordApprovalSessionAll });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionAll });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionsAll });
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.leaderboardDecorationsAll });
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.scheduleAll });
    }
  });
}

export function useSelfInspectionRecordApprovals(
  params?: Parameters<typeof listSelfInspectionRecordApprovals>[0],
  options?: { enabled?: boolean; refetchIntervalMs?: number | false }
) {
  return useQuery({
    queryKey: selfInspectionQueryKeys.recordApprovals(params),
    queryFn: () => listSelfInspectionRecordApprovals(params),
    refetchInterval: options?.refetchIntervalMs ?? 30000,
    enabled: options?.enabled ?? true
  });
}

export function useSelfInspectionRecordApprovalSession(
  sessionId: string | null | undefined,
  options?: { enabled?: boolean; refetchIntervalMs?: number | false }
) {
  return useQuery({
    queryKey: selfInspectionQueryKeys.recordApprovalSession(sessionId),
    queryFn: () => getSelfInspectionRecordApprovalSession(sessionId!),
    refetchInterval: options?.refetchIntervalMs ?? false,
    enabled: Boolean(sessionId) && (options?.enabled ?? true)
  });
}

export function useSelfInspectionSession(
  sessionId?: string | null,
  options?: { enabled?: boolean; entryIndex?: number }
) {
  const queryClient = useQueryClient();
  const entryIndex = options?.entryIndex;
  const scope = useTabletInspection();
  const resolveUnsavedEntryInitial = () =>
    resolveSelfInspectionUnsavedEntryInitialData(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: selfInspectionQueryKeys.sessionEntriesAll(sessionId) })
        .filter(query => query.queryKey[3] === (scope && scope.data.tabletPartition(scope)))
        .map((query) => ({
          data: query.state.data as SelfInspectionSessionDetailDto | undefined,
          updatedAt: query.state.dataUpdatedAt
        })),
      sessionId,
      entryIndex
    );
  const source = tabletQuery(queryClient, selfInspectionQueryKeys.session(sessionId!, entryIndex),
    () => getSelfInspectionSession(sessionId!, { entryIndex }), scope,
    { kind: 'session', id: sessionId!, entryIndex: entryIndex ?? 0, inspector: false });
  const query = useQuery({
    ...source,
    initialData: () => resolveUnsavedEntryInitial()?.data,
    // 元キャッシュの取得時刻を引き継ぎ、staleとしてマウント時に裏で再取得させる。
    initialDataUpdatedAt: () => resolveUnsavedEntryInitial()?.updatedAt,
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[3] === (scope && scope.data.tabletPartition(scope))
        ? resolveSelfInspectionSessionPlaceholderData(previousData, sessionId) : undefined,
    // 404(消えた古い記録)はやり直しても見つからないので、すぐ失敗として返す。それ以外は既定のやり直しのまま。
    retry: (failureCount, error) => {
      if (isNotFoundQueryError(error) || scope?.data.revoked(error)) return false;
      const fallback = queryClient.getDefaultOptions().queries?.retry ?? 3;
      if (typeof fallback === 'function') return fallback(failureCount, error);
      return typeof fallback === 'number' ? failureCount < fallback : fallback;
    },
    enabled: (options?.enabled ?? true) && Boolean(sessionId)
  });
  const isSeedPending =
    !query.isPlaceholderData && isSelfInspectionSessionSeedPending(queryClient.getQueryState(source.queryKey));
  return { ...query, data: scope?.data.revoked(query.error) ? undefined : query.data, isSeedPending };
}

export function useSelfInspectionInspectorMeasurementSession(
  sessionId?: string | null,
  options?: { enabled?: boolean; entryIndex?: number }
) {
  const entryIndex = options?.entryIndex;
  const scope = useTabletInspection();
  const query = useQuery({
    ...tabletQuery(useQueryClient(), selfInspectionQueryKeys.inspectorSession(sessionId!, entryIndex),
      () => getSelfInspectionInspectorMeasurementSession(sessionId!, { entryIndex }), scope,
      { kind: 'session', id: sessionId!, entryIndex: entryIndex ?? 0, inspector: true }),
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[3] === (scope && scope.data.tabletPartition(scope))
        ? resolveSelfInspectionSessionPlaceholderData(previousData, sessionId) : undefined,
    enabled: (options?.enabled ?? true) && Boolean(sessionId)
  });
  return scope?.data.revoked(query.error) ? { ...query, data: undefined } : query;
}

export function useResolveSelfInspectionSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Parameters<typeof resolveOrCreateSelfInspectionSession>[0]) => resolveOrCreateSelfInspectionSession(body),
    onSuccess: (session) => {
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionsAll });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionEntriesAll(session.id) });
    }
  });
}

export function useAuthenticateSelfInspectionMeasurementActor() {
  return useMutation({
    mutationFn: ({
      sessionId,
      body
    }: {
      sessionId: string;
      body: Parameters<typeof authenticateSelfInspectionMeasurementActor>[1];
    }) => authenticateSelfInspectionMeasurementActor(sessionId, body)
  });
}

/**
 * 通信が切れると、保存が入ったかどうかが分からず、端末の版も古いままで以後 409 になる。同じ内容を送り直して版を受け取る。
 * 画面に居る間は3回で失敗を見せる。離れた後は見せる所が無く、記録の抜けに気づけないので、届くまで続ける。
 */
function useResendEntry() {
  const mounted = useMountedRef();
  return (failureCount: number, error: unknown) =>
    (!mounted.current || failureCount < 3) && isRetryableHttpError(error);
}

/** 既定の 'online' では、ブラウザーが「つながっていない」と判断すると保存が止まったまま戻らず、入力画面が押せない。常に送って失敗を返させる。 */
const SAVE_NETWORK_MODE = { networkMode: 'always' } as const;

export function useCreateSelfInspectionEntry() {
  const queryClient = useQueryClient();
  const scope = useTabletInspection();
  return useMutation({
    mutationFn: ({ sessionId, body }: { sessionId: string; body: Parameters<typeof createSelfInspectionEntry>[1] }) =>
      createSelfInspectionEntry(sessionId, body),
    ...SAVE_NETWORK_MODE,
    retry: useResendEntry(),
    onSuccess: (entry, variables) => {
      const needsApprovalStateRefresh = patchSelfInspectionSessionCachesAfterEntrySave(queryClient, variables.sessionId, entry, 'operator', scope && scope.data.tabletPartition(scope));
      if (scope) scope.data.saveTabletEntry(scope, variables.sessionId, entry, false);
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.inspectorSessionEntriesAll(variables.sessionId) });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionsAll });
      if (needsApprovalStateRefresh) {
        return queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionEntriesAll(variables.sessionId) });
      }
    }
  });
}

export function useUpsertSelfInspectionDraftEntry() {
  const queryClient = useQueryClient();
  const scope = useTabletInspection();
  return useMutation({
    mutationFn: ({
      sessionId,
      body
    }: {
      sessionId: string;
      body: Parameters<typeof upsertSelfInspectionDraftEntry>[1];
    }) => upsertSelfInspectionDraftEntry(sessionId, body),
    ...SAVE_NETWORK_MODE,
    retry: useResendEntry(),
    onSuccess: (entry, variables) => {
      patchSelfInspectionSessionCachesAfterEntrySave(queryClient, variables.sessionId, entry, 'operator', scope && scope.data.tabletPartition(scope));
      if (scope) scope.data.saveTabletEntry(scope, variables.sessionId, entry, false);
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.inspectorSessionEntriesAll(variables.sessionId) });
    }
  });
}

export function useUpdateSelfInspectionEntry() {
  const queryClient = useQueryClient();
  const scope = useTabletInspection();
  return useMutation({
    mutationFn: ({
      sessionId,
      entryId,
      body
    }: {
      sessionId: string;
      entryId: string;
      body: Parameters<typeof updateSelfInspectionEntry>[2];
    }) => updateSelfInspectionEntry(sessionId, entryId, body),
    ...SAVE_NETWORK_MODE,
    retry: useResendEntry(),
    onSuccess: (entry, variables) => {
      const needsApprovalStateRefresh = patchSelfInspectionSessionCachesAfterEntrySave(queryClient, variables.sessionId, entry, 'operator', scope && scope.data.tabletPartition(scope));
      if (scope) scope.data.saveTabletEntry(scope, variables.sessionId, entry, false);
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.inspectorSessionEntriesAll(variables.sessionId) });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionsAll });
      if (needsApprovalStateRefresh) {
        return queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionEntriesAll(variables.sessionId) });
      }
    }
  });
}

export function useCreateSelfInspectionInspectorEntry() {
  const queryClient = useQueryClient();
  const scope = useTabletInspection();
  return useMutation({
    mutationFn: ({
      sessionId,
      body
    }: {
      sessionId: string;
      body: Parameters<typeof createSelfInspectionInspectorEntry>[1];
    }) => createSelfInspectionInspectorEntry(sessionId, body),
    ...SAVE_NETWORK_MODE,
    onSuccess: (entry, variables) => {
      patchSelfInspectionSessionCachesAfterEntrySave(queryClient, variables.sessionId, entry, 'inspector', scope && scope.data.tabletPartition(scope));
      if (scope) scope.data.saveTabletEntry(scope, variables.sessionId, entry, true);
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.inspectorSessionEntriesAll(variables.sessionId) });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.recordApprovalsAll });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.recordApprovalSession(variables.sessionId) });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionsAll });
    }
  });
}

export function useUpdateSelfInspectionInspectorEntry() {
  const queryClient = useQueryClient();
  const scope = useTabletInspection();
  return useMutation({
    mutationFn: ({
      sessionId,
      entryId,
      body
    }: {
      sessionId: string;
      entryId: string;
      body: Parameters<typeof updateSelfInspectionInspectorEntry>[2];
    }) => updateSelfInspectionInspectorEntry(sessionId, entryId, body),
    ...SAVE_NETWORK_MODE,
    onSuccess: (entry, variables) => {
      patchSelfInspectionSessionCachesAfterEntrySave(queryClient, variables.sessionId, entry, 'inspector', scope && scope.data.tabletPartition(scope));
      if (scope) scope.data.saveTabletEntry(scope, variables.sessionId, entry, true);
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.inspectorSessionEntriesAll(variables.sessionId) });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.recordApprovalsAll });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.recordApprovalSession(variables.sessionId) });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionsAll });
    }
  });
}

export function useSaveSelfInspectionInspectorJudgements() {
  const queryClient = useQueryClient();
  const scope = useTabletInspection();
  return useMutation({
    mutationFn: ({
      sessionId,
      entryId,
      body
    }: {
      sessionId: string;
      entryId: string;
      body: Parameters<typeof saveSelfInspectionInspectorJudgements>[2];
    }) => saveSelfInspectionInspectorJudgements(sessionId, entryId, body),
    ...SAVE_NETWORK_MODE,
    onSuccess: (_entry, variables) => {
      if (scope) scope.data.clearTabletSession(scope, queryClient, variables.sessionId);
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.inspectorSessionEntriesAll(variables.sessionId) });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionsAll });
    }
  });
}

export function useCompleteSelfInspectionSession() {
  const queryClient = useQueryClient();
  const scope = useTabletInspection();
  return useMutation({
    mutationFn: (sessionId: string) => completeSelfInspectionSession(sessionId),
    onSuccess: (session) => {
      if (scope) scope.data.clearTabletSession(scope, queryClient, session.id);
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionEntriesAll(session.id) });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionsAll });
    }
  });
}

export function useApproveSelfInspectionOutOfToleranceReview() {
  const queryClient = useQueryClient();
  const scope = useTabletInspection();
  return useMutation({
    mutationFn: ({ sessionId, comment }: { sessionId: string; comment?: string | null }) =>
      approveSelfInspectionOutOfToleranceReview(sessionId, { comment }),
    onSuccess: (session) => {
      if (scope) scope.data.clearTabletSession(scope, queryClient, session.id);
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.outOfToleranceReviewsAll });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionEntriesAll(session.id) });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionsAll });
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.leaderboardDecorationsAll });
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.scheduleAll });
    }
  });
}

export function useResolveSelfInspectionRecordApprovalApprover() {
  return useMutation({
    mutationFn: ({ uid }: { uid: string }) => resolveSelfInspectionRecordApprovalApprover(uid)
  });
}

export function useApproveSelfInspectionRecordApproval() {
  const queryClient = useQueryClient();
  const scope = useTabletInspection();
  return useMutation({
    mutationFn: ({ sessionId, ...body }: { sessionId: string } & Parameters<typeof approveSelfInspectionRecordApproval>[1]) =>
      approveSelfInspectionRecordApproval(sessionId, body),
    onSuccess: (session) => {
      if (scope) scope.data.clearTabletSession(scope, queryClient, session.id);
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.recordApprovalsAll });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.recordApprovalSession(session.id) });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionEntriesAll(session.id) });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionsAll });
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.leaderboardDecorationsAll });
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.scheduleAll });
    }
  });
}

export function useVerifyKioskSelfInspectionRecordApprovalAccessPassword() {
  return useMutation({
    mutationFn: (payload: { password: string }) =>
      verifyKioskSelfInspectionRecordApprovalAccessPassword(payload)
  });
}

export function useResetSelfInspectionSession() {
  const queryClient = useQueryClient();
  const scope = useTabletInspection();
  return useMutation({
    mutationFn: ({
      sessionId,
      body
    }: {
      sessionId: string;
      body: Parameters<typeof resetSelfInspectionSession>[1];
    }) => resetSelfInspectionSession(sessionId, body),
    onSuccess: async (result, variables) => {
      if (scope) scope.data.clearTabletSession(scope, queryClient, variables.sessionId);
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionEntriesAll(variables.sessionId) });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionEntriesAll(result.newSession.id) });
      void queryClient.invalidateQueries({ queryKey: selfInspectionQueryKeys.sessionsAll });
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.leaderboardDecorationsAll });
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.scheduleAll });
      const scheduleRowId = result.newSession.scheduleRowId;
      if (scheduleRowId) {
        await purgeLeaderboardBoardCacheForScheduleRow(scheduleRowId);
      }
    }
  });
}
