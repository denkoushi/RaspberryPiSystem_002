import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { isOlderPlanningBoardRevision, parsePlanningBoardRevision } from './planningBoardPageModel';
import { isPlanningBoardWriteConflict } from './planningBoardWriteConflict';

import type { GrindingPlanningBoardTestBar, GrindingPlanningBoardItem, GrindingPlanningBoardLaneRevisions, GrindingPlanningBoardCategory } from '@raspi-system/shared-types';

export type PlanningBoardDisplayItem = GrindingPlanningBoardItem & { pendingSpecialDue?: 'today' | 'overnight' | null };
export type PlanningBoardWriteDisplay = { items: PlanningBoardDisplayItem[]; order: string[]; uncheckedFseibans: string[] };
type MountTiming = { itemId: string; expectedCountingStartedAt: string; countingStartedAt: string };
// Server values this saved timing replaced; a refresh still showing one of them is older than the save.
type KeptMountTiming = { countingStartedAt: string; superseded: ReadonlySet<string> };
export type PlanningBoardWriteResult = {
  mountTiming?: MountTiming;
  previousLaneRevisions?: GrindingPlanningBoardLaneRevisions;
  testBars?: GrindingPlanningBoardTestBar[];
  nextTestBarSequence?: number;
  items?: GrindingPlanningBoardItem[];
  awaitItemRefresh?: boolean;
  order?: string[];
  uncheckedFseibans?: string[];
  sourceRevision?: string;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
};
export type PlanningBoardWriteContext = {
  item: (original: GrindingPlanningBoardItem) => GrindingPlanningBoardItem;
  sourceRevision: string;
  expectedUncheckedFseibans?: string[];
  order: string[];
  laneRevisions?: (resources: readonly (string | null)[]) => GrindingPlanningBoardLaneRevisions;
  /** Spread into a save request: the lane category and revisions, or nothing when the board has no lane revisions. */
  laneGuard: (category: GrindingPlanningBoardCategory | undefined, resources: readonly (string | null)[]) => { laneCategory?: GrindingPlanningBoardCategory; laneRevisions?: GrindingPlanningBoardLaneRevisions };
};
export type PlanningBoardWrite = {
  label: string;
  successLabel?: string;
  affectsLoad?: boolean;
  /** Direct manipulation already shows its result: no saving/saved notice. Failures are still reported. */
  quiet?: boolean;
  testBarMountTiming?: MountTiming;
  itemIds: readonly string[];
  seibans: readonly string[];
  wholeSeiban?: boolean;
  order?: boolean;
  guardOrder?: boolean;
  laneBaseline?: GrindingPlanningBoardLaneRevisions;
  laneResources?: readonly (string | null)[];
  apply: (display: PlanningBoardWriteDisplay) => PlanningBoardWriteDisplay;
  save: (context: PlanningBoardWriteContext) => Promise<PlanningBoardWriteResult>;
  onSaved?: (result: PlanningBoardWriteResult) => void;
  onFailed?: (error: unknown) => void;
  onDiscarded?: () => void;
};
type QueuedWrite = PlanningBoardWrite & { viewedRevision: string; viewedChecks: string[]; viewedOrder: string[] };
type SavedRevision = { revision: string; superseded: Set<string> };
type Confirmed = { item: GrindingPlanningBoardItem; stale: Set<string> };
type Options = {
  scope: string;
  items: GrindingPlanningBoardItem[];
  order: string[];
  uncheckedFseibans?: string[];
  sourceRevision: string;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  /** savedSourceRevision: the board revision after this batch's own saves; load may be kept only if the refetch returns it. */
  refresh: (affectsLoad?: boolean, savedSourceRevision?: string) => Promise<unknown>;
  onStart: (label: string) => void;
  onSuccess: (label: string) => void;
  onError: (error: unknown) => void;
};

function readRefreshedRevision(result: unknown): string | undefined {
  if (!result || typeof result !== 'object') return;
  if ('isError' in result && result.isError) throw new Error('Refresh failed');
  const data = 'data' in result ? result.data : null;
  return data && typeof data === 'object' && 'sourceRevision' in data && typeof data.sourceRevision === 'string'
    ? data.sourceRevision : undefined;
}

