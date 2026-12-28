import { Fragment, useCallback, createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';

import { api, getResolvedClientKey } from '../../../../api/client';
import { isStalePlanningBoardSnapshotError } from '../../../../api/hooks/production-schedule/stalePlanningBoardSnapshotError';
import { reportKioskException } from '../../errorTelemetry';

import { StaleBoardRead } from './planningBoardChanges';
import { createPlanningBoardConnectivity } from './planningBoardConnectivity';
import { isPlanningBoardFinalPath, PLANNING_BOARD_NO_CACHE_HEADERS } from './planningBoardHttp';
import { DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG } from './planningBoardOfflineConfig';
import { createPlanningBoardSnapshotStore, normalizeScope } from './planningBoardSnapshotStore';
import { isChipKey } from './planningBoardSnapshotValidation';
import { createPlanningBoardWriteGate, passThroughPlanningBoardWriteGate } from './planningBoardWriteGate';
import { usePlanningBoardOutbox } from './usePlanningBoardOutbox';

import type { BoardConnectivitySnapshot } from './planningBoardConnectivity';
import type { BoardOfflineConfig } from './planningBoardOfflineConfig';
import type { BoardAuxiliary, BoardPreferences, BoardProjection, BoardSnapshot } from './planningBoardSnapshotStore';
import type { GrindingPlanningBoardResponse } from '@raspi-system/shared-types';
import type { ReactNode, RefObject } from 'react';

export type BoardReadParticipant = {
  read(signal: AbortSignal): Promise<unknown>;
  commit(data: unknown): void;
};
const disabledSnapshot: BoardConnectivitySnapshot = { phase: 'online', generation: 0, recoveredUntil: null };
const noop = () => undefined;
const subscribeDisabled = () => noop;
const getDisabledSnapshot = () => disabledSnapshot;
const DATA_CHANGED_RETRY_MS = 1_000;
type Presentation = { preferences: BoardPreferences; projection: BoardProjection; pending: boolean };

function createPersistence(onSiteChange: (site: string) => void, expectedSite: string) {
  const store = createPlanningBoardSnapshotStore();
  let boardData: Pick<BoardSnapshot, 'board' | 'scope' | 'fetchedAt'> | undefined;
  let auxiliary: BoardAuxiliary = {};
  let presentation: Presentation | undefined;
  let displayedAt: number | null = null;
  let scroll: BoardSnapshot['display']['scroll'] = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let site: string | undefined;
  let dirty = false;
  let full = false;
  let frozen = false;
  let pendingSave = Promise.resolve();
  let saving = false;
  const save = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!boardData || !presentation || !dirty) return;
    dirty = false;
    const display = { ...presentation.preferences, displayedAt, scroll };
    if (!full) {
      void (saving ? pendingSave.then(() => store.saveDisplay(display)) : store.saveDisplay(display));
      return;
    }
    full = false;
    saving = true;
    const nextSave = store.save({ ...boardData, complete: true, auxiliary, display,
      frozenDisplay: frozen && presentation.pending ? presentation.projection : undefined, hasUnconfirmedWrites: frozen && presentation.pending })
      .finally(() => { if (pendingSave === nextSave) saving = false; });
    pendingSave = nextSave;
  };
  const schedule = (dataChanged = false) => {
    dirty = true;
    full ||= dataChanged;
    if (timer && !dataChanged) return;
    clearTimeout(timer);
    timer = setTimeout(save, 120);
  };
  return {
    store,
    hasBoard: () => !!boardData,
    displayDate: (date: number | null) => boardData?.fetchedAt === null ? null : date,
    async seed(scope: string) {
      await store.prepare(scope);
      const expected = site || expectedSite;
      const saved = store.scopes.get(scope);
      if (expected && saved && saved.board.siteKey !== expected) {
        await store.confirmSite(expected);
        return;
      }
      return saved?.board;
    },
    async restore() {
      await pendingSave;
      const saved = await store.restore();
      if (saved && site && saved.board.siteKey !== site) { store.scopes.clear(); return; }
      return saved;
    },
    select(saved: BoardSnapshot) { site = saved.board.siteKey; scroll = saved.display.scroll; },
    confirmSite(next: string) {
      if (next === site) return;
      void store.confirmSite(next);
      if (site && site !== next) {
        clearTimeout(timer);
        dirty = false;
        onSiteChange(next);
        throw new Error('Planning board site changed');
      }
      site = next;
    },
    reset(saved?: BoardSnapshot) {
      auxiliary = Object.fromEntries(Object.entries(saved?.auxiliary ?? auxiliary).filter(([id]) => isChipKey(id)));
      boardData = undefined; presentation = undefined; frozen = false;
    },
    adopt(key: string, scopeKey: string, data: unknown, fetchedAt: number | null) {
      if (key === 'board') {
        const board = data as GrindingPlanningBoardResponse;
        const scope = normalizeScope(JSON.parse(scopeKey));
        if (boardData && (JSON.stringify(boardData.scope) !== JSON.stringify(scope) || boardData.board.siteKey !== board.siteKey)) {
          auxiliary = Object.fromEntries(Object.entries(auxiliary).filter(([id]) => !isChipKey(id)));
        }
        boardData = { board, scope, fetchedAt };
      } else {
        if (key === 'chips') {
          auxiliary = Object.fromEntries(Object.entries(auxiliary).filter(([id]) => !isChipKey(id)));
        }
        auxiliary = { ...auxiliary, [key + ':' + scopeKey]: { data, fetchedAt } };
      }
      schedule(true);
    },
    present(next: Presentation, date: number | null) {
      if (frozen) return;
      if (displayedAt !== date || JSON.stringify(presentation?.preferences) !== JSON.stringify(next.preferences)) schedule();
      presentation = next;
      displayedAt = date;
    },
    scroll(key: string, element: HTMLElement) {
      if (frozen) return;
      scroll = { ...scroll, [key]: [element.scrollLeft, element.scrollTop] };
      if (!full) {
        dirty = true;
        clearTimeout(timer);
        timer = setTimeout(save, 450);
      }
    },
    freeze(inFlight: boolean) {
      if (frozen) return;
      if (presentation && inFlight) presentation.pending = true;
      frozen = true;
      full = true;
      dirty = true;
      save();
    },
    save
  };
}

