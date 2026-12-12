import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import {
  constrainDrawingView,
  drawingInverseScale,
  drawingRatiosAt,
  fitDrawingView,
  focusDrawingView,
  measureDrawingPinch,
  pinchDrawingView,
  resizeDrawingView,
  resolveDrawingGesture,
  TABLET_DRAWING_HOLD_MS,
  TABLET_DRAWING_LIVE_INVERSE_STEP,
  TABLET_DRAWING_RELAYER_RATIO
} from './tabletInspectionDrawingGesture';

import type {
  DrawingBounds, DrawingDrag, DrawingGesture, DrawingPosition, DrawingRatios, DrawingView
} from './tabletInspectionDrawingGesture';
import type { PointerEvent } from 'react';

export type TabletDrawingTarget = {
  element: HTMLElement;
  drag?: DrawingDrag;
  lift?: boolean;
  onTap?: () => void;
  onDrop?: (ratios: DrawingRatios) => void;
};

type Session = {
  contacts: Map<number, DrawingPosition>;
  origin: DrawingPosition;
  start: DrawingPosition;
  startView: DrawingView;
  view: DrawingView;
  phase: DrawingGesture;
  startedAt: number;
  movement: number;
  target: TabletDrawingTarget | null;
  preview: DrawingRatios | null;
  holdTimer?: number;
  pinch?: ReturnType<typeof measureDrawingPinch>;
  cancelled?: boolean;
};

function measureContacts(contacts: Session['contacts']) {
  const [first, second] = contacts.values();
  return measureDrawingPinch(first, second);
}

function clearHold(session: Session) {
  window.clearTimeout(session.holdTimer);
  session.holdTimer = undefined;
}

function restoreTarget(session: Session) {
  const style = session.target?.element.style;
  style?.removeProperty('--drag-x');
  style?.removeProperty('--drag-y');
  style?.removeProperty('z-index');
  session.preview = null;
}

