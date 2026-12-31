import { planningBoardChunkKey, GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE } from '@raspi-system/shared-types';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { api, getResolvedClientKey } from '../../../../api/client';
import { isUnchanged, readPlanningBoardChipBatches, type PlanningBoardPlant } from '../../../../api/domains/production-schedule/grinding-planning-board';
import { useKioskGrindingPlanningBoardProgressive, useKioskGrindingPlanningBoardLoad, useKioskProductionScheduleResources, useKioskGrindingPlanningBoardDueDetail, useKioskGrindingPlanningBoardProcessChips } from '../../../../api/hooks';
import { isStalePlanningBoardSnapshotError } from '../../../../api/hooks/production-schedule/stalePlanningBoardSnapshotError';
import { isForwardDragActive, subscribeForwardDragActivity } from '../gantt/planningBoardForwardDrop';
import { useLatestCallback } from '../gantt/useLatestCallback';
import { DEFAULT_PLANNING_BOARD_SCOPE } from '../types';
import { internPlanningBoard } from '../usePlanningBoardQueryData';

import { PlanningBoardChanges, StaleBoardRead, supportsBoardChanges } from './planningBoardChanges';
import { isPlanningBoardFinalPath, PLANNING_BOARD_NO_CACHE_HEADERS } from './planningBoardHttp';
import { useFrozenValue, usePlanningBoardOffline } from './planningBoardOfflineContext';
import { projectDueDetail } from './planningBoardOutboxTestBars';
import { planningBoardRefreshSlot, schedulePlanningBoardRefresh } from './planningBoardRefreshPhase';
import { normalizeScope, type BoardAuxiliary } from './planningBoardSnapshotStore';
import { isChipKey } from './planningBoardSnapshotValidation';

import type { KioskGrindingPlanningBoardQuery } from '../../../../api/client';
import type { MachineSignalResourceUptime } from '../../../../api/domains/machine-signal';
import type { DScheduleMinutesData } from '../../../../api/hooks/production-schedule/d-schedule-minutes';
import type {
  GrindingPlanningBoardChangesResponse, GrindingPlanningBoardResponse, GrindingPlanningBoardLoadResponse, GrindingPlanningBoardProcessChipsResponse, GrindingPlanningBoardProcessChipsUnchangedResponse,
  GrindingPlanningBoardSeibanCandidatesResponse, GrindingPlanningBoardDueScopeSnapshot,
  GrindingPlanningBoardResourceMinutesResponse, GrindingPlanningBoardResourceCapacityResponse,
  GrindingPlanningBoardCategory, GrindingPlanningBoardScheduleSource, GrindingPlanningBoardProcessChipsRequest
} from '@raspi-system/shared-types';

const base = '/kiosk/production-schedule/grinding-planning-board';
type Resources = { resources: string[]; resourceItems: { resourceCd: string; excluded: boolean }[]; resourceNameMap: Record<string, string[]> };
type Result<T> = { data: T | undefined; isError: boolean; error: unknown; scopeKey?: string; plant?: PlanningBoardPlant; source?: GrindingPlanningBoardScheduleSource; failedScopeKey?: string };

export function dragDeferredInterval(run: () => void, intervalMs: number, immediate = false, options?: { phaseSlot?: number }) {
  let deferred = false;
  let catchUp: ReturnType<typeof setTimeout> | undefined;
  const tick = () => {
    if (catchUp !== undefined) return;
    if (isForwardDragActive()) { deferred = true; return; }
    deferred = false;
    run();
  };
  const unsubscribe = subscribeForwardDragActivity(() => {
    clearTimeout(catchUp);
    catchUp = undefined;
    if (deferred && !isForwardDragActive()) {
      // Give the reorder or move a head start before reading in the background.
      catchUp = setTimeout(() => { catchUp = undefined; tick(); }, 300);
    }
  });
  if (immediate) tick();
  if (options?.phaseSlot !== undefined) {
    const stop = schedulePlanningBoardRefresh(tick, intervalMs, options.phaseSlot);
    return () => { clearTimeout(catchUp); stop(); unsubscribe(); };
  }
  const timer = setInterval(tick, intervalMs);
  return () => { clearTimeout(catchUp); clearInterval(timer); unsubscribe(); };
}

