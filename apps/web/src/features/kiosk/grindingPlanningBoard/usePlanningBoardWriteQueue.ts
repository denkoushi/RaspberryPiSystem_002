import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { planningBoardItemResource } from './planningBoardItemResource';
import { isOlderPlanningBoardRevision, parsePlanningBoardRevision } from './planningBoardPageModel';
import { PieceOperationBlockedError, withPieceOpResult } from './planningBoardPieceOps';
import { isPlanningBoardWriteConflict } from './planningBoardWriteConflict';
import { sharePlanningBoardItems } from './usePlanningBoardQueryData';

import type { GrindingPlanningBoardTestBar, GrindingPlanningBoardItem, GrindingPlanningBoardLaneRevisions, GrindingPlanningBoardCategory, SessakuPiecesMutationResponse } from '@raspi-system/shared-types';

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
  pieceSet?: SessakuPiecesMutationResponse;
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
  exclusive?: boolean;
  reportFailure?: (error: unknown) => void;
  recoverAfterFailure?: (error: unknown) => boolean;
  refreshAfterFailure?: (error: unknown) => boolean;
  testBarMountTiming?: MountTiming;
  itemIds: readonly string[];
  seibans: readonly string[];
  wholeSeiban?: boolean;
  order?: boolean;
  guardOrder?: boolean;
  laneBaseline?: GrindingPlanningBoardLaneRevisions;
  laneResources?: readonly (string | null)[];
  itemWrite?: { id: string; part: string; wait: boolean };
  refreshLanes?: boolean;
  refreshPart?: boolean;
  apply: (display: PlanningBoardWriteDisplay) => PlanningBoardWriteDisplay;
  save: (context: PlanningBoardWriteContext) => Promise<PlanningBoardWriteResult>;
  onSaved?: (result: PlanningBoardWriteResult) => void;
  onFailed?: (error: unknown) => void;
  onDiscarded?: () => void;
};
const NO_ITEM_IDS: ReadonlySet<string> = new Set();
type QueuedWrite = PlanningBoardWrite & { viewedRevision: string; viewedChecks: string[]; viewedOrder: string[] };
type SavedRevision = { revision: string; superseded: Set<string> };
type Confirmed = { item: GrindingPlanningBoardItem; stale: Set<string> };
type Options = {
  scope: string;
  items: GrindingPlanningBoardItem[];
  order: string[];
  uncheckedFseibans?: string[];
  sourceRevision: string;
  snapshotId?: string;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  /** savedSourceRevision: the board revision after this batch's own saves; load may be kept only if the refetch returns it. */
  refresh: (affectsLoad?: boolean, savedSourceRevision?: string) => Promise<unknown>;
  onStart: (label: string) => void;
  onSuccess: (label: string) => void;
  onError: (error: unknown) => void;
};

function readRefreshedBoard(result: unknown) {
  if (!result || typeof result !== 'object') return;
  if ('isError' in result && result.isError) throw new Error('Refresh failed');
  const data = 'data' in result ? result.data : null;
  return data && typeof data === 'object' && 'sourceRevision' in data && typeof data.sourceRevision === 'string'
    ? data as Pick<Options, 'sourceRevision' | 'items' | 'laneRevisions'> : undefined;
}

const laneKey = (resource: string | null) => resource?.trim().toUpperCase() || '未設定';

