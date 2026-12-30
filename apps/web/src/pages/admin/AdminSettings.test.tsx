import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { KioskSettingsPage } from './KioskSettingsPage';
import { ProductionScheduleSettingsPage } from './ProductionScheduleSettingsPage';

const api = vi.hoisted(() => ({ tabs: vi.fn(), resources: vi.fn(), csv: vi.fn() }));
vi.mock('../../api/hooks', () => ({
  useKioskNavTabOrderSettings: () => ({}),
  useUpdateKioskNavTabOrderSettings: () => ({ mutateAsync: api.tabs }),
  useClients: () => ({}),
  useProductionScheduleResourceCategorySettings: () => ({}),
  useProductionScheduleProcessingTypeOptions: () => ({}),
  useProductionScheduleResourceCodeMappings: () => ({}),
  useProductionScheduleDueManagementAccessPasswordSettings: () => ({}),
  useUpdateProductionScheduleResourceCategorySettings: () => ({ mutateAsync: api.resources }),
  useUpdateProductionScheduleDueManagementAccessPassword: () => ({}),
  useUpdateProductionScheduleProcessingTypeOptions: () => ({}),
  useUpdateProductionScheduleResourceCodeMappings: () => ({}),
  useImportProductionScheduleResourceCodeMappingsFromCsv: () => ({ mutateAsync: api.csv })
}));
vi.mock('../../features/kiosk/inquiry/KioskInquiryReceiverSettings', () => ({ KioskInquiryReceiverSettings: () => null }));
vi.mock('./ProductionScheduleLoadBalancingSettingsSection', () => ({ ProductionScheduleLoadBalancingSettingsSection: () => null }));
vi.mock('./ProductionScheduleSameModelResourceGroupsCard', () => ({ ProductionScheduleSameModelResourceGroupsCard: () => null }));

beforeEach(() => { vi.resetAllMocks(); });

it('keeps the first and last kiosk tabs inside the list and resets the draft without saving', () => {
  render(<KioskSettingsPage />);
  const rows = () => screen.getAllByRole('listitem').map(row => row.textContent);
  const before = rows();
  expect(screen.getAllByText('上へ')[0]).toBeDisabled();
  expect(screen.getAllByText('下へ').at(-1)).toBeDisabled();
  fireEvent.click(screen.getAllByText('下へ')[0]);
  expect(rows()).toEqual([before[1], before[0], ...before.slice(2)]);
  fireEvent.click(screen.getByText('変更を戻す'));
  expect(rows()).toEqual(before);
  expect(screen.getByText('保存')).toBeDisabled();
  expect(api.tabs).not.toHaveBeenCalled();
});

it('deduplicates and sorts the excluded resource codes', async () => {
  render(<ProductionScheduleSettingsPage />);
  fireEvent.change(screen.getByPlaceholderText('例: 10, MSZ'), { target: { value: ' B, A, , B' } });
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(await screen.findByText('設定を保存しました')).toBeVisible();
  expect(api.resources).toHaveBeenCalledWith({ location: 'shared', cuttingExcludedResourceCds: ['A', 'B'] });
});

it('requires a mapping file and defaults the import to dry run', async () => {
  api.csv.mockResolvedValue({ location: 'shared', dryRun: true, skippedUnknownResourceCds: [] });
  const { container } = render(<ProductionScheduleSettingsPage />);
  const button = screen.getByText('CSVを取り込む');
  fireEvent.click(button);
  expect(screen.getByText('CSVファイルを選択してください')).toBeVisible();
  expect(api.csv).not.toHaveBeenCalled();
  const csvText = 'FSIGENCD,GroupCD\nA,1';
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [{ text: async () => csvText }] } });
  fireEvent.click(button);
  await waitFor(() => expect(api.csv).toHaveBeenCalledWith({ location: 'shared', csvText, dryRun: true }));
});
