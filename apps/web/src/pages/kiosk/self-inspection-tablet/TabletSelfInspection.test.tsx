import { webcrypto } from 'node:crypto';

import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import { BrowserRouter, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useKioskPlant } from '../../../features/kiosk/plant/useKioskPlant';
import { installPopStateGuards } from '../../../features/navigation/popStateGuards';
import { kioskSelfInspectionSessionPath } from '../../../features/part-measurement/selfInspectionRoutes';
import { tabletInspectionList } from '../../../features/part-measurement/selfInspectionTabletRoutes';

import { TabletMeasurementInput } from './TabletMeasurementInput';
import TabletSelfInspectionList, { movementSlipOrderNo } from './TabletSelfInspectionList';
import TabletSelfInspectionRoutes from './TabletSelfInspectionRoutes';
import TabletSelfInspectionSession from './TabletSelfInspectionSession';

import type { PartMeasurementTemplateItemDto } from '../../../features/part-measurement/types';

// 本番(main.tsx)と同じく、BrowserRouter より先に登録する。
installPopStateGuards();

const scan = vi.hoisted(() => ({ text: 'MO:２４１２２１０００９' }));
const api = vi.hoisted(() => ({
  employees: vi.fn(), resources: vi.fn(), schedule: vi.fn(), sessions: vi.fn(), detail: vi.fn(), authenticate: vi.fn(), autosave: vi.fn(),
  post: vi.fn(), create: vi.fn(), update: vi.fn(), complete: vi.fn()
}));

const db = vi.hoisted(() => new Map<string, unknown>());
const drawing = vi.hoisted(() => ({ url: 'blob:drawing' as string | null }));
vi.mock('../../../features/mobile-placement/local-data/mobileLocalDataStore', () => ({
  mobileLocalDataStore: {
    readFeatureData: async (key: string) => structuredClone(db.get(key)),
    writeFeatureData: async (key: string, value: unknown) => db.set(key, structuredClone(value)),
    listFeatureDataKeys: async (prefix: string) => [...db.keys()].filter(k => k.startsWith(prefix))
  }
}));
vi.mock('../../../features/kiosk/offlineImageCache/kioskImageIndexedDb', async importOriginal => ({
  ...await importOriginal<typeof import('../../../features/kiosk/offlineImageCache/kioskImageIndexedDb')>(),
  imageIdentity: async () => ({ devicePartition: 'tablet' })
}));
vi.mock('../../../api/client', async importOriginal => ({
  ...await importOriginal<typeof import('../../../api/client')>(),
  api: { post: api.post },
  createSelfInspectionEntry: api.create,
  updateSelfInspectionEntry: api.update,
  completeSelfInspectionSession: api.complete,
  getResolvedClientKey: () => 'test',
  getKioskEmployees: api.employees,
  issueSelfInspectionPaperReport: async () => ({ report: { id: 'paper1' } }),
  listSelfInspectionSessions: api.sessions,
  getSelfInspectionSession: api.detail,
  getSelfInspectionRegistrationPolicy: async () => ({ requireMeasuringInstrumentTag: false }),
  getKioskProductionSchedule: api.schedule,
  getKioskProductionScheduleResources: api.resources,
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
  usePartMeasurementDrawingBlobUrl: () => ({ blobUrl: drawing.url, error: null })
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
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = (name: string) => fireEvent.click(button(name));
function List() {
  const [plant, setPlant] = useKioskPlant();
  return <TabletSelfInspectionList key={plant} plant={plant} setPlant={setPlant} />;
}
function mount(path = tabletInspectionList) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path={tabletInspectionList} element={<List />} />
      <Route path={`${tabletInspectionList}/sessions/:sessionId`} element={<TabletSelfInspectionSession />} />
      <Route path={`${tabletInspectionList}/record-approvals`} element={<div>承認画面</div>} />
      <Route path={`${tabletInspectionList}/paper-reports/paper1/print`} element={<div>印刷画面</div>} />
    </Routes>
  </MemoryRouter></QueryClientProvider>);
}
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  api.employees.mockResolvedValue([
    { id: 'worker1', displayName: '佐藤', department: '仙台 製造部', section: '機械課' },
    { id: 'worker2', displayName: '田中', department: '製造部', section: '機械課' },
    { id: 'worker3', displayName: '鈴木', department: '製造部', section: '組立課' }
  ]);
  api.sessions.mockImplementation(async ({ status }) => ({ sessions: status === 'in_progress'
    ? [session, { ...session, id: 'two', productNo: '2412180031', fhincd: 'AX-02' }] : [] }));
  api.resources.mockResolvedValue({ resourceItems: [], resourceNameMap: {} });
  api.schedule.mockResolvedValue({ rows: [scheduleRow], hasMore: false });
  api.detail.mockResolvedValue(session);
  api.autosave.mockResolvedValue(draft);
  api.post.mockResolvedValue({ data: { authentication: { id: 'actor-2', employee: { displayName: '田中' } } } });
});

