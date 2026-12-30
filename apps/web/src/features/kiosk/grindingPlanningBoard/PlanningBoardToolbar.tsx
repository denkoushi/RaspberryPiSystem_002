import clsx from 'clsx';
import { useEffect, useLayoutEffect, useRef, useState, useTransition } from 'react';
import { createPortal } from 'react-dom';

import { KioskPlantToggleButton } from '../plant/KioskPlantToggleButton';

import { PlanningBoardPinIcon } from './gantt/PlanningBoardPinIcon';
import { PlanningBoardSeibanDrawerButton } from './gantt/planningBoardSeibanDrawer';
import { LockedButtonMark } from './gantt/PlanningBoardWaiting';
import { GANTT_SCALES, ganttScaleLabel } from './gantt/usePersistedPlanningBoardGanttScale';
import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { isPlanningBoardWriteBlocked } from './offline/planningBoardWriteGate';
import { pageZoom } from './pageZoom';
import { PlanningBoardDropdown } from './PlanningBoardDropdown';
import { PlanningBoardOrderScan } from './PlanningBoardOrderScan';
import { PlanningBoardPairsDialog } from './PlanningBoardPairsDialog';
import { PlanningBoardSingleResourcePicker } from './PlanningBoardSingleResourcePicker';
import { ganttShowsMachines, planningBoardPair } from './planningBoardTwoMachine';
import { usePersistedPlanningBoardDayGoal } from './usePersistedPlanningBoardDayGoal';
import { usePersistedPlanningBoardFillHeight } from './usePersistedPlanningBoardFillHeight';
import { usePersistedPlanningBoardPieceLinks } from './usePersistedPlanningBoardPieceLinks';
import { SCHEDULE_SOURCE_OPTIONS } from './usePlanningBoardScheduleSource';
import { usePlanningBoardToolbarWheel } from './usePlanningBoardToolbarWheel';

import type { PlanningBoardOrderMetrics } from './gantt/planningBoardAutoOrder';
import type { UnitOrderMethod } from './gantt/planningBoardUnitOrder';
import type { PlanningBoardGanttMode } from './gantt/usePersistedPlanningBoardGanttMode';
import type { PlanningBoardGanttScale } from './gantt/usePersistedPlanningBoardGanttScale';
import type { PlanningBoardAllocation, PlanningBoardStatus } from './types';
import type { PlanningBoardPlant } from '../../../api/domains/production-schedule/grinding-planning-board';
import type {
  GrindingPlanningBoardCategory,
  GrindingPlanningBoardScheduleSource,
  GrindingPlanningBoardSpecialDueKind,
  GrindingPlanningBoardView
} from '@raspi-system/shared-types';
import type { ReactNode } from 'react';



type SegmentTone = 'filter' | 'gantt' | 'scale';

type SegmentButtonProps = {
  pressed: boolean;
  children: ReactNode;
  onClick: () => void;
  ariaLabel?: string;
  disabled?: boolean;
  tone?: SegmentTone;
};

// Solid emerald is reserved for the bulk action; a selected filter is white and the Gantt cluster is sky.
const SEGMENT_TONE_CLASS: Record<SegmentTone, { on: string; off: string }> = {
  filter: { on: 'bg-slate-100 font-bold text-slate-950', off: 'text-slate-400 hover:bg-slate-800 hover:text-slate-200' },
  gantt: { on: 'bg-sky-400 font-bold text-slate-950', off: 'font-bold text-sky-400 hover:bg-sky-400/15' },
  scale: { on: 'text-white ring-2 ring-inset ring-sky-400', off: 'text-sky-300 hover:bg-sky-400/15' }
};

function SegmentButton({ pressed, children, onClick, ariaLabel, disabled = false, tone = 'filter' }: SegmentButtonProps) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onClick}
      className={clsx(
        'min-h-11 shrink-0 rounded-md px-2 text-[13px] font-semibold tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-55',
        'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-300',
        tone === 'scale' && 'min-w-11',
        pressed ? SEGMENT_TONE_CLASS[tone].on : SEGMENT_TONE_CLASS[tone].off
      )}
    >
      {children}
    </button>
  );
}

const SEGMENT_TRACK_CLASS = 'flex shrink-0 items-center gap-0.5 rounded-[9px] border p-0.5';

