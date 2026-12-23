import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { PlanningBoardSeibanDrawer } from './PlanningBoardSeibanDrawer';

import type { PlanningBoardSeibanDrawerProps } from './PlanningBoardSeibanDrawer';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const part = (fseiban: string, fhincd: string) => ({
  fseiban, fhincd, fhinmei: fhincd, itemId: `${fseiban}-${fhincd}`, productNo: fhincd, processOrder: '1',
  originalResourceCd: '021', kind: 'piece', unitRequiredMinutes: 10
}) as GrindingPlanningBoardItem;
const id = (seiban: string, fhincd: string) => JSON.stringify([seiban, fhincd, fhincd, '021']);
const [a1, a2, b1] = [id('A', 'a1'), id('A', 'a2'), id('B', 'b1')];

/** Every row is 44px tall; the list starts at the top of the screen. */
const rect = (element: Element) => {
  const rows = [...document.querySelectorAll('[data-row]')];
  const own = element.hasAttribute('data-row') ? [element] : [...element.querySelectorAll('[data-row]')];
  const top = element.hasAttribute('data-row') || element.hasAttribute('data-group') ? rows.indexOf(own[0]!) * 44 : 0;
  const height = element.hasAttribute('data-row') || element.hasAttribute('data-group') ? own.length * 44 : 1000;
  return { top, height, bottom: top + height, left: 0, right: 100, width: 100, x: 0, y: top } as DOMRect;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return rect(this); });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

function setup() {
  const values: PlanningBoardSeibanDrawerProps = {
    isOpen: true, registeredFseibans: ['A', 'B'], selectedFseibans: new Set(),
    onClose: vi.fn(), onRegister: vi.fn(), onRegisterMany: vi.fn(), onToggle: vi.fn(), onOpenDueDetail: vi.fn(), onClear: vi.fn(),
    onMove: vi.fn(), onPlace: vi.fn(), showCompletedCandidates: false, onShowCompletedCandidatesChange: vi.fn(),
    cutting: { items: [part('A', 'a1'), part('A', 'a2'), part('B', 'b1'), part('B', 'b2')], allocation: 'alternate', resources: ['021'],
      resourceCd: null, resourceNameMap: {}, resourceLocked: false, onResourceChange: vi.fn(), alternatePartKeys: [a1, a2, b1],
      onAlternateMove: vi.fn(), onAlternateChange: vi.fn() }
  };
  const view = render(<PlanningBoardSeibanDrawer {...values} />);
  return { values, view };
}

const name = (seiban: string) => screen.getByText(seiban, { selector: 'span.min-w-\\[9ch\\]' });
const row = (label: string) => screen.getByRole('checkbox', { name: `${label}を交互` }).parentElement!;
const pointer = (target: EventTarget, type: string, clientY: number) =>
  act(() => { target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: 10, clientY })); });
const hold = () => act(() => { vi.advanceTimersByTime(220); });

// Rows: A 0, a1 44, a2 88, B 132, b1 176, b2 220.
it('places a long-pressed part row where it is released and ignores only the click of that drag', () => {
  const { values } = setup();
  pointer(row('B b1 021'), 'pointerdown', 190);
  hold();
  expect(row('B b1 021').style.zIndex).toBe('5');
  pointer(window, 'pointermove', 60);
  pointer(window, 'pointerup', 60);
  expect(values.cutting!.onAlternateMove).toHaveBeenCalledExactlyOnceWith({ key: b1, host: 'A', keys: [b1, a1, a2] });
});

it('moves a seiban with its rows from the name button without toggling it', () => {
  const { values } = setup();
  pointer(name('B'), 'pointerdown', 140);
  hold();
  pointer(window, 'pointermove', 10);
  pointer(window, 'pointerup', 10);
  fireEvent.click(name('B'));
  expect(values.onPlace).toHaveBeenCalledExactlyOnceWith('B', undefined);
  expect(values.onToggle).not.toHaveBeenCalled();
  act(() => { vi.runOnlyPendingTimers(); });
  fireEvent.click(name('B'));
  expect(values.onToggle).toHaveBeenCalledExactlyOnceWith('B');
});