afterEach(() => {
  scan.text = 'MO:２４１２２１０００９';
  drawing.url = 'blob:drawing';
  cleanup();
  db.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it('一覧の品名の右に工順を出し、工順の無い行には出さない', async () => {
  api.sessions.mockImplementation(async ({ status }) => ({ sessions: status === 'in_progress'
    ? [{ ...session, fkojun: '210' }, { ...session, id: 'two', productNo: '2412180031', fhincd: 'AX-02' }] : [] }));
  mount();
  await screen.findByText('AX-02');
  const fkojun = screen.getAllByLabelText('工順 210');
  expect(fkojun).toHaveLength(1);
  expect(fkojun[0]).toHaveTextContent(/^210$/);
  expect(fkojun[0]!.previousElementSibling).toHaveTextContent('シャフト');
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
});

it.each([
  ['三島', '田中', '佐藤'],
  ['仙台', '佐藤', '田中']
])('%sの仕掛中の行から直接入力に進み、その工場の製造部機械課だけを表示する', async (plant, worker, other) => {
  mount();
  press(plant);
  fireEvent.click(await screen.findByRole('button', { name: /2412210009/ }));
  expect(screen.queryByRole('dialog', { name: '検査方法を選択' })).toBeNull();
  expect(await screen.findByRole('button', { name: worker })).toBeInTheDocument();
  expect(api.detail).toHaveBeenCalledWith('one', expect.anything());
  expect(screen.queryByRole('button', { name: other })).toBeNull();
  expect(screen.queryByRole('button', { name: '鈴木' })).toBeNull();
});

it('検索と仕掛中の一覧で、0件と失敗を見分けられる', async () => {
  api.schedule.mockResolvedValue({ rows: [], hasMore: false });
  mount();
  const field = screen.getByRole('textbox', { name: '資源CD' });
  fireEvent.change(field, { target: { value: '999' } });
  api.sessions.mockResolvedValue({ sessions: [] });
  expect(await screen.findByText('自主検査対象の候補がありません。')).toBeInTheDocument();
  api.schedule.mockRejectedValue(new AxiosError('Conflict', 'ERR_BAD_REQUEST'));
  fireEvent.change(field, { target: { value: '998' } });
  expect(await screen.findByText('検索できませんでした。')).toBeInTheDocument();
  expect(screen.queryByText('自主検査対象の候補がありません。')).toBeNull();
  cleanup();
  mount();
  expect(await screen.findByText('仕掛中の自主検査はありません。')).toBeInTheDocument();
  cleanup();
  api.sessions.mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'));
  mount();
  expect(await screen.findByText('仕掛中を読み込めませんでした。')).toBeInTheDocument();
});

it('資源CDの検索で仕掛中の取得だけ失敗して0件のときも、検索できませんでしたと出す', async () => {
  api.schedule.mockResolvedValue({ rows: [], hasMore: false });
  api.sessions.mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'));
  mount();
  fireEvent.change(screen.getByRole('textbox', { name: '資源CD' }), { target: { value: '999' } });
  expect(await screen.findByText('検索できませんでした。')).toBeInTheDocument();
  expect(screen.queryByText('自主検査対象の候補がありません。')).toBeNull();
});

it('資源ボタンで仕掛中の一覧を絞り、機種名は半角で出す', async () => {
  api.sessions.mockImplementation(async ({ status }) => ({ sessions: status === 'in_progress' ? [
    { ...session, machineName: 'ＤＦＬ７１６１（高精度２）' },
    { ...session, id: 'two', productNo: '2412180031', fhincd: 'AX-02', resourceCd: '033' },
    { ...session, id: 'three', productNo: '2412180032', fhincd: 'AX-03', resourceCd: '033' }
  ] : [] }));
  mount();
  expect(await screen.findByText('DFL7161(高精度2)')).toBeInTheDocument();
  expect(button('すべて 3')).toHaveAttribute('aria-pressed', 'true');
  press('033 2');
  expect(screen.queryByText('SH-01')).toBeNull();
  expect(screen.getByText('AX-03')).toBeInTheDocument();
  expect(button('581 1')).toBeInTheDocument();
  press('033 2');
  expect(screen.getByText('SH-01')).toBeInTheDocument();
  press('581 1');
  expect(screen.queryByText('AX-02')).toBeNull();
  press('クリア');
  expect(screen.getByText('AX-02')).toBeInTheDocument();
  press('033 2');
  fireEvent.click(screen.getByRole('textbox', { name: '製造order / 製番 / 品番' }));
  press('2');
  press('1字消す');
  expect(await screen.findByText('SH-01')).toBeInTheDocument();
  press('クリア');
  expect(api.schedule).not.toHaveBeenCalled();
});

it('一覧の行に資源の名称、状態、測定者、進みを出し、検索しても変わらない', async () => {
  api.resources.mockResolvedValue({ resourceItems: [], resourceNameMap: { 581: ['横型加工機'] } });
  api.sessions.mockImplementation(async ({ status }) => ({ sessions: status === 'in_progress' ? [
    { ...session, completedEntryCount: 2, participantEmployeeNames: ['佐藤', '田中'], updatedAt: '2026-12-23T15:05:00.000Z' },
    { ...session, id: 'two', productNo: '2412180031', resourceCd: '033' }
  ] : [] }));
  mount();
  const measured = await screen.findByRole('button', { name: /2412210009/ });
  await waitFor(() => expect(measured).toHaveTextContent('横型加工機'));
  for (const text of ['測定中', '佐藤 他1', '2/5', '12/24 00:05']) expect(measured).toHaveTextContent(text);
  const untouched = button(/2412180031/);
  expect(untouched).toHaveTextContent('未測定');
  expect(within(untouched).getAllByText('033')).toHaveLength(1);
  api.schedule.mockResolvedValue({ rows: [{ ...scheduleRow, selfInspectionStatus: 'in_progress' }], hasMore: false });
  fireEvent.click(screen.getByRole('textbox', { name: '製造order / 製番 / 品番' }));
  press('S');
  press('H');
  await waitFor(() => expect(api.schedule).toHaveBeenCalled());
  await waitFor(() => expect(screen.getAllByRole('button', { name: /2412210009/ })).toHaveLength(1));
  for (const text of ['測定中', '佐藤 他1', '2/5', '12/24 00:05']) expect(button(/2412210009/)).toHaveTextContent(text);
  api.sessions.mockImplementation(async ({ status }) => ({ sessions: status === 'in_progress'
    ? [{ ...session, completedEntryCount: 4, participantEmployeeNames: ['佐藤'] }] : [] }));
  fireEvent.click(button('仙台'));
  await waitFor(() => expect(button(/2412210009/)).toHaveTextContent('4/5'));
});

it('仕掛中の一覧に無い検査は、検索結果で段階を決めつけない', async () => {
  api.sessions.mockResolvedValue({ sessions: [] });
  api.schedule.mockResolvedValue({ rows: [{ ...scheduleRow, selfInspectionStatus: 'in_progress', updatedAt: '2026-12-23T15:05:00.000Z' }], hasMore: false });
  mount();
  fireEvent.click(screen.getByRole('textbox', { name: '製造order / 製番 / 品番' }));
  press('S');
  press('H');
  const row = await screen.findByRole('button', { name: /2412210009/ });
  expect(row).toHaveTextContent('仕掛中');
  expect(row.querySelector('time')).toBeNull();
});

it('選択した工場の機械課が0人なら全社員を表示する', async () => {
  api.employees.mockResolvedValue([
    { id: 'worker1', displayName: '佐藤', department: '仙台 製造部', section: '機械課' },
    { id: 'worker3', displayName: '鈴木', department: '製造部', section: '組立課' }
  ]);
  mount(`${tabletInspectionList}/sessions/one`);
  expect(await screen.findByRole('button', { name: '佐藤' })).toBeInTheDocument();
  expect(button('鈴木')).toBeInTheDocument();
});

it('スキャンで仕掛中の予定が1件なら予定行IDではなく検査セッションへ直接進む', async () => {
  api.schedule.mockResolvedValue({ rows: [{ ...scheduleRow, selfInspectionStatus: 'in_progress' }], hasMore: false });
  mount();
  press('製造order・製番・品番をスキャン');
  press('scan');
  expect(await screen.findByRole('button', { name: '作業者' })).toBeInTheDocument();
  expect(api.detail).toHaveBeenCalledWith('one', expect.anything());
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

it('記録確認・承認をタブレットの経路で開く', () => {
  mount();
  press('記録確認・承認');
  expect(screen.getByText('承認画面')).toBeInTheDocument();
});

it('未開始の帳票紙印刷をタブレットの経路で開く', async () => {
  mount();
  press('製造order・製番・品番をスキャン');
  press('scan');
  const print = await screen.findByRole('button', { name: '帳票紙印刷' });
  await waitFor(() => expect(print).toBeEnabled());
  fireEvent.click(print);
  expect(await screen.findByText('印刷画面')).toBeInTheDocument();
});

it('スキャンで複数の資源が該当するときは自動で選ばない', async () => {
  api.schedule.mockResolvedValue({ rows: [scheduleRow, { ...scheduleRow, id: 'other', rowData: { ...scheduleRow.rowData, FSIGENCD: '582' } }] });
  mount();
  press('製造order・製番・品番をスキャン');
  press('scan');
  await screen.findByRole('button', { name: '582 1' });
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
  expect(button('1件目')).toHaveAttribute('aria-pressed', 'true');
  expect(button('1件目')).toHaveAttribute('data-done', 'draft');
  press('2件目');
  press('保存せずに2件目へ');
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

function held() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise(done => { resolve = done; });
  return { promise, finish: (value: unknown) => act(async () => resolve(value)) };
}
async function saveDuringAutosave() {
  const autosave = held();
  api.autosave.mockReturnValue(autosave.promise);
  fireEvent.click(await screen.findByRole('button', { name: '田中' }));
  await screen.findByText(/ · 田中/);
  press('候補');
  press('10.00');
  await waitFor(() => expect(api.autosave).toHaveBeenCalled());
  press('入力を保存');
  return autosave;
}

it('「入力を保存」から保存が終わるまで移動と入力を止め、押した時の値で1回だけ確定する', async () => {
  const update = held();
  api.update.mockReturnValue(update.promise);
  mount(`${tabletInspectionList}/sessions/one`);
  const autosave = await saveDuringAutosave();
  const expectHeld = () => {
    for (const name of ['入力を保存', '一覧へ', '2件目', '10.00']) expect(button(name)).toBeDisabled();
    press('一覧へ');
    press('2件目');
    expect(screen.queryByRole('dialog')).toBeNull();
  };
  expectHeld();
  expect(api.update).not.toHaveBeenCalled();
  await autosave.finish(draft);
  await waitFor(() => expect(api.update).toHaveBeenCalled());
  expectHeld();
  expect(button('入力を保存')).toHaveTextContent('保存中');
  await update.finish({ ...draft, persistenceStatus: 'confirmed' });
  await waitFor(() => expect(button('2件目')).toHaveAttribute('aria-pressed', 'true'));
  expect(button('一覧へ')).toBeEnabled();
  expect(button('10.00')).toBeEnabled();
  expect(api.update).toHaveBeenCalledExactlyOnceWith('one', 'entry1', expect.objectContaining({
    values: [expect.objectContaining({ value: '10.00' })]
  }));
});

it('自動保存の返事が来ない間は確定を送らず、5秒で「一覧へ」で離れられ、自動保存の後にその版で1回だけ確定する', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  mount(`${tabletInspectionList}/sessions/one`);
  const autosave = await saveDuringAutosave();
  await act(() => vi.advanceTimersByTimeAsync(4000));
  expect(button('一覧へ')).toBeDisabled();
  await act(() => vi.advanceTimersByTimeAsync(26000));
  expect(api.create).not.toHaveBeenCalled();
  expect(api.update).not.toHaveBeenCalled();
  press('一覧へ');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(listField()).toBeInTheDocument();
  await autosave.finish(draft);
  await waitFor(() => expect(api.update).toHaveBeenCalledExactlyOnceWith('one', 'entry1',
    expect.objectContaining({ ifUnmodifiedSince: draft.updatedAt })));
  expect(api.create).not.toHaveBeenCalled();
});

const refused = (status: number) => new AxiosError('bad', 'ERR_BAD_REQUEST', undefined, undefined, { status } as AxiosResponse);

it.each([
  ['通信エラー', new AxiosError('Network Error', 'ERR_NETWORK')],
  ['時間切れ', new AxiosError('timeout', 'ECONNABORTED')]
])('返事が無い自動保存(%s)は同じ内容で送り直し、その版で1回だけ確定する', async (_name, error) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  api.autosave.mockRejectedValueOnce(error);
  api.update.mockResolvedValue({ ...draft, persistenceStatus: 'confirmed' });
  mount(`${tabletInspectionList}/sessions/one`);
  fireEvent.click(await screen.findByRole('button', { name: '田中' }));
  await screen.findByText(/ · 田中/);
  press('候補');
  press('10.00');
  await waitFor(() => expect(api.autosave).toHaveBeenCalled());
  press('入力を保存');
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(api.autosave).toHaveBeenCalledTimes(2);
  expect(api.autosave.mock.calls[1]).toEqual(api.autosave.mock.calls[0]);
  await waitFor(() => expect(api.update).toHaveBeenCalledExactlyOnceWith('one', 'entry1',
    expect.objectContaining({ ifUnmodifiedSince: draft.updatedAt })));
  expect(api.create).not.toHaveBeenCalled();
});

it.each([
  ['新規', 'create'],
  ['下書き', 'update']
] as const)('返事が無い%sの確定は同じ内容で送り直して次の件へ進む', async (_name, method) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  if (method === 'create') api.autosave.mockRejectedValue(refused(400));
  api[method].mockRejectedValueOnce(new AxiosError('Network Error', 'ERR_NETWORK'));
  api[method].mockResolvedValue({ ...draft, persistenceStatus: 'confirmed' });
  mount(`${tabletInspectionList}/sessions/one`);
  fireEvent.click(await screen.findByRole('button', { name: '田中' }));
  await screen.findByText(/ · 田中/);
  press('候補');
  press('10.00');
  await waitFor(() => expect(api.autosave).toHaveBeenCalled());
  press('入力を保存');
  await act(() => vi.advanceTimersByTimeAsync(2000));
  await waitFor(() => expect(button('2件目')).toHaveAttribute('aria-pressed', 'true'));
  expect(api[method]).toHaveBeenCalledTimes(2);
  expect(api[method].mock.calls[1]).toEqual(api[method].mock.calls[0]);
  expect(screen.queryByText('入力の保存に失敗しました。')).toBeNull();
});

it('返事が無い確定は、画面に居る間は3回で失敗を見せ、一覧へ移った後は届くまで送り直す', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  api.update.mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'));
  mount(`${tabletInspectionList}/sessions/one`);
  await fillAllPoints();
  press('入力を保存');
  await act(() => vi.advanceTimersByTimeAsync(8000));
  expect(api.update).toHaveBeenCalledTimes(4);
  expect(screen.getByRole('alert')).toHaveTextContent('入力の保存に失敗しました。');
  press('入力を保存');
  await act(() => vi.advanceTimersByTimeAsync(5500));
  press('一覧へ');
  expect(listField()).toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(60000));
  const sent = api.update.mock.calls.length;
  expect(sent).toBeGreaterThan(8);
  api.update.mockResolvedValue({ ...draft, persistenceStatus: 'confirmed' });
  await act(() => vi.advanceTimersByTimeAsync(90000));
  expect(api.update).toHaveBeenCalledTimes(sent + 1);
  expect(api.update.mock.lastCall).toEqual(api.update.mock.calls[0]);
});

