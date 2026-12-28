import { GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE } from '@raspi-system/shared-types';
import { hashKey, useQuery, useQueryClient, type Query } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';

import { boardVersions, PlanningBoardChanges, StaleBoardRead, supportsBoardChanges } from '../../../features/kiosk/grindingPlanningBoard/offline/planningBoardChanges';
import { progressiveChangesItems } from '../../../features/kiosk/grindingPlanningBoard/usePlanningBoardPageData';
import { internPlanningBoard, internPlanningBoardItem, sharePlanningBoard } from '../../../features/kiosk/grindingPlanningBoard/usePlanningBoardQueryData';
import { normalizeLeaderboardContinueFailure } from '../../../features/kiosk/leaderOrderBoard/leaderboardContinueErrorPolicy';
import { LEADER_BOARD_LEADER_PHASED_STALE_MS, LEADER_BOARD_SCHEDULE_REFETCH_MS } from '../../../features/kiosk/leaderOrderBoard/performance/leaderBoardRefetchPolicy';
import {
  getKioskGrindingPlanningBoardDueDetail,
  getKioskGrindingPlanningBoardProcessChips,
  getKioskGrindingPlanningBoardResourceCapacity,
  getKioskGrindingPlanningBoard,
  getKioskGrindingPlanningBoardChanges,
  getKioskGrindingPlanningBoardLoad,
  getKioskGrindingPlanningBoardSnapshot,
  getKioskGrindingPlanningBoardSeibanCandidates,
  getResolvedClientKey,
  type KioskGrindingPlanningBoardQuery
} from '../../client';
import { productionScheduleQueryKeys } from '../../queryKeys/productionSchedule';

import { PLANNING_BOARD_SETTINGS_REFETCH_MS } from './grinding-planning-board-resource-minutes';
import { isStalePlanningBoardSnapshotError } from './stalePlanningBoardSnapshotError';

import type {
  GrindingPlanningBoardProcessChipsRequest,
  GrindingPlanningBoardCategory,
  GrindingPlanningBoardScheduleSource,
  GrindingPlanningBoardResponse
} from '@raspi-system/shared-types';

export function useKioskGrindingPlanningBoardProcessChips(parts: GrindingPlanningBoardProcessChipsRequest['parts'], scheduleSource?: GrindingPlanningBoardScheduleSource, enabled = true, plant?: KioskGrindingPlanningBoardQuery['plant']) {
  const queryKey = useMemo(() => productionScheduleQueryKeys.grindingPlanningBoardProcessChips(parts, scheduleSource, plant),
    [parts, scheduleSource, plant]);
  const hash = useMemo(() => hashKey(queryKey), [queryKey]);
  const scope = JSON.stringify(queryKey.slice(3));
  const result = useQuery({
    queryKey,
    queryKeyHashFn: key => key === queryKey ? hash : hashKey(key),
    queryFn: ({ signal }) => getKioskGrindingPlanningBoardProcessChips({ parts }, scheduleSource, signal),
    enabled: enabled && parts.length > 0,
    placeholderData: (previous, query) => JSON.stringify(query?.queryKey.slice(3)) === scope ? previous : undefined,
    refetchOnWindowFocus: false,
    refetchInterval: LEADER_BOARD_SCHEDULE_REFETCH_MS
  });
  // React Query drops placeholder data on the last failed attempt.
  const last = useRef({ scope, data: result.data });
  useLayoutEffect(() => {
    if (result.data || last.current.scope !== scope) last.current = { scope, data: result.data };
  }, [scope, result.data]);
  const data = result.data ?? (last.current.scope === scope ? last.current.data : undefined);
  return result.isError && data ? { ...result, data, isError: false as const } : result;
}

// Presence means the versions are known. Until then a refresh stays on GET, because a read without versions takes the server longer.
const changesByQuery = new WeakMap<Query, PlanningBoardChanges>();
const firstPageDevice = new WeakMap<GrindingPlanningBoardResponse, ReturnType<typeof getResolvedClientKey>>();
const wantsVersions = (params: KioskGrindingPlanningBoardQuery) => params.view === 'resource' && supportsBoardChanges(params);

async function readChanges(changes: PlanningBoardChanges, query: Query, params: KioskGrindingPlanningBoardQuery, signal: AbortSignal) {
  const board = await changes.read(query.queryHash, body => getKioskGrindingPlanningBoardChanges(params, body, signal),
    () => {}, () => !signal.aborted);
  changes.commit(board);
  return board;
}

