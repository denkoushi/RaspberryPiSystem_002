import { GRINDING_PLANNING_BOARD_RESOURCE_DAILY_HOURS } from '@raspi-system/shared-types';
import clsx from 'clsx';
import { useMemo } from 'react';

import { formatResourceJapaneseNames } from '../../leaderOrderBoard/formatResourceCdWithJapaneseNames';
import { usePlanningBoardOffline } from '../offline/planningBoardOfflineContext';
import { isPlanningBoardWriteBlocked } from '../offline/planningBoardWriteGate';

import { PlanningBoardTestBarAddButton, PlanningBoardValueSheetButton, planningBoardValueCount } from './PlanningBoardShelfResourceActions';
import { PlanningBoardUnitSplitButton } from './PlanningBoardUnitSplitButton';
import { MachineWaitingMark } from './PlanningBoardWaiting';

import type { PlanningBoardEnteredOrder } from './planningBoardGanttViewTypes';
import type { GrindingPlanningBoardItem, GrindingPlanningBoardResourceMinutesResponse, GrindingPlanningBoardResourceDailyHours } from '@raspi-system/shared-types';
import type { ReactNode } from 'react';

export function PlanningBoardSingleResourceHead({ sendOutButton, enteredOrder, onTestBarAdd, testBarSelecting, testBarDisabled, testMinutes = 0, machineModeButtonRef, machineSelectionLabel, machineSelectionLocked = false, resourceCd, resourceCds: incomingResourceCds, names, hours, pausesForBreaks, averageSeconds, disabled, pickerOpen, onOpenPicker, onCapacityChange, onBreaksChange, unitSplitEnabledByResource, onUnitSplitChange, unitSplitAvailable = false, items = [], minutes, onSourceChange, sheetOpen = false, onToggleSheet, minutesPending = false, machineMode = 1, twoMachineDisabled = false, onMachineModeChange }: {
  sendOutButton?: ReactNode;
  enteredOrder?: Pick<PlanningBoardEnteredOrder, 'only' | 'change'>;
  onTestBarAdd?: () => void;
  testMinutes?: number;
  unitSplitEnabledByResource?: Readonly<Record<string, boolean>>;
  onUnitSplitChange?: (resourceCd: string, enabled: boolean) => void;
  unitSplitAvailable?: boolean;
  machineModeButtonRef?: (button: HTMLButtonElement | null) => void;
  machineSelectionLabel?: string;
  machineSelectionLocked?: boolean;
  machineMode?: 1 | 2;
  twoMachineDisabled?: boolean;
  onMachineModeChange?: (mode: 1 | 2) => void;
  items?: GrindingPlanningBoardItem[];
  minutes?: GrindingPlanningBoardResourceMinutesResponse;
  onSourceChange?: (source: 'original' | 'own') => void;
  sheetOpen?: boolean;
  onToggleSheet?: () => void;
  minutesPending?: boolean;
  resourceCds?: readonly string[];
  resourceCd: string;
  names: string[] | undefined;
  hours: GrindingPlanningBoardResourceDailyHours;
  pausesForBreaks: boolean;
  averageSeconds: number | undefined;
  disabled: boolean;
  testBarSelecting?: boolean;
  testBarDisabled?: boolean;
  pickerOpen: boolean;
  onOpenPicker?: (anchor: HTMLElement) => void;
  onCapacityChange: (resources: string | readonly string[], hours: GrindingPlanningBoardResourceDailyHours, runsThroughBreaks?: boolean) => void;
  onBreaksChange?: (resources: string | readonly string[], runsThroughBreaks: boolean, hours?: GrindingPlanningBoardResourceDailyHours) => void;
}) {
  const resourceCds = useMemo(() => incomingResourceCds ?? [resourceCd], [incomingResourceCds, resourceCd]);
  const totals = useMemo(() => ({
    original: testMinutes + items.reduce((sum, item) => sum + (item.originalRequiredMinutes ?? 0), 0),
    own: testMinutes + items.reduce((sum, item) => sum + (item.ownRequiredMinutes ?? item.originalRequiredMinutes ?? 0), 0)
  }), [items, testMinutes]);
  const valueCount = useMemo(() => planningBoardValueCount(minutes, resourceCds), [minutes, resourceCds]);
  const { frozen, gate } = usePlanningBoardOffline();
  // 2台表示の稼働時間と休憩は、押していない側の値も含めて上下段の機械へそろえて書く。
  const pair = machineMode === 2;
  const capacityTargets = pair ? [...new Set([resourceCd, ...resourceCds])] : resourceCd;
  const buttonClass = (pressed: boolean) => clsx('h-8 w-[52px] shrink-0 rounded-md border text-[15px] font-bold disabled:opacity-40 aria-disabled:opacity-40',
    pressed ? 'border-sky-300 bg-sky-400 text-slate-950' : 'border-slate-600 bg-slate-900 text-slate-200');
  return <div data-testid="planning-single-resource-head" className={`flex ${onTestBarAdd && testBarSelecting !== undefined ? 'h-12' : 'h-10'} shrink-0 items-center gap-2 overflow-x-auto border-b border-slate-700 bg-slate-950 px-2 [scrollbar-width:none]`}>
    <button type="button" aria-label="1台の資源CDを選ぶ" aria-expanded={pickerOpen && !machineSelectionLocked} disabled={machineSelectionLocked} onClick={(event) => { if (!machineSelectionLocked) onOpenPicker?.(event.currentTarget); }}
      className="flex h-8 shrink-0 items-baseline gap-2 whitespace-nowrap rounded-md border border-slate-600 px-2">
      <b className="font-mono text-[17px]">{machineSelectionLabel ?? resourceCd}</b><span className="text-sm font-bold text-slate-300">{machineMode === 2 ? '2台' : formatResourceJapaneseNames(names)}</span><span className="relative text-[11px] text-slate-400">▼{machineMode === 1 && <MachineWaitingMark className="-left-0.5 top-0 bg-slate-950" />}</span>
    </button>
    {sendOutButton}
    <div className="flex h-8 shrink-0 overflow-hidden rounded-md border border-slate-700" role="group" aria-label="表示台数">
      {([1, 2] as const).map((mode) => <button key={mode} ref={mode === machineMode ? machineModeButtonRef : undefined} type="button" className={clsx('shrink-0 px-3.5 text-[15px] font-extrabold disabled:opacity-40', machineMode === mode ? 'bg-slate-100 text-slate-950' : 'text-slate-400')}
        aria-pressed={machineMode === mode} disabled={machineSelectionLocked || (mode === 2 && twoMachineDisabled)} onClick={() => { if (!machineSelectionLocked) onMachineModeChange?.(mode); }}>{mode}台</button>)}
    </div>
    {pair && enteredOrder && <div className="flex h-8 shrink-0 overflow-hidden rounded-md border border-slate-700" role="group" aria-label="ガントの表示対象">
      {[false, true].map(only => <button key={String(only)} type="button" aria-pressed={enteredOrder.only === only}
        disabled={machineSelectionLocked} onClick={() => enteredOrder.change(only)}
        className={clsx('w-[76px] text-[15px] font-extrabold disabled:opacity-40', enteredOrder.only === only ? 'bg-slate-100 text-slate-950' : 'text-slate-400')}>
        {only ? '入れた分' : '全部'}
      </button>)}
    </div>}
    <div className="flex gap-1" role="group" aria-label={`${resourceCd}の1日の稼働時間`}>
      {GRINDING_PLANNING_BOARD_RESOURCE_DAILY_HOURS.map((value) => <button key={value} type="button" className={buttonClass(hours === value)}
        aria-disabled={isPlanningBoardWriteBlocked(frozen, gate) || undefined} aria-pressed={hours === value} disabled={disabled} onClick={() => pair ? onCapacityChange(capacityTargets, value, !pausesForBreaks) : onCapacityChange(resourceCd, value)}>{value}H</button>)}
      <button type="button" className={clsx(buttonClass(pausesForBreaks), 'w-[60px]')} aria-disabled={isPlanningBoardWriteBlocked(frozen, gate) || undefined} aria-pressed={pausesForBreaks} disabled={disabled || hours === 24}
        onClick={() => pair ? onBreaksChange?.(capacityTargets, pausesForBreaks, hours) : onBreaksChange?.(resourceCd, pausesForBreaks)}>休憩</button>
    </div>
    {unitSplitAvailable && resourceCd !== '未設定' && <PlanningBoardUnitSplitButton resourceCd={resourceCd}
      flags={machineMode === 2 ? { [resourceCd]: true } : unitSplitEnabledByResource}
      disabled={disabled || isPlanningBoardWriteBlocked(frozen, gate) || machineMode === 2} onChange={onUnitSplitChange} />}
    {averageSeconds !== undefined && <div className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap" title="稼働した日の1日あたり稼働時間の中央値">
      <span className="text-[13px] font-bold text-slate-300">月平均</span><span className="font-mono text-base font-bold text-emerald-300">{(averageSeconds / 3600).toFixed(1)}h</span>
    </div>}
    <div className="flex-1" />
    <div className="flex shrink-0 rounded-md border border-slate-600" role="group" aria-label="所要時間の値">
      {(['original', 'own'] as const).map((source) => <button key={source} type="button" disabled={disabled || minutesPending} aria-disabled={isPlanningBoardWriteBlocked(frozen, gate) || undefined} aria-pressed={resourceCds.every((resource) => (minutes?.ownSourceResourceCds.includes(resource) ?? false) === (source === 'own'))}
        className={clsx('h-8 whitespace-nowrap px-3 text-sm font-bold disabled:opacity-40', resourceCds.every((resource) => (minutes?.ownSourceResourceCds.includes(resource) ?? false) === (source === 'own')) ? 'bg-amber-400 text-slate-950' : 'text-slate-300')}
        onClick={() => onSourceChange?.(source)}>{source === 'original' ? '元の値' : '独自の値'} <span className="font-mono">{(totals[source] / 60).toFixed(1)}h</span></button>)}
    </div>
    <PlanningBoardValueSheetButton open={sheetOpen} count={valueCount} onToggle={onToggleSheet} className="h-8" />
    {onTestBarAdd && <PlanningBoardTestBarAddButton selecting={testBarSelecting} disabled={disabled || isPlanningBoardWriteBlocked(frozen, gate) || testBarDisabled} onClick={onTestBarAdd}
      className={`${testBarSelecting === undefined ? 'h-8' : 'h-11'} rounded-lg text-[22px]`} />}
  </div>;
}
