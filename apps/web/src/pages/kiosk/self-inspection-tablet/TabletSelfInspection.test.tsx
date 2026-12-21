import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { kioskSelfInspectionSessionPath } from '../../../features/part-measurement/selfInspectionRoutes';
import { tabletInspectionList } from '../../../features/part-measurement/selfInspectionTabletRoutes';

import { TabletMeasurementInput } from './TabletMeasurementInput';
import TabletSelfInspectionList, { movementSlipOrderNo } from './TabletSelfInspectionList';
import TabletSelfInspectionSession from './TabletSelfInspectionSession';

import type { PartMeasurementTemplateItemDto } from '../../../features/part-measurement/types';

const scan = vi.hoisted(() => ({ text: 'MO:２４１２２１０００９' }));
const api = vi.hoisted(() => ({
  schedule: vi.fn(), sessions: vi.fn(), detail: vi.fn(), authenticate: vi.fn(), autosave: vi.fn(),
  post: vi.fn(), update: vi.fn(), complete: vi.fn()
}));

vi.mock('../../../api/client', async importOriginal => ({
  ...await importOriginal<typeof import('../../../api/client')>(),
  api: { post: api.post },
  updateSelfInspectionEntry: api.update,
  completeSelfInspectionSession: api.complete,
  getResolvedClientKey: () => 'test',
  getKioskEmployees: async () => [{ id: 'worker1', displayName: '佐藤' }, { id: 'worker2', displayName: '田中' }],
  listSelfInspectionSessions: api.sessions,
  getSelfInspectionSession: api.detail,
  getSelfInspectionRegistrationPolicy: async () => ({ requireMeasuringInstrumentTag: false }),
  getKioskProductionSchedule: api.schedule,
  getKioskProductionScheduleResources: async () => ({ resourceItems: [], resourceNameMap: {} }),
  authenticateSelfInspectionMeasurementActor: api.authenticate,
  upsertSelfInspectionDraftEntry: api.autosave
}));
vi.mock('../../../api/hooks', async importOriginal => ({
  ...await importOriginal<typeof import('../../../api/hooks')>(),
  useWorkInstructionGroups: (part: string) => ({ data: part === 'SH-01' ? [{ shootingTarget: '組立' }] : [] }),
  useWorkInstructionGroup: () => ({}),
  useProcedureManualsByPart: () => ({}),
  useSelfInspectionNonconformities: () => ({})
}));
vi.mock('../../../features/barcode-scan', async importOriginal => ({
  ...await importOriginal<typeof import('../../../features/barcode-scan')>(),
  BarcodeScanModal: ({ onSuccess }: { onSuccess: (text: string) => void }) =>
    <button onClick={() => onSuccess(scan.text)}>scan</button>
}));
vi.mock('../../../features/part-measurement/usePartMeasurementDrawingBlobUrl', async importOriginal => ({
  ...await importOriginal<typeof import('../../../features/part-measurement/usePartMeasurementDrawingBlobUrl')>(),
  usePartMeasurementDrawingBlobUrl: () => ({ blobUrl: 'blob:drawing', error: null })
}));

const item: PartMeasurementTemplateItemDto = {
  id: 'p1', measurementLabel: '外径', measurementPoint: '外径', displayMarker: '1',
  sortOrder: 0, decimalPlaces: 2, nominalValue: '10', lowerLimit: '9.9', upperLimit: '10.1',
  markerXRatio: '0.2', markerYRatio: '0.5', datumSurface: 'A', unit: 'mm', valueKind: 'numeric', allowNegative: false
};
const session = {
  id: 'one', scheduleRowId: 'row', templateId: 'drawing', productNo: '2412210009', resourceCd: '581',
  fhincd: 'SH-01', fseiban: 'B24-0815', fhinmei: 'シャフト', status: 'in_progress', updatedAt: '2026-12-21',
  selfInspectionMode: 'full', plannedQuantity: 5, expectedEntryCount: 5, requiredEntryCount: 5, completedEntryCount: 0,
  entries: [], template: { items: [item], visualTemplate: { drawingImageRelativePath: 'drawing.png' } }
};
const draft = {
  id: 'entry1', entryIndex: 0, persistenceStatus: 'draft', createdByEmployeeId: 'worker2',
  updatedAt: '2026-12-21T01:00:00.000Z', values: [{ templateItemId: 'p1', value: '10.00', reviewStatus: 'NOT_REQUIRED' }]
};
const scheduleRow = {
  id: 'row', rowData: { ProductNo: session.productNo, FSIGENCD: '581', FHINCD: 'SH-01', FSEIBAN: session.fseiban },
  selfInspectionTemplateId: 'drawing', selfInspectionEntryPath: kioskSelfInspectionSessionPath('one')
};
const button = (name: string) => screen.getByRole('button', { name });
const press = (name: string) => fireEvent.click(button(name));
function mount(path = tabletInspectionList) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path={tabletInspectionList} element={<TabletSelfInspectionList />} />
      <Route path={`${tabletInspectionList}/sessions/:sessionId`} element={<TabletSelfInspectionSession />} />
    </Routes>
  </MemoryRouter></QueryClientProvider>);
}
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  api.sessions.mockImplementation(async ({ status }) => ({ sessions: status === 'in_progress'
    ? [session, { ...session, id: 'two', productNo: '2412180031', fhincd: 'AX-02' }] : [] }));
  api.schedule.mockResolvedValue({ rows: [scheduleRow], hasMore: false });
  api.detail.mockResolvedValue(session);
  api.autosave.mockResolvedValue(draft);
  api.post.mockResolvedValue({ data: { authentication: { id: 'actor-2', employee: { displayName: '田中' } } } });
});