it('ブラウザーが「つながっていない」と判断していても、保存が失敗すれば失敗を見せてまた押せる', async () => {
  api.update.mockRejectedValue(new Error('offline'));
  mount(`${tabletInspectionList}/sessions/one`);
  await fillAllPoints();
  onlineManager.setOnline(false);
  try {
    press('入力を保存');
    expect(await screen.findByRole('alert')).toHaveTextContent('入力の保存に失敗しました。');
    expect(button('入力を保存')).toBeEnabled();
    expect(api.update).toHaveBeenCalledOnce();
  } finally {
    onlineManager.setOnline(true);
  }
});

async function inputWhileOffline() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  api.autosave.mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'));
  mount(`${tabletInspectionList}/sessions/one`);
  fireEvent.click(await screen.findByRole('button', { name: '田中' }));
  await screen.findByText(/ · 田中/);
  press('候補');
  press('10.00');
  await act(() => vi.advanceTimersByTimeAsync(8000));
  expect(api.autosave).toHaveBeenCalledTimes(4);
  expect(await screen.findByText('下書き 未同期')).toBeInTheDocument();
}

it('通信が切れて届かなかった自動保存は、入力を変えなくても、つながると15秒以内に届く', async () => {
  await inputWhileOffline();
  api.autosave.mockResolvedValue(draft);
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(await screen.findByText(/^下書き 自動保存済/)).toBeInTheDocument();
});