it.each(['moved before the hold', 'Escape', 'pointercancel', 'unchecked row', 'arrow', 'orderBusy', 'rows changed'])('does not move on %s', reason => {
  const { values, view } = setup();
  const target = reason === 'unchecked row' ? row('B b2 021') : reason === 'arrow'
    ? screen.getByRole('button', { name: 'B b1 021を上へ' }) : row('B b1 021');
  if (reason === 'orderBusy') view.rerender(<PlanningBoardSeibanDrawer {...values} orderBusy />);
  pointer(target, 'pointerdown', 190);
  if (reason === 'moved before the hold') pointer(window, 'pointermove', 181);
  hold();
  pointer(window, 'pointermove', 60);
  if (reason === 'Escape') fireEvent.keyDown(window, { key: 'Escape' });
  if (reason === 'pointercancel') pointer(window, 'pointercancel', 60);
  if (reason === 'rows changed') view.rerender(<PlanningBoardSeibanDrawer {...values} registeredFseibans={['B', 'A']} />);
  pointer(window, 'pointerup', 60);
  expect(values.cutting!.onAlternateMove).not.toHaveBeenCalled();
  expect(row('B b1 021').style.transform).toBe('');
});

it('accepts the first tap after a cancelled drag', () => {
  const { values } = setup();
  pointer(name('B'), 'pointerdown', 140);
  hold();
  pointer(window, 'pointercancel', 60);
  fireEvent.click(name('B'));
  expect(values.onToggle).toHaveBeenCalledExactlyOnceWith('B');
});

it('keeps every seiban unclipped for the whole drag, whatever an earlier slide ends', () => {
  setup();
  pointer(row('B b1 021'), 'pointerdown', 190);
  hold();
  expect(row('B b1 021').closest('[data-dragging]')).not.toBeNull();
  act(() => { vi.advanceTimersByTime(1000); });
  expect(row('B b1 021').closest('[data-dragging]')).not.toBeNull();
  pointer(window, 'pointercancel', 60);
  expect(document.querySelector('[data-dragging]')).toBeNull();
});

it('ignores a hold whose row left the list', () => {
  const { values, view } = setup();
  pointer(row('B b1 021'), 'pointerdown', 190);
  view.rerender(<PlanningBoardSeibanDrawer {...values} registeredFseibans={['A']} />);
  hold();
  pointer(window, 'pointerup', 60);
  expect(values.cutting!.onAlternateMove).not.toHaveBeenCalled();
  expect(document.querySelector('[data-dragging]')).toBeNull();
});

it('ends an earlier slide before measuring the rows', () => {
  setup();
  const finish = vi.fn();
  Object.assign(row('A a1 021'), { getAnimations: () => [{ finish }] });
  pointer(row('B b1 021'), 'pointerdown', 190);
  expect(finish).not.toHaveBeenCalled();
  hold();
  expect(finish).toHaveBeenCalledOnce();
});

it('toggles the seiban when a slow press never moves', () => {
  const { values } = setup();
  pointer(name('B'), 'pointerdown', 140);
  hold();
  pointer(window, 'pointerup', 140);
  fireEvent.click(name('B'));
  expect(values.onToggle).toHaveBeenCalledExactlyOnceWith('B');
  expect(values.onPlace).not.toHaveBeenCalled();
});

it('keeps a new drag lit when an earlier drop changed nothing', () => {
  setup();
  const drag = () => { pointer(row('B b1 021'), 'pointerdown', 190); hold(); pointer(window, 'pointermove', 60); };
  drag();
  pointer(window, 'pointerup', 60);
  act(() => { vi.advanceTimersByTime(500); });
  drag();
  act(() => { vi.advanceTimersByTime(700); });
  expect(row('B b1 021').style.zIndex).toBe('5');
  expect(document.querySelector('[data-dragging]')).not.toBeNull();
  pointer(window, 'pointercancel', 60);
  expect(document.querySelector('[data-dragging]')).toBeNull();
});
