import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { KioskProcedureBoardPage } from './KioskProcedureBoardPage';

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../../api/client', () => ({ api }));
vi.mock('../../features/procedure-board/ProcedureBoard', () => ({
  ProcedureBoard: ({ title }: { title: string }) => <h2>{title}</h2>
}));

const root = '/kiosk/procedure-boards';
const device = '/mobile-placement/client-capabilities';
const knowledge = '/hermes-knowledge/capabilities';

function mount(path = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}>
    <Routes><Route path="/:procedureId?" element={<KioskProcedureBoardPage />} /></Routes>
  </MemoryRouter></QueryClientProvider>);
}

describe('KioskProcedureBoardPage', () => {
  beforeEach(() => { api.get.mockReset(); });

  it.each([device, knowledge])('does not request cases or materials when %s is disabled', async blocked => {
    api.get.mockImplementation(async (path: string) => ({ data: {
      procedureBoardEnabled: path !== blocked, enabled: path !== blocked
    } }));
    mount('/direct');
    expect(await screen.findByRole('alert')).toHaveTextContent('手順づくりは無効です');
    expect(api.get.mock.calls.map(([path]) => path).sort()).toEqual([device, knowledge].sort());
  });

  it('preserves earlier links while following an encoded cursor', async () => {
    api.get.mockResolvedValueOnce({ data: { procedureBoardEnabled: true } })
      .mockResolvedValueOnce({ data: { enabled: true } })
      .mockResolvedValueOnce({ data: { procedures: [{ procedureId: 'a', title: '最初' }], nextCursor: 'a+b/' } })
      .mockResolvedValueOnce({ data: { procedures: [{ procedureId: 'b & c', title: '次' }], nextCursor: null } });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '続きを読み込む' }));
    expect(await screen.findByRole('link', { name: '次' })).toHaveAttribute('href', '/kiosk/procedure-board/b%20%26%20c');
    expect(api.get).toHaveBeenCalledWith(root + '/procedures?cursor=a%2Bb%2F');
    expect(screen.getByRole('link', { name: '最初' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '続きを読み込む' })).not.toBeInTheDocument();
  });

  it('reports a missing material page instead of opening an incomplete board', async () => {
    api.get.mockImplementation(async (path: string) => {
      if (path.endsWith('/materials')) return { data: { materials: [], nextCursor: 'next' } };
      if (path.endsWith('?cursor=next')) throw new Error('offline');
      return { data: { enabled: true, procedureBoardEnabled: true, procedures: [], nextCursor: null } };
    });
    mount('/direct');
    expect(await screen.findByRole('alert')).toHaveTextContent('素材を読み込めませんでした');
    expect(api.get).toHaveBeenCalledWith(root + '/direct/materials?cursor=next');
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });
});
