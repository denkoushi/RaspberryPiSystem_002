import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { KioskPartMeasurementPage } from './KioskPartMeasurementPage';

const resolveTicket = vi.hoisted(() => vi.fn());
vi.mock('../../api/client', () => ({
  getResolvedClientKey: () => 'test-client',
  listPartMeasurementDrafts: async () => ({ sheets: [] }),
  resolvePartMeasurementTicket: resolveTicket
}));
vi.mock('../../features/barcode-scan', () => ({
  BarcodeScanModal: ({ open, onSuccess }: { open: boolean; onSuccess: (text: string) => void }) =>
    open ? <button onClick={() => onSuccess('0004151384$200%')}>読み取り完了</button> : null,
  BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE: [],
  BARCODE_READER_OPTIONS_KIOSK_DEFAULT: {}
}));

it('U75 looks up the manufacturing order from a composite barcode and retains the raw scan', async () => {
  resolveTicket.mockResolvedValue({ candidates: [] });
  render(<MemoryRouter><KioskPartMeasurementPage /></MemoryRouter>);

  fireEvent.click(screen.getByRole('button', { name: 'バーコード' }));
  fireEvent.click(screen.getByRole('button', { name: '読み取り完了' }));
  fireEvent.click(screen.getByRole('button', { name: '日程を照会' }));

  await waitFor(() => expect(resolveTicket).toHaveBeenCalledWith(expect.objectContaining({
    productNo: '0004151384', scannedBarcodeRaw: '0004151384$200%'
  }), 'test-client'));
});
