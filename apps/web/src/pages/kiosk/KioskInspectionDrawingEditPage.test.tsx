import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KioskInspectionDrawingEditPage } from './KioskInspectionDrawingEditPage';

import type { PartMeasurementSheetDto } from '../../features/part-measurement/types';
import type { NfcEvent } from '../../hooks/useNfcStream';

const mocks = vi.hoisted(() => ({ getSheet: vi.fn(), patchSheet: vi.fn(), finalizeSheet: vi.fn(), patchEvaluation: vi.fn(), finalizeEvaluation: vi.fn(),
  cancel: vi.fn(), invalidate: vi.fn(), downloadCsv: vi.fn(), transferLock: vi.fn(),
  nfcEvent: null as NfcEvent | null }));
vi.mock('../../api/client', () => ({
  getResolvedClientKey: () => 'test-client',
  getPartMeasurementSheet: mocks.getSheet,
  patchPartMeasurementSheet: mocks.patchSheet,
  finalizePartMeasurementSheet: mocks.finalizeSheet,
  patchInspectionDrawingEvaluationSheet: mocks.patchEvaluation,
  finalizeInspectionDrawingEvaluationSheet: mocks.finalizeEvaluation,
  cancelPartMeasurementSheet: mocks.cancel,
  invalidatePartMeasurementSheet: mocks.invalidate,
  downloadPartMeasurementSheetCsv: mocks.downloadCsv,
  transferPartMeasurementEditLock: mocks.transferLock,
}));
vi.mock('../../hooks/useNfcStream', () => ({ useNfcStream: () => mocks.nfcEvent }));
vi.mock('../../features/part-measurement/usePartMeasurementDrawingBlobUrl', () => ({
  usePartMeasurementDrawingBlobUrl: () => ({ blobUrl: null, error: null }),
  resolveKioskDrawingDisplayWidth: () => 1000,
}));

function buildSheet(fhincd = ' FH001 ', id = 'sheet-1'): PartMeasurementSheetDto {
  return {
    id, sessionId: 'session-1', status: 'FINALIZED', productNo: 'product-1', fseiban: 'serial-1', fhincd, fhinmei: '部品A',
    machineName: null, resourceCdSnapshot: null, processGroupSnapshot: 'cutting',
    employeeId: null, employeeNameSnapshot: null, createdByEmployeeId: null, createdByEmployeeNameSnapshot: null,
    finalizedByEmployeeId: null, finalizedByEmployeeNameSnapshot: null, quantity: 1, scannedBarcodeRaw: null,
    templateId: null, clientDeviceId: null, clientDeviceName: null, editLockClientDeviceId: null,
    editLockExpiresAt: null, editLockClientDeviceName: null, cancelledAt: null, cancelReason: null,
    invalidatedAt: null, invalidatedReason: null, createdAt: '2026-10-08', updatedAt: '2026-10-08',
    finalizedAt: '2026-10-08', template: null, results: [], employee: null,
  };
}

function buildDraftSheet(): PartMeasurementSheetDto {
  return {
    ...buildSheet(), status: 'DRAFT', quantity: 1,
    template: {
      id: 'template-1', fhincd: 'FH001', resourceCd: 'R001', processGroup: 'cutting',
      templateScope: 'three_key', candidateFhinmei: null, name: '測定', version: 1, isActive: true,
      selfInspectionMode: 'full', selfInspectionFixedCount: null, selfInspectionSampleSize: null,
      visualTemplateId: 'visual-1', visualTemplate: { id: 'visual-1', name: '図面', drawingImageRelativePath: '/drawing.png', isActive: true, createdAt: '', updatedAt: '' }, siblingGroupId: null, siblingGroup: null,
      items: [{
        id: 'item-1', sortOrder: 0, datumSurface: 'A', measurementPoint: 'B', measurementLabel: '寸法',
        displayMarker: null, unit: 'mm', allowNegative: false, decimalPlaces: 2,
        markerXRatio: '0.5', markerYRatio: '0.5', nominalValue: '10', lowerLimit: '9', upperLimit: '11',
      }],
    },
    results: [0].map(pieceIndex => ({ id: `result-${pieceIndex}`, pieceIndex, templateItemId: 'item-1', value: '10' })),
  };
}