const INITIAL_BOARD_PAGE_SIZE = 160;
// The server keeps computing after the device gives up, so asking again early only lengthens its queue.
const CHANGES_TIMEOUT_MS = 60_000;
const BOARD_RETRY_MS = 5_000;
class BoardPageMismatch extends Error {}

// Each participant has its own signal, including all pages/batches of that read.
const responses = new WeakMap<AbortSignal, { fetchedAt: number | null }>();
const adopted = new WeakMap<object, { fetchedAt: number | null }>();
function chipsScope(parts: GrindingPlanningBoardProcessChipsRequest['parts'], scheduleSource?: GrindingPlanningBoardScheduleSource, plant?: PlanningBoardPlant) {
  return { parts: [...new Set(parts.map(({ fseiban, productNo, fhincd }) => JSON.stringify([fseiban.trim(), productNo.trim(), fhincd.trim()])))].sort(),
    scheduleSource: scheduleSource ?? DEFAULT_PLANNING_BOARD_SCOPE.scheduleSource, plant };
}

function savedAuxiliary(auxiliary: BoardAuxiliary, key: string, scopeKey: string) {
  const exact = auxiliary[key + ':' + scopeKey];
  if (exact || key !== 'chips') return exact?.data;
  const requested: ReturnType<typeof chipsScope> = JSON.parse(scopeKey);
  for (const [id, value] of Object.entries(auxiliary)) {
    if (!isChipKey(id)) continue;
    try {
      const saved = JSON.parse(id.slice(6));
      if (saved?.plant !== requested.plant || saved.scheduleSource !== requested.scheduleSource || !Array.isArray(saved.parts)) continue;
      const parts = new Set(saved.parts);
      if (requested.parts.some(part => parts.has(part))) return value.data;
    } catch { /* Ignore malformed stored keys. */ }
  }
}

