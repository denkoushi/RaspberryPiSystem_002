import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { TabletSessionDrawing } from './TabletSessionDrawing';

import type { InspectionDrawingPoint } from '../../../features/part-measurement/inspection-drawing/types';

const point = (id: string, markerNo: number, xRatio: number, yRatio: number): InspectionDrawingPoint => ({
  id, name: id, markerNo, xRatio, yRatio, nominalRaw: '10',
  upperToleranceRaw: '0.1', lowerToleranceRaw: '-0.1', testValue: ''
});
const points = [point('穴径', 1, 0.25, 0.25), point('深さ', 2, 0.5, 0.5)];

function contact(element: Element, action: 'down' | 'move' | 'up' | 'cancel', id: number, x: number, y: number) {
  const event = new MouseEvent(`pointer${action}`, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  fireEvent(element, Object.assign(event, { pointerId: id, pointerType: 'touch', isPrimary: id === 1 }));
}

function setup() {
  const onSelect = vi.fn();
  const node = (selected: InspectionDrawingPoint) => (
    <TabletSessionDrawing imageUrl="/drawing.png" points={points} statuses={{}} selected={selected} onSelect={onSelect} />
  );
  const { container, rerender } = render(node(points[0]));
  const image = container.querySelector('img')!;
  Object.defineProperties(image, { naturalWidth: { value: 4096 }, naturalHeight: { value: 2048 } });
  fireEvent.load(image);
  const viewport = container.firstElementChild!;
  const pinchOut = () => {
    contact(viewport, 'down', 1, 300, 300);
    contact(viewport, 'down', 2, 500, 300);
    contact(viewport, 'move', 1, 200, 300);
    contact(viewport, 'move', 2, 600, 300);
  };
  return {
    viewport, layer: image.parentElement!, onSelect, pinchOut, capture: vi.mocked(HTMLElement.prototype.setPointerCapture),
    select: (next: InspectionDrawingPoint) => rerender(node(next))
  };
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
  HTMLElement.prototype.setPointerCapture = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('zooms around the fingers and keeps the zoom after both fingers leave', () => {
  const { viewport, layer, pinchOut } = setup();
  expect(layer.style.transform).toBe('translate(0px, 0px) scale(1.5)');
  pinchOut();
  expect(layer.style.transform).toBe('translate(-400px, -300px) scale(3)');
  contact(viewport, 'up', 2, 600, 300);
  contact(viewport, 'move', 1, 250, 350);
  expect(layer.style.transform).toBe('translate(-400px, -300px) scale(3)');
  contact(viewport, 'up', 1, 250, 350);
  contact(viewport, 'down', 1, 300, 300);
  contact(viewport, 'move', 1, 320, 310);
  contact(viewport, 'up', 1, 320, 310);
  expect(layer.style.transform).toBe('translate(-380px, -290px) scale(3)');
  expect(layer.style.willChange).toBe('');
});

it('stays between the whole drawing and five times', () => {
  const { viewport, layer } = setup();
  contact(viewport, 'down', 1, 399, 300);
  contact(viewport, 'down', 2, 401, 300);
  contact(viewport, 'move', 2, 799, 300);
  expect(layer.style.transform).toContain('scale(5)');
  contact(viewport, 'up', 1, 399, 300);
  contact(viewport, 'up', 2, 799, 300);
  contact(viewport, 'down', 1, 0, 300);
  contact(viewport, 'down', 2, 800, 300);
  contact(viewport, 'move', 2, 10, 300);
  expect(layer.style.transform).toContain('scale(1)');
  contact(viewport, 'up', 2, 10, 300);
  expect(layer.style.transform).toBe('translate(0px, 100px) scale(1)');
});

it('takes over fingers that start on a point instead of selecting it', () => {
  const { viewport, layer, onSelect, capture } = setup();
  const marker = screen.getByRole('button', { name: /穴径/ });
  contact(marker, 'down', 1, 300, 300);
  contact(marker, 'move', 1, 305, 300);
  expect(layer.style.transform).toBe('translate(0px, 0px) scale(1.5)');
  expect(capture).not.toHaveBeenCalled();
  contact(viewport, 'down', 2, 505, 300);
  expect(capture.mock.calls).toEqual([[1], [2]]);
  contact(viewport, 'move', 2, 705, 300);
  expect(layer.style.transform).toContain('scale(3)');
  expect(onSelect).not.toHaveBeenCalled();
});

it('returns to two times from a point tap, and to the whole drawing from the button', () => {
  const { viewport, layer, pinchOut } = setup();
  const pinch = () => {
    pinchOut();
    contact(viewport, 'up', 1, 200, 300);
    contact(viewport, 'up', 2, 600, 300);
  };
  pinch();
  fireEvent.click(screen.getByRole('button', { name: /穴径/ }));
  expect(layer.style.transform).toBe('translate(0px, 100px) scale(2)');
  pinch();
  fireEvent.click(screen.getByRole('button', { name: '全体を表示' }));
  expect(layer.style.transform).toBe('translate(0px, 100px) scale(1)');
});

it('moves to the next selected point at the pinched zoom', () => {
  const { viewport, layer, pinchOut, select } = setup();
  pinchOut();
  contact(viewport, 'up', 1, 200, 300);
  contact(viewport, 'up', 2, 600, 300);
  select(points[1]);
  expect(layer.style.transform).toBe('translate(-800px, -300px) scale(3)');
});

it('prepares the full image on load and keeps showing the drawing when that fails', async () => {
  const { layer } = setup();
  const image = layer.querySelector('img')!;
  const decode = vi.fn().mockRejectedValue(new Error('aborted'));
  Object.assign(image, { decode });
  fireEvent.load(image);
  await Promise.resolve();
  expect(decode).toHaveBeenCalledTimes(1);
  expect(layer.style.transform).toBe('translate(0px, 0px) scale(1.5)');
});
