import clsx from 'clsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { operationSplitColor } from '../kiosk/grindingPlanningBoard/gantt/planningBoardSeibanColor';
import {
  Chevron, EMPTY_SELECTED, filterShelfColumns, SCROLL_BUTTON_CLASS, ShelfSearch
} from '../kiosk/grindingPlanningBoard/gantt/PlanningBoardSeibanShelf';
import { PlanningBoardSeibanShelfColumn } from '../kiosk/grindingPlanningBoard/gantt/PlanningBoardSeibanShelfColumn';
import { SHELF_COLUMN_STRIDE, usePlanningBoardShelfWindow } from '../kiosk/grindingPlanningBoard/gantt/usePlanningBoardShelfWindow';
import { pageZoom } from '../kiosk/grindingPlanningBoard/pageZoom';

import { partCaption } from './palletTrackingDraw';
import { usePalletShelfColumns } from './usePalletShelfColumns';

import type { ShelfCategory } from './usePalletShelfColumns';
import type { PalletPartInput, PalletPartLink } from '../../api/client';
import type { ShelfSearchMode } from '../kiosk/grindingPlanningBoard/gantt/PlanningBoardSeibanShelf';
import type { SeibanShelfColumn, SeibanShelfPart } from '../kiosk/grindingPlanningBoard/gantt/planningBoardSeibanShelfData';
import type { PointerEvent } from 'react';

type Props = {
  links?: PalletPartLink[];
  onClose: () => void;
  hitAt: (x: number, y: number) => string | null;
  onHover: (id: string | null) => void;
  onDrop: (input: PalletPartInput) => void;
  onRemove: (id: string) => void;
};

type Drag = {
  pointerId: number;
  x: number;
  y: number;
  active: boolean;
  part: Omit<PalletPartInput, 'objectId'>;
};

const noop = () => undefined;
const switchClass = 'flex h-[30px] shrink-0 overflow-hidden rounded-lg border border-slate-600';
const optionClass = (on: boolean) => clsx('px-3 text-sm font-bold', on ? 'bg-slate-200 text-slate-950' : 'text-slate-400');