function SegmentGroup({ ariaLabel, children }: { ariaLabel: string; children: ReactNode }) {
  return (
    <div className={clsx(SEGMENT_TRACK_CLASS, 'border-slate-700 bg-slate-900')} role="group" aria-label={ariaLabel}>
      {children}
    </div>
  );
}

export type PlanningBoardToolbarProps = {
  onOrderScan?: (productNo: string) => string | null;
  focusedSeiban?: string | null;
  onClearSeibanFocus?: () => void;
  largeScreen?: boolean;
  onToggleLargeScreen?: () => void;
  arrivalFilterEnabled?: boolean;
  onToggleArrivalFilter?: () => void;
  scawEnabled?: boolean;
  onToggleScawMode?: () => void;
  singleResourceCd?: string | null;
  singleResourceLanes?: readonly string[];
  singleResourceNameMap?: Record<string, string[]>;
  singleResourcePickerAnchor?: HTMLElement | null;
  onOpenSingleResourcePicker?: (anchor: HTMLElement) => void;
  onCloseSingleResourcePicker?: () => void;
  onSingleResourceChange?: (resource: string | null) => void;
  onTestBarAdd?: (() => void) & { pressed?: boolean };
  testBarDisabled?: boolean;
  ganttEnabled?: boolean;
  onToggleGantt?: () => void;
  colorBySeiban?: boolean;
  onToggleColorBySeiban?: () => void;
  ganttScale?: PlanningBoardGanttScale;
  onGanttScaleChange?: (scale: PlanningBoardGanttScale) => void;
  ganttMode?: PlanningBoardGanttMode;
  onGanttModeChange?: (mode: PlanningBoardGanttMode) => void;
  lateCount?: number;
  onNextLate?: () => void;
  onProposeOrder?: () => void;
  onSortDue?: () => void;
  pinMode?: boolean;
  onTogglePinMode?: () => void;
  onChangeOrderMethod?: (method: UnitOrderMethod) => void;
  orderPreview?: { method?: UnitOrderMethod; before: PlanningBoardOrderMetrics; after: PlanningBoardOrderMetrics } | null;
  previewPending?: boolean;
  onApplyOrder?: () => void;
  onCancelOrder?: () => void;
  onUndoOrder?: () => void;
  orderDisabled?: boolean;
  orderSaving?: boolean;
  canUndoOrder?: boolean;
  overlapCount?: number;
  onNextOverlap?: () => void;
  localBase?: import('./offline/planningBoardOutbox').Confirmed;
  plant?: PlanningBoardPlant;
  onPlantChange?: (plant: PlanningBoardPlant) => void;
  scheduleSource?: GrindingPlanningBoardScheduleSource;
  onScheduleSourceChange?: (source: GrindingPlanningBoardScheduleSource) => void;
  category: GrindingPlanningBoardCategory;
  view: GrindingPlanningBoardView;
  status: PlanningBoardStatus;
  allocation: PlanningBoardAllocation;
  selectedCount: number;
  bulkDisabled?: boolean;
  scopeDisabled?: boolean;
  registeredCount: number;
  feedback?: ReactNode;
  /** A routine notice goes away together with the hidden toolbar; failures stay over the Gantt. */
  noticeRoutine?: boolean;
  notice?: ReactNode;
  onOpenDrawer: () => void;
  onCategoryChange: (category: GrindingPlanningBoardCategory) => void;
  onViewChange: (view: GrindingPlanningBoardView) => void;
  onStatusChange: (status: PlanningBoardStatus) => void;
  onAllocationChange: (allocation: PlanningBoardAllocation) => void;
  onOpenDueEditor: () => void;
  specialDueMode?: GrindingPlanningBoardSpecialDueKind | null;
  onSpecialDueModeChange?: (mode: GrindingPlanningBoardSpecialDueKind | null) => void;
  specialDueDisabled?: boolean;
  specialDueCounts?: Record<GrindingPlanningBoardSpecialDueKind, number>;
};

const formatWait = (minutes: number) => `${Math.floor(minutes / 60)}時間${String(minutes % 60).padStart(2, '0')}分`;

