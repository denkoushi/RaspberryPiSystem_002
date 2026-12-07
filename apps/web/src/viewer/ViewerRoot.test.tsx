import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { kioskQueryKeys } from '../api/queryKeys/kiosk';

import { ViewerRoot } from './ViewerRoot';

const { getKioskConfig, maintenance, renderViewer } = vi.hoisted(() => ({
  getKioskConfig: vi.fn(),
  maintenance: { active: true },
  renderViewer: vi.fn()
}));

vi.mock('../api/hooks/system', () => ({
  useDeployStatus: () => ({ data: { isMaintenance: maintenance.active }, isError: false })
}));
vi.mock('../api/client', () => ({ getKioskConfig }));
vi.mock('../pages/kiosk/KioskViewerPage', () => ({
  KioskViewerPage: () => { renderViewer(); return <div>viewer-content</div>; }
}));

const mount = (client: QueryClient) => render(<QueryClientProvider client={client}><ViewerRoot /></QueryClientProvider>);

it('shows the maintenance screen in place of the viewer during deployment', () => {
  getKioskConfig.mockResolvedValue({ theme: 'factory-dark' });
  mount(new QueryClient());
  expect(screen.getByRole('heading', { name: 'メンテナンス中' })).toBeInTheDocument();
  expect(screen.queryByText('viewer-content')).not.toBeInTheDocument();
});

it('polls the kiosk config without drawing the viewer again', async () => {
  vi.useFakeTimers();
  maintenance.active = false;
  const initial = { greeting: '最初の設定' };
  const updated = { greeting: '更新された設定' };
  getKioskConfig.mockReset().mockResolvedValueOnce(initial).mockResolvedValueOnce(updated);
  const client = new QueryClient();
  const { unmount } = mount(client);
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(client.getQueryData(kioskQueryKeys.configAll)).toEqual(initial);
    expect(screen.getByText('viewer-content')).toBeInTheDocument();
    renderViewer.mockClear();

    await act(async () => { await vi.advanceTimersByTimeAsync(60_001); });
    expect(getKioskConfig).toHaveBeenCalledTimes(2);
    expect(client.getQueryData(kioskQueryKeys.configAll)).toEqual(updated);
    expect(renderViewer).not.toHaveBeenCalled();
  } finally {
    unmount();
    maintenance.active = true;
    vi.useRealTimers();
  }
});
