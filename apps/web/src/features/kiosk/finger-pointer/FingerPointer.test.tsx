import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { FingerPointerProvider, useFingerInput } from './FingerPointer';

const camera = vi.hoisted(() => vi.fn());
vi.mock('../../part-measurement/useSelfInspectionHandCamera', () => ({ useSelfInspectionHandCamera: camera }));

const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
const click = vi.fn();
let target: HTMLElement;
function Controls() {
  const finger = useFingerInput()!;
  return <>
    <button onClick={() => finger.setEnabled(true)}>ON</button>
    <Link to="/next">次</Link>
    <button onClick={click}>選択</button>
  </>;
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
  vi.stubGlobal('navigator', Object.create(navigator, {
    mediaDevices: { value: { enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'usb' }] } }
  }));
  camera.mockReturnValue({});
  click.mockClear();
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

function frame(ratio: number, x = 0.5) {
  const hand = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.8 }));
  hand[5] = { x: 0.4, y: 0.6 };
  hand[17] = { x: 0.6, y: 0.6 };
  hand[9].y = 0.6;
  for (const i of [8, 12, 16, 20]) {
    hand[i - 2].y = 0.6;
    hand[i].y = 0.4;
  }
  hand[8].x = x;
  hand[4] = { x: x + 0.2 * ratio, y: 0.4 };
  act(() => { camera.mock.lastCall![0]({ landmarks: [hand] }); });
}

function twice(ratio: number) {
  frame(ratio);
  frame(ratio);
}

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
