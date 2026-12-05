import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { ViewerRoot } from './ViewerRoot';

vi.mock('../api/hooks/system', () => ({
  useDeployStatus: () => ({ data: { isMaintenance: true }, isError: false })
}));
vi.mock('../api/hooks/kiosk', () => ({
  useKioskConfig: () => ({ data: undefined })
}));
vi.mock('../pages/kiosk/KioskViewerPage', () => ({
  KioskViewerPage: () => <div>viewer-content</div>
}));

it('shows the maintenance screen in place of the viewer during deployment', () => {
  render(<ViewerRoot />);
  expect(screen.getByRole('heading', { name: 'メンテナンス中' })).toBeInTheDocument();
  expect(screen.queryByText('viewer-content')).not.toBeInTheDocument();
});
