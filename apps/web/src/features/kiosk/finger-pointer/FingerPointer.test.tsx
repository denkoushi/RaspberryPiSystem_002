import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { handLandmarks } from '../../part-measurement/__tests__/handLandmarksFixture';

import { FingerPointerProvider, useFingerInput } from './FingerPointer';
import { magneticCursorPosition } from './fingerTarget';

const camera = vi.hoisted(() => vi.fn());
vi.mock('../../part-measurement/useSelfInspectionHandCamera', () => ({ useSelfInspectionHandCamera: camera }));

const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
const click = vi.fn();
const commit = vi.fn();
const onFrame = vi.fn();
let target: HTMLElement;
const at = vi.fn((_x: number, _y: number): HTMLElement | null => target);
function Controls() {
  const finger = useFingerInput()!;
  return <>
    {finger.camera && <button onClick={() => finger.setEnabled(true)}>ON</button>}
    <button onClick={() => { finger.board.current = { scope: 'inspection', root: null, onFrame }; }}>盤</button>
    <button onClick={() => { finger.board.current = { scope: 'tiles', root: target.parentElement, onFrame }; }}>候補</button>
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
      Object.assign(this, { pointerId: init.pointerId, pointerType: init.pointerType, isPrimary: init.isPrimary });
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
  at.mockClear();
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: at });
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