const disabled = {
  onlineConfirmed: true,
  outbox: null as ReturnType<typeof usePlanningBoardOutbox> | null,
  persistence: null as ReturnType<typeof createPersistence> | null,
  restored: undefined as BoardSnapshot | undefined,
  switchScope: (_scope: Parameters<typeof normalizeScope>[0]): boolean => false,
  enabled: false, localOperationEnabled: false, frozen: false, snapshot: disabledSnapshot, gate: passThroughPlanningBoardWriteGate,
  displayedAt: null as number | null, now: () => Date.now(), notification: null as string | null,
  chipBoard: undefined as string | undefined,
  setChipBoard: (_key: string | undefined): void => undefined,
  registerRead: (_key: string, _participant: BoardReadParticipant): (() => void) => noop,
  reportRead: (_generation: number, _date: string | undefined): void => undefined,
  publishRead: (_generation: number): void => undefined,
  refreshRead: async (_key: string): Promise<boolean> => false,
  subscribeFreeze: (_listener: () => void): (() => void) => noop
};
export const PlanningBoardDeployConfirmed = createContext(true);
const OfflineContext = createContext(disabled);
export const usePlanningBoardOffline = () => useContext(OfflineContext);

export function useRestoredOverride<T>(initial: T | undefined, local: T, change: (value: T) => void) {
  const [override, setOverride] = useState(initial);
  const update = useCallback((value: T) => {
    setOverride(undefined);
    change(value);
  }, [change]);
  return [override === undefined ? local : override, update] as const;
}

export function usePlanningBoardViewport(viewport: RefObject<HTMLElement | null>, measure: () => void, width: number) {
  const { persistence, restored } = usePlanningBoardOffline();
  const position = restored?.display.scroll.gantt;
  const applied = useRef(false);
  useLayoutEffect(() => {
    if (!viewport.current || !position || applied.current || !viewport.current.clientWidth || viewport.current.clientWidth !== width) return;
    applied.current = true;
    [viewport.current.scrollLeft, viewport.current.scrollTop] = position;
    measure();
  }, [position, viewport, measure, width]);
  return persistence;
}

