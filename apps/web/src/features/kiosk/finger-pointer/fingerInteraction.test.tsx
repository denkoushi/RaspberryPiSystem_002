import { render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import {
  createFingerInteraction, DRAG_THRESHOLD_BUTTON, DRAG_THRESHOLD_LIGHT, FINGER_POINTER_ID,
  getCapturedElement, installVirtualPointerCapture
} from './fingerInteraction';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups.length = 0;
});

function setup(range = false) {
  const controller = createFingerInteraction();
  cleanups.push(controller.dispose);
  const { container, unmount } = render(range ? <input type="range" min="10" max="110" step="5" /> : <button />);
  const el = container.firstElementChild as HTMLElement;
  el.getBoundingClientRect = () => new DOMRect(10, 0, 100, 40);
  const events: string[] = [];
  for (const type of ['pointerdown', 'mousedown', 'focus', 'pointermove', 'mousemove', 'pointerup', 'mouseup',
    'click', 'pointercancel', 'lostpointercapture', 'input', 'change']) {
    el.addEventListener(type, () => events.push(type));
  }
  return { controller, el, container, events, unmount };
}

it('intercepts only the virtual id and restores descriptors after the last owner', () => {
  const proto = Element.prototype;
  const before = Object.getOwnPropertyDescriptor(proto, 'setPointerCapture');
  const native = vi.fn();
  Object.defineProperty(proto, 'setPointerCapture', { configurable: true, value: native });
  cleanups.push(() => before ? Object.defineProperty(proto, 'setPointerCapture', before) : Reflect.deleteProperty(proto, 'setPointerCapture'));
  const first = installVirtualPointerCapture();
  const second = installVirtualPointerCapture();
  cleanups.push(first, second);
  first();
  first();
  const el = render(<div />).container;
  el.setPointerCapture(42);
  el.setPointerCapture(FINGER_POINTER_ID);
  expect(native).toHaveBeenCalledExactlyOnceWith(42);
  expect(el.hasPointerCapture(FINGER_POINTER_ID)).toBe(true);
  el.releasePointerCapture(FINGER_POINTER_ID);
  expect(getCapturedElement()).toBeNull();
  el.setPointerCapture(FINGER_POINTER_ID);
  el.remove();
  expect(getCapturedElement()).toBeNull();
  second();
  expect(proto.setPointerCapture).toBe(native);
});

it('clicks at the press point through 20px of button jitter and clamps snapped hits inside the edge', () => {
  const { controller, el, events } = setup();
  controller.press(20, 10, el);
  expect(controller.move(40, 10).phase).toBe('pressed');
  expect(controller.release(40, 10)).toEqual({ clicked: true, dragged: false, x: 20, y: 10 });
  expect(events).toEqual(['pointerdown', 'mousedown', 'focus', 'pointerup', 'mouseup', 'click']);
  controller.press(0, 10, el);
  expect(controller.release(0, 10)).toMatchObject({ x: 18, y: 10 });
});

it.each([true, false])('drags elements with capture=%s and never clicks', (capture) => {
  const { controller, el, events } = setup();
  if (capture) el.addEventListener('pointerdown', (event) => el.setPointerCapture(event.pointerId));
  controller.press(20, 10, el);
  const threshold = capture ? DRAG_THRESHOLD_LIGHT : DRAG_THRESHOLD_BUTTON;
  expect(controller.move(19 + threshold, 10).phase).toBe('pressed');
  expect(controller.move(20 + threshold, 10).mode).toBe('element');
  expect(controller.release(60, 10)).toMatchObject({ clicked: false, dragged: true });
  expect(events.slice(3)).toEqual(['pointermove', 'mousemove', 'pointerup', 'mouseup', ...(capture ? ['lostpointercapture'] : [])]);
});

it('snaps range values to steps and commits on release', () => {
  const { controller, el, events } = setup(true);
  controller.press(20, 10, el);
  expect(controller.move(83, 10).mode).toBe('range');
  expect((el as HTMLInputElement).value).toBe('85');
  controller.release(83, 10);
  expect(events.slice(3)).toEqual(['input', 'pointermove', 'mousemove', 'pointerup', 'mouseup', 'change']);
});

it('clamps snapped range taps near the edge instead of jumping to the center', () => {
  const { controller, el } = setup(true);
  controller.press(0, 10, el);
  expect(controller.release(0, 10)).toEqual({ clicked: true, dragged: false, x: 18, y: 10 });
  expect((el as HTMLInputElement).value).toBe('20');
});

