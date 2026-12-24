import clsx from 'clsx';
import { Fragment, memo, useEffect, useId, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import { pageZoom } from '../pageZoom';
import { PlanningBoardCompletionButton } from '../PlanningBoardCompletionButton';

import { isForwardDragActive, subscribeForwardDragActivity } from './planningBoardForwardDrop';
import { dayLabel, dateToDay } from './planningBoardGanttLayout';
import { GANTT_IMPORT_HATCH } from './PlanningBoardGanttRow';
import { operationSplitColor } from './planningBoardSeibanColor';

import type { SeibanShelfColumn, SeibanShelfPart, SeibanShelfTile } from './planningBoardSeibanShelfData';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import type { PointerEvent } from 'react';

type Props = {
  column: SeibanShelfColumn;
  enteredOnly?: boolean;
  /** 残り keeps only tiles not placed yet, instead of hiding only completed tiles. */
  remainingUnplacedOnly?: boolean;
  remaining: boolean;
  focused: boolean;
  highlightedItemId: string | null;
  selected: ReadonlySet<string>;
  showPlaceButton: boolean;
  placeSelected: () => void;
  onFocus: (seiban: string, focused: boolean) => void;
  toggle: (ids: readonly string[]) => void;
  clickTile: (id: string) => void;
  onToggleCompletion: (item: GrindingPlanningBoardItem) => void;
  completionDisabled: boolean;
  onPartPointerDown?: (event: PointerEvent<HTMLButtonElement>, column: SeibanShelfColumn, part: SeibanShelfPart) => void;
  startDrag: (event: PointerEvent<HTMLButtonElement>, id: string, single?: boolean) => void;
  moveDrag: (event: PointerEvent<HTMLButtonElement>) => void;
  endDrag: (event: PointerEvent<HTMLButtonElement>) => void;
  clearDrag: () => void;
  cancelDrag: () => void;
};

const COMPLETED_AT_FORMAT = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

export const PlanningBoardSeibanShelfColumn = memo(function PlanningBoardSeibanShelfColumn({
  column, enteredOnly, remainingUnplacedOnly = enteredOnly, remaining, focused, highlightedItemId, selected, showPlaceButton, placeSelected, onFocus, toggle, clickTile, onToggleCompletion, completionDisabled, onPartPointerDown, startDrag, moveDrag, endDrag, clearDrag, cancelDrag
}: Props) {
  const tooltipId = useId();
  const pauseBlink = useSyncExternalStore(subscribeForwardDragActivity, () => Boolean(column.blinking && isForwardDragActive()));
  const [tip, setTip] = useState<{ itemId: string; left: number; bottom: number } | null>(null);
  useEffect(() => {
    if (!tip) return;
    const hide = () => setTip(null);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [tip]);
  const showTip = (button: HTMLButtonElement, itemId: string) => {
    const zoom = pageZoom();
    const rect = button.getBoundingClientRect();
    const width = window.innerWidth / zoom;
    setTip({ itemId, left: Math.max(8, Math.min(rect.left / zoom, width - 140)), bottom: window.innerHeight / zoom - rect.top / zoom + 4 });
  };
  const isUnplaced = (tile: SeibanShelfTile) => !tile.placed && !tile.item.isCompleted;
  const isVisible = (tile: SeibanShelfTile) => !remaining || tile.blinking || (remainingUnplacedOnly ? isUnplaced(tile) : !tile.item.isCompleted);
  const frameOf = ({ item: { itemId } }: SeibanShelfTile) => ({
    selected: selected.has(itemId), highlighted: highlightedItemId === itemId
  });
  const hasFrame = column.parts.some(part => part.units.some(unit => unit.some(tile => {
    const frame = frameOf(tile);
    return isVisible(tile) && (frame.selected || frame.highlighted);
  })));
  return <div data-shelf-unfocused={!focused ? '' : undefined}
    className="flex w-[228px] shrink-0 flex-col rounded-lg border border-slate-700 bg-slate-950">
    <button type="button" aria-label={column.seiban} aria-pressed={focused}
      onClick={() => onFocus(column.seiban, focused)}
      className={clsx('grid shrink-0 grid-cols-[1fr_auto] gap-x-1.5 rounded-t-[7px] px-1.5 py-0.5 text-left text-slate-950', column.color,
        focused && 'ring-inset ring-2 ring-white')}>
      <b className={clsx('font-mono text-lg font-extrabold leading-[22px]', hasFrame && clsx(column.color, 'relative z-[2] -mx-2 -my-[3px] justify-self-start motion-safe:animate-seiban-float-blink -translate-x-0.5 -translate-y-[3px] rounded-md border border-white/70 px-2 py-0.5 shadow-[3px_4px_0_-1px_rgba(15,23,42,.35),4px_6px_10px_rgba(0,0,0,.6)]'))}>{column.seiban}</b><span className="self-center font-mono text-sm font-extrabold">{column.placed}/{column.total}</span>
      <span className="truncate text-xs font-bold">{column.model}</span><span className={clsx('text-right font-mono text-xs font-bold', column.late && 'rounded bg-rose-400 px-1 text-white')}>{column.due ? dayLabel(dateToDay(column.due)) : ''}</span>
    </button>
    <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-1 pb-1 pt-0.5">
      {column.parts.map(part => {
        const units = part.units.map(connected => ({ connected, visible: connected.filter(isVisible) })).filter(unit => unit.visible.length);
        if (!units.length) return null;
        const unplaced = part.units.flat().filter(isUnplaced).map(tile => tile.item.itemId);
        const first = enteredOnly ? unplaced[0] : undefined;
        const dragPart = onPartPointerDown
          ? (event: PointerEvent<HTMLButtonElement>) => onPartPointerDown(event, column, part)
          : first ? (event: PointerEvent<HTMLButtonElement>) => startDrag(event, first, true) : undefined;
        const completedAfter = units.flatMap(unit => unit.visible).find(tile => tile.item.isCompleted && tile.item.completionSource !== 'import' && selected.has(tile.item.itemId));
        const placeAfter = showPlaceButton ? units.flatMap(unit => unit.visible).filter(tile => selected.has(tile.item.itemId)).at(-1) : undefined;
        return <div key={part.key} className="flex flex-col gap-[3px]">
          <button type="button" onClick={() => toggle(unplaced)}
            onPointerDown={dragPart}
            onPointerMove={dragPart ? moveDrag : undefined} onPointerUp={dragPart ? endDrag : undefined}
            onPointerCancel={dragPart ? cancelDrag : undefined} onLostPointerCapture={dragPart ? clearDrag : undefined}
            className={clsx('grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-1.5 text-left text-slate-200', dragPart && 'cursor-grab select-none', dragPart && (onPartPointerDown ? 'touch-pan-y' : 'touch-none'))}>
            <b className="min-w-0 text-sm leading-tight [overflow-wrap:anywhere]">{part.name}</b>
            <span className="col-span-2 row-start-2 font-mono text-xs text-slate-400">{part.code}</span>
            <span className="col-start-2 row-start-1 font-mono text-xs font-bold text-slate-400">×{part.quantity ?? '—'}</span>
          </button>
          <div className="flex flex-wrap gap-1">
            {units.map(({ visible, connected }) => <Fragment key={connected[0]!.item.itemId}><div className="flex gap-px">
              {visible.map(tile => {
                const index = connected.indexOf(tile);
                const frame = frameOf(tile);
                const color = operationSplitColor(column.color, index);
                const done = tile.item.isCompleted;
                const completedAt = done && tile.item.completedAt ? Date.parse(tile.item.completedAt) : NaN;
                const hasTime = Number.isFinite(completedAt);
                const visibleTip = hasTime && tip?.itemId === tile.item.itemId ? tip : null;
                return <Fragment key={tile.item.itemId}><button type="button" data-testid={`planning-shelf-tile-${tile.item.itemId}`}
                  aria-label={`${part.name || part.code} ${tile.item.itemId} ${tile.resource ?? '—'}`} aria-pressed={frame.selected}
                  aria-describedby={visibleTip ? tooltipId : undefined}
                  data-highlighted={frame.highlighted ? '' : undefined}
                  onPointerEnter={hasTime ? event => { if (event.pointerType !== 'touch') showTip(event.currentTarget, tile.item.itemId); } : undefined}
                  onPointerLeave={hasTime ? () => setTip(null) : undefined}
                  onFocus={hasTime ? event => { if (event.currentTarget.matches(':focus-visible')) showTip(event.currentTarget, tile.item.itemId); } : undefined}
                  onBlur={hasTime ? () => setTip(null) : undefined}
                  onPointerDown={dragPart && onPartPointerDown ? dragPart : event => startDrag(event, tile.item.itemId)} onPointerMove={moveDrag} onPointerUp={endDrag}
                  onPointerCancel={cancelDrag} onLostPointerCapture={clearDrag}
                  onContextMenu={event => event.preventDefault()}
                  onClick={() => clickTile(tile.item.itemId)}
                  className={clsx('relative grid h-[18px] shrink-0 select-none place-items-center rounded-[5px] font-mono text-xs font-extrabold',
                    onPartPointerDown ? 'touch-pan-y' : 'touch-none',
                    connected.length > 1 ? 'w-[30px]' : 'w-11', visible.length > 1 && 'first:rounded-r-none last:rounded-l-none [&:not(:first-child):not(:last-child)]:rounded-none',
                    !tile.placed && !done && 'border-2 border-dashed', tile.placed && !done && tile.item.waitingForPair && 'opacity-[.45]',
                    tile.blinking && 'before:pointer-events-none before:absolute before:-inset-[3px] before:rounded-[7px] before:border-2 before:border-[#22c55e] before:shadow-[0_0_4px_#22c55e80] motion-safe:before:animate-day-goal-beacon',
                    tile.blinking && pauseBlink && 'before:![animation-play-state:paused]',
                    frame.selected && 'z-[1] ring-[3px] ring-white',
                    frame.highlighted && 'after:pointer-events-none after:absolute after:-inset-[5px] after:rounded-[7px] after:border-2 after:border-white')}
                  style={done ? { background: tile.item.completionSource === 'import' ? GANTT_IMPORT_HATCH : '#475569', color: '#cbd5e1' } : { background: tile.placed ? tile.late ? '#fb7185' : color : 'transparent',
                    borderColor: color, color: tile.late ? tile.placed ? '#fff' : '#fb7185' : tile.placed ? '#020617' : color }}>{tile.resource ?? '—'}</button>
                  {visibleTip && createPortal(<span id={tooltipId} role="tooltip" style={{ left: visibleTip.left, bottom: visibleTip.bottom }}
                    className="pointer-events-none fixed z-[110] whitespace-nowrap rounded border border-slate-600 bg-slate-950 px-1.5 py-0.5 text-xs tabular-nums text-white shadow-md">
                    {COMPLETED_AT_FORMAT.format(completedAt)}
                  </span>, document.body)}</Fragment>;
              })}
            </div>{completedAfter && visible.includes(completedAfter) &&
              <PlanningBoardCompletionButton item={completedAfter.item} onToggle={onToggleCompletion} disabled={completionDisabled} className="-my-[5px]" />}
            {placeAfter && visible.includes(placeAfter) && <button type="button" data-testid="planning-shelf-place-button" aria-label="選んだ片を矢印の先へ置く"
              onClick={placeSelected} className="grid h-[18px] w-7 shrink-0 place-items-center rounded-[5px] border border-slate-500 bg-slate-700 text-white">
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 13 C3 8 6 5 12 4" /><path d="M8 2.5 L12.5 4 L10.5 8.5" /></svg>
            </button>}</Fragment>)}
          </div>
        </div>;
      })}
    </div>
  </div>;
});