export function useResourceViewport() {
  const { persistence, restored } = usePlanningBoardOffline();
  const applied = useRef(new WeakSet<HTMLElement>());
  return (resource: string) => {
    const key = 'resource:' + resource;
    return {
      ref(element: HTMLElement | null) {
        const position = restored?.display.scroll[key];
        if (!element || !position || applied.current.has(element)) return;
        applied.current.add(element);
        [element.scrollLeft, element.scrollTop] = position;
      },
      onScroll: (event: { currentTarget: HTMLElement }) => persistence?.scroll(key, event.currentTarget)
    };
  };
}

/** Hold the last rendered projection, including optimistic overlays, across read-only generations. */
export function useFrozenValue<T>(value: T): T {
  const offline = usePlanningBoardOffline();
  const frozen = offline.frozen && (!offline.localOperationEnabled || offline.restored?.hasUnconfirmedWrites);
  const last = useRef(value);
  if (!frozen) last.current = value;
  return frozen ? last.current : value;
}

export function PlanningBoardOfflineContextProvider({ children, config = DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG }: {
  children: ReactNode; config?: BoardOfflineConfig;
}) {
  const [, checkIdentity] = useState(0);
  const identity = getResolvedClientKey();
  const [session, setSession] = useState({ version: 0, site: '', identity });
  const changeSite = useCallback((site: string) => setSession(old => ({ version: old.version + 1, identity, site })), [identity]);
  useEffect(() => {
    if (!config.enabled) return;
    const check = () => { if (identity !== getResolvedClientKey()) checkIdentity(n => n + 1); };
    window.addEventListener('storage', check);
    const timer = setInterval(check, config.probeIntervalMs);
    return () => { clearInterval(timer); window.removeEventListener('storage', check); };
  }, [config, identity]);
  return <BoardSession key={JSON.stringify([identity, session.version])} config={config} expectedSite={session.identity === identity ? session.site : ''} changeSite={changeSite}>{children}</BoardSession>;
}

