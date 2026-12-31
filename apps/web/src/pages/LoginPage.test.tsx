import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

import { LoginPage } from './LoginPage';

const session = vi.hoisted(() => ({ login: vi.fn(), logout: vi.fn(), user: null as object | null, loading: false }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => session }));

function Destination() {
  const { pathname, search, hash } = useLocation();
  return <p>{pathname + search + hash}</p>;
}

function mount() {
  const from = { pathname: '/admin/signage', search: '?panel=emergency', hash: '#top' };
  render(<MemoryRouter initialEntries={[{ pathname: '/login', state: { from } }]}>
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="*" element={<Destination />} />
    </Routes>
  </MemoryRouter>);
}

beforeEach(() => {
  vi.resetAllMocks();
  session.user = null;
  session.loading = false;
});

it('preserves the destination including the panel and fragment', () => {
  session.user = { role: 'ADMIN' };
  mount();
  expect(screen.getByText('/admin/signage?panel=emergency#top')).toBeVisible();
});

it('disables submit while the session is loading', () => {
  session.loading = true;
  mount();
  expect(screen.getByRole('button', { name: '送信中...' })).toBeDisabled();
});

it('lets the user retry after a failure and sends only the selected MFA method', async () => {
  session.login.mockRejectedValueOnce(new Error('retry')).mockResolvedValueOnce(undefined);
  mount();
  fireEvent.change(screen.getByLabelText('ユーザー名'), { target: { value: 'sample' } });
  fireEvent.change(screen.getByLabelText('パスワード'), { target: { value: 'example' } });
  const submit = screen.getByRole('button', { name: 'ログイン' });
  fireEvent.click(submit);
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(session.login).toHaveBeenCalledWith('sample', 'example', { rememberMe: false, totpCode: undefined, backupCode: undefined });
  fireEvent.change(screen.getByLabelText(/ワンタイムコード/), { target: { value: '012345' } });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(submit);
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(session.login).toHaveBeenLastCalledWith('sample', 'example', { rememberMe: true, totpCode: '012345', backupCode: undefined });
});
