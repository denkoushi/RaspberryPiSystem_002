import clsx from 'clsx';
import { useContext } from 'react';

import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { isPlanningBoardWriteBlocked } from './offline/planningBoardWriteGate';
import { PlanningBoardCompletionBlockedContext } from './planningBoardCompletionBlocked';

import type { GrindingPlanningBoardBar } from '@raspi-system/shared-types';
import type { CSSProperties } from 'react';

type Props<T extends GrindingPlanningBoardBar> = {
  item: T;
  onToggle: (item: T, intent: 'complete' | 'incomplete') => void;
  disabled?: boolean;
  className?: string;
  /** `light`: on the light bottom strip. */
  tone?: 'dark' | 'light';
  style?: CSSProperties;
};

export function PlanningBoardCompletionButton<T extends GrindingPlanningBoardBar>({ item, onToggle, disabled, className, style, tone = 'dark' }: Props<T>) {
  const { gate, frozen: offline } = usePlanningBoardOffline();
  const frozen = isPlanningBoardWriteBlocked(offline, gate);
  const blocked = useContext(PlanningBoardCompletionBlockedContext).has(item.itemId);
  const imported = item.kind !== 'test' && item.completionSource === 'import';
  return <button type="button" data-planning-board-piece-write="completion"
    className={clsx('flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 hover:bg-white/5 disabled:opacity-60 aria-disabled:opacity-55',
      imported ? clsx('text-[9px] font-bold', tone === 'light' ? 'border-sky-600 bg-cyan-700 text-white' : 'border-sky-400 bg-cyan-700/35 text-sky-50')
        : item.isCompleted ? clsx('text-[11px]', tone === 'light' ? 'border-slate-500 bg-slate-700 text-white' : 'border-slate-400 bg-slate-800 text-white/80')
          : clsx('text-[11px]', tone === 'light' ? 'border-emerald-600 bg-white text-emerald-700' : 'border-emerald-400 bg-emerald-600/20 text-emerald-100'), className)}
    style={style}
    aria-label={imported ? '取込で完了' : item.isCompleted ? '未完了に戻す' : '完了にする'}
    aria-disabled={frozen || undefined}
    disabled={disabled || blocked || imported || item.kind !== 'test' && item.standardHoursMissing}
    onClick={(event) => { event.stopPropagation(); onToggle(item, item.isCompleted ? 'incomplete' : 'complete'); }}>
    {imported ? '取込' : '✓'}
  </button>;
}
