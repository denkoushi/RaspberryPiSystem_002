import clsx from 'clsx';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import { formatInspectionDrawingToleranceDisplay } from './inspection-drawing/inspectionDrawingToleranceDisplay';
import { formatInspectionDrawingPointDisplayName } from './inspection-drawing/measurementPointSupplement';
import { createSelfInspectionFingerGesture } from './selfInspectionFingerGesture';
import { buildSelfInspectionFingerValues, type FingerValue } from './selfInspectionFingerValues';
import { useSelfInspectionHandCamera } from './useSelfInspectionHandCamera';

import type { InspectionDrawingPoint } from './inspection-drawing/types';
import type { PartMeasurementTemplateItemDto } from './types';

type Props = {
  point: InspectionDrawingPoint;
  item: PartMeasurementTemplateItemDto;
  onCommit: (value: string, confirmed: boolean) => void;
  onStop: () => void;
};

export function SelfInspectionFingerInput({ point, item, onCommit, onStop }: Props) {
  const cursor = useRef<HTMLDivElement>(null);
  const hideTimer = useRef(0);
  const closeTimer = useRef(0);
  const gesture = useMemo(createSelfInspectionFingerGesture, []);
  const [board, setBoard] = useState<{ pointId: string; armed?: string } | null>(null);
  const hovered = useRef<HTMLElement | null>(null);
  const open = board?.pointId === point.id;
  const rows = useMemo(() => open ? buildSelfInspectionFingerValues(point, item) : [], [open, point, item]);
  const judgement = item.valueKind === 'judgement';

  function setHoveredTile(target: HTMLElement | null) {
    if (hovered.current === target) return;
    hovered.current?.removeAttribute('data-hover');
    target?.setAttribute('data-hover', '');
    hovered.current = target;
  }

  useLayoutEffect(() => {
    if (!open || !rows.length) {
      setBoard(null);
      setHoveredTile(null);
    }
  }, [open, rows.length]);

  // 印はカメラのコマ(最大30回/秒、暗いともっと少ない)の間を、画面の描き直しごとに短く埋める。
  // ならし自体は判定側(One Euro)で1回だけ行い、ここでは遅れを足さない。
  const aim = useRef<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    let shown: { x: number; y: number } | null = null;
    let last = performance.now();
    let request = requestAnimationFrame(function step(now) {
      const target = aim.current;
      if (target && cursor.current) {
        const a = 1 - Math.exp(-(now - last) / 18);
        shown = shown ? { x: shown.x + (target.x - shown.x) * a, y: shown.y + (target.y - shown.y) * a } : target;
        cursor.current.style.transform = `translate(${shown.x}px, ${shown.y}px) scale(${cursor.current.dataset.pinching ? 0.7 : 1})`;
      }
      last = now;
      request = requestAnimationFrame(step);
    });
    return () => {
      cancelAnimationFrame(request);
      window.clearTimeout(hideTimer.current);
      window.clearTimeout(closeTimer.current);
    };
  }, []);

  const { videoRef, canvasRef } = useSelfInspectionHandCamera((result) => {
    const hit = gesture(result, performance.now(), open);
    if (!hit || !cursor.current) return;
    window.clearTimeout(hideTimer.current);
    window.clearTimeout(closeTimer.current);
    hideTimer.current = window.setTimeout(() => {
      if (cursor.current) cursor.current.hidden = true;
      setHoveredTile(null);
    }, 400);
    closeTimer.current = window.setTimeout(() => setBoard(null), 4000);

    cursor.current.hidden = false;
    aim.current = { x: hit.x, y: hit.y };
    if (hit.pinching) cursor.current.dataset.pinching = '';
    else delete cursor.current.dataset.pinching;
    cursor.current.style.backgroundColor = hit.pinching ? '#38bdf8' : 'rgb(56 189 248 / 25%)';

    if (!open) {
      if (hit.openBoard) setBoard({ pointId: point.id });
      return;
    }

    const value = hit.target?.dataset.fingerValue ?? null;
    setHoveredTile(hit.target ?? null);
    if (!hit.pinchStart || value === null) return;
    const tile = rows.flatMap((row) => row.values).find((candidate) => candidate.value === value);
    if (!tile) return;
    if (tile.outOfTolerance && board.armed !== value) {
      setBoard({ pointId: point.id, armed: value });
      return;
    }
    setBoard(null);
    onCommit(value, tile.outOfTolerance);
  }, onStop);

  const armed = board?.armed;
  const tiles = useMemo(() => {
    function renderTile(tile: FingerValue) {
      const red = tile.outOfTolerance || tile.value === 'FAIL';
      return (
        <div
          key={tile.value}
          data-finger-value={tile.value}
          style={{ gridColumn: tile.column, gridRow: 1 }}
          className={clsx(
            'grid min-h-0 place-items-center overflow-hidden rounded-md border font-bold leading-none',
            tile.nominal && 'border-2 !border-slate-400',
            armed === tile.value && 'outline outline-4 outline-offset-2 outline-red-500',
            'data-[hover]:scale-105',
            red
              ? 'border-red-900 bg-[#3b1219] text-red-300 data-[hover]:border-red-500 data-[hover]:bg-red-500 data-[hover]:text-white'
              : 'border-slate-700 bg-slate-800 data-[hover]:border-sky-400 data-[hover]:bg-sky-400 data-[hover]:text-slate-900'
          )}
        >
          {tile.label}
        </div>
      );
    }

    return rows.map((row) => (
      <div
        key={row.prefix}
        className={clsx('grid min-h-0', judgement
          ? 'grid-cols-2 gap-3 text-[56px]'
          : 'grid-cols-[1fr_repeat(10,minmax(0,1fr))] gap-1.5')}
        style={judgement ? undefined : { fontSize: `min(2cqw, ${75 / rows.length}cqh, 28px)` }}
      >
        {!judgement && <b className="grid min-h-0 place-items-center text-white/70">{row.prefix}</b>}
        {row.values.map(renderTile)}
      </div>
    ));
  }, [rows, armed, judgement]);

  return (
    <>
      {open && rows.length > 0 && (
        <div className="absolute inset-2 z-20 flex flex-col gap-2 rounded-lg border-2 border-sky-400 bg-[#0b1222]/[.96] p-2.5">
          <div className="flex items-baseline gap-3 text-lg font-bold">
            {formatInspectionDrawingPointDisplayName(point)}（No.{point.markerNo}）
            {!judgement && <span className="text-sm font-normal text-white/70">{formatInspectionDrawingToleranceDisplay(point)}</span>}
          </div>
          <div
            className="grid min-h-0 flex-1 [container-type:size]"
            style={{ gridTemplateRows: `repeat(${rows.length},minmax(0,1fr))`, gap: rows.length > 12 ? 2 : 6 }}
          >
            {tiles}
          </div>
        </div>
      )}
      <div className={clsx(
        'pointer-events-none absolute bottom-2 right-2 z-30 overflow-hidden rounded-md border border-slate-700 bg-black',
        open ? 'w-[110px] opacity-50' : 'w-[200px]'
      )}>
        <video ref={videoRef} muted playsInline className="block w-full -scale-x-100" />
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full -scale-x-100" />
      </div>
      <div
        ref={cursor}
        hidden
        className="pointer-events-none fixed left-0 top-0 z-50 -ml-3.5 -mt-3.5 size-7 rounded-full border-[3px] border-sky-400 will-change-transform"
      />
    </>
  );
}
