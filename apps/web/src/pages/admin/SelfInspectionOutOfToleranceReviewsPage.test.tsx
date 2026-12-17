import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { SelfInspectionOutOfToleranceReviewsPage } from './SelfInspectionOutOfToleranceReviewsPage';

const reviews = vi.hoisted(() => vi.fn(() => ({ isLoading: false, isError: true })));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { role: 'ADMIN' } })
}));
vi.mock('../../api/hooks', () => ({
  useSelfInspectionOutOfToleranceReviews: reviews,
  useApproveSelfInspectionOutOfToleranceReview: () => ({})
}));

it('U116: reports an out-of-tolerance review fetch failure without showing the empty state', () => {
  render(<SelfInspectionOutOfToleranceReviewsPage />);
  expect(screen.getByRole('alert')).toHaveTextContent('取得に失敗しました。');
  expect(screen.queryByText('承認待ちの公差外測定値はありません。')).not.toBeInTheDocument();
});

it('requests reviews for the selected plant', () => {
  localStorage.removeItem('kiosk-plant');
  render(<SelfInspectionOutOfToleranceReviewsPage />);
  expect(reviews).toHaveBeenLastCalledWith({ enabled: true, plant: 'mishima' });
  fireEvent.click(screen.getByRole('button', { name: '三島' }));
  expect(reviews).toHaveBeenLastCalledWith({ enabled: true, plant: 'sendai' });
  localStorage.removeItem('kiosk-plant');
});