/** This page's reads own their cancellation, generation and success reporting; no shared interceptors. */
function useOfflineRead<T>(key: string, scope: unknown, fetcher: (signal: AbortSignal) => Promise<T>, enabledParam = true, refetchIntervalMs: number | false = 300_000, isolateScope = false, changes?: PlanningBoardChanges) {
  const offline = usePlanningBoardOffline();
  const { gate, registerRead, publishRead, subscribeFreeze, persistence, restored } = offline;
  const chips = key === 'chips';
  const enabled = enabledParam && offline.enabled;
  const chipBoard = chips ? offline.chipBoard : undefined;
  const latest = useLatestBoard({ fetcher, publishRead });
  const [fetching, setFetching] = useState(false);
  const inFlight = useRef<AbortController | undefined>(undefined);
  const scopeKey = useMemo(() => JSON.stringify(scope), [scope]);
  const plant = (scope as { plant?: PlanningBoardPlant } | null)?.plant;
  const source = chips ? (scope as ReturnType<typeof chipsScope>).scheduleSource : undefined;
  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [result, setResult] = useState<Result<T>>(() => ({
    data: chips && restored ? savedAuxiliary(restored.auxiliary, key, scopeKey) as T : undefined,
    ...(chips ? { scopeKey, plant, source } : {}), isError: false, error: null
  }));
  const activeScope = useLatestBoard(scopeKey);
  // The full refresh reads whichever scope was chosen when it ran, so compare with the scope that was committed.
  const needsRead = !chips && (result.scopeKey !== scopeKey || (!result.data && !(isolateScope && result.isError)));
  const stillNeedsRead = useLatestBoard(needsRead);
  const cancel = useLatestCallback(() => { clearTimeout(retry.current); inFlight.current?.abort(); });
  // Choosing another scope forgets the failure, so coming back does not show it before a new read fails.
  useLayoutEffect(() => setResult(previous => previous.failedScopeKey && previous.failedScopeKey !== scopeKey ? { ...previous, failedScopeKey: undefined } : previous), [scopeKey]);
  useLayoutEffect(() => cancel, [scopeKey, gate, enabled, chipBoard, cancel]);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; inFlight.current?.abort(); }; }, []);
  const reading = useRef(0);
  const read = useCallback(async (signal: AbortSignal) => {
    reading.current += 1;
    const data = await latest.current.fetcher(signal).finally(() => { reading.current -= 1; });
    const metadata = responses.get(signal);
    if (metadata && data && typeof data === 'object') adopted.set(data, metadata);
    return data;
  }, [latest]);
  const persist = useCallback((data: unknown) => {
    changes?.commit(data as GrindingPlanningBoardResponse);
    const metadata = data && typeof data === 'object' ? adopted.get(data) : undefined;
    if (metadata) persistence?.adopt(key, scopeKey, data, metadata.fetchedAt);
  }, [key, persistence, scopeKey, changes]);
  const commits = useRef(0);
  const commit = useCallback((data: unknown) => {
    if (mounted.current) { persist(data); commits.current += 1; setResult({ data: data as T, isError: false, error: null, scopeKey, plant, source }); latest.current.publishRead(gate.generation()); }
  }, [scopeKey, gate, plant, source, persist, latest]);
  useLayoutEffect(() => {
    if (!enabled) return;
    return registerRead(key, { read, commit });
  }, [key, scopeKey, enabled, read, commit, registerRead]);
  useEffect(() => subscribeFreeze(cancel), [subscribeFreeze, cancel]);
  const chipsOnline = chips && offline.snapshot?.phase === 'online';
  const refetch = useCallback(async (options?: { cancelRefetch?: boolean; attempt?: number }): Promise<Result<T>> => {
    if (chips ? !chipsOnline : !gate.canWrite()) return { data: undefined, isError: true, error: new Error('Read only') };
    if (options?.cancelRefetch === false && inFlight.current) return { data: undefined, isError: true, error: new Error('Read in progress') };
    const generation = gate.generation(); const commitsAtStart = commits.current;
    cancel();
    const abort = new AbortController(); inFlight.current = abort;
    setFetching(true);
    try {
      const data = await read(abort.signal);
      if (abort.signal.aborted || generation !== gate.generation() || scopeKey !== activeScope.current || commits.current !== commitsAtStart) return { data: undefined, isError: true, error: new Error('Stale read') };
      const next = { data, isError: false, error: null, scopeKey, plant, source }; if (mounted.current) { persist(data); commits.current += 1; setResult(next); latest.current.publishRead(generation); } return next;
    } catch (error) {
      const next = { data: undefined, isError: true, error, scopeKey, plant, source };
      if (mounted.current && !abort.signal.aborted && generation === gate.generation() && scopeKey === activeScope.current) {
        const attempt = options?.attempt ?? 0;
        const replaced = error instanceof StaleBoardRead;
        // Chips retry quickly; a board that is not on screen yet retries slowly and waits for any other read of it to end.
        const delay = chips ? (attempt < 3 ? 1000 * 2 ** attempt : undefined)
          : key === 'board' && stillNeedsRead.current ? Math.min(BOARD_RETRY_MS * 2 ** attempt, 30_000) : undefined;
        const again = () => {
          if (generation !== gate.generation() || !(chips || stillNeedsRead.current)) return;
          if (!chips && reading.current > 0) retry.current = setTimeout(again, BOARD_RETRY_MS);
          else void refetch({ attempt: attempt + 1 });
        };
        if (delay !== undefined) retry.current = setTimeout(again, delay);
        // Keeping another scope's list: remember which scope failed. A failure of the shown scope changes nothing.
        if (!replaced) setResult((previous) => !(previous.data && previous.plant === plant && previous.source === source && (!isolateScope || previous.scopeKey === scopeKey)) ? next
          : previous.scopeKey === scopeKey || previous.failedScopeKey === scopeKey ? previous : { ...previous, failedScopeKey: scopeKey });
      }
      return next;
    } finally {
      if (inFlight.current === abort) { inFlight.current = undefined; if (mounted.current) setFetching(false); }
    }
  }, [gate, read, key, scopeKey, isolateScope, plant, source, persist, cancel, chips, chipsOnline, latest, activeScope, stillNeedsRead]);
  const previousScope = useRef(scopeKey);
  const canRead = chips ? chipsOnline : offline.onlineConfirmed;
  useEffect(() => {
    if (!enabled) return;
    if (canRead && (chips || previousScope.current !== scopeKey || needsRead)) void refetch();
    previousScope.current = scopeKey;
  }, [scopeKey, enabled, canRead, refetch, needsRead, chips, chipBoard]);
  useEffect(() => {
    if (!enabled || offline.snapshot?.phase !== 'online' || refetchIntervalMs === false) return;
    return dragDeferredInterval(() => { void refetch({ cancelRefetch: false }); }, refetchIntervalMs, false, { phaseSlot: planningBoardRefreshSlot(key) });
  }, [key, enabled, offline.snapshot?.phase, refetch, refetchIntervalMs]);
  const saved = restored && (key === 'board'
    ? JSON.stringify(normalizeScope(scope as KioskGrindingPlanningBoardQuery)) === JSON.stringify(restored.scope) ? restored.board : undefined
    : savedAuxiliary(restored.auxiliary, key, scopeKey));
  const held = useFrozenValue(result);
  const frozenResult = restored ? { data: saved as T | undefined, scopeKey, plant, source, isError: false, error: null } : held;
  const visibleFetching = useFrozenValue(fetching);
  const visible = frozenResult.plant !== plant || frozenResult.source !== source || (isolateScope && frozenResult.scopeKey !== scopeKey)
    ? { data: undefined, error: null, isError: false } : frozenResult;
  const isError = visible.isError || (offline.frozen && key === 'board' && !visible.data);
  return { ...visible, isError, scopeReadFailed: visible.failedScopeKey === scopeKey, refetch, isFetching: visibleFetching, isLoading: !visible.data && !isError,
    isPending: !visible.data, isPlaceholderData: !!visible.data && frozenResult.scopeKey !== scopeKey };
}