type PatchBody = {
  quantity?: number;
  results?: Array<{ pieceIndex: number; templateItemId: string; value: string | null }>;
};

/** サーバーらしく、送った値を反映した記録表を返す。 */
function applyPatch(sheet: PartMeasurementSheetDto, { quantity = sheet.quantity ?? undefined, results = [] }: PatchBody): PartMeasurementSheetDto {
  const key = (r: { pieceIndex: number; templateItemId: string }) => `${r.pieceIndex}:${r.templateItemId}`;
  const next = new Map(sheet.results.map((r) => [key(r), r]));
  for (const r of results) next.set(key(r), { id: key(r), ...r });
  return { ...sheet, quantity: quantity ?? null, results: [...next.values()].filter((r) => quantity === undefined || r.pieceIndex < quantity) };
}

function serveSheet(initial: PartMeasurementSheetDto) {
  let sheet = initial;
  mocks.patchSheet.mockImplementation(async (_id: string, body: PatchBody) => ({ sheet: (sheet = applyPatch(sheet, body)) }));
}

/** 他の端末の値と食い違ったときのサーバーの断り */
const valueConflict = (pieceIndex: number, templateItemId: string, value: string) => ({
  response: { status: 409, data: { errorCode: 'PART_MEASUREMENT_VALUE_CONFLICT', details: { cells: [{ pieceIndex, templateItemId, value }] } } },
});

/** 寸法の欄だけを変えた送信 */
const changed = (value: string, ...values: string[]) => ({
  results: [{ pieceIndex: 0, templateItemId: 'item-1', value }],
  base: { results: [{ pieceIndex: 0, templateItemId: 'item-1', values: values.length > 0 ? values : ['10'] }] },
});

function buildTwoItemSheet(otherValue = '20') {
  const sheet = buildDraftSheet();
  const [item] = sheet.template!.items;
  sheet.template!.items.push({ ...item, id: 'item-2', sortOrder: 1, measurementLabel: '幅' });
  sheet.results.push({ id: 'result-other', pieceIndex: 0, templateItemId: 'item-2', value: otherValue });
  return sheet;
}

function renderPage() {
  return render(<MemoryRouter initialEntries={['/kiosk/part-measurement/inspection/edit/sheet-1']}>
    <Routes>
      <Route path="/kiosk/part-measurement/inspection/edit/:sheetId" element={<KioskInspectionDrawingEditPage />} />
      <Route path="/kiosk/part-measurement/inspection" element={<p>drawing library</p>} />
    </Routes>
  </MemoryRouter>);
}

