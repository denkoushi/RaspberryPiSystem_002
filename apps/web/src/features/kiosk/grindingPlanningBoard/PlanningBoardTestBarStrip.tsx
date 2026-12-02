import { stepTestBarMinutes, TEST_BAR_MINUTES } from '@raspi-system/shared-types';

import { PlanningBoardCompletionButton } from './PlanningBoardCompletionButton';

import type { GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';
import type { Ref } from 'react';

export function PlanningBoardTestBarStrip({ item, bottom, onComplete, onChangeMinutes, onRemove, onClose, disabled, ref }: {
  item: GrindingPlanningBoardTestBar; bottom: number; disabled?: boolean; ref?: Ref<HTMLDivElement>;
  onComplete: (item: GrindingPlanningBoardTestBar, intent: 'complete' | 'incomplete') => void;
  onChangeMinutes: (item: GrindingPlanningBoardTestBar, minutes: number) => void;
  onRemove: (item: GrindingPlanningBoardTestBar) => void; onClose: () => void;
}) {
  return <div ref={ref} role="region" aria-label="テスト加工" style={{ bottom }} className="absolute inset-x-0 z-50 flex items-center gap-3 overflow-x-auto border-t border-slate-700 bg-slate-950 p-2 text-slate-100">
    <div className="shrink-0"><strong className="text-base">{item.name}</strong><div className="text-sm">{item.resourceCd}</div></div>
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
