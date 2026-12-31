import { isPlanningBoardUnitSplitEnabled } from '@raspi-system/shared-types';
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { pageZoom } from '../pageZoom';
import { isPlanningBoardItemOn, planningBoardItemResource } from '../planningBoardItemResource';
import { PlanningBoardSingleResourcePicker } from '../PlanningBoardSingleResourcePicker';
import { PlanningBoardTestBarDialog } from '../PlanningBoardTestBarDialog';
import { planningBoardPair, planningBoardResourceMatches } from '../planningBoardTwoMachine';
import { planningBoardPartKeySeiban } from '../sortGrindingPlanningBoardItems';
import { usePersistedPlanningBoardPieceLinks } from '../usePersistedPlanningBoardPieceLinks';
import { isPendingPlanningTestBar } from '../usePlanningBoardTestBars';

import { planningBoardHasPieceLinks } from './PlanningBoardChainLinks';
import { PlanningBoardDayGoalProvider } from './PlanningBoardDayGoalMark';
import { PlanningBoardEnteredDragContext } from './planningBoardEnteredDragContext';
import { comparePlanningBoardChainOrder, isNormalGanttBar, jstDay, planningBoardBarStart, planningBoardLaneResources, planningBoardNormalItems, planningBoardVisibleBars } from './planningBoardGanttLayout';
import { laneBars, placedForwardBar, planningBoardGanttReads, visitNextLate } from './planningBoardGanttReads';
import { PlanningBoardGanttView } from './PlanningBoardGanttView';
import { PlanningBoardPieceLinks } from './PlanningBoardPieceLinks';
import { planningBoardSeibanColor, planningBoardSeibanIndexes } from './planningBoardSeibanColor';
import { PlanningBoardSeibanShelf } from './PlanningBoardSeibanShelf';
import { PlanningBoardShelfReturnContext } from './planningBoardShelfReturnContext';
import { PlanningBoardTwoMachineChainLinks, TwoMachineChainContext, type ChainPane } from './PlanningBoardTwoMachineChainLinks';
import { MachineWaitingMark } from './PlanningBoardWaiting';
import { useLatestCallback } from './useLatestCallback';
import { usePersistedPlanningBoardChainView } from './usePersistedPlanningBoardChainView';
import { usePlanningBoardChainPartChange } from './usePlanningBoardChainPartChange';
import { usePlanningBoardEnteredGantt } from './usePlanningBoardEnteredGantt';
import { mergeSeibanStarts, planningBoardSeibanStarts, ShelfReads, sortPlanningBoardSeibans, usePlanningBoardSeibanShelf, useStableSeibanColors } from './usePlanningBoardSeibanShelf';
import { usePlanningBoardDragPreview } from './usePlanningBoardSharedDrag';
import { shelfSelectionPreview } from './usePlanningBoardShelfInteraction';
import { usePlanningBoardShelfReturn } from './usePlanningBoardShelfReturn';
import { watchPlanningBoardSize } from './watchPlanningBoardSize';

import type { GanttBar } from './planningBoardGanttLayout';
import type { PlanningBoardGanttHandle, PlanningBoardGanttProps } from './planningBoardGanttViewTypes';
import type { ForwardDragLane } from './planningBoardSingleResourceWindows';
import type { SharedForwardDrag } from './usePlanningBoardSharedDrag';
import type { SharedShelfInteraction, ShelfDropResolver, ShelfPlacementActions, SeibanShelfHandle, ShelfSelection } from './usePlanningBoardShelfInteraction';
import type { GrindingPlanningBoardBar, ProductionSchedulePlant } from '@raspi-system/shared-types';

const EMPTY_SEIBAN_ORDER: readonly string[] = [];

type Props = PlanningBoardGanttProps & {
  plant?: ProductionSchedulePlant;
  valueSheetResource?: string | null;
  testBarResources?: readonly string[];
  testBarInsertion?: { active: boolean; setActive: (active: boolean) => void };
};

type LatestResourceMove = { readonly current: Pick<Props, 'resourceMove'> };
type EnteredResourceMove = NonNullable<Props['resourceMove']>;

// Built outside the component so the returned functions close over the ref alone, not the first render's variables.
function planningBoardShelfActions(latestProps: LatestResourceMove): ShelfPlacementActions {
  return {
    move: (...args) => latestProps.current.resourceMove?.onResourceMove?.(...args),
    reorder: (...args) => latestProps.current.resourceMove?.onResourceReorder?.(...args),
    canMove: (...args) => latestProps.current.resourceMove?.canMoveResource?.(...args) ?? false
  };
}

