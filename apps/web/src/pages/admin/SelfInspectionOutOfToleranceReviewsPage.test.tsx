import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { SelfInspectionOutOfToleranceReviewsPage } from './SelfInspectionOutOfToleranceReviewsPage';

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { role: 'ADMIN' } })
}));
vi.mock('../../api/hooks', () => ({
  useSelfInspectionOutOfToleranceReviews: () => ({ isLoading: false, isError: true }),
  useApproveSelfInspectionOutOfToleranceReview: () => ({})
}));

it('U116: reports an out-of-tolerance review fetch failure without showing the empty state', () => {
  render(<SelfInspectionOutOfToleranceReviewsPage />);
  expect(screen.getByRole('alert')).toHaveTextContent('取得に失敗しました。');
  expect(screen.queryByText('承認待ちの公差外測定値はありません。')).not.toBeInTheDocument();
});
