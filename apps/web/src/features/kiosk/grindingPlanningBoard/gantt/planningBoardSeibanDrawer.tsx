import { createContext } from 'react';

export type PlanningBoardSeibanDrawer = { onOpenDrawer: () => void; registeredCount: number; disabled: boolean };

export const PlanningBoardSeibanDrawerContext = createContext<PlanningBoardSeibanDrawer | null>(null);

/** 製番登録ペインを開く「製番 N」。高さと余白だけ置き場所ごとに className で渡す。 */
export function PlanningBoardSeibanDrawerButton({ count, onClick, disabled, className, badgeClassName = '' }: { count: number; onClick?: () => void; disabled?: boolean; className: string; badgeClassName?: string }) {
  return <button type="button" aria-label="製番登録ペインを開く" onClick={onClick} disabled={disabled}
    className={`${className} inline-flex shrink-0 items-center gap-1.5 rounded-full border border-slate-500 bg-slate-800 pl-3 text-[13px] font-bold text-slate-100 hover:border-emerald-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-300`}>
    製番 <span className={`${badgeClassName} min-w-6 rounded-full bg-slate-950 px-1.5 py-0.5 text-center tabular-nums text-emerald-300`}>{count}</span>
  </button>;
}