function overlap(a: PlanningBoardWrite, b: PlanningBoardWrite, scopedOrder = false): boolean {
  return Boolean(a.order && b.order && (!scopedOrder || !a.laneResources?.length || !b.laneResources?.length ||
    a.laneResources.some((resource) => b.laneResources?.some((other) => laneKey(resource) === laneKey(other))))) ||
    a.itemIds.some((id) => b.itemIds.includes(id)) ||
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

function newerItem(item: GrindingPlanningBoardItem, candidate: GrindingPlanningBoardItem | undefined) {
  if (!candidate) return item;
  const pieceVersion = item.pieceSetVersion ?? 0;
  const candidatePieceVersion = candidate.pieceSetVersion ?? 0;
  return candidatePieceVersion > pieceVersion || (candidatePieceVersion === pieceVersion && candidate.version > item.version)
    ? candidate : item;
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
    pieceSets: new Map<string, SessakuPiecesMutationResponse>(),
    mountTimings: new Map<string, KeptMountTiming>(), laneRevisions: new Map<string, SavedRevision>(),
    dirtyLanes: new Map<string, symbol>(), dirtyParts: new Map<string, symbol>(),
    refreshedParts: new Map<string, Map<string, GrindingPlanningBoardItem>>(),
    refreshing: undefined as symbol | undefined, resume: undefined as ((retry: boolean) => void) | undefined,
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
    const saving = current.running && !current.recovering && !current.resume;
    const unsent = current.writes.slice(saving ? 1 : 0);
    for (const write of unsent.reverse()) write.onFailed?.(new Error('Board unmounted'));
    if (saving) current.writes[0]?.onDiscarded?.();
    current.writes = [];
    current.resume?.(false);
  }; }, []);
  useEffect(() => {
    const current = state.current;
    if (current.scope !== options.scope) {
      state.current = createState();
      current.resume?.(false);
      changed();
      return;
    }
    if ((current.running && !current.resume) || current.recovering || isOlderPlanningBoardRevision(options.sourceRevision, current.sourceRevision)) return;
    let dirty = false;
    for (const [parent, saved] of current.pieceSets) {
      if (options.items.some((item) => (item.parentItemId ?? item.itemId) === parent &&
        (item.pieceSetVersion ?? -1) >= saved.pieceSetVersion)) {
        current.pieceSets.delete(parent); dirty = true;
      }
    }
    if (current.blocked && current.blockedAt && (current.blockedAt.sourceRevision !== options.sourceRevision || current.blockedAt.items !== options.items)) {
      current.confirmed.clear(); current.confirmedOrder = null;
      current.mountTimings.clear(); current.laneRevisions.clear();
      current.sourceRevision = options.sourceRevision; current.savedRevision = undefined; current.staleRevisions.clear();
      current.blocked = false; current.blockedAt = null; dirty = true;
    }
    for (const [seiban, baseline] of current.awaitingItems) {
      const present = options.items.filter((item) => item.fseiban === seiban);
      // Shared refetches keep an unchanged array, so a new source revision also counts as a new read.
      if ((options.items !== baseline.items || options.sourceRevision !== baseline.sourceRevision) && (present.length > 0
        ? present.some((item) => !baseline.stale.get(item.itemId)?.has(item.itemRevision) &&
          !baseline.items.some((old) => old.itemId === item.itemId && old.itemRevision === item.itemRevision))
        : options.sourceRevision !== baseline.sourceRevision)) {
        current.awaitingItems.delete(seiban); dirty = true;
        current.resume?.(false);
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
      if (viewed && viewed !== saved.revision && !saved.superseded.has(viewed)) current.laneRevisions.delete(resource);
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
  useEffect(() => { state.current.resume?.(true); }, [options.items, options.laneRevisions, options.snapshotId]);

  const previousDisplay = useRef<{ scope: string; items: PlanningBoardDisplayItem[] } | undefined>(undefined);
  const display = useMemo(() => {
    const current = state.current;
    if (current.scope !== options.scope) return { items: options.items, order: options.order, uncheckedFseibans: options.uncheckedFseibans ?? [] };
    let result: PlanningBoardWriteDisplay = {
      items: [...current.pieceSets.values()].reduce<PlanningBoardDisplayItem[]>((items, saved) => withPieceOpResult(items, saved), options.items).map((item) => {
        const saved = current.confirmed.get(item.itemId)?.item;
        const base = saved ? savedFields(item, saved) : item;
        return applySavedMountTiming(base, current.mountTimings.get(item.itemId));
      }),
      order: current.confirmedOrder?.order ?? options.order,
      uncheckedFseibans: current.confirmedOrder?.uncheckedFseibans ?? options.uncheckedFseibans ?? []
    };
    for (const write of current.writes) result = write.apply(result);
    if (previousDisplay.current?.scope === options.scope) {
      // Acknowledgements and the subsequent GET can produce the same projection.
      result = { ...result, items: sharePlanningBoardItems(previousDisplay.current.items, result.items) };
    }
    return result;
  // Ref-owned queue mutations invalidate the projection through revision.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.scope, options.items, options.order, options.uncheckedFseibans, revision]);
  useLayoutEffect(() => { previousDisplay.current = { scope: options.scope, items: display.items }; }, [options.scope, display.items]);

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
    state.current = { ...current, writes: [], confirmed: new Map(), pieceSets: new Map(), mountTimings: new Map(), laneRevisions: new Map(), confirmedOrder: null, staleRevisions: new Set(), awaitingItems: new Map(), dirtyLanes: new Map(), dirtyParts: new Map(), refreshedParts: new Map(), refreshing: undefined, resume: undefined, blockedAt: null, running: false, recovering: 0, blocked: false };
    current.resume?.(false);
  }), [gate]);

  const enqueue = useCallback((write: PlanningBoardWrite): boolean => {
    if (!gate.attempt()) return false;
    const generation = gate.generation();
    const current = state.current;
    if (current.scope !== latest.current.scope || current.blocked || current.recovering ||
      current.writes.some((pending) => !(write.itemWrite?.wait && pending.itemWrite) &&
        (write.exclusive || pending.exclusive) && overlap(pending, write)) ||
      (!write.itemWrite?.wait && write.seibans.some((id) => current.awaitingItems.has(id)))) return false;
    current.writes.push({ ...write, viewedRevision: latest.current.sourceRevision, viewedChecks: latest.current.uncheckedFseibans ?? [], viewedOrder: latest.current.order,
      laneBaseline: write.laneBaseline ?? latest.current.laneRevisions });
    changed();
    if (current.running) { current.resume?.(true); return true; }
    current.running = true;
    if (!write.quiet) latest.current.onStart(write.label);
    const run = async () => {
      let failed = false;
      let needsRefresh = false;
      let affectsLoad = false;
      let retryRefresh = true;
      let lastLabel = write.quiet ? null : write.label;
      const isCurrent = () => mounted.current && current === state.current && generation === gate.generation();
      const refresh = () => {
        const lanes = [...current.dirtyLanes];
        const parts = [...current.dirtyParts];
        const request = Symbol();
        current.refreshing = request;
        void Promise.resolve().then(() => isCurrent() && latest.current.refresh(affectsLoad, current.sourceRevision)).then((result) => {
          if (!isCurrent() || current.refreshing !== request) return;
          const board = readRefreshedBoard(result);
          if (!board || isOlderPlanningBoardRevision(board.sourceRevision, current.sourceRevision)) return;
          for (const [lane, token] of lanes) {
            const revision = board.laneRevisions?.[lane];
            if (!revision || current.dirtyLanes.get(lane) !== token) continue;
            const previous = current.laneRevisions.get(lane);
            const superseded = new Set(previous?.superseded);
            if (previous) superseded.add(previous.revision);
            for (const baseline of [latest.current.laneRevisions, ...current.writes.map((pending) => pending.laneBaseline)]) {
              if (baseline?.[lane]) superseded.add(baseline[lane]);
            }
            superseded.delete(revision);
            current.laneRevisions.set(lane, { revision, superseded });
            current.dirtyLanes.delete(lane);
          }
          if (Array.isArray(board.items)) for (const [part, token] of parts) {
            if (current.dirtyParts.get(part) !== token) continue;
            current.refreshedParts.set(part, new Map(board.items.filter((item) => item.fhincd?.trim() === part).map((item) => [item.itemId, item])));
            current.dirtyParts.delete(part);
          }
          current.resume?.(false);
        }).catch(() => {
          // Keep dependent writes queued until a later refresh succeeds.
        }).finally(() => { if (current.refreshing === request) current.refreshing = undefined; });
      };
      const waitsForRead = (pending: QueuedWrite) =>
        Boolean(!pending.itemWrite && pending.laneBaseline && pending.laneResources?.length &&
          (pending.laneResources.some((resource) => current.dirtyLanes.has(laneKey(resource))) ||
            pending.itemIds.some((id) => {
              const saved = current.confirmed.get(id)?.item;
              return saved && current.dirtyLanes.has(laneKey(planningBoardItemResource(saved)));
            }))) ||
        Boolean(pending.itemWrite && (current.dirtyParts.has(pending.itemWrite.part) ||
          pending.seibans.some((id) => current.awaitingItems.has(id))));
      try {
        while (isCurrent() && current.writes.length > 0) {
          const index = current.writes.findIndex((pending, index) => !waitsForRead(pending) &&
            !current.writes.slice(0, index).some((prior) => overlap(prior, pending, true)));
          if (index < 0) {
            if (needsRefresh || (retryRefresh && !current.refreshing)) refresh();
            needsRefresh = false;
            retryRefresh = false;
            await new Promise<void>((resolve) => { current.resume = (retry) => {
              current.resume = undefined;
              retryRefresh = retry;
              resolve();
            }; });
            continue;
          }
          const [next] = current.writes.splice(index, 1);
          current.writes.unshift(next);
          if (!next.quiet) lastLabel = next.successLabel ?? next.label;
          affectsLoad ||= next.affectsLoad !== false;
          const viewedRevision = current.confirmedOrder?.sourceRevision ?? next.viewedRevision;
          const viewed = next.guardOrder ? parsePlanningBoardRevision(viewedRevision) : undefined;
          const ownSave = viewed && current.savedRevision === current.sourceRevision ? parsePlanningBoardRevision(current.sourceRevision) : undefined;
          const advance = ownSave && viewed && ownSave.boardVersion > viewed.boardVersion ? ownSave : undefined;
          const requestRevision = !next.guardOrder ? current.sourceRevision : advance
            ? JSON.stringify({ ...viewed, boardVersion: advance.boardVersion }) : viewedRevision;
          const { items: requestItems, sourceRevision: readRevision } = latest.current;
          const sentLanes = new Map<string, string>();
          try {
            const laneRevisions: PlanningBoardWriteContext['laneRevisions'] = next.laneBaseline && ((resources) => Object.fromEntries(resources.flatMap((cd) => {
              const key = laneKey(cd);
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
              item: (original) => newerItem(current.confirmed.get(original.itemId)?.item ?? original,
                current.refreshedParts.get(original.fhincd?.trim() ?? '')?.get(original.itemId)),
              laneRevisions,
              laneGuard: (category, resources) => laneRevisions ? { laneCategory: category, laneRevisions: laneRevisions(resources) } : {},
            }));
            if (!isCurrent()) return;
            if (next.refreshPart && next.itemWrite) current.dirtyParts.set(next.itemWrite.part, Symbol());
            if (next.refreshLanes && latest.current.laneRevisions) {
              const affected = new Set([...next.itemIds, ...(result.pieceSet?.affectedItemIds ?? [])]);
              for (const item of [...requestItems, ...(result.pieceSet?.pieces ?? [])]) {
                if (affected.has(item.itemId) || affected.has(item.parentItemId ?? '') ||
                  (next.refreshPart && item.fhincd?.trim() === next.itemWrite?.part)) {
                  current.dirtyLanes.set(laneKey(planningBoardItemResource(item)), Symbol());
                }
              }
              for (const resource of next.laneResources ?? []) current.dirtyLanes.set(laneKey(resource), Symbol());
            }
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
              for (const seiban of next.seibans) current.awaitingItems.set(seiban, { items: requestItems, sourceRevision: readRevision, stale });
            }
            if (result.pieceSet && Number.isSafeInteger(result.pieceSet.pieceSetVersion)) {
              const saved = result.pieceSet;
              current.pieceSets.set(saved.parentItemId, saved);
              for (const id of new Set([...next.itemIds, ...(saved.affectedItemIds ?? [])])) {
                current.confirmed.delete(id);
                current.mountTimings.delete(id);
              }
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
            const cancelled = [next];
            current.writes = current.writes.slice(1).filter((candidate) => {
              if (!cancelled.some((prior) => overlap(prior, candidate) || Boolean(candidate.laneBaseline && isPlanningBoardWriteConflict(error) &&
                candidate.laneResources?.some((cd) => prior.laneResources?.includes(cd))))) return true;
              cancelled.push(candidate); return false;
            });
            // Undo the newest accepted UI changes first.
            for (const cancelledWrite of [...cancelled].reverse()) cancelledWrite.onFailed?.(error);
            (next.reportFailure ?? latest.current.onError)(error);
            changed();
            if (next.recoverAfterFailure && !next.recoverAfterFailure(error)) {
              needsRefresh ||= next.refreshAfterFailure?.(error) ?? false;
              continue;
            }
            needsRefresh = false;
            current.recovering += 1;
            try {
              const refreshed = await latest.current.refresh(affectsLoad);
              if (!isCurrent()) return;
              const revision = readRefreshedBoard(refreshed)?.sourceRevision ?? latest.current.sourceRevision;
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
              if (current === state.current && generation === gate.generation()) {
                current.recovering -= 1; changed();
              }
            }
            if (current.blocked) break;
          }
        }
        if (!mounted.current || current !== state.current || generation !== gate.generation()) return;
        if (!failed && lastLabel !== null) latest.current.onSuccess(lastLabel);
        if (needsRefresh) refresh();
      } finally {
        current.running = false;
        if (current === state.current && generation === gate.generation()) changed();
      }
    };
    void run();
    return true;
  }, [changed, gate]);

  const runItemWrite = useCallback(<T,>(item: GrindingPlanningBoardItem, save: (context: PlanningBoardWriteContext) => Promise<T>,
    options?: {
      pieceSet?: (saved: T) => SessakuPiecesMutationResponse;
      recover?: (error: unknown) => boolean;
      refreshOnFailure?: (error: unknown) => boolean;
      affectsLoad?: boolean;
      refreshLanes?: boolean;
      refreshPart?: boolean;
      wait?: boolean;
    }): Promise<T> => {
    const parent = item.parentItemId ?? item.itemId;
    const itemIds = new Set([parent, item.itemId]);
    for (const candidate of latest.current.items) if (candidate.parentItemId === parent) itemIds.add(candidate.itemId);
    for (const candidate of state.current.pieceSets.get(parent)?.pieces ?? []) itemIds.add(candidate.itemId);
    return new Promise<T>((resolve, reject) => {
      let saved: T;
      const accepted = enqueue({
        label: '', quiet: true, exclusive: true, itemIds: [...itemIds], seibans: [item.fseiban], affectsLoad: options?.affectsLoad,
        itemWrite: { id: item.itemId, part: item.fhincd?.trim() ?? '', wait: options?.wait ?? false },
        laneResources: [planningBoardItemResource(item)], refreshLanes: options?.refreshLanes, refreshPart: options?.refreshPart,
        apply: (display) => display,
        save: async (context) => {
          const current = state.current;
          const pieces = current.pieceSets.get(parent)?.pieces;
          const fresh = current.refreshedParts.get(item.fhincd?.trim() ?? '');
          saved = await save({ ...context, item: (original) => {
            const acknowledged = context.item(original);
            const replacement = pieces?.find((piece) => piece.itemId === original.itemId) ??
              (options?.wait || fresh ? latest.current.items.find((candidate) => candidate.itemId === original.itemId) : undefined);
            return newerItem(acknowledged, replacement);
          } });
          return { pieceSet: options?.pieceSet?.(saved) };
        },
        reportFailure: () => {},
        recoverAfterFailure: options?.recover ?? isPlanningBoardWriteConflict,
        refreshAfterFailure: options?.refreshOnFailure,
        onSaved: () => resolve(saved),
        onFailed: reject,
        onDiscarded: () => reject(new PieceOperationBlockedError('保存中…'))
      });
      if (!accepted) reject(new PieceOperationBlockedError('保存中…'));
    });
  }, [enqueue]);
  const hasPendingItem = useCallback((item: GrindingPlanningBoardItem) => {
    const parent = item.parentItemId ?? item.itemId;
    const current = state.current;
    return current.writes.some((write) => write.itemIds.includes(item.itemId) || write.itemIds.includes(parent) ||
      (write.wholeSeiban && write.seibans.includes(item.fseiban)));
  }, []);
  const exclusiveItemIds = useMemo(() => {
    const ids = state.current.writes.flatMap((write) => !write.exclusive ? [] :
      write.itemWrite && write.affectsLoad === false ? [write.itemWrite.id] : write.itemIds);
    return ids.length ? new Set(ids) : NO_ITEM_IDS;
  },
    // Queue state is ref-owned.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [revision]);
  const acceptRefreshedState = useCallback(() => {
    if (state.current.running) return;
    state.current.confirmed.clear(); state.current.confirmedOrder = null;
    state.current.pieceSets.clear();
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
      readRefreshedBoard(await latest.current.refresh());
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
  return { ...display, enqueue, runItemWrite, hasPendingItem, exclusiveItemIds, testBarTiming,
    pending: state.current.running || state.current.recovering > 0,
    blocked: state.current.blocked || state.current.recovering > 0, hasPendingSeiban, acceptRefreshedState, recoverConflict };
}
