import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

import { DashboardPage } from './DashboardPage';
import { LocalLlmAdminPage } from './LocalLlmAdminPage';
import { PhotoGallerySeedPage } from './PhotoGallerySeedPage';
import { PhotoLoanLabelReviewsPage } from './PhotoLoanLabelReviewsPage';

const api = vi.hoisted(() => ({ role: 'MANAGER', list: vi.fn(), seed: vi.fn() }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: api.role } }) }));
vi.mock('../../api/client', () => ({ listBusinessHermesProactiveSuggestions: api.list }));
vi.mock('../../api/hooks', () => ({
  useEmployees: () => ({ data: [] }), useItems: () => ({}), useActiveLoans: () => ({ data: [1, 2] }),
  useClientStatuses: () => ({}), useClientAlerts: () => ({}), useAcknowledgeAlert: () => ({}),
  usePhotoLabelReviews: () => ({ data: [] }), usePostPhotoGallerySeed: () => ({ mutate: api.seed })
}));
vi.mock('../../components/common/ProtectedImage', () => ({ ProtectedImage: () => null }));
vi.mock('../../features/admin/local-llm/LocalLlmStatusSection', () => ({ LocalLlmStatusSection: () => <p>status</p> }));
vi.mock('../../features/admin/local-llm/LocalLlmChatSection', () => ({ LocalLlmChatSection: () => <p>chat</p> }));

beforeEach(() => {
  vi.resetAllMocks();
  api.role = 'MANAGER';
});

it('distinguishes zero, missing and nonzero counts without requesting admin suggestions for managers', () => {
  render(<MemoryRouter><DashboardPage /></MemoryRouter>);
  for (const value of ['0', '--', '2']) expect(screen.getByText(value)).toBeVisible();
  expect(api.list).not.toHaveBeenCalled();
});

it('recovers the suggestion list after a failed load', async () => {
  api.role = 'ADMIN';
  api.list.mockRejectedValueOnce(new Error()).mockResolvedValueOnce([]);
  render(<MemoryRouter><DashboardPage /></MemoryRouter>);
  expect(await screen.findByRole('alert')).toHaveTextContent('提案を取得できません');
  fireEvent.click(screen.getByRole('button', { name: '再読み込み' }));
  expect(await screen.findByText('確認できる提案はありません。')).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each(['ADMIN', 'MANAGER'])('renders LocalLLM status and chat for %s', role => {
  api.role = role;
  render(<LocalLlmAdminPage />);
  expect(screen.getByText('status')).toBeVisible();
  expect(screen.getByText('chat')).toBeVisible();
});

it('renders the empty photo review list', () => {
  render(<PhotoLoanLabelReviewsPage />);
  expect(screen.getByText('対象の貸出がありません。')).toBeVisible();
});

it('requires a photo and a nonblank label and trims the submitted value', () => {
  render(<PhotoGallerySeedPage />);
  const button = screen.getByRole('button', { name: '登録' });
  const image = new File(['sample'], 'sample.jpg', { type: 'image/jpeg' });
  fireEvent.change(screen.getByLabelText('JPEG 画像'), { target: { files: [image] } });
  fireEvent.change(screen.getByLabelText(/教師ラベル/), { target: { value: '  ' } });
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/教師ラベル/), { target: { value: ' ペンチ ' } });
  fireEvent.click(button);
  expect(api.seed).toHaveBeenCalledWith({ image, canonicalLabel: 'ペンチ' }, expect.any(Object));
});