function planningBoardEnteredResourceMove(latestProps: LatestResourceMove, resources: readonly string[]) {
  return {
    onResourceMove: (...args: Parameters<NonNullable<EnteredResourceMove['onResourceMove']>>) => latestProps.current.resourceMove?.onResourceMove?.(...args),
    onResourceReorder: (...args: Parameters<NonNullable<EnteredResourceMove['onResourceReorder']>>) => latestProps.current.resourceMove?.onResourceReorder?.(...args),
    canMoveResource: (item: Parameters<NonNullable<EnteredResourceMove['canMoveResource']>>[0], resource: string) =>
      (item as GrindingPlanningBoardBar).kind === 'test' ? resources.includes(resource) : latestProps.current.resourceMove?.canMoveResource?.(item, resource) ?? false
  };
}

const TwoMachineGantt = forwardRef<PlanningBoardGanttHandle, Props>(function TwoMachineGantt(props, ref) {
  const reads = planningBoardGanttReads(props.layout, props.chainAllocation, props.machineSelectionLocked);
  const axisStart = reads?.bounds().start ?? props.layout.start;
  const candidates = props.resourceLanes ?? planningBoardLaneResources(props.layout);
  const resources = useMemo(() => planningBoardPair(props.singleResourceCd, props.resourceLanes)!, [props.singleResourceCd, props.resourceLanes]);
  const { setPreview: setDragPreview, subscribe: subscribeDragPreview, store: dragStore } = usePlanningBoardDragPreview();
  const paneDragLanes = useRef(new Map<string, readonly ForwardDragLane[]>());
  const dragLanes = useRef<readonly ForwardDragLane[]>([]);
  const registerDragLanes = useLatestCallback((resource: string, lanes: readonly ForwardDragLane[] | null) => {
    if (lanes) paneDragLanes.current.set(resource, lanes); else paneDragLanes.current.delete(resource);
    dragLanes.current = [...paneDragLanes.current.values()].flat();
  });
  const [shelfSelection, setShelfSelection] = useState<ShelfSelection | null>(null);
  const shelfHandle = useRef<SeibanShelfHandle | null>(null);
  const shelfResolvers = useRef(new Map<string, ShelfDropResolver>());
  const shelfInteraction = useMemo<SharedShelfInteraction>(() => ({ shelf: shelfHandle, resolvers: shelfResolvers }), []);
  const getShelfDrop = useLatestCallback<Parameters<ShelfDropResolver>, ReturnType<ShelfDropResolver>>((...args) => {
    for (const resolve of shelfResolvers.current.values()) { const drop = resolve(...args); if (drop) return drop; }
    return null;
  });
  const latestProps = useRef(props);
  useLayoutEffect(() => { latestProps.current = props; });
  const [shelfActions] = useState(() => planningBoardShelfActions(latestProps));
  const hasEnteredOrder = Boolean(props.enteredOrder);
  const hasResourceMove = Boolean(props.resourceMove);
  const resourceMove = useMemo(() => hasEnteredOrder && hasResourceMove ? planningBoardEnteredResourceMove(latestProps, resources) : undefined, [hasEnteredOrder, hasResourceMove, resources]);
  const [chainOwner, setChainOwner] = useState<string | null>(null);
  const [partKey, setPartKey] = useState<string | null>(null);
  const { view: chainView, changeView } = usePersistedPlanningBoardChainView();
  const { pieceLinks } = usePersistedPlanningBoardPieceLinks();
  const [panes, setPanes] = useState<ReadonlyMap<string, ChainPane>>(new Map());
  const register = useLatestCallback((resource: string, pane: ChainPane | null) => {
    setPanes(current => { const next = new Map(current); if (pane) next.set(resource, pane); else next.delete(resource); return next; });
  });
  const piecePanes = useMemo(() => resources.flatMap(resource => {
    const pane = panes.get(resource);
    return pane ? [pane] : [];
  }), [resources, panes]);
  const selectionPreview = useMemo(() => shelfSelection ? shelfSelectionPreview(shelfSelection,
    resources.flatMap(resource => paneDragLanes.current.get(resource) ?? []),
    axisStart, resource => panes.get(resource)?.dayWidth ?? 0) : null, [shelfSelection, resources, axisStart, panes]);
  const sharedDrag = useMemo<SharedForwardDrag>(() => ({ setPreview: setDragPreview, subscribe: subscribeDragPreview, store: dragStore,
    lanes: dragLanes, registerLanes: registerDragLanes, selectionPreview }),
  [setDragPreview, subscribeDragPreview, dragStore, registerDragLanes, selectionPreview]);
  const focus = useLatestCallback((key: string | null, resource: string | null) => { setPartKey(key); if (resource) setChainOwner(resource); });
  const selectedTestResource = props.testBarControls?.selectedBar?.resourceCd;
  useEffect(() => { if (selectedTestResource) { setChainOwner(selectedTestResource); setPartKey(null); } }, [selectedTestResource, props.testBarControls?.selectedId]);
  const [chainTops, setChainTops] = useState<Record<string, { top: number | null; height: number }>>({});
  const onChainTopChange = useLatestCallback((resource: string, top: number | null, height: number) => {
    setChainTops(current => current[resource]?.top === top && current[resource]?.height === height ? current : { ...current, [resource]: { top, height } });
  });
  const [removedChipHeights, setRemovedChipHeights] = useState<Record<string, number>>({});
  const onRemovedChipHeightChange = useLatestCallback((resource: string, height: number) => {
    setRemovedChipHeights(current => (current[resource] ?? 0) === height ? current : { ...current, [resource]: height });
  });
  const extraChipHeight = resources.reduce((sum, resource) => sum + (removedChipHeights[resource] ?? 0), 0);
  const [headContainer, setHeadContainer] = useState<HTMLDivElement | null>(null);
  const [shelfResourceActionsContainer, setShelfResourceActionsContainer] = useState<HTMLDivElement | null>(null);
  const [picker, setPicker] = useState<{ anchor: HTMLElement; index: number } | null>(null);
  useEffect(() => {
    if (props.machineSelectionLocked) setPicker(null);
  }, [props.machineSelectionLocked]);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [valueSheetContainer, setValueSheetContainer] = useState<HTMLDivElement | null>(null);
  const handles = useRef(new Map<string, PlanningBoardGanttHandle>());
  const nextLate = useRef(0);
  const lateCursor = useRef({ lane: 0, after: -1 });
  const nextOverlap = useRef(0);
  const resourceLayouts = useMemo(() => resources.map((resource) => {
    const groups = props.layout.groups.filter((group) => group.resource === resource);
    return { ...props.layout,
      groups: groups.length ? groups : [{ key: resource, label: resource, resource,
        rows: [{ key: resource, label: resource, detail: '', bars: [], flagged: false, connectors: [] }] }],
      forwardQueue: props.layout.forwardQueue?.filter((bar) => bar.resource === resource)
    };
  }), [props.layout, resources]);
  const resourceMinutesItems = useMemo(() => props.minutes?.resourceMinutesItems ?? props.layout.groups.flatMap(group =>
    reads ? planningBoardNormalItems(laneBars(reads, group.resource!)) : group.rows.flatMap(row => planningBoardNormalItems(row.bars))),
  [props.minutes?.resourceMinutesItems, props.layout, reads]);
  const minutes = useMemo(() => ({ ...props.minutes, resourceMinutesItems }), [props.minutes, resourceMinutesItems]);
  const paneBars = useMemo(() => reads ? [] : resourceLayouts.map(planningBoardVisibleBars), [resourceLayouts, reads]);
  const paneReads = useMemo(() => reads && resourceLayouts.map(layout => planningBoardGanttReads(layout)!), [reads, resourceLayouts]);
  const enteredOnly = Boolean(props.enteredOrder?.only);
  const [enteredRevealIds, setEnteredRevealIds] = useState<string[]>([]);
  const entry = usePlanningBoardEnteredGantt(props, paneBars, container, setEnteredRevealIds, reads, resources);
  const shelfReturn = usePlanningBoardShelfReturn(props, () => container);
  const shelfMembers = useMemo(() => enteredOnly ? resourceMinutesItems.filter(item => !item.isCompleted &&
    isPlanningBoardItemOn(item, resources)) : resourceMinutesItems, [enteredOnly, resourceMinutesItems, resources]);
  const chainBars = useMemo(() => props.layout.mode === 'forward' && partKey && !props.pinMode && !selectedTestResource
    ? (paneReads ? paneReads.flatMap(pane => pane.seiban(planningBoardPartKeySeiban(partKey)).bars.filter(placedForwardBar)) : paneBars.flat())
      .filter(isNormalGanttBar).filter(bar => bar.partKey === partKey)
      .sort((a, b) => comparePlanningBoardChainOrder(a.item, b.item)) : [],
  [paneBars, paneReads, partKey, props.layout.mode, props.pinMode, selectedTestResource]);
  useEffect(() => {
    if (partKey && !chainBars.some(bar => bar.resource === chainOwner)) { setPartKey(null); setChainOwner(null); }
  }, [partKey, chainBars, chainOwner]);
  const { selected: enteredSelected, selectedIds: enteredSelectedIds } = entry;
  const enteredPressedItemId = enteredOnly && enteredSelectedIds.size === 1 ? [...enteredSelectedIds][0]! : null;
  const enteredChainBar = useRef<GanttBar | null>(null);
  const enteredChainOpen = useRef(false);
  useEffect(() => {
    if (!enteredOnly) return;
    // A test bar or pin mode takes the strip over; an open one reopens for the selected bar when that ends.
    if (selectedTestResource || props.pinMode) { if (enteredChainOpen.current) enteredChainBar.current = null; return; }
    enteredChainOpen.current = partKey !== null;
    const id = enteredPressedItemId;
    const previous = enteredChainBar.current;
    const find = (key: string) => paneReads ? paneReads.map(pane => pane.item(key).bar)
      .find(placedForwardBar) : paneBars.flat().find(bar => bar.item.itemId === key);
    const bar = id && find(id);
    if (bar) {
      enteredChainBar.current = bar;
      // Reopen on a new selection or when an open strip loses its machine; a closed strip stays closed on layout updates.
      const ownerLost = partKey === bar.partKey && !chainBars.some(candidate => candidate.resource === chainOwner);
      if (previous?.item.itemId !== id || ownerLost) focus(bar.partKey, bar.resource);
    } else if (previous) {
      const previousId = previous.item.itemId;
      const onShelf = !find(previousId)
        && resourceMinutesItems.some(item => item.itemId === previousId && !item.isCompleted);
      // Completing, splitting or merging the bar from the strip ends its selection but not the strip.
      if (enteredSelectedIds.size === 0 && enteredSelected.has(previousId) && !onShelf) return;
      enteredChainBar.current = null;
      setPartKey(null);
    }
  }, [enteredOnly, enteredSelected, enteredSelectedIds, enteredPressedItemId, paneBars, paneReads, resourceMinutesItems, focus, selectedTestResource, props.pinMode, partKey, chainBars, chainOwner]);
  usePlanningBoardChainPartChange(chainBars[0]?.item.fseiban ?? null, props.onChainPartChange);
  const hasPieces = useMemo(() => planningBoardHasPieceLinks(chainBars), [chainBars]);
  const effectiveView = hasPieces ? chainView : 'process';
  const chainContext = useMemo(() => ({ partKey: chainBars.length ? partKey : null, focus, bars: chainBars, enteredPressedItemId, view: effectiveView, changeView, register }),
    [chainBars, partKey, focus, enteredPressedItemId, effectiveView, changeView, register]);
  const visibleSeibans = useMemo(() => {
    if (!paneReads) return planningBoardSeibanStarts(paneBars[0]!, null, paneBars[1]);
    return mergeSeibanStarts(paneReads.map(pane => pane.seibanStarts().starts));
  }, [paneBars, paneReads]);
  const seibanColors = useStableSeibanColors(useMemo(() => {
    if (!props.colorBySeiban && !enteredOnly) return undefined;
    const seibanOrder = props.seibanOrder ?? [];
    const seibans = sortPlanningBoardSeibans(enteredOnly ? [...new Set(shelfMembers.map(item => item.fseiban))] : [...visibleSeibans.keys()], seibanOrder, visibleSeibans);
    const indexes = planningBoardSeibanIndexes(seibanOrder);
    return new Map(seibans.map(seiban => [seiban, planningBoardSeibanColor(seiban, seibanOrder, indexes)] as const));
  }, [props.colorBySeiban, props.seibanOrder, visibleSeibans, enteredOnly, shelfMembers]));
  const [shelfSearching, setShelfSearching] = useState(false);
  // Searching finds pieces assigned to any resource, so they can be dropped on the shown machines.
  const shelfItems = useMemo(() => enteredOnly && shelfSearching ? resourceMinutesItems.filter(item => !item.isCompleted) : shelfMembers,
    [enteredOnly, shelfSearching, resourceMinutesItems, shelfMembers]);
  const shelfColumns = usePlanningBoardSeibanShelf(props.layout, shelfItems, resources, props.seibanOrder ?? EMPTY_SEIBAN_ORDER, visibleSeibans, enteredOnly || Boolean(props.colorBySeiban), props.category, enteredOnly, enteredOnly, reads);
  const prior = useRef({ layout: props.layout, reads, selected: entry.selectedIds });
  const last = prior.current;
  const selectedBars = entry.selectedIds.size === last.selected.size && [...entry.selectedIds].every(id => last.selected.has(id))
    ? last.selected : entry.selectedIds;
  // A new layout wrapper can share the column query. Placements always use this commit's item lookup.
  const seiban = reads && last.reads && props.layout.groups === last.layout.groups && props.layout.forwardQueue === last.layout.forwardQueue
    ? last.reads.seiban : reads?.seiban;
  const shelfReads = useMemo(() => reads && seiban && reads.seiban !== seiban ? { ...reads, seiban } : reads, [reads, seiban]);
  useLayoutEffect(() => { prior.current = { layout: props.layout, reads: shelfReads, selected: selectedBars }; });
  const again = useLatestCallback(entry.again), clearBars = useLatestCallback(entry.clear);
  const hasEntry = Boolean(props.enteredOrder), place = entry.place, againDisabled = props.testBarControls?.disabled && entry.testSelected;
  const entered = useMemo(() => hasEntry ? { only: enteredOnly, place, selectedBars, clearBars, again, againDisabled } : undefined,
    [hasEntry, enteredOnly, place, selectedBars, clearBars, again, againDisabled]);
  const { focusedSeiban, onFocusedSeibanChange } = props;
  useEffect(() => {
    if (focusedSeiban !== null && !seibanColors?.has(focusedSeiban) && !shelfColumns.some(column => column.seiban === focusedSeiban)) onFocusedSeibanChange(null);
  }, [focusedSeiban, seibanColors, onFocusedSeibanChange, shelfColumns]);
  const focusSeiban = useLatestCallback((seiban: string) => {
    onFocusedSeibanChange(seiban);
    resources.forEach((resource, index) => {
      const first = (paneReads?.[index]?.seiban(seiban).bars.filter(placedForwardBar) ?? paneBars[index]!).filter(bar => bar.item.kind !== 'test' && bar.item.fseiban === seiban).reduce<GanttBar | undefined>(
        (earliest, bar) => !earliest || planningBoardBarStart(bar) < planningBoardBarStart(earliest) ? bar : earliest, undefined);
      if (first) handles.current.get(resource)?.scrollToItem(first.item.itemId);
    });
  });
  const overlapBars = useMemo(() => props.layout.mode === 'forward' ? [] : resourceLayouts.flatMap((layout) => layout.groups.flatMap((group) =>
    group.rows.filter((row) => row.flagged).flatMap((row) => planningBoardVisibleBars({ ...layout, groups: [{ ...group, rows: [row] }] }).slice(0, 1)))), [resourceLayouts, props.layout.mode]);
  useLayoutEffect(() => { nextLate.current = 0; lateCursor.current = { lane: 0, after: -1 }; nextOverlap.current = 0; }, [props.layout, resources]);
  const [height, setHeight] = useState<number>();
  const lateBars = useMemo(() => reads ? [] : planningBoardVisibleBars(props.layout).filter((bar) =>
    bar.tone === 'late' && planningBoardResourceMatches(props.singleResourceCd!, bar.resource)), [reads, props.layout, props.singleResourceCd]);
  const navigate = (itemId: string) => {
    const bar = reads ? reads.item(itemId).bar : props.layout.groups.flatMap((group) => group.rows.flatMap((row) => row.bars)).find((bar) => bar.item.itemId === itemId);
    return bar && !bar.arrivalPending ? handles.current.get(bar.resource)?.scrollToItem(itemId) ?? false : false;
  };
  const revealPlaced = useLatestCallback((itemId: string) => { navigate(itemId); });
  useLayoutEffect(() => {
    if (!enteredRevealIds.length) return;
    for (const itemId of enteredRevealIds) revealPlaced(itemId);
    setEnteredRevealIds([]);
  }, [enteredRevealIds, revealPlaced]);
  useImperativeHandle(ref, () => ({
    scrollToItem: navigate,
    scrollToNextLate: () => {
      if (reads) {
        const lanes = reads.lanes().map(lane => lane.resource).filter(resource => planningBoardResourceMatches(props.singleResourceCd!, resource));
        visitNextLate(reads, lanes, lateCursor.current, bar => handles.current.get(bar.resource)?.scrollToItem(bar.item.itemId) ?? false);
        return;
      }
      // Folded rows can disappear as time advances; skip them within the same press.
      for (let attempt = 0; attempt < lateBars.length; attempt++) {
        const bar = lateBars[nextLate.current]!;
        nextLate.current = (nextLate.current + 1) % lateBars.length;
        if (handles.current.get(bar.resource)?.scrollToItem(bar.item.itemId)) return;
      }
    },
    scrollToNextOverlap: () => {
      if (!overlapBars.length) return;
      const bar = overlapBars[nextOverlap.current]!;
      nextOverlap.current = (nextOverlap.current + 1) % overlapBars.length;
      handles.current.get(bar.resource)?.scrollToItem(bar.item.itemId);
    }
  }));
  const measureHeight = useLatestCallback(() => {
    if (container) setHeight(Math.max(0, Math.floor((window.innerHeight - container.getBoundingClientRect().top) / pageZoom() - 10)));
  });
  useLayoutEffect(() => watchPlanningBoardSize(measureHeight, [container?.parentElement, container?.closest('main')?.querySelector('[data-planning-board-toolbar]')]), [container, measureHeight]);
  const nextSelection = (resource: string) => {
    const next = [...resources];
    if (resource === resources[1 - picker!.index]) next.reverse();
    else next[picker!.index] = resource;
    return next.join('+');
  };
  return <TwoMachineChainContext.Provider value={chainContext}><div ref={setContainer} data-testid="planning-two-machine" className="relative mt-2 flex min-h-0 flex-col overflow-hidden rounded-lg border border-slate-700 group-data-[top-hidden]/board:mt-0" style={{ height }}>
    <div ref={setHeadContainer} className="shrink-0 group-data-[top-hidden]/board:hidden" />
    <div ref={setValueSheetContainer} className="relative flex min-h-0 flex-1 flex-col">
      <div className="grid min-h-0 flex-1 grid-rows-2">
      <PlanningBoardShelfReturnContext.Provider value={shelfReturn}><PlanningBoardEnteredDragContext.Provider value={entry.drag}>
      {resources.map((resource, index) => <section key={resource} aria-label={resource}
        className={`flex min-h-0 overflow-hidden bg-slate-900 ${index ? 'border-t-4 border-slate-500' : ''}`}>
        <button type="button" aria-label={`${resource}の機械を選ぶ`} aria-expanded={picker?.index === index} disabled={props.machineSelectionLocked} onClick={(event) => { const anchor = event.currentTarget; if (!props.machineSelectionLocked) setPicker(current => current?.index === index ? null : { anchor, index }); }} className="flex w-9 shrink-0 items-center gap-1.5 justify-center border-r border-slate-700 bg-[#0a1122] font-mono text-[22px] font-black tracking-[.1em] text-sky-300 [writing-mode:vertical-rl]">{resource}<span className="relative text-xs text-slate-400">▼<MachineWaitingMark className="left-0 top-full mt-2.5" /></span></button>
        <div className="min-h-0 min-w-0 flex-1">
          <PlanningBoardGanttView {...props} onChainPartChange={undefined} onRemovedChipHeightChange={seibanColors ? onRemovedChipHeightChange : undefined}
            colorBySeiban={enteredOnly || props.colorBySeiban}
            selectedItemIds={enteredOnly ? entry.highlightedIds : props.selectedItemIds}
            {...(resourceMove ? { resourceMove } : {})}
            onClearSelection={enteredOnly ? () => { entry.clear(); props.onClearSelection?.(); } : props.onClearSelection}
            onToggleItem={(item, selected) => {
              if (enteredOnly && !props.pinMode) {
                if (isPendingPlanningTestBar(item)) return;
                entry.toggle(item.itemId);
                props.testBarControls?.select(item, item.kind === 'test' && !entry.selectedIds.has(item.itemId));
              }
              else props.onToggleItem(item, selected);
            }} sharedShelfInteraction={shelfInteraction} chainOwner={chainOwner} onClearChain={() => { setChainOwner(null); setPartKey(null); }} onChainFocus={setChainOwner} sharedChainTop={chainOwner ? chainTops[chainOwner]?.top : null} sharedChainHeight={chainOwner ? chainTops[chainOwner]?.height : 0} onChainTopChange={onChainTopChange} layout={resourceLayouts[index]!} fitPane singleResourceCd={resource} minutesResourceCds={resources} minutes={minutes} valueSheetContainer={valueSheetContainer} sharedSeibanLegend sharedValueSheetOpen={props.valueSheetResource === resources[0]} resourceHeadContainer={index === 0 ? headContainer : undefined} hideResourceHead={index !== 0} sharedDrag={sharedDrag}
            ref={(handle) => { if (handle) handles.current.set(resource, handle); else handles.current.delete(resource); }}
            shelfResourceActionsContainer={index === 0 ? shelfResourceActionsContainer : undefined}
            valueSheetOpen={index === 0 && props.valueSheetResource === resource} onToggleValueSheet={() => props.onToggleValueSheet?.(resource)}
            onNavigateBar={(bar) => {
              if (!planningBoardResourceMatches(props.singleResourceCd!, bar.resource)) return false;
              handles.current.get(bar.resource)?.scrollToItem(bar.item.itemId);
              // Keep navigation within two-machine mode even when an elapsed row cannot be scrolled to.
              return true;
            }} />
        </div>
      </section>)}
      </PlanningBoardEnteredDragContext.Provider></PlanningBoardShelfReturnContext.Provider>
      </div>
    {seibanColors && <ShelfReads.Provider value={shelfReads}><PlanningBoardSeibanShelf topToggle extraChipHeight={extraChipHeight} resourceActionsRef={setShelfResourceActionsContainer}
      onSearchingChange={setShelfSearching} interactionRef={shelfHandle}
      entered={entered} writePending={props.resourceOrderPending} onDragPreview={setDragPreview} onSelectionPreview={setShelfSelection} selectionDrop={selectionPreview?.drop ?? null} onRevealItem={revealPlaced} getDrop={getShelfDrop} resources={resources} actions={shelfActions}
      category={props.category} onArrivalChange={props.onArrivalChange} onFirstProcessArrivalChange={props.onFirstProcessArrivalChange}
      disabled={props.layout.mode !== 'forward' || props.disabled || props.dragDisabled || props.pieceDisabled || props.pinMode} columns={shelfColumns} highlightedItemId={(enteredOnly ? [...entry.selected].filter(id => entry.selectedIds.has(id)) : [...props.selectedItemIds]).at(-1) ?? null} seibanColors={seibanColors} focusedSeiban={focusedSeiban}
      onFocusedSeibanChange={onFocusedSeibanChange} onFocusSeiban={focusSeiban} /></ShelfReads.Provider>}
    </div>
    {picker && !props.machineSelectionLocked && <PlanningBoardSingleResourcePicker placement="right" anchor={picker.anchor} resources={candidates}
      resourceCd={resources[picker.index]!} resourceNameMap={props.resourceNameMap}
      isDisabled={(resource) => resource.includes('+') || !isPlanningBoardUnitSplitEnabled(resource, props.unitSplitEnabledByResource) || candidates.includes(nextSelection(resource))} onClose={() => setPicker(null)}
      onSelect={(resource) => {
        if (props.machineSelectionLocked || resource.includes('+') || !isPlanningBoardUnitSplitEnabled(resource, props.unitSplitEnabledByResource) || candidates.includes(nextSelection(resource))) return;
        props.onSingleResourceChange?.(nextSelection(resource));
        setPicker(null);
      }} />}
    {pieceLinks && <PlanningBoardPieceLinks panes={piecePanes} container={container} />}
    <PlanningBoardTwoMachineChainLinks container={container} panes={panes} bars={chainBars} view={effectiveView} />
  </div></TwoMachineChainContext.Provider>;
});

