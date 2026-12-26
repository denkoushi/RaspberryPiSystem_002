import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import { expect, it, vi } from 'vitest';

import { getKioskDocuments, reprocessKioskDocument } from '../../api/client';

import { KioskDocumentsAdminPage } from './KioskDocumentsAdminPage';

vi.mock('../../api/client', async (original) => ({
  ...(await original<typeof import('../../api/client')>()),
  getKioskDocuments: vi.fn(),
  reprocessKioskDocument: vi.fn(),
}));
vi.mock('../../api/hooks', async (original) => ({
  ...(await original<typeof import('../../api/hooks')>()),
  useBackupConfig: () => ({ data: undefined, isLoading: false, isError: false }),
}));

it('再処理を断られた文書のところに理由を出す', async () => {
  vi.mocked(getKioskDocuments).mockResolvedValue(['一', '二'].map((title) => ({
    id: title, title, enabled: true, ocrStatus: 'COMPLETED', sourceType: 'MANUAL', createdAt: '2026-12-26T00:00:00Z',
  })) as never);
  vi.mocked(reprocessKioskDocument).mockRejectedValue(new AxiosError('failed', undefined, undefined, undefined, {
    status: 503, data: { message: 'AI は別の用途で使用中です。12:18 ごろ再開します。' },
  } as AxiosResponse));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><KioskDocumentsAdminPage /></QueryClientProvider>);

  const buttons = await screen.findAllByRole('button', { name: '再処理' });
  fireEvent.click(buttons[1]!);

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('AI は別の用途で使用中です。12:18 ごろ再開します。');
  expect(within(alert.closest('tr')!).getAllByText('二').length).toBeGreaterThan(0);
});
