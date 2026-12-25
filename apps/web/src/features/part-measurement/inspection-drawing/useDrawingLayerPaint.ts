import { useCallback, useRef } from 'react';

import {
  drawingInverseScale, TABLET_DRAWING_LIVE_INVERSE_STEP, TABLET_DRAWING_RELAYER_RATIO
} from './tabletInspectionDrawingGesture';

import type { DrawingView } from './tabletInspectionDrawingGesture';

/** 最初に拡大した瞬間に止まらないよう、元の大きさの画像を先に用意する。 */
export function prepareDrawingZoom(image: HTMLImageElement) {
  // 用意できなくても(画像の差し替えで中断されたときなど)、拡大したときに用意されるので表示には困らない。
  image.decode?.().catch(() => undefined);
}

export function useDrawingLayerPaint() {
  const layerRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const painted = useRef<DrawingView | null>(null);
  const rasterScale = useRef<number | null>(null);
  const inverse = useRef<ReturnType<typeof drawingInverseScale> | null>(null);

  const paintView = useCallback((view: DrawingView, live = false) => {
    const layer = layerRef.current;
    if (!layer) return;
    // Own GPU layers only while fingers move, so the drawing is redrawn sharp at the final zoom.
    // Markers and lines get a layer of their own, so resizing them does not redraw the drawing image.
    // The layer's white background keeps Chrome from treating it as a bare image and redrawing it mid-zoom.
    // A layer keeps the detail of the zoom it was made at; after zooming far out, drop it for one frame so it is remade coarser.
    const keep = live && !(rasterScale.current && view.scale < rasterScale.current * TABLET_DRAWING_RELAYER_RATIO);
    rasterScale.current = keep ? rasterScale.current ?? view.scale : null;
    for (const style of [layer.style, overlayRef.current?.style]) {
      if (keep) style?.setProperty('will-change', 'transform');
      else style?.removeProperty('will-change');
    }
    overlayRef.current?.toggleAttribute('data-drawing-live', keep);
    if (painted.current?.x !== view.x || painted.current.y !== view.y || painted.current.scale !== view.scale) {
      layer.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
      painted.current = view;
    }
    const next = drawingInverseScale(inverse.current, view.scale, live ? TABLET_DRAWING_LIVE_INVERSE_STEP : 0);
    if (next !== inverse.current) layer.style.setProperty('--drawing-inverse-scale', String(next.inverse));
    inverse.current = next;
  }, []);

  const dropLayers = useCallback(() => {
    rasterScale.current = null;
    layerRef.current?.style.removeProperty('will-change');
    overlayRef.current?.style.removeProperty('will-change');
    overlayRef.current?.removeAttribute('data-drawing-live');
  }, []);

  return { layerRef, overlayRef, paintView, dropLayers };
}