export const PlanningBoardGanttDisplay = forwardRef<PlanningBoardGanttHandle, Props>(function PlanningBoardGanttDisplay(props, ref) {
  const reads = planningBoardGanttReads(props.layout, props.chainAllocation, props.machineSelectionLocked);
  const resources = props.resourceLanes ?? (props.singleResourceCd ? planningBoardLaneResources(props.layout) : []);
  const pair = planningBoardPair(props.singleResourceCd, resources);
  const top = pair?.[0] ?? props.singleResourceCd;
  const enabled = resources.filter(resource => !resource.includes('+') && isPlanningBoardUnitSplitEnabled(resource, props.unitSplitEnabledByResource)).sort();
  const partners = enabled.filter(resource => resource !== top && !resources.includes(`${top}+${resource}`));
  const canPair = Boolean(top && enabled.includes(top) && partners.length > 0);
  const partnerKey = `kiosk.planning-board.machine-partners:${props.preferenceScope ?? 'default'}`;
  const pendingModeFocus = useRef(false);
  const machineModeButtonRef = useLatestCallback((button: HTMLButtonElement | null) => {
    if (button && pendingModeFocus.current) {
      button.focus();
      pendingModeFocus.current = false;
    }
  });
  const lastSelected = useRef<string | null>(null);
  const changeSelection = (selection: string | null) => {
    const nextPair = planningBoardPair(selection, resources) ?? pair;
    if (nextPair) {
      try {
        const saved = JSON.parse(localStorage.getItem(partnerKey) ?? '{}');
        const partners = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
        partners[nextPair[0]] = nextPair[1]; partners[nextPair[1]] = nextPair[0];
        localStorage.setItem(partnerKey, JSON.stringify(partners));
      } catch { /* Device storage is optional. */ }
    }
    props.onSingleResourceChange?.(selection);
  };
  const onMachineModeChange = (mode: 1 | 2) => {
    if (props.machineSelectionLocked || !top) return;
    if (mode === 1) {
      if (!pair) return;
      const selectedBars = reads ? [...props.selectedItemIds].map(id => reads.item(id).bar)
        .filter((bar): bar is GanttBar => !!bar && !bar.arrivalPending && pair.includes(bar.resource))
        : props.layout.groups.flatMap(group => group.rows.flatMap(row => row.bars))
        .filter(bar => props.selectedItemIds.has(bar.item.itemId) && pair.includes(bar.resource));
      const selectedResource = selectedBars.find(bar => bar.resource === lastSelected.current)?.resource ?? selectedBars.find(bar => bar.resource === pair[0])?.resource ?? selectedBars[0]?.resource;
      pendingModeFocus.current = true;
      changeSelection(selectedResource ?? top);
    } else if (!pair && canPair) {
      let previous: unknown;
      try { previous = JSON.parse(localStorage.getItem(partnerKey) ?? '{}')?.[top]; } catch { /* Storage is optional. */ }
      const partner = typeof previous === 'string' && partners.includes(previous) ? previous
        : partners.find(resource => resource > top) ?? partners[0]!;
      pendingModeFocus.current = true;
      changeSelection(`${top}+${partner}`);
    }
  };
  const { capacityLoaded, unitSplitEnabledByResource, onSingleResourceChange, machineSelectionLocked } = props;
  const pairTop = pair?.[0];
  const pairBottom = pair?.[1];
  const topAvailable = Boolean(pairTop && resources.includes(pairTop));
  useEffect(() => {
    if (!machineSelectionLocked && capacityLoaded && pairTop && pairBottom && topAvailable
      && [pairTop, pairBottom].some(resource => !isPlanningBoardUnitSplitEnabled(resource, unitSplitEnabledByResource))) {
      onSingleResourceChange?.(pairTop);
    }
  }, [machineSelectionLocked, capacityLoaded, pairTop, pairBottom, topAvailable, unitSplitEnabledByResource, onSingleResourceChange]);
  const [testDialog, setTestDialog] = useState<{ resource: string; after?: GrindingPlanningBoardBar; legacyResources?: string[] } | null>(null);
  const insertion = props.testBarInsertion;
  const testAnchor = useRef<GrindingPlanningBoardBar | null>(null);
  const onTestBarAnchorChange = useLatestCallback((item: GrindingPlanningBoardBar | null) => { testAnchor.current = item; });
  const eligibleResources = (props.testBarResources ?? []).filter((resource) => pair ? pair.includes(resource) : !top || resource === top);
  const insertionAvailable = (props.category === 'grinding' || props.category === 'cutting') && props.testBarCreationEnabled && props.layout.mode === 'forward'
    && Boolean(insertion && props.testBarControls && eligibleResources.length);
  const selecting = Boolean(insertionAvailable && insertion?.active && !props.testBarControls?.disabled && !props.pieceDisabled && !props.disabled);
  useEffect(() => { if (!insertion?.active) setTestDialog(null); }, [insertion?.active]);
  const closeTestDialog = () => { setTestDialog(null); insertion?.setActive(false); };
  const toggleInsertion = () => {
    if (insertion?.active) closeTestDialog();
    else insertion?.setActive(true);
  };
  const legacyAvailable = props.category === 'all' && props.testBarCreationEnabled && props.layout.mode === 'forward'
    && Boolean(top && props.testBarControls);
  const openLegacyDialog = () => {
    const shown = pair ?? [top!];
    const firstSelected = () => {
      if (!reads) return planningBoardVisibleBars(props.layout).find(bar => props.selectedItemIds.has(bar.item.itemId))?.item;
      return [...props.selectedItemIds].map(id => reads.item(id).bar)
        .filter((bar): bar is GanttBar => placedForwardBar(bar)).sort(reads.compare)[0]?.item;
    };
    const selected = props.testBarControls?.selectedBar ?? testAnchor.current ?? firstSelected();
    const resource = selected?.kind === 'test' ? selected.resourceCd : selected && planningBoardItemResource(selected);
    setTestDialog({ legacyResources: shown, after: selected?.isCompleted ? undefined : selected ?? undefined,
      resource: resource && shown.includes(resource) ? resource : shown[0]! });
  };
  const testBarInsertionMarkers = selecting ? {
    resources: eligibleResources,
    choose: (resource: string, after?: GrindingPlanningBoardBar) => setTestDialog({ resource, after })
  } : undefined;
  const viewRef = useRef<PlanningBoardGanttHandle>(null);
  useImperativeHandle(ref, () => ({
    scrollToItem: (itemId) => viewRef.current?.scrollToItem(itemId) ?? false,
    scrollToNextLate: () => viewRef.current?.scrollToNextLate(),
    scrollToNextOverlap: () => viewRef.current?.scrollToNextOverlap()
  }));
  const shared = { ...props, testBarInsertionMarkers, onTestBarAdd: insertionAvailable ? toggleInsertion : legacyAvailable ? openLegacyDialog : undefined,
    onTestBarAnchorChange: legacyAvailable ? onTestBarAnchorChange : props.onTestBarAnchorChange, machineModeButtonRef, machineMode: pair ? 2 as const : 1 as const, machineSelectionLabel: pair ? `${pair[0]}+${pair[1]}` : undefined, twoMachineDisabled: !pair && !canPair, onMachineModeChange };
  const gantt = pair
    ? <TwoMachineGantt {...shared} key={shared.enteredOrder?.only ? 'entered' : 'all'} onSingleResourceChange={changeSelection} ref={viewRef} onSelectedBarResource={(resource) => { lastSelected.current = resource; }} />
    : <PlanningBoardGanttView {...shared} ref={viewRef} />;
  return <>
    {props.category === 'grinding' || props.category === 'cutting'
      ? <PlanningBoardDayGoalProvider key={`${props.plant ?? 'mishima'}:${props.category}`} plant={props.plant} category={props.category} today={props.layout.today}
        now={props.layout.now ?? jstDay(new Date())}>{gantt}</PlanningBoardDayGoalProvider>
      : gantt}
    {testDialog && (testDialog.legacyResources ? legacyAvailable : insertionAvailable && insertion?.active) && props.testBarControls && <PlanningBoardTestBarDialog sequence={props.testBarControls.nextSequence} resource={testDialog.resource} legacyResources={testDialog.legacyResources}
      onClose={closeTestDialog} onInsert={(resource, minutes, partName) => {
        const { after, legacyResources } = testDialog;
        const afterResource = after?.kind === 'test' ? after.resourceCd : after && planningBoardItemResource(after);
        return props.testBarControls!.create(resource, minutes, legacyResources && afterResource !== resource ? undefined : after, partName);
      }} />}
  </>;
});
