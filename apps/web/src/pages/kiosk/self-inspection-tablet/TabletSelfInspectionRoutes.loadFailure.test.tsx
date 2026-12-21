import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { AppErrorBoundary } from '../../../components/AppErrorBoundary';
import { tabletInspectionList } from '../../../features/part-measurement/selfInspectionTabletRoutes';

import TabletSelfInspectionRoutes from './TabletSelfInspectionRoutes';

const failure = vi.hoisted(() => new TypeError('Failed to fetch dynamically imported module: /assets/tabletInspectionData.js'));
// 画面を出す前の準備が reject した場合。import() の失敗も同じ catch に入る。
vi.mock('../../../features/kiosk/offlineImageCache/kioskImageIndexedDb', async importOriginal => ({
  ...await importOriginal<typeof import('../../../features/kiosk/offlineImageCache/kioskImageIndexedDb')>(),
  imageIdentity: async () => { throw failure; }
}));

it('読み込みに失敗したら白い画面で止まらず、元のエラーを復旧の仕組みに渡す', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const decide = vi.fn(() => ({ kind: 'stop' as const }));
  render(<AppErrorBoundary runtimeRecovery={{ decide, replace: vi.fn(), reload: vi.fn() }}>
    <MemoryRouter initialEntries={[tabletInspectionList]}>
      <Routes><Route path={`${tabletInspectionList}/*`} element={<TabletSelfInspectionRoutes />} /></Routes>
    </MemoryRouter>
  </AppErrorBoundary>);
  expect(await screen.findByRole('button', { name: '画面を再読み込み' })).toBeVisible();
  expect(decide).toHaveBeenCalledWith(failure);
});
