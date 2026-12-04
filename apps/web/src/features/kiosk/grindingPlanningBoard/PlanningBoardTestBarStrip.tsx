import { stepTestBarMinutes, TEST_BAR_MINUTES } from '@raspi-system/shared-types';
import { useState } from 'react';

import { normalizeFullMachineName } from '../productionSchedule/machineName';

import { PlanningBoardCompletionButton } from './PlanningBoardCompletionButton';
import { PlanningBoardTestBarRenameDialog } from './PlanningBoardTestBarDialog';

import type { GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';
import type { Ref } from 'react';

export function PlanningBoardTestBarStrip({ item, bottom, onComplete, onChangeMinutes, onRename, onRemove, onClose, disabled, ref }: {
  item: GrindingPlanningBoardTestBar; bottom: number; disabled?: boolean; ref?: Ref<HTMLDivElement>;
  onComplete: (item: GrindingPlanningBoardTestBar, intent: 'complete' | 'incomplete') => void;
  onChangeMinutes: (item: GrindingPlanningBoardTestBar, minutes: number) => void;
  onRename?: (item: GrindingPlanningBoardTestBar, partName: string) => boolean;
  onRemove: (item: GrindingPlanningBoardTestBar) => void; onClose: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const label = <><strong className="truncate text-[15px] leading-[26px]">{normalizeFullMachineName(item.name)}</strong><span className="shrink-0 text-[13px] text-slate-700">{item.resourceCd}</span></>;
  return <div ref={ref} role="region" aria-label="テスト加工" style={{ bottom }} className="absolute inset-x-0 z-50 flex items-center gap-2 overflow-x-auto border-t border-white bg-slate-200 px-2 py-[3px] text-slate-900 shadow-[0_-8px_16px_rgba(0,0,0,.55)]">
    {onRename ? <button type="button" aria-label="名前を書き換える" disabled={disabled} onClick={() => setRenaming(true)}
      className="flex h-[30px] max-w-[50%] shrink-0 items-center gap-2 whitespace-nowrap text-left underline decoration-violet-700 underline-offset-4 disabled:opacity-50">{label}</button>
      : <div className="flex max-w-[50%] shrink-0 items-baseline gap-2 whitespace-nowrap">{label}</div>}
    {renaming && onRename && <PlanningBoardTestBarRenameDialog name={item.name} resource={item.resourceCd}
      onRename={(partName) => !disabled && onRename(item, partName)} onClose={() => setRenaming(false)} />}
    <div className="flex shrink-0 items-center gap-1.5">
      <button type="button" aria-label="5分短く" className="h-[30px] w-[30px] rounded border border-slate-500 bg-white text-[17px] disabled:opacity-50" disabled={disabled || item.minutes <= TEST_BAR_MINUTES.min} onClick={() => onChangeMinutes(item, stepTestBarMinutes(item.minutes, -TEST_BAR_MINUTES.step))}>−</button>
      <span className="min-w-14 text-center text-base font-bold tabular-nums">{item.minutes}分</span>
      <button type="button" aria-label="5分長く" className="h-[30px] w-[30px] rounded border border-slate-500 bg-white text-[17px] disabled:opacity-50" disabled={disabled || item.minutes >= TEST_BAR_MINUTES.max} onClick={() => onChangeMinutes(item, stepTestBarMinutes(item.minutes, TEST_BAR_MINUTES.step))}>＋</button>
    </div>
    <PlanningBoardCompletionButton item={item} disabled={disabled} onToggle={onComplete} tone="light" />
    <button type="button" onClick={() => onRemove(item)} disabled={disabled} className="h-[30px] rounded border border-slate-500 bg-white px-2.5 text-[13px] disabled:opacity-50">消す</button>
    <button type="button" onClick={onClose} className="h-[30px] rounded border border-slate-500 bg-white px-2.5 text-[13px]">× 閉じる</button>
  </div>;
}
