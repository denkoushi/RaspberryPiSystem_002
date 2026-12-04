import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PlanningBoardChainStrip } from './PlanningBoardChainStrip';
import { PlanningBoardPalletKeypad } from './PlanningBoardPalletKeypad';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const entry = () => screen.getByTestId('planning-pallet-entry');

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('PlanningBoardPalletKeypad', () => {
  it('accepts 1-99 only: no leading zero, two digits at most, back removes one', () => {
    const onSubmit = vi.fn();
    render(<PlanningBoardPalletKeypad onSubmit={onSubmit} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: '0' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '決定' })).toBeDisabled();
    press('1'); press('0');
    expect(entry()).toHaveTextContent('10');
    expect(screen.getByRole('button', { name: '5' })).toBeDisabled();
    press('1文字消す');
    press('9');
    expect(entry()).toHaveTextContent('19');
    press('決定');
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(19);
  });

  it('closes by the close button without saving', () => {
    const onSubmit = vi.fn();
    const onClose = vi.fn();
    render(<PlanningBoardPalletKeypad onSubmit={onSubmit} onClose={onClose} />);
    press('4');
    press('閉じる');
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('closes after 5 seconds idle and restarts the count on each digit or back press', () => {
    const onClose = vi.fn();
    render(<PlanningBoardPalletKeypad onSubmit={vi.fn()} onClose={onClose} />);
    act(() => { vi.advanceTimersByTime(4000); });
    press('2');
    act(() => { vi.advanceTimersByTime(4000); });
    press('1文字消す');
    act(() => { vi.advanceTimersByTime(4999); });
    expect(onClose).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('does not allow submitting while saving', () => {
    render(<PlanningBoardPalletKeypad disabled onSubmit={vi.fn()} onClose={vi.fn()} />);
    press('3');
    expect(screen.getByRole('button', { name: '決定' })).toBeDisabled();
  });

  it('keeps waiting while saving and starts the 5-second count again once saved', () => {
    const onClose = vi.fn();
    const { rerender } = render(<PlanningBoardPalletKeypad disabled onSubmit={vi.fn()} onClose={onClose} />);
    press('3');
    act(() => { vi.advanceTimersByTime(8000); });
    expect(onClose).not.toHaveBeenCalled();
    rerender(<PlanningBoardPalletKeypad onSubmit={vi.fn()} onClose={onClose} />);
    expect(entry()).toHaveTextContent('3');
    act(() => { vi.advanceTimersByTime(5000); });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('PlanningBoardChainStrip mount pallet', () => {
  const base = { itemId: 'a', kind: 'row', itemRevision: 'r1', version: 1, sourceRowId: 'a', fseiban: 'S1', fhincd: 'P1', fhinmei: 'part',
    processOrder: '10', originalResourceCd: '305', effectiveResourceCd: '305', isCompleted: false } as unknown as GrindingPlanningBoardItem;
  const setPallet = vi.fn();
  function Strip({ initial = base }: { initial?: GrindingPlanningBoardItem }) {
    const [item, setItem] = useState(initial);
    return <PlanningBoardChainStrip bottom={0} selectedItemIds={new Set()} bars={[{ item, resource: '305' }]} resourceNameMap={{}} currentItemId={item.itemId}
      onStep={vi.fn()} onClose={vi.fn()}
      mount={{ toggle: () => setItem((current) => ({ ...current, mountedResourceCd: current.mountedResourceCd ? null : '305', mountedPalletNo: null })), setPallet, disabled: false }} />;
  }
  const mountButton = () => screen.getByRole('button', { name: '取り付け' });
  const keypad = () => screen.queryByRole('dialog', { name: 'パレット番号' });
  beforeEach(() => { setPallet.mockClear(); });

  it('opens the keypad only when the mount is set, and saves the entered number through setPallet', () => {
    render(<Strip />);
    expect(mountButton()).toHaveTextContent(/^段$/);
    fireEvent.click(mountButton());
    expect(keypad()).toBeInTheDocument();
    press('7'); press('決定');
    expect(setPallet).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ itemId: 'a' }), '305', 7);
    expect(keypad()).toBeNull();
  });

  it('does not open the keypad when removing the mount, and closes it when the mount is removed', () => {
    render(<Strip initial={{ ...base, mountedResourceCd: '305', mountedPalletNo: 12 }} />);
    expect(mountButton()).toHaveTextContent(/^12$/);
    fireEvent.click(mountButton());
    expect(keypad()).toBeNull();
    expect(mountButton()).toHaveTextContent(/^段$/);
    fireEvent.click(mountButton());
    expect(keypad()).toBeInTheDocument();
    fireEvent.click(mountButton());
    expect(keypad()).toBeNull();
    expect(setPallet).not.toHaveBeenCalled();
  });
});