function overlap(a: PlanningBoardWrite, b: PlanningBoardWrite): boolean {
  return Boolean(a.order && b.order) || a.itemIds.some((id) => b.itemIds.includes(id)) ||
    Boolean((a.wholeSeiban || b.wholeSeiban) && a.seibans.some((id) => b.seibans.includes(id)));
}
function savedFields(base: GrindingPlanningBoardItem, saved: GrindingPlanningBoardItem): GrindingPlanningBoardItem {
  return { ...base, itemRevision: saved.itemRevision, version: saved.version,
    alternateRank: saved.alternateRank, effectiveResourceCd: saved.effectiveResourceCd,
    effectiveDueDate: saved.effectiveDueDate, specialDue: saved.specialDue, orderPinned: saved.orderPinned,
    ...(base.mountedResourceCd && (base.mountedResourceCd !== saved.effectiveResourceCd || saved.entered === false && base.entered)
      ? { mountedResourceCd: null, countingStartedAt: null } : {}),
    ...(saved.entered === undefined ? {} : { entered: saved.entered }) };
}

function applySavedMountTiming<T extends GrindingPlanningBoardItem | GrindingPlanningBoardTestBar>(item: T, timing: KeptMountTiming | undefined): T {
  return timing && item.countingStartedAt && item.countingStartedAt !== timing.countingStartedAt && timing.superseded.has(item.countingStartedAt)
    ? { ...item, countingStartedAt: timing.countingStartedAt } : item;
}

