import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { CsvImportPage } from './CsvImportPage';
import { MasterImportPage } from './MasterImportPage';

const api = vi.hoisted(() => ({ upload: vi.fn(), save: vi.fn(), config: vi.fn() }));
vi.mock('../../api/hooks', () => ({
  useImportMasterSingle: () => ({ mutateAsync: api.upload }),
  useCsvImportConfig: api.config,
  useCsvImportConfigMutations: () => ({ upsert: { mutateAsync: api.save } })
}));
vi.mock('../../features/admin/csv-import/ProcedureMaterialGmailScheduleCard', () => ({ ProcedureMaterialGmailScheduleCard: () => null }));
vi.mock('./CsvImportSchedulePage', () => ({ CsvImportSchedulePage: () => <p>予定一覧</p> }));

beforeEach(() => {
  vi.resetAllMocks();
  api.config.mockReturnValue({});
});

it.each([
  ['employees', 'employees.csv'], ['items', 'items.csv'], ['measuringInstruments', 'measuring-instruments.csv'],
  ['riggingGears', 'rigging-gears.csv'], ['machines', 'machines.csv']
])('isolates the %s upload and clears its selection after success', async (type, filename) => {
  const { container } = render(<MasterImportPage />);
  const file = new File(['sample'], filename);
  const forms = Array.from(container.querySelectorAll('form'));
  const form = forms.find(f => f.closest('section')?.textContent?.includes(filename));
  const input = form!.querySelector<HTMLInputElement>('input[type=file]')!;
  const clear = vi.spyOn(input, 'value', 'set');
  const button = form!.querySelector('button[type=submit]')!;
  expect(button).toBeDisabled();
  fireEvent.change(input, { target: { files: [file] } });
  expect(screen.getAllByRole('button', { name: '取り込み開始' }).filter(b => !b.hasAttribute('disabled'))).toEqual([button]);
  fireEvent.click(button);
  expect(api.upload).toHaveBeenCalledExactlyOnceWith({ type, file, replaceExisting: false });
  await waitFor(() => expect(button).toBeDisabled());
  expect(screen.queryByText(/選択中:/)).toBeNull();
  expect(clear).toHaveBeenCalledWith('');
  clear.mockRestore();
  fireEvent.change(input, { target: { files: [file] } });
  expect(button).toBeEnabled();
});

it('blocks an empty column definition before saving', () => {
  api.config.mockReturnValue({ data: { enabled: true, allowedManualImport: false, allowedScheduledImport: false, importStrategy: 'UPSERT', columnDefinitions: [] } });
  render(<CsvImportPage />);
  fireEvent.click(screen.getByRole('button', { name: '設定を保存' }));
  expect(screen.getByText('列定義が空です。')).toBeVisible();
  expect(api.save).not.toHaveBeenCalled();
  expect(screen.getByText(/手動取り込みが無効/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '自動' }));
  expect(screen.getByText(/自動取り込みが無効/)).toBeVisible();
});

it('removes manual forms for dashboard CSV and allows the schedule view', () => {
  render(<CsvImportPage />);
  fireEvent.change(screen.getByRole('option', { name: 'CSVダッシュボード' }).parentElement!, { target: { value: 'csvDashboards' } });
  expect(screen.queryByText('USB 一括登録')).toBeNull();
  expect(screen.getByText(/手動取り込みを想定していません/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '自動' }));
  expect(screen.getByText('予定一覧')).toBeVisible();
});
