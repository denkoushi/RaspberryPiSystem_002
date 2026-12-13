import { useCallback, useEffect, useRef } from 'react';

import { nearestHit, prepareCanvas } from './palletTrackingDraw';

import type { Hit } from './palletTrackingDraw';

type Props = {
  label: string;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => Hit[];
  onPick: (index: number) => void;
};

export function PalletTrackingCanvas({ label, draw, onPick }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hitsRef = useRef<Hit[]>([]);
  const drawRef = useRef(draw);

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    const prepared = canvas && prepareCanvas(canvas);
    if (prepared) hitsRef.current = drawRef.current(prepared.ctx, prepared.w, prepared.h);
  }, []);

  useEffect(() => {
    drawRef.current = draw;
    paint();
  });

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
        const rect = e.currentTarget.getBoundingClientRect();
        const picked = nearestHit(hitsRef.current, e.clientX - rect.left, e.clientY - rect.top);
        if (picked !== null) onPick(picked);
      }}
    />
  );
}
