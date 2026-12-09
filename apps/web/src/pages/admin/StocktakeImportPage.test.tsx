import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../../api/http';

import { StocktakeImportPage } from './StocktakeImportPage';

const session = vi.hoisted(() => ({ role: 'ADMIN' }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: session.role } }) }));
vi.mock('../../api/http', () => ({ api: { post: vi.fn(), delete: vi.fn() } }));

const mount = () => render(<QueryClientProvider client={new QueryClient()}><StocktakeImportPage /></QueryClientProvider>);

beforeEach(() => {
  vi.resetAllMocks();
  session.role = 'ADMIN';
});

describe('StocktakeImportPage', () => {
  it('uploads the chosen CSV and shows row-level errors', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: { added: 3, updated: 2, errors: [{ line: 6, reason: '品番を入力してください' }] } });
    mount();
    const upload = screen.getByRole('button', { name: '取り込む' });
    expect(upload).toBeDisabled();
    fireEvent.change(screen.getByLabelText('CSV・Excel'), { target: { files: [new File(['機種名,製番,品名,個数,品番'], 'parts.csv')] } });
    fireEvent.click(upload);
    expect(await screen.findByRole('status')).toHaveTextContent('追加 3件 更新 2件 エラー 1行');
    expect(screen.getByText('6行目 品番を入力してください')).toBeInTheDocument();
    const [path, body] = vi.mocked(api.post).mock.calls[0];
    expect(path).toBe('/admin/stocktake/import');
    expect((body as FormData).get('file')).toMatchObject({ name: 'parts.csv' });
  });

  it('only deletes when the administrator confirms', async () => {
    vi.mocked(api.delete).mockResolvedValue({ data: { deleted: 3, unlisted: 2 } });
    mount();
    const remove = screen.getByRole('button', { name: '全件削除' });
    fireEvent.click(remove);
    fireEvent.click(within(screen.getByRole('dialog', { name: '全件削除' })).getByRole('button', { name: 'やめる' }));
    expect(api.delete).not.toHaveBeenCalled();
    fireEvent.click(remove);
    fireEvent.click(within(screen.getByRole('dialog', { name: '全件削除' })).getByRole('button', { name: '全件削除' }));
    expect(await screen.findByRole('status')).toHaveTextContent('削除 3件 対象解除 2件');
    expect(api.delete).toHaveBeenCalledExactlyOnceWith('/admin/stocktake/targets');
  });

  it('does not offer import or delete to a non-administrator', () => {
    session.role = 'MANAGER';
    mount();
    expect(screen.getByText('操作権限がありません')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '全件削除' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('CSV・Excel')).not.toBeInTheDocument();
  });
});