export function useKioskGrindingPlanningBoard(
  params: KioskGrindingPlanningBoardQuery | undefined,
  options?: {
    enabled?: boolean;
    refetchIntervalMs?: number | false;
    refetchOnWindowFocus?: boolean;
    staleTime?: number;
    progressive?: boolean;
  }
) {
  return useQuery({
    queryKey: productionScheduleQueryKeys.grindingPlanningBoard(params),
    queryFn: async context => {
      const cached = options?.progressive && context.client.getQueryCache().get(hashKey(context.queryKey));
      if (cached && !cached.state.data) changesByQuery.delete(cached);
      if (!cached || !wantsVersions(params!)) return internPlanningBoard(await getKioskGrindingPlanningBoard(params!));
      const changes = changesByQuery.get(cached);
      if (!changes?.hasScope(cached.queryHash)) {
        changesByQuery.delete(cached);
        const identity = getResolvedClientKey();
        const first = internPlanningBoard(await getKioskGrindingPlanningBoard({ ...params!, boardVersions: 1 }));
        if (first.boardVersions && identity === getResolvedClientKey()) firstPageDevice.set(first, identity);
        return first;
      }
      const { signal } = context;
      for (let retry = false; ; retry = true) {
        try {
          const board = await readChanges(changes, cached, params!, signal);
          progressiveChangesItems.add(board.items);
          return board;
        } catch (error) {
          if (signal.aborted) throw error;
          if (!(error instanceof StaleBoardRead)) {
            // A server without this route, or a slow one, must not leave the board old. The next read starts again from GET.
            changesByQuery.delete(cached);
            throw error;
          }
          // Only a device change can invalidate a still-active read. Restart once inside this fetch.
          if (retry) throw new Error('一覧の取得が中断されました。');
        }
      }
    },
    structuralSharing: (before, next) => firstPageDevice.has(next as GrindingPlanningBoardResponse) ||
      boardVersions(next as GrindingPlanningBoardResponse) ? next : sharePlanningBoard(before, next),
    enabled: (options?.enabled ?? true) && Boolean(params),
    refetchInterval: options?.refetchIntervalMs ?? 30000,
    staleTime: options?.staleTime,
    refetchOnWindowFocus: options?.refetchOnWindowFocus,
    placeholderData: (previousData, previousQuery) =>
      (previousQuery?.queryKey[1] as KioskGrindingPlanningBoardQuery | undefined)?.plant === params?.plant ? previousData : undefined
  });
}

export function useKioskGrindingPlanningBoardLoad(category: GrindingPlanningBoardCategory, scheduleSource?: GrindingPlanningBoardScheduleSource, enabled = true, plant?: KioskGrindingPlanningBoardQuery['plant']) {
  return useQuery({
    queryKey: productionScheduleQueryKeys.grindingPlanningBoardLoad(category, scheduleSource, plant),
    queryFn: () => getKioskGrindingPlanningBoardLoad(category, scheduleSource, plant),
    enabled,
    refetchOnWindowFocus: false,
    staleTime: LEADER_BOARD_LEADER_PHASED_STALE_MS
  });
}

type PlanningBoardRefetchOptions = NonNullable<Parameters<ReturnType<typeof useKioskGrindingPlanningBoard>['refetch']>[0]> & {
  loadAlreadyInvalidated?: boolean;
  /** Skip load invalidation only when the refetched board is exactly this revision (own load-neutral saves). */
  loadUnaffectedRevision?: string;
};

export type KioskGrindingPlanningBoardProgressiveResult = {
  data: GrindingPlanningBoardResponse | undefined;
  isLoading: boolean;
  isFetching: boolean;
  isError: boolean;
  error: unknown;
  isPlaceholderData: boolean;
  refetch: (options?: PlanningBoardRefetchOptions) => Promise<{
    data: GrindingPlanningBoardResponse | undefined; isError: boolean; error: unknown;
  }>;
  hasStableData: boolean;
  scopeReady: boolean;
  isAppending: boolean;
  /** True while later pages are still being read, including silent same-scope refreshes. */
  isAppendRunning?: () => boolean;
  isComplete: boolean;
  appendError: unknown;
};

