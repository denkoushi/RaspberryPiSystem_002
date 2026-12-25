import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TabletInspectionDrawingCanvas } from './TabletInspectionDrawingCanvas';

import type { InspectionDrawingPoint } from './types';
import type { ComponentProps } from 'react';

const point: InspectionDrawingPoint = {
  id: 'point-1', name: '穴径', markerNo: 1, xRatio: 0.25, yRatio: 0.25, nominalRaw: '10',
  upperToleranceRaw: '0.1', lowerToleranceRaw: '-0.1', testValue: '', calloutTipXRatio: 0.6, calloutTipYRatio: 0.5
};

function contact(element: HTMLElement, action: 'down' | 'move' | 'up' | 'cancel', id: number, x: number, y: number) {
  const event = new MouseEvent(`pointer${action}`, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  fireEvent(element, Object.assign(event, { pointerId: id, pointerType: 'touch' }));
}

function setup(options: Partial<ComponentProps<typeof TabletInspectionDrawingCanvas>> = {}) {
  const onRender = vi.fn();
  const callbacks = {
    onAddPoint: vi.fn(), onSelectPoint: vi.fn(), onPointChange: vi.fn(),
    onSetCalloutTip: vi.fn(), onCalloutDimsChange: vi.fn()
  };
  const props = {
    imageUrl: '/drawing.png', points: [point], selectedPointId: point.id,
    mode: 'place' as const, fitGeneration: 0, focusRequest: null, ...callbacks, ...options
  };
  const node = (patch?: Partial<ComponentProps<typeof TabletInspectionDrawingCanvas>>) => (
    <Profiler id="drawing" onRender={onRender}><TabletInspectionDrawingCanvas {...props} {...patch} /></Profiler>
  );
  const { container, rerender } = render(node());
  const viewport = container.querySelector<HTMLDivElement>('[role="presentation"]')!;
  const image = viewport.querySelector('img')!;
  Object.defineProperties(viewport, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
  Object.defineProperties(image, { naturalWidth: { value: 4096 }, naturalHeight: { value: 2048 } });
  fireEvent(window, new Event('resize'));
  fireEvent.load(image);
  onRender.mockClear();
  return {
    viewport, layer: image.parentElement!, marker: screen.getByRole('button', { name: '穴径' }),
    onRender, ...callbacks, update: (patch: Partial<ComponentProps<typeof TabletInspectionDrawingCanvas>>) => rerender(node(patch))
  };
}

describe('TabletInspectionDrawingCanvas', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('prepares the full image on load and keeps showing the drawing when that fails', async () => {
    const { layer } = setup();
    const image = layer.querySelector('img')!;
    const decode = vi.fn().mockRejectedValue(new Error('aborted'));
    Object.assign(image, { decode });
    const transform = layer.style.transform;
    fireEvent.load(image);
    await Promise.resolve();
    expect(decode).toHaveBeenCalledTimes(1);
    expect(layer.style.transform).toBe(transform);
  });

  it('pans from a marker before the hold and paints without rendering or resetting the inverse scale', () => {
    const { viewport, layer, marker, onAddPoint, onSelectPoint, onRender } = setup();
    const setProperty = vi.spyOn(layer.style, 'setProperty');
    contact(marker, 'down', 1, 100, 150);
    contact(viewport, 'move', 1, 120, 150);
    act(() => vi.advanceTimersByTime(480));
    expect(layer.style.transform).toBe('translate(-180px, 0px) scale(1.5)');
    expect(setProperty).not.toHaveBeenCalledWith('--drawing-inverse-scale', expect.anything());
    expect(onRender).not.toHaveBeenCalled();
    contact(viewport, 'up', 1, 120, 150);
    expect(onRender).toHaveBeenCalledTimes(1);
    expect(onSelectPoint).not.toHaveBeenCalled();
    expect(onAddPoint).not.toHaveBeenCalled();
  });

  it('lifts a held marker by 44 screen pixels, commits on release and restores a cancelled drag', () => {
    const { viewport, marker, onPointChange, onRender } = setup();
    contact(marker, 'down', 1, 100, 150);
    act(() => vi.advanceTimersByTime(450));
    contact(viewport, 'move', 1, 160, 250);
    act(() => vi.advanceTimersByTime(20));
    expect(parseFloat(marker.style.getPropertyValue('--drag-y'))).toBeCloseTo(206 / 6);
    expect(onPointChange).not.toHaveBeenCalled();
    expect(onRender).not.toHaveBeenCalled();
    contact(viewport, 'cancel', 1, 160, 250);
    expect(marker.style.getPropertyValue('--drag-y')).toBe('');
    expect(onPointChange).not.toHaveBeenCalled();
    contact(marker, 'down', 2, 100, 150);
    act(() => vi.advanceTimersByTime(450));
    contact(viewport, 'up', 2, 160, 250);
    expect(onPointChange).toHaveBeenCalledWith(point.id, { xRatio: 0.3, yRatio: 206 / 600 });
  });

  it('commits the pinch only after both fingers lift, keeps its scale on focus, and fits the image', () => {
    const { viewport, layer, onAddPoint, onRender, update } = setup();
    contact(viewport, 'down', 1, 350, 300);
    contact(viewport, 'down', 2, 450, 300);
    contact(viewport, 'move', 1, 250, 300);
    contact(viewport, 'move', 2, 550, 300);
    act(() => vi.advanceTimersByTime(20));
    expect(layer.style.transform).toBe('translate(-1400px, -600px) scale(4.5)');
    expect(onRender).not.toHaveBeenCalled();
    contact(viewport, 'up', 1, 250, 300);
    expect(onRender).not.toHaveBeenCalled();
    contact(viewport, 'up', 2, 550, 300);
    expect(onRender).toHaveBeenCalledTimes(1);
    expect(onAddPoint).not.toHaveBeenCalled();
    update({ focusRequest: { pointId: point.id } });
    expect(layer.style.transform).toBe('translate(-500px, -150px) scale(4.5)');
    update({ fitGeneration: 1 });
    expect(layer.style.transform).toBe('translate(0px, 100px) scale(1)');
  });

  it('gives the markers their own layer while fingers move and remakes the layers after zooming far out', () => {
    const { viewport, layer, marker } = setup();
    const overlay = marker.parentElement!;
    contact(viewport, 'down', 1, 350, 300);
    contact(viewport, 'down', 2, 450, 300);
    contact(viewport, 'move', 1, 250, 300);
    contact(viewport, 'move', 2, 550, 300);
    act(() => vi.advanceTimersByTime(20));
    expect(layer.style.willChange).toBe('transform');
    expect(overlay.style.willChange).toBe('transform');
    expect(overlay.hasAttribute('data-drawing-live')).toBe(true);
    contact(viewport, 'move', 1, 360, 300);
    contact(viewport, 'move', 2, 440, 300);
    act(() => vi.advanceTimersByTime(20));
    expect(layer.style.willChange).toBe('');
    expect(overlay.hasAttribute('data-drawing-live')).toBe(false);
    contact(viewport, 'move', 1, 350, 300);
    act(() => vi.advanceTimersByTime(20));
    expect(layer.style.willChange).toBe('transform');
    contact(viewport, 'up', 1, 350, 300);
    contact(viewport, 'up', 2, 440, 300);
    expect(layer.style.willChange).toBe('');
    expect(overlay.style.willChange).toBe('');
    expect(overlay.hasAttribute('data-drawing-live')).toBe(false);
  });

  it('places a point and a callout with one tap and uses two taps for a dimension', () => {
    const { viewport, onAddPoint, onSetCalloutTip, onCalloutDimsChange, update } = setup();
    const tap = (x: number, y: number) => {
      contact(viewport, 'down', 1, x, y);
      contact(viewport, 'up', 1, x, y);
    };
    tap(280, 150);
    expect(onAddPoint).toHaveBeenCalledWith(0.4, 0.25);
    update({ mode: 'callout' });
    tap(280, 150);
    expect(onSetCalloutTip).toHaveBeenCalledWith(0.4, 0.25);
    update({ mode: 'dimX' });
    tap(280, 150);
    expect(onCalloutDimsChange).not.toHaveBeenCalled();
    tap(550, 420);
    expect(onCalloutDimsChange).toHaveBeenCalledWith(point.id, [{
      dir: 'x', baseXRatio: 0.4, baseYRatio: 0.25, offsetRatio: 0.7
    }]);
  });
});