afterEach(() => {
  scan.text = 'MO:２４１２２１０００９';
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it('文字キーで打った製造order・製番・品番を生産日程の検索に渡す', async () => {
  mount();
  await screen.findByText('SH-01');
  const field = screen.getByPlaceholderText('製造order・製番・品番');
  expect(field).toHaveAttribute('inputmode', 'none');
  fireEvent.click(field);
  expect(button('Z')).toBeEnabled();
  press('S');
  expect(screen.queryByText('AX-02')).toBeNull();
  press('H');
  await waitFor(() => expect(api.schedule).toHaveBeenCalledWith(expect.objectContaining({ q: 'SH' })));
  expect(await screen.findByRole('button', { name: '組立' })).toBeEnabled();
  press('-');
  expect(field).toHaveValue('SH-');
  press('1字消す');
  expect(field).toHaveValue('SH');
  press('しまう');
  expect(screen.queryByText('1字消す')).toBeNull();
  press('クリア');
  expect(screen.getByText('AX-02')).toBeInTheDocument();
  press('2412210009');
  expect(screen.getByRole('dialog', { name: '検査方法を選択' })).toBeInTheDocument();
});

it('カメラの移動票を10桁に正規化し、資源未指定でも1件なら選択窓からタブレット入力へ進む', async () => {
  mount();
  press('製造order・製番・品番をスキャン');
  press('scan');
  const dialog = await screen.findByRole('dialog', { name: '検査方法を選択' });
  expect(api.schedule).toHaveBeenCalledWith(expect.objectContaining({ productNos: '2412210009', selfInspectionEligibleOnly: true }));
  expect(screen.getByPlaceholderText('製造order・製番・品番')).toHaveValue('2412210009');
  const digitalInput = within(dialog).getByRole('button', { name: 'デジタル入力' });
  await waitFor(() => expect(digitalInput).toBeEnabled());
  fireEvent.click(digitalInput);
  expect(await screen.findByRole('button', { name: '作業者' })).toBeInTheDocument();
});

it('スキャンで複数の資源が該当するときは自動で選ばない', async () => {
  api.schedule.mockResolvedValue({ rows: [scheduleRow, { ...scheduleRow, id: 'other', rowData: { ...scheduleRow.rowData, FSIGENCD: '582' } }] });
  mount();
  press('製造order・製番・品番をスキャン');
  press('scan');
  await screen.findByText('582');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('名前確認で返された作業者を表示して入力を許可し、件の移動時に同じ認証IDで自動保存する', async () => {
  mount(`${tabletInspectionList}/sessions/one`);
  await screen.findByRole('button', { name: '田中' });
  expect(screen.getByLabelText('測定値選択')).toBeDisabled();
  press('田中');
  expect(await screen.findByText(/ · 田中/)).toBeInTheDocument();
  expect(api.post).toHaveBeenCalledWith('/part-measurement/self-inspection/sessions/one/measurement-actor-name-authentications',
    { employeeId: 'worker2' });
  expect(screen.getByLabelText('測定値選択')).toBeEnabled();
  press('候補');
  press('10.00');
  expect(button('2件目')).toHaveAttribute('aria-pressed', 'true');
  expect(button('1件目')).toHaveAttribute('data-done', 'draft');
  expect(button('入力を保存')).toBeDisabled();
  expect(button('自主検査を完了')).toBeDisabled();
  expect(api.authenticate).not.toHaveBeenCalled();
  await waitFor(() => expect(api.autosave).toHaveBeenCalledWith('one', expect.objectContaining({
    entryIndex: 0, measurementActorAuthenticationId: 'actor-2'
  })));
});

it('自動保存した下書きを同じ認証IDで確定し、全件保存後に完了できる', async () => {
  const one = { ...session, plannedQuantity: 1, expectedEntryCount: 1, requiredEntryCount: 1 };
  api.detail.mockResolvedValue(one);
  const confirmed = { ...draft, persistenceStatus: 'confirmed', updatedAt: '2026-12-21T01:01:00.000Z' };
  const completed = { ...one, entries: [confirmed], completedEntryCount: 1, completedAt: '2026-12-21T01:02:00.000Z' };
  api.update.mockResolvedValue(confirmed);
  api.complete.mockResolvedValue(completed);
  mount(`${tabletInspectionList}/sessions/one`);
  fireEvent.click(await screen.findByRole('button', { name: '田中' }));
  await screen.findByText(/ · 田中/);
  press('候補');
  press('10.00');
  await screen.findByText(/^下書き 自動保存済/);
  expect(button('入力を保存')).toBeEnabled();
  press('入力を保存');
  await waitFor(() => expect(api.update).toHaveBeenCalledWith('one', 'entry1', expect.objectContaining({
    measurementActorAuthenticationId: 'actor-2', ifUnmodifiedSince: draft.updatedAt
  })));
  await waitFor(() => expect(button('自主検査を完了')).toBeEnabled());
  api.detail.mockResolvedValue(completed);
  press('自主検査を完了');
  await waitFor(() => expect(api.complete).toHaveBeenCalledWith('one'));
  await waitFor(() => expect(button('自主検査を完了')).toBeDisabled());
});

it('名前確認が拒否されたら作業者の選択を残し、入力・保存・完了を許可しない', async () => {
  api.post.mockRejectedValueOnce(new Error('forbidden'));
  mount(`${tabletInspectionList}/sessions/one`);
  fireEvent.click(await screen.findByRole('button', { name: '田中' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('作業者の確認に失敗しました');
  expect(button('田中')).toBeEnabled();
  expect(screen.getByLabelText('測定値選択')).toBeDisabled();
  expect(button('入力を保存')).toBeDisabled();
  expect(button('自主検査を完了')).toBeDisabled();
  expect(api.autosave).not.toHaveBeenCalled();
});

function panel(current = item) {
  const commit = vi.fn();
  const { unmount } = render(<TabletMeasurementInput item={current} disabled={false} slots={null} onCommit={commit} value="" />);
  return { commit, unmount };
}

it('候補でテンキーと板を切り替え、再表示しても端末の選択を保持する', () => {
  const { unmount } = panel();
  expect(screen.getByRole('group', { name: '数字キー' })).toBeInTheDocument();
  press('候補');
  expect(screen.queryByRole('group', { name: '数字キー' })).toBeNull();
  expect(button('10.00')).toBeEnabled();
  unmount();
  panel();
  expect(button('候補')).toHaveAttribute('aria-pressed', 'true');
  press('候補');
  expect(screen.getByRole('group', { name: '数字キー' })).toBeInTheDocument();
});

it('公差外は同じ値を3秒以内に2回押した場合のみ確定する', () => {
  vi.useFakeTimers();
  const { commit } = panel();
  press('候補');
  press('10.11');
  act(() => vi.advanceTimersByTime(3001));
  expect(button('10.11')).toHaveAttribute('aria-pressed', 'false');
  press('10.11');
  press('10.12');
  expect(commit).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(2999));
  press('10.12');
  expect(commit).toHaveBeenCalledExactlyOnceWith('10.12', true);
});

it('広い公差では範囲から選択し、戻るで範囲の板に戻る', () => {
  const { commit } = panel({ ...item, lowerLimit: '9', upperLimit: '11' });
  press('候補');
  const range = () => screen.getAllByRole('button', { name: /〜/ })[0];
  fireEvent.click(range());
  press('戻る');
  fireEvent.click(range());
  press('9.00');
  expect(commit).toHaveBeenCalledWith('9.00', false);
});

it('百分台・千分台を順に選び、テンキーの直接入力も確定できる', () => {
  const { commit } = panel({ ...item, decimalPlaces: 3, lowerLimit: '9.979', upperLimit: '10.000' });
  fireEvent.change(screen.getByLabelText('測定値選択'), { target: { value: '9.9' } });
  fireEvent.click(screen.getAllByText('8')[0]);
  fireEvent.click(screen.getAllByText('7')[0]);
  expect(commit).toHaveBeenCalledWith('9.987', false);
  const keys = within(screen.getByRole('group', { name: '数字キー' }));
  for (const key of ['1', '0', '.', '0', '次へ']) fireEvent.click(keys.getByText(key));
  expect(commit).toHaveBeenCalledWith('10.0', false);
});

it('移動票と製番・品番のバーコードを読み分ける', async () => {
  expect(movementSlipOrderNo('0004151384$200%')).toBe('0004151384');
  expect(movementSlipOrderNo('MO:２４１２２１０００９')).toBe('2412210009');
  expect(movementSlipOrderNo('B24-0815')).toBeNull();
  expect(movementSlipOrderNo('SH-2201-03')).toBeNull();
  scan.text = 'sh-01';
  mount();
  await screen.findByText('SH-01');
  press('製造order・製番・品番をスキャン');
  press('scan');
  expect(screen.getByPlaceholderText('製造order・製番・品番')).toHaveValue('SH-01');
  await waitFor(() => expect(api.schedule).toHaveBeenCalledWith(expect.objectContaining({ q: 'SH-01' })));
  expect(screen.queryByRole('dialog', { name: '検査方法を選択' })).toBeNull();
});

it('作業者を選ぶまで初期化できない', async () => {
  mount(`${tabletInspectionList}/sessions/one`);
  await screen.findByRole('button', { name: '田中' });
  press('その他');
  expect(button('初期化')).toBeDisabled();
});
