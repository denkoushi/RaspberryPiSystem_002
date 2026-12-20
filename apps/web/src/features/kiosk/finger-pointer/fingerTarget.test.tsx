import { render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { Button } from '../../../components/ui/Button';
import { kioskFlowButtonClass } from '../kioskFlowButtonTheme';

import { fingerTarget, isDangerous } from './fingerTarget';

const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
const at = vi.fn();

beforeEach(() => {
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

it('probes eight directions at 12 and 24px in a gap without scanning the document', () => {
  const { a } = buttons();
  const scan = vi.spyOn(document, 'querySelectorAll');
  at.mockClear().mockImplementation((x: number, y: number) => x < 50 && y < 50 ? a.firstChild : null);
  expect(fingerTarget(66, 66, null, null)).toBe(a);
  expect(at).toHaveBeenCalledTimes(17);
  for (const radius of [12, 24]) {
    for (let i = 0; i < 8; i++) {
      const angle = Math.PI * i / 4;
      expect(at).toHaveBeenCalledWith(expect.closeTo(66 + radius * Math.cos(angle)), expect.closeTo(66 + radius * Math.sin(angle)));
    }
  }
  expect(scan).not.toHaveBeenCalled();
});

it('snaps to the nearest edge up to 24px and ignores covered controls', () => {
  const { a, b } = buttons();
  expect(fingerTarget(51, 30, null, null)).toBe(a);
  expect(fingerTarget(53, 30, null, null)).toBe(b);
  expect(fingerTarget(118, 30, null, null)).toBe(b);
  expect(fingerTarget(119, 30, null, null)).toBeNull();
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
  expect(fingerTarget(29, 30, a, null)).toBeNull();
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
  expect(fingerTarget(119, 30, b, board)).toBeNull();
  b.disabled = true;
  expect(fingerTarget(53, 30, null, board)).toBe(a);
  at.mockReturnValue(document.body);
  expect(fingerTarget(53, 30, a, board)).toBeNull();
});