function useRequest() {
  const { gate, reportRead } = usePlanningBoardOffline();
  return async <T,>(path: string, signal: AbortSignal, valid: (data: T) => boolean,
    params?: unknown, body?: unknown, options?: {
      background?: boolean;
      headers?: Record<string, string>;
      timeoutMs?: number;
      isCurrent?: () => boolean;
      staleError?: () => Error;
    }): Promise<T> => {
    const generation = gate.generation(); const identity = getResolvedClientKey();
    const current = () => !signal.aborted && identity === getResolvedClientKey() && generation === gate.generation() && (options?.isCurrent?.() ?? true);
    if (!current() && options?.staleError) throw options.staleError();
    const config = {
      signal, timeout: options?.timeoutMs ?? 15_000, params,
      headers: { ...PLANNING_BOARD_NO_CACHE_HEADERS, ...options?.headers },
      ...(options?.background ? { kioskTelemetry: 'background' as const } : {})
    };
    const response = body === undefined ? await api.get<T>(path, config) : await api.post<T>(path, body, config);
    if (!current()) throw options?.staleError ? options.staleError() : new Error('Invalid board response');
    if (!isPlanningBoardFinalPath(response, path)) throw new Error('Redirected board response');
    const data = response.data;
    if (!(response.status >= 200 && response.status < 300 && data && typeof data === 'object' && valid(data))) {
      throw new Error('Invalid board response');
    }
    if (!options?.background) {
      const date = Date.parse(response.headers.date);
      responses.set(signal, { fetchedAt: Number.isFinite(date) ? date : null });
    }
    if (!options?.background && (path.startsWith(base) || path === '/kiosk/production-schedule/resources' || path === '/kiosk/production-schedule/d-schedule-minutes')) reportRead(generation, response.headers.date);
    return data;
  };
}

