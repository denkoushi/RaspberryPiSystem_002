import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { KioskHaizenTrailPage } from './KioskHaizenTrailPage';

import type { HaizenOrderTrail } from '../../features/kiosk/haizen/haizenRecordTypes';

const get = vi.hoisted(() => vi.fn());
vi.mock('../../api/http', () => ({ api: { get } }));
vi.mock('../../api/hooks/haizen-overview', () => ({ useHaizenShelves: () => ({}) }));

function mount(order: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/?order=' + order]}><KioskHaizenTrailPage /></MemoryRouter>
  </QueryClientProvider>);
}

describe('KioskHaizenTrailPage', () => {
  beforeEach(() => { get.mockReset(); });

  it('only looks up ten digits, preserves leading zeros and clears the result', async () => {
    get.mockResolvedValue({ data: { trail: null } });
    mount('000000001');
    expect(get).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await screen.findByText('一致する品物はありません');
    expect(get).toHaveBeenCalledExactlyOnceWith('/mobile-placement/order-trail', { params: { order: '0000000012' } });
    fireEvent.click(screen.getByRole('button', { name: '1字消す' }));
    expect(screen.queryByText('一致する品物はありません')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '全部消す' }));
    expect(screen.getByLabelText('製造オーダー')).toHaveValue('');
    expect(get).toHaveBeenCalledOnce();
  });

  it('keeps purchasing events across process filters and combines source with process', async () => {
    const base = { at: null, date: '2026-12-01', loose: false, detail: null };
    const trail: HaizenOrderTrail = {
      orderNo: '0000000012', fhinmei: '軸', machineName: 'M1', fseiban: 'F1', fhincd: 'P1', currentShelves: [],
      steps: [{ processOrder: '10', resourceName: '研削', tone: 'done', status: '完了' }],
      events: [
        { ...base, id: 'a', source: '照合', title: '照合一致', processOrder: '10' },
        { ...base, id: 'b', source: '照合', title: '照合不一致', processOrder: '20' },
        { ...base, id: 'c', source: '購買', title: '注文済', processOrder: null }
      ]
    };
    get.mockResolvedValue({ data: { trail } });
    mount(trail.orderNo);
    fireEvent.click(await screen.findByRole('button', { name: /研削/ }));
    expect(screen.queryByText('照合不一致')).not.toBeInTheDocument();
    expect(screen.getByText('注文済')).toBeInTheDocument();
    const filters = within(screen.getByRole('group', { name: '記録元' }));
    fireEvent.click(filters.getByRole('button', { name: /照合 1/ }));
    expect(screen.queryByText('注文済')).not.toBeInTheDocument();
    expect(screen.getByText('照合一致')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /研削/ }));
    expect(screen.getByText('照合不一致')).toBeInTheDocument();
  });

  it('shows the loading label only while a lookup is running', async () => {
    let fail!: (error: Error) => void;
    get.mockReturnValue(new Promise((_, reject) => { fail = reject; }));
    mount('000000001');
    expect(screen.queryByText('読込中…')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    expect(screen.getAllByText('読込中…')).toHaveLength(2);
    fail(new Error('offline'));
    await screen.findByRole('alert');
    expect(screen.queryByText('読込中…')).not.toBeInTheDocument();
  });

  it('recovers from a failed lookup when the order changes', async () => {
    get.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ data: { trail: null } });
    mount('0000000012');
    expect(await screen.findByRole('alert')).toHaveTextContent('足取りを取得できません');
    fireEvent.change(screen.getByLabelText('製造オーダー'), { target: { value: '0000000013' } });
    await screen.findByText('一致する品物はありません');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