export function PlanningBoardToolbar({ localBase,
  plant = 'mishima', onPlantChange, scheduleSource = 'both', onScheduleSourceChange,
  onOrderScan, focusedSeiban = null, onClearSeibanFocus,
  largeScreen = false, onToggleLargeScreen,
  scawEnabled = false, onToggleScawMode,
  arrivalFilterEnabled = true, onToggleArrivalFilter,
  singleResourceCd = null, singleResourceLanes = [], singleResourceNameMap = {}, singleResourcePickerAnchor = null,
  onOpenSingleResourcePicker, onCloseSingleResourcePicker, onSingleResourceChange,
  onTestBarAdd, testBarDisabled = false,
  ganttEnabled = false,
  onToggleGantt,
  colorBySeiban = false, onToggleColorBySeiban,
  ganttScale = 14,
  onGanttScaleChange,
  ganttMode = 'forward', onGanttModeChange, lateCount = 0, onNextLate,
  pinMode = false, onTogglePinMode, orderPreview, onChangeOrderMethod, previewPending = false, onApplyOrder, onCancelOrder,
  onProposeOrder, onSortDue, onUndoOrder, orderDisabled = false, orderSaving = false, canUndoOrder = false,
  overlapCount = 0,
  onNextOverlap,
  category,
  view,
  status,
  allocation,
  selectedCount,
  bulkDisabled = false,
  scopeDisabled = false,
  registeredCount,
  feedback,
  noticeRoutine = false,
  notice,
  onOpenDrawer,
  onCategoryChange,
  onViewChange,
  onStatusChange,
  onAllocationChange,
  onOpenDueEditor,
  specialDueMode = null,
  onSpecialDueModeChange,
  specialDueDisabled = false,
  specialDueCounts = { overnight: 0, today: 0 }
}: PlanningBoardToolbarProps) {
  useEffect(() => {
    if (orderPreview && singleResourcePickerAnchor) onCloseSingleResourcePicker?.();
  }, [orderPreview, singleResourcePickerAnchor, onCloseSingleResourcePicker]);
  const [viewPending, startViewTransition] = useTransition();
  const [requestedView, setRequestedView] = useState(view);
  const [modePending, startModeTransition] = useTransition();
  const [requestedMode, setRequestedMode] = useState(ganttMode);
  const changeView = (next: GrindingPlanningBoardView) => {
    setRequestedView(next);
    startViewTransition(() => onViewChange(next));
  };
  const changeMode = (next: PlanningBoardGanttMode) => {
    setRequestedMode(next);
    startModeTransition(() => onGanttModeChange?.(next));
  };
  const { gate, frozen: offline } = usePlanningBoardOffline();
  const frozen = isPlanningBoardWriteBlocked(offline, gate);
  const [pairsOpen, setPairsOpen] = useState(false);
  const pairsButton = category === 'grinding' && <button type="button" aria-haspopup="dialog" disabled={frozen || Boolean(orderPreview)}
    onClick={() => setPairsOpen(true)}
    className="grid h-[46px] w-[46px] shrink-0 place-items-center rounded-md border border-slate-600 text-[13px] font-bold text-sky-300 disabled:opacity-40">組</button>;
  const { pieceLinks, changePieceLinks } = usePersistedPlanningBoardPieceLinks();
  const [dayGoal, changeDayGoal] = usePersistedPlanningBoardDayGoal();
  const fill = usePersistedPlanningBoardFillHeight(category === 'grinding');
  const showFillHeight = fill.available && ganttEnabled && ganttMode === 'forward' && ganttShowsMachines(view, singleResourceCd);
  const [scaleOpen, setScaleOpen] = useState(false);
  const [scalePosition, setScalePosition] = useState({ left: 8, top: 8 });
  const scaleButton = useRef<HTMLButtonElement>(null);
  const scalePanel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (singleResourcePickerAnchor) setScaleOpen(false); }, [singleResourcePickerAnchor]);
  const hiddenScale = ganttScale > 2;
  useEffect(() => { if (!ganttEnabled) setScaleOpen(false); }, [ganttEnabled]);
  // Follow the queue popover pattern; a portal avoids the toolbar's scroll clipping.
  useEffect(() => {
    if (!scaleOpen) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !scalePanel.current?.contains(event.target) && !scaleButton.current?.contains(event.target)) setScaleOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('[role="dialog"]')) { event.preventDefault(); setScaleOpen(false); scaleButton.current?.focus(); }
    };
    const close = () => setScaleOpen(false);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [scaleOpen]);
  useLayoutEffect(() => {
    if (!scaleOpen || !scaleButton.current || !scalePanel.current) return;
    const anchor = scaleButton.current.getBoundingClientRect();
    const panel = scalePanel.current.getBoundingClientRect();
    const zoom = pageZoom();
    setScalePosition({ left: Math.max(8, Math.min(anchor.left / zoom, (window.innerWidth - panel.width) / zoom - 8)),
      top: Math.max(8, Math.min(anchor.bottom / zoom + 4, (window.innerHeight - panel.height) / zoom - 8)) });
    (scalePanel.current.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ?? scalePanel.current.querySelector<HTMLButtonElement>('button'))?.focus();
  }, [scaleOpen]);
  const toolbar = useRef<HTMLDivElement>(null);
  usePlanningBoardToolbarWheel(toolbar);
  return (
    <div className="relative">
    <div ref={toolbar} data-planning-board-toolbar className="[&_button[aria-disabled=true]]:opacity-55 flex group-data-[top-hidden]/board:hidden h-[66px] min-w-0 flex-nowrap items-center gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden rounded-lg border border-slate-800 bg-slate-925 px-2 py-1.5">
      <PlanningBoardSeibanDrawerButton count={registeredCount} onClick={onOpenDrawer} disabled={Boolean(orderPreview)} className="min-h-11 pr-2" />
      <KioskPlantToggleButton plant={plant} disabled={scopeDisabled} onPlantChange={onPlantChange} />
      <PlanningBoardDropdown ariaLabel="区分" value={scheduleSource}
        closedLabel={scheduleSource === 'both' ? '一般・D社' : scheduleSource === 'general' ? '一般' : 'D社'}
        options={SCHEDULE_SOURCE_OPTIONS}
        disabled={scopeDisabled} onChange={(value) => onScheduleSourceChange?.(value)} />
      <PlanningBoardDropdown ariaLabel="工程" value={category}
        closedLabel={category === 'all' ? '切削・研削' : category === 'cutting' ? '切削' : '研削'}
        options={[{ value: 'cutting', label: '切削' }, { value: 'grinding', label: '研削' }, { value: 'all', label: '両方' }]}
        disabled={scopeDisabled} onChange={onCategoryChange} />
      <button type="button" aria-label="前工程が済んだものだけ表示" aria-pressed={arrivalFilterEnabled}
        onClick={onToggleArrivalFilter} disabled={Boolean(orderPreview)}
        className={clsx('grid h-[46px] w-[46px] shrink-0 place-items-center rounded-md border text-base font-bold', arrivalFilterEnabled ? 'border-sky-300 bg-sky-400 text-slate-950' : 'border-slate-600 text-sky-300')}>着</button>
      <SegmentGroup ariaLabel="表示単位">
        <SegmentButton disabled={Boolean(orderPreview)} pressed={(viewPending ? requestedView : view) === 'seiban'} onClick={() => changeView('seiban')}>
          製番
        </SegmentButton>
        <SegmentButton disabled={Boolean(orderPreview)} pressed={(viewPending ? requestedView : view) === 'resource'} onClick={() => changeView('resource')}>
          資源CD
        </SegmentButton>
      </SegmentGroup>
      {onToggleGantt && <div className={clsx(SEGMENT_TRACK_CLASS, 'border-sky-400/55 bg-sky-400/10')}>
        <SegmentButton tone="gantt" disabled={Boolean(orderPreview)} pressed={ganttEnabled} onClick={onToggleGantt}>
          ガント
        </SegmentButton>
        {ganttEnabled && <>
          <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label={orderPreview?.method ? 'ガントの方向' : '並べ方'}>
            <span className="px-1 text-[10px] text-slate-400">並べ方</span>
            <SegmentButton tone="gantt" disabled={Boolean(orderPreview)} pressed={(modePending ? requestedMode : ganttMode) === 'forward'} onClick={() => changeMode('forward')}>今日から</SegmentButton>
            <SegmentButton tone="gantt" disabled={Boolean(orderPreview)} pressed={(modePending ? requestedMode : ganttMode) === 'backward'} onClick={() => changeMode('backward')}>納期から</SegmentButton>
          </div>
          <div className="ml-1 flex shrink-0 items-center gap-0.5" role="group" aria-label="横軸の幅">
            {GANTT_SCALES.filter((days) => days <= 2).map((days) => <SegmentButton key={days} tone="scale" pressed={ganttScale === days} onClick={() => onGanttScaleChange?.(days)}>{ganttScaleLabel(days)}</SegmentButton>)}
            <button ref={scaleButton} type="button" aria-label="他の幅" aria-expanded={scaleOpen} aria-pressed={hiddenScale}
              onClick={() => { onCloseSingleResourcePicker?.(); setScaleOpen((open) => !open); }}
              className={clsx('grid h-[46px] w-[46px] shrink-0 place-items-center rounded-md border text-xs font-bold', hiddenScale ? 'border-sky-300 bg-sky-400 text-slate-950' : 'border-slate-600 text-sky-300')}>
              {hiddenScale ? `${ganttScaleLabel(ganttScale)} ▾` : <span className="text-2xl">⋯</span>}
            </button>
            {scaleOpen && createPortal(<div ref={scalePanel} data-planning-board-popover role="group" aria-label="他の幅" style={scalePosition}
              className="fixed z-[100] flex flex-wrap gap-0.5 rounded-lg border border-slate-600 bg-slate-900 p-1 shadow-xl">
              {GANTT_SCALES.filter((days) => days > 2).map((days) => <SegmentButton key={days} tone="scale" pressed={ganttScale === days}
                onClick={() => { onGanttScaleChange?.(days); setScaleOpen(false); scaleButton.current?.focus(); }}>{ganttScaleLabel(days)}</SegmentButton>)}
            </div>, document.body)}
          </div>
          {onSingleResourceChange && <button type="button" aria-pressed={Boolean(singleResourceCd)} aria-expanded={Boolean(singleResourcePickerAnchor)}
            aria-label={singleResourceCd ? `${singleResourceCd} ${planningBoardPair(singleResourceCd, singleResourceLanes) ? '2台' : '1台'}表示をやめる` : '1台'} disabled={Boolean(orderPreview)}
            onClick={(event) => { setScaleOpen(false); if (singleResourceCd) onSingleResourceChange(null); else onOpenSingleResourcePicker?.(event.currentTarget); }}
            className={clsx('h-[46px] shrink-0 rounded-md border px-3 text-[13px] font-bold', singleResourceCd ? 'border-sky-300 bg-sky-400 text-slate-950' : 'border-slate-600 text-sky-300')}>
            {singleResourceCd ? `${singleResourceCd} ✕` : '1台'}
          </button>}
          {!singleResourceCd && view === 'resource' && ganttMode === 'forward' && allocation === 'alternate' && onTestBarAdd && <button type="button" aria-label="棒を差し込む" aria-pressed={onTestBarAdd.pressed ?? false}
            onClick={onTestBarAdd} disabled={testBarDisabled || Boolean(orderPreview) || frozen}
            className="grid h-[46px] w-[46px] shrink-0 place-items-center rounded-md border border-violet-400 bg-violet-400/15 text-2xl font-bold text-violet-300 aria-pressed:bg-violet-300 aria-pressed:text-indigo-950 disabled:opacity-40">＋</button>}
          {pairsButton}
          {!orderPreview && singleResourcePickerAnchor && onSingleResourceChange && onCloseSingleResourcePicker && <PlanningBoardSingleResourcePicker
            anchor={singleResourcePickerAnchor} resources={singleResourceLanes} resourceCd={planningBoardPair(singleResourceCd, singleResourceLanes)?.[0] ?? singleResourceCd} resourceNameMap={singleResourceNameMap}
            onSelect={onSingleResourceChange} onClose={onCloseSingleResourcePicker} />}
          <button type="button" aria-label="製番ごとに色分け" aria-pressed={colorBySeiban} onClick={onToggleColorBySeiban}
            className={clsx('grid h-[46px] w-[46px] shrink-0 place-items-center rounded-md border', colorBySeiban ? 'border-sky-300 bg-sky-400 text-slate-950' : 'border-slate-600 text-sky-300')}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5" aria-hidden="true">
              <path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 0-4h-1a1.5 1.5 0 0 1 0-3h3a6 6 0 0 0 0-12Z" />
              <circle cx="7" cy="10" r="1" /><circle cx="10" cy="6" r="1" /><circle cx="15" cy="6" r="1" /><circle cx="18" cy="10" r="1" />
            </svg>
          </button>
        </>}
      </div>}
      {!orderPreview && <button type="button" aria-pressed={scawEnabled} disabled={scopeDisabled} onClick={onToggleScawMode}
        className={clsx('grid h-[46px] w-[46px] shrink-0 place-items-center rounded-md border text-[11px] font-bold', scawEnabled ? 'border-sky-300 bg-sky-400 text-slate-950' : 'border-slate-600 text-sky-300')}>SCAW</button>}
      {(!onToggleGantt || !ganttEnabled) && pairsButton}
      {pairsOpen && <PlanningBoardPairsDialog localBase={localBase} plant={plant} onClose={() => setPairsOpen(false)} />}
      {onOrderScan && <PlanningBoardOrderScan onScan={onOrderScan} />}
      {!ganttEnabled && focusedSeiban && <div className="flex shrink-0 items-center gap-1 rounded-md border border-slate-600 pl-2 text-sm">
        <span>製番 {focusedSeiban}</span>
        <button type="button" aria-label="目立たせるのをやめる" onClick={onClearSeibanFocus} className="grid h-11 w-11 place-items-center">✕</button>
      </div>}
      {ganttEnabled && <div className="flex shrink-0 items-center gap-1">
          <button type="button" onClick={ganttMode === 'forward' ? onNextLate : onNextOverlap}
            className={clsx('ml-1 min-h-11 shrink-0 rounded-md px-2 text-[13px] font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-300', (ganttMode === 'forward' ? lateCount : overlapCount) ? 'bg-rose-800 text-white' : 'text-emerald-300')}>
            {ganttMode === 'forward' ? (lateCount ? `遅れ ${lateCount}` : '遅れなし') : (overlapCount ? `重なり ${overlapCount}` : '重なりなし')}
          </button>
          {ganttMode === 'forward' && view === 'resource' && (orderPreview ? <>
            {orderPreview.method && <SegmentGroup ariaLabel="並べ方">
              {([['group', 'まとめる'], ['round', '順に回す'], ['balance', '2台に均す']] as const).map(([method, label]) =>
                <SegmentButton key={method} pressed={orderPreview.method === method}
                  disabled={previewPending || (method === 'balance' && !planningBoardPair(singleResourceCd, singleResourceLanes))}
                  onClick={() => onChangeOrderMethod?.(method)}>{label}</SegmentButton>)}
            </SegmentGroup>}
            <div className="flex shrink-0 flex-col rounded-md border border-amber-400 px-2 py-1 text-xs tabular-nums" role="status" aria-label="並べ替えの比較">
              <span>遅れ {orderPreview.before.lateCount} → <b className={clsx(orderPreview.after.lateCount < orderPreview.before.lateCount && 'text-emerald-300')}>{orderPreview.after.lateCount}</b> 件</span>
              <span>待ち {formatWait(orderPreview.before.waitMinutes)} → <b className={clsx(orderPreview.after.waitMinutes < orderPreview.before.waitMinutes && 'text-emerald-300')}>{formatWait(orderPreview.after.waitMinutes)}</b></span>
              {orderPreview.method && <span>段取り {orderPreview.before.setupCount ?? 0} → <b className={clsx((orderPreview.after.setupCount ?? 0) < (orderPreview.before.setupCount ?? 0) && 'text-emerald-300')}>{orderPreview.after.setupCount ?? 0}</b> 回</span>}
            </div>
            <span className="relative flex shrink-0">
              <button type="button" aria-disabled={frozen || undefined} onClick={onApplyOrder} disabled={previewPending}
                className="min-h-11 shrink-0 rounded-md bg-emerald-400 px-3 text-[13px] font-bold text-slate-950 disabled:opacity-40">適用</button>
              <LockedButtonMark dark waiting={previewPending && orderSaving} />
            </span>
            <span className="relative flex shrink-0">
              <button type="button" onClick={onCancelOrder} disabled={previewPending}
                className="min-h-11 shrink-0 rounded-md border border-slate-600 px-3 text-[13px] font-bold text-slate-200 disabled:opacity-40">やめる</button>
              <LockedButtonMark waiting={previewPending && orderSaving} />
            </span>
          </> : <>
            <span className="relative flex shrink-0">
              <button type="button" aria-label="固定" aria-disabled={frozen || undefined} aria-pressed={pinMode} onClick={onTogglePinMode} disabled={orderDisabled}
                className={clsx('grid h-[46px] w-[46px] shrink-0 place-items-center rounded-md border disabled:opacity-40', pinMode ? 'border-sky-300 bg-sky-400 text-slate-950' : 'border-slate-600 text-sky-300')}>
                <PlanningBoardPinIcon />
              </button>
              <LockedButtonMark waiting={orderDisabled && orderSaving} />
            </span>
            <span className="relative flex shrink-0">
              <button type="button" aria-disabled={frozen || undefined} onClick={onProposeOrder} disabled={allocation !== 'alternate' || orderDisabled}
                className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-md border border-slate-600 px-2 text-[13px] font-bold text-sky-300 disabled:opacity-40">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5" aria-hidden="true"><path d="M7 20V4m-4 4 4-4 4 4M17 4v16m-4-4 4 4 4-4" /></svg>並べ替え
              </button>
              <LockedButtonMark waiting={orderDisabled && orderSaving && allocation === 'alternate'} />
            </span>
          </>)}
          {!orderPreview && <span className="relative flex shrink-0">
            <button type="button" aria-label="納期順に並べる" aria-disabled={frozen || undefined} onClick={onSortDue}
              disabled={ganttMode !== 'forward' || allocation !== 'alternate' || orderDisabled}
              className="min-h-11 shrink-0 rounded-md bg-emerald-900 px-2 text-[13px] font-bold text-emerald-100 disabled:opacity-40">納期順</button>
            <LockedButtonMark waiting={orderDisabled && orderSaving && ganttMode === 'forward' && allocation === 'alternate'} />
          </span>}
          <span className="relative flex shrink-0">
            <button type="button" aria-disabled={frozen || undefined} onClick={onUndoOrder}
              disabled={ganttMode !== 'forward' || allocation !== 'alternate' || orderDisabled || !canUndoOrder}
              className="min-h-11 shrink-0 rounded-md border border-slate-600 px-2 text-[13px] font-bold text-slate-200 disabled:opacity-40">↶ 戻す</button>
            <LockedButtonMark waiting={orderDisabled && orderSaving && !orderPreview && ganttMode === 'forward' && allocation === 'alternate' && canUndoOrder} />
          </span>
      </div>}
      <SegmentGroup ariaLabel="進捗">
        <SegmentButton disabled={scopeDisabled} pressed={status === 'incomplete'} onClick={() => onStatusChange('incomplete')}>
          未完
        </SegmentButton>
        <SegmentButton disabled={scopeDisabled} pressed={status === 'all'} onClick={() => onStatusChange('all')}>
          両方
        </SegmentButton>
        <SegmentButton disabled={scopeDisabled} pressed={status === 'complete'} onClick={() => onStatusChange('complete')}>
          完了
        </SegmentButton>
      </SegmentGroup>
      <SegmentGroup ariaLabel="割当">
        <SegmentButton disabled={scopeDisabled} pressed={allocation === 'alternate'} onClick={() => onAllocationChange('alternate')}>
          別割当
        </SegmentButton>
        <SegmentButton disabled={scopeDisabled} pressed={allocation === 'original'} onClick={() => onAllocationChange('original')}>
          元割当
        </SegmentButton>
      </SegmentGroup>
      <div className="h-11 min-w-0 flex-1 overflow-hidden">{feedback}</div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5 pl-1">
        {onSpecialDueModeChange ? (
          <div className="flex shrink-0 items-center gap-1" role="group" aria-label="特別納期">
            {(['overnight', 'today'] as const).map((mode) => (
              <div key={mode} className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  aria-pressed={specialDueMode === mode}
                  aria-disabled={frozen || undefined}
                  disabled={specialDueDisabled}
                  className={clsx(
                    'min-h-11 shrink-0 rounded-md border px-2 text-[11px] font-semibold transition-colors',
                    specialDueMode === mode
                      ? 'border-amber-300 bg-amber-400/25 text-amber-100'
                      : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-amber-300/70 hover:text-white',
                    specialDueDisabled && 'cursor-not-allowed opacity-55'
                  )}
                  onClick={() => onSpecialDueModeChange(specialDueMode === mode ? null : mode)}
                >
                  {mode === 'overnight' ? '朝まで' : '今日中'}
                </button>
                <span
                  className="mr-1 whitespace-nowrap text-xs font-semibold tabular-nums text-amber-200"
                  aria-label={`${mode === 'overnight' ? '朝まで' : '今日中'}のアイテム件数`}
                  aria-live="polite"
                >
                  {specialDueCounts[mode]}件
                </span>
              </div>
            ))}
          </div>
        ) : null}
        <span className="whitespace-nowrap text-xs font-semibold tabular-nums text-emerald-300" aria-live="polite">
          {selectedCount}件
        </span>
        <button
          type="button"
          aria-disabled={frozen || undefined}
          onClick={onOpenDueEditor}
          disabled={bulkDisabled}
          className="min-h-11 shrink-0 rounded-md bg-emerald-400 px-4 text-[13px] font-bold text-slate-950 hover:bg-emerald-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-300"
        >
          一括変更
        </button>
      </div>
      {ganttEnabled && <button type="button" aria-label="同じ部品の片を線でつなぐ" aria-pressed={pieceLinks}
        onClick={() => changePieceLinks(!pieceLinks)}
        className={clsx('grid h-[46px] w-[46px] shrink-0 place-items-center rounded-md border', pieceLinks ? 'border-sky-300 bg-sky-400 text-slate-950' : 'border-slate-600 text-sky-300')}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5" aria-hidden="true">
          <circle cx="5" cy="6" r="2" /><path d="M5 8c0 7 14 1 14 8" /><circle cx="19" cy="18" r="2" />
        </svg>
      </button>}
      {ganttEnabled && (category === 'grinding' || category === 'cutting') &&
        <button type="button" aria-label="今日の分の終わりを表示" aria-pressed={dayGoal} onClick={() => changeDayGoal(!dayGoal)}
          className={clsx('grid h-[46px] w-[46px] shrink-0 place-items-center rounded-md border', dayGoal ? 'border-sky-300 bg-sky-400' : 'border-slate-600')}>
          <svg width="18" height="14" viewBox="0 0 18 14" aria-hidden="true" className="fill-red-500"><path d="M0 0h18L9 14z" /></svg>
        </button>}
      {showFillHeight && <button type="button" aria-label="行を縦いっぱいに伸ばす" aria-pressed={fill.fillHeight}
        onClick={() => fill.changeFillHeight(!fill.fillHeight)}
        className={clsx('ml-auto grid h-[46px] w-[46px] shrink-0 place-items-center rounded-md border', fill.fillHeight ? 'border-sky-300 bg-sky-400 text-slate-950' : 'border-slate-600 text-sky-300')}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5" aria-hidden="true">
          <path d="M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4" /><path d="M4 12h16" opacity=".5" />
        </svg>
      </button>}
      <button type="button" aria-label="50インチ表示" aria-pressed={largeScreen} onClick={onToggleLargeScreen}
        className={clsx('grid h-[46px] w-[46px] shrink-0 place-items-center rounded-md border', !showFillHeight && 'ml-auto', largeScreen ? 'border-sky-300 bg-sky-400 text-slate-950' : 'border-slate-600 text-sky-300')}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5" aria-hidden="true">
          <rect x="3" y="4" width="18" height="13" rx="2" /><path d="M12 17v4m-4 0h8" />
        </svg>
      </button>
    </div>
    {notice ? <div data-planning-board-notice className={clsx('pointer-events-none absolute inset-x-0 top-full z-40 mt-1 h-11', noticeRoutine && 'group-data-[top-hidden]/board:hidden')}><div className="pointer-events-auto h-full shadow-lg shadow-black/50">{notice}</div></div> : null}
    </div>
  );
}