export function useOfflineBoard(params: KioskGrindingPlanningBoardQuery, options?: { refetchIntervalMs?: number | false }) {
  const { persistence, gate, setChipBoard } = usePlanningBoardOffline();
  const request = useRequest();
  const [changes] = useState(() => new PlanningBoardChanges());
  const { plant, scheduleSource, category, view, completionFilter, dueSource, includePieces } = params;
  const filters = { plant, scheduleSource, category, view, completionFilter, dueSource, includePieces, includeLoad: false };
  const readPages = async (signal: AbortSignal, isCurrent?: () => boolean) => {
    const queryParams = isCurrent ? { ...filters, boardVersions: 1 } : params;
    const pageVersions = (page: GrindingPlanningBoardResponse) => {
      const versions = page.boardVersions;
      if (!isCurrent || !Array.isArray(versions?.parts)) return;
      const keys = new Set(page.items.map(planningBoardChunkKey));
      for (const part of versions.parts) {
        if (!part.fseibans?.length || !part.fseibans.every(key => keys.delete(key))) return;
      }
      if (!keys.size) return versions;
    };
    for (let retry = false; ; retry = true) {
      try {
        const readPage = async (cursor: number, snapshotId?: string) => internPlanningBoard(await request<GrindingPlanningBoardResponse>(
          base, signal, data => Array.isArray(data.items) && (cursor > 0 || (typeof data.sourceRevision === 'string' && typeof data.siteKey === 'string')),
          { ...queryParams, includeLoad: false, cursor, pageSize: cursor ? GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE : INITIAL_BOARD_PAGE_SIZE,
            snapshotId, ...(cursor ? { boardFields: 'first' } : {}) }, undefined, { isCurrent, staleError: () => new StaleBoardRead(), timeoutMs: isCurrent && CHANGES_TIMEOUT_MS }
        ), category);
        const first = await readPage(0);
        if (!isCurrent) persistence?.confirmSite(first.siteKey);
        const pages = [pageVersions(first)];
        // An older server sends no versions, so the remaining pages could not be used.
        if (isCurrent && !pages[0]) return;
        const items = [...first.items]; const seen = new Set(items.map(item => item.itemId));
        if (seen.size !== items.length) throw new BoardPageMismatch('Duplicate item');
        let cursor = first.nextCursor; let previous = 0;
        while (cursor != null) {
          const next = Number(cursor);
          if (!Number.isInteger(next) || next <= previous) throw new BoardPageMismatch('Invalid cursor');
          const page = await readPage(next, first.snapshotId);
          pages.push(pageVersions(page));
          if (isCurrent && !pages.at(-1)) return;
          if (page.snapshotId !== first.snapshotId) throw new BoardPageMismatch('Changed snapshot');
          for (const item of page.items) { if (seen.has(item.itemId)) throw new BoardPageMismatch('Duplicate item'); seen.add(item.itemId); items.push(item); }
          previous = next; cursor = page.nextCursor;
        }
        return { board: { ...first, items, nextCursor: null }, pages };
      } catch (error) {
        if (retry || !(error instanceof BoardPageMismatch || isStalePlanningBoardSnapshotError(error))) throw error;
      }
    }
  };
  const query = useOfflineRead('board', params, async (signal) => {
    if (supportsBoardChanges(params)) {
      const generation = gate.generation();
      const scope = JSON.stringify(persistence ? normalizeScope(params) : filters);
      return changes.read(scope, (body, isCurrent) => request<GrindingPlanningBoardChangesResponse>(
        `${base}/changes`, signal, data => Array.isArray(data.chunks) && typeof data.siteKey === 'string' &&
          typeof data.complete === 'boolean' && Number.isInteger(data.chunkCount) && data.chunkCount > 0 && !!data.fieldVersions && !!data.fields,
        filters, body, { isCurrent, staleError: () => new StaleBoardRead(), timeoutMs: CHANGES_TIMEOUT_MS }
      ), site => persistence?.confirmSite(site), () => !signal.aborted && generation === gate.generation(),
        persistence ? () => persistence.seed(scope) : undefined, current => readPages(signal, current));
    }
    return (await readPages(signal))!.board;
  }, true, options?.refetchIntervalMs, false, changes);
  // A category switch can keep exactly the same part keys. Cancel chips while the new board loads.
  const chipBoard = query.data && !query.isPlaceholderData ? JSON.stringify([query.data.siteKey, params.category, params.plant, params.scheduleSource]) : undefined;
  useLayoutEffect(() => { setChipBoard?.(chipBoard); }, [chipBoard, setChipBoard]);
  return { ...query, hasStableData: !!query.data && !query.isPlaceholderData, scopeReady: !!query.data && !query.isPlaceholderData, isComplete: !!query.data,
    isAppending: false, appendError: null };
}
export function useOfflineLoad(category: GrindingPlanningBoardCategory, scheduleSource?: GrindingPlanningBoardScheduleSource, plant?: PlanningBoardPlant) {
  const request = useRequest();
  return useOfflineRead('load', { category, scheduleSource, plant }, (signal) => request<GrindingPlanningBoardLoadResponse>(`${base}/load`, signal, (data) => Array.isArray(data.load), { category, scheduleSource, plant }));
}
export function useOfflineResources(plant?: PlanningBoardPlant) {
  const request = useRequest();
  return useOfflineRead('resources', { plant }, async (signal) => {
    const data = await request<Resources>('/kiosk/production-schedule/resources', signal, (data) => Array.isArray(data.resources), { plant });
    return { ...data, resourceItems: data.resourceItems ?? data.resources.map((resourceCd) => ({ resourceCd, excluded: false })), resourceNameMap: data.resourceNameMap ?? {} };
  });
}
export function useOfflineCandidates(params: { plant?: PlanningBoardPlant; category: GrindingPlanningBoardCategory; completionFilter?: 'all' | 'incomplete' }, options?: { enabled?: boolean }) {
  const request = useRequest();
  return useOfflineRead('candidates', params, (signal) => request<GrindingPlanningBoardSeibanCandidatesResponse>(`${base}/seiban-candidates`, signal, (data) => Array.isArray(data.candidates), params), options?.enabled);
}
export function useOfflineDueDetail(fseiban: string | null, dueSource?: import('@raspi-system/shared-types').GrindingPlanningBoardDueScopeRequest['dueSource']) {
  const request = useRequest();
  const query = useOfflineRead('due-detail', [fseiban, dueSource ?? null], (signal) => request<GrindingPlanningBoardDueScopeSnapshot>(`${base}/seiban/${encodeURIComponent(fseiban!)}/due-detail`, signal, (data) => data.alternate?.fseiban === fseiban && data.original?.fseiban === fseiban, dueSource ? { dueSource } : undefined), !!fseiban, 300_000, true);
  const { outbox, refreshRead, frozen } = usePlanningBoardOffline();
  const saved = outbox?.operations, previews = outbox?.previews;
  const operations = useMemo(() => {
    const due = previews?.filter(op => op.operationType === 'due-scope' && !saved?.some(other => other.operationId === op.operationId));
    return due?.length ? [...saved ?? [], ...due] : saved;
  }, [saved, previews]);
  const pending = operations?.some(op => op.operationType === 'due-scope' && op.payload.fseiban === fseiban);
  const previous = useRef<string | null>(null);
  useEffect(() => {
    if (pending) previous.current = fseiban;
    else if (previous.current && previous.current === fseiban && !frozen) {
      previous.current = null;
      void refreshRead('due-detail').catch(() => undefined);
    }
  }, [pending, fseiban, frozen, refreshRead]);
  const data = useMemo(() => {
    if (!query.data || !pending) return query.data;
    return projectDueDetail(query.data, operations ?? []);
  }, [query.data, pending, operations]);
  return { ...query, data };
}
export function useOfflineChips(parts: GrindingPlanningBoardProcessChipsRequest['parts'], scheduleSource?: GrindingPlanningBoardScheduleSource, plant?: PlanningBoardPlant) {
  const request = useRequest();
  const { chipBoard } = usePlanningBoardOffline();
  const scope = useMemo(() => chipsScope(parts, scheduleSource, plant), [parts, scheduleSource, plant]);
  return useOfflineRead('chips', scope, signal => readPlanningBoardChipBatches(parts, scheduleSource, ({ body, headers }) => {
    signal.throwIfAborted();
    return request<GrindingPlanningBoardProcessChipsResponse | GrindingPlanningBoardProcessChipsUnchangedResponse>(`${base}/process-chips`, signal,
      data => isUnchanged(data) ? typeof data.version === 'string' : !!data.chipsByPartKey && typeof data.chipsByPartKey === 'object', { scheduleSource }, body, headers && { headers });
  }), !!chipBoard && parts.length > 0);
}
export function useOfflineResourceMinutes(enabled: boolean) {
  const request = useRequest();
  return useOfflineRead('resource-minutes', null, (signal) => request<GrindingPlanningBoardResourceMinutesResponse>(`${base}/resource-minutes`, signal, (data) => Array.isArray(data.values) && Array.isArray(data.ownSourceResourceCds)), enabled);
}
export function useOfflineSameModelGroups(enabled: boolean) {
  const request = useRequest();
  return useOfflineRead('same-model-resource-groups', null, signal =>
    request<import('@raspi-system/shared-types').ProductionScheduleSameModelResourceGroupsResponse>(
      `${base}/same-model-resource-groups`, signal, data => Array.isArray(data.groups) && Array.isArray(data.resources)), enabled);
}