it('通信が切れている間に別の件へ移っても、つながると前の件の下書きが届く', async () => {
  api.detail.mockResolvedValue({ ...session, template: { ...session.template, items: [item, { ...item, id: 'p2', displayMarker: '2', sortOrder: 1 }] } });
  await inputWhileOffline();
  const sent = api.autosave.mock.lastCall;
  press('2件目');
  expect(button('2件目')).toHaveAttribute('aria-pressed', 'true');
  await act(() => vi.advanceTimersByTimeAsync(8000));
  api.autosave.mockClear();
  api.autosave.mockResolvedValue(draft);
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(api.autosave).toHaveBeenCalledExactlyOnceWith(...sent!);
});

it('送っている間に前の値へ戻したら、送信が失敗しても、戻す前の値を後から送らない', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  mount(`${tabletInspectionList}/sessions/one`);
  fireEvent.click(await screen.findByRole('button', { name: '田中' }));
  await screen.findByText(/ · 田中/);
  press('候補');
  press('10.00');
  expect(await screen.findByText(/^下書き 自動保存済/)).toBeInTheDocument();
  api.autosave.mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'));
  press('10.01');
  await waitFor(() => expect(api.autosave).toHaveBeenCalledTimes(2));
  press('10.00');
  await act(() => vi.advanceTimersByTimeAsync(8000));
  api.autosave.mockClear();
  api.autosave.mockResolvedValue(draft);
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(api.autosave).not.toHaveBeenCalled();
});

