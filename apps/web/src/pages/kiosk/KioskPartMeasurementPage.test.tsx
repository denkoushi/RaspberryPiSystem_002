import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

import { KioskPartMeasurementPage } from './KioskPartMeasurementPage';

const { resolveTicket, listDrafts, findOrOpen } = vi.hoisted(() => ({
  resolveTicket: vi.fn(), listDrafts: vi.fn(), findOrOpen: vi.fn()
}));
vi.mock('../../api/client', () => ({
  getResolvedClientKey: () => 'test-client',
  listPartMeasurementDrafts: listDrafts,
  findOrOpenPartMeasurementSheet: findOrOpen,
  resolvePartMeasurementTicket: resolveTicket
}));
vi.mock('../../features/barcode-scan', () => ({
  BarcodeScanModal: ({ open, onSuccess }: { open: boolean; onSuccess: (text: string) => void }) =>
    open ? <button onClick={() => onSuccess('0004151384$200%')}>読み取り完了</button> : null,
  BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE: [],
  BARCODE_READER_OPTIONS_KIOSK_DEFAULT: {}
}));

const candidate = {
  scheduleRowId: 'row-10', productNo: 'order', fseiban: 'serial', fhincd: 'part',
  fhinmei: '部品', resourceCd: 'R1', fkojun: 10, machineName: '機種A'
};
const draft = { id: 'original-draft', productNo: 'order', fhincd: 'part', status: 'DRAFT' };

beforeEach(() => {
  vi.resetAllMocks();
  listDrafts.mockResolvedValue({ sheets: [] });
});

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

it('U114 retains the visible draft and shows the refresh error', async () => {
  listDrafts.mockResolvedValueOnce({ sheets: [draft] }).mockRejectedValueOnce(new Error());
  render(<MemoryRouter><KioskPartMeasurementPage /></MemoryRouter>);

  const name = /測定値入力中の記録を開く/;
  await screen.findByRole('link', { name });
  fireEvent.click(screen.getByRole('button', { name: '測定値入力中を更新' }));
  await screen.findByText('取得に失敗しました。');
  expect(screen.getByRole('link', { name })).toBeInTheDocument();
});

it.each([{ id: 'new-revision' }, null])('U206 reopens the same draft with current template %j', async (template) => {
  resolveTicket.mockResolvedValue({ selected: candidate, template, processGroup: 'cutting' });
  findOrOpen.mockResolvedValue({ mode: 'resume_draft', sheet: draft });
  render(<MemoryRouter><Routes>
    <Route path="/" element={<KioskPartMeasurementPage />} />
    <Route path="/kiosk/part-measurement/edit/original-draft" element={<p>元の記録表</p>} />
  </Routes></MemoryRouter>);

  fireEvent.change(screen.getByLabelText('製造order番号'), { target: { value: 'order' } });
  fireEvent.click(screen.getByRole('button', { name: '日程を照会' }));
  await screen.findByText('元の記録表');
  expect(findOrOpen).toHaveBeenCalledExactlyOnceWith(
    { ...candidate, fkojun: '10', processGroup: 'cutting', scannedBarcodeRaw: 'order' }, 'test-client'
  );
});

it('U210 shows different operation numbers and opens the selected operation', async () => {
  resolveTicket.mockResolvedValue({ ambiguous: true, processGroup: 'cutting', candidates: [
    candidate, { ...candidate, scheduleRowId: 'row-20', fkojun: 20 }
  ] });
  findOrOpen.mockResolvedValue({ mode: 'resume_draft', sheet: draft });
  render(<MemoryRouter><KioskPartMeasurementPage /></MemoryRouter>);

  fireEvent.change(screen.getByLabelText('製造order番号'), { target: { value: 'order' } });
  fireEvent.click(screen.getByRole('button', { name: '日程を照会' }));
  await screen.findByRole('button', { name: /工順 10/ });
  fireEvent.click(screen.getByRole('button', { name: /工順 20/ }));
  expect(findOrOpen).toHaveBeenCalledWith(expect.objectContaining({
    scheduleRowId: 'row-20', fkojun: '20'
  }), 'test-client');
});
