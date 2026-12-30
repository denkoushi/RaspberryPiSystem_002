import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { KioskAssemblyArrivalPage } from './KioskAssemblyArrivalPage';

import type { AssemblyArrivalSeiban } from '@raspi-system/shared-types';

const load = vi.hoisted(() => vi.fn());
vi.mock('../../api/domains/kiosk', () => ({ getKioskAssemblyArrivalStatus: load }));
vi.mock('../../features/kiosk/loadBalancing/useProductionScheduleMacDeviceScope', () => ({
  useProductionScheduleMacDeviceScope: () => ({ scopeParams: {}, scopeEnabled: true })
}));

function row(fseiban: string, machineName: string): AssemblyArrivalSeiban {
  return {
    fseiban, machineName, total: 1, counts: { received: 1, partial: 0, ordered: 0, unordered: 0 },
    parts: [{ code: 'P1', name: machineName + 'の軸', status: 'received', updatedAt: null, isMaterial: false }]
  };
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter><KioskAssemblyArrivalPage /></MemoryRouter></QueryClientProvider>);
}

describe('KioskAssemblyArrivalPage', () => {
  beforeEach(() => {
    load.mockReset().mockResolvedValue({
      asOfDate: '2026-12-30',
      boards: { KUMITATE2: [row('A100', '軸１')], KUMITATE1: [row('B200', '主軸２')] }
    });
  });

  it('filters full-width model digits, resets the search and opens the selected detail', async () => {
    mount();
    await screen.findByLabelText('A100 をチェック');
    fireEvent.click(screen.getByRole('button', { name: '機種名' }));
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    expect(screen.queryByLabelText('A100 をチェック')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /B200/ }));
    expect(within(screen.getByLabelText('詳細')).getByText('主軸２の軸')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '↺' }));
    expect(screen.getByLabelText('A100 をチェック')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /B200/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('distinguishes a load error from an empty board', async () => {
    load.mockRejectedValueOnce(new Error('offline'));
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent('取得失敗');
    expect(screen.queryByText('該当なし')).not.toBeInTheDocument();
  });

  it('audit: hides unrelated detail when no board matches', async () => {
    mount();
    await screen.findByLabelText('詳細');
    fireEvent.click(screen.getByRole('button', { name: '9' }));
    expect(screen.getAllByText('該当なし')).toHaveLength(2);
    expect(screen.queryByLabelText('詳細')).not.toBeInTheDocument();
  });
});
