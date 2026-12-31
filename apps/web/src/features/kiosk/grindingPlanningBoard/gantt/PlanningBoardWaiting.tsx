import { createContext, useContext, useEffect, useState } from 'react';

import { JST_OFFSET_MS } from '../../../../lib/time-constants';

import type { ReactNode } from 'react';

const RefreshContext = createContext(false);
const noPendingDue = new Set<string>();
const PendingDueContext = createContext<ReadonlySet<string>>(noPendingDue);

function WaitingMark({ className = '', dark = false, small = false }: { className?: string; dark?: boolean; small?: boolean }) {
  return <span aria-hidden="true" className={`pointer-events-none block ${small ? 'h-3 w-3' : 'h-4 w-4'} animate-spin rounded-full border-2 motion-reduce:animate-none ${dark ? 'border-[#020617]' : 'border-sky-300'} border-t-transparent ${className}`} />;
}

export function useLongWait(waiting: boolean) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setShown(true), 1000);
    return () => { clearTimeout(timer); setShown(false); };
  }, [waiting]);
  return waiting && shown;
}

export function LockedMark({ dark, className = 'right-[3px] top-[3px]' }: { dark?: boolean; className?: string }) {
  return <WaitingMark small dark={dark} className={`absolute ${className}`} />;
}

// 押せない待ちが1秒を超えたときだけ、ボタンの右上に出す。
export function LockedButtonMark({ waiting, dark }: { waiting: boolean; dark?: boolean }) {
  return useLongWait(waiting) ? <LockedMark dark={dark} /> : null;
}

export function MachineWaitingMark({ className }: { className: string }) {
  return useContext(RefreshContext) ? <WaitingMark className={`absolute ${className}`} /> : null;
}

export function DueWaitingMark({ fseiban }: { fseiban: string }) {
  return useContext(PendingDueContext).has(fseiban) ? (
    <span className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
      <WaitingMark dark className="absolute right-1.5 top-1.5" />
    </span>
  ) : null;
}

function EmptyLanes({ nowMs }: { nowMs: number }) {
  const hour = new Date(nowMs + JST_OFFSET_MS).getUTCHours();
  return <div data-testid="planning-empty-lanes" aria-hidden="true" className="absolute inset-0 grid max-h-dvh grid-rows-2 overflow-hidden rounded-lg border border-slate-700 bg-slate-950">
    {[0, 1].map(row => <div key={row} className="grid min-h-0 grid-cols-[38px_1fr] border-t border-slate-700 first:border-t-0">
      <div className="grid place-items-center border-r border-slate-700"><WaitingMark /></div>
      <div className="relative overflow-hidden bg-[#111a2c]">
        {[0, 1, 2].map(offset => <span key={offset} className="absolute top-1 text-xs font-bold text-slate-400"
          style={{ left: 60 + offset * 200 }}>{(hour + offset) % 24}時</span>)}
      </div>
    </div>)}
  </div>;
}

export function PlanningBoardWaiting({ refreshRequired, pendingDue = noPendingDue, switching, readError, nowMs, children }: {
  refreshRequired: boolean; pendingDue: ReadonlySet<string>; switching: boolean; readError: boolean; nowMs: number; children: ReactNode;
}) {
  return <RefreshContext.Provider value={refreshRequired}>
    <PendingDueContext.Provider value={pendingDue}>
      <div className="relative">
        <div inert={switching} aria-hidden={switching || undefined}
          style={switching ? { visibility: 'hidden', pointerEvents: 'none' } : undefined}
          className={refreshRequired ? '[&_[data-gantt-bar-item]]:cursor-not-allowed [&_[data-gantt-bar-item]]:opacity-70' : undefined}>
          {children}
        </div>
        {switching && <EmptyLanes nowMs={nowMs} />}
        {switching && readError && <p className="absolute left-[59px] top-[45px] text-sm text-rose-200">一覧を読み込めませんでした。</p>}
      </div>
    </PendingDueContext.Provider>
  </RefreshContext.Provider>;
}