const PROGRESSIVE_PUBLISH_INTERVAL_MS = 1000;

/**
 * 初回ページを先に表示し、同じスナップショットの残りだけを順次追補する。
 * 同じ条件の全件表示後は、次の全件がそろうまで表示中のスナップショットを保持する。
 * 順位ボードのphased取得と同じ300秒のstale/refetch方針を使うが、契約が異なるため
 * continue部分はこのAPI専用の薄いアダプターとして保持する。
 */
export function useKioskGrindingPlanningBoardProgressive(
  params: KioskGrindingPlanningBoardQuery | undefined,
  options?: { enabled?: boolean; refetchIntervalMs?: number | false }
): KioskGrindingPlanningBoardProgressiveResult {
  const enabled = options?.enabled !== false;
  const query = useKioskGrindingPlanningBoard(params, {
    enabled,
    progressive: true,
    refetchIntervalMs: options?.refetchIntervalMs ?? LEADER_BOARD_SCHEDULE_REFETCH_MS,
    refetchOnWindowFocus: false,
    staleTime: LEADER_BOARD_LEADER_PHASED_STALE_MS
  });
  const queryClient = useQueryClient();
  const previousRevisionRef = useRef<{ paramsKey: string; revision: string } | undefined>(undefined);
  const loadAlreadyInvalidatedRef = useRef<string | null>(null);
  const loadUnaffectedRevisionRef = useRef<{ paramsKey: string; revision: string } | null>(null);
  const paramsKey = useMemo(() => JSON.stringify(params ?? null), [params]);
  const mergedParamsKeyRef = useRef<string | null>(null);
  const [merged, setMerged] = useState<{ data: GrindingPlanningBoardResponse; plant?: KioskGrindingPlanningBoardQuery['plant'] }>();
  const mergedData = merged?.plant === params?.plant ? merged?.data : undefined;
  // Stamped when a published page has been committed, so a slow render does not
  // make the next already-fetched page look late.
  const mergedCommittedAtRef = useRef(Number.NEGATIVE_INFINITY);
  useLayoutEffect(() => {
    mergedCommittedAtRef.current = performance.now();
  }, [merged]);
  const displayedRef = useRef<{ paramsKey: string; data: GrindingPlanningBoardResponse; complete: boolean } | undefined>(undefined);
  const completeDataRef = useRef(new Map<string, { signature: string; data: GrindingPlanningBoardResponse }>());
  type Settlement = { paramsKey: string; updatedAt: number; data: GrindingPlanningBoardResponse | undefined; isError: boolean; error: unknown };
  const settledRef = useRef<Settlement | undefined>(undefined);
  const [settlement, setSettlement] = useState<Settlement>();
  const currentScopeRef = useRef<string | null>(paramsKey);
  const waitersRef = useRef(new Set<(settlement: Settlement) => void>());
  useEffect(() => {
    if (!settlement) return;
    settledRef.current = settlement;
    for (const waiter of waitersRef.current) waiter(settlement);
  }, [settlement]);
  const [isAppending, setIsAppending] = useState(false);
  const [isComplete, setIsComplete] = useState(false);
  const [appendError, setAppendError] = useState<unknown>(null);
  const runIdRef = useRef(0);
  const appendRunningRef = useRef<number | null>(null);
  const isAppendRunning = useCallback(() => appendRunningRef.current != null, []);
  const syncedSignatureRef = useRef<string | null>(null);
  const staleRefetchCountRef = useRef(0);
  const stableParams = useMemo(
    () => paramsKey === 'null' ? undefined : JSON.parse(paramsKey) as KioskGrindingPlanningBoardQuery,
    [paramsKey]
  );

  useEffect(() => {
    runIdRef.current += 1;
    syncedSignatureRef.current = null;
    staleRefetchCountRef.current = 0;
    setIsAppending(false);
    setIsComplete(false);
    setAppendError(null);
  }, [paramsKey]);

  const firstData = query.data;
  const refetch = query.refetch;
  // Refresh consumers must not clear confirmed writes before the replacement is complete.
  const refetchComplete = useCallback(async (options?: PlanningBoardRefetchOptions) => {
    const { loadAlreadyInvalidated, loadUnaffectedRevision, ...queryOptions } = options ?? {};
    // Piece mutations refresh load independently, including when this board request fails.
    if (loadAlreadyInvalidated) loadAlreadyInvalidatedRef.current = paramsKey;
    const unaffected = loadUnaffectedRevision ? { paramsKey, revision: loadUnaffectedRevision } : null;
    if (unaffected) loadUnaffectedRevisionRef.current = unaffected;
    try {
      const previousSettlement = settledRef.current;
      const result = await refetch(queryOptions);
      if (result.isError) return result;
      if (currentScopeRef.current !== paramsKey) return { data: undefined, isError: true, error: new Error('一覧の取得が中断されました。') };
      if (previousSettlement?.paramsKey === paramsKey && !previousSettlement.isError &&
        previousSettlement.updatedAt === result.dataUpdatedAt && previousSettlement.data && result.data &&
        previousSettlement.data.snapshotId === result.data.snapshotId && previousSettlement.data.sourceRevision === result.data.sourceRevision) {
        return previousSettlement;
      }
      return await new Promise<Settlement>((resolve) => {
        const waiter = (settlement: Settlement) => {
          if (settlement !== previousSettlement && (settlement.paramsKey !== paramsKey || settlement.updatedAt >= result.dataUpdatedAt)) {
            waitersRef.current.delete(waiter);
            resolve(settlement);
          }
        };
        waitersRef.current.add(waiter);
        if (settledRef.current) waiter(settledRef.current);
      });
    } finally {
      if (loadAlreadyInvalidated && loadAlreadyInvalidatedRef.current === paramsKey) loadAlreadyInvalidatedRef.current = null;
      if (unaffected && loadUnaffectedRevisionRef.current === unaffected) loadUnaffectedRevisionRef.current = null;
    }
  }, [paramsKey, refetch]);
  useLayoutEffect(() => {
    if (!enabled) return;
    currentScopeRef.current = paramsKey;
    const waiters = waitersRef.current;
    return () => {
      currentScopeRef.current = null;
      for (const waiter of waiters) waiter({ paramsKey: '', updatedAt: Infinity, data: undefined, isError: true, error: new Error('一覧の取得が中断されました。') });
    };
  }, [enabled, paramsKey]);
  useEffect(() => {
    if (enabled && query.isError && !query.isFetching) {
      setSettlement({ paramsKey, updatedAt: Infinity, data: displayedRef.current?.data, isError: true, error: query.error });
    }
  }, [enabled, paramsKey, query.isError, query.isFetching, query.error]);
  const firstDataIsFresh = enabled && Boolean(firstData && !query.isPlaceholderData);
  const firstSignature = firstData
    ? `${query.dataUpdatedAt}:${firstData.snapshotId}:${firstData.sourceRevision}`
    : null;

  useEffect(() => {
    if (!firstDataIsFresh || !firstData || query.isFetching || query.isError) return;
    const previous = previousRevisionRef.current;
    previousRevisionRef.current = { paramsKey, revision: firstData.sourceRevision };
    const unaffected = loadUnaffectedRevisionRef.current;
    const ownLoadNeutralRevision = unaffected?.paramsKey === paramsKey && unaffected.revision === firstData.sourceRevision;
    if (previous?.paramsKey === paramsKey && previous.revision !== firstData.sourceRevision
      && loadAlreadyInvalidatedRef.current !== paramsKey && !ownLoadNeutralRevision) {
      void queryClient.invalidateQueries(
        { queryKey: productionScheduleQueryKeys.grindingPlanningBoardLoadAll },
        { cancelRefetch: false }
      );
    }
  }, [firstData, firstDataIsFresh, paramsKey, query.isFetching, query.isError, queryClient]);

  useEffect(() => {
    if (!firstDataIsFresh || !firstData || firstSignature == null || query.isFetching || query.isError) return;
    if (syncedSignatureRef.current === firstSignature) return;
    syncedSignatureRef.current = firstSignature;
    const runId = ++runIdRef.current;
    let cancelled = false;
    const initial = firstData;
    const versioned = boardVersions(initial);
    const withVersions = stableParams && wantsVersions(stableParams);
    let pages = withVersions && initial.boardVersions && firstPageDevice.has(initial) ? [initial.boardVersions] : undefined;
    let items = versioned ? initial.items : [...initial.items];
    let cursor = initial.nextCursor;
    let previousCursor = -1;
    let hasUnpublishedItems = false;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;

    const keepComplete = displayedRef.current?.paramsKey === paramsKey && displayedRef.current.complete;
    const publish = (data = { ...initial, items, nextCursor: cursor }) => {
      const complete = data.nextCursor == null;
      hasUnpublishedItems = false;
      clearTimeout(flushTimer);
      flushTimer = undefined;
      mergedParamsKeyRef.current = paramsKey;
      displayedRef.current = { paramsKey, data, complete };
      setMerged({ data, plant: stableParams?.plant });
      setIsComplete(complete);
      if (complete) {
        if (pages && currentScopeRef.current === paramsKey && firstPageDevice.get(initial) === getResolvedClientKey()) {
          const key = productionScheduleQueryKeys.grindingPlanningBoard(stableParams);
          const entry = queryClient.getQueryCache().get(hashKey(key));
          if (entry?.state.data === initial && entry.state.fetchStatus === 'idle' && !changesByQuery.has(entry)) {
            const changes = new PlanningBoardChanges();
            if (changes.seedPages(entry.queryHash, data, pages)) {
              changesByQuery.set(entry, changes);
              progressiveChangesItems.add(data.items);
            }
          }
        }
        const cache = completeDataRef.current;
        cache.delete(paramsKey);
        if (!versioned) cache.set(paramsKey, { signature: firstSignature, data });
        if (cache.size > 6) cache.delete(cache.keys().next().value!);
        setSettlement({ paramsKey, updatedAt: query.dataUpdatedAt, data, isError: false, error: null });
      }
    };
    const cached = completeDataRef.current.get(paramsKey);
    if (cached?.signature === firstSignature) {
      publish(cached.data);
      setAppendError(null);
      staleRefetchCountRef.current = 0;
      setIsAppending(false);
      return;
    }
    if (!keepComplete || cursor == null) publish(versioned ? initial : undefined);
    setAppendError(null);
    if (cursor == null) {
      staleRefetchCountRef.current = 0;
      setIsAppending(false);
      return;
    }

    setIsAppending(!keepComplete);
    appendRunningRef.current = runId;
    void (async () => {
      try {
        while (!cancelled && runId === runIdRef.current && cursor != null) {
          const nextCursor = Number(cursor);
          if (!Number.isInteger(nextCursor) || nextCursor <= previousCursor) {
            throw new Error('生産日程のページ情報が不正です。再読み込みしてください。');
          }
          const page = await getKioskGrindingPlanningBoard({
            ...stableParams!,
            ...(withVersions && { boardVersions: 1 as const }),
            cursor: nextCursor,
            pageSize: GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE,
            snapshotId: initial.snapshotId
          });
          if (cancelled || runId !== runIdRef.current) return;
          if (page.snapshotId !== initial.snapshotId) {
            throw new Error('表示中の生産日程が更新されました。再読み込みしてください。');
          }
          if (!page.boardVersions || firstPageDevice.get(initial) !== getResolvedClientKey()) pages = undefined;
          else pages?.push(page.boardVersions);
          const seen = new Set(items.map((item) => item.itemId));
          const pageItems = page.items.map((item) => {
            if (seen.has(item.itemId)) throw new Error('生産日程のページに重複があります。再読み込みしてください。');
            seen.add(item.itemId);
            return internPlanningBoardItem(item, initial.category);
          });
          items = [...items, ...pageItems];
          previousCursor = nextCursor;
          cursor = page.nextCursor;
          hasUnpublishedItems = true;
          // Each publish re-renders the whole board, so a page that arrives
          // within a second of the last committed one is held until that second
          // has passed or a later page arrives, whichever comes first.
          const elapsed = performance.now() - mergedCommittedAtRef.current;
          if (cursor == null || (!keepComplete && elapsed >= PROGRESSIVE_PUBLISH_INTERVAL_MS)) {
            publish();
          } else if (!keepComplete && flushTimer == null) {
            flushTimer = setTimeout(() => {
              flushTimer = undefined;
              if (!cancelled && runId === runIdRef.current && hasUnpublishedItems) publish();
            }, PROGRESSIVE_PUBLISH_INTERVAL_MS - elapsed);
          }
          if (cursor == null) staleRefetchCountRef.current = 0;
        }
      } catch (error) {
        if (!cancelled && runId === runIdRef.current) {
          if (!keepComplete && hasUnpublishedItems) publish();
          if (
            isStalePlanningBoardSnapshotError(error) &&
            staleRefetchCountRef.current < 2
          ) {
            staleRefetchCountRef.current += 1;
            void refetch();
            return;
          }
          const failure = normalizeLeaderboardContinueFailure(error);
          setAppendError(failure);
          if (!keepComplete) setIsComplete(false);
          setSettlement({ paramsKey, updatedAt: query.dataUpdatedAt, data: displayedRef.current?.data, isError: true, error: failure });
        }
      } finally {
        if (appendRunningRef.current === runId) appendRunningRef.current = null;
        if (!cancelled && runId === runIdRef.current) setIsAppending(false);
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(flushTimer);
      if (appendRunningRef.current === runId) appendRunningRef.current = null;
      syncedSignatureRef.current = null;
      if (runId === runIdRef.current) setIsAppending(false);
    };
  }, [firstData, firstDataIsFresh, firstSignature, query.isFetching, query.isError, refetch, stableParams, paramsKey, query.dataUpdatedAt, queryClient]);

  const displayData = mergedData ?? firstData;
  const hasStableData = Boolean(
    firstData && !query.isPlaceholderData && mergedParamsKeyRef.current === paramsKey &&
    (mergedData?.snapshotId === firstData.snapshotId || displayedRef.current?.complete)
  );
  // A same-scope revalidation keeps the current snapshot usable. Placeholder
  // data and the first fetch remain unready through hasStableData above.
  const scopeReady = hasStableData;
  return {
    data: displayData,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    isError: query.isError,
    error: query.error,
    isPlaceholderData: query.isPlaceholderData,
    refetch: refetchComplete,
    hasStableData,
    scopeReady,
    isAppending,
    isAppendRunning,
    isComplete: scopeReady && isComplete,
    appendError,
  };
}

export function useKioskGrindingPlanningBoardSnapshot(
  params: KioskGrindingPlanningBoardQuery | undefined,
  options?: { enabled?: boolean; refetchIntervalMs?: number | false; refetchOnWindowFocus?: boolean }
) {
  return useQuery({
    queryKey: productionScheduleQueryKeys.grindingPlanningBoardSnapshot(params),
    queryFn: () => getKioskGrindingPlanningBoardSnapshot(params!),
    enabled: (options?.enabled ?? true) && Boolean(params),
    refetchInterval: options?.refetchIntervalMs ?? 30000,
    refetchOnWindowFocus: options?.refetchOnWindowFocus ?? true
  });
}

export function useKioskGrindingPlanningBoardSeibanCandidates(
  params: { plant?: KioskGrindingPlanningBoardQuery['plant']; category: GrindingPlanningBoardCategory; completionFilter: 'all' | 'incomplete' } | undefined,
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: productionScheduleQueryKeys.grindingPlanningBoardSeibanCandidates(params),
    queryFn: () => getKioskGrindingPlanningBoardSeibanCandidates(params!),
    enabled: (options?.enabled ?? true) && Boolean(params),
    placeholderData: (previousData, previousQuery) => {
      const previousParams = previousQuery?.queryKey?.[2] as typeof params;
      return previousParams?.category === params?.category && previousParams?.plant === params?.plant ? previousData : undefined;
    },
    refetchInterval: 30000,
    refetchOnWindowFocus: false
  });
}

export function useKioskGrindingPlanningBoardDueDetail(fseiban: string | null, dueSource?: import('@raspi-system/shared-types').GrindingPlanningBoardDueScopeRequest['dueSource']) {
  return useQuery({
    queryKey: productionScheduleQueryKeys.grindingPlanningBoardDueDetail(fseiban, dueSource),
    queryFn: () => getKioskGrindingPlanningBoardDueDetail(fseiban ?? '', dueSource),
    enabled: typeof fseiban === 'string' && fseiban.trim().length > 0,
    refetchOnWindowFocus: false
  });
}

// Independent of board invalidation and progressive snapshots.
const planningBoardCapacityKey = productionScheduleQueryKeys.planningBoardResourceCapacityAll;

export function useKioskGrindingPlanningBoardResourceCapacity(enabled: boolean) {
  return useQuery({
    queryKey: planningBoardCapacityKey,
    queryFn: getKioskGrindingPlanningBoardResourceCapacity,
    enabled,
    staleTime: 10 * 60_000,
    refetchInterval: PLANNING_BOARD_SETTINGS_REFETCH_MS
  });
}
