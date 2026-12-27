import { memo } from 'react';

import { normalizeFullMachineName } from '../productionSchedule/machineName';

import { LIST_ICON_CLASS, PlanningBoardAlternateCheck, PlanningBoardSeibanPartRows } from './PlanningBoardSeibanPartRows';

import type { usePlanningBoardRowMotion } from './usePlanningBoardRowMotion';
import type { RefObject } from 'react';

export const PlanningBoardRegisteredSeibanRow = memo(function PlanningBoardRegisteredSeibanRow({
  fseiban, index, highlighted, movedRow, selected, machineName, orderDisabled, first, last, alternate,
  toggleRegisteredSeiban, moveRegisteredSeiban, captureRows
}: {
  fseiban: string; index: number; highlighted: boolean; movedRow: RefObject<HTMLLIElement | null>;
  selected: boolean; machineName?: string | null; orderDisabled: boolean; first: boolean; last: boolean;
  alternate?: Omit<Parameters<typeof PlanningBoardSeibanPartRows>[0], 'disabled' | 'host'>;
  toggleRegisteredSeiban: (id: string) => void;
  moveRegisteredSeiban: (id: string, direction: 'up' | 'down') => void;
  captureRows: ReturnType<typeof usePlanningBoardRowMotion>;
}) {
  const parts = alternate?.lists.own.get(fseiban) ?? [];
  return (
    <li
      data-group={fseiban}
      ref={highlighted ? movedRow : undefined}
      className={`grid min-h-11 [content-visibility:auto] [[data-dragging]_&]:[content-visibility:visible] [&_[data-drag]]:select-none [contain-intrinsic-size:auto_2.75rem] ${alternate
        ? 'grid-cols-[2rem_2.75rem_minmax(0,1fr)_2.75rem_2.75rem]'
        : 'grid-cols-[2rem_minmax(0,1fr)_2.75rem_2.75rem]'} items-center border-t border-slate-800 first:border-t-0 ${
        highlighted ? 'bg-violet-950 shadow-[inset_4px_0_0_#a78bfa]' :
        selected ? 'bg-emerald-950 shadow-[inset_3px_0_0_#34d399]' : 'bg-slate-900'
      }`}
    >
      <div data-row={fseiban} data-drag="seiban" className={`col-span-full grid min-h-11 items-center ${alternate
        ? 'grid-cols-[2rem_2.75rem_minmax(0,1fr)_2.75rem_2.75rem]'
        : 'grid-cols-[2rem_minmax(0,1fr)_2.75rem_2.75rem]'}`}>
        <span className="text-center font-mono text-xs font-semibold tabular-nums text-slate-500">{index + 1}</span>
        {alternate && (parts.length ? <PlanningBoardAlternateCheck label={`製番${fseiban}を交互`} parts={parts} checked={alternate.checked}
          onChange={alternate.onChange} disabled={orderDisabled} /> : <span />)}
        <button
          type="button"
          aria-pressed={selected}
          className="flex min-h-11 min-w-0 items-center gap-2.5 px-2 text-left disabled:opacity-50"
          disabled={orderDisabled}
          onClick={() => toggleRegisteredSeiban(fseiban)}
        >
          <span
            aria-hidden="true"
            className={`grid h-[18px] w-[18px] shrink-0 place-items-center rounded border-2 text-xs font-black leading-none ${
              selected ? 'border-emerald-400 bg-emerald-400 text-slate-950' : 'border-slate-600 text-transparent'
            }`}
          >
            ✓
          </span>
          <span className={`min-w-[9ch] shrink-0 font-mono text-sm font-bold ${selected ? 'text-white' : 'text-slate-300'}`}>{fseiban}</span>
          <span className={`min-w-0 truncate text-xs ${selected ? 'text-emerald-200' : 'text-slate-400'}`}>
            {normalizeFullMachineName(machineName) || '機種名未登録'}
          </span>
        </button>
        <button
          type="button"
          data-no-drag
          className={LIST_ICON_CLASS}
          aria-label={`製番${fseiban}を上へ`}
          disabled={orderDisabled || first}
          onClick={event => { captureRows(event.currentTarget); moveRegisteredSeiban(fseiban, 'up'); }}
        >
          ↑
        </button>
        <button
          type="button"
          data-no-drag
          className={LIST_ICON_CLASS}
          aria-label={`製番${fseiban}を下へ`}
          disabled={orderDisabled || last}
          onClick={event => { captureRows(event.currentTarget); moveRegisteredSeiban(fseiban, 'down'); }}
        >
          ↓
        </button>
      </div>
      {alternate && <PlanningBoardSeibanPartRows host={fseiban} {...alternate} disabled={orderDisabled} />}
    </li>
  );
});
