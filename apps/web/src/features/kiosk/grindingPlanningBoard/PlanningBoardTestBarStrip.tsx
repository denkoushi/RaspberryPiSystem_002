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
  const label = <><strong className="block break-words text-base">{normalizeFullMachineName(item.name)}</strong><span className="block text-sm">{item.resourceCd}</span></>;
  return <div ref={ref} role="region" aria-label="テスト加工" style={{ bottom }} className="absolute inset-x-0 z-50 flex items-center gap-3 overflow-x-auto border-t border-slate-700 bg-slate-950 p-2 text-slate-100">
    {onRename ? <button type="button" aria-label="名前を書き換える" disabled={disabled} onClick={() => setRenaming(true)}
      className="min-h-11 max-w-[50%] shrink-0 text-left underline decoration-violet-300 underline-offset-4 disabled:opacity-50">{label}</button>
      : <div className="shrink-0">{label}</div>}
    {renaming && onRename && <PlanningBoardTestBarRenameDialog name={item.name} resource={item.resourceCd}
      onRename={(partName) => !disabled && onRename(item, partName)} onClose={() => setRenaming(false)} />}
    <div className="flex shrink-0 items-center gap-1.5">
      <button type="button" aria-label="5分短く" className="h-11 w-11 rounded border border-slate-600 text-xl" disabled={disabled || item.minutes <= TEST_BAR_MINUTES.min} onClick={() => onChangeMinutes(item, stepTestBarMinutes(item.minutes, -TEST_BAR_MINUTES.step))}>−</button>
      <span className="min-w-[4.5rem] text-center text-lg font-bold tabular-nums">{item.minutes}分</span>
      <button type="button" aria-label="5分長く" className="h-11 w-11 rounded border border-slate-600 text-xl" disabled={disabled || item.minutes >= TEST_BAR_MINUTES.max} onClick={() => onChangeMinutes(item, stepTestBarMinutes(item.minutes, TEST_BAR_MINUTES.step))}>＋</button>
    </div>
    <PlanningBoardCompletionButton item={item} disabled={disabled} onToggle={onComplete} />
    <button type="button" onClick={() => onRemove(item)} disabled={disabled} className="min-h-11 rounded border border-slate-600 px-3 text-sm">消す</button>
    <button type="button" onClick={onClose} className="min-h-11 rounded border border-slate-600 px-3 text-sm">× 閉じる</button>
  </div>;
}
