import clsx from 'clsx';
import { useEffect, useRef, useState } from 'react';

const IDLE_MS = 5000;
const DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
const KEY = 'h-[52px] rounded border font-bold tabular-nums disabled:opacity-30';
const DIGIT_KEY = `${KEY} border-slate-700 bg-slate-800 text-[22px] text-slate-100`;

/** Numeric pad for the pallet number (1-99). It closes itself after 5 seconds without a digit or back press; the count waits while saving. */
export function PlanningBoardPalletKeypad({ disabled = false, onSubmit, onClose }: {
  disabled?: boolean; onSubmit: (palletNo: number) => void; onClose: () => void;
}) {
  const [entry, setEntry] = useState('');
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (disabled) return undefined;
    const timer = setTimeout(() => closeRef.current(), IDLE_MS);
    return () => clearTimeout(timer);
  }, [entry, disabled]);
  const value = entry === '' ? 0 : Number(entry);
  const canAppend = (digit: number) => entry.length < 2 && value * 10 + digit >= 1;
  return <div role="dialog" aria-label="パレット番号"
    className="absolute bottom-full right-2 z-10 mb-2.5 grid w-[216px] grid-cols-3 gap-1.5 rounded-lg border border-slate-500 bg-[#0b1222] p-2.5 shadow-[0_12px_28px_rgba(0,0,0,.7)]">
    <div className="col-span-3 flex h-12 items-center justify-between gap-2 rounded bg-white pl-3 pr-1.5 text-3xl font-extrabold tabular-nums text-slate-950">
      <span data-testid="planning-pallet-entry">{entry}</span>
      <button type="button" aria-label="閉じる" className="h-10 w-10 text-[22px] text-slate-600" onClick={onClose}>✕</button>
    </div>
    {DIGITS.map((digit) => <button key={digit} type="button" className={DIGIT_KEY} disabled={!canAppend(digit)} onClick={() => setEntry(entry + digit)}>{digit}</button>)}
    <button type="button" aria-label="1文字消す" className={DIGIT_KEY} disabled={entry === ''} onClick={() => setEntry(entry.slice(0, -1))}>←</button>
    <button type="button" className={DIGIT_KEY} disabled={!canAppend(0)} onClick={() => setEntry(`${entry}0`)}>0</button>
    <button type="button" className={clsx(KEY, 'border-white bg-white text-[17px] text-slate-950')} disabled={disabled || value < 1} onClick={() => onSubmit(value)}>決定</button>
  </div>;
}
