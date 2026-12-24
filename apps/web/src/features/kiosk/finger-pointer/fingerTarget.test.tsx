import { render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { Button } from '../../../components/ui/Button';
import { kioskFlowButtonClass } from '../kioskFlowButtonTheme';

import { fingerTarget, forgetPlaces, isDangerous, magneticCursorPosition, magneticPoint, SNAP_RADIUS, STICKY_RELEASE_RADIUS } from './fingerTarget';

const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
const at = vi.fn();

beforeEach(() => {
  forgetPlaces();
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: at });
});

afterEach(() => {
  vi.restoreAllMocks();
  if (original) Object.defineProperty(document, 'elementFromPoint', original);
  else Reflect.deleteProperty(document, 'elementFromPoint');
});

function buttons() {
  const { container } = render(<><button><span>A</span></button><button>B</button></>);
  const [a, b] = container.querySelectorAll('button');
  a.getBoundingClientRect = () => new DOMRect(10, 10, 40, 40);
  b.getBoundingClientRect = () => new DOMRect(54, 10, 40, 40);
  at.mockImplementation((x: number) => x >= 10 && x < 50 ? a.firstChild : x >= 54 && x <= 94 ? b : null);
  return { a, b };
}

it('keeps the frame in a gap but gives a direct hit on another button priority', () => {
  const { a, b } = buttons();
  const scan = vi.spyOn(document, 'querySelectorAll');
  expect(fingerTarget(30, 30, null, null)).toBe(a);
  expect(fingerTarget(53, 30, a, null)).toBe(a);
  expect(fingerTarget(54, 30, a, null)).toBe(b);
  expect(fingerTarget(66, 30, a, null)).toBe(b);
  expect(scan).not.toHaveBeenCalled();
});

it('keeps the previous button through 16px of empty space only', () => {
  const { a, b } = buttons();
  b.getBoundingClientRect = () => new DOMRect(70, 10, 40, 40);
  at.mockImplementation((x: number) => x < 50 ? a : x >= 70 ? b : null);
  expect(fingerTarget(66, 30, a, null)).toBe(a);
  expect(fingerTarget(67, 30, a, null)).toBe(b);
});

it('scans control positions once, then checks only nearby candidates on screen until they expire or are forgotten', () => {
  const { a } = buttons();
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
  const scan = vi.spyOn(document, 'querySelectorAll');
  at.mockClear();
  expect(fingerTarget(51, 60, null, null)).toBe(a);
  expect(at).toHaveBeenCalledTimes(2);
  expect(fingerTarget(400, 400, null, null)).toBeNull();
  expect(at).toHaveBeenCalledTimes(3);
  expect(scan).toHaveBeenCalledTimes(1);
  // 控えた後に動いたボタンは、古い位置では選ばない。
  a.getBoundingClientRect = () => new DOMRect(300, 300, 40, 40);
  expect(fingerTarget(9, 60, null, null)).toBeNull();
  forgetPlaces();
  at.mockImplementation((x: number) => x >= 300 ? a : null);
  expect(fingerTarget(299, 350, null, null)).toBe(a);
  expect(scan).toHaveBeenCalledTimes(2);
  now.mockReturnValue(1500);
  fingerTarget(200, 200, null, null);
  expect(scan).toHaveBeenCalledTimes(3);
});

it('picks the inner control when controls are nested', () => {
  const { container } = render(<div role="button"><button>内</button></div>);
  const outer = container.firstElementChild as HTMLElement;
  const inner = outer.firstElementChild as HTMLElement;
  outer.getBoundingClientRect = inner.getBoundingClientRect = () => new DOMRect(10, 10, 40, 40);
  at.mockImplementation((x: number) => x < 50 ? inner : null);
  expect(fingerTarget(60, 30, null, null)).toBe(inner);
});

it('snaps to the nearest edge up to 32px and ignores covered controls', () => {
  const { a, b } = buttons();
  expect(fingerTarget(51, 30, null, null)).toBe(a);
  expect(fingerTarget(53, 30, null, null)).toBe(b);
  expect(fingerTarget(126, 30, null, null)).toBe(b);
  expect(fingerTarget(127, 30, null, null)).toBeNull();
  expect(fingerTarget(53, 30, null, null, { nearby: false })).toBeNull();
  at.mockReturnValue(document.body);
  expect(fingerTarget(30, 30, a, null)).toBeNull();
});

it.each(['disabled', 'aria-disabled', 'inert', 'hidden', 'visibility', 'opacity', 'display'])('rejects %s', (kind) => {
  const { a } = buttons();
  const parent = a.parentElement!;
  if (kind === 'visibility') parent.style.visibility = 'hidden';
  else if (kind === 'opacity') parent.style.opacity = '0';
  else if (kind === 'display') parent.style.display = 'none';
  else if (kind === 'disabled') a.disabled = true;
  else parent.setAttribute(kind, 'true');
  expect(fingerTarget(20, 30, a, null)).toBeNull();
});

it('recognizes common danger variants, pressed danger tone and visible deletion names', () => {
  const { container } = render(<>
    <Button variant="danger">解除</Button>
    <button className={kioskFlowButtonClass({ tone: 'danger' })}>初期化</button>
    <button className={kioskFlowButtonClass({ tone: 'danger', pressed: true })}>取消</button>
    <button>行を<span>削除</span></button>
    <Button>保存</Button>
  </>);
  expect(Array.from(container.querySelectorAll('button'), isDangerous)).toEqual([true, true, true, true, false]);
});

