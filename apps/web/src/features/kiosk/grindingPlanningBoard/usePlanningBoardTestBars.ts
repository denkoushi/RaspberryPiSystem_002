import { planningBoardRankBand, planningBoardTestBarBand } from '@raspi-system/shared-types';
import { QueryClientContext } from '@tanstack/react-query';
import { useContext, useEffect, useRef, useState } from 'react';

import { createKioskGrindingPlanningBoardTestBar, mutateKioskGrindingPlanningBoardTestBar } from '../../../api/domains/production-schedule/grinding-planning-board';
import { productionScheduleQueryKeys } from '../../../api/queryKeys/productionSchedule';

import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { latestItem } from './planningBoardLatestItem';
import { isOlderPlanningBoardRevision } from './planningBoardPageModel';
import { isPendingPlanningTestBar } from './planningBoardReorderBand';
import { planningBoardLaneBars } from './sortGrindingPlanningBoardItems';

import type { laneAlternation } from './gantt/planningBoardAlternateOrder';
import type { ResourceOrderHistory } from './planningBoardPageModel';
import type { PlanningBoardWriteContext, PlanningBoardWriteResult, usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardResponse, GrindingPlanningBoardTestBar, GrindingPlanningBoardTestBarAction, GrindingPlanningBoardTestBarMutationRequest, GrindingPlanningBoardTestBarMutationResponse } from '@raspi-system/shared-types';

export { isPendingPlanningTestBar };

