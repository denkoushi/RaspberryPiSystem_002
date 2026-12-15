import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { getPalletPartLinks, savePalletPartLink } from '../../api/client';
import { buildPlanningBoardSeibanShelf } from '../kiosk/grindingPlanningBoard/gantt/planningBoardSeibanShelfData';

import { PalletSeibanShelf } from './PalletSeibanShelf';
import { usePalletPartLinks } from './usePalletPartLinks';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const item = {
  itemId: 'a', kind: 'piece', fseiban: 'A1', fhincd: 'BS', fhinmei: 'ベース', productNo: '1',
  machineName: 'MX-50', originalResourceCd: 'G1', arrived: false
} as GrindingPlanningBoardItem;
const columns = buildPlanningBoardSeibanShelf([
  item, { ...item, itemId: 'b', fseiban: 'A2', machineName: 'MX-62', arrived: true }
], [], ['G1'], new Map([['A1', 'bg-sky-400'], ['A2', 'bg-amber-400']]), 'grinding');
vi.mock('./usePalletShelfColumns', () => ({ usePalletShelfColumns: () => ({ columns, failed: false }) }));

vi.mock('../../api/client', () => ({
  getPalletPartLinks: vi.fn(), savePalletPartLink: vi.fn(), deletePalletPartLink: vi.fn()
}));

const link = {
  id: 'l1', objectId: 'p2', seiban: 'B9', partName: 'ギア', color: '#38bdf8',
  createdAt: '2026-12-15T00:00:00Z', partKey: 'B9\0G1\0P1'
};

function setup(links = [link]) {
  const props = {
    hitAt: vi.fn((): string | null => 'p2'), onDrop: vi.fn(), onHover: vi.fn(), onRemove: vi.fn(), onClose: vi.fn(),
    links
  };
  render(<PalletSeibanShelf {...props} />);
  const shelf = screen.getByRole('group', { name: '製番の棚' });
  shelf.setPointerCapture = vi.fn();
  const pointer = (el: Element, type: string, x = 20, y = 10, pointerType = 'mouse') => {
    const event = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0 });
    fireEvent(el, Object.assign(event, { pointerType, pointerId: 1, isPrimary: true }));
  };
  return { ...props, shelf, pointer };
}

it('drops the same part from the name or a resource, including a placed part in すべて', () => {
  const { shelf, pointer, onDrop, onHover } = setup();
  expect(screen.getByText('すべて')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText('A2')).toBeInTheDocument();
  fireEvent.click(screen.getByText('残り'));
  for (const el of [screen.getAllByText('ベース')[0]!, screen.getByTestId('planning-shelf-tile-a')]) {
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
    pointer(screen.getAllByText('ベース')[0]!, 'pointerdown');
    pointer(shelf, 'pointermove', 20 + distance);
    pointer(shelf, type, 20 + distance);
  }
  hitAt.mockReturnValue(null);
  pointer(screen.getAllByText('ベース')[0]!, 'pointerdown');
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

it('keeps vertical touch scrolling and starts a drag only after pulling sideways', () => {
  const { shelf, pointer, onDrop, hitAt } = setup();
  const name = screen.getAllByText('ベース')[0]!.closest('button')!;
  const tile = screen.getByTestId('planning-shelf-tile-a');
  for (const target of [name, tile]) {
    expect(target).toHaveClass('touch-pan-y');
    pointer(target, 'pointerdown', 30, 80, 'touch');
    pointer(shelf, 'pointermove', 45, 30, 'touch');
    pointer(shelf, 'pointercancel', 45, 30, 'touch');
  }
  expect(hitAt).not.toHaveBeenCalled();
  pointer(name, 'pointerdown', 30, 80, 'touch');
  pointer(shelf, 'pointermove', 50, 75, 'touch');
  pointer(shelf, 'pointermove', 30, 15, 'touch');
  pointer(shelf, 'pointerup', 30, 15, 'touch');
  expect(onDrop).toHaveBeenCalledTimes(1);
});

it('distinguishes and removes same-name links by code', () => {
  const { onRemove } = setup([link, { ...link, id: 'l2', partKey: 'B9\0G2\0P1' }]);
  expect(screen.getByText('G1 ギア')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'B9 G2 ギアを外す' }));
  expect(onRemove).toHaveBeenCalledWith('l2');
});

function renderLinks() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const object = { id: 'p2', label: 'P2', firstSeenAt: link.createdAt, lastSeenAt: link.createdAt };
  return renderHook((ids: string[]) => usePalletPartLinks(ids.map(id => ({ ...object, id })), 60000), {
    initialProps: ['p2'],
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  });
}

it('retains existing tags while fetching a changed object list', async () => {
  vi.mocked(getPalletPartLinks).mockResolvedValueOnce([link]).mockImplementationOnce(() => new Promise(() => {}));
  const { result, rerender } = renderLinks();
  await waitFor(() => expect(result.current.parts.get('p2')).toEqual([link]));
  rerender(['p2', 'p3']);
  expect(getPalletPartLinks).toHaveBeenLastCalledWith(['p2', 'p3']);
  expect(result.current.parts.get('p2')).toEqual([link]);
});

it('shows a specific missing pallet error and clears it after a successful save', async () => {
  vi.mocked(getPalletPartLinks).mockResolvedValue([]);
  vi.mocked(savePalletPartLink).mockRejectedValueOnce({ isAxiosError: true, response: { status: 404 } })
    .mockResolvedValueOnce(link);
  const { result } = renderLinks();
  act(() => result.current.change(link));
  await waitFor(() => expect(result.current.failure).toBe('パレットが見つかりません'));
  act(() => result.current.change(link));
  await waitFor(() => expect(result.current.failure).toBeNull());
});