it('自動保存が届かない間も、「入力を保存」は15秒を待たずに確定の要求を出す', async () => {
  await inputWhileOffline();
  api.create.mockResolvedValue({ ...draft, persistenceStatus: 'confirmed' });
  press('入力を保存');
  await waitFor(() => expect(api.create).toHaveBeenCalledOnce());
});

it('サーバーが断った自動保存は送り直さない', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  api.autosave.mockRejectedValue(refused(409));
  mount(`${tabletInspectionList}/sessions/one`);
  fireEvent.click(await screen.findByRole('button', { name: '田中' }));
  await screen.findByText(/ · 田中/);
  press('候補');
  press('10.00');
  await waitFor(() => expect(api.autosave).toHaveBeenCalled());
  await act(() => vi.advanceTimersByTimeAsync(10000));
  expect(api.autosave).toHaveBeenCalledOnce();
});

it.each([
  ['確定済みの件', { ...session, entries: [{ ...draft, persistenceStatus: 'confirmed' }] }, 'update'],
  ['自動保存できていない件', session, 'create']
] as const)('%sは、保存を送っている間の「一覧へ」で確認を出さない', async (_name, detail, method) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  api.detail.mockResolvedValue(detail);
  api.autosave.mockRejectedValue(refused(400));
  api[method].mockReturnValue(held().promise);
  mount(`${tabletInspectionList}/sessions/one`);
  fireEvent.click(await screen.findByRole('button', { name: '田中' }));
  await screen.findByText(/ · 田中/);
  press('1件目');
  press('候補');
  press('10.01');
  press('一覧へ');
  expect(screen.getByRole('dialog', { name: '入力を保存していません' })).toBeInTheDocument();
  press('戻る');
  press('入力を保存');
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(api[method]).toHaveBeenCalledOnce();
  press('一覧へ');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(listField()).toBeInTheDocument();
});