export function PalletSeibanShelf({ links, onClose, hitAt, onHover, onDrop, onRemove }: Props) {
  const [category, setCategory] = useState<ShelfCategory>('grinding');
  const [remaining, setRemaining] = useState(false);
  const [mode, setMode] = useState<ShelfSearchMode>('製番');
  const [search, setSearch] = useState('');
  const [focus, setFocus] = useState<string | null>(null);
  const { columns, failed } = usePalletShelfColumns(category);
  const visible = useMemo(() => {
    const results = filterShelfColumns(columns, remaining, mode, search, true);
    const focused = results.find(column => column.seiban === focus);
    return focused ? [focused] : results;
  }, [columns, remaining, mode, search, focus]);
  const { viewport, range, scrollPage } = usePlanningBoardShelfWindow(visible, true, focus, null, null);
  const start = Math.min(range.start, visible.length);
  const toggleFocus = useCallback((seiban: string, focused: boolean) => setFocus(focused ? null : seiban), []);

  const drag = useRef<Drag | null>(null);
  const [ghost, setGhost] = useState<{ x: number; y: number; part: Drag['part'] } | null>(null);
  const clear = useCallback(() => {
    drag.current = null;
    setGhost(null);
    onHover(null);
  }, [onHover]);
  useEffect(() => {
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('blur', clear);
      onHover(null);
    };
  }, [clear, onHover]);

  const begin = useCallback((event: PointerEvent<HTMLButtonElement>, column: SeibanShelfColumn, part: SeibanShelfPart) => {
    if (event.button !== 0 || !event.isPrimary || drag.current || !viewport.current) return;
    viewport.current.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId, x: event.clientX, y: event.clientY, active: false,
      part: { partKey: part.key, partName: part.name.trim() || part.code, seiban: column.seiban, color: operationSplitColor(column.color, 0) }
    };
  }, [viewport]);
  const move = ({ pointerId, pointerType, clientX: x, clientY: y }: PointerEvent) => {
    const current = drag.current;
    if (!current || current.pointerId !== pointerId) return;
    if (!current.active) {
      const dx = Math.abs(x - current.x);
      const dy = Math.abs(y - current.y);
      // タッチでは縦送りをブラウザに任せ、横に引いてからドラッグする。
      if (pointerType === 'touch' ? dx < 12 || dx <= dy : Math.hypot(dx, dy) < 6) return;
    }
    current.active = true;
    const zoom = pageZoom();
    setGhost({ x: x / zoom + 10, y: y / zoom - 34, part: current.part });
    onHover(hitAt(x, y));
  };
  const end = (event: PointerEvent) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const objectId = current.active ? hitAt(event.clientX, event.clientY) : null;
    clear();
    if (objectId) onDrop({ ...current.part, objectId });
  };
  const cancel = (event: PointerEvent) => {
    if (drag.current?.pointerId === event.pointerId) clear();
  };

  return <section className="flex min-h-0 shrink-0 flex-col rounded-lg border border-slate-700 bg-slate-900">
    <div className="flex h-[34px] items-center gap-1.5 overflow-x-auto border-b border-slate-700 px-1 [scrollbar-width:none]">
      <button type="button" aria-label="製番の棚を畳む" onClick={onClose} className={clsx(SCROLL_BUTTON_CLASS, 'shrink-0')}><Chevron direction="down" /></button>
      <div className="flex shrink-0 gap-1">
        <button type="button" aria-label="製番の棚を左へ送る" disabled={!range.canScrollLeft} onClick={() => scrollPage(-1, 'instant')} className={SCROLL_BUTTON_CLASS}><Chevron direction="left" /></button>
        <button type="button" aria-label="製番の棚を右へ送る" disabled={!range.canScrollRight} onClick={() => scrollPage(1, 'instant')} className={SCROLL_BUTTON_CLASS}><Chevron direction="right" /></button>
      </div>
      <div className={switchClass}>
        {(['grinding', 'cutting'] as const).map(value => <button key={value} type="button" aria-pressed={category === value}
          className={optionClass(category === value)} onClick={() => { setFocus(null); setCategory(value); }}>
          {value === 'grinding' ? '研削' : '切削'}
        </button>)}
      </div>
      {links?.map(link => {
        const caption = partCaption(link, links);
        return <span key={link.id} className="inline-flex h-[30px] shrink-0 items-center gap-2 rounded-full bg-white px-1 text-[15px] font-extrabold text-slate-950">
          <span className="rounded-full px-2 font-mono" style={{ background: link.color }}>{link.seiban}</span><span className="max-w-64 truncate">{caption}</span>
          <button type="button" aria-label={`${link.seiban} ${caption}を外す`} onClick={() => onRemove(link.id)}
            className="h-6 w-6 rounded-full bg-slate-950 text-white">✕</button>
        </span>;
      })}
      <ShelfSearch searchMode={mode} setSearchMode={setMode} searchValue={search} changeSearchValue={value => { setFocus(null); setSearch(value); }} />
      {failed && <span role="alert" className="shrink-0 text-rose-300">製番の取得に失敗しました</span>}
      <div className={clsx(switchClass, 'ml-auto')}>
        {[false, true].map(rest => <button key={String(rest)} type="button" aria-pressed={remaining === rest}
          onClick={() => setRemaining(rest)} className={optionClass(remaining === rest)}>{rest ? '残り' : 'すべて'}</button>)}
      </div>
    </div>
    <div ref={viewport} role="group" aria-label="製番の棚" onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} onLostPointerCapture={cancel}
      className="flex h-[min(380px,35dvh)] min-h-0 gap-1 overflow-x-auto overflow-y-hidden p-1">
      {start > 0 && <div aria-hidden="true" className="shrink-0" style={{ width: start * SHELF_COLUMN_STRIDE - 4 }} />}
      {visible.slice(start, range.end).map(column => <PlanningBoardSeibanShelfColumn key={column.seiban}
        column={column} remaining={remaining} remainingUnplacedOnly focused={focus === column.seiban} onFocus={toggleFocus}
        onPartPointerDown={begin} selected={EMPTY_SELECTED} highlightedItemId={null}
        completionDisabled showPlaceButton={false} placeSelected={noop} toggle={noop} clickTile={noop} onToggleCompletion={noop}
        startDrag={noop} moveDrag={noop} endDrag={noop} clearDrag={noop} cancelDrag={noop} />)}
      {range.end < visible.length && <div aria-hidden="true" className="shrink-0" style={{ width: (visible.length - range.end) * SHELF_COLUMN_STRIDE - 4 }} />}
    </div>
    {ghost && createPortal(<span className="pointer-events-none fixed z-[200] inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-white/70 px-2 py-0.5 text-[17px] font-extrabold text-slate-950 shadow-lg"
      style={{ left: ghost.x, top: ghost.y, background: ghost.part.color }}>
      <b className="font-mono">{ghost.part.seiban}</b>{ghost.part.partName}
    </span>, document.body)}
  </section>;
}
