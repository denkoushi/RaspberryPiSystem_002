import { describe, expect, it } from 'vitest';

import { INSPECTION_DRAWING_ZOOM_MAX, INSPECTION_DRAWING_ZOOM_MIN } from './inspectionDrawingZoom';
import {
  drawingInverseScale,
  TABLET_DRAWING_LIVE_INVERSE_STEP,
  drawingRatiosAt,
  fitDrawingView,
  focusDrawingView,
  measureDrawingBounds,
  measureDrawingPinch,
  pinchDrawingView,
  resizeDrawingView,
  resolveDrawingGesture,
  TABLET_DRAWING_HOLD_MS
} from './tabletInspectionDrawingGesture';

const bounds = measureDrawingBounds({ width: 800, height: 600 }, { width: 4096, height: 2048 })!;
const whole = { x: 0, y: 100, scale: 1 };
const height = { x: -200, y: 0, scale: 1.5 };
const measurePinch = (left: number, right: number, y = 300) =>
  measureDrawingPinch({ x: left, y }, { x: right, y });

describe('tablet drawing gestures', () => {
  it('taps below 10 CSS px and pans from exactly 10 px, even if the finger returns', () => {
    expect(resolveDrawingGesture('tap', 1, 9.99, 0)).toBe('tap');
    expect(resolveDrawingGesture('tap', 1, 10, 0)).toBe('pan');
    expect(resolveDrawingGesture('pan', 1, 0, 0)).toBe('pan');
  });

  it('starts dragging a marker at 450 ms below the threshold and keeps dragging after movement', () => {
    expect(TABLET_DRAWING_HOLD_MS).toBe(450);
    expect(resolveDrawingGesture('tap', 1, 9, 449, 'hold')).toBe('tap');
    expect(resolveDrawingGesture('tap', 1, 9, 450, 'hold')).toBe('drag');
    expect(resolveDrawingGesture('drag', 1, 40, 500, 'hold')).toBe('drag');
    expect(resolveDrawingGesture('tap', 1, 0, 500)).toBe('tap');
  });

  it('pans when a marker moves before the hold interval and never turns that pan into a drag', () => {
    expect(resolveDrawingGesture('tap', 1, 10, 449, 'hold')).toBe('pan');
    expect(resolveDrawingGesture('pan', 1, 10, 500, 'hold')).toBe('pan');
  });

  it('gives two fingers priority and suppresses placement from the last finger lifting', () => {
    expect(resolveDrawingGesture('tap', 2, 0, 0, 'hold')).toBe('pinch');
    expect(resolveDrawingGesture('drag', 2, 0, 500, 'hold')).toBe('pinch');
    expect(resolveDrawingGesture('pinch', 1, 0, 0)).toBe('blocked');
    expect(resolveDrawingGesture('blocked', 1, 0, 0)).toBe('blocked');
  });

  it('scales by the distance ratio and anchors the old midpoint under the moving midpoint', () => {
    const start = measurePinch(350, 450);
    const end = measurePinch(330, 530, 320);
    expect(start).toEqual({ distance: 100, center: { x: 400, y: 300 } });
    expect(end).toEqual({ distance: 200, center: { x: 430, y: 320 } });
    const next = pinchDrawingView(height, start, end, bounds);
    expect(next).toEqual({ x: -770, y: -280, scale: 3, manuallyScaled: true });
    expect(drawingRatiosAt(end.center, next, bounds.image)).toEqual(drawingRatiosAt(start.center, height, bounds.image));
  });

  it('keeps pinch scale within the existing zoom limits after converting from fit units', () => {
    const start = measurePinch(350, 450);
    const zoomOut = pinchDrawingView(height, start, measurePinch(399, 401), bounds);
    const zoomIn = pinchDrawingView(height, start, measurePinch(0, 800), bounds);
    expect(zoomOut.scale * INSPECTION_DRAWING_ZOOM_MIN).toBe(INSPECTION_DRAWING_ZOOM_MIN);
    expect(zoomIn.scale * INSPECTION_DRAWING_ZOOM_MIN).toBe(INSPECTION_DRAWING_ZOOM_MAX);
    expect(zoomOut).toMatchObject(whole);
  });

  it('centers a point at 3x and keeps a higher scale only when the user zoomed in', () => {
    const point = { xRatio: 0.4, yRatio: 0.5 };
    expect(focusDrawingView(height, point, bounds)).toMatchObject({ x: -560, y: -300, scale: 3 });
    const zoomed = pinchDrawingView(height, measurePinch(350, 450), measurePinch(250, 550), bounds);
    expect(focusDrawingView(zoomed, point, bounds)).toMatchObject({ x: -1040, y: -600, scale: 4.5 });
    expect(focusDrawingView({ ...height, scale: 4 }, point, bounds).scale).toBe(3);
  });

  it('fills the viewport height on open and centers the whole drawing on fit', () => {
    expect(fitDrawingView(bounds, 'height')).toEqual({ ...height, fit: 'height' });
    expect(fitDrawingView(bounds, 'whole')).toEqual({ ...whole, fit: 'whole' });
    const tall = measureDrawingBounds({ width: 800, height: 600 }, { width: 512, height: 1024 })!;
    expect(fitDrawingView(tall, 'height')).toMatchObject({ x: 250, y: 0, scale: 1 });
    expect(fitDrawingView(tall, 'whole')).toMatchObject({ x: 250, y: 0, scale: 1 });
  });

  it('keeps the center and manual zoom when the point strip changes the viewport height', () => {
    const nextBounds = measureDrawingBounds({ width: 800, height: 500 }, { width: 4096, height: 2048 })!;
    const current = { x: -1040, y: -600, scale: 4.5, manuallyScaled: true };
    expect(resizeDrawingView(current, bounds, nextBounds)).toEqual({ ...current, y: -650 });
    expect(resizeDrawingView(fitDrawingView(bounds, 'whole'), bounds, nextBounds)).toEqual({ ...whole, y: 50, fit: 'whole' });
  });

  it('reuses the inverse scale on pan and computes a new one when scale changes', () => {
    const initial = drawingInverseScale(null, height.scale);
    expect(initial.inverse).toBe(1 / 1.5);
    expect(drawingInverseScale(initial, { ...height, x: 0 }.scale)).toBe(initial);
    expect(drawingInverseScale(initial, 4)).toEqual({ scale: 4, inverse: 0.25 });
  });

  it('keeps the inverse scale for small live zoom steps and settles exactly afterwards', () => {
    const initial = drawingInverseScale(null, 2);
    expect(drawingInverseScale(initial, 2.3, TABLET_DRAWING_LIVE_INVERSE_STEP)).toBe(initial);
    expect(drawingInverseScale(initial, 1.7, TABLET_DRAWING_LIVE_INVERSE_STEP)).toBe(initial);
    expect(drawingInverseScale(initial, 2.5, TABLET_DRAWING_LIVE_INVERSE_STEP)).toEqual({ scale: 2.5, inverse: 0.4 });
    expect(drawingInverseScale(initial, 2.3)).toEqual({ scale: 2.3, inverse: 1 / 2.3 });
  });
});
