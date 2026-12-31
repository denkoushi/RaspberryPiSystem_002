import { GRINDING_PLANNING_BOARD_RESOURCE_DAILY_HOURS, GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS } from '@raspi-system/shared-types';
import clsx from 'clsx';
import { useCallback, useMemo, type ContextType, type KeyboardEvent, type PointerEvent } from 'react';

import { normalizeMachineName } from '../../productionSchedule/machineName';
import { usePlanningBoardOffline } from '../offline/planningBoardOfflineContext';
import { isPlanningBoardWriteBlocked } from '../offline/planningBoardWriteGate';
import { PlanningBoardPiecesContext } from '../PlanningBoardPiecePopover';

import { laneAtPoint } from './planningBoardLaneAtPoint';
import { PlanningBoardSendOutButton } from './PlanningBoardSendOutPopup';
import { MachineWaitingMark } from './PlanningBoardWaiting';

import type { GanttBar } from './planningBoardGanttLayout';
import type { PlanningBoardGanttCapacity } from './planningBoardGanttViewTypes';
import type { GrindingPlanningBoardItem, GrindingPlanningBoardResourceMinutesResponse } from '@raspi-system/shared-types';

// The callbacks below are built here, not in PlanningBoardGanttView, so they capture only what they use.
// A closure made inside the view keeps that render's whole variable scope (the old board included) alive.

export function usePlanningBoardLaneAt(laneResources: readonly string[]) {
  return useCallback((x: number, y: number) => laneAtPoint(x, y, new Set(laneResources)), [laneResources]);
}

/** Piece split/merge actions that act on the current copy of each bar. */
export function usePlanningBoardCurrentPieceActions(parent: ContextType<typeof PlanningBoardPiecesContext>,
  latest: { readonly current: { currentBars: Pick<ReadonlyMap<string, GanttBar>, 'get'> } }) {
  return useMemo(() => {
    if (!parent) return null;
    const item = (original: GrindingPlanningBoardItem) => { const current = latest.current.currentBars.get(original.itemId)?.item; return current?.kind !== 'test' && current ? current : original; };
    return {
      ...parent,
      onSplit: (original: GrindingPlanningBoardItem, quantities: number[]) => parent.onSplit(item(original), quantities),
      onMerge: (items: GrindingPlanningBoardItem[]) => parent.onMerge(items.map(item))
    };
  }, [parent, latest]);
}

type ResourceLabelInput = Pick<PlanningBoardGanttCapacity, 'runsThroughBreaks' | 'dailyHoursByResource' | 'capacityPending' | 'onCapacityChange' | 'onBreaksChange'> & {
  disabled: boolean;
  ownSourceResourceCds: GrindingPlanningBoardResourceMinutesResponse['ownSourceResourceCds'] | undefined;
  uptimeByResource: ReadonlyMap<string, number>;
  onToggleSendOut: (resource: string, trigger: HTMLButtonElement) => void;
  onPointerDown: (event: PointerEvent<HTMLButtonElement>, resource: string) => void;
  onPointerMove: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerCancel: (event: PointerEvent<HTMLButtonElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>, resource: string) => void;
};

/**
 * Lane handle, break toggle and machine label renderers. They are made together so one change replaces all of
 * them: the label's identity still changes exactly when any value it shows changes, which is what redraws a row.
 */
export function usePlanningBoardResourceLabel({ disabled, ownSourceResourceCds, dailyHoursByResource, runsThroughBreaks, capacityPending, onCapacityChange, onBreaksChange,
  uptimeByResource, onToggleSendOut, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown }: ResourceLabelInput) {
  const { frozen, gate } = usePlanningBoardOffline();
  return useMemo(() => {
    const laneHandle = (resource: string, text: string, className: string) => <button type="button" title={text}
      className={clsx('relative touch-none select-none truncate text-left focus-visible:outline focus-visible:outline-emerald-300', className)}
      disabled={disabled} aria-label={`資源CD ${resource}の行を並べ替え`}
      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => onPointerDown(event, resource)} onPointerMove={onPointerMove}
      onPointerUp={onPointerUp} onPointerCancel={onPointerCancel} onLostPointerCapture={onPointerCancel}
      onKeyDown={(event) => onKeyDown(event, resource)}>{text}<MachineWaitingMark className="inset-y-0 right-0 my-auto bg-slate-900" /></button>;
    const breaksButton = (resource: string) => <button type="button"
      className={clsx('h-7 w-9 shrink-0 whitespace-nowrap rounded border px-0 text-[13px] font-bold leading-none disabled:opacity-40',
        !runsThroughBreaks?.has(resource) ? 'border-sky-300 bg-sky-400 text-slate-950' : 'border-slate-600 bg-slate-900 text-slate-200')}
      aria-pressed={!runsThroughBreaks?.has(resource)}
      aria-disabled={isPlanningBoardWriteBlocked(frozen, gate) || undefined} disabled={resource === '未設定' || dailyHoursByResource[resource] === 24 || capacityPending || disabled}
      onClick={() => onBreaksChange?.(resource, !runsThroughBreaks?.has(resource))}>休憩</button>;
    const resourceLabel = (resource: string, label: string, count: number, open: boolean) => <>
      <div className="flex items-center gap-1">
        {laneHandle(resource, label, 'min-h-5 min-w-0 flex-1 font-bold')}{ownSourceResourceCds?.includes(resource) && <span className="rounded bg-amber-400/15 px-1 text-[10px] font-bold text-amber-300">独自</span>}
        <PlanningBoardSendOutButton label={label} count={count} open={open} onToggle={(event) => onToggleSendOut(resource, event.currentTarget)} /></div>
      <div className="flex gap-1" role="group" aria-label={`${resource}の1日の稼働時間`}>
        {GRINDING_PLANNING_BOARD_RESOURCE_DAILY_HOURS.map((hours) => <button key={hours} type="button"
          className={clsx('h-7 w-8 shrink-0 rounded border px-0 font-mono text-[13px] font-bold leading-none',
            (dailyHoursByResource[resource] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS) === hours ? 'border-sky-300 bg-sky-400 text-slate-950' : 'border-slate-600 bg-slate-900 text-slate-200')}
          aria-pressed={(dailyHoursByResource[resource] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS) === hours}
          aria-disabled={isPlanningBoardWriteBlocked(frozen, gate) || undefined} disabled={resource === '未設定' || capacityPending || disabled}
          onClick={() => onCapacityChange(resource, hours)}>{hours}H</button>)}
        {breaksButton(resource)}
      </div>
      {uptimeByResource.has(normalizeMachineName(resource)) && <div className="flex h-4 items-center gap-1.5 whitespace-nowrap leading-4" title="稼働した日の1日あたり稼働時間の中央値">
        <span className="text-[12px] font-bold text-slate-300">月平均</span>
        <span className="font-mono text-[15px] font-bold tabular-nums text-emerald-300">{(uptimeByResource.get(normalizeMachineName(resource))! / 3600).toFixed(1)}h</span>
      </div>}
    </>;
    return { laneHandle, breaksButton, resourceLabel };
  }, [frozen, gate, disabled, ownSourceResourceCds, dailyHoursByResource, runsThroughBreaks, capacityPending, onCapacityChange, onBreaksChange, uptimeByResource, onToggleSendOut,
    onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown]);
}