describe('KioskInspectionDrawingEditPage saving', () => {
  afterEach(() => vi.useRealTimers());
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.nfcEvent = null;
    const sheet = buildDraftSheet();
    mocks.getSheet.mockResolvedValue({ sheet });
    serveSheet(sheet);
    mocks.finalizeSheet.mockResolvedValue({ sheet: { ...sheet, status: 'FINALIZED' } });
  });

  it('U69 cancels a draft from the drawing editor', async () => {
    renderPage();
    const cancel = await screen.findByRole('button', { name: '下書き取消' });
    expect(cancel.nextElementSibling).toHaveTextContent('検査図面一覧');
    fireEvent.click(cancel);
    fireEvent.change(screen.getByLabelText('取消理由（必須）'), { target: { value: '誤登録' } });
    fireEvent.click(screen.getByRole('button', { name: '取消する' }));
    expect(await screen.findByText('drawing library')).toBeInTheDocument();
    expect(mocks.cancel).toHaveBeenCalledWith('sheet-1', '誤登録', 'test-client');
  });

  it('U69 downloads CSV and invalidates a finalized sheet from the drawing editor', async () => {
    const draft = buildDraftSheet();
    const invalidated = { ...draft, status: 'INVALIDATED' };
    mocks.getSheet.mockResolvedValueOnce({ sheet: { ...draft, status: 'FINALIZED' } })
      .mockResolvedValueOnce({ sheet: invalidated });
    mocks.downloadCsv.mockResolvedValue(undefined);
    mocks.invalidate.mockRejectedValueOnce({ isAxiosError: true, response: { data: { message: '無効化できません' } } })
      .mockResolvedValueOnce({ sheet: invalidated });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'CSVダウンロード' }));
    expect(mocks.downloadCsv).toHaveBeenCalledWith('sheet-1', 'test-client');
    const invalidate = screen.getByRole('button', { name: '無効化' });
    expect(invalidate.nextElementSibling).toHaveTextContent('検査図面一覧');
    fireEvent.click(invalidate);
    fireEvent.click(screen.getByRole('button', { name: '無効化する' }));
    expect(mocks.invalidate).not.toHaveBeenCalled();
    expect(screen.getByText('無効化理由を入力してください。')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('無効化理由（必須）'), { target: { value: '誤登録' } });
    fireEvent.click(screen.getByRole('button', { name: '無効化する' }));
    expect(await screen.findByText('無効化できません')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '無効化する' }));
    expect(await screen.findByText('INVALIDATED')).toBeInTheDocument();
    expect(await screen.findByText('無効化しました。')).toBeInTheDocument();
    expect(screen.queryByText('無効化できません')).not.toBeInTheDocument();
    expect(mocks.invalidate).toHaveBeenLastCalledWith('sheet-1', '誤登録');
    expect(mocks.getSheet).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: 'CSVダウンロード' })).not.toBeInTheDocument();
  });

  it('U69 keeps the own input after taking over a locked draft and asks about the other value', async () => {
    const draft = buildDraftSheet();
    const saved = { ...draft, results: [{ ...draft.results[0], value: '10.5' }] };
    mocks.patchSheet.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'PART_MEASUREMENT_EDIT_LOCKED' } } })
      .mockRejectedValueOnce(valueConflict(0, 'item-1', '10.5'));
    mocks.transferLock.mockResolvedValue({ sheet: saved });
    renderPage();
    fireEvent.change(await screen.findByDisplayValue('10'), { target: { value: '10.1' } });
    expect(await screen.findByText('別端末が編集中')).toBeInTheDocument();
    expect(screen.getByDisplayValue('10.1')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '引き継ぐ' }));
    expect(await screen.findByText('別端末が値を保存済み')).toBeInTheDocument();
    expect(mocks.transferLock).toHaveBeenCalledWith('sheet-1', { confirm: true }, 'test-client');
    expect(mocks.patchSheet).toHaveBeenLastCalledWith('sheet-1', changed('10.1'), 'test-client');
    expect(screen.getByRole('row', { name: '寸法 10.1 10.5' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('10.1')).toBeDisabled();
    expect(screen.queryByRole('button', { name: '確定' })).not.toBeInTheDocument();
    serveSheet(saved);
    fireEvent.click(screen.getByRole('button', { name: '自分の値で上書き' }));
    await waitFor(() => expect(mocks.patchSheet).toHaveBeenCalledTimes(3));
    expect(mocks.patchSheet).toHaveBeenLastCalledWith('sheet-1', changed('10.1', '10.5'), 'test-client');
    expect(await screen.findByDisplayValue('10.1')).toBeEnabled();
  });

  it('U205 applies the employee tag read during the lock after taking over', async () => {
    const draft = buildDraftSheet();
    mocks.nfcEvent = { uid: 'tag-b', timestamp: '2026-12-08T00:00:00Z' };
    mocks.patchSheet.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'PART_MEASUREMENT_EDIT_LOCKED' } } })
      .mockResolvedValue({ sheet: { ...draft, employeeNameSnapshot: 'B さん' } });
    mocks.transferLock.mockResolvedValue({ sheet: draft });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '引き継ぐ' }));
    await waitFor(() => expect(mocks.patchSheet).toHaveBeenCalledTimes(2));
    expect(mocks.patchSheet).toHaveBeenLastCalledWith('sheet-1', { employeeTagUid: 'tag-b' }, 'test-client');
    expect(mocks.patchSheet.mock.invocationCallOrder[1]).toBeGreaterThan(mocks.transferLock.mock.invocationCallOrder[0]);
  });

  it.each([
    ['10.123', { response: { data: { message: '小数桁数は最大2桁です' } } }, '小数桁数は最大2桁です'],
    ['-1', { response: { data: { message: '負の値は入力できません' } } }, '負の値は入力できません'],
    ['11', new Error('network'), '確定に失敗しました。'],
  ])('stops finalization when saving %s fails', async (value, error, message) => {
    mocks.patchSheet.mockRejectedValue(error);
    renderPage();
    fireEvent.change(await screen.findByDisplayValue('10'), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: '確定' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(mocks.patchSheet).toHaveBeenCalledWith('sheet-1', changed(value), 'test-client');
    expect(mocks.finalizeSheet).not.toHaveBeenCalled();
    expect(mocks.finalizeEvaluation).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '確定' })).toBeEnabled();
  });

  it.each([
    [{ response: { data: { message: '負の値は入力できません' } } }, '負の値は入力できません'],
    [new Error('network'), '保存に失敗しました。'],
  ])('shows autosave errors using the existing message area', async (error, message) => {
    mocks.patchSheet.mockRejectedValueOnce(error);
    renderPage();
    fireEvent.change(await screen.findByDisplayValue('10'), { target: { value: '-1' } });
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(mocks.finalizeSheet).not.toHaveBeenCalled();
    expect(mocks.patchSheet).toHaveBeenCalledWith('sheet-1', changed('-1'), 'test-client');
    fireEvent.change(screen.getByDisplayValue('-1'), { target: { value: '10.12' } });
    await waitFor(() => expect(screen.queryByText(message)).not.toBeInTheDocument());
    expect(mocks.patchSheet).toHaveBeenCalledTimes(2);
  });


  it('does not autosave without edits, during finalization, or after finalization', async () => {
    vi.useFakeTimers();
    let finishFinalize!: (value: { sheet: PartMeasurementSheetDto }) => void;
    mocks.finalizeSheet.mockImplementation(() => new Promise(resolve => { finishFinalize = resolve; }));
    await act(async () => { renderPage(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
    expect(mocks.patchSheet).not.toHaveBeenCalled();
    fireEvent.change(screen.getByDisplayValue('10'), { target: { value: '10.12' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
    expect(mocks.patchSheet).toHaveBeenCalledOnce();
    fireEvent.change(screen.getByDisplayValue('10.12'), { target: { value: '10.5' } });
    fireEvent.click(screen.getByRole('button', { name: '確定' }));
    await act(async () => {});
    fireEvent.change(screen.getByDisplayValue('10.5'), { target: { value: '11' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
    expect(mocks.patchSheet).toHaveBeenCalledTimes(2);
    await act(async () => { finishFinalize({ sheet: { ...buildDraftSheet(), status: 'FINALIZED' } }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
    expect(mocks.patchSheet).toHaveBeenCalledTimes(2);
    expect(screen.getByText('確定しました。')).toBeInTheDocument();
  });

  it('preserves a finalization error when a later autosave succeeds', async () => {
    mocks.finalizeSheet.mockRejectedValue({ response: { data: { message: '確定できません' } } });
    renderPage();
    await screen.findByDisplayValue('10');
    fireEvent.click(screen.getByRole('button', { name: '確定' }));
    expect(await screen.findByText('確定できません')).toBeInTheDocument();
    fireEvent.change(screen.getByDisplayValue('10'), { target: { value: '10.12' } });
    await waitFor(() => expect(mocks.patchSheet).toHaveBeenCalledTimes(2));
    expect(screen.getByText('確定できません')).toBeInTheDocument();
  });

  it('awaits saving the last input before finalizing', async () => {
    let finishSave!: (value: { sheet: PartMeasurementSheetDto }) => void;
    mocks.patchSheet.mockImplementation(() => new Promise(resolve => { finishSave = resolve; }));
    renderPage();
    fireEvent.change(await screen.findByDisplayValue('10'), { target: { value: '10.5' } });
    fireEvent.click(screen.getByRole('button', { name: '確定' }));
    await waitFor(() => expect(mocks.patchSheet).toHaveBeenCalledOnce());
    expect(mocks.finalizeSheet).not.toHaveBeenCalled();
    finishSave({ sheet: applyPatch(buildDraftSheet(), changed('10.5')) });
    await waitFor(() => expect(mocks.finalizeSheet).toHaveBeenCalledWith('sheet-1', 'test-client'));
    expect(await screen.findByText('確定しました。')).toBeInTheDocument();
  });

  it('waits for an in-flight autosave before saving and finalizing', async () => {
    vi.useFakeTimers();
    const draft = buildDraftSheet();
    mocks.getSheet.mockResolvedValue({ sheet: draft, session: null });
    let finishAutosave!: (value: { sheet: PartMeasurementSheetDto }) => void;
    mocks.patchSheet.mockImplementationOnce(() => new Promise(resolve => { finishAutosave = resolve; }))
      .mockResolvedValue({ sheet: applyPatch(draft, changed('10.12')), session: null });
    mocks.finalizeSheet.mockResolvedValue({ sheet: { ...draft, status: 'FINALIZED' }, session: null });
    await act(async () => { renderPage(); });
    fireEvent.change(screen.getByDisplayValue('10'), { target: { value: '10.12' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(mocks.patchSheet).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '確定' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
    expect(mocks.patchSheet).toHaveBeenCalledOnce();
    expect(mocks.finalizeSheet).not.toHaveBeenCalled();
    await act(async () => { finishAutosave({ sheet: applyPatch(draft, changed('10.12')) }); });
    expect(mocks.patchSheet).toHaveBeenCalledTimes(2);
    expect(mocks.finalizeSheet).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
    expect(mocks.patchSheet).toHaveBeenCalledTimes(2);
    expect(screen.getByText('確定しました。')).toBeInTheDocument();
  });

  it.each([
    ['自分の値で上書き', '11'],
    ['保存済みの値を使う', '10.5'],
  ])('sends only the touched value, shows a conflict, then follows %s', async (button, expected) => {
    mocks.getSheet.mockResolvedValue({ sheet: buildTwoItemSheet() });
    mocks.patchSheet.mockRejectedValueOnce(valueConflict(0, 'item-1', '10.5'));
    renderPage();
    fireEvent.change(await screen.findByDisplayValue('10'), { target: { value: '11' } });
    expect(await screen.findByText('別端末が値を保存済み')).toBeInTheDocument();
    expect(mocks.patchSheet).toHaveBeenCalledExactlyOnceWith('sheet-1', changed('11'), 'test-client');
    expect(screen.getByDisplayValue('11')).toBeDisabled();
    serveSheet(buildTwoItemSheet());
    fireEvent.click(screen.getByRole('button', { name: button }));
    await waitFor(() => expect(mocks.patchSheet).toHaveBeenCalledTimes(2));
    expect(mocks.patchSheet).toHaveBeenLastCalledWith('sheet-1',
      expected === '11' ? changed('11', '10.5') : { base: { results: [] } }, 'test-client');
    expect(screen.queryByText('別端末が値を保存済み')).not.toBeInTheDocument();
  });

  it('does not finalize when the save just before it brings in values from another terminal', async () => {
    mocks.getSheet.mockResolvedValue({ sheet: buildTwoItemSheet() });
    serveSheet(buildTwoItemSheet('21'));
    renderPage();
    await screen.findByDisplayValue('10');
    fireEvent.click(screen.getByRole('button', { name: '確定' }));
    expect(await screen.findByText('別の端末の値が入りました。確かめてから確定してください。')).toBeInTheDocument();
    expect(mocks.finalizeSheet).not.toHaveBeenCalled();
  });

  it('keeps another terminal’s value that arrived while the next save was waiting', async () => {
    vi.useFakeTimers();
    mocks.getSheet.mockResolvedValue({ sheet: buildTwoItemSheet() });
    let finishSave!: (value: { sheet: PartMeasurementSheetDto }) => void;
    mocks.patchSheet.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
    await act(async () => { renderPage(); });
    fireEvent.change(screen.getByDisplayValue('10'), { target: { value: '10.1' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    fireEvent.change(screen.getByDisplayValue('10.1'), { target: { value: '10.2' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    const other = applyPatch(buildTwoItemSheet('21'), changed('10.1'));
    serveSheet(other);
    await act(async () => { finishSave({ sheet: other }); });
    expect(mocks.patchSheet).toHaveBeenCalledTimes(2);
    expect(mocks.patchSheet).toHaveBeenLastCalledWith('sheet-1', changed('10.2', '10.1'), 'test-client');
    expect(screen.getByDisplayValue('10.2')).toBeInTheDocument();
  });

});