it('cancels once with mouseup before scrolling the nearest ancestor by inverse deltas', () => {
  const { controller, el, container, events } = setup();
  container.style.overflowY = 'auto';
  Object.defineProperty(container, 'scrollHeight', { value: 400 });
  container.scrollBy = vi.fn();
  controller.press(20, 10, el);
  expect(controller.move(50, 20).mode).toBe('scroll');
  controller.move(55, 40);
  controller.release(55, 40);
  expect(container.scrollBy).toHaveBeenNthCalledWith(1, { left: -30, top: -10, behavior: 'instant' });
  expect(container.scrollBy).toHaveBeenNthCalledWith(2, { left: -5, top: -20, behavior: 'instant' });
  expect(events.slice(3)).toEqual(['pointercancel', 'mouseup']);
});

it('clears pending work before lost capture on cancel', () => {
  const { controller, el, events } = setup();
  let pending = true;
  el.addEventListener('pointerdown', (event) => el.setPointerCapture(event.pointerId));
  el.addEventListener('pointercancel', () => { pending = false; });
  el.addEventListener('lostpointercapture', () => expect(pending).toBe(false));
  controller.press(20, 10, el);
  controller.cancel();
  controller.cancel();
  expect(events.slice(3)).toEqual(['pointercancel', 'mouseup', 'lostpointercapture']);
  expect(controller.getState().phase).toBe('idle');
});

it('uses the virtual pointer id for immediate clicks and releases capture afterwards', () => {
  const proto = Element.prototype;
  const before = Object.getOwnPropertyDescriptor(proto, 'setPointerCapture');
  const native = vi.fn();
  Object.defineProperty(proto, 'setPointerCapture', { configurable: true, value: native });
  cleanups.push(() => before ? Object.defineProperty(proto, 'setPointerCapture', before) : Reflect.deleteProperty(proto, 'setPointerCapture'));
  const { controller, el, events } = setup();
  el.addEventListener('pointerdown', (event) => el.setPointerCapture(event.pointerId));
  controller.dispatchImmediateClick(el);
  expect(native).not.toHaveBeenCalled();
  expect(getCapturedElement()).toBeNull();
  expect(events).toEqual(['pointerdown', 'mousedown', 'focus', 'pointerup', 'mouseup', 'click', 'lostpointercapture']);
});

it.each(['release', 'cancel'] as const)('resets cleanly when the pressed element unmounts before %s', (action) => {
  const { controller, el, events, unmount } = setup();
  controller.press(20, 10, el);
  unmount();
  if (action === 'release') expect(controller.release(20, 10)).toEqual({ clicked: false, dragged: false, x: 20, y: 10 });
  else controller.cancel();
  expect(controller.getState().phase).toBe('idle');
  expect(events).toEqual(['pointerdown', 'mousedown', 'focus']);
});

it('does not click untargeted elements on release while still supporting blank-space drag', () => {
  const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  const { controller, el, events } = setup();
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => el });
  cleanups.push(() => original ? Object.defineProperty(document, 'elementFromPoint', original) : Reflect.deleteProperty(document, 'elementFromPoint'));
  controller.press(20, 10, null);
  expect(controller.release(20, 10)).toEqual({ clicked: false, dragged: false, x: 20, y: 10 });
  expect(events).toEqual(['pointerdown', 'mousedown', 'focus', 'pointerup', 'mouseup']);
});

it('dispatches at the snapped point but starts dragging from the raw anchor', () => {
  const { controller, el } = setup();
  const points: number[][] = [];
  for (const type of ['mousedown', 'mouseup', 'click'] as const) {
    el.addEventListener(type, (event) => points.push([event.clientX, event.clientY]));
  }
  controller.press(20, 10, el, { x: 90, y: 25 });
  expect(controller.move(21, 10).phase).toBe('pressed');
  expect(controller.release(21, 10)).toMatchObject({ clicked: true, x: 90, y: 25 });
  expect(points).toEqual([[90, 25], [90, 25], [90, 25]]);
  controller.press(20, 10, el, { x: 115, y: -1 });
  expect(controller.release(20, 10)).toMatchObject({ x: 102, y: 8 });
  expect(points.slice(3)).toEqual([[102, 8], [102, 8], [102, 8]]);
  controller.press(20, 10, el, { x: 90, y: 25 });
  expect(controller.move(20 + DRAG_THRESHOLD_BUTTON, 10).phase).toBe('dragging');
});
