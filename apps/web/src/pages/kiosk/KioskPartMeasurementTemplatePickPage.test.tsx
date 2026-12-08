import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { useKioskOpenPartMeasurementFromScheduleRow } from '../../features/part-measurement/useKioskOpenPartMeasurementFromScheduleRow';

import { KioskPartMeasurementTemplatePickPage } from './KioskPartMeasurementTemplatePickPage';

import type { NormalizedScheduleRow } from '../../features/kiosk/productionSchedule/displayRowDerivation';


const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../../api/http', () => ({ api: http }));
vi.mock('../../api/client', async () => ({
  ...(await import('../../api/domains/part-measurement')),
  getResolvedClientKey: () => 'test-client'
}));

it('shows the existing template and waits for a new choice when the clone reuses it', async () => {
  http.get.mockResolvedValue({
    data: {
      candidates: [{
        matchKind: 'two_key_fhincd_resource', selectable: true, itemCount: 2,
        template: { id: 'candidate-b', name: '流用候補B', fhincd: 'PART-1', resourceCd: 'R2', version: 1 }
      }]
    }
  });
  http.post.mockResolvedValueOnce({
    data: { template: { id: 'existing-a', name: '登録済みA' }, reusedExistingActive: true, didClone: false }
  });
  const state = {
    productNo: 'order-1', fseiban: 'serial-1', fhincd: 'PART-1', fhinmei: '部品',
    resourceCd: 'R1', processGroup: 'cutting', machineName: null, fkojun: '010'
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[{ pathname: '/kiosk/part-measurement/template/pick', state }]}>
        <KioskPartMeasurementTemplatePickPage />
      </MemoryRouter>
    </QueryClientProvider>
  );

  fireEvent.click(await screen.findByRole('button', { name: 'このテンプレで続ける' }));

  expect(await screen.findByText(/登録済みのテンプレート「登録済みA」があるため/)).toBeInTheDocument();
  expect(http.post).toHaveBeenCalledTimes(1);
  expect(http.post).toHaveBeenCalledWith(
    '/part-measurement/templates/clone-for-schedule-key',
    expect.objectContaining({ sourceTemplateId: 'candidate-b', fkojun: '010' }),
    expect.anything()
  );
});

it.each([['  ', null], [' 010 ', '010']])('U73 forwards the schedule operation %j as %j', async (raw, expected) => {
  const header = { productNo: 'order-1', resourceCd: 'R1', fseiban: 'serial-1', fhincd: 'PART-1', fhinmei: '部品' };
  http.post.mockResolvedValueOnce({ data: { mode: 'needs_template', header } });
  function Schedule() {
    const { openFromScheduleRow } = useKioskOpenPartMeasurementFromScheduleRow();
    const row = { id: 'row-1', data: { ProductNo: header.productNo, FSIGENCD: 'R1', FKOJUN: raw } };
    return <button onClick={() => void openFromScheduleRow(row as NormalizedScheduleRow)}>日程から開く</button>;
  }
  function PickerState() {
    return <output>{JSON.stringify(useLocation().state.fkojun)}</output>;
  }
  render(<MemoryRouter><Routes>
    <Route path="/" element={<Schedule />} />
    <Route path="/kiosk/part-measurement/template/pick" element={<PickerState />} />
  </Routes></MemoryRouter>);

  fireEvent.click(screen.getByRole('button', { name: '日程から開く' }));
  expect(await screen.findByText(JSON.stringify(expected))).toBeInTheDocument();
});