function frame(ratio: number, x = 0.5, folded = false, capturedAt?: number) {
  const dx = x - 0.5;
  const joints: Record<number, { x?: number; y: number }> = { 5: { x: 0.4 + dx, y: 0.6 }, 17: { x: 0.6 + dx, y: 0.6 }, 9: { y: 0.6 } };
  for (const i of [8, 12, 16, 20]) {
    joints[i - 2] = { y: 0.6 };
    joints[i] = { y: folded ? 0.7 : 0.4 };
  }
  joints[4] = { x: x + 0.2 * ratio, y: joints[8].y };
  const hand = handLandmarks({ x: 0.5 + dx, y: 0.8 }, joints);
  act(() => { camera.mock.lastCall![0]({ landmarks: [hand], capturedAt }); });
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

function lastHitX() {
  return at.mock.lastCall![0];
}

function cursorX() {
  const cursor = document.querySelector<HTMLElement>('.will-change-transform')!;
  return parseFloat(cursor.style.transform.slice('translate('.length));
}

it('eases into the locked snap position on the first browser close frame', () => {
  frame(1);
  wait(190);
  const start = cursorX();
  frame(1, 0.45);
  const aim = lastHitX();
  const locked = magneticCursorPosition(aim, window.innerHeight / 2, target, true).x;
  wait(80);
  expect(cursorX()).toBeGreaterThan(start);
  frame(0.15, 0.45);
  wait(16);
  expect(cursorX()).not.toBeCloseTo(locked);
  expect(click).not.toHaveBeenCalled();
  wait(64);
  expect(cursorX()).toBeCloseTo(locked);
});

it('interpolates to the snapped position without overshooting and pulls inward on browser pinch', () => {
  wait(320);
  frame(1);
  wait(160);
  const start = cursorX();
  frame(1, 0.45);
  const origin = lastHitX();
  const snapped = magneticCursorPosition(origin, window.innerHeight / 2, target, false).x;
  const locked = magneticCursorPosition(origin, window.innerHeight / 2, target, true).x;
  wait(80);
  const middle = cursorX();
  expect(middle).toBeGreaterThan(start);
  wait(48);
  const near = cursorX();
  expect(near).toBeGreaterThan(middle);
  wait(32);
  expect(near).toBeLessThan(snapped);
  expect(cursorX()).toBeCloseTo(snapped);
  frame(0.15, 0.4);
  wait(160);
  frame(0.15, 0.4);
  wait(16);
  expect(click).toHaveBeenCalledOnce();
  expect(cursorX()).toBeCloseTo(locked);
});

it('stops for at most 10% of each interval during constant motion at 190 ms per detection', () => {
  frame(1);
  wait(190);
  for (let i = 1; i <= 5; i++) {
    frame(1, 0.5 - i * 0.03);
    let previous = cursorX();
    let stopped = 0;
    // 描画は16msごと。最後の描画以降の端数も停止時間に含める。
    for (let ms = 16; ms <= 190; ms += 16) {
      wait(16);
      const current = cursorX();
      expect(current).toBeGreaterThanOrEqual(previous);
      if (current === previous) stopped += 16;
      previous = current;
    }
    wait(14);
    if (cursorX() === previous) stopped += 14;
    expect(stopped).toBeLessThanOrEqual(190 * 0.1);
  }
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

it('waits for a stationary detection after a rapid approach and clicks only once', () => {
  wait(301);
  frame(0.35, 0.8);
  wait(190);
  frame(0.5);
  wait(190);
  frame(0.15);
  wait(190);
  frame(0.15, 0.48);
  expect(click).not.toHaveBeenCalled();
  wait(190);
  frame(0.15, 0.48);
  expect(click).toHaveBeenCalledOnce();
  wait(190);
  frame(0.15, 0.48);
  expect(click).toHaveBeenCalledOnce();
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

it('interpolates agent motion, contracts while closing and stops scheduling when lost', () => {
  const raf = vi.spyOn(window, 'requestAnimationFrame');
  frame(1, 0.5, false, 0);
  wait(32);
  const start = cursorX();
  frame(1, 0.47, false, 32);
  const measured = lastHitX();
  wait(16);
  expect(cursorX()).toBeGreaterThan(start);
  expect(cursorX()).toBeLessThan(measured);
  const intermediate = cursorX();
  wait(16);
  expect(cursorX()).toBeGreaterThan(intermediate);
  expect(cursorX()).toBeLessThan(measured);
  frame(0.15, 0.47, false, 64);
  frame(0.15, 0.47, false, 104);
  wait(16);
  expect(document.querySelector<HTMLElement>('.will-change-transform')!.style.transform).toContain('scale(0.85)');
  expect(click).not.toHaveBeenCalled();
  act(() => camera.mock.lastCall![0]({ landmarks: [], capturedAt: 136 }));
  expect(document.querySelector('.will-change-transform')).toBeVisible();
  wait(150);
  expect(document.querySelector('.will-change-transform')).not.toBeVisible();
  raf.mockClear();
  wait(80);
  expect(raf).not.toHaveBeenCalled();
});

it('predicts only the display for a steady stroke away from controls and holds the capped lead without jumping back', () => {
  const raf = vi.spyOn(window, 'requestAnimationFrame');
  at.mockImplementation(() => null);
  try {
    const positions = [];
    for (let i = 0; i <= 2; i++) {
      const first = at.mock.calls.length;
      frame(1, 0.5 - i * 0.012, false, i * 80);
      positions.push(at.mock.calls[first][0]);
      wait(80);
    }
    const measured = positions[2];
    const cap = measured + Math.min(32, (measured - positions[1]) * 40 / 80);
    const predicted = cursorX();
    expect(predicted).toBeGreaterThan(measured);
    expect(predicted).toBeLessThan(cap);
    wait(256);
    const settled = cursorX();
    expect(settled).toBeCloseTo(cap);
    raf.mockClear();
    wait(48);
    expect(cursorX()).toBeCloseTo(settled);
    expect(raf).not.toHaveBeenCalled();
  } finally {
    at.mockImplementation(() => target);
  }
});

it('keeps the cursor visible and smoothly interpolates across one missed agent frame, then hides on a second miss', () => {
  const raf = vi.spyOn(window, 'requestAnimationFrame');
  frame(1, 0.5, false, 0);
  wait(32);
  const beforeMiss = cursorX();
  act(() => camera.mock.lastCall![0]({ landmarks: [], capturedAt: 32 }));
  expect(document.querySelector('.will-change-transform')).toBeVisible();
  expect(cursorX()).toBeCloseTo(beforeMiss);
  wait(32);
  frame(1, 0.47, false, 64);
  const recovered = lastHitX();
  wait(16);
  expect(cursorX()).toBeGreaterThan(beforeMiss);
  expect(cursorX()).toBeLessThan(recovered);
  const intermediate = cursorX();
  wait(16);
  expect(cursorX()).toBeGreaterThan(intermediate);
  expect(cursorX()).toBeLessThan(recovered);
  act(() => camera.mock.lastCall![0]({ landmarks: [], capturedAt: 96 }));
  expect(document.querySelector('.will-change-transform')).toBeVisible();
  act(() => camera.mock.lastCall![0]({ landmarks: [], capturedAt: 128 }));
  expect(document.querySelector('.will-change-transform')).not.toBeVisible();
  raf.mockClear();
  wait(80);
  expect(raf).not.toHaveBeenCalled();
});

it('expires a tolerated single miss after 150 ms when the camera hook suppresses further empty frames', () => {
  const raf = vi.spyOn(window, 'requestAnimationFrame');
  const outline = document.querySelector<HTMLElement>('.rounded-lg.border-\\[3px\\]')!;
  frame(1, 0.5, false, 0);
  wait(32);
  frame(1, 0.47, false, 32);
  const targetX = lastHitX();
  const start = cursorX();
  act(() => camera.mock.lastCall![0]({ landmarks: [], capturedAt: 40 }));
  expect(document.querySelector('.will-change-transform')).toBeVisible();
  expect(outline).toBeVisible();
  wait(149);
  expect(cursorX()).toBeGreaterThan(start);
  expect(cursorX()).toBeLessThan(targetX);
  expect(document.querySelector('.will-change-transform')).toBeVisible();
  wait(1);
  expect(document.querySelector('.will-change-transform')).not.toBeVisible();
  expect(outline).not.toBeVisible();
  raf.mockClear();
  wait(80);
  expect(raf).not.toHaveBeenCalled();
});

function agentFrame(ratio: number, ms = 32, x = 0.5) {
  wait(ms);
  frame(ratio, x, false, performance.timeOrigin + performance.now());
}

function grip() {
  agentFrame(0.15);
  agentFrame(0.15, 80);
}

function openHand() {
  agentFrame(1);
  agentFrame(1, 70);
}

it('locks to a nearby control and flashes only on agent release', () => {
  target.getBoundingClientRect = () => new DOMRect(window.innerWidth / 2 + 5, window.innerHeight / 2 - 20, 40, 40);
  wait(301);
  for (let i = 0; i < 6; i++) agentFrame(1);
  expect(document.querySelector('[data-locked]')).toBeVisible();
  expect(cursorX()).toBe(window.innerWidth / 2);
  grip();
  expect(commit).toHaveBeenCalledOnce();
  const x = commit.mock.calls[0][0].clientX;
  const y = window.innerHeight / 2;
  expect(x).toBeCloseTo(window.innerWidth / 2 + 23.2);
  expect(commit.mock.calls[0][0]).toMatchObject({ clientY: y });
  wait(112);
  expect(cursorX()).toBeGreaterThan(window.innerWidth / 2 + 5);
  expect(click).not.toHaveBeenCalled();
  openHand();
  expect(click).toHaveBeenCalledOnce();
  const ring = document.querySelector('[data-finger-ripple]');
  expect(ring).toBeVisible();
  expect(click.mock.calls[0][0]).toMatchObject({ clientX: x, clientY: y });
  expect(ring).toHaveStyle({ transform: `translate(${x}px, ${y}px) scale(0.7)` });
  wait(270);
  expect(ring).not.toBeVisible();
});

it('continues a captured drag across short losses without clicking', () => {
  wait(301);
  target.addEventListener('pointerdown', (event) => target.setPointerCapture(event.pointerId));
  const move = vi.fn();
  target.addEventListener('pointermove', move);
  grip();
  agentFrame(0.15, 32, 0.46);
  expect(document.querySelector('[data-dragging]')).toBeVisible();
  expect(document.querySelector('[data-dragging]')).toHaveStyle({ borderColor: 'rgb(245, 158, 11)' });
  for (let i = 0; i < 3; i++) {
    wait(25);
    act(() => camera.mock.lastCall![0]({ landmarks: [], capturedAt: performance.timeOrigin + performance.now() }));
  }
  agentFrame(0.15, 32, 0.44);
  expect(move).toHaveBeenCalledTimes(2);
  openHand();
  expect(document.querySelector('[data-dragging]')).toBeNull();
  expect(click).not.toHaveBeenCalled();
});

it('grabs blank space to scroll', () => {
  const blank = target.parentElement!;
  blank.style.overflow = 'auto';
  blank.scrollBy = vi.fn();
  Object.defineProperty(blank, 'scrollHeight', { value: 500 });
  const previous = target;
  target = blank;
  wait(301);
  grip();
  agentFrame(0.15, 32, 0.46);
  expect(blank.scrollBy).toHaveBeenCalledOnce();
  target = previous;
  openHand();
  expect(click).not.toHaveBeenCalled();
});

it('arms danger without pressing until the second agent grip', () => {
  wait(301);
  target.className = 'bg-red-600';
  grip();
  openHand();
  expect(commit).not.toHaveBeenCalled();
  expect(document.querySelector('[data-finger-ripple]')!.previousElementSibling).toHaveStyle({ borderColor: 'rgb(239, 68, 68)' });
  grip();
  expect(commit).toHaveBeenCalledOnce();
  openHand();
  expect(click).toHaveBeenCalledOnce();
});

it('suppresses agent presses started within 300ms of navigation', () => {
  wait(301);
  fireEvent.click(screen.getByText('次'));
  wait(250);
  grip();
  openHand();
  expect(commit).not.toHaveBeenCalled();
  grip();
  openHand();
  expect(click).toHaveBeenCalledOnce();
});

it('passes the agent pinch start immediately to the inspection board', () => {
  wait(301);
  target.dataset.fingerValue = '1';
  fireEvent.click(screen.getByText('候補'));
  grip();
  expect(onFrame.mock.lastCall![0].pinchStart).toBe(true);
  expect(onFrame.mock.lastCall![0].target).toBe(target);
  expect(commit).not.toHaveBeenCalled();
});

it.each(['route', 'lost'])('cancels a pressed agent pointer on %s without clicking', (reason) => {
  wait(301);
  const cancel = vi.fn();
  target.addEventListener('pointercancel', cancel);
  grip();
  if (reason === 'route') fireEvent.click(screen.getByText('次'));
  else {
    wait(30);
    act(() => camera.mock.lastCall![0]({ landmarks: [], capturedAt: performance.timeOrigin + performance.now() }));
    wait(150);
  }
  expect(cancel).toHaveBeenCalledOnce();
  openHand();
  expect(click).not.toHaveBeenCalled();
});

it('shows the cyan lock at once but eases to the control center only after the hand rests', () => {
  const center = window.innerWidth / 2;
  target.getBoundingClientRect = () => new DOMRect(center + 5, 300, 40, 168);
  wait(304);
  for (let i = 0; i < 4; i++) agentFrame(1);
  expect(cursorX()).toBe(center);
  const cursor = document.querySelector<HTMLElement>('[data-locked]')!;
  const outline = document.querySelector<HTMLElement>('[data-finger-ripple]')!.previousElementSibling as HTMLElement;
  wait(16);
  expect(outline.style.transform).toBe(`translate(${center + 3}px, 298px)`);
  expect(outline.style.width).toBe('44px');
  expect(outline.style.height).toBe('172px');
  expect(outline.style.borderColor).toBe('rgb(34, 211, 238)');
  expect(outline.style.boxShadow).toBe('0 0 0 4px rgb(34 211 238 / 40%)');
  expect(cursor.style.borderColor).toBe('rgb(34, 211, 238)');
  expect(cursor.style.boxShadow).toBe('0 0 0 5px rgb(34 211 238 / 35%)');
  expect(cursor.style.backgroundColor).toBe('rgba(34, 211, 238, 0.45)');
  let last = center;
  for (let i = 0; i < 40; i++) {
    agentFrame(1);
    const x = cursorX();
    if (i < 4) expect(x).toBe(center);
    // 寄せは1コマ(32ms)に数pxずつ、行き過ぎも逆戻りもしない。
    expect(x).toBeGreaterThanOrEqual(last);
    expect(x - last).toBeLessThan(4);
    last = x;
  }
  expect(last).toBeCloseTo(center + 23.2, 0);
});

it('does not keep the control offset after falling back to browser detection', () => {
  const center = window.innerWidth / 2;
  target.getBoundingClientRect = () => new DOMRect(center + 5, 300, 40, 168);
  wait(304);
  for (let i = 0; i < 44; i++) agentFrame(1);
  expect(cursorX()).toBeGreaterThan(center + 20);
  target.getBoundingClientRect = () => new DOMRect(0, 0, 10, 10);
  at.mockImplementation(() => null);
  try {
    let goal = 0;
    for (let i = 0; i < 20; i++) {
      const first = at.mock.calls.length;
      frame(1);
      goal = at.mock.calls[first][0];
      wait(50);
    }
    expect(cursorX()).toBeCloseTo(goal, 0);
  } finally {
    at.mockImplementation(() => target);
  }
});

it('advances every render between 50ms samples and settles without a two-pixel overshoot', () => {
  at.mockImplementation(() => null);
  try {
    const positions: number[] = [];
    let goal = 0;
    for (let i = 0; i <= 22; i++) {
      const first = at.mock.calls.length;
      frame(1, 0.5 - Math.min(i, 8) * 0.01, false, i * 50);
      goal = at.mock.calls[first][0];
      for (let ms = 1; ms <= 50; ms++) {
        wait(1);
        if ((50 * i + ms) % 16 === 0) positions.push(cursorX());
      }
    }
    for (let i = 4; i < 25; i++) expect(positions[i]).toBeGreaterThan(positions[i - 1]);
    expect(Math.max(...positions)).toBeLessThan(goal + 2);
    expect(positions.at(-1)).toBeCloseTo(goal, 0);
  } finally {
    at.mockImplementation(() => target);
  }
});

it('discards a queued agent outline on navigation', () => {
  const outline = document.querySelector('[data-finger-ripple]')!.previousElementSibling!;
  agentFrame(1);
  expect(outline).not.toBeVisible();
  fireEvent.click(screen.getByText('次'));
  wait(32);
  expect(outline).not.toBeVisible();
});

it('scans control positions again only after they expire, the page changes or something scrolls', () => {
  target = document.body;
  wait(301);
  const scan = vi.spyOn(document, 'querySelectorAll');
  const scans = () => scan.mock.calls.filter(([query]) => query.includes('[data-finger-value]')).length;
  // つまみ以外の毎コマの探索では、控えた位置を使い回す。
  for (let i = 0; i < 4; i++) agentFrame(1);
  scan.mockClear();
  for (let i = 0; i < 4; i++) agentFrame(1);
  expect(scans()).toBeLessThan(2);
  scan.mockClear();
  fireEvent.scroll(document.body);
  agentFrame(1);
  expect(scans()).toBe(1);
  fireEvent.click(screen.getByText('次'));
  agentFrame(1);
  expect(scans()).toBe(2);
});
