import clsx from 'clsx';
import { forwardRef, memo, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { ASCENDING_DIGIT_KEYS, KioskDigitTenkey } from '../../KioskDigitTenkey';
import { usePlanningBoardOffline } from '../offline/planningBoardOfflineContext';
import { isPlanningBoardWriteBlocked } from '../offline/planningBoardWriteGate';
import { pageZoom } from '../pageZoom';
import { PlanningBoardEarlyCompletionContext, withEarlyCompletion } from '../planningBoardEarlyCompletion';
import { PLANNING_BOARD_KEY_CLASS } from '../planningBoardKeyClass';
import { comparePlanningBoardBarOrder, comparePlanningBoardItemPosition } from '../sortGrindingPlanningBoardItems';
import { usePersistedPlanningBoardTopHidden } from '../usePersistedPlanningBoardTopHidden';
import { PlanningBoardShelfCompletionContext } from '../usePlanningBoardShelfCompletion';

import { invalidateForwardDropCache, resolveForwardDrop } from './planningBoardForwardDrop';
import { canReorderForwardBars } from './planningBoardForwardQueue';
import { LONG_PRESS_MS } from './PlanningBoardNonconformityLongPress';
import { PlanningBoardSeibanDrawerButton, PlanningBoardSeibanDrawerContext } from './planningBoardSeibanDrawer';
import { PlanningBoardSeibanLegend } from './PlanningBoardSeibanLegend';
import { PlanningBoardSeibanShelfColumn } from './PlanningBoardSeibanShelfColumn';
import { matchesSeiban, readShelfColumn } from './planningBoardSeibanShelfData';
import { GANTT_FONT_STEPS, usePersistedPlanningBoardGanttFontStep } from './usePersistedPlanningBoardGanttFontStep';
import { usePersistedPlanningBoardResourceChips } from './usePersistedPlanningBoardResourceChips';
import { usePersistedPlanningBoardShelf } from './usePersistedPlanningBoardShelf';
import { clampShelfVisualHeight, DEFAULT_MAX_WINDOW_RATIO, SHELF_BORDER, SHELF_TOOLBAR_HEIGHT, usePersistedPlanningBoardShelfHeight } from './usePersistedPlanningBoardShelfHeight';
import { ShelfPlacement, ShelfReads } from './usePlanningBoardSeibanShelf';
import { SHELF_COLUMN_STRIDE, usePlanningBoardShelfWindow } from './usePlanningBoardShelfWindow';

import type { ForwardDragPreview } from './PlanningBoardForwardGanttRow';
import type { GanttBar } from './planningBoardGanttLayout';
import type { GanttReads } from './planningBoardGanttReads';
import type { PlanningBoardGanttProps } from './planningBoardGanttViewTypes';
import type { SeibanShelfColumn } from './planningBoardSeibanShelfData';
import type { ShelfDropResolver, SeibanShelfHandle, ShelfPlacementActions, ShelfSelection } from './usePlanningBoardShelfInteraction';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import type { ComponentProps, CSSProperties, PointerEvent, Ref, RefObject } from 'react';

export const EMPTY_SELECTED: ReadonlySet<string> = new Set();
const SEARCH_MODES = ['製番', '機種名'] as const;
const SEARCH_KEY_CLASS = `h-[30px] w-10 ${PLANNING_BOARD_KEY_CLASS}`;
export const SCROLL_BUTTON_CLASS = 'grid h-[30px] w-9 place-items-center rounded border border-slate-600 text-slate-200 disabled:opacity-30';
const CHEVRON_PATHS = { up: 'm6 15 6-6 6 6', down: 'm6 9 6 6 6-6', left: 'm15 6-6 6 6 6', right: 'm9 6 6 6-6 6' } as const;
export const Chevron = ({ direction }: { direction: keyof typeof CHEVRON_PATHS }) => <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={CHEVRON_PATHS[direction]} /></svg>;


export type ShelfSearchMode = (typeof SEARCH_MODES)[number];

export function filterShelfColumns(columns: readonly SeibanShelfColumn[], remaining: boolean, searchMode: ShelfSearchMode, searchValue: string, unplacedOnly = false) {
  return columns.filter(column => {
    if (remaining && !column.blinking && (unplacedOnly ? column.placed >= column.total
      : column.parts.every(part => part.units.every(unit => unit.every(tile => tile.item.isCompleted))))) return false;
    if (!searchValue) return true;
    const searchText = searchMode === '製番' ? column.seiban : column.modelDigits;
    return searchText.includes(searchValue);
  });
}

export function ShelfSearch({ searchMode, setSearchMode, searchValue, changeSearchValue }: {
  searchMode: ShelfSearchMode; setSearchMode: (mode: ShelfSearchMode) => void;
  searchValue: string; changeSearchValue: (value: string) => void;
}) {
  return <>
    <div className="flex h-[30px] shrink-0 overflow-hidden rounded-lg border border-slate-600">
      {SEARCH_MODES.map(mode => <button key={mode} type="button" aria-pressed={searchMode === mode} onClick={() => setSearchMode(mode)}
        className={clsx('px-3 text-sm font-bold', searchMode === mode ? 'bg-slate-200 text-slate-950' : 'text-slate-400')}>{mode}</button>)}
    </div>
    <div className={clsx('flex h-[30px] w-28 shrink-0 items-center overflow-hidden rounded-md border bg-slate-900 px-2 font-mono text-sm text-white',
      searchValue ? 'border-emerald-400 ring-1 ring-emerald-400/20' : 'border-slate-700')}>
      {searchValue ? <span className="truncate">{searchValue}</span> : <span className="text-slate-500">—</span>}
    </div>
    <KioskDigitTenkey value={searchValue} onChange={changeSearchValue} digits={ASCENDING_DIGIT_KEYS} maxLength={100}
      showBackspace showReset resetLabel="↺" className="flex shrink-0 gap-1" keyClassName={SEARCH_KEY_CLASS} resetClassName={SEARCH_KEY_CLASS} />
  </>;
}

function TopToggle({ className }: { className: string }) {
  const { topHidden, changeTopHidden } = usePersistedPlanningBoardTopHidden();
  const button = useRef<HTMLButtonElement>(null);
  // Set by the button itself, so nothing stays hidden while there is no button to bring it back.
  useLayoutEffect(() => {
    const board = button.current?.closest('main');
    if (!topHidden || !board) return;
    board.setAttribute('data-top-hidden', 'true');
    return () => board.removeAttribute('data-top-hidden');
  }, [topHidden]);
  return <button ref={button} type="button" aria-label="上の段を隠す" aria-pressed={topHidden} onClick={() => changeTopHidden(!topHidden)}
    className={clsx('grid w-9 shrink-0 place-items-center rounded border border-slate-600 text-slate-200', className)}>
    <svg width="20" height="18" viewBox="0 0 20 18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <rect x="1" y="1" width="18" height="16" rx="2" /><path d="M1 6h18" strokeDasharray={topHidden ? '2 2' : undefined} />
      <path d={topHidden ? 'M7 10l3 3 3-3' : 'M7 13l3-3 3 3'} />
    </svg>
  </button>;
}

type Props = Pick<PlanningBoardGanttProps, 'category' | 'onArrivalChange' | 'onFirstProcessArrivalChange'> & {
  columns: readonly SeibanShelfColumn[];
  resourceActionsRef?: Ref<HTMLDivElement>;
  interactionRef?: RefObject<SeibanShelfHandle | null>;
  getDrop?: ShelfDropResolver;
  /** Two-machine only: offers hiding the toolbar and the resource head above the Gantt. */
  topToggle?: boolean;
  extraChipHeight?: number;
  resources?: readonly string[];
  actions?: ShelfPlacementActions;
  entered?: {
    only: boolean;
    place: (ids: readonly string[], drop: NonNullable<ForwardDragPreview['drop']>) => boolean;
    selectedBars: ReadonlySet<string>;
    clearBars: () => void;
    again: () => void;
    againDisabled?: boolean;
  };
  disabled?: boolean;
  writePending?: boolean;
  onSearchingChange?: (searching: boolean) => void;
  onSelectionPreview?: (selection: ShelfSelection | null) => void;
  /** The insertion target the selection arrow currently points at. */
  selectionDrop?: ForwardDragPreview['drop'];
  /** Scrolls the gantt to a piece's bar: after a placement is confirmed, and when a placed tile is selected. */
  onRevealItem?: (itemId: string) => void;
  onDragPreview?: (preview: ForwardDragPreview | null) => void;
  seibanColors: ReadonlyMap<string, string>;
  focusedSeiban: string | null;
  highlightedItemId: string | null;
  onFocusedSeibanChange: (seiban: string | null) => void;
  onFocusSeiban: (seiban: string) => void;
};

// A press handled late may already have been released: let that queued event arrive before the hold counts.
const QUEUED_RELEASE_MS = 50;

// These outlive a render, so they stay outside the component: a closure there would keep that render's whole board.
type ShelfVersion = GanttReads | null;
type ShelfBar = GanttBar & { laneIndex?: number };
type ShelfBars = Map<string, { resource: string; item: GrindingPlanningBoardItem; placed: boolean; read: (reads?: ShelfVersion) => ShelfBar }>;
function shelfColumnBars(category: Props['category'], canRecordArrival: boolean, canRecordFirstProcessArrival: boolean) {
  const cache = new WeakMap<SeibanShelfColumn, ShelfBars>();
  return (column: SeibanShelfColumn) => {
    const cached = cache.get(column);
    if (cached) return cached;
    const result: ShelfBars = new Map();
    for (const part of column.parts) for (const unit of part.units) for (const tile of unit) {
      const canRecord = !tile.item.standardHoursMissing && (tile.item.isFirstProcess ? canRecordFirstProcessArrival : canRecordArrival);
      const resource = tile.resource ?? '未設定';
      result.set(tile.item.itemId, { resource, item: tile.item, placed: tile.placed, read(reads) {
        const found = reads?.item(tile.item.itemId).bar;
        const bar = found && matchesSeiban(found, column.seiban) ? found : undefined;
        // Shelf drops use the arrived bar's placement rules when the shelf can record arrival first.
        const arrivalPending = !canRecord && (bar?.arrivalPending || tile.arrivalPending || (category === 'grinding' && !tile.placed));
        return { item: tile.item, resource, partKey: part.key, arrivalPending, due: column.due, start: null, end: null,
          unknown: true, tone: bar?.tone === 'late' || tile.late ? 'late' : 'planned',
          overlaps: [], flagged: false, laneIndex: bar?.alternateIndex ?? tile.laneIndex };
      } });
    }
    cache.set(column, result);
    return result;
  };
}

function shelfBars(columns: readonly SeibanShelfColumn[], columnBars: ReturnType<typeof shelfColumnBars>, latest: RefObject<GanttReads | undefined>) {
  const groups = columns.map(columnBars);
  // Most renders never look a bar up, so the index of every column waits for the first one that does.
  let index: ShelfBars | undefined;
  const find = (id: string) => (index ??= new Map(groups.flatMap(group => [...group]))).get(id);
  return { get: (id: string, reads: ShelfVersion | undefined = latest.current) => find(id)?.read(reads),
    item: (id: string) => find(id)?.item, has: (id: string) => Boolean(find(id)),
    placed: (id: string) => find(id)?.placed ?? false,
    *keys() { for (const group of groups) yield* group.keys(); },
    *values(resource: string, reads: ShelfVersion | undefined = latest.current) {
      for (const group of groups) for (const entry of group.values())
        if (entry.resource === resource && !entry.item.isCompleted) yield entry.read(reads);
    } };
}

function ShelfColumn({ canPlace, ...props }: Omit<ComponentProps<typeof PlanningBoardSeibanShelfColumn>, 'showPlaceButton'> & {
  canPlace?: (reads?: ShelfVersion) => boolean;
}) {
  const reads = useContext(ShelfReads);
  const base = props.column, seiban = reads?.seiban;
  const previous = useRef({ base, column: base });
  const column = useMemo(() => seiban ? readShelfColumn(previous.current.base === base ? previous.current.column : base, { seiban }) : base,
    [base, seiban]);
  useLayoutEffect(() => { previous.current = { base, column }; }, [base, column]);
  return <PlanningBoardSeibanShelfColumn {...props} column={column} showPlaceButton={canPlace?.(reads ?? null) ?? false} />;
}

export const PlanningBoardSeibanShelf = memo(forwardRef<HTMLDivElement, Props>(function PlanningBoardSeibanShelf({
  resourceActionsRef, extraChipHeight = 0,
  category, onArrivalChange, onFirstProcessArrivalChange, columns: drawnColumns, seibanColors, focusedSeiban, highlightedItemId, onFocusedSeibanChange, onFocusSeiban, interactionRef, getDrop, resources, actions, entered, topToggle = false, disabled = false, writePending = false, onDragPreview, onSearchingChange, onSelectionPreview, selectionDrop = null, onRevealItem
}, ref) {
  const [showResourceChips, setShowResourceChips] = usePersistedPlanningBoardResourceChips();
  const { early, behind } = useContext(PlanningBoardEarlyCompletionContext);
  const columns = useMemo(() => withEarlyCompletion(drawnColumns, early), [drawnColumns, early]);
  const seibanDrawer = useContext(PlanningBoardSeibanDrawerContext);
  const enteredOnly = entered?.only ?? false;
  const entryMode = entered && (enteredOnly ? 'only' : 'all');
  const { open, changeOpen } = usePersistedPlanningBoardShelf();
  const { heightPx: savedHeightPx, maxHeightPx: maxShelfHeightPx, saveVisualHeight } = usePersistedPlanningBoardShelfHeight();
  const resize = useRef<{ pointerId: number; startY: number; startHeight: number; visual: number; moved: boolean; root: HTMLElement | null } | null>(null);
  const [fontStep, changeFontStep] = usePersistedPlanningBoardGanttFontStep();
  const fontIndex = GANTT_FONT_STEPS.indexOf(fontStep as typeof GANTT_FONT_STEPS[number]);
  const [remaining, setRemaining] = useState(false);
  const [searchMode, setSearchMode] = useState<ShelfSearchMode>('製番');
  const [searchValue, setSearchValue] = useState('');
  const searching = Boolean(searchValue);
  // Only the entered-only shelf draws other pieces while searching, so the board is told nothing otherwise,
  // and told only when the answer changes: a repeated answer would still redraw the whole board.
  const reportedSearching = useRef(false);
  const reportSearching = useCallback((next: boolean) => {
    if (reportedSearching.current === next) return;
    reportedSearching.current = next;
    onSearchingChange?.(next);
  }, [onSearchingChange]);
  useLayoutEffect(() => { reportSearching(enteredOnly && searching); }, [reportSearching, enteredOnly, searching]);
  // Telling the board from the key press draws the board and the shelf once, instead of the shelf first and both again.
  const changeSearchValue = useCallback((value: string) => {
    setSearchValue(value);
    reportSearching(enteredOnly && Boolean(value));
  }, [reportSearching, enteredOnly]);
  useLayoutEffect(() => () => {
    if (reportedSearching.current) onSearchingChange?.(false);
    reportedSearching.current = false;
  }, [onSearchingChange]);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [completedSelected, setCompletedSelected] = useState<string | null>(null);
  const completion = useContext(PlanningBoardShelfCompletionContext);
  const [savingArrival, setSavingArrival] = useState(false);
  const canRecordArrival = category === 'grinding' && Boolean(onArrivalChange);
  const canRecordFirstProcessArrival = category === 'grinding' && Boolean(onFirstProcessArrivalChange);
  const { gate, frozen: offline } = usePlanningBoardOffline();
  const frozen = isPlanningBoardWriteBlocked(offline, gate);
  const columnBars = useMemo(() => shelfColumnBars(category, canRecordArrival, canRecordFirstProcessArrival), [category, canRecordArrival, canRecordFirstProcessArrival]);
  const latestReads = useRef<GanttReads | undefined>(undefined);
  const bars = useMemo(() => shelfBars(columns, columnBars, latestReads), [columns, columnBars]);
  const signature = (bar: GanttBar) => JSON.stringify([bar.item.itemRevision, bar.item.version]);
  useEffect(() => {
    if (enteredOnly && entered?.selectedBars.size) { setSelected(current => current.size ? new Set() : current); setCompletedSelected(null); }
  }, [enteredOnly, entered?.selectedBars]);
  // A piece found by searching leaves the pane with the search; it must not stay selected unseen.
  useEffect(() => {
    if (enteredOnly && !searching) setSelected(current => [...current].every(id => bars.has(id)) ? current : new Set([...current].filter(id => bars.has(id))));
  }, [enteredOnly, searching, bars]);
  const activeSelected = useMemo(() => new Set([...selected].filter(id => bars.has(id) && !bars.item(id)!.isCompleted)), [selected, bars]);
  const completedId = completedSelected && bars.item(completedSelected)?.isCompleted
    && !completion.beacons?.ids.has(completedSelected) ? completedSelected : null;
  const activeOrEntered = enteredOnly && entered?.selectedBars.size ? entered.selectedBars : activeSelected;
  const highlightedSelection = useMemo(() => completedId ? new Set([...activeOrEntered, completedId]) : activeOrEntered, [activeOrEntered, completedId]);
  const previousSelection = useRef<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reuse only equal per-column selection sets from the last commit.
  const selectedBySeiban = useMemo(() => {
    const next = new Map<string, ReadonlySet<string>>();
    for (const id of highlightedSelection) {
      const item = bars.item(id);
      if (!item) continue;
      const seiban = item.fseiban;
      const ids = next.get(seiban) as Set<string> | undefined;
      if (ids) ids.add(id); else next.set(seiban, new Set([id]));
    }
    for (const [seiban, ids] of next) {
      const previous = previousSelection.current.get(seiban);
      if (previous?.size === ids.size && [...ids].every(id => previous.has(id))) next.set(seiban, previous);
    }
    return next;
  }, [highlightedSelection, bars]);
  useLayoutEffect(() => { previousSelection.current = selectedBySeiban; }, [selectedBySeiban]);
  const highlightedSeiban = highlightedItemId ? bars.item(highlightedItemId)?.fseiban : null;
  const visibleColumns = useMemo(() => filterShelfColumns(columns, remaining, searchMode, searchValue, enteredOnly), [columns, remaining, searchMode, searchValue, enteredOnly]);
  const { viewport: shelfViewport, range: shelfWindow, reveal: revealSeiban, scrollPage } = usePlanningBoardShelfWindow(visibleColumns, open, focusedSeiban, highlightedSeiban ?? null, highlightedItemId);
  // Filtering can shorten the strip before the window measures the new content.
  const windowStart = Math.min(shelfWindow.start, visibleColumns.length);
  type Placement = { ids: string[]; resource: string; targetId: string | null; placement: 'before' | 'after'; sawPending?: boolean; waiting?: { id: string; signature: string } };
  const pending = useRef<Placement | null>(null);
  const placementFrame = useRef<number | null>(null);
  const latestPlacement = useRef({ bars, writePending, behind });
  useLayoutEffect(() => { latestPlacement.current = { bars, writePending, behind }; }, [bars, writePending, behind]);
  const cancelPlacement = useCallback(() => {
    pending.current = null;
    if (placementFrame.current !== null) cancelAnimationFrame(placementFrame.current);
    placementFrame.current = null;
  }, []);
  useEffect(() => () => cancelPlacement(), [cancelPlacement]);
  useEffect(() => gate.subscribeReadOnly(cancelPlacement), [gate, cancelPlacement]);
  // A single existing write is issued at a time. The next uses the refreshed resource order/revisions,
  // after the write controls unlock; this preserves the write queue's acknowledgement and failure paths.
  const atDestination = (bar: GanttBar, batch: Placement, reads?: ShelfVersion) => {
    if (bar.resource !== batch.resource) return false;
    const order = [...bars.values(batch.resource, reads)].sort((a, b) =>
      (a.laneIndex ?? Infinity) - (b.laneIndex ?? Infinity) || comparePlanningBoardBarOrder(a.item, b.item) ||
      (a.item.kind !== 'test' && b.item.kind !== 'test' ? comparePlanningBoardItemPosition(a.item, b.item) : 0));
    const index = order.findIndex(value => value.item.itemId === bar.item.itemId);
    const targetIndex = batch.targetId ? order.findIndex(value => value.item.itemId === batch.targetId) : -1;
    return batch.targetId ? targetIndex >= 0 && index === targetIndex + (batch.placement === 'after' ? 1 : -1) : index === order.length - 1;
  };
  const advance = () => {
    const batch = pending.current;
    if (!batch || !actions) return;
    if (disabled || frozen) { cancelPlacement(); return; }
    if (savingArrival) return;
    // The save can finish before the shelf draws it; judge the placement only against the drawn shelf.
    if (writePending || behind) { batch.sawPending ||= writePending; return; }
    if (batch.waiting) {
      const updated = bars.get(batch.waiting.id);
      // Rank-only saves may keep itemRevision/version; verify the saved position after pending falls.
      if (!updated || updated.resource !== batch.resource || signature(updated) === batch.waiting.signature && !(batch.sawPending && atDestination(updated, batch))) {
        if (batch.sawPending) cancelPlacement();
        return;
      }
      const id = batch.waiting.id;
      setSelected(current => { const next = new Set(current); next.delete(id); return next; });
      onRevealItem?.(id);
      batch.waiting = undefined;
      if (placementFrame.current !== null) cancelAnimationFrame(placementFrame.current);
      placementFrame.current = null;
    }
    while (batch.ids.length) {
      const id = batch.ids.shift()!;
      const bar = bars.get(id);
      const target = batch.targetId ? bars.get(batch.targetId) : null;
      if (!bar || bar.item.kind === 'test' || bar.item.isCompleted || batch.targetId && !target) { cancelPlacement(); return; }
      if (atDestination(bar, batch)) { setSelected(current => { const next = new Set(current); next.delete(id); return next; }); continue; }
      if (!gate.attemptLocal()) { cancelPlacement(); return; }
      const waiting = batch.waiting = { id, signature: signature(bar) };
      batch.sawPending = false;
      // Cutting has no arrival; grinding remembers the origin only when placing recorded no arrival to undo.
      const origin: [true?] = category === 'cutting' || category === 'grinding' && bar.item.arrived === true && !bar.item.manualArrivalDate &&
        !(bar.item.isFirstProcess && bar.item.firstProcessState === 'arrived') ? [true] : [];
      if (bar.resource !== batch.resource) {
        if (!actions.canMove(bar.item, batch.resource) || target?.item.kind === 'test') { cancelPlacement(); return; }
        actions.move(bar.item, batch.resource, target?.item ?? null, batch.placement, ...origin);
      } else if (target && canReorderForwardBars(bar, target)) actions.reorder(bar.item, target.item, batch.placement, ...origin);
      else cancelPlacement();
      if (pending.current === batch) {
        // A guarded action can return without scheduling a write or causing another render, so nothing else would look again.
        const cancelUnanswered = () => {
          placementFrame.current = null;
          const latest = latestPlacement.current;
          if (pending.current !== batch || batch.waiting !== waiting || batch.sawPending || latest.writePending) return;
          if (latest.behind) { placementFrame.current = requestAnimationFrame(cancelUnanswered); return; }
          const updated = latest.bars.get(waiting.id);
          if (!updated || signature(updated) === waiting.signature) cancelPlacement();
        };
        placementFrame.current = requestAnimationFrame(cancelUnanswered);
      }
      return;
    }
    cancelPlacement();
  };
  const place = (ids: readonly string[], drop: ReturnType<ShelfDropResolver>) => {
    if (!drop || disabled || frozen || savingArrival || pending.current || !actions) return false;
    const moving = new Set(ids);
    const ordered = [...bars.keys()].filter(id => moving.has(id));
    if (!ordered.length) return false;
    if (entered?.place(ordered, drop)) {
      setSelected(new Set());
      return true;
    }
    // Inserting repeatedly after one anchor requires reverse dispatch to retain shelf order.
    if (drop.bar && drop.placement === 'after') ordered.reverse();
    const batch: Placement = { ids: ordered, resource: drop.resource, targetId: drop.bar?.item.itemId ?? null, placement: drop.placement };
    const arrivals = category === 'grinding' ? ordered.flatMap(id => {
      const item = bars.get(id)!.item;
      return item.kind !== 'test' && item.arrived === false ? [item] : [];
    }) : [];
    pending.current = batch;
    if (arrivals.length) {
      setSavingArrival(true);
      void (async () => {
        try {
          for (const item of arrivals) {
            if (pending.current !== batch) return;
            const saved = item.isFirstProcess ? await onFirstProcessArrivalChange?.(item, 'arrived') : await onArrivalChange?.(item, true);
            if (!saved) { if (pending.current === batch) cancelPlacement(); return; }
          }
        } catch {
          if (pending.current === batch) cancelPlacement();
        } finally { setSavingArrival(false); }
      })();
    } else advance();
    return true;
  };
  const allowedFor = useCallback((ids: readonly string[], reads?: ShelfVersion) => new Set(resources?.filter(resource => ids.every(id => {
    const bar = bars.get(id, reads);
    return bar && !bar.arrivalPending && !bar.item.isCompleted && bar.item.kind !== 'test' && (bar.resource === resource || actions?.canMove(bar.item, resource));
  }))), [resources, bars, actions]);
  const selectionPreview = useCallback(() => {
    if (enteredOnly || !open || disabled || frozen || !activeSelected.size) return null;
    const ids = [...activeSelected];
    const bar = bars.get(ids[0]!)!;
    return { bar, allowed: allowedFor(ids), moving: activeSelected };
  }, [enteredOnly, open, disabled, frozen, activeSelected, bars, allowedFor]);
  useLayoutEffect(() => () => onSelectionPreview?.(null), [onSelectionPreview]);
  useImperativeHandle(interactionRef, () => ({ placeAt: (x, y) => {
    if (!open || !activeSelected.size || !getDrop || disabled || pending.current) return false;
    const ids = [...activeSelected];
    const source = bars.get(ids[0]!);
    return source ? place(ids, getDrop(x, y, source, allowedFor(ids), new Set(ids), entryMode)) : false;
  } }));
  const lastSelectedSeiban = useMemo(() => [...visibleColumns].reverse().find(column => selectedBySeiban.has(column.seiban))?.seiban ?? null, [visibleColumns, selectedBySeiban]);
  const canPlaceSelected = (reads?: ShelfVersion) => Boolean(open && actions && selectionDrop && !disabled && !frozen && !savingArrival && activeSelected.size > 0 && [...activeSelected].some(id => {
    const bar = bars.get(id, reads)!;
    return bar.item.kind !== 'test' && !bar.item.isCompleted && !bar.arrivalPending &&
      ((category === 'grinding' && bar.item.arrived === false) || !atDestination(bar, { ids: [], resource: selectionDrop!.resource,
        targetId: selectionDrop!.bar?.item.itemId ?? null, placement: selectionDrop!.placement }, reads));
  }));
  const drag = useRef<{ pointerId: number; x: number; y: number; ids: string[]; source: GanttBar; allowed: ReadonlySet<string>; moving: ReadonlySet<string>; active: boolean; element: HTMLButtonElement; pressedAt: number; longPress?: ReturnType<typeof setTimeout> } | null>(null);
  const suppressClick = useRef(false);
  const clearDrag = useCallback(() => {
    const previous = drag.current;
    drag.current = null;
    clearTimeout(previous?.longPress);
    if (previous?.active) onDragPreview?.(null);
    if (previous?.element.hasPointerCapture?.(previous.pointerId)) previous.element.releasePointerCapture(previous.pointerId);
  }, [onDragPreview]);
  useEffect(() => {
    const cancel = () => { if (drag.current) suppressClick.current = true; clearDrag(); };
    // A long press may end without a click, so the next press must not inherit its suppression.
    const release = (event: Event) => {
      if (!drag.current && (event as globalThis.PointerEvent).isPrimary !== false) suppressClick.current = false;
    };
    window.addEventListener('blur', cancel);
    window.addEventListener('pointerdown', release, true);
    window.addEventListener('keydown', release, true);
    return () => {
      cancel();
      window.removeEventListener('blur', cancel);
      window.removeEventListener('pointerdown', release, true);
      window.removeEventListener('keydown', release, true);
    };
  }, [clearDrag]);
  useEffect(() => { clearDrag(); }, [disabled, frozen, open, clearDrag]);
  // Folding the shelf mid-drag removes the handle before its pointerup arrives.
  useEffect(() => {
    if (open) return;
    resize.current?.root?.removeAttribute('data-resizing');
    resize.current = null;
  }, [open]);
  useEffect(() => {
    if (drag.current?.ids.some(id => !bars.has(id))) { suppressClick.current = true; clearDrag(); }
  }, [bars, clearDrag]);
  useEffect(() => gate.subscribeReadOnly(clearDrag), [gate, clearDrag]);
  const startDrag = (event: PointerEvent<HTMLButtonElement>, id: string, single = false) => {
    suppressClick.current = false;
    clearTimeout(drag.current?.longPress);
    if (event.button !== 0 || disabled || frozen || pending.current || !getDrop || !onDragPreview) return;
    const source = bars.get(id);
    if (!source || source.item.isCompleted) return;
    const ids = !single && activeSelected.has(id) ? [...bars.keys()].filter(id => activeSelected.has(id)) : [id];
    drag.current = { pressedAt: event.timeStamp, pointerId: event.pointerId, x: event.clientX, y: event.clientY, source, ids,
      allowed: allowedFor(ids), moving: new Set(ids), active: false, element: event.currentTarget,
      longPress: single || event.isPrimary === false ? undefined : setTimeout(() => latestHandlers.current.completePressed(), Math.min(LONG_PRESS_MS, Math.max(QUEUED_RELEASE_MS, LONG_PRESS_MS - (performance.now() - event.timeStamp)))) };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const completable = (item: GanttBar['item']): item is GrindingPlanningBoardItem => item.kind !== 'test' && !item.standardHoursMissing && !completion.pendingIds.has(item.itemId);
  /** Holding a chip completes that chip alone, even when it is part of a larger selection. */
  const completePressed = () => {
    const current = drag.current;
    const item = current && bars.get(current.source.item.itemId)?.item;
    if (!current || current.active || !item || item.isCompleted || !completable(item) || completion.disabled || !completion.onComplete) return;
    suppressClick.current = true;
    clearDrag();
    setSelected(selection => new Set([...selection].filter(id => id !== item.itemId)));
    void completion.onComplete([item]);
  };
  const moveDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId || !getDrop || !onDragPreview) return;
    if (!current.active && Math.hypot(event.clientX - current.x, event.clientY - current.y) < 8) return;
    if (!current.active && !gate.attemptLocal()) { suppressClick.current = true; clearDrag(); return; }
    const starting = !current.active;
    current.active = true;
    suppressClick.current = true;
    event.preventDefault();
    const { clientX: x, clientY: y } = event;
    const resolve = () => onDragPreview({ source: 'shelf', bar: current.source, x, y, allowed: current.allowed,
      drop: getDrop(x, y, current.source, current.allowed, current.moving, entryMode) });
    resolveForwardDrop(starting, resolve);
  };
  const endDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (!current.active && current.longPress !== undefined && event.timeStamp - current.pressedAt >= LONG_PRESS_MS) completePressed();
    if (current.active) invalidateForwardDropCache();
    const drop = current.active ? getDrop?.(event.clientX, event.clientY, current.source, current.allowed, current.moving, entryMode) : null;
    clearDrag();
    if (current.active) place(current.ids, drop ?? null);
  };
  const toggle = (ids: readonly string[]) => {
    if (suppressClick.current) { suppressClick.current = false; return; }
    if (!ids.length) return;
    setCompletedSelected(null);
    if (!enteredOnly) { selectOnly(ids[0]!); return; }
    if (entered?.selectedBars.size) entered.clearBars();
    setSelected(current => {
      const next = new Set(current);
      const clear = ids.every(id => current.has(id));
      for (const id of ids) { if (clear) next.delete(id); else next.add(id); }
      return next;
    });
  };
  const selectOnly = (id: string) => setSelected(current => current.size === 1 && current.has(id) ? new Set() : new Set([id]));
  // Column event props keep their identity while reading the current placement/drag state.
  const handlers = { startDrag, completePressed, moveDrag, endDrag, clearDrag, toggle,
    placeSelected: () => { if (selectionDrop) place([...activeSelected], selectionDrop); },
    cancelDrag: () => { suppressClick.current = true; clearDrag(); },
    clickTile: (id: string) => {
      if (!bars.get(id)?.item.isCompleted) {
        // A click that ends a drag only clears the drag; it must not scroll back to the old bar.
        if (!suppressClick.current && !selected.has(id) && bars.placed(id)) onRevealItem?.(id);
        toggle([id]);
        return;
      }
      if (suppressClick.current) { suppressClick.current = false; return; }
      if (completion.beacons?.ids.has(id)) {
        if (completedSelected === id) setCompletedSelected(null);
        completion.beacons.dismiss(id);
        return;
      }
      const next = completedSelected === id ? null : id;
      setCompletedSelected(next);
      setSelected(current => current.size ? new Set() : current);
      if (entered?.selectedBars.size) entered.clearBars();
      if (next) completion.refresh();
    },
    onToggleCompletion: completion.onToggle,
    onFocus: (seiban: string, focused: boolean) => {
      revealSeiban(seiban);
      if (focused) onFocusedSeibanChange(null); else onFocusSeiban(seiban);
    } };
  const latestHandlers = useRef(handlers);
  useLayoutEffect(() => { latestHandlers.current = handlers; });
  const columnActions = useMemo(() => ({
    startDrag: (...args: Parameters<typeof startDrag>) => latestHandlers.current.startDrag(...args),
    moveDrag: (...args: Parameters<typeof moveDrag>) => latestHandlers.current.moveDrag(...args),
    endDrag: (...args: Parameters<typeof endDrag>) => latestHandlers.current.endDrag(...args),
    clearDrag: () => latestHandlers.current.clearDrag(),
    cancelDrag: () => latestHandlers.current.cancelDrag(),
    toggle: (ids: readonly string[]) => latestHandlers.current.toggle(ids),
    clickTile: (id: string) => latestHandlers.current.clickTile(id),
    onToggleCompletion: (item: GrindingPlanningBoardItem) => latestHandlers.current.onToggleCompletion(item),
    placeSelected: () => latestHandlers.current.placeSelected(),
    onFocus: (seiban: string, focused: boolean) => latestHandlers.current.onFocus(seiban, focused)
  }), []);
  const barCount = enteredOnly ? entered!.selectedBars.size : 0;
  const selectionCount = barCount || activeSelected.size;
  const unavailable = disabled || frozen;
  const completableSelected = [...activeSelected].map(id => bars.item(id)!)
    .filter(completable);
  const defaultShelfHeight = `min(calc(min(420px, 39dvh) + var(--shelf-extra-chip-height)), ${DEFAULT_MAX_WINDOW_RATIO * 100}dvh, ${maxShelfHeightPx}px)`;
  const startResize = (event: PointerEvent<HTMLDivElement>) => {
    const element = shelfViewport.current;
    if (!element || resize.current || event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const startHeight = element.getBoundingClientRect().height;
    resize.current = { pointerId: event.pointerId, startY: event.clientY, startHeight, visual: startHeight, moved: false, root: event.currentTarget.parentElement };
    event.currentTarget.parentElement?.setAttribute('data-resizing', '');
  };
  const moveResize = (event: PointerEvent<HTMLDivElement>) => {
    const state = resize.current;
    const element = shelfViewport.current;
    if (!state || !element || state.pointerId !== event.pointerId) return;
    // A tap or a tiny wobble keeps the default height formula.
    if (!state.moved && Math.abs(state.startY - event.clientY) < 4) return;
    state.moved = true;
    state.visual = clampShelfVisualHeight(state.startHeight + state.startY - event.clientY, window.innerHeight, pageZoom());
    element.style.height = `${state.visual / pageZoom()}px`;
  };
  const endResize = (event: PointerEvent<HTMLDivElement>, save: boolean) => {
    const state = resize.current;
    if (!state || state.pointerId !== event.pointerId) return;
    resize.current = null;
    event.currentTarget.parentElement?.removeAttribute('data-resizing');
    if (save && state.moved) saveVisualHeight(state.visual);
    else if (shelfViewport.current) shelfViewport.current.style.height = savedHeightPx === null ? defaultShelfHeight : `${savedHeightPx}px`;
  };
  return <div ref={ref} data-testid="planning-seiban-shelf" style={{ borderTopWidth: SHELF_BORDER }} className={clsx('shrink-0 border-t border-slate-600 bg-slate-900', open && 'relative [&[data-resizing]]:border-slate-200')}>
    <ShelfPlacement latest={latestReads} advance={advance} preview={selectionPreview} onPreview={onSelectionPreview} />
    {open && <div role="separator" aria-orientation="horizontal" aria-label="製番の棚の高さ" className="absolute inset-x-0 -top-0.5 z-10 h-2 cursor-ns-resize touch-none"
      onPointerDown={startResize} onPointerMove={moveResize} onPointerUp={event => endResize(event, true)} onPointerCancel={event => endResize(event, false)} onLostPointerCapture={event => endResize(event, true)} />}
    {!open ? <div className="flex items-start">
      <button type="button" aria-label="製番の棚を開く" onClick={() => changeOpen(true)} className="m-1 grid h-11 w-9 shrink-0 place-items-center rounded border border-slate-600 text-slate-200"><Chevron direction="up" /></button>
      {topToggle && <TopToggle className="my-1 mr-1 h-11" />}
      <div className="min-w-0 flex-1"><PlanningBoardSeibanLegend seibanColors={seibanColors} focusedSeiban={focusedSeiban}
        onFocusedSeibanChange={onFocusedSeibanChange} onFocusSeiban={onFocusSeiban} /></div>
    </div> : <>
      <div style={{ height: SHELF_TOOLBAR_HEIGHT }} className="flex items-center gap-1.5 overflow-x-auto border-b border-slate-700 px-1 [scrollbar-width:none]">
        <button type="button" aria-label="製番の棚を畳む" onClick={() => changeOpen(false)} className="grid h-[30px] w-9 shrink-0 place-items-center rounded border border-slate-600 text-slate-200"><Chevron direction="down" /></button>
        {topToggle && <TopToggle className="h-[30px]" />}
        <div className="flex shrink-0 gap-1">
          <button type="button" aria-label="製番の棚を左へ送る" disabled={!shelfWindow.canScrollLeft} onClick={() => scrollPage(-1)} className={SCROLL_BUTTON_CLASS}><Chevron direction="left" /></button>
          <button type="button" aria-label="製番の棚を右へ送る" disabled={!shelfWindow.canScrollRight} onClick={() => scrollPage(1)} className={SCROLL_BUTTON_CLASS}><Chevron direction="right" /></button>
        </div>
        {selectionCount > 0 && <span className="inline-flex h-[30px] shrink-0 items-center gap-2 rounded-full bg-white pl-3 pr-1 text-[15px] font-extrabold text-slate-950">{selectionCount}件
          <button type="button" aria-label="選択を外す" onClick={() => { cancelPlacement(); setSelected(new Set()); setCompletedSelected(null); if (barCount) entered!.clearBars(); }} className="h-6 w-6 rounded-full bg-slate-950 text-white">✕</button>
        </span>}
        {barCount > 0 && <button type="button" disabled={unavailable || entered!.againDisabled} onClick={entered!.again}
          className="h-[30px] shrink-0 rounded border border-emerald-300 bg-emerald-400 px-3 text-sm font-bold text-emerald-950 disabled:opacity-40">もう1回</button>}
        {enteredOnly && !barCount && activeSelected.size > 0 && <ShelfReads.Consumer>{reads => resources?.map(resource => <button key={resource} type="button"
          className={SCROLL_BUTTON_CLASS} disabled={unavailable || completion.pendingIds.size > 0 || !allowedFor([...activeSelected], reads ?? null).has(resource)}
          onClick={() => place([...activeSelected], { resource, bar: null, placement: 'after', left: 0 })}>{resource}</button>)}</ShelfReads.Consumer>}
        {enteredOnly && !barCount && activeSelected.size > 0 && completion.onComplete && <button type="button" aria-label="選んだ片を完了にする"
          data-planning-board-piece-write="completion"
          disabled={unavailable || completion.disabled || completableSelected.length === 0}
          onClick={() => { const targets = completableSelected; setSelected(new Set()); void completion.onComplete?.(targets); }}
          className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full border-2 border-emerald-400 bg-emerald-600/20 text-sm text-emerald-100 disabled:opacity-40">✓</button>}
        <ShelfSearch searchMode={searchMode} setSearchMode={setSearchMode} searchValue={searchValue} changeSearchValue={changeSearchValue} />
        <div className="ml-4 flex shrink-0 items-center gap-2.5 empty:hidden">
          {seibanDrawer && <PlanningBoardSeibanDrawerButton count={seibanDrawer.registeredCount} onClick={seibanDrawer.onOpenDrawer} disabled={seibanDrawer.disabled} className="h-[30px] pr-1" badgeClassName="leading-4" />}
          {resourceActionsRef && <div ref={resourceActionsRef} className="flex shrink-0 items-center gap-2.5 empty:hidden" />}
          {completion.beacons && <button type="button" disabled={completion.beacons.ids.size === 0} onClick={completion.beacons.dismissAll}
            className="h-[30px] shrink-0 whitespace-nowrap rounded-md border border-emerald-400 px-3 text-sm font-bold text-emerald-300 disabled:opacity-40">
            点滅 {completion.beacons.ids.size} ✕
          </button>}
        </div>
        <div className="flex h-[30px] shrink-0 items-center overflow-hidden rounded-md border border-slate-500">
          <span className="pl-[10px] text-sm font-bold text-slate-200">文字</span>
          <button type="button" aria-label="ガントの文字を小さく" disabled={fontIndex <= 0} onClick={() => changeFontStep(GANTT_FONT_STEPS[fontIndex - 1])}
            className="h-full w-[30px] text-[20px] font-extrabold text-slate-200 disabled:opacity-40">−</button>
          <button type="button" aria-label="ガントの文字を大きく" disabled={fontIndex >= GANTT_FONT_STEPS.length - 1} onClick={() => changeFontStep(GANTT_FONT_STEPS[fontIndex + 1])}
            className="h-full w-[30px] text-[20px] font-extrabold text-slate-200 disabled:opacity-40">＋</button>
        </div>
        <button type="button" aria-pressed={showResourceChips} onClick={() => setShowResourceChips(!showResourceChips)}
          className={clsx('h-[30px] shrink-0 rounded-md border px-3 text-sm font-bold',
            showResourceChips ? 'border-slate-200 bg-slate-200 text-slate-950' : 'border-slate-500 text-slate-200')}>チップ</button>
        <div className="ml-auto flex h-[30px] shrink-0 overflow-hidden rounded-lg border border-slate-600">
          {[false, true].map(rest => <button key={String(rest)} type="button" aria-pressed={remaining === rest} onClick={() => setRemaining(rest)}
            className={clsx('px-3 text-sm font-bold', remaining === rest ? 'bg-slate-200 text-slate-950' : 'text-slate-400')}>{rest ? '残り' : 'すべて'}</button>)}
        </div>
      </div>
      <div ref={shelfViewport} role="group" aria-label="製番の棚"
        style={{ '--shelf-extra-chip-height': `${extraChipHeight}px`, height: savedHeightPx ?? defaultShelfHeight } as CSSProperties} data-shelf-focus={focusedSeiban !== null ? '' : undefined}
        className="[&[data-shelf-focus]_[data-shelf-unfocused]]:opacity-[.35] flex min-h-0 gap-1 overflow-x-auto overflow-y-hidden p-1">
        {windowStart > 0 && <div aria-hidden="true" className="shrink-0" style={{ width: windowStart * SHELF_COLUMN_STRIDE - 4 }} />}
        {visibleColumns.slice(windowStart, shelfWindow.end).map(column => <ShelfColumn key={column.seiban}
          column={column} enteredOnly={enteredOnly} remaining={remaining} focused={focusedSeiban === column.seiban}
          highlightedItemId={highlightedSeiban === column.seiban ? highlightedItemId : null}
          selected={selectedBySeiban.get(column.seiban) ?? EMPTY_SELECTED}
          completionDisabled={completedId !== null && selectedBySeiban.get(column.seiban)?.has(completedId) === true && (completion.disabled || completion.pendingIds.has(completedId))} canPlace={lastSelectedSeiban === column.seiban ? canPlaceSelected : undefined} {...columnActions} />)}
        {shelfWindow.end < visibleColumns.length && <div aria-hidden="true" className="shrink-0" style={{ width: (visibleColumns.length - shelfWindow.end) * SHELF_COLUMN_STRIDE - 4 }} />}
      </div>
    </>}
  </div>;
}));