function BoardSession({ children, config, expectedSite, changeSite }: {
  expectedSite: string; changeSite: (site: string) => void;
  children: ReactNode; config: BoardOfflineConfig;
}) {
  const [notification, setNotification] = useState<string | null>(null);
  const deployStatusConfirmed = useContext(PlanningBoardDeployConfirmed);
  const deployStatusConfirmedRef = useRef(deployStatusConfirmed);
  useLayoutEffect(() => { deployStatusConfirmedRef.current = deployStatusConfirmed; }, [deployStatusConfirmed]);
  const notificationTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [displayedAt, setDisplayedAt] = useState<number | null>(null);
  const [restored, setRestored] = useState<BoardSnapshot>();
  const legacy = useRef(false);
  legacy.current = restored?.hasUnconfirmedWrites === true;
  const [chipBoard, setChipBoard] = useState<string>();
  const [mountId, setMountId] = useState(0);
  const initialRenderTime = useRef(Date.now());
  const missingDateReported = useRef(false);
  const lastReadDate = useRef<number | null>(null);
  const clock = useRef<{ server: number; mono: number } | undefined>(undefined);
  const activeReads = useRef(new Set<AbortController>());
  const refreshReads = useRef(new Map<string, number>());
  const reads = useRef(new Map<string, BoardReadParticipant>());
  const readChanged = useRef<(key: string) => void>(noop);
  const freezeListeners = useRef(new Set<() => void>());
  const identity = useRef(getResolvedClientKey());
  const retryBootstrap = useRef<() => void>(noop);
  const runtime = useMemo(() => {
    if (!config.enabled) return null;
    const persistence = config.localOperationEnabled === true ? createPersistence(changeSite, expectedSite) : null;
    const controller = createPlanningBoardConnectivity({ config, onBootstrapProbeSuccess: () => retryBootstrap.current(), probe: async (signal) => {
      if (identity.current !== getResolvedClientKey()) return false;
      const response = await api.get('/kiosk/production-schedule/grinding-planning-board/resource-capacity', {
        signal, timeout: config.probeTimeoutMs, params: { _probe: performance.now() },
        headers: PLANNING_BOARD_NO_CACHE_HEADERS, kioskTelemetry: 'background'
      });
      if (identity.current !== getResolvedClientKey()) return false;
      if (!isPlanningBoardFinalPath(response, '/kiosk/production-schedule/grinding-planning-board/resource-capacity')) return false;
      const data = response.data;
      return response.status >= 200 && response.status < 300 && !!data &&
        typeof data.dailyHoursByResource === 'object' && data.dailyHoursByResource !== null && !Array.isArray(data.dailyHoursByResource) &&
        Object.values(data.dailyHoursByResource).every((value) => typeof value === 'number' && [8, 10, 24].includes(value)) &&
        Array.isArray(data.runsThroughBreaksResources) && data.runsThroughBreaksResources.every((value: unknown) => typeof value === 'string');
    } });
    const gate = createPlanningBoardWriteGate(
      () => { controller.checkElapsed(); return controller.isRunning() && deployStatusConfirmedRef.current && controller.getSnapshot().phase === 'online' && identity.current === getResolvedClientKey(); },
      () => controller.getSnapshot().generation,
      () => {
        clearTimeout(notificationTimer.current);
        setNotification('圏外のため操作できません');
        notificationTimer.current = setTimeout(() => setNotification(null), 2000);
      },
      config.localOperationEnabled === true ? () => controller.isRunning() && !legacy.current &&
        identity.current === getResolvedClientKey() : undefined
    );
    let previous = controller.getSnapshot().phase;
    controller.subscribe(() => {
      const next = controller.getSnapshot().phase;
      if (next === 'offline' && previous !== 'offline') {
        persistence?.freeze(gate.hasInFlight());
        freezeListeners.current.forEach((listener) => listener());
        activeReads.current.forEach((abort) => abort.abort());
        gate.close();
      }
      previous = next;
    });
    return { controller, gate, persistence, lifecycle: 0 };
  }, [config, changeSite, expectedSite]);
  const controller = runtime?.controller;
  const persistence = runtime?.persistence ?? null;
  const gate = runtime?.gate ?? disabled.gate;
  const snapshot = useSyncExternalStore(controller?.subscribe ?? subscribeDisabled, controller?.getSnapshot ?? getDisabledSnapshot);
  const frozen = snapshot.phase === 'offline' || snapshot.phase === 'refreshing';
  const frozenNow = useRef<number | null>(null);
  const serverNow = () => clock.current ? clock.current.server + performance.now() - clock.current.mono : null;
  const registerRead = useCallback((key: string, participant: BoardReadParticipant) => {
    if (reads.current.get(key) !== participant) readChanged.current(key);
    reads.current.set(key, participant);
    return () => {
      if (reads.current.get(key) !== participant) return;
      reads.current.delete(key);
      readChanged.current(key);
    };
  }, []);
  const reportRead = useCallback((generation: number, date: string | undefined) => {
    if (!controller || generation !== controller.getSnapshot().generation || identity.current !== getResolvedClientKey()) return;
    controller.reportBoardReadSuccess(generation);
    if (generation !== controller.getSnapshot().generation) return;
    const parsed = date ? Date.parse(date) : NaN;
    lastReadDate.current = Number.isFinite(parsed) ? parsed : null;
    if (Number.isFinite(parsed)) {
      clock.current = { server: parsed, mono: performance.now() };
    } else if (!missingDateReported.current) {
      missingDateReported.current = true;
      reportKioskException('window_error', new Error('Planning board response missing HTTP Date header'));
    }
  }, [controller]);
  const publishRead = useCallback((generation: number) => {
    if (controller && generation === controller.getSnapshot().generation && identity.current === getResolvedClientKey()) setDisplayedAt(persistence ? persistence.displayDate(lastReadDate.current) : lastReadDate.current);
  }, [controller, persistence]);
  const refreshRead = useCallback(async (key: string) => {
    if (!gate.canWrite()) return false;
    const participant = reads.current.get(key); if (!participant) return false;
    const seq = (refreshReads.current.get(key) ?? 0) + 1;
    refreshReads.current.set(key, seq);
    const generation = gate.generation(); const abort = new AbortController();
    activeReads.current.add(abort);
    const timeout = setTimeout(() => abort.abort(), config.lossAfterMs);
    try {
      const data = await participant.read(abort.signal);
      if (abort.signal.aborted || generation !== gate.generation() || identity.current !== getResolvedClientKey() ||
        reads.current.get(key) !== participant || refreshReads.current.get(key) !== seq) return false;
      participant.commit(data);
      return true;
    } catch (error: unknown) {
      if (abort.signal.aborted || error instanceof StaleBoardRead || refreshReads.current.get(key) !== seq) return false;
      throw error;
    } finally { clearTimeout(timeout); activeReads.current.delete(abort); }
  }, [gate, config.lossAfterMs]);
  const subscribeFreeze = useCallback((listener: () => void) => {
    freezeListeners.current.add(listener);
    return () => { freezeListeners.current.delete(listener); };
  }, []);
  const selectSnapshot = useCallback((saved: BoardSnapshot) => {
    persistence?.select(saved);
    frozenNow.current = saved.display.renderNowMs;
    setDisplayedAt(saved.display.displayedAt);
    setRestored(saved.hasUnconfirmedWrites ? saved : { ...saved, frozenDisplay: undefined });
    setMountId(id => id + 1);
  }, [persistence]);
  const switchScope = useCallback((query: Parameters<typeof normalizeScope>[0]) => {
    // Both views use the resource-ordered board, as in usePlanningBoardPageQueries.
    const scope = normalizeScope({ ...query, view: 'resource' });
    const scopeKey = JSON.stringify(scope);
    const saved = persistence?.store.scopes.get(scopeKey);
    if (!saved || (expectedSite && saved.board.siteKey !== expectedSite) || controller?.getSnapshot().phase !== 'offline' || identity.current !== getResolvedClientKey()) return false;
    selectSnapshot(saved);
    void persistence?.store.selectScope(scopeKey);
    return true;
  }, [controller, persistence, selectSnapshot, expectedSite]);
  const local = !!controller && config.localOperationEnabled === true;
  const onlineConfirmed = snapshot.phase === 'online' && deployStatusConfirmed;
  const outbox = usePlanningBoardOutbox(local && !restored?.hasUnconfirmedWrites, gate,
    onlineConfirmed, config.probeIntervalMs);
  const value = useMemo(() => controller ? ({
    outbox: local ? outbox : null, enabled: true, localOperationEnabled: config.localOperationEnabled === true, persistence, switchScope, restored, frozen, snapshot, gate, displayedAt, notification,
    now: () => {
      if (controller.getSnapshot().phase === 'online') return serverNow() ?? initialRenderTime.current;
      return frozenNow.current ?? clock.current?.server ?? initialRenderTime.current;
    },
    onlineConfirmed, chipBoard, setChipBoard, registerRead, reportRead, publishRead, refreshRead, subscribeFreeze
  }) : disabled, [onlineConfirmed, chipBoard, local, outbox, config.localOperationEnabled, persistence, switchScope, restored, frozen, snapshot, gate, displayedAt, notification, controller, registerRead, reportRead, publishRead, refreshRead, subscribeFreeze]);
  useEffect(() => {
    if (!runtime) {
      setRestored(undefined);
      setNotification(null);
      setDisplayedAt(null);
      lastReadDate.current = null;
      clock.current = undefined;
      frozenNow.current = null;
      return;
    }
    const { controller, gate } = runtime;
    const listeners = freezeListeners.current;
    const active = activeReads.current;
    const epoch = ++runtime.lifecycle;
    const freeze = () => { frozenNow.current = serverNow() ?? initialRenderTime.current; };
    freezeListeners.current.add(freeze);
    controller.start(navigator.onLine === false);
    const probe = () => controller.probeNow();
    window.addEventListener('online', probe);
    window.addEventListener('offline', probe);
    return () => {
      void Promise.resolve().then(() => { if (runtime.lifecycle === epoch) { controller.stop(); gate.close(); } });
      runtime.persistence?.save();
      listeners.delete(freeze);
      active.forEach((abort) => abort.abort());
      clearTimeout(notificationTimer.current);
      window.removeEventListener('online', probe);
      window.removeEventListener('offline', probe);
    };
  }, [runtime]);
  useEffect(() => {
    if (!persistence || !controller || snapshot.phase !== 'offline' || restored) return;
    let cancelled = false;
    void persistence.restore().then(saved => {
      if (cancelled || !saved || (expectedSite && saved.board.siteKey !== expectedSite) || controller.getSnapshot().phase !== 'offline' || persistence.hasBoard()) return;
      selectSnapshot(saved);
    });
    return () => { cancelled = true; };
  }, [snapshot.phase, persistence, controller, restored, expectedSite, selectSnapshot]);
  useEffect(() => {
    if (!controller || (snapshot.phase !== 'bootstrapping' && snapshot.phase !== 'refreshing')) return;
    let active: AbortController | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let complete = false;
    let disposed = false;
    let retryAfter = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      if (disposed || active || complete || performance.now() < retryAfter) return;
      const abort = new AbortController();
      active = abort;
      retryAfter = performance.now() + config.probeIntervalMs;
      let reported = false;
      let dataChanged = false;
      const report = (success: boolean) => {
        if (reported) return;
        reported = true;
        controller.reportFullRefresh(snapshot.generation, success);
      };
      const expire = () => { abort.abort(); report(false); };
      timeout = setTimeout(expire, config.refreshTimeoutMs);
      void (async () => {
        try {
          await gate.waitForIdle(abort.signal);
          const keys = [...reads.current.keys()].filter(key => key !== 'chips').sort((a, b) => Number(b === 'board') - Number(a === 'board'));
          const assertCurrent = () => {
            if (abort.signal.aborted || controller.getSnapshot().generation !== snapshot.generation || identity.current !== getResolvedClientKey()) {
              throw new Error('Stale full refresh');
            }
          };
          assertCurrent();
          const staged = new Map<string, { participant: BoardReadParticipant; child: AbortController; result: Promise<unknown> }>();
          // Wake even when a replaced reader ignores cancellation.
          let changed = false;
          let wake: () => void = noop;
          readChanged.current = key => {
            if (!keys.includes(key)) return;
            changed = true;
            staged.get(key)?.child.abort();
            wake();
          };
          abort.signal.addEventListener('abort', () => {
            readChanged.current = noop;
            staged.forEach(({ child }) => child.abort());
            wake();
          }, { once: true });
          let results: unknown[];
          do {
            const restarting = changed;
            changed = false;
            if (!reads.current.has('board')) throw new Error('Missing board');
            const replacement = new Promise<void>(resolve => { wake = resolve; });
            for (const key of keys) {
              const participant = reads.current.get(key);
              if (!participant) { staged.delete(key); continue; }
              const previous = staged.get(key);
              if (previous?.participant === participant && !previous.child.signal.aborted) continue;
              if (restarting) {
                clearTimeout(timeout);
                timeout = setTimeout(expire, controller.restartFullRefresh(snapshot.generation));
                assertCurrent();
              }
              const child = new AbortController();
              const result = participant.read(child.signal).catch(error => { if (!child.signal.aborted) throw error; });
              staged.set(key, { participant, child, result });
            }
            results = await Promise.race([Promise.all([...staged.values()].map(item => item.result)), replacement]) ?? [];
            assertCurrent();
          } while (changed);
          readChanged.current = noop;
          complete = true;
          flushSync(() => {
            persistence?.reset(restored);
            setRestored(undefined);
            [...staged.values()].forEach(({ participant }, index) => participant.commit(results[index]));
            setDisplayedAt(persistence ? persistence.displayDate(lastReadDate.current) : lastReadDate.current);
            frozenNow.current = null;
            report(true);
          });
        } catch (error) {
          dataChanged = !reported && !disposed && isStalePlanningBoardSnapshotError(error);
          abort.abort();
          if (!dataChanged) report(false);
        } finally {
          clearTimeout(timeout); active = undefined;
          if (dataChanged) {
            // Read again soon; the controller's phase deadline still bounds how long this can go on.
            controller.reportFullRefreshDataChanged(snapshot.generation);
            retryAfter = 0;
            retryTimer = setTimeout(run, DATA_CHANGED_RETRY_MS);
          } else if (!reported) report(false);
        }
      })();
    };
    if (snapshot.phase === 'bootstrapping') retryBootstrap.current = run;
    run();
    return () => {
      disposed = true;
      retryBootstrap.current = noop;
      clearTimeout(timeout);
      clearTimeout(retryTimer);
      active?.abort();
      if (!complete) controller.reportFullRefresh(snapshot.generation, false);
    };
  }, [snapshot.phase, snapshot.generation, config.refreshTimeoutMs, config.probeIntervalMs, controller, gate, persistence, restored]);
  return <OfflineContext.Provider value={value}>
    <Fragment key={mountId}>{children}</Fragment>
  </OfflineContext.Provider>;
}
