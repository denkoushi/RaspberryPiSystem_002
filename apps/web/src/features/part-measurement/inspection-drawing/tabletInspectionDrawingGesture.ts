import { clampImageMarkerRatio, computeImageContainLayout } from '../../kiosk/image-canvas';

import { shouldConfirmPlacePointFromPointerMovement } from './inspectionDrawingCanvasPointer';
import { clampInspectionDrawingZoom, INSPECTION_DRAWING_ZOOM_MIN } from './inspectionDrawingZoom';

export const TABLET_DRAWING_HOLD_MS = 450;
export const TABLET_DRAWING_RELAYER_RATIO = 0.5;

export type DrawingPosition = { x: number; y: number };
export type DrawingSize = { width: number; height: number };
export type DrawingRatios = { xRatio: number; yRatio: number };
export type DrawingBounds = { image: DrawingSize; viewport: DrawingSize };
export type DrawingView = DrawingPosition & { scale: number; manuallyScaled?: boolean; fit?: 'height' | 'whole' };
export type DrawingDrag = 'hold' | 'move';
export type DrawingGesture = 'tap' | 'pan' | 'drag' | 'pinch' | 'blocked';

export function measureDrawingBounds(viewport: DrawingSize, natural: DrawingSize) {
  const fitted = computeImageContainLayout(viewport.width, viewport.height, natural.width, natural.height);
  return fitted ? { viewport, image: { ...fitted, offsetX: 0, offsetY: 0 } } : null;
}

export function resolveDrawingGesture(
  previous: DrawingGesture, pointers: number, movement: number, elapsed: number, drag?: DrawingDrag
): DrawingGesture {
  if (pointers >= 2) return 'pinch';
  if (previous === 'pinch') return 'blocked';
  if (previous !== 'tap') return previous;
  if (!shouldConfirmPlacePointFromPointerMovement(movement)) return drag === 'move' ? 'drag' : 'pan';
  return drag === 'hold' && elapsed >= TABLET_DRAWING_HOLD_MS ? 'drag' : 'tap';
}

export function constrainDrawingView(view: DrawingView, { image, viewport }: DrawingBounds): DrawingView {
  const offset = (position: number, spare: number) => spare >= 0 ? spare / 2 : Math.min(0, Math.max(spare, position));
  return {
    ...view,
    x: offset(view.x, viewport.width - image.width * view.scale),
    y: offset(view.y, viewport.height - image.height * view.scale)
  };
}

// The layer's untransformed size is the whole-image fit. That fit uses the shared zoom minimum.
export function fitDrawingView(bounds: DrawingBounds, fit: NonNullable<DrawingView['fit']>): DrawingView {
  const scale = fit === 'height' ? bounds.viewport.height / bounds.image.height : 1;
  return constrainDrawingView({
    scale, fit,
    x: (bounds.viewport.width - bounds.image.width * scale) / 2,
    y: (bounds.viewport.height - bounds.image.height * scale) / 2
  }, bounds);
}

export function resizeDrawingView(view: DrawingView, previous: DrawingBounds, next: DrawingBounds): DrawingView {
  if (view.fit) return fitDrawingView(next, view.fit);
  const center = {
    xRatio: (previous.viewport.width / 2 - view.x) / (previous.image.width * view.scale),
    yRatio: (previous.viewport.height / 2 - view.y) / (previous.image.height * view.scale)
  };
  return constrainDrawingView({
    ...view,
    x: next.viewport.width / 2 - center.xRatio * next.image.width * view.scale,
    y: next.viewport.height / 2 - center.yRatio * next.image.height * view.scale
  }, next);
}

export function focusDrawingView(current: DrawingView, point: DrawingRatios, bounds: DrawingBounds): DrawingView {
  const scale = current.manuallyScaled ? Math.max(3, current.scale) : 3;
  return constrainDrawingView({
    scale,
    manuallyScaled: scale > 3,
    x: bounds.viewport.width / 2 - point.xRatio * bounds.image.width * scale,
    y: bounds.viewport.height / 2 - point.yRatio * bounds.image.height * scale
  }, bounds);
}

export function measureDrawingPinch(first: DrawingPosition, second: DrawingPosition) {
  return {
    distance: Math.hypot(first.x - second.x, first.y - second.y),
    center: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 }
  };
}

export function scaleDrawingView(
  view: DrawingView, start: ReturnType<typeof measureDrawingPinch>, end: ReturnType<typeof measureDrawingPinch>
): DrawingView {
  const factor = start.distance > 0 ? end.distance / start.distance : 1;
  const scale = clampInspectionDrawingZoom(view.scale * factor * INSPECTION_DRAWING_ZOOM_MIN) / INSPECTION_DRAWING_ZOOM_MIN;
  const ratio = scale / view.scale;
  return {
    scale,
    manuallyScaled: view.manuallyScaled || scale !== view.scale,
    x: end.center.x - (start.center.x - view.x) * ratio,
    y: end.center.y - (start.center.y - view.y) * ratio
  };
}

export function pinchDrawingView(
  view: DrawingView, start: ReturnType<typeof measureDrawingPinch>, end: ReturnType<typeof measureDrawingPinch>,
  bounds: DrawingBounds
): DrawingView {
  return constrainDrawingView(scaleDrawingView(view, start, end), bounds);
}

export function drawingRatiosAt(
  { x, y }: DrawingPosition, view: DrawingView, image: DrawingSize, clamp = false
): DrawingRatios | null {
  const xRatio = (x - view.x) / (image.width * view.scale);
  const yRatio = (y - view.y) / (image.height * view.scale);
  if (clamp) return { xRatio: clampImageMarkerRatio(xRatio), yRatio: clampImageMarkerRatio(yRatio) };
  return xRatio >= 0 && xRatio <= 1 && yRatio >= 0 && yRatio <= 1 ? { xRatio, yRatio } : null;
}

// While fingers move, marker sizes follow the zoom in coarse steps; each step restyles every marker and redraws the lines.
export const TABLET_DRAWING_LIVE_INVERSE_STEP = Math.log(1.2);

export function drawingInverseScale(
  previous: { scale: number; inverse: number } | null, scale: number, tolerance = 0
) {
  if (previous && (previous.scale === scale || Math.abs(Math.log(scale / previous.scale)) <= tolerance)) return previous;
  return { scale, inverse: 1 / scale };
}
