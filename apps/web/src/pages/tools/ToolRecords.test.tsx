import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { HistoryPage } from './HistoryPage';
import { InspectionItemsPage } from './InspectionItemsPage';
import { InspectionRecordsPage } from './InspectionRecordsPage';
import { MachinesUninspectedPage } from './MachinesUninspectedPage';
import { MeasuringInstrumentGenresPage } from './MeasuringInstrumentGenresPage';

const history = vi.fn();
const machines = vi.fn();
const create = vi.fn();
const remove = vi.fn();
const confirm = vi.fn();
const mutations = () => ({ create: { mutateAsync: create }, update: {}, remove: { mutateAsync: remove } });
vi.mock('../../api/client', () => ({ api: {} }));
vi.mock('../../components/common/ProtectedImage', () => ({ ProtectedImage: () => null }));
vi.mock('../../components/ProtectedImage', () => ({ ProtectedImage: () => null }));
vi.mock('../../contexts/ConfirmContext', () => ({ useConfirm: () => confirm }));
vi.mock('../../api/hooks', () => ({
  useTransactions: (...args: unknown[]) => history(...args),
  useCsvDashboards: () => ({ data: [{ id: 'csv', name: '日報' }] }),
  useUninspectedMachines: (...args: unknown[]) => machines(...args),
  useMeasuringInstrumentGenres: () => ({ data: [{ id: 'a', name: '寸法' }, { id: 'b', name: '質量' }] }),
  useMeasuringInstrumentGenreMutations: () => mutations(),
  useGenreInspectionItemMutations: () => mutations(),
  useGenreInspectionItems: () => ({ data: [{ id: 'check', name: '外観', content: '', criteria: '', method: '', order: 2 }] }),
  useMeasuringInstrument: () => ({}), useInspectionRecords: () => ({ data: [] }),
  useInspectionRecordCreate: () => ({ mutateAsync: create })
}));

beforeEach(() => vi.resetAllMocks());

it('preserves the historical names when master records change', () => {
  history.mockReturnValue({ data: { page: 1, pageSize: 20, total: 1, transactions: [{
    id: 'tx', action: 'BORROW', createdAt: '2026-12-30T00:00:00Z',
    details: { itemSnapshot: { name: '旧工具' }, employeeSnapshot: { name: '旧担当' } },
    loan: { item: { name: '新工具' } }, actorEmployee: { displayName: '新担当' }
  }] } });
  render(<HistoryPage />);
  expect(screen.getByText('旧工具')).toBeInTheDocument();
  expect(screen.getByText('旧担当')).toBeInTheDocument();
  expect(screen.getByText('次へ')).toBeDisabled();
});

it('resets pagination on filter application', () => {
  history.mockImplementation((page: number) => ({ data: { page, total: 21, pageSize: 20, transactions: [] } }));
  render(<HistoryPage />);
  fireEvent.click(screen.getByText('次へ'));
  expect(screen.getByText('2 / 2')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('開始日時'), { target: { value: '2026-12-30T09:00' } });
  fireEvent.click(screen.getByText('フィルタ適用'));
  expect(history).toHaveBeenLastCalledWith(1, expect.objectContaining({ startDate: '2026-12-30T09:00' }));
});

it('holds the date and dashboard selection until search and distinguishes fetch errors', () => {
  machines.mockReturnValue({ isError: true });
  render(<MachinesUninspectedPage />);
  expect(screen.getByText('抽出')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('対象日（JST）'), { target: { value: '2026-12-01' } });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'csv' } });
  expect(machines).toHaveBeenLastCalledWith(expect.anything(), { enabled: false });
  fireEvent.click(screen.getByText('抽出'));
  expect(machines).toHaveBeenLastCalledWith({ csvDashboardId: 'csv', date: '2026-12-01' }, { enabled: true });
  expect(screen.getByText('未点検一覧の取得に失敗しました。')).toBeInTheDocument();
});

it('trims genre names and refuses whitespace-only input', async () => {
  render(<MeasuringInstrumentGenresPage />);
  const input = screen.getByLabelText('ジャンル名');
  fireEvent.change(input, { target: { value: '   ' } });
  fireEvent.click(screen.getByText('登録'));
  expect(create).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: '  角度  ' } });
  fireEvent.click(screen.getByText('登録'));
  await waitFor(() => expect(input).toHaveValue(''));
  expect(create).toHaveBeenCalledExactlyOnceWith({ name: '角度' });
});

it('drops an edit on genre change and respects a declined deletion', async () => {
  confirm.mockResolvedValue(false);
  render(<InspectionItemsPage />);
  const genre = screen.getByRole('combobox');
  fireEvent.change(genre, { target: { value: 'a' } });
  fireEvent.click(screen.getByText('編集'));
  expect(screen.getByLabelText('項目名')).toHaveValue('外観');
  fireEvent.change(genre, { target: { value: 'b' } });
  expect(screen.getByLabelText('項目名')).toHaveValue('');
  fireEvent.click(screen.getByText('削除'));
  await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
  expect(remove).not.toHaveBeenCalled();
});

it('records an inspection without linking a loan and clears the form', async () => {
  render(<InspectionRecordsPage />);
  expect(screen.getByText('記録登録')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('計測機器ID'), { target: { value: 'meter' } });
  fireEvent.change(screen.getAllByLabelText('従業員ID').at(-1)!, { target: { value: 'employee' } });
  fireEvent.change(screen.getByLabelText('点検項目ID'), { target: { value: 'check' } });
  fireEvent.click(screen.getByText('記録登録'));
  await waitFor(() => expect(screen.getByLabelText('点検項目ID')).toHaveValue(''));
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    measuringInstrumentId: 'meter', employeeId: 'employee', inspectionItemId: 'check', result: 'PASS', loanId: undefined
  }));
});

it.each([
  ['instrumentSnapshot', 'measuringInstrument'],
  ['riggingSnapshot', 'riggingGear']
])('uses %s for borrows and the master for returns in history and CSV', async (snapshot, asset) => {
  const loan = { item: null, [asset]: { name: '現在の名称' } };
  history.mockReturnValue({ data: { page: 1, pageSize: 20, total: 2, transactions: [{
    id: 'tx', action: 'BORROW', createdAt: '2026-12-30T00:00:00Z',
    details: { [snapshot]: { name: '点検対象', managementNumber: 'M1' } }, loan
  }, {
    id: 'return', action: 'RETURN', createdAt: '2026-12-30T01:00:00Z', details: { note: null }, loan
  }] } });
  render(<HistoryPage />);
  expect(screen.queryByText('点検対象')).toBeInTheDocument();
  expect(screen.getByText('現在の名称')).toBeInTheDocument();
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const createObjectURL = vi.fn((_blob: Blob) => 'blob:history');
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = createObjectURL;
    static revokeObjectURL = vi.fn();
  });
  try {
    fireEvent.click(screen.getByText('CSVエクスポート'));
    const reader = new FileReader();
    const csv = new Promise(resolve => { reader.onload = () => resolve(reader.result); });
    reader.readAsText(createObjectURL.mock.calls[0][0]);
    expect(await csv).toContain('"BORROW","点検対象"');
    expect(await csv).toContain('"RETURN","現在の名称"');
  } finally {
    vi.unstubAllGlobals();
    click.mockRestore();
  }
});