export function useOfflineResourceCapacity(enabled: boolean) {
  const request = useRequest();
  return useOfflineRead('resource-capacity', null, (signal) => request<GrindingPlanningBoardResourceCapacityResponse>(`${base}/resource-capacity`, signal, (data) => !!data.dailyHoursByResource && Array.isArray(data.runsThroughBreaksResources)), enabled);
}

export function useOfflineDScheduleMinutes() {
  const request = useRequest();
  return useOfflineRead('d-schedule-minutes', null, (signal) => request<DScheduleMinutesData>('/kiosk/production-schedule/d-schedule-minutes', signal, (data) => Array.isArray(data.rows)));
}
export function useOfflineUptime(enabled: boolean) {
  const request = useRequest();
  return useOfflineRead('uptime', { days: 30 }, (signal) => request<MachineSignalResourceUptime>('/machine-signal/resource-uptime', signal, (data) => Array.isArray(data.resources), { days: 30 }), enabled);
}

function useLatestBoard<T>(board: T) {
  const latest = useRef(board);
  useLayoutEffect(() => { latest.current = board; }, [board]);
  return latest;
}

function usePlanningBoardArrivalRefresh(paused: boolean, board: {
  scopeReady: boolean; isFetching: boolean; isAppending: boolean; isAppendRunning?: () => boolean;
  refetch: (options: { cancelRefetch: false }) => Promise<{ isError: boolean }>;
}) {
  const { gate, frozen, snapshot, subscribeFreeze } = usePlanningBoardOffline();
  const request = useRequest();
  const latestRequest = useRef(request); latestRequest.current = request;
  const online = snapshot.phase === 'online';
  const latestBoard = useLatestBoard(board);
  const previous = useRef<{ identity: ReturnType<typeof getResolvedClientKey>; revision: string } | undefined>(undefined);
  const refreshing = useRef(false);
  // A revision requested before the startup full refresh reads the board is a safe baseline, so the first online poll need not read the board again.
  const startupBaseline = useRef<Promise<{ identity: ReturnType<typeof getResolvedClientKey>; revision: string } | undefined> | undefined>(undefined);
  const startupAbort = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => {
    if (snapshot.phase !== 'bootstrapping' || startupBaseline.current) return;
    const identity = getResolvedClientKey(); const abort = new AbortController(); startupAbort.current = abort;
    startupBaseline.current = api.get<{ revision?: unknown }>(`${base}/arrival-revision`, {
      signal: abort.signal, timeout: 15_000, headers: PLANNING_BOARD_NO_CACHE_HEADERS, kioskTelemetry: 'background'
    }).then((response) => {
      if (response.status < 200 || response.status >= 300 || typeof response.data?.revision !== 'string' || identity !== getResolvedClientKey()) return undefined;
      if (!isPlanningBoardFinalPath(response, `${base}/arrival-revision`)) return undefined;
      return { identity, revision: response.data.revision };
    }, () => undefined);
  }, [snapshot.phase]);
  useEffect(() => () => { startupAbort.current?.abort(); startupBaseline.current = undefined; }, []);
  useLayoutEffect(() => {
    if (paused || frozen || !online) return;
    let pending: AbortController | undefined;
    // Only a revision requested before the board's first load can be its baseline; a later one may already be newer than the board.
    let firstPoll = !previous.current;
    const unsubscribe = subscribeFreeze(() => pending?.abort());
    const poll = async () => {
      if (pending || refreshing.current || !gate.canWrite()) return;
      const identity = getResolvedClientKey();
      const abort = new AbortController(); pending = abort;
      const baselineAllowed = firstPoll && (latestBoard.current.isFetching || !latestBoard.current.scopeReady);
      firstPoll = false;
      try {
        if (!previous.current && startupBaseline.current) {
          const startup = await startupBaseline.current;
          if (abort.signal.aborted || !gate.canWrite()) return;
          if (startup?.identity === identity && !previous.current) previous.current = startup;
        }
        const data = await latestRequest.current<{ revision: string }>(`${base}/arrival-revision`, abort.signal,
          (value) => typeof value.revision === 'string', undefined, undefined, { background: true });
        if (!gate.canWrite()) return;
        const known = previous.current?.identity === identity ? previous.current : undefined;
        if (!known && baselineAllowed) {
          previous.current = { identity, revision: data.revision };
          return;
        }
        const currentBoard = latestBoard.current;
        if (known?.revision === data.revision || !currentBoard.scopeReady || currentBoard.isFetching || currentBoard.isAppending || currentBoard.isAppendRunning?.()) return;
        refreshing.current = true;
        try {
          const result = await currentBoard.refetch({ cancelRefetch: false });
          if (!result.isError) previous.current = { identity, revision: data.revision };
        } finally { refreshing.current = false; }
      } catch {
        // Keep the last revision so the next poll can retry.
      } finally { pending = undefined; }
    };
    const stop = dragDeferredInterval(() => { void poll(); }, 15_000, true);
    return () => { stop(); pending?.abort(); unsubscribe(); };
  }, [paused, frozen, online, gate, subscribeFreeze, latestBoard]);
}