it('保存が終わるまでは、端末の「戻る」でも移らず確認も出さない', async () => {
  const { state } = window.history;
  const url = window.location.href;
  window.history.replaceState({ idx: 0 }, '', tabletInspectionList);
  const view = render(<QueryClientProvider client={new QueryClient()}><BrowserRouter>
    <Routes>
      <Route path={tabletInspectionList} element={<List />} />
      <Route path={`${tabletInspectionList}/sessions/:sessionId`} element={<TabletSelfInspectionSession />} />
    </Routes>
  </BrowserRouter></QueryClientProvider>);
  const go = vi.spyOn(window.history, 'go');
  try {
    fireEvent.click(await screen.findByRole('button', { name: /2412210009/ }));
    await saveDuringAutosave();
    window.history.back();
    await waitFor(() => expect(go).toHaveBeenCalledWith(1));
    await waitFor(() => expect(window.location.pathname).toBe(`${tabletInspectionList}/sessions/one`));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(listField()).toBeNull();
  } finally {
    go.mockRestore();
    view.unmount();
    window.history.replaceState(state, '', url);
  }
});

it('測定点の一覧で状況を見て点を選べ、飛ばした点に戻り、全点を入れてもその件に留まる', async () => {
  const items = [2, 3, 1].map(no => ({ ...item, id: `p${no}`, displayMarker: `${no}`, sortOrder: no }));
  api.detail.mockResolvedValue({ ...session, template: { ...session.template, items } });
  mount(`${tabletInspectionList}/sessions/one`);
  fireEvent.click(await screen.findByRole('button', { name: '田中' }));
  await screen.findByText(/ · 田中/);
  const list = within(screen.getByRole('group', { name: '測定点の一覧' }));
  const names = () => list.getAllByRole('button').map(point => point.getAttribute('aria-label'));
  const selected = () => list.getByRole('button', { pressed: true }).getAttribute('aria-label');
  expect(names()).toEqual(['No.1 —', 'No.2 —', 'No.3 —']);
  press('候補');
  fireEvent.click(list.getByRole('button', { name: 'No.2 —' }));
  expect(selected()).toBe('No.2 —');
  press('10.00');
  await waitFor(() => expect(selected()).toBe('No.3 —'));
  press('10.00');
  await waitFor(() => expect(names().filter(name => name?.endsWith('—'))).toHaveLength(1));
  await waitFor(() => expect(selected()).toMatch(/—$/));
  press('10.00');
  expect(names()).toEqual(['No.1 10.00', 'No.2 10.00', 'No.3 10.00']);
  expect(list.getByRole('button', { name: 'No.1 10.00' })).toHaveAttribute('data-status', 'ok');
  expect(button('1件目')).toHaveAttribute('aria-pressed', 'true');
  expect(button('2件目')).toHaveAttribute('aria-pressed', 'false');
});

it('入力欄に触れた後に図面の用意ができても、表示中の測定点が変わらない', async () => {
  drawing.url = null;
  const items = [item, { ...item, id: 'p2', displayMarker: '2', sortOrder: 1 }];
  api.detail.mockResolvedValue({ ...session, template: { ...session.template, items }, entries: [draft], focusedEntry: draft });
  mount(`${tabletInspectionList}/sessions/one`);
  fireEvent.click(await screen.findByRole('button', { name: '田中' }));
  await screen.findByText(/ · 田中/);
  const list = within(screen.getByRole('group', { name: '測定点の一覧' }));
  await waitFor(() => expect(list.getByRole('button', { pressed: true })).toHaveAccessibleName('No.1 10.00'));
  fireEvent.pointerDown(screen.getByLabelText('測定値（直接入力）'));
  drawing.url = 'blob:drawing';
  press('その他'); // 画面を描き直して、図面の用意ができた状態にする。
  expect(document.querySelector('.tsi-drawing img, .tsi-drawing image')).not.toBeNull();
  expect(list.getByRole('button', { pressed: true })).toHaveAccessibleName('No.1 10.00');
});

