import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { FingerPointerProvider, useFingerInput } from './FingerPointer';

const camera = vi.hoisted(() => vi.fn());
vi.mock('../../part-measurement/useSelfInspectionHandCamera', () => ({ useSelfInspectionHandCamera: camera }));

const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
const click = vi.fn();
const commit = vi.fn();
const onFrame = vi.fn();
let target: HTMLElement;
function Controls() {
  const finger = useFingerInput()!;
  return <>
    {finger.camera && <button onClick={() => finger.setEnabled(true)}>ON</button>}
    <button onClick={() => { finger.board.current = { scope: 'inspection', root: null, onFrame }; }}>盤</button>
    <Link to="/next">次</Link>
    <button onMouseDown={commit} onClick={click}>選択</button>
  </>;
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
  vi.stubGlobal('navigator', Object.create(navigator, {
    mediaDevices: { value: Object.assign(new EventTarget(), {
      enumerateDevices: vi.fn().mockResolvedValue([{ kind: 'videoinput', deviceId: 'usb' }])
    }) }
  }));
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    constructor(type: string, init: PointerEventInit) {
      super(type, init);
      Object.assign(this, { pointerType: init.pointerType, isPrimary: init.isPrimary });
    }
  });
  camera.mockReturnValue({});
  click.mockClear();
  commit.mockReset();
  onFrame.mockClear();
  await act(async () => {
    render(<MemoryRouter><FingerPointerProvider><Controls /></FingerPointerProvider></MemoryRouter>);
  });
  target = screen.getByText('選択');
  target.getBoundingClientRect = () => new DOMRect(490, 330, 50, 50);
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target });
  fireEvent.click(screen.getByText('ON'));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  if (original) Object.defineProperty(document, 'elementFromPoint', original);
  else Reflect.deleteProperty(document, 'elementFromPoint');
});

function wait(ms: number) {
  act(() => { vi.advanceTimersByTime(ms); });
}

function frame(ratio: number, x = 0.5, folded = false) {
  const hand = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.8 }));
  hand[5] = { x: 0.4, y: 0.6 };
  hand[17] = { x: 0.6, y: 0.6 };
  hand[9].y = 0.6;
  for (const i of [8, 12, 16, 20]) {
    hand[i - 2].y = 0.6;
    hand[i].y = folded ? 0.7 : 0.4;
  }
  hand[8].x = x;
  hand[4] = { x: x + 0.2 * ratio, y: hand[8].y };
  act(() => { camera.mock.lastCall![0]({ landmarks: [hand] }); });
}

function twice(ratio: number) {
  frame(ratio);
  frame(ratio);
}

it('shows the toggle when a USB camera is plugged in after an empty device list', async () => {
  const media = navigator.mediaDevices;
  vi.mocked(media.enumerateDevices).mockResolvedValueOnce([]);
  await act(async () => { media.dispatchEvent(new Event('devicechange')); });
  expect(screen.queryByText('ON')).toBeNull();
  await act(async () => { media.dispatchEvent(new Event('devicechange')); });
  expect(screen.getByText('ON')).toBeInTheDocument();
});

it.each([true, false])('reserves a folded pinch for fist to palm only with a board listener (%s)', (registered) => {
  if (registered) fireEvent.click(screen.getByText('盤'));
  wait(301);
  frame(0.15, 0.5, true);
  frame(0.15, 0.5, true);
  expect(click).toHaveBeenCalledTimes(registered ? 0 : 1);
  twice(1);
  if (registered) expect(onFrame).toHaveBeenCalledWith(expect.objectContaining({ openBoard: true }), expect.any(Number));
});

it('dispatches a centered mouse sequence and closes a menu on outside pointerdown', () => {
  const menu = screen.getByText('盤');
  window.addEventListener('pointerdown', (event) => {
    if (!menu.contains(event.target as Node)) menu.hidden = true;
  }, { once: true });
  const events: Event[] = [];
  for (const type of ['pointerdown', 'mousedown', 'focus', 'pointerup', 'mouseup', 'click']) {
    target.addEventListener(type, (event) => events.push(event));
  }
  const focus = vi.spyOn(target, 'focus');
  wait(301);
  twice(0.15);
  expect(menu.hidden).toBe(true);
  expect(events.map((event) => event.type)).toEqual(['pointerdown', 'mousedown', 'focus', 'pointerup', 'mouseup', 'click']);
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  for (const event of events) {
    if (event.type === 'focus') continue;
    expect(event).toMatchObject({ clientX: 515, clientY: 355, button: 0, bubbles: true, cancelable: true });
    if (event.type.startsWith('pointer')) expect(event).toMatchObject({ pointerType: 'mouse', isPrimary: true });
  }
});

