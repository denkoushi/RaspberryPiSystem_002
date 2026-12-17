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
  at.mockImplementation((x: number) => x >= 10 && x < 50 ? a.firstChild : x >= 54 && x < 94 ? b : null);
  return { a, b };
}

it('uses closest and keeps the frame up to 16px outside without scanning', () => {
  const { a, b } = buttons();
  const scan = vi.spyOn(document, 'querySelectorAll');
  expect(fingerTarget(30, 30, null, null)).toBe(a);
  expect(fingerTarget(66, 30, a, null)).toBe(a);
  expect(fingerTarget(67, 30, a, null)).toBe(b);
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
