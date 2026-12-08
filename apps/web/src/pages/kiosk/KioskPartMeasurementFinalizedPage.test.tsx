import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { KioskPartMeasurementFinalizedPage } from './KioskPartMeasurementFinalizedPage';

const listFinalized = vi.hoisted(() => vi.fn());
vi.mock('../../api/client', () => ({
  getResolvedClientKey: () => 'test-client', listPartMeasurementFinalized: listFinalized
}));

it('U112 loads more with the last applied filters until a new search is submitted', async () => {
  listFinalized
    .mockResolvedValueOnce({ sheets: [{ id: '1', productNo: 'ORDER-A1' }], nextCursor: 'cursor' })
    .mockResolvedValueOnce({ sheets: [{ id: '2', productNo: 'ORDER-A2' }], nextCursor: null })
    .mockResolvedValueOnce({ sheets: [{ id: '3', productNo: 'ORDER-B1' }], nextCursor: null });
  render(<MemoryRouter><KioskPartMeasurementFinalizedPage /></MemoryRouter>);

  const input = screen.getByLabelText('製造order番号');
  const search = screen.getByRole('button', { name: '検索' });
  fireEvent.change(input, { target: { value: 'ORDER-A' } });
  fireEvent.click(search);
  const more = await screen.findByRole('button', { name: 'さらに読み込む' });
  fireEvent.change(input, { target: { value: 'ORDER-B' } });
  fireEvent.click(screen.getByLabelText('取消済みを含む'));
  fireEvent.click(more);
  await screen.findByText(/ORDER-A2/);
  expect(listFinalized).toHaveBeenLastCalledWith(expect.objectContaining({
    productNo: 'ORDER-A', includeCancelled: false, cursor: 'cursor'
  }), 'test-client');
  fireEvent.click(search);
  await screen.findByText(/ORDER-B1/);
  expect(screen.queryByText(/ORDER-A/)).not.toBeInTheDocument();
  expect(listFinalized).toHaveBeenLastCalledWith(expect.objectContaining({
    productNo: 'ORDER-B', includeCancelled: true, cursor: undefined
  }), 'test-client');
});
