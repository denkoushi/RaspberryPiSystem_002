import clsx from 'clsx';
import { Fragment, memo, useContext, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { MaterialArrivalBadge } from '../../../components/kiosk/MaterialArrivalBadge';
import { PlacementLocationBadge } from '../../../components/kiosk/PlacementLocationBadge';
import { KioskResourceProcessChips } from '../../../components/kiosk/resourceProgress/KioskResourceProcessChips';
import { LeaderBoardRankPickerDropdown } from '../leaderOrderBoard/LeaderBoardRankPickerDropdown';
import { normalizeMachineName } from '../productionSchedule/machineName';

import { planningBoardPartKey } from './gantt/planningBoardGanttLayout';
import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { isPlanningBoardWriteBlocked } from './offline/planningBoardWriteGate';
import { PlanningBoardCompletionButton } from './PlanningBoardCompletionButton';
import { formatPlanningBoardDate as formatDate } from './planningBoardDateLabel';
import { FIRST_GAPPED_RANK } from './planningBoardDisplayRanks';
import { formatPlanningBoardItemMinutes } from './planningBoardLoad';
import { PlanningBoardPiecePopover, PlanningBoardPiecesContext } from './PlanningBoardPiecePopover';
import { usePlanningBoardProcessChips } from './planningBoardProcessChips';
import {
  resolveGrindingPlanningBoardDueDate,
  resolveGrindingPlanningBoardResource
} from './sortGrindingPlanningBoardItems';
import { sharePlanningBoardItems } from './usePlanningBoardQueryData';
import { usePlanningBoardTableVirtualizer } from './usePlanningBoardTableVirtualizer';

import type { PlanningBoardAllocation } from './types';
import type { KioskResourceProgressProcessChip } from '../../../components/kiosk/resourceProgress/KioskResourceProcessChips';
import type { GrindingPlanningBoardItem, GrindingPlanningBoardSpecialDueKind } from '@raspi-system/shared-types';

const rankOptions = [null, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

export type PlanningBoardItemTableProps = {
  items: readonly GrindingPlanningBoardItem[];
  focusedSeiban?: string | null;
  allocation: PlanningBoardAllocation;
  selectedItemIds: ReadonlySet<string>;
  onToggleItem: (item: GrindingPlanningBoardItem, selected: boolean) => void;
  onCompleteToggle?: (item: GrindingPlanningBoardItem, intent: 'complete' | 'incomplete') => void;
  completionPendingItemIds?: ReadonlySet<string>;
  onResourceClick: (item: GrindingPlanningBoardItem) => void;
  onRankChange?: (item: GrindingPlanningBoardItem, rank: number | null) => void;
  onSpecialDueClick?: (item: GrindingPlanningBoardItem) => void;
  specialDueMode?: GrindingPlanningBoardSpecialDueKind | null;
  nowMs?: number;
  showRank?: boolean;
  showSeiban?: boolean;
  showColumnHeaders?: boolean;
  seibanRankByFseiban?: ReadonlyMap<string, number>;
  displayRanks?: ReadonlyMap<string, number>;
  disabled?: boolean;
  bulkDisabled?: boolean;
  rankDisabled?: boolean | ((item: GrindingPlanningBoardItem) => boolean);
  resourceDragDisabled?: boolean;
  onResourcePointerDown?: (
    event: React.PointerEvent<HTMLButtonElement>,
    item: GrindingPlanningBoardItem,
    currentResource: string | null
  ) => void;
  virtualize?: boolean;
  scanFocusKey?: number;
  draggedItemId?: string | null;
  tableLabel: string;
};

type PlanningBoardItemTableRowProps = {
  measureRow?: (element: HTMLTableRowElement | null) => void;
  item: GrindingPlanningBoardItem;
  processChips: readonly KioskResourceProgressProcessChip[] | undefined;
  allocation: PlanningBoardAllocation;
  selected: boolean;
  seibanFocus: 'match' | 'dim' | null;
  onToggleItem: (item: GrindingPlanningBoardItem, selected: boolean) => void;
  onCompleteToggle?: (item: GrindingPlanningBoardItem, intent: 'complete' | 'incomplete') => void;
  completionPending: boolean;
  pieceDisabled: boolean;
  onResourceClick: (item: GrindingPlanningBoardItem) => void;
  onRankChange?: (item: GrindingPlanningBoardItem, rank: number | null) => void;
  onSpecialDueClick?: (item: GrindingPlanningBoardItem) => void;
  specialDueEnabled: boolean;
  specialDueExpired: boolean;
  showRank: boolean;
  showSeiban: boolean;
  seibanRank?: number;
  displayRank?: number;
  disabled: boolean;
  rankDisabled: boolean;
  resourceDragDisabled: boolean;
  onResourcePointerDown?: (
    event: React.PointerEvent<HTMLButtonElement>,
    item: GrindingPlanningBoardItem,
    currentResource: string | null
  ) => void;
};

const PlanningBoardItemTableRow = memo(function PlanningBoardItemTableRow({
  measureRow,
  item,
  processChips,
  allocation,
  selected,
  seibanFocus,
  onToggleItem,
  onCompleteToggle,
  completionPending,
  pieceDisabled,
  onResourceClick,
  onRankChange,
  onSpecialDueClick,
  showRank,
  showSeiban,
  seibanRank,
  displayRank,
  disabled,
  rankDisabled,
  resourceDragDisabled,
  onResourcePointerDown,
  specialDueEnabled,
  specialDueExpired
}: PlanningBoardItemTableRowProps) {
  const { gate, frozen: offline } = usePlanningBoardOffline();
  const frozen = isPlanningBoardWriteBlocked(offline, gate);
  const chipNodes = useMemo(() => processChips ? <KioskResourceProcessChips processes={processChips} className="mt-0.5" /> : null, [processChips]);
  const currentResource = resolveGrindingPlanningBoardResource(item, allocation);
  const currentDue = resolveGrindingPlanningBoardDueDate(item, allocation);
  const barRank = allocation === 'alternate' ? item.alternateRank : item.originalRank;
  // These ranks may have gaps; until the display number is known, show none.
  const gappedRank = allocation === 'alternate' && barRank != null && barRank >= FIRST_GAPPED_RANK;
  const rank = gappedRank ? displayRank ?? null : barRank;
  const plannedQuantity = useMemo(() => <PlanningBoardPiecePopover item={item} disabled={pieceDisabled || allocation === 'original'} selected={selected} specialDueMode={specialDueEnabled ? 'today' : null} />,
    [item, pieceDisabled, allocation, selected, specialDueEnabled]);
  const requiredTime = item.requiredMinutesKnown && item.requiredMinutes != null
    ? formatPlanningBoardItemMinutes(item)
    : '時間未定';
  const machineName = normalizeMachineName(item.machineName);
  const pendingSpecialDue = (item as GrindingPlanningBoardItem & { pendingSpecialDue?: 'today' | 'overnight' | null }).pendingSpecialDue;
  const specialDue = pendingSpecialDue !== undefined ? (pendingSpecialDue == null ? null : { kind: pendingSpecialDue }) : item.specialDue;
  const specialDueLabel = specialDue?.kind === 'today' ? '今日中' : specialDue?.kind === 'overnight' ? '朝まで' : null;
  const resourceDragAllowed = !item.standardHoursMissing && Boolean(onResourcePointerDown) && !resourceDragDisabled && !disabled && allocation !== 'original' && !item.isCompleted;
  const rankPickerPanelId = useId();
  const rankPickerAnchorRef = useRef<HTMLButtonElement | null>(null);
  const rankPickerPanelRef = useRef<HTMLDivElement | null>(null);
  const [rankPickerOpen, setRankPickerOpen] = useState(false);
  const rankChoices = rank != null && !rankOptions.some((option) => option === rank)
    ? [rank, ...rankOptions]
    : rankOptions;

  return (
    <tr
      ref={measureRow}
      key={item.itemId}
      data-testid={`planning-board-item-${item.itemId}`}
      data-planning-board-item-id={item.itemId}
      data-seiban-focused={seibanFocus === 'match'}
      className={clsx(
        'border-b border-slate-800/80',
        specialDue && 'outline outline-1 -outline-offset-1',
        item.quantityWarning && '!outline !outline-2 !-outline-offset-2 !outline-red-500',
        specialDue && (pendingSpecialDue === undefined && specialDueExpired ? 'outline-rose-400' : 'outline-amber-300'),
        specialDueEnabled && !item.standardHoursMissing && !item.isCompleted && 'cursor-pointer',
        seibanFocus === 'match' && 'ring-2 ring-inset ring-white',
        seibanFocus === 'dim' ? 'opacity-25' : item.isCompleted && 'opacity-55'
      )}
      onClickCapture={(event) => {
        if (rankPickerPanelRef.current?.contains(event.target as Node) &&
          rankPickerAnchorRef.current?.closest('[data-planning-board-pieces-writing="true"]')) {
          event.preventDefault(); event.stopPropagation();
        }
      }}
      onClick={specialDueEnabled && !item.standardHoursMissing && !item.isCompleted ? (event) => {
        if (event.currentTarget.closest('[data-planning-board-pieces-writing="true"]')) return;
        onSpecialDueClick?.(item);
      } : undefined}
    >
      <td className="px-1 align-middle">
        <label className="grid min-h-11 w-full place-items-center" onClick={(event) => event.stopPropagation()}>
          <input
            type="checkbox"
            className="h-3.5 w-3.5 accent-emerald-400"
            checked={selected}
            disabled={item.standardHoursMissing || disabled || item.isCompleted}
            aria-label={`${item.fhinmei ?? item.fhincd}を選択`}
            onChange={(event) => onToggleItem(item, event.target.checked)}
          />
        </label>
      </td>
      <td className="min-w-0 px-1 py-1 align-middle">
        {showSeiban ? (
          <div className="min-w-0 text-white" title={pendingSpecialDue === undefined && item.specialDue ? `${specialDueLabel}（${new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(item.specialDue.expiresAt))}まで）` : undefined}>
            <div className="min-w-0 leading-tight">
              <span className="break-words font-mono text-[10px] font-semibold [overflow-wrap:anywhere]">{item.fhincd || item.productNo}</span>
              <span className="ml-1 break-words font-semibold [overflow-wrap:anywhere]">{item.fhinmei || '部品名未登録'}</span>
              <span className="ml-1 whitespace-nowrap text-[10px] text-white">{plannedQuantity} · {requiredTime}</span>
            </div>
            <div className="mt-0.5 flex min-w-0 items-center gap-1">
              <span className="min-w-0 break-words font-mono text-[10px] text-white [overflow-wrap:anywhere]">
                {item.fseiban} · {machineName || '機種名未登録'}
              </span>
              {item.placement ? <PlacementLocationBadge placement={item.placement} /> : <MaterialArrivalBadge status={item.materialArrivalStatus} basis={item.materialArrivalBasis} />}
            </div>
            {chipNodes}
          </div>
        ) : (
          <>
            <span className="block break-words font-semibold leading-tight text-slate-100 [overflow-wrap:anywhere]">
              {item.fhinmei || '部品名未登録'}
            </span>
            <span className="mt-0.5 block break-words font-mono text-[10px] text-slate-400 [overflow-wrap:anywhere]">{item.fhincd || item.productNo}</span>
            {showRank ? (
              <>
                <span className="mt-0.5 block break-words text-[10px] leading-tight text-slate-400 [overflow-wrap:anywhere]">
                  {plannedQuantity} · {requiredTime}
                </span>
                {item.placement ? <PlacementLocationBadge placement={item.placement} className="mt-0.5" /> : <MaterialArrivalBadge status={item.materialArrivalStatus} basis={item.materialArrivalBasis} className="mt-0.5" />}
              </>
            ) : null}
            {chipNodes}
          </>
        )}
      </td>
      <td className="px-1 align-middle">
        <div className={clsx('min-w-0', showSeiban ? 'flex flex-col items-start gap-0.5' : 'flex items-center gap-0.5')}>
          <div className="flex min-w-0 items-center gap-0.5">
            {seibanRank != null ? (
              <span
                className={clsx(
                  'min-w-[2ch] shrink-0 text-right font-mono tabular-nums leading-none text-white',
                  showSeiban ? 'text-[15px]' : 'text-[10px]'
                )}
              >
                {seibanRank}
              </span>
            ) : null}
            <button
              type="button"
              className={clsx(
                'inline-flex max-w-full items-center justify-center rounded-md border px-1 font-mono font-bold',
                showSeiban ? 'h-6 min-h-6 min-w-9 text-[15px]' : 'min-h-11 min-w-11',
                'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-300',
                showSeiban
                  ? allocation === 'alternate' &&
                    item.effectiveResourceCd != null &&
                    item.effectiveResourceCd !== item.originalResourceCd
                    ? 'border-amber-300/60 bg-amber-950/50 text-[15px] text-white'
                    : 'border-slate-700 bg-slate-900 text-[15px] text-white hover:border-indigo-300'
                  : allocation === 'alternate' &&
                    item.effectiveResourceCd != null &&
                    item.effectiveResourceCd !== item.originalResourceCd
                    ? 'border-amber-300/60 bg-amber-950/50 text-[10px] text-amber-200'
                    : 'border-slate-700 bg-slate-900 text-[10px] text-indigo-300 hover:border-indigo-300',
                (allocation === 'original' || item.isCompleted) && 'cursor-not-allowed opacity-60 hover:border-slate-700',
                resourceDragAllowed && 'touch-none cursor-grab active:cursor-grabbing'
              )}
              data-planning-board-resource
              data-planning-board-piece-write="resource"
              aria-label={`資源CD ${currentResource ?? '未設定'}を変更`}
              disabled={item.standardHoursMissing || disabled || allocation === 'original' || item.isCompleted}
              onPointerDown={resourceDragAllowed ? (event) => onResourcePointerDown?.(event, item, currentResource) : undefined}
              onClick={(event) => {
                event.stopPropagation();
                onResourceClick(item);
              }}
            >
              {currentResource ?? '—'}
            </button>
          </div>
          {showSeiban ? (
            <div className="mt-0.5 flex min-w-0 items-center gap-1 text-[9px] leading-none">
              <span className="whitespace-nowrap text-slate-300">{formatDate(currentDue)}</span>
              {specialDueLabel ? (
                <span className={clsx('whitespace-nowrap rounded px-1 py-0.5 font-semibold', specialDueExpired ? 'bg-rose-950 text-rose-300 ring-1 ring-rose-400/60' : 'bg-amber-400/25 text-amber-200')}>
                  {specialDueLabel}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      </td>
      <td className="px-1 py-1 align-middle">
        <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
          {!showSeiban ? (
            <span className="whitespace-nowrap text-[10px] text-slate-300">{formatDate(currentDue)}</span>
          ) : null}
          {!showRank && !showSeiban ? (
            <>
              <span className="whitespace-nowrap text-[10px] text-slate-200">{plannedQuantity}</span>
              <span className="whitespace-nowrap text-[10px] text-slate-400">
                {requiredTime}
              </span>
              {item.materialArrivalStatus || item.placement ? (
                <span className="basis-full">
                  {item.placement ? <PlacementLocationBadge placement={item.placement} /> : <MaterialArrivalBadge status={item.materialArrivalStatus} basis={item.materialArrivalBasis} />}
                </span>
              ) : null}
            </>
          ) : null}
          {showRank ? (
            showSeiban ? (
              <>
                <button
                  data-planning-board-piece-write="rank"
                  ref={rankPickerAnchorRef}
                  type="button"
                  disabled={item.standardHoursMissing || rankDisabled || allocation === 'original' || item.isCompleted || !onRankChange}
                  aria-disabled={frozen || undefined} aria-label={`${item.fhinmei ?? item.fhincd}の個別指定`}
                  aria-haspopup="dialog"
                  aria-expanded={rankPickerOpen}
                  aria-controls={rankPickerOpen ? rankPickerPanelId : undefined}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded border border-white/25 bg-slate-900/90 px-0 tabular-nums text-[11px] text-white disabled:cursor-not-allowed disabled:opacity-55"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (!rankDisabled && allocation !== 'original' && !item.isCompleted && onRankChange) {
                      if (!gate.attemptLocal()) return;
                      setRankPickerOpen((open) => !open);
                    }
                  }}
                >
                  {gappedRank ? (rank ?? '') : rank ?? '-'}
                </button>
                {rankPickerOpen ? <LeaderBoardRankPickerDropdown
                  isOpen={rankPickerOpen && !rankDisabled && allocation !== 'original' && !item.isCompleted && Boolean(onRankChange)}
                  anchorRef={rankPickerAnchorRef}
                  panelRef={rankPickerPanelRef}
                  panelId={rankPickerPanelId}
                  choices={rankChoices.map((option) => ({ value: option, label: option == null ? '-' : String(option) }))}
                  selectedValue={rank}
                  onSelectValue={(value) => {
                    if (rankPickerAnchorRef.current?.closest('[data-planning-board-pieces-writing="true"]')) return;
                    if (value == null || value !== rank) onRankChange?.(item, value);
                    setRankPickerOpen(false);
                  }}
                  onRequestClose={() => setRankPickerOpen(false)}
                /> : null}
              </>
            ) : (
              <select
                data-planning-board-piece-write="rank"
                value={rank == null ? '' : String(rank)}
                disabled={item.standardHoursMissing || rankDisabled || allocation === 'original' || item.isCompleted || !onRankChange}
                aria-disabled={frozen || undefined} aria-label={`${item.fhinmei ?? item.fhincd}の個別指定`}
                className="min-h-11 w-11 rounded-md border border-slate-700 bg-slate-950 px-0.5 text-center text-[10px] text-slate-200 disabled:cursor-not-allowed disabled:opacity-55"
                onClick={(event) => event.stopPropagation()}
                onChange={(event) => onRankChange?.(item, event.target.value ? Number(event.target.value) : null)}
              >
                {rankChoices.map((option) => (
                  <option key={option ?? 'none'} value={option ?? ''}>
                    {option ?? (gappedRank && rank == null ? '' : '－')}
                  </option>
                ))}
              </select>
            )
          ) : null}
        </div>
      </td>
      {onCompleteToggle && <td className="px-1 align-middle">
        <PlanningBoardCompletionButton item={item} onToggle={onCompleteToggle}
          disabled={item.standardHoursMissing || disabled || completionPending} />
      </td>}
    </tr>
  );
});

function areSelectionStatesEqual(
  items: readonly GrindingPlanningBoardItem[],
  previous: ReadonlySet<string>,
  next: ReadonlySet<string>
): boolean {
  if (previous === next) return true;
  return items.every((item) => previous.has(item.itemId) === next.has(item.itemId));
}

function areDisplayRanksEqual(
  items: readonly GrindingPlanningBoardItem[],
  previous: ReadonlyMap<string, number> | undefined,
  next: ReadonlyMap<string, number> | undefined
): boolean {
  if (previous === next) return true;
  return items.every((item) => previous?.get(item.itemId) === next?.get(item.itemId));
}

function areTablePropsEqual(previous: PlanningBoardItemTableProps, next: PlanningBoardItemTableProps): boolean {
  return previous.items === next.items &&
    previous.focusedSeiban === next.focusedSeiban &&
    previous.allocation === next.allocation &&
    previous.onToggleItem === next.onToggleItem &&
    previous.onCompleteToggle === next.onCompleteToggle &&
    previous.completionPendingItemIds === next.completionPendingItemIds &&
    previous.onResourceClick === next.onResourceClick &&
    previous.onRankChange === next.onRankChange &&
    previous.onSpecialDueClick === next.onSpecialDueClick &&
    Boolean(previous.specialDueMode) === Boolean(next.specialDueMode) &&
    previous.nowMs === next.nowMs &&
    previous.showRank === next.showRank &&
    previous.showSeiban === next.showSeiban &&
    previous.showColumnHeaders === next.showColumnHeaders &&
    previous.seibanRankByFseiban === next.seibanRankByFseiban &&
    previous.disabled === next.disabled &&
    previous.bulkDisabled === next.bulkDisabled &&
    previous.rankDisabled === next.rankDisabled &&
    previous.resourceDragDisabled === next.resourceDragDisabled &&
    previous.onResourcePointerDown === next.onResourcePointerDown &&
    previous.virtualize === next.virtualize &&
    previous.scanFocusKey === next.scanFocusKey &&
    previous.draggedItemId === next.draggedItemId &&
    previous.tableLabel === next.tableLabel &&
    areSelectionStatesEqual(previous.items, previous.selectedItemIds, next.selectedItemIds) &&
    areDisplayRanksEqual(previous.items, previous.displayRanks, next.displayRanks);
}

export const PlanningBoardItemTable = memo(function PlanningBoardItemTable({
  items,
  focusedSeiban = null,
  allocation,
  selectedItemIds,
  onToggleItem,
  onCompleteToggle,
  completionPendingItemIds,
  onResourceClick,
  onRankChange,
  onSpecialDueClick,
  specialDueMode = null,
  nowMs,
  showRank = false,
  showSeiban = false,
  showColumnHeaders = true,
  seibanRankByFseiban,
  displayRanks,
  disabled = false,
  bulkDisabled = false,
  rankDisabled = false,
  resourceDragDisabled = false,
  onResourcePointerDown,
  virtualize = false, scanFocusKey = 0, draggedItemId,
  tableLabel
}: PlanningBoardItemTableProps) {
  const pieceActions = useContext(PlanningBoardPiecesContext);
  const chipsByPart = usePlanningBoardProcessChips();
  // Match by ID: splitting inserts/removes rows, so array-index sharing is insufficient.
  const previousItems = useRef<readonly GrindingPlanningBoardItem[] | undefined>(undefined);
  const sharedItems = useMemo(() => sharePlanningBoardItems(previousItems.current, items), [items]);
  const rowItems = useMemo(() => new Map(sharedItems.map((item) => [item.itemId, item])), [sharedItems]);
  const rootRef = useRef<HTMLDivElement>(null);
  const { rows, bottomPadding, measureRow } = usePlanningBoardTableVirtualizer(
    rootRef, items, virtualize, focusedSeiban, scanFocusKey, draggedItemId
  );
  const columnCount = onCompleteToggle ? 5 : 4;
  const callbacks = { onToggleItem, onCompleteToggle, onResourceClick, onRankChange, onSpecialDueClick, onResourcePointerDown };
  const latest = useRef({ callbacks, rowItems });
  useLayoutEffect(() => { latest.current = { callbacks, rowItems }; previousItems.current = sharedItems; });
  // Like the Gantt rows, stable handlers always resolve the latest acknowledged item.
  const rowActions = useMemo(() => {
    const current = (item: GrindingPlanningBoardItem) => latest.current.rowItems.get(item.itemId) ?? item;
    // Read the current outer attribute through a ref without rerendering rows.
    // This also guards rank choices rendered in a portal.
    const writable = () => !rootRef.current?.closest('[data-planning-board-pieces-writing="true"]');
    return {
      onToggleItem: (item: GrindingPlanningBoardItem, selected: boolean) => latest.current.callbacks.onToggleItem(current(item), selected),
      onCompleteToggle: (item: GrindingPlanningBoardItem, intent: 'complete' | 'incomplete') => writable() && latest.current.callbacks.onCompleteToggle?.(current(item), intent),
      onResourceClick: (item: GrindingPlanningBoardItem) => writable() && latest.current.callbacks.onResourceClick(current(item)),
      onRankChange: (item: GrindingPlanningBoardItem, rank: number | null) => writable() && latest.current.callbacks.onRankChange?.(current(item), rank),
      onSpecialDueClick: (item: GrindingPlanningBoardItem) => latest.current.callbacks.onSpecialDueClick?.(current(item)),
      onResourcePointerDown: (event: React.PointerEvent<HTMLButtonElement>, item: GrindingPlanningBoardItem, resource: string | null) => writable() && latest.current.callbacks.onResourcePointerDown?.(event, current(item), resource)
    };
  }, []);
  const defaultNowMsRef = useRef(Date.now());
  const resolvedNowMs = nowMs ?? defaultNowMsRef.current;
  return (
    <div ref={rootRef} className="min-w-0 overflow-hidden">
      <table className="w-full table-fixed border-collapse text-left text-[11px] text-slate-300">
        <caption className="sr-only">{tableLabel}</caption>
        <colgroup>
          <col className="w-7" />
          <col />
          <col className={seibanRankByFseiban ? 'w-[4rem]' : 'w-[3.25rem]'} />
          <col className={showRank ? (showSeiban ? 'w-[3.5rem]' : 'w-[6.5rem]') : 'w-12 xl:w-[6.5rem]'} />
          {onCompleteToggle && <col className="w-9" />}
        </colgroup>
        {showColumnHeaders ? (
          <thead>
            <tr className="h-8 border-b border-slate-800 text-[10px] font-medium tracking-wide text-slate-500">
              <th scope="col" className="px-0.5">選択</th>
              <th scope="col" className="px-1">部品名 / 図番</th>
              <th scope="col" className="px-1">資源</th>
              <th scope="col" className="px-1">日付 / 指示</th>
              {onCompleteToggle && <th scope="col" className="px-1">完了</th>}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {rows.map(({ index, paddingBefore }) => {
            const item = items[index];
            const selected = selectedItemIds.has(item.itemId);
            const itemRankDisabled = typeof rankDisabled === 'function' ? rankDisabled(item) : rankDisabled;
            return (
              <Fragment key={item.itemId}>
                {paddingBefore > 0 && <tr aria-hidden="true"><td colSpan={columnCount} style={{ height: paddingBefore, padding: 0, border: 0 }} /></tr>}
                <PlanningBoardItemTableRow
                  measureRow={measureRow}
                  seibanFocus={focusedSeiban === null ? null : focusedSeiban === item.fseiban ? 'match' : 'dim'}
                  item={rowItems.get(item.itemId)!}
                  processChips={chipsByPart.get(planningBoardPartKey(item))}
                  allocation={allocation}
                  selected={selected}
                  onToggleItem={rowActions.onToggleItem}
                  onCompleteToggle={onCompleteToggle ? rowActions.onCompleteToggle : undefined}
                  completionPending={Boolean(completionPendingItemIds?.has(item.itemId) || (item.kind === 'piece' &&
                    (bulkDisabled || (item.parentItemId && pieceActions?.completionPendingParentIds?.has(item.parentItemId)))))}
                  pieceDisabled={Boolean(pieceActions?.enabled && (item.kind === 'piece' || pieceActions.createEnabled) &&
                    (disabled || (item.kind === 'piece' && (bulkDisabled || itemRankDisabled)) || completionPendingItemIds?.has(item.itemId) ||
                      (item.parentItemId != null && pieceActions.completionPendingParentIds?.has(item.parentItemId))))}
                  onResourceClick={rowActions.onResourceClick}
                  onRankChange={onRankChange ? rowActions.onRankChange : undefined}
                  onSpecialDueClick={onSpecialDueClick ? rowActions.onSpecialDueClick : undefined}
                  specialDueEnabled={Boolean(specialDueMode) && !disabled}
                  specialDueExpired={item.specialDue != null && new Date(item.specialDue.expiresAt).getTime() <= resolvedNowMs}
                  showRank={showRank}
                  showSeiban={showSeiban}
                  seibanRank={seibanRankByFseiban?.get(item.fseiban)}
                  displayRank={displayRanks?.get(item.itemId)}
                  disabled={disabled}
                  rankDisabled={itemRankDisabled}
                  resourceDragDisabled={resourceDragDisabled || Boolean(completionPendingItemIds?.has(item.itemId))}
                  onResourcePointerDown={onResourcePointerDown ? rowActions.onResourcePointerDown : undefined}
                />
              </Fragment>
            );
          })}
          {bottomPadding > 0 && <tr aria-hidden="true"><td colSpan={columnCount} style={{ height: bottomPadding, padding: 0, border: 0 }} /></tr>}
        </tbody>
      </table>
    </div>
  );
}, areTablePropsEqual);