it.each(['pointerdown', 'mousedown'])('runs onMouseDown and click but skips focus when %s is canceled', (type) => {
  if (type === 'mousedown') commit.mockImplementation((event) => event.preventDefault());
  else target.addEventListener(type, (event) => event.preventDefault());
  const focus = vi.spyOn(target, 'focus');
  wait(301);
  twice(0.15);
  expect(commit).toHaveBeenCalledOnce();
  expect(focus).not.toHaveBeenCalled();
  expect(click).toHaveBeenCalledOnce();
});

it('moves throughout the detection interval and snaps to the unpredicted pinch origin', () => {
  const at = vi.fn((_x: number) => target);
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: at });
  wait(320);
  frame(1);
  wait(160);
  const cursor = document.querySelector<HTMLElement>('.will-change-transform')!;
  const x = () => parseFloat(cursor.style.transform.slice('translate('.length));
  const start = x();
  frame(0.5, 0.4);
  const origin = at.mock.lastCall![0];
  wait(80);
  const middle = x();
  expect(middle).toBeGreaterThan(start);
  expect(middle).toBeLessThan(origin);
  wait(48);
  const near = x();
  expect(near).toBeGreaterThan(middle);
  wait(32);
  expect(x()).toBeGreaterThan(near);
  expect(x()).toBeCloseTo(origin + 6);
  frame(0.15, 0.4);
  wait(160);
  frame(0.15, 0.4);
  wait(16);
  expect(click).toHaveBeenCalledOnce();
  expect(x()).toBeCloseTo(origin);
});

it('shrinks the pinched cursor and stops writing transforms after it hides', () => {
  wait(301);
  twice(0.15);
  wait(32);
  const cursor = document.querySelector<HTMLElement>('[data-pinching]')!;
  expect(cursor.style.transform).toContain('scale(0.7)');
  wait(400);
  expect(cursor.hidden).toBe(true);
  cursor.style.transform = 'none';
  wait(32);
  expect(cursor.style.transform).toBe('none');
});

it.each(['lost', 'another button'])('disarms a dangerous click after %s even on returning to the same button', (reason) => {
  wait(301);
  target.textContent = '削除';
  twice(0.15);
  if (reason === 'lost') {
    act(() => { camera.mock.lastCall![0]({ landmarks: [] }); });
  } else {
    const initial = target;
    target = screen.getByText('盤');
    target.getBoundingClientRect = initial.getBoundingClientRect;
    twice(1);
    target = initial;
  }
  twice(1);
  twice(0.15);
  expect(click).not.toHaveBeenCalled();
  twice(1);
  twice(0.15);
  expect(click).toHaveBeenCalledOnce();
});

it('blocks early grips after enable and navigation, and clicks once per release', () => {
  const video = document.querySelector('video');
  for (const navigate of [false, true]) {
    if (navigate) fireEvent.click(screen.getByText('次'));
    expect(document.querySelector('video')).toBe(video);
    click.mockClear();
    twice(1);
    wait(299);
    frame(0.15);
    wait(70);
    frame(0.15);
    twice(0.15);
    expect(click).not.toHaveBeenCalled();
    twice(1);
    twice(0.15);
    twice(0.15);
    expect(click).toHaveBeenCalledOnce();
  }
});

it('suppresses a rapid approach even when the pinch itself is stationary', () => {
  wait(301);
  frame(0.35, 0.8);
  wait(100);
  frame(0.5);
  wait(100);
  twice(0.15);
  expect(click).not.toHaveBeenCalled();
});

it('arms in red, expires in 3 seconds and requires the same element twice', () => {
  wait(301);
  target.textContent = '削除';
  twice(1);
  twice(0.15);
  const outline = document.querySelector<HTMLElement>('.rounded-lg.border-\\[3px\\]')!;
  expect(outline.style.borderColor).toBe('rgb(239, 68, 68)');
  expect(outline.style.width).toBe('58px');
  expect(outline.style.transform).toBe('translate(486px, 326px)');
  twice(1);
  wait(3000);
  twice(0.15);
  expect(click).not.toHaveBeenCalled();
  const other = document.createElement('button');
  other.textContent = '削除';
  other.onclick = click;
  other.getBoundingClientRect = target.getBoundingClientRect;
  target.parentElement!.appendChild(other);
  target = other;
  twice(1);
  twice(0.15);
  expect(click).not.toHaveBeenCalled();
  twice(1);
  wait(2999);
  twice(0.15);
  expect(click).toHaveBeenCalledOnce();
});

it('turns off five minutes after the last hand, including when frames stop', () => {
  wait(1000);
  frame(1);
  act(() => { camera.mock.lastCall![0]({ landmarks: [] }); });
  wait(299999);
  expect(document.querySelector('video')).toBeInTheDocument();
  wait(1);
  expect(document.querySelector('video')).toBeNull();
});
