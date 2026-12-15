import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { buildPlanningBoardSeibanShelf } from '../kiosk/grindingPlanningBoard/gantt/planningBoardSeibanShelfData';

import { PalletSeibanShelf } from './PalletSeibanShelf';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const item = {
  itemId: 'a', kind: 'piece', fseiban: 'A1', fhincd: 'BS', fhinmei: 'ベース', productNo: '1',
  machineName: 'MX-50', originalResourceCd: 'G1', arrived: false
} as GrindingPlanningBoardItem;
const columns = buildPlanningBoardSeibanShelf([
  item, { ...item, itemId: 'b', fseiban: 'A2', machineName: 'MX-62', arrived: true }
], [], ['G1'], new Map([['A1', 'bg-sky-400'], ['A2', 'bg-amber-400']]), 'grinding');
vi.mock('./usePalletShelfColumns', () => ({ usePalletShelfColumns: () => ({ columns, failed: false }) }));

function setup() {
  const props = {
    hitAt: vi.fn((): string | null => 'p2'), onDrop: vi.fn(), onHover: vi.fn(), onRemove: vi.fn(), onClose: vi.fn(),
    links: [{ id: 'l1', objectId: 'p2', seiban: 'B9', partName: 'ギア', color: '#38bdf8' }]
  };
  render(<PalletSeibanShelf {...props} />);
  const shelf = screen.getByRole('group', { name: '製番の棚' });
  shelf.setPointerCapture = vi.fn();
  const pointer = (el: Element, type: string, x = 20) => {
    const event = new MouseEvent(type, { clientX: x, clientY: 10, bubbles: true, button: 0 });
    fireEvent(el, Object.assign(event, { pointerId: 1, isPrimary: true }));
  };
  return { ...props, shelf, pointer };
}

it('drops the same part from the name or a resource, including a placed part in すべて', () => {
  const { shelf, pointer, onDrop, onHover } = setup();
  for (const el of [screen.getByText('ベース'), screen.getByTestId('planning-shelf-tile-a')]) {
    pointer(el, 'pointerdown');
    pointer(shelf, 'pointermove', 30);
    expect(onHover).toHaveBeenLastCalledWith('p2');
    pointer(shelf, 'pointerup', 31);
    expect(onHover).toHaveBeenLastCalledWith(null);
  }
  const expected = { objectId: 'p2', partKey: 'A1\0BS\u00001', seiban: 'A1', partName: 'ベース', color: '#38bdf8' };
  expect(onDrop.mock.calls).toEqual([[expected], [expected]]);
  expect(screen.queryByText('A2')).toBeNull();
  fireEvent.click(screen.getByText('すべて'));
  pointer(screen.getAllByText('ベース')[1]!, 'pointerdown');
  pointer(shelf, 'pointermove', 40);
  pointer(shelf, 'pointerup', 40);
  expect(onDrop).toHaveBeenLastCalledWith(expect.objectContaining({ seiban: 'A2' }));
});

it('ignores a small movement, cancellation and a drop outside the canvases', () => {
  const { shelf, pointer, onDrop, hitAt } = setup();
  for (const [distance, type] of [[5, 'pointerup'], [10, 'pointercancel'], [10, 'lostpointercapture']] as const) {
    pointer(screen.getByText('ベース'), 'pointerdown');
    pointer(shelf, 'pointermove', 20 + distance);
    pointer(shelf, type, 20 + distance);
  }
  hitAt.mockReturnValue(null);
  pointer(screen.getByText('ベース'), 'pointerdown');
  pointer(shelf, 'pointermove', 80);
  pointer(shelf, 'pointerup', 80);
  expect(onDrop).not.toHaveBeenCalled();
});

it('filters by header without dragging it, searches by model, and unlinks by link id', () => {
  const { shelf, pointer, onRemove } = setup();
  fireEvent.click(screen.getByText('すべて'));
  const header = screen.getByRole('button', { name: 'A1' });
  pointer(header, 'pointerdown');
  expect(shelf.setPointerCapture).not.toHaveBeenCalled();
  fireEvent.click(header);
  expect(screen.queryByText('A2')).toBeNull();
  fireEvent.click(header);
  fireEvent.click(screen.getByText('機種名'));
  fireEvent.click(within(screen.getByRole('group', { name: '数字テンキー' })).getByText('6'));
  expect(screen.queryByText('A1')).toBeNull();
  expect(screen.getByText('A2')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'B9 ギアを外す' }));
  expect(onRemove).toHaveBeenCalledWith('l1');
  expect(screen.queryByText('もう1回')).toBeNull();
  expect(screen.queryByText('✓')).toBeNull();
});