it('「入力を保存」が失敗したらその件に留まり、成功したら次の件へ進む', async () => {
  api.update.mockRejectedValueOnce(new Error('offline'));
  api.update.mockResolvedValue({ ...draft, persistenceStatus: 'confirmed' });
  mount(`${tabletInspectionList}/sessions/one`);
  fireEvent.click(await screen.findByRole('button', { name: '田中' }));
  await screen.findByText(/ · 田中/);
  press('候補');
  press('10.00');
  await screen.findByText(/^下書き 自動保存済/);
  press('入力を保存');
  await screen.findByRole('alert');
  expect(button('1件目')).toHaveAttribute('aria-pressed', 'true');
  await waitFor(() => expect(button('2件目')).toBeEnabled());
  expect(button('10.00')).toBeEnabled();
  press('入力を保存');
  await waitFor(() => expect(button('2件目')).toHaveAttribute('aria-pressed', 'true'));
});

async function fillAllPoints() {
  fireEvent.click(await screen.findByRole('button', { name: '田中' }));
  await screen.findByText(/ · 田中/);
  press('候補');
  press('10.00');
  await screen.findByText(/^下書き 自動保存済/);
}
const listField = () => screen.queryByPlaceholderText('製造order・製番・品番');

it('全点入力して「一覧へ」は確認し、「戻る」で留まり、「保存せずに一覧へ」は保存せずに移る', async () => {
  mount(`${tabletInspectionList}/sessions/one`);
  await fillAllPoints();
  press('一覧へ');
  expect(screen.getByRole('dialog', { name: '入力を保存していません' })).toBeInTheDocument();
  press('戻る');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(listField()).toBeNull();
  press('一覧へ');
  press('保存せずに一覧へ');
  expect(listField()).toBeInTheDocument();
  expect(api.update).not.toHaveBeenCalled();
});

it('「保存して一覧へ」は失敗したら留まってエラーを出し、成功したら一覧へ移る', async () => {
  api.update.mockRejectedValueOnce(new Error('offline'));
  api.update.mockResolvedValue({ ...draft, persistenceStatus: 'confirmed' });
  mount(`${tabletInspectionList}/sessions/one`);
  await fillAllPoints();
  press('一覧へ');
  press('保存して一覧へ');
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(button('1件目')).toHaveAttribute('aria-pressed', 'true');
  press('一覧へ');
  press('保存して一覧へ');
  await waitFor(() => expect(listField()).toBeInTheDocument());
  expect(api.update).toHaveBeenCalledTimes(2);
});

it('「保存して一覧へ」が5秒で終わらないときは「一覧へ」で離れられ、後で終わっても開いている画面を動かさない', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const update = held();
  api.update.mockReturnValue(update.promise);
  mount(`${tabletInspectionList}/sessions/one`);
  await fillAllPoints();
  press('一覧へ');
  press('保存して一覧へ');
  await act(() => vi.advanceTimersByTimeAsync(4500));
  expect(button('戻る')).toBeDisabled();
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.queryByRole('dialog')).toBeNull();
  press('一覧へ');
  expect(listField()).toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: /2412210009/ }));
  await screen.findByRole('button', { name: '田中' });
  await update.finish({ ...draft, persistenceStatus: 'confirmed' });
  expect(listField()).toBeNull();
});