it('uses board rectangles in gaps without bypassing visibility or direct hits', () => {
  const { a, b } = buttons();
  const board = a.parentElement!;
  a.dataset.fingerValue = '1';
  b.dataset.fingerValue = '2';
  at.mockClear();
  expect(fingerTarget(53, 30, null, board)).toBe(b);
  expect(at).toHaveBeenCalledTimes(2);
  expect(fingerTarget(53, 30, a, board)).toBe(a);
  expect(fingerTarget(54, 30, a, board)).toBe(b);
  expect(fingerTarget(127, 30, b, board)).toBeNull();
  b.disabled = true;
  expect(fingerTarget(53, 30, null, board)).toBe(a);
  at.mockReturnValue(document.body);
  expect(fingerTarget(53, 30, a, board)).toBeNull();
});

it('targets actionable form controls and skips select or native picker inputs', () => {
  const { container } = render(<>
    <input /><input type="range" /><input type="search" /><input type="number" />
    <input type="checkbox" /><input type="radio" /><textarea />
    <select /><input type="hidden" /><input type="file" /><input type="date" /><input type="color" />
    <label><input type="file" /></label>
  </>);
  for (const el of container.children) {
    el.getBoundingClientRect = () => new DOMRect(0, 0, 30, 30);
    at.mockReturnValue(el);
    const skipped = el.matches('select,[type=hidden],[type=file],[type=date],[type=color],label');
    expect(fingerTarget(10, 10, null, null)).toBe(skipped ? null : el);
  }
});

it('keeps a slow aim across a shared edge until the sticky radius is exceeded', () => {
  const { a, b } = buttons();
  const resolve = (x: number) => fingerTarget(x, 30, a, null, { sticky: true });
  expect(resolve(55)).toBe(a);
  expect(resolve(50 + STICKY_RELEASE_RADIUS)).toBe(a);
  expect(resolve(51 + STICKY_RELEASE_RADIUS)).toBe(b);
  b.getBoundingClientRect = () => new DOMRect(54, 25, 10, 10);
  expect(resolve(59)).toBe(b);
  // STICKY_RELEASE_RADIUS(22px) 以下の細い隣接要素も、中心近くへ入ったら丸ごと飛び越えず乗り換える。
  b.getBoundingClientRect = () => new DOMRect(54, 20, 20, 20);
  expect(resolve(64)).toBe(b);
});

it('pulls outside points inward smoothly and caps locked center attraction per axis', () => {
  const { a } = buttons();
  expect(magneticCursorPosition(60, 30, a, false)).toEqual({ x: 44.0625, y: 30 });
  expect(magneticCursorPosition(60, 30, a, true)).toEqual({ x: 31.8, y: 30 });
  expect(magneticCursorPosition(20, 30, a, true)).toEqual({ x: 28.5, y: 30 });
  expect(magneticPoint(0, 50, new DOMRect(0, 0, 260, 100), true)).toEqual({ x: 88, y: 50 });
  // 横幅 > 260 の巨大要素は X 軸の中心寄せを行わず、Y 軸のみ引き寄せる。
  expect(magneticPoint(0, 10, new DOMRect(0, 0, 500, 100), true)).toEqual({ x: 0, y: 44 });
  expect(magneticCursorPosition(83, 30, a, true)).toEqual({ x: 83, y: 30 });
  // 未ロック時の縁またぎ(gap → 0+)で不連続に跳ねない。
  const wideBtn = new DOMRect(0, 0, 260, 100);
  const justOutside = magneticPoint(260.001, 50, wideBtn, false);
  const onEdge = magneticPoint(260, 50, wideBtn, false);
  expect(Math.hypot(justOutside.x - onEdge.x, justOutside.y - onEdge.y)).toBeLessThan(0.01);
});

it('holds a sticky gap through 22px even when another control is closer', () => {
  expect(SNAP_RADIUS).toBe(32);
  expect(STICKY_RELEASE_RADIUS).toBe(22);
  const { a, b } = buttons();
  b.getBoundingClientRect = () => new DOMRect(75, 10, 40, 40);
  at.mockImplementation((x: number) => x < 50 ? a : x >= 75 ? b : null);
  expect(fingerTarget(72, 30, a, null, { sticky: true })).toBe(a);
  expect(fingerTarget(73, 30, a, null, { sticky: true })).toBe(b);
});

it('caps slow attraction and skips center snap on range and text inputs', () => {
  const { a } = buttons();
  expect(magneticCursorPosition(20, 30, a, false)).toEqual({ x: 23.5, y: 30 });
  expect(magneticPoint(0, 50, new DOMRect(0, 0, 260, 100), false)).toEqual({ x: 36, y: 50 });
  const range = document.createElement('input');
  range.type = 'range';
  const text = document.createElement('input');
  text.type = 'text';
  const area = document.createElement('textarea');
  for (const el of [range, text, area]) {
    el.getBoundingClientRect = () => new DOMRect(0, 0, 200, 80);
    for (const locked of [true, false]) {
      expect(magneticCursorPosition(12, 40, el, locked)).toEqual({ x: 12, y: 40 });
    }
    expect(magneticCursorPosition(-10, 40, el, true)).toEqual({ x: 8, y: 40 });
  }
});
