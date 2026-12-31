import clsx from 'clsx';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useFingerInput } from '../kiosk/finger-pointer/FingerPointer';

import { formatInspectionDrawingToleranceDisplay } from './inspection-drawing/inspectionDrawingToleranceDisplay';
import { formatInspectionDrawingPointDisplayName } from './inspection-drawing/measurementPointSupplement';
import { buildSelfInspectionFingerValues, type FingerRange, type FingerValue } from './selfInspectionFingerValues';

import type { InspectionDrawingPoint } from './inspection-drawing/types';
import type { PartMeasurementTemplateItemDto } from './types';

type Props = {
  point?: InspectionDrawingPoint | null;
  item?: PartMeasurementTemplateItemDto | null;
  scopeKey: string;
  blocked: boolean;
  onOpen: () => void;
  onCommit: (value: string, confirmed: boolean) => void;
};

export function SelfInspectionFingerInput({ point, item, scopeKey, blocked, onOpen, onCommit }: Props) {
  const { board: listener } = useFingerInput()!;
  const root = useRef<HTMLDivElement>(null);
  const closeTimer = useRef(0);
  const scope = !blocked && point && item ? `${scopeKey}:${point.id}` : null;
  const [board, setBoard] = useState<{
    openedAt: number;
    range?: FingerRange;
    armed?: { value: string; at: number };
  } | null>(null);
  const open = !!scope && !!board;
  const range = board?.range;
  const rows = useMemo(() => open && point && item ? buildSelfInspectionFingerValues(point, item, range) : [],
    [open, point, item, range]);
  const judgement = item?.valueKind === 'judgement';
  const hovered = useRef<HTMLElement | null>(null);

  function setHoveredTile(target: HTMLElement | null) {
    if (hovered.current === target) return;
    hovered.current?.removeAttribute('data-hover');
    target?.setAttribute('data-hover', '');
    hovered.current = target;
  }

  useLayoutEffect(() => {
    setBoard(null);
    return () => window.clearTimeout(closeTimer.current);
  }, [scope]);

  useLayoutEffect(() => {
    if (!rows.length) setBoard(null);
  }, [rows.length, open]);

  const armed = board?.armed;
  useLayoutEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => {
      setBoard((prev) => prev?.armed === armed ? { ...prev, armed: undefined } : prev);
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [armed]);

  useLayoutEffect(() => {
    if (!scope) return;
    listener.current = {
      scope: `${scope}:${range?.start}:${range?.end}`,
      root: root.current,
      onFrame(hit, now) {
        if (!hit) {
          setHoveredTile(null);
          if (board?.armed) setBoard({ ...board, armed: undefined });
          return;
        }
        window.clearTimeout(closeTimer.current);
        closeTimer.current = window.setTimeout(() => setBoard(null), 4000);
        if (!board) {
          if (hit.openBoard) {
            onOpen();
            setBoard({ openedAt: now });
          }
          return;
        }
        if (hit.closeBoard) {
          setBoard(null);
          return;
        }

        const value = hit.target?.dataset.fingerValue ?? null;
        setHoveredTile(hit.target ?? null);
        const validArm = armed && now - armed.at < 3000 && (value === null || armed.value === value);
        if (armed && !validArm) setBoard({ ...board, armed: undefined });
        if (!hit.pinchStart || hit.pinchAt - board.openedAt <= 300 || value === null) return;
        const tile = rows.flatMap((row) => row.values).find((candidate) => candidate.value === value);
        if (!tile) return;
        if (tile.range) {
          setBoard({ openedAt: now, range: tile.range });
          return;
        }
        if (tile.outOfTolerance && !validArm) {
          setBoard({ ...board, armed: { value, at: now } });
          return;
        }
        setBoard(null);
        onCommit(value, tile.outOfTolerance);
      }
    };
    return () => { listener.current = null; };
  });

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
            tile.range && 'whitespace-pre-line text-center',
            tile.nominal && 'border-2 !border-slate-400',
            armed?.value === tile.value && 'outline outline-4 outline-offset-2 outline-red-500',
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

    const ranges = !!rows[0]?.values[0]?.range;
    return rows.map((row) => (
      <div
        key={row.prefix}
        className={clsx('grid min-h-0', judgement
          ? 'grid-cols-2 gap-3 text-[56px]'
          : ranges ? 'grid-cols-8 gap-1.5' : 'grid-cols-[1fr_repeat(10,minmax(0,1fr))] gap-1.5')}
        style={judgement ? undefined : { fontSize: `min(2cqw, ${75 / rows.length}cqh, 28px)` }}
      >
        {!judgement && !ranges && <b className="grid min-h-0 place-items-center text-white/70">{row.prefix}</b>}
        {row.values.map(renderTile)}
      </div>
    ));
  }, [rows, armed, judgement]);

  return (
    <>
      {open && point && rows.length > 0 && (
        <div ref={root} className="absolute inset-2 z-20 flex flex-col gap-2 rounded-lg border-2 border-sky-400 bg-[#0b1222]/[.96] p-2.5">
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
    </>
  );
}