it('「保存して3件目へ」は次の件ではなく押した件へ移る', async () => {
  api.update.mockResolvedValue({ ...draft, persistenceStatus: 'confirmed' });
  mount(`${tabletInspectionList}/sessions/one`);
  await fillAllPoints();
  press('3件目');
  press('保存して3件目へ');
  await waitFor(() => expect(button('3件目')).toHaveAttribute('aria-pressed', 'true'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(api.update).toHaveBeenCalledTimes(1);
});

it('未入力の点が残るときは、件の番号も「一覧へ」も確認せずに移る', async () => {
  api.detail.mockResolvedValue({ ...session, template: { ...session.template, items: [item, { ...item, id: 'p2', displayMarker: '2', sortOrder: 1 }] } });
  mount(`${tabletInspectionList}/sessions/one`);
  await fillAllPoints();
  press('2件目');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(button('2件目')).toHaveAttribute('aria-pressed', 'true');
  press('1件目');
  expect(button('No.1 10.00')).toBeInTheDocument();
  press('一覧へ');
  expect(listField()).toBeInTheDocument();
});

it('全点入力後の端末の「戻る」は確認を出して画面に留まる', async () => {
  const { state } = window.history;
  const url = window.location.href;
  window.history.replaceState({ idx: 0 }, '', tabletInspectionList);
  const view = render(<QueryClientProvider client={new QueryClient()}><BrowserRouter>
    <Routes>
      <Route path={tabletInspectionList} element={<List />} />
      <Route path={`${tabletInspectionList}/sessions/:sessionId`} element={<TabletSelfInspectionSession />} />
    </Routes>
  </BrowserRouter></QueryClientProvider>);
  try {
    fireEvent.click(await screen.findByRole('button', { name: /2412210009/ }));
    await fillAllPoints();
    window.history.back();
    expect(await screen.findByRole('dialog', { name: '入力を保存していません' })).toBeInTheDocument();
    await waitFor(() => expect(window.location.pathname).toBe(`${tabletInspectionList}/sessions/one`));
    press('保存せずに一覧へ');
    expect(listField()).toBeInTheDocument();
  } finally {
    view.unmount();
    window.history.replaceState(state, '', url);
  }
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

function mountTablet(path = tabletInspectionList) {
  vi.stubGlobal('crypto', webcrypto);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}>
    <Routes><Route path={`${tabletInspectionList}/*`} element={<TabletSelfInspectionRoutes />} /></Routes>
  </MemoryRouter></QueryClientProvider>);
}

function tabletResponses() {
  const saved = { ...draft, entryIndex: 1, persistenceStatus: 'confirmed' };
  const response = (...values: unknown[]) => ({ status: 200, data: {
    parts: values.map((value, i) => ({ value, version: String(i + 1).padStart(24, '0') }))
  } });
  const detail = (index: number) => response(
    { summary: session, itemCount: 1 }, { ...session.template, id: 'drawing' },
    { focusedEntry: index === 1 ? saved : null }, item, { ...saved, values: [] }
  );
  let resolveEntry!: (result: unknown) => void;
  const next = new Promise(resolve => { resolveEntry = resolve; });
  api.post.mockImplementation(async (url, { target }) => {
    if (url.endsWith('measurement-actor-name-authentications')) {
      return { data: { authentication: { id: 'actor-2', employee: { displayName: '田中' } } } };
    }
    if (target.kind === 'resources') return response(0);
    if (target.kind === 'employees') return response(...await api.employees());
    if (target.kind === 'list') return response({ listLimit: 200, truncated: false },
      ...(target.status === 'in_progress' ? [session] : []));
    return target.entryIndex === 1 ? next : detail(0);
  });
  return () => resolveEntry(detail(1));
}

it('同じタブで仙台へ切り替えると一覧と詳細を仙台の区分に保存する', async () => {
  tabletResponses();
  mountTablet();
  fireEvent.click(await screen.findByRole('button', { name: '仙台' }));
  fireEvent.click(await screen.findByRole('button', { name: /2412210009/ }));
  await screen.findByRole('button', { name: '佐藤' });
  expect(db.has('self-inspection:tablet:sendai:list:in_progress:')).toBe(true);
  expect(db.has('self-inspection:tablet:sendai:session:one:false')).toBe(true);
  expect(db.has('self-inspection:tablet:mishima:session:one:false')).toBe(false);
});

it('保存済み個体の応答待ちでも画面と作業者、下書き、選択個体を保つ', async () => {
  const release = tabletResponses();
  mountTablet(`${tabletInspectionList}/sessions/one`);
  fireEvent.click(await screen.findByRole('button', { name: '田中' }));
  await screen.findByText(/ · 田中/);
  press('候補');
  press('10.00');
  press('2件目');
  press('保存せずに2件目へ');
  expect(button('2件目')).toHaveAttribute('aria-pressed', 'true');
  expect(button('1件目')).toHaveAttribute('data-done', 'draft');
  expect(screen.getByText(/ · 田中/)).toBeInTheDocument();
  expect(button('10.00')).toBeDisabled();
  await waitFor(() => expect(api.post.mock.calls.some(([, body]) => body.target?.entryIndex === 1)).toBe(true));
  await act(async () => { release(); });
  await waitFor(() => expect(button('10.00')).toBeEnabled());
  expect(button('2件目')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText(/ · 田中/)).toBeInTheDocument();
});

it('端末の記録を確認できないときは既存のエラー欄に表示し入力を止める', async () => {
  tabletResponses();
  const first = mountTablet(`${tabletInspectionList}/sessions/one`);
  await screen.findByRole('button', { name: '田中' });
  first.unmount();
  api.post.mockRejectedValue(new Error('offline'));
  mountTablet(`${tabletInspectionList}/sessions/one`);
  expect(await screen.findByText('最新を確認できません。')).toHaveAttribute('role', 'alert');
  expect(screen.getByLabelText('測定値選択')).toBeDisabled();
  expect(button('入力を保存')).toBeDisabled();
});

it('saves the list as the start page of this terminal', async () => {
  mount();
  press('この画面を開始ページにする');
  expect(await screen.findByText('起動時に「自主検査」を開きます')).toBeTruthy();
  expect(localStorage.getItem('viewer-start-page')).toBe('selfInspection');
});
