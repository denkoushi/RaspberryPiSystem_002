import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';

import { dropHit, nearestHit, prepareCanvas } from './palletTrackingDraw';

import type { Hit } from './palletTrackingDraw';
import type { Ref } from 'react';

export type PalletDropTarget = (clientX: number, clientY: number) => number | null;

type Props = {
  label: string;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => Hit[];
  onPick: (index: number) => void;
  dropRef?: Ref<PalletDropTarget>;
};

export function PalletTrackingCanvas({ label, draw, onPick, dropRef }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hitsRef = useRef<Hit[]>([]);
  const drawRef = useRef(draw);

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    const prepared = canvas && prepareCanvas(canvas);
    if (prepared) hitsRef.current = drawRef.current(prepared.ctx, prepared.w, prepared.h);
  }, []);

  useLayoutEffect(() => {
    drawRef.current = draw;
    paint();
  });

  const hitAt = useCallback((clientX: number, clientY: number, resolve: typeof dropHit) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height || clientX < rect.left || clientX >= rect.right ||
      clientY < rect.top || clientY >= rect.bottom) return null;
    return resolve(hitsRef.current, (clientX - rect.left) * canvas.clientWidth / rect.width,
      (clientY - rect.top) * canvas.clientHeight / rect.height);
  }, []);
  useImperativeHandle(dropRef, () => (x, y) => hitAt(x, y, dropHit), [hitAt]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const observer = new ResizeObserver(paint);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [paint]);

  return (
    <canvas
      ref={canvasRef}
      aria-label={label}
      className="absolute inset-0 block h-full w-full"
      onClick={(e) => {
        const picked = hitAt(e.clientX, e.clientY, nearestHit);
        if (picked !== null) onPick(picked);
      }}
    />
  );
}