const EMPTY: GrindingPlanningBoardTestBar[] = [];
const clearedMount = { mountedResourceCd: null, mountedPalletNo: null, countingStartedAt: null } as const;
export type PlanningBoardTestBarControls = {
  bars: GrindingPlanningBoardTestBar[];
  nextSequence: number;
  selectedId: string | null;
  selectedBar: GrindingPlanningBoardTestBar | null;
  /** Marks for what the user has open besides test bars; each opening adds a new object. */
  opened?: Set<object>;
  select: (item: GrindingPlanningBoardBar, selected: boolean) => void;
  create: (resource: string, minutes: number, after?: GrindingPlanningBoardBar, partName?: string | null) => Promise<boolean>;
  copyAfter?: (copies: readonly { source: GrindingPlanningBoardTestBar; after: GrindingPlanningBoardBar }[]) => void;
  rename: (item: GrindingPlanningBoardTestBar, partName: string) => boolean;
  insertionLane?: (resource: string) => readonly GrindingPlanningBoardBar[];
  remove: (item: GrindingPlanningBoardTestBar) => void;
  complete: (item: GrindingPlanningBoardTestBar, intent: 'complete' | 'incomplete') => void;
  setMount?: (item: GrindingPlanningBoardTestBar, mounted: boolean, palletNo?: number) => boolean;
  changeMinutes: (item: GrindingPlanningBoardTestBar, minutes: number) => void;
  /** The latest record of a bar drawn one change behind; undefined once it has left the board. */
  latestBar?: (bar: GrindingPlanningBoardTestBar) => GrindingPlanningBoardTestBar | undefined;
  currentTestBar: (context: PlanningBoardWriteContext, bar: GrindingPlanningBoardTestBar) => GrindingPlanningBoardTestBar;
  accept: (result: PlanningBoardWriteResult) => void;
  /** Until a save answers, test bars take their temporary ranks from the same map as the bars around them. */
  previewOrder?: (ranks: ReadonlyMap<string, number>) => (() => void) | undefined;
  previewRanks?: (ranks: ReadonlyMap<string, { alternateRank: number; resourceCd?: string }>) => () => void;
  undo: (entry: ResourceOrderHistory, done: () => void) => boolean;
  reorder?: (item: GrindingPlanningBoardBar, target: GrindingPlanningBoardBar, placement: 'before' | 'after', fromShelf?: true) => void;
  disabled: boolean;
};
export function usePlanningBoardTestBars({ data, alternate, scope, items = data?.items ?? [], enqueue, remember, disabled, testBarTiming }: {
  data: Omit<GrindingPlanningBoardResponse, 'snapshotId' | 'nextCursor'> | undefined;
  alternate?: ReturnType<typeof laneAlternation>;
  scope?: string;
  items?: GrindingPlanningBoardItem[];
  enqueue: ReturnType<typeof usePlanningBoardWriteQueue>['enqueue'];
  testBarTiming?: ReturnType<typeof usePlanningBoardWriteQueue>['testBarTiming'];
  remember: (item: GrindingPlanningBoardTestBar, action: NonNullable<ResourceOrderHistory['testBarUndo']>['action'], restoreAfterItemId?: string | null) => void;
  disabled: boolean;
}): PlanningBoardTestBarControls {
  const { enabled: offlineEnabled, refreshRead, localOperationEnabled, outbox } = usePlanningBoardOffline();
  const queryClient = useContext(QueryClientContext);
  const refreshCandidates = () => {
    void queryClient?.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardTestBarPartCandidates().slice(0, 1) });
  };
  const [overlay, setOverlay] = useState<{ siteKey: string; scope?: string; stale: Set<string>; revision: string; bars: GrindingPlanningBoardTestBar[]; next: number; read: NonNullable<typeof testBarTiming>['read'] } | null>(null);
  const [pending, setPending] = useState<Array<{ id: number; siteKey: string; apply: (bars: GrindingPlanningBoardTestBar[]) => GrindingPlanningBoardTestBar[]; next?: number }>>([]);
  useEffect(() => { setPending([]); }, [data?.siteKey]);
  const pendingId = useRef(0);
  const copying = useRef(new Set<string>());
  const clearPending = (id: number) => setPending((writes) => writes.filter((write) => write.id !== id));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const read = localOperationEnabled ? undefined : testBarTiming?.read;
  const sourceRevision = read?.board.sourceRevision ?? data?.sourceRevision;
  const activeOverlay = overlay && data && sourceRevision && overlay.siteKey === data.siteKey && overlay.scope === scope && (!read || overlay.read === read) &&
    (overlay.stale.has(sourceRevision) || overlay.revision === sourceRevision || isOlderPlanningBoardRevision(sourceRevision, overlay.revision)) ? overlay : null;
  const latest = useRef({ data, activeOverlay, read, outbox }); latest.current = { data, activeOverlay, read, outbox };
  const [opened] = useState(() => new Set<object>());
  const picked = useRef<{ itemId: string } | null>(null);
  const shown = useRef<GrindingPlanningBoardTestBar | null>(null);
  const acknowledged = useRef<{ siteKey: string | undefined; result: PlanningBoardWriteResult; read: typeof read } | null>(null);
  const pendingHere = pending.filter((write) => write.siteKey === data?.siteKey);
  // Once the board read has caught up, it can include clock changes with no board revision change.
  const baseBars = activeOverlay && (activeOverlay.revision !== sourceRevision || read)
    ? activeOverlay.bars : read?.board.testBars ?? data?.testBars ?? activeOverlay?.bars ?? EMPTY;
  useEffect(() => { testBarTiming?.reconcile(baseBars); }, [baseBars, testBarTiming]);
  const pendingBars = pendingHere.reduce((bars, write) => write.apply(bars), baseBars);
  const visibleBars = localOperationEnabled ? pendingBars.filter(b => !b.deletedAt) : pendingBars;
  const bars = testBarTiming?.project(visibleBars) ?? visibleBars;
  const nextSequence = Math.max(activeOverlay?.next ?? read?.board.nextTestBarSequence ?? data?.nextTestBarSequence ?? 1, ...pendingHere.map((write) => write.next ?? 1));
  const accept = (result: PlanningBoardWriteResult) => {
    if (!result.testBars) return;
    // Writes return all test bars for the site. Keep only lanes from the current board.
    const board = latest.current.data;
    const resources = board?.resources && new Set([...board.resources, ...(board.testBars ?? []).map(bar => bar.resourceCd)]);
    const bars = resources ? result.testBars.filter(bar => resources.has(bar.resourceCd)) : result.testBars;
    acknowledged.current = { siteKey: latest.current.data?.siteKey, result, read: latest.current.read };
    if (offlineEnabled) void refreshRead('load').catch(() => undefined);
    setOverlay((previous) => ({ scope, siteKey: latest.current.data?.siteKey ?? '', stale: new Set([...previous?.stale ?? [], sourceRevision ?? '', previous?.revision ?? '']),
      revision: result.sourceRevision ?? '', bars, read: latest.current.read,
      next: result.nextTestBarSequence ?? latest.current.activeOverlay?.next ?? nextSequence }));
  };
  const savedItemId = (itemId: string) => latest.current.outbox?.testBarIds?.[itemId.slice(5)]?.serverItemId ?? itemId;
  /** Call when a save starts; the returned function selects the saved bar unless the user has opened something else since. */
  const keepSelection = () => {
    const openedBefore = new Set(opened), pickedBefore = picked.current;
    return (itemId: string) => {
      const user = picked.current;
      if ([...opened].some(mark => !openedBefore.has(mark))) return;
      if (user && user !== pickedBefore && shown.current && savedItemId(user.itemId) === savedItemId(shown.current.itemId)) return;
      setSelectedId(itemId);
    };
  };
  const deselect = (itemId: string) => setSelectedId(current => current && savedItemId(current) === savedItemId(itemId) ? null : current);
  const mutate = (item: GrindingPlanningBoardTestBar, action: GrindingPlanningBoardTestBarAction, onSaved?: (result: GrindingPlanningBoardTestBar) => void, changes: Pick<GrindingPlanningBoardTestBarMutationRequest, 'restoreAfterItemId' | 'minutes' | 'partName' | 'mountedPalletNo'> = {}) => {
    if (disabled || isPendingPlanningTestBar(item)) return false;
    if (localOperationEnabled) {
      if (!data) return false;
      const id = item.itemId.slice(5);
      const mapped = savedItemId(item.itemId);
      const current = data.testBars?.find(b => b.itemId === mapped) ?? item;
      const intent = action === 'mount' || action === 'unmount' || action === 'complete' || action === 'incomplete' ? action : undefined;
      const operationType = action === 'rename' ? 'test-bar/name' : action === 'complete' || action === 'incomplete' ? 'test-bar/completion'
        : action === 'mount' || action === 'unmount' ? 'test-bar/mount' : action === 'delete' ? 'test-bar/delete'
        : action === 'restore' ? 'test-bar/restore' : 'test-bar/minutes';
      return enqueue({ label: 'テスト加工', laneResources: [item.resourceCd], itemIds: [current.itemId, ...changes.restoreAfterItemId ? [changes.restoreAfterItemId] : []],
        localRequest: { operationType, payload: { ...changes, id: action === 'delete' ? id : current.itemId.slice(5), intent, expectedVersion: action === 'delete' ? item.version : current.version, sourceRevision: data.sourceRevision } },
        seibans: [], order: true, apply: display => display, save: async () => ({}), onSaved: () => onSaved?.(current) });
    }
    const id = ++pendingId.current;
    setPending((writes) => [...writes, { id, siteKey: data?.siteKey ?? '', apply: (bars) => action === 'delete'
      ? bars.filter((bar) => bar.itemId !== item.itemId)
      : action === 'restore' ? [...bars.filter((bar) => bar.itemId !== item.itemId), { ...item, ...clearedMount, deletedAt: null }]
      : action === 'minutes' ? bars.map((bar) => bar.itemId === item.itemId ? { ...bar, minutes: changes.minutes! } : bar)
      : action === 'rename' ? bars.map((bar) => bar.itemId === item.itemId ? { ...bar, partName: changes.partName!, name: changes.partName! } : bar)
      : bars.map((bar) => {
        if (bar.itemId !== item.itemId) return bar;
        if (action === 'mount') return { ...bar, mountedResourceCd: bar.resourceCd, mountedPalletNo: changes.mountedPalletNo ?? null };
        if (action === 'unmount') return { ...bar, ...clearedMount };
        return { ...bar, ...clearedMount, isCompleted: action === 'complete', completedAt: action === 'complete' ? new Date().toISOString() : null };
      }) }]);
    let saved: GrindingPlanningBoardTestBarMutationResponse | undefined;
    const anchor = changes.restoreAfterItemId && [...items, ...bars].find(bar => bar.itemId === changes.restoreAfterItemId);
    const queued = enqueue({ label: 'テスト加工', targets: anchor ? [item, anchor] : [item], laneResources: [item.resourceCd], itemIds: [item.itemId, ...changes.restoreAfterItemId ? [changes.restoreAfterItemId] : []], seibans: [], order: true, apply: (display) => display,
      save: async (context) => {
        const expectedVersion = currentTestBar(context, item).version;
        saved = await mutateKioskGrindingPlanningBoardTestBar(item.itemId, action, { ...changes, expectedVersion,
          dueSource: latest.current.data?.dueSource, sourceRevision: context.sourceRevision,
          ...context.laneGuard(latest.current.data?.category, [item.resourceCd]) });
        return saved;
      }, onSaved: (result) => { clearPending(id); accept(result); if (saved) onSaved?.(saved.testBar); },
      onFailed: () => clearPending(id), onDiscarded: () => clearPending(id)
    });
    if (!queued) clearPending(id);
    return queued;
  };
  // The screen may be one change behind, as for board items (planningBoardLatestItem).
  const latestBar = (item: GrindingPlanningBoardTestBar) => {
    const itemId = savedItemId(item.itemId);
    return bars.find(bar => bar.itemId === item.itemId || bar.itemId === itemId);
  };
  const rankedLane = (resource: string) => planningBoardLaneBars(resource, items, bars, data?.seibanOrder ?? [], data);
  const insertionLane = (resource: string) => {
    const ranked = rankedLane(resource);
    return alternate?.(ranked, resource) ?? ranked;
  };
  const currentTestBar = (context: PlanningBoardWriteContext, bar: GrindingPlanningBoardTestBar) => {
    const checked = context.checked?.get(bar.itemId);
    if (checked?.kind === 'test') return checked;
    const saved = acknowledged.current;
    const acknowledgedBars = saved && saved.siteKey === latest.current.data?.siteKey && (!latest.current.read || saved.read === latest.current.read) &&
      saved.result.sourceRevision === context.sourceRevision ? saved.result.testBars : undefined;
    return (acknowledgedBars ?? latest.current.activeOverlay?.bars ?? latest.current.read?.board.testBars ?? latest.current.data?.testBars)
      ?.find(candidate => candidate.itemId === bar.itemId) ?? bar;
  };
  const prepareCreate = (resourceCd: string, minutes: number, partName: string | null, getAfter: () => GrindingPlanningBoardBar | undefined) =>
    (context: PlanningBoardWriteContext) => {
      const after = getAfter();
      const current = after?.kind === 'test' ? currentTestBar(context, after) : after && context.item(after);
      return createKioskGrindingPlanningBoardTestBar({
        dueSource: latest.current.data?.dueSource, sourceRevision: context.sourceRevision,
        ...context.laneGuard(latest.current.data?.category, [resourceCd]), resourceCd, minutes, partName,
        ...(current ? { afterItem: { itemId: current.itemId, itemRevision: current.itemRevision, overrideVersion: current.version } } : {})
      });
    };
  const enqueueCreate = (resourceCd: string, minutes: number, partName: string | null, after?: GrindingPlanningBoardBar) => {
    if (!data) return;
    const tempId = 'local-' + crypto.randomUUID();
    const itemId = 'test:' + tempId;
    const bar: GrindingPlanningBoardTestBar = { kind: 'test', itemId, itemRevision: itemId + ':1', version: 1, sequence: nextSequence,
      partName, name: partName || 'テスト' + nextSequence, resourceCd, minutes, alternateRank: 1, isCompleted: false, completedAt: null, deletedAt: null };
    const choose = keepSelection();
    const accepted = enqueue({ label: 'テスト加工', laneResources: [resourceCd], itemIds: [itemId, ...after ? [after.itemId] : []],
      localRequest: { operationType: 'test-bar/create', payload: { tempId, resourceCd, minutes, partName, sourceRevision: data.sourceRevision,
        afterItem: after && { itemId: after.itemId, itemRevision: after.itemRevision, overrideVersion: after.version } } },
      seibans: [], order: true, apply: display => display, save: async () => ({}),
      onSaved: () => { choose(itemId); remember(bar, 'delete'); } });
    return accepted ? bar : undefined;
  };
  const selected = selectedId && savedItemId(selectedId);
  const previewRanks: NonNullable<PlanningBoardTestBarControls['previewRanks']> = ranks => {
    const id = ++pendingId.current;
    setPending(writes => [...writes, { id, siteKey: data?.siteKey ?? '', apply: bars =>
      bars.map(bar => {
        const rank = ranks.get(bar.itemId);
        if (!rank) return bar;
        const moved = rank.resourceCd !== undefined && rank.resourceCd !== bar.resourceCd;
        return { ...bar, ...rank, ...(moved ? clearedMount : {}) };
      }) }]);
    return () => clearPending(id);
  };
  const selectedBar = bars.find((item) => item.itemId === selected) ?? null;
  shown.current = selectedBar;
  return { bars, latestBar, currentTestBar, insertionLane, selectedId: selected, selectedBar, opened,
    nextSequence, disabled,
    previewRanks,
    previewOrder: ranks => {
      const moved = bars.flatMap(({ itemId }) => ranks.has(itemId) ? [[itemId, { alternateRank: ranks.get(itemId)! }] as const] : []);
      return moved.length ? previewRanks(new Map(moved)) : undefined;
    },
    select: (item, selected) => {
      if (isPendingPlanningTestBar(item)) return;
      const itemId = item.kind === 'test' && selected ? item.itemId : null;
      picked.current = itemId ? { itemId } : null;
      setSelectedId(itemId);
    }, accept,
    create: async (resourceCd, minutes, after, partName = null) => {
      after = after && (after.kind === 'test' ? latestBar(after) ?? after : latestItem(items, after));
      if (disabled || after?.kind !== 'test' && after?.standardHoursMissing || (after && isPendingPlanningTestBar(after))) return false;
      const id = ++pendingId.current;
      const lane = rankedLane(resourceCd);
      // The API inserts after a stored rank. Translate the displayed slot back to its owner.
      if (after && alternate) {
        const index = alternate(lane, resourceCd).findIndex(bar => bar.itemId === after?.itemId);
        after = lane[index] ?? after;
      }
      if (localOperationEnabled) return Boolean(enqueueCreate(resourceCd, minutes, partName, after));
      const { enteredFirst, testBand } = planningBoardTestBarBand(lane);
      const unbanded = lane.filter(bar => planningBoardRankBand(bar, enteredFirst) === testBand);
      const at = !after ? 0 : planningBoardRankBand(after, enteredFirst) === testBand
        ? unbanded.findIndex(bar => bar.itemId === after.itemId) + 1 : enteredFirst ? unbanded.length : 0;
      const temporary: GrindingPlanningBoardTestBar = { kind: 'test', itemId: `test:pending:${id}`, itemRevision: `test:pending:${id}`, version: 0,
        sequence: nextSequence, partName, name: partName || `テスト${nextSequence}`, resourceCd, minutes, alternateRank: at + 1, isCompleted: false, completedAt: null, deletedAt: null };
      unbanded.splice(at, 0, temporary);
      const ranks = new Map(unbanded.map((bar, index) => [bar.itemId, index + 1]));
      setPending((writes) => [...writes, { id, siteKey: data?.siteKey ?? '', next: nextSequence + 1,
        apply: (bars) => [...bars.map((bar) => ranks.has(bar.itemId) ? { ...bar, alternateRank: ranks.get(bar.itemId)! } : bar), temporary] }]);
      let saved: GrindingPlanningBoardTestBarMutationResponse | undefined;
      const save = prepareCreate(resourceCd, minutes, partName, () => after);
      const choose = keepSelection();
      const queued = enqueue({ label: 'テスト加工', targets: after ? [after] : [], laneResources: [resourceCd], itemIds: after ? [after.itemId] : [], seibans: [], order: true, apply: (display) => ({ ...display, items: display.items.map((item) => ranks.has(item.itemId) ? { ...item, alternateRank: ranks.get(item.itemId)! } : item) }),
        save: async (context) => {
          saved = await save(context); return saved;
        }, onSaved: (result) => { clearPending(id); accept(result); if (saved) { refreshCandidates(); choose(saved.testBar.itemId); remember(saved.testBar, 'delete'); } },
        onFailed: () => clearPending(id), onDiscarded: () => clearPending(id)
      });
      if (!queued) clearPending(id);
      return queued;
    },
    copyAfter: copies => {
      if (disabled) return;
      const tails = new Map<string, GrindingPlanningBoardTestBar>();
      for (const { source, after } of copies) {
        if (localOperationEnabled) {
          const created = enqueueCreate(source.resourceCd, source.minutes, source.partName, tails.get(source.resourceCd) ?? after);
          if (!created) break;
          tails.set(source.resourceCd, created);
          continue;
        }
        if (copying.current.has(source.itemId)) continue;
        copying.current.add(source.itemId);
        const done = () => copying.current.delete(source.itemId);
        let created: GrindingPlanningBoardTestBar;
        const save = prepareCreate(source.resourceCd, source.minutes, source.partName, () => tails.get(source.resourceCd) ?? after);
        const queued = enqueue({ label: 'テスト加工', targets: [after], laneResources: [source.resourceCd], itemIds: [after.itemId], seibans: [], order: true, apply: display => display,
          save: async context => {
            const result = await save(context);
            created = result.testBar;
            return result;
          },
          onSaved: result => {
            done();
            tails.set(source.resourceCd, created);
            accept(result);
            refreshCandidates();
            remember(created, 'delete');
          },
          onFailed: done, onDiscarded: done
        });
        if (!queued) { done(); break; }
      }
    },
    remove: (shownItem) => {
      const item = latestBar(shownItem);
      if (!item) return;
      const lane = rankedLane(item.resourceCd);
      const { enteredFirst, testBand } = planningBoardTestBarBand(lane);
      const unbanded = lane.filter(bar => planningBoardRankBand(bar, enteredFirst) === testBand);
      const at = unbanded.findIndex((bar) => bar.itemId === item.itemId);
      const restoreAfterItemId = at < 0 ? undefined : unbanded[at - 1]?.itemId ?? null;
      mutate(item, 'delete', (result) => { remember(result, 'restore', restoreAfterItemId); deselect(item.itemId); });
    },
    complete: (shownItem, intent) => {
      const item = latestBar(shownItem) ?? shownItem;
      if (item.isCompleted === (intent === 'complete')) return;
      mutate(item, intent, saved => remember(saved, intent === 'complete' ? 'incomplete' : 'complete'));
    },
    setMount: (shownItem, mounted, mountedPalletNo) => {
      const item = latestBar(shownItem) ?? shownItem;
      return !item.isCompleted && mutate(item, mounted ? 'mount' : 'unmount', undefined, { mountedPalletNo });
    },
    changeMinutes: (item, minutes) => { mutate(latestBar(item) ?? item, 'minutes', undefined, { minutes }); },
    rename: (item, partName) => mutate(latestBar(item) ?? item, 'rename', refreshCandidates, { partName }),
    undo: (entry, done) => {
      if (!entry.testBarUndo) return false;
      const { item, action, restoreAfterItemId } = entry.testBarUndo;
      const currentId = savedItemId(item.itemId);
      // Another terminal may have put the bar back and mounted it since. Sending again would clear that mount.
      if ((action === 'complete' || action === 'incomplete') && bars.find(bar => bar.itemId === currentId)?.isCompleted === (action === 'complete')) {
        done();
        return true;
      }
      // baseBars, not bars: our own delete that is still saving hides the bar but may yet fail.
      const present = !disabled && data ? baseBars.some(bar => (bar.itemId === item.itemId || bar.itemId === currentId) && !bar.deletedAt) : undefined;
      const gone = present === false && data?.testBars !== undefined;
      if ((action === 'delete' && gone) || (action === 'restore' && present)) {
        done();
        return true;
      }
      const choose = keepSelection();
      const sent = mutate(item, action, () => {
        if (action === 'restore') choose(item.itemId);
        else if (action === 'delete') deselect(item.itemId);
        done();
      }, { restoreAfterItemId });
      if (sent && gone && (action === 'complete' || action === 'incomplete')) done();
      return sent;
    }
  };
}