export function usePlanningBoardPageQueries(params: KioskGrindingPlanningBoardQuery, options: {
  refetchIntervalMs: number | false | undefined; dueDetailFseiban: string | null;
}) {
  const { enabled, frozen } = usePlanningBoardOffline();
  // View only changes server ordering; the page sorts the shared items for each display.
  const boardParams = { ...params, view: 'resource' as const };
  const offlineBoard = useOfflineBoard(boardParams, { refetchIntervalMs: options.refetchIntervalMs });
  const onlineBoard = useKioskGrindingPlanningBoardProgressive(boardParams, { enabled: !enabled, refetchIntervalMs: options.refetchIntervalMs });
  const query = enabled ? offlineBoard : onlineBoard;
  const inactiveBoard = enabled ? onlineBoard : offlineBoard;
  usePlanningBoardArrivalRefresh(options.refetchIntervalMs === false, query);
  // Keep the current projection visible while the newly enabled reader loads it.
  const fallback = !frozen && !query.data && inactiveBoard.scopeReady ? inactiveBoard.data : undefined;
  const shown = query.data ?? fallback;
  const data = useMemo(() => shown ? { ...shown, view: params.view ?? 'resource' } : undefined, [shown, params.view]);
  const boardQuery = { ...query, data, isPlaceholderData: query.isPlaceholderData || Boolean(fallback) };
  const offlineLoad = useOfflineLoad(params.category, params.scheduleSource, params.plant);
  const onlineLoad = useKioskGrindingPlanningBoardLoad(params.category, params.scheduleSource, !enabled, params.plant);
  const loadQuery = enabled ? offlineLoad : onlineLoad;
  const offlineResources = useOfflineResources(params.plant);
  const onlineResources = useKioskProductionScheduleResources({ plant: params.plant, pauseRefetch: true, enabled: !enabled });
  const resourcesQuery = enabled ? offlineResources : onlineResources;
  const offlineDueDetail = useOfflineDueDetail(options.dueDetailFseiban, params.dueSource);
  const onlineDueDetail = useKioskGrindingPlanningBoardDueDetail(enabled ? null : options.dueDetailFseiban, params.dueSource);
  const dueDetailQuery = enabled ? offlineDueDetail : onlineDueDetail;
  return { boardQuery, loadQuery, resourcesQuery, dueDetailQuery };
}
export function usePlanningBoardPageChips(parts: GrindingPlanningBoardProcessChipsRequest['parts'], scheduleSource?: GrindingPlanningBoardScheduleSource, plant?: PlanningBoardPlant) {
  const { enabled } = usePlanningBoardOffline();
  const offlineChips = useOfflineChips(parts, scheduleSource, plant);
  const onlineChips = useKioskGrindingPlanningBoardProcessChips(parts, scheduleSource, !enabled, plant);
  return enabled ? offlineChips : onlineChips;
}