/** A single board writer keeps accepted display intents above acknowledged server state. */
export function usePlanningBoardWriteQueue(options: Options) {
  const { gate } = usePlanningBoardOffline();
  const latest = useRef(options);
  latest.current = options;
  const createState = () => ({ scope: options.scope, writes: [] as QueuedWrite[], confirmed: new Map<string, Confirmed>(),
    mountTimings: new Map<string, KeptMountTiming>(), laneRevisions: new Map<string, SavedRevision>(),
    confirmedOrder: null as null | { order: string[]; uncheckedFseibans: string[]; sourceRevision: string; stale: Set<string> },
    sourceRevision: options.sourceRevision, savedRevision: undefined as string | undefined, staleRevisions: new Set<string>(),
    awaitingItems: new Map<string, { items: GrindingPlanningBoardItem[]; sourceRevision: string; stale: Map<string, Set<string>> }>(),
    blockedAt: null as null | { items: GrindingPlanningBoardItem[]; sourceRevision: string }, running: false, recovering: 0, blocked: false });
  const state = useRef(createState());
  const mounted = useRef(true);
  const [revision, render] = useState(0);
  const changed = useCallback(() => { if (mounted.current) render((value) => value + 1); }, []);
  useEffect(() => { mounted.current = true; return () => {
    mounted.current = false;
    const current = state.current;
    const unsent = current.writes.slice(current.running && !current.recovering ? 1 : 0);
    for (const write of unsent.reverse()) write.onFailed?.(new Error('Board unmounted'));
    current.writes = [];
  }; }, []);
  useEffect(() => {
    const current = state.current;
    if (current.scope !== options.scope) {
      state.current = createState();
      changed();
      return;
    }
    if (current.running || current.recovering || isOlderPlanningBoardRevision(options.sourceRevision, current.sourceRevision)) return;
    let dirty = false;
    if (current.blocked && current.blockedAt && (current.blockedAt.sourceRevision !== options.sourceRevision || current.blockedAt.items !== options.items)) {
      current.confirmed.clear(); current.confirmedOrder = null;
      current.mountTimings.clear(); current.laneRevisions.clear();
      current.sourceRevision = options.sourceRevision; current.savedRevision = undefined; current.staleRevisions.clear();
      current.blocked = false; current.blockedAt = null; dirty = true;
    }
    for (const [seiban, baseline] of current.awaitingItems) {
      const present = options.items.filter((item) => item.fseiban === seiban);
      if (options.items !== baseline.items && (present.length > 0
        ? present.some((item) => !baseline.stale.get(item.itemId)?.has(item.itemRevision) &&
          !baseline.items.some((old) => old.itemId === item.itemId && old.itemRevision === item.itemRevision))
        : options.sourceRevision !== baseline.sourceRevision)) {
        current.awaitingItems.delete(seiban); dirty = true;
      }
    }
    for (const item of options.items) {
      const saved = current.confirmed.get(item.itemId);
      if (saved && (item.itemRevision === saved.item.itemRevision || !saved.stale.has(item.itemRevision))) {
        current.confirmed.delete(item.itemId); dirty = true;
      }
    }
    for (const [id, timing] of current.mountTimings) {
      if (id.startsWith('test:')) continue;
      const counting = options.items.find((item) => item.itemId === id)?.countingStartedAt;
      if (!counting || !timing.superseded.has(counting)) {
        current.mountTimings.delete(id); dirty = true;
      }
    }
    for (const [resource, saved] of current.laneRevisions) {
      const viewed = options.laneRevisions?.[resource];
      if (viewed && !saved.superseded.has(viewed)) current.laneRevisions.delete(resource);
    }
    const savedOrder = current.confirmedOrder;
    if (savedOrder && (savedOrder.sourceRevision === options.sourceRevision || !savedOrder.stale.has(options.sourceRevision))) {
      current.confirmedOrder = null; dirty = true;
    }
    if (!current.confirmedOrder && !current.staleRevisions.has(options.sourceRevision)) {
      current.sourceRevision = options.sourceRevision; current.savedRevision = undefined; current.staleRevisions.clear();
    }
    if (dirty) changed();
  // State is reconstructed only when the owning board scope changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.scope, options.items, options.order, options.sourceRevision, options.laneRevisions, revision, changed]);

  const display = useMemo(() => {
    const current = state.current;
    if (current.scope !== options.scope) return { items: options.items, order: options.order, uncheckedFseibans: options.uncheckedFseibans ?? [] };
    let result: PlanningBoardWriteDisplay = {
      items: options.items.map((item) => {
        const saved = current.confirmed.get(item.itemId)?.item;
        const base = saved ? savedFields(item, saved) : item;
        return applySavedMountTiming(base, current.mountTimings.get(item.itemId));
      }),
      order: current.confirmedOrder?.order ?? options.order,
      uncheckedFseibans: current.confirmedOrder?.uncheckedFseibans ?? options.uncheckedFseibans ?? []
    };
    for (const write of current.writes) result = write.apply(result);
    return result;
  // Ref-owned queue mutations invalidate the projection through revision.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.scope, options.items, options.order, options.uncheckedFseibans, revision]);

  const testBarTiming = useMemo(() => ({
    project: (bars: GrindingPlanningBoardTestBar[]) => {
      const current = state.current;
      if (current.scope !== options.scope) return bars;
      const pending = current.writes.flatMap((write) => write.testBarMountTiming ?? []);
      const projected = bars.map((bar) => {
        let item = applySavedMountTiming(bar, current.mountTimings.get(bar.itemId));
        for (const timing of pending) {
          if (item.itemId === timing.itemId && item.countingStartedAt === timing.expectedCountingStartedAt) {
            item = { ...item, countingStartedAt: timing.countingStartedAt };
          }
        }
        return item;
      });
      return projected.some((bar, index) => bar !== bars[index]) ? projected : bars;
    },
    reconcile: (bars: GrindingPlanningBoardTestBar[]) => {
      const current = state.current;
      if (current.scope !== options.scope || current.running || current.recovering) return;
      let dirty = false;
      for (const [id, timing] of current.mountTimings) {
        if (!id.startsWith('test:')) continue;
        const counting = bars.find((bar) => bar.itemId === id)?.countingStartedAt;
        if (!counting || !timing.superseded.has(counting)) dirty = current.mountTimings.delete(id) || dirty;
      }
      if (dirty) changed();
    }
  // Ref-owned timings and writes change with revision.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [options.scope, revision, changed]);

  useEffect(() => gate.subscribeReadOnly(() => {
    const current = state.current;
    for (const write of current.writes) write.onDiscarded?.();
    current.writes = [];
    state.current = { ...current, writes: [], confirmed: new Map(), mountTimings: new Map(), laneRevisions: new Map(), confirmedOrder: null, staleRevisions: new Set(), awaitingItems: new Map(), blockedAt: null, running: false, recovering: 0, blocked: false };
  }), [gate]);

  const enqueue = useCallback((write: PlanningBoardWrite): boolean => {
    if (!gate.attempt()) return false;
    const generation = gate.generation();
    const current = state.current;
    if (current.scope !== latest.current.scope || current.blocked || current.recovering || write.seibans.some((id) => current.awaitingItems.has(id))) return false;
    current.writes.push({ ...write, viewedRevision: latest.current.sourceRevision, viewedChecks: latest.current.uncheckedFseibans ?? [], viewedOrder: latest.current.order,
      laneBaseline: write.laneBaseline ?? latest.current.laneRevisions });
    changed();
    if (current.running) return true;
    current.running = true;
    if (!write.quiet) latest.current.onStart(write.label);
    const run = async () => {
      let failed = false;
      let needsRefresh = false;
      let affectsLoad = false;
      let lastLabel = write.quiet ? null : write.label;
      try {
        while (mounted.current && current === state.current && current.writes.length > 0) {
          const next = current.writes[0];
          if (!next.quiet) lastLabel = next.successLabel ?? next.label;
          affectsLoad ||= next.affectsLoad !== false;
          const viewedRevision = current.confirmedOrder?.sourceRevision ?? next.viewedRevision;
          const viewed = next.guardOrder ? parsePlanningBoardRevision(viewedRevision) : undefined;
          const ownSave = viewed && current.savedRevision === current.sourceRevision ? parsePlanningBoardRevision(current.sourceRevision) : undefined;
          const advance = ownSave && viewed && ownSave.boardVersion > viewed.boardVersion ? ownSave : undefined;
          const requestRevision = !next.guardOrder ? current.sourceRevision : advance
            ? JSON.stringify({ ...viewed, boardVersion: advance.boardVersion }) : viewedRevision;
          const requestItems = latest.current.items;
          const isCurrent = () => mounted.current && current === state.current && generation === gate.generation();
          const sentLanes = new Map<string, string>();
          try {
            const laneRevisions: PlanningBoardWriteContext['laneRevisions'] = next.laneBaseline && ((resources) => Object.fromEntries(resources.flatMap((cd) => {
              const key = cd?.trim().toUpperCase() || '未設定';
              const viewed = next.laneBaseline![key];
              if (!viewed) return [];
              const saved = current.laneRevisions.get(key);
              const revision = saved?.superseded.has(viewed) ? saved.revision : viewed;
              sentLanes.set(key, revision);
              return [[key, revision]];
            })));
            const result = await gate.run(() => next.save({
              sourceRevision: requestRevision,
              order: current.confirmedOrder?.order ?? next.viewedOrder,
              expectedUncheckedFseibans: advance ? current.confirmedOrder?.uncheckedFseibans ?? next.viewedChecks : undefined,
              item: (original) => current.confirmed.get(original.itemId)?.item ?? original,
              laneRevisions,
              laneGuard: (category, resources) => laneRevisions ? { laneCategory: category, laneRevisions: laneRevisions(resources) } : {},
            }));
            if (!isCurrent()) return;
            // Incorporate all acknowledged lanes, including lanes outside the request.
            for (const [key, revision] of Object.entries(result.laneRevisions ?? {})) {
              const previous = current.laneRevisions.get(key);
              const baseline = result.previousLaneRevisions?.[key] ?? sentLanes.get(key) ?? previous?.revision ?? next.laneBaseline?.[key];
              if (baseline === revision) continue;
              const superseded = new Set(previous && previous.revision === baseline ? previous.superseded : []);
              if (baseline) superseded.add(baseline);
              superseded.delete(revision);
              current.laneRevisions.set(key, { revision, superseded });
            }
            if (result.mountTiming) {
              const timing = result.mountTiming;
              const previous = current.mountTimings.get(timing.itemId);
              current.mountTimings.set(timing.itemId, { countingStartedAt: timing.countingStartedAt,
                superseded: new Set([...(previous?.countingStartedAt === timing.expectedCountingStartedAt ? previous.superseded : []), timing.expectedCountingStartedAt]) });
            }
            if (result.awaitItemRefresh) {
              const stale = new Map([...current.confirmed].map(([id, saved]) => [id, new Set([...saved.stale, saved.item.itemRevision])]));
              for (const seiban of next.seibans) current.awaitingItems.set(seiban, { items: requestItems, sourceRevision: requestRevision, stale });
            }
            const savedRevision = result.sourceRevision ?? current.sourceRevision;
            if (savedRevision !== current.sourceRevision) {
              current.staleRevisions.add(requestRevision);
              current.staleRevisions.add(current.sourceRevision);
              current.staleRevisions.delete(savedRevision);
              current.sourceRevision = savedRevision;
              current.savedRevision = result.sourceRevision !== requestRevision ? savedRevision : undefined;
            }
            const latestById = new Map(latest.current.items.map((item) => [item.itemId, item]));
            const requestById = requestItems === latest.current.items ? latestById : new Map(requestItems.map((item) => [item.itemId, item]));
            for (const item of result.items ?? []) {
              const previous = current.confirmed.get(item.itemId);
              const base = latestById.get(item.itemId);
              const stale = new Set(previous?.stale);
              if (previous) stale.add(previous.item.itemRevision);
              const requestItem = requestById.get(item.itemId);
              if (requestItem) stale.add(requestItem.itemRevision);
              current.confirmed.set(item.itemId, { item: base ? savedFields(base, item) : item, stale });
            }
            if (result.order || result.uncheckedFseibans) {
              const stale = new Set([...current.staleRevisions, ...(current.confirmedOrder?.stale ?? [])]);
              stale.add(requestRevision);
              if (current.confirmedOrder) stale.add(current.confirmedOrder.sourceRevision);
              current.confirmedOrder = { order: result.order ?? current.confirmedOrder?.order ?? next.viewedOrder,
                uncheckedFseibans: result.uncheckedFseibans ?? current.confirmedOrder?.uncheckedFseibans ?? latest.current.uncheckedFseibans ?? [],
                sourceRevision: current.sourceRevision, stale };
            }
            current.writes.shift();
            needsRefresh = true;
            next.onSaved?.(result);
            changed();
          } catch (error) {
            if (!isCurrent()) return;
            failed = true;
            needsRefresh = false;
            const cancelled = [next];
            current.writes = current.writes.slice(1).filter((candidate) => {
              if (!cancelled.some((prior) => overlap(prior, candidate) || Boolean(candidate.laneBaseline && isPlanningBoardWriteConflict(error) &&
                candidate.laneResources?.some((cd) => prior.laneResources?.includes(cd))))) return true;
              cancelled.push(candidate); return false;
            });
            // Undo the newest accepted UI changes first.
            for (const cancelledWrite of [...cancelled].reverse()) cancelledWrite.onFailed?.(error);
            current.recovering += 1;
            latest.current.onError(error);
            changed();
            try {
              const refreshed = await latest.current.refresh(affectsLoad);
              if (!isCurrent()) return;
              const revision = readRefreshedRevision(refreshed) ?? latest.current.sourceRevision;
              if (revision !== current.sourceRevision && !isOlderPlanningBoardRevision(revision, current.sourceRevision) &&
                !current.staleRevisions.has(revision) && !current.confirmedOrder?.stale.has(revision)) {
                current.staleRevisions.add(current.sourceRevision);
                current.sourceRevision = revision;
                if (current.confirmedOrder && !current.confirmedOrder.stale.has(revision)) current.confirmedOrder = null;
              }
            } catch {
              if (!mounted.current || current !== state.current || generation !== gate.generation()) return;
              current.blockedAt = { items: latest.current.items, sourceRevision: latest.current.sourceRevision };
              current.blocked = true;
              for (const pending of [...current.writes].reverse()) pending.onFailed?.(error);
              current.writes = [];
            } finally {
              if (current === state.current && generation === gate.generation()) { current.recovering -= 1; changed(); }
            }
            if (current.blocked) break;
          }
        }
        if (!mounted.current || current !== state.current || generation !== gate.generation()) return;
        if (!failed && lastLabel !== null) latest.current.onSuccess(lastLabel);
        if (needsRefresh) {
          // One reconciliation per drained batch, rather than one refetch per click.
          void Promise.resolve().then(() => { if (current === state.current && generation === gate.generation()) return latest.current.refresh(affectsLoad, current.sourceRevision); }).catch(() => {
            // Keep confirmed writes visible until polling or explicit refresh reconciles them.
          });
        }
      } finally {
        current.running = false;
        if (current === state.current && generation === gate.generation()) changed();
      }
    };
    void run();
    return true;
  }, [changed, gate]);

  const acceptRefreshedState = useCallback(() => {
    if (state.current.running) return;
    state.current.confirmed.clear(); state.current.confirmedOrder = null;
    state.current.mountTimings.clear(); state.current.laneRevisions.clear();
    state.current.sourceRevision = latest.current.sourceRevision; state.current.savedRevision = undefined;
    state.current.blocked = false; state.current.blockedAt = null; state.current.staleRevisions.clear(); state.current.awaitingItems.clear();
    changed();
  }, [changed]);
  const recoverConflict = useCallback(async () => {
    const current = state.current;
    const generation = gate.generation();
    current.recovering += 1;
    changed();
    try {
      readRefreshedRevision(await latest.current.refresh());
    } catch {
      if (mounted.current && current === state.current && generation === gate.generation()) {
        current.blockedAt = { items: latest.current.items, sourceRevision: latest.current.sourceRevision };
        current.blocked = true;
      }
    } finally {
      if (current === state.current && generation === gate.generation()) { current.recovering -= 1; changed(); }
    }
  }, [changed, gate]);
  const hasPendingSeiban = useCallback((fseiban: string, wholeOnly = false) => state.current.awaitingItems.has(fseiban) || state.current.writes.some((write) =>
    (!wholeOnly || write.wholeSeiban) && write.seibans.includes(fseiban)), []);
  return { ...display, enqueue, testBarTiming, pendingQuietOnly: state.current.writes.every(write => write.quiet), pending: state.current.running || state.current.recovering > 0,
    blocked: state.current.blocked || state.current.recovering > 0, hasPendingSeiban, acceptRefreshedState, recoverConflict };
}
