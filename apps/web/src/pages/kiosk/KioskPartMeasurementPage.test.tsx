import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

it('does not open an old order or replace new candidates when the previous lookup returns last', async () => {
  const old = Promise.withResolvers<unknown>();
  resolveTicket.mockReturnValueOnce(old.promise).mockResolvedValueOnce({
    ambiguous: true, processGroup: 'cutting', candidates: [{ ...candidate, productNo: 'new', fkojun: 20 }]
  });
  render(<MemoryRouter><KioskPartMeasurementPage /></MemoryRouter>);
  const input = screen.getByLabelText('製造order番号');
  const lookup = screen.getByRole('button', { name: '日程を照会' });
  fireEvent.change(input, { target: { value: 'order' } });
  fireEvent.click(lookup);
  fireEvent.change(input, { target: { value: 'new' } });
  fireEvent.click(lookup);
  await act(async () => old.resolve({ selected: candidate, processGroup: 'cutting' }));
  expect(findOrOpen).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: /工順 20/ })).toBeEnabled();
});

it.each(['barcode', 'resource', 'process'])('discards old candidate rows on %s change', async (change) => {
  resolveTicket.mockResolvedValue({ ambiguous: true, processGroup: 'cutting', candidates: [candidate] });
  render(<MemoryRouter><KioskPartMeasurementPage /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: '切削' }));
  fireEvent.change(screen.getByLabelText('製造order番号'), { target: { value: 'order' } });
  fireEvent.click(screen.getByRole('button', { name: '日程を照会' }));
  await screen.findByRole('button', { name: /工順 10/ });
  if (change === 'barcode') {
    fireEvent.click(screen.getByRole('button', { name: 'バーコード' }));
    fireEvent.click(screen.getByRole('button', { name: '読み取り完了' }));
  } else if (change === 'resource') {
    fireEvent.change(screen.getByLabelText(/資源CD絞込/), { target: { value: 'R2' } });
  } else {
    fireEvent.click(screen.getByRole('button', { name: '研削' }));
  }
  expect(screen.queryByRole('button', { name: /工順 10/ })).toBeNull();
});

it.each(['resume_draft', 'created_draft'])('does not navigate after editing the order during %s', async (mode) => {
  const pending = Promise.withResolvers<unknown>();
  resolveTicket.mockResolvedValue({ selected: candidate, processGroup: 'cutting' });
  findOrOpen.mockReturnValueOnce(pending.promise);
  render(<MemoryRouter><Routes>
    <Route path="/" element={<KioskPartMeasurementPage />} />
    <Route path="/kiosk/part-measurement/edit/original-draft" element={<p>元の記録表</p>} />
  </Routes></MemoryRouter>);
  const input = screen.getByLabelText('製造order番号');
  fireEvent.change(input, { target: { value: 'order' } });
  fireEvent.click(screen.getByRole('button', { name: '日程を照会' }));
  await waitFor(() => expect(findOrOpen).toHaveBeenCalledTimes(1));
  fireEvent.change(input, { target: { value: 'new' } });
  expect(screen.getByRole('button', { name: '日程を照会' })).toBeDisabled();
  listDrafts.mockResolvedValueOnce({ sheets: [draft] });
  await act(async () => pending.resolve({ mode, sheet: draft }));
  expect(screen.queryByText('元の記録表')).toBeNull();
  if (mode === 'created_draft') expect(screen.getByRole('link', { name: /測定値入力中の記録を開く/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '日程を照会' })).toBeEnabled();
  expect(screen.getByLabelText('製造order番号')).toHaveValue('new');
});

it('does not open the old order while the barcode reader is open', async () => {
  const old = Promise.withResolvers<unknown>();
  resolveTicket.mockReturnValueOnce(old.promise);
  render(<MemoryRouter><KioskPartMeasurementPage /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('製造order番号'), { target: { value: 'order' } });
  fireEvent.click(screen.getByRole('button', { name: '日程を照会' }));
  fireEvent.click(screen.getByRole('button', { name: 'バーコード' }));
  await act(async () => old.resolve({ selected: candidate, processGroup: 'cutting' }));
  expect(findOrOpen).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '読み取り完了' })).toBeInTheDocument();
});

it('stays on the finalized list when the previous sheet opens after leaving', async () => {
  const pending = Promise.withResolvers<unknown>();
  resolveTicket.mockResolvedValue({ selected: candidate, processGroup: 'cutting' });
  findOrOpen.mockReturnValueOnce(pending.promise);
  render(<MemoryRouter><Routes>
    <Route path="/" element={<KioskPartMeasurementPage />} />
    <Route path="/kiosk/part-measurement/finalized" element={<p>確定一覧</p>} />
    <Route path="/kiosk/part-measurement/edit/original-draft" element={<p>元の記録表</p>} />
  </Routes></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('製造order番号'), { target: { value: 'order' } });
  fireEvent.click(screen.getByRole('button', { name: '日程を照会' }));
  await waitFor(() => expect(findOrOpen).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('link', { name: '確定記録の閲覧' }));
  await screen.findByText('確定一覧');
  await act(async () => pending.resolve({ mode: 'created_draft', sheet: draft }));
  expect(screen.getByText('確定一覧')).toBeInTheDocument();
  expect(listDrafts).toHaveBeenCalledTimes(1);
});