export function useTabletInspectionDrawingGesture(
  bounds: DrawingBounds | null,
  resolveTarget: (element: HTMLElement) => TabletDrawingTarget | null,
  onImageTap: (ratios: DrawingRatios) => void
) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<DrawingView | null>(null);
  const previousBounds = useRef<DrawingBounds | null>(null);
  const [committedView, setCommittedView] = useState<DrawingView | null>(null);
  const painted = useRef<DrawingView | null>(null);
  const rasterScale = useRef<number | null>(null);
  const inverse = useRef<ReturnType<typeof drawingInverseScale> | null>(null);
  const session = useRef<Session | null>(null);
  const frame = useRef<number | null>(null);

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

  const schedulePaint = () => {
    if (frame.current !== null) return;
    frame.current = window.requestAnimationFrame(() => {
      frame.current = null;
      const current = session.current;
      if (!current) return;
      paintView(current.view, current.phase === 'pan' || current.phase === 'pinch');
      if (!current.preview || !current.target) return;
      const style = current.target.element.style;
      style.setProperty('--drag-x', `${current.preview.xRatio * 100}%`);
      style.setProperty('--drag-y', `${current.preview.yRatio * 100}%`);
      style.zIndex = '25';
    });
  };

  const clearSession = useCallback(() => {
    if (frame.current !== null) window.cancelAnimationFrame(frame.current);
    frame.current = null;
    rasterScale.current = null;
    layerRef.current?.style.removeProperty('will-change');
    overlayRef.current?.style.removeProperty('will-change');
    overlayRef.current?.removeAttribute('data-drawing-live');
    const current = session.current;
    session.current = null;
    if (!current) return;
    clearHold(current);
    restoreTarget(current);
    const viewport = viewportRef.current;
    for (const id of current.contacts.keys()) {
      if (viewport?.hasPointerCapture?.(id)) viewport.releasePointerCapture(id);
    }
  }, []);

  const commitView = useCallback((view: DrawingView) => {
    viewRef.current = view;
    setCommittedView(view);
  }, []);

  useLayoutEffect(() => {
    const previous = previousBounds.current;
    const current = viewRef.current;
    previousBounds.current = bounds;
    if (bounds) commitView(previous && current
      ? resizeDrawingView(current, previous, bounds) : fitDrawingView(bounds, 'height'));
    return clearSession;
  }, [bounds, clearSession, commitView]);

  useLayoutEffect(() => {
    if (committedView) paintView(committedView);
  }, [committedView, paintView]);

  const fitToWhole = useCallback(() => {
    if (!bounds) return;
    clearSession();
    commitView(fitDrawingView(bounds, 'whole'));
  }, [bounds, clearSession, commitView]);

  const focusOnPoint = useCallback((point: DrawingRatios) => {
    if (!bounds || !viewRef.current) return;
    clearSession();
    commitView(focusDrawingView(viewRef.current, point, bounds));
  }, [bounds, clearSession, commitView]);

  const previewDrag = (current: Session, position: DrawingPosition) => {
    if (!bounds || !current.target) return;
    const y = current.target.lift ? Math.max(16, position.y - 44) : position.y;
    current.preview = drawingRatiosAt({ x: position.x, y }, current.view, bounds.image, true);
    schedulePaint();
  };

  const beginPinch = (current: Session) => {
    clearHold(current);
    restoreTarget(current);
    current.target = null;
    current.startView = current.view;
    current.pinch = measureContacts(current.contacts);
    current.phase = resolveDrawingGesture(current.phase, current.contacts.size, current.movement, 0);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const view = viewRef.current;
    if (event.button !== 0 || !bounds || !view) return;
    event.preventDefault();
    const existing = session.current;
    if (existing) {
      existing.contacts.set(event.pointerId, { x: event.clientX - existing.origin.x, y: event.clientY - existing.origin.y });
      if (!existing.cancelled && existing.contacts.size === 2) beginPinch(existing);
    } else {
      const { left, top } = event.currentTarget.getBoundingClientRect();
      const start = { x: event.clientX - left, y: event.clientY - top };
      const element = event.target instanceof Element ? event.target.closest('[data-tablet-drawing-hit]') : null;
      const target = element instanceof HTMLElement ? resolveTarget(element) : null;
      const current: Session = {
        contacts: new Map([[event.pointerId, start]]), origin: { x: left, y: top },
        start, startView: view, view, phase: 'tap', startedAt: performance.now(), movement: 0, target, preview: null
      };
      session.current = current;
      if (target?.drag === 'hold') {
        current.holdTimer = window.setTimeout(() => {
          current.phase = resolveDrawingGesture(current.phase, current.contacts.size, current.movement, TABLET_DRAWING_HOLD_MS, target.drag);
          if (current.phase === 'drag') previewDrag(current, current.contacts.get(event.pointerId) ?? start);
        }, TABLET_DRAWING_HOLD_MS);
      }
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = session.current;
    if (!bounds || !current || current.cancelled || !current.contacts.has(event.pointerId)) return;
    const position = { x: event.clientX - current.origin.x, y: event.clientY - current.origin.y };
    current.contacts.set(event.pointerId, position);
    if (current.phase === 'pinch' && current.pinch) {
      if (current.pinch.distance === 0) {
        current.pinch = measureContacts(current.contacts);
        return;
      }
      current.view = pinchDrawingView(current.startView, current.pinch, measureContacts(current.contacts), bounds);
      schedulePaint();
      return;
    }
    const x = position.x - current.start.x;
    const y = position.y - current.start.y;
    current.movement = Math.max(current.movement, Math.hypot(x, y));
    current.phase = resolveDrawingGesture(
      current.phase, current.contacts.size, current.movement, performance.now() - current.startedAt, current.target?.drag
    );
    if (current.phase === 'tap') return;
    clearHold(current);
    if (current.phase === 'drag') previewDrag(current, position);
    if (current.phase === 'pan') {
      current.view = constrainDrawingView({
        ...current.startView, fit: undefined, x: current.startView.x + x, y: current.startView.y + y
      }, bounds);
      schedulePaint();
    }
  };

  const finish = (event: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const current = session.current;
    if (!bounds || !current || !current.contacts.has(event.pointerId)) return;
    if (cancelled) {
      current.cancelled = true;
      restoreTarget(current);
    } else {
      onPointerMove(event);
    }
    const position = current.contacts.get(event.pointerId)!;
    current.contacts.delete(event.pointerId);
    clearHold(current);
    if (current.contacts.size > 0) {
      if (!current.cancelled) {
        if (current.contacts.size >= 2) beginPinch(current);
        else {
          current.phase = resolveDrawingGesture(current.phase, current.contacts.size, current.movement, 0);
          paintView(current.view);
        }
      }
      return;
    }
    const drop = current.preview;
    clearSession();
    if (current.cancelled) {
      paintView(viewRef.current!);
      return;
    }
    if (current.view !== viewRef.current) commitView(current.view);
    const element = current.target?.element;
    const target = element && event.currentTarget.contains(element) ? resolveTarget(element) : null;
    if (current.phase === 'drag') {
      if (drop && current.movement > 0) target?.onDrop?.(drop);
      else target?.onTap?.();
    } else if (current.phase === 'tap') {
      if (element) target?.onTap?.();
      else {
        const ratios = drawingRatiosAt(position, current.view, bounds.image);
        if (ratios) onImageTap(ratios);
      }
    }
  };

  return {
    viewportRef, layerRef, overlayRef, fitToWhole, focusOnPoint,
    pointerHandlers: {
      onPointerDown, onPointerMove,
      onPointerUp: (event: PointerEvent<HTMLDivElement>) => finish(event, false),
      onPointerCancel: (event: PointerEvent<HTMLDivElement>) => finish(event, true),
      onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => finish(event, true)
    }
  };
}
