import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HermesPageContextProvider, useHermesPageContext } from '../../components/hermes/HermesPageContext';

import { KioskPartMeasurementEditPage } from './KioskPartMeasurementEditPage';

import type { HermesPageContext } from '../../api/domains/assembly';
import type { PartMeasurementSheetDto } from '../../features/part-measurement/types';
import type { NfcEvent } from '../../hooks/useNfcStream';

const mocks = vi.hoisted(() => ({ getSheet: vi.fn(), cancelSheet: vi.fn(), invalidateSheet: vi.fn(), patchSheet: vi.fn(), finalizeSheet: vi.fn(), transferLock: vi.fn(), resolveTicket: vi.fn(), nfcEvent: null as NfcEvent | null }));
vi.mock('../../api/client', () => ({
  getResolvedClientKey: () => 'test-client',
  getPartMeasurementSheet: mocks.getSheet,
  cancelPartMeasurementSheet: mocks.cancelSheet,
  invalidatePartMeasurementSheet: mocks.invalidateSheet,
  downloadPartMeasurementSheetCsv: vi.fn(),
  finalizePartMeasurementSheet: mocks.finalizeSheet,
  patchPartMeasurementSheet: mocks.patchSheet,
  transferPartMeasurementEditLock: mocks.transferLock,
  resolvePartMeasurementTicket: mocks.resolveTicket,
}));
vi.mock('../../hooks/useNfcStream', () => ({ useNfcStream: () => mocks.nfcEvent }));
vi.mock('../../features/part-measurement/usePartMeasurementDrawingBlobUrl', () => ({
  usePartMeasurementDrawingBlobUrl: () => ({ blobUrl: null, error: null }),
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
    ...buildSheet(), status: 'DRAFT', quantity: 2,
    template: {
      id: 'template-1', fhincd: 'FH001', resourceCd: 'R001', processGroup: 'cutting',
      templateScope: 'three_key', candidateFhinmei: null, name: '測定', version: 1, isActive: true,
      selfInspectionMode: 'full', selfInspectionFixedCount: null, selfInspectionSampleSize: null,
      visualTemplateId: null, visualTemplate: null, siblingGroupId: null, siblingGroup: null,
      items: [{
        id: 'item-1', sortOrder: 0, datumSurface: 'A', measurementPoint: 'B', measurementLabel: '寸法',
        displayMarker: null, unit: 'mm', allowNegative: false, decimalPlaces: 2,
        markerXRatio: null, markerYRatio: null, nominalValue: null, lowerLimit: null, upperLimit: null,
      }],
    },
    results: [0, 1].map(pieceIndex => ({ id: `result-${pieceIndex}`, pieceIndex, templateItemId: 'item-1', value: '10' })),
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
  mocks.patchSheet.mockImplementation(async (_id: string, body: PatchBody) => ({ sheet: (sheet = applyPatch(sheet, body)), session: null }));
}

/** 個体1の欄だけを変えた送信 */
const changed = (value: string | null, ...values: Array<string | null>) => ({
  results: [{ pieceIndex: 0, templateItemId: 'item-1', value }],
  base: { results: [{ pieceIndex: 0, templateItemId: 'item-1', values: values.length > 0 ? values : ['10'] }] },
});

/** 他の端末の値と食い違ったときのサーバーの断り */
const valueConflict = (pieceIndex: number, templateItemId: string, value: string) => ({
  response: { status: 409, data: { errorCode: 'PART_MEASUREMENT_VALUE_CONFLICT', details: { cells: [{ pieceIndex, templateItemId, value }] } } },
});

function mockTwoDraftSheets() {
  const first = buildDraftSheet();
  const second = {
    ...first, id: 'sheet-2', fhincd: 'FH002',
    results: first.results.map(result => ({ ...result, value: '20' })),
  };
  const session = {
    id: first.sessionId, productNo: first.productNo, processGroup: 'cutting', resourceCd: 'R001', completedAt: null,
    sheets: [first, second].map((sheet, index) => ({
      id: sheet.id, status: sheet.status, templateId: sheet.templateId,
      templateName: `測定表${index + 1}`, updatedAt: sheet.updatedAt,
    })),
  };
  mocks.getSheet.mockImplementation(async (id: string) => ({ sheet: id === first.id ? first : second, session }));
  return { first, second, session };
}

function deferSave() {
  let resolve!: (value: { sheet: PartMeasurementSheetDto }) => void;
  const response = new Promise<{ sheet: PartMeasurementSheetDto }>(done => { resolve = done; });
  mocks.patchSheet.mockReturnValueOnce(response);
  return (sheet: PartMeasurementSheetDto) => act(async () => { resolve({ sheet }); });
}

function ContextObserver({ onChange }: { onChange: (context: HermesPageContext | null) => void }) {
  const { pageContext } = useHermesPageContext();
  const navigate = useNavigate();
  const { state } = useLocation();
  useEffect(() => onChange(pageContext), [onChange, pageContext]);
  return <>
    <output data-testid="route-state">{JSON.stringify(state)}</output>
    <output data-testid="page-context">{JSON.stringify(pageContext)}</output>
    <button onClick={() => navigate('/kiosk')}>leave page</button>
    <button onClick={() => navigate('/kiosk/part-measurement/edit/sheet-2')}>next sheet</button>
  </>;
}

function pageTree(onChange = vi.fn(), initialEntry: string | { pathname: string; state: unknown } = '/kiosk/part-measurement/edit/sheet-1') {
  return <MemoryRouter initialEntries={[initialEntry]}>
    <HermesPageContextProvider>
      <ContextObserver onChange={onChange} />
      <Routes>
        <Route path="/kiosk" element={<div>home</div>} />
        <Route path="/kiosk/part-measurement" element={<div>measurement list</div>} />
        <Route path="/kiosk/part-measurement/template/pick" element={<div>template picker</div>} />
        <Route path="/kiosk/part-measurement/edit/:sheetId" element={<KioskPartMeasurementEditPage />} />
      </Routes>
    </HermesPageContextProvider>
  </MemoryRouter>;
}

describe('KioskPartMeasurementEditPage Hermes context', () => {
  afterEach(() => vi.useRealTimers());
  beforeEach(() => {
    mocks.getSheet.mockReset().mockResolvedValue({ sheet: buildSheet(), session: null });
    mocks.cancelSheet.mockReset().mockResolvedValue(undefined);
    mocks.invalidateSheet.mockReset();
    mocks.patchSheet.mockReset();
    mocks.finalizeSheet.mockReset();
    mocks.transferLock.mockReset();
    mocks.resolveTicket.mockReset();
    mocks.nfcEvent = null;
  });


  it('audit: flushes the edited cell on immediate return to the list', async () => {
    const sheet = buildDraftSheet();
    mocks.getSheet.mockResolvedValue({ sheet, session: null });
    serveSheet(sheet);
    render(pageTree());
    const [cell] = await screen.findAllByDisplayValue('10');
    vi.useFakeTimers();
    fireEvent.change(cell, { target: { value: '11' } });
    fireEvent.click(screen.getByRole('button', { name: '一覧へ' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getByText('measurement list')).toBeInTheDocument();
    expect(mocks.patchSheet).toHaveBeenCalledExactlyOnceWith('sheet-1', changed('11'), 'test-client');
  });

  it('keeps an edit when clearing the quantity cancels the pending save before leaving', async () => {
    const { first } = mockTwoDraftSheets();
    serveSheet(first);
    render(pageTree());
    const [cell] = await screen.findAllByDisplayValue('10');
    vi.useFakeTimers();
    fireEvent.change(cell, { target: { value: '11' } });
    fireEvent.change(screen.getByLabelText('個数'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '一覧へ' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(screen.queryByText('measurement list')).not.toBeInTheDocument();
    expect(mocks.patchSheet).not.toHaveBeenCalled();
    expect(screen.getByText('個数は0〜2000の整数で入力してください。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /測定表2/ }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByLabelText('個数')).toHaveDisplayValue('');
    fireEvent.change(screen.getByLabelText('個数'), { target: { value: '2' } });
    expect(screen.getByDisplayValue('11')).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '一覧へ' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(mocks.patchSheet).toHaveBeenCalledExactlyOnceWith(first.id, changed('11'), 'test-client');
    expect(screen.getByText('measurement list')).toBeInTheDocument();
  });

  it('waits for an autosave already sent before returning to the list', async () => {
    const sheet = buildDraftSheet();
    mocks.getSheet.mockResolvedValue({ sheet, session: null });
    const finish = deferSave();
    render(pageTree());
    const [cell] = await screen.findAllByDisplayValue('10');
    vi.useFakeTimers();
    fireEvent.change(cell, { target: { value: '11' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    fireEvent.click(screen.getByRole('button', { name: '一覧へ' }));
    expect(cell).toBeDisabled();
    expect(screen.queryByText('measurement list')).not.toBeInTheDocument();
    await finish(sheet);
    expect(mocks.patchSheet).toHaveBeenCalledOnce();
    expect(screen.getByText('measurement list')).toBeInTheDocument();
  });

  it('keeps the last reading editable if the save before leaving fails', async () => {
    mocks.getSheet.mockResolvedValue({ sheet: buildDraftSheet(), session: null });
    mocks.patchSheet.mockRejectedValueOnce(new Error('offline'));
    render(pageTree());
    const [cell] = await screen.findAllByDisplayValue('10');
    fireEvent.change(cell, { target: { value: '11' } });
    fireEvent.click(screen.getByRole('button', { name: '一覧へ' }));
    expect(await screen.findByText('保存に失敗しました。')).toBeInTheDocument();
    expect(cell).toHaveValue('11');
    expect(cell).toBeEnabled();
    expect(screen.queryByText('measurement list')).not.toBeInTheDocument();
  });

  it.each(['', '   '])('sends a cleared cell as null before finalizing: %j', async value => {
    const draft = buildDraftSheet();
    mocks.getSheet.mockResolvedValue({ sheet: draft, session: null });
    serveSheet(draft);
    mocks.finalizeSheet.mockResolvedValue({ sheet: { ...draft, status: 'FINALIZED' }, session: null });
    render(pageTree());
    const cells = await screen.findAllByDisplayValue('10');
    fireEvent.change(cells[0], { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: '確定' }));
    await waitFor(() => expect(mocks.finalizeSheet).toHaveBeenCalledOnce());
    expect(mocks.patchSheet).toHaveBeenCalledWith('sheet-1', changed(null), 'test-client');
    const nullPatchIndex = mocks.patchSheet.mock.calls.findIndex(([, body]) =>
      body.results?.some((result: { value: string | null }) => result.value === null));
    expect(nullPatchIndex).toBeGreaterThanOrEqual(0);
    expect(mocks.patchSheet.mock.invocationCallOrder[nullPatchIndex]).toBeLessThan(mocks.finalizeSheet.mock.invocationCallOrder[0]);
  });

  it('sends only cells within the reduced quantity, including when quantity is zero', async () => {
    const draft = buildDraftSheet();
    mocks.getSheet.mockResolvedValue({ sheet: draft, session: null });
    serveSheet(draft);
    render(pageTree());
    await screen.findAllByDisplayValue('10');
    fireEvent.change(screen.getByLabelText('個数'), { target: { value: '1' } });
    fireEvent.change(screen.getByDisplayValue('10'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '手動保存' }));
    await screen.findByText('保存しました。');
    expect(mocks.patchSheet).toHaveBeenLastCalledWith('sheet-1', { quantity: 1, results: [
      { pieceIndex: 0, templateItemId: 'item-1', value: null },
    ], base: { quantities: [2], results: [
      { pieceIndex: 1, templateItemId: 'item-1', values: ['10'] },
      { pieceIndex: 0, templateItemId: 'item-1', values: ['10'] },
    ] } }, 'test-client');
    fireEvent.change(screen.getByLabelText('個数'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: '手動保存' }));
    await waitFor(() => expect(mocks.patchSheet).toHaveBeenLastCalledWith('sheet-1', { quantity: 0, base: { quantities: [1], results: [] } }, 'test-client'));
  });

  it('U67 omits untouched blanks and persisted values when saving a large draft', async () => {
    const draft = { ...buildDraftSheet(), quantity: 1000 };
    mocks.getSheet.mockResolvedValue({ sheet: draft, session: null });
    serveSheet(draft);
    render(pageTree());

    fireEvent.change((await screen.findAllByDisplayValue('10'))[0], { target: { value: '11' } });
    fireEvent.click(screen.getByRole('button', { name: '手動保存' }));
    await waitFor(() => expect(mocks.patchSheet).toHaveBeenCalledWith('sheet-1', changed('11'), 'test-client'));
  });

  it('U70 never saves or finalizes with the previous quantity when the current quantity is blank', async () => {
    mocks.getSheet.mockResolvedValue({ sheet: buildDraftSheet(), session: null });
    render(pageTree());

    fireEvent.change(await screen.findByLabelText('個数'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '確定' }));
    expect(await screen.findByText('個数は1〜2000の整数で入力してください。')).toBeInTheDocument();
    expect(mocks.patchSheet).not.toHaveBeenCalled();
    expect(mocks.finalizeSheet).not.toHaveBeenCalled();
  });

  it.each([' 010 ', '', undefined])('U72 passes the schedule operation when appending: %j', async order => {
    const { first, session } = mockTwoDraftSheets();
    const sheet = { ...first, resourceCdSnapshot: 'R001' };
    mocks.getSheet.mockResolvedValue({ sheet, session });
    mocks.resolveTicket.mockResolvedValue({
      candidates: [{ fseiban: sheet.fseiban, fhincd: sheet.fhincd, fkojun: 10 }]
    });
    render(pageTree(vi.fn(), {
      pathname: '/kiosk/part-measurement/edit/sheet-1',
      state: order === undefined ? null : { fkojun: order.trim() || null }
    }));

    fireEvent.click(await screen.findByRole('button', { name: '別テンプレを追加' }));
    await screen.findByText('template picker');
    expect(JSON.parse(screen.getByTestId('route-state').textContent!).fkojun)
      .toBe(order === undefined ? '10' : order.trim() || null);
  });

  it.each(['success', 'ambiguous', 'offline'])('keeps the sheet locked from save through a delayed operation lookup (%s)', async outcome => {
    const { first, session } = mockTwoDraftSheets();
    const sheet = { ...first, resourceCdSnapshot: 'R001' };
    mocks.getSheet.mockResolvedValue({ sheet, session });
    const finishSave = deferSave();
    let finishLookup!: () => void;
    mocks.resolveTicket.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { finishLookup = resolve; });
      if (outcome === 'offline') throw new Error('offline');
      const orders = outcome === 'ambiguous' ? [10, 20] : [10];
      return { candidates: orders.map(fkojun => ({ fseiban: sheet.fseiban, fhincd: sheet.fhincd, fkojun })) };
    });
    render(pageTree());
    const [cell] = await screen.findAllByDisplayValue('10');
    const quantity = screen.getByLabelText('個数');
    fireEvent.change(cell, { target: { value: '11' } });
    fireEvent.click(screen.getByRole('button', { name: '別テンプレを追加' }));
    await waitFor(() => expect(mocks.patchSheet).toHaveBeenCalledOnce());
    expect(cell).toBeDisabled();
    expect(mocks.resolveTicket).not.toHaveBeenCalled();
    await finishSave(applyPatch(sheet, changed('11')));
    expect(mocks.resolveTicket).toHaveBeenCalledOnce();
    expect(cell).toBeDisabled();
    expect(quantity).toBeDisabled();
    expect(screen.queryAllByTitle('行コピー')).toHaveLength(0);
    await act(async () => finishLookup());
    if (outcome === 'success') {
      expect(screen.getByText('template picker')).toBeInTheDocument();
    } else {
      expect(screen.getByText(outcome === 'offline'
        ? '日程の照会に失敗しました。'
        : '日程の工順を特定できません。生産スケジュールから開き直してください。')).toBeInTheDocument();
      expect(cell).toBeEnabled();
      expect(cell).toHaveValue('11');
      expect(quantity).toBeEnabled();
    }
  });

  it('does not finalize when the preceding save fails', async () => {
    mocks.getSheet.mockResolvedValue({ sheet: buildDraftSheet(), session: null });
    mocks.patchSheet.mockRejectedValue({ response: { data: { message: '小数桁数は最大2桁です' } } });
    render(pageTree());
    await screen.findAllByDisplayValue('10');
    fireEvent.click(screen.getByRole('button', { name: '確定' }));
    expect(await screen.findByText('小数桁数は最大2桁です')).toBeInTheDocument();
    expect(mocks.finalizeSheet).not.toHaveBeenCalled();
  });

  it('shows autosave failures and resends a reverted cell after a lost response', async () => {
    mocks.getSheet.mockResolvedValue({ sheet: buildDraftSheet(), session: null });
    mocks.patchSheet.mockRejectedValueOnce(new Error('network'))
      .mockResolvedValue({ sheet: buildDraftSheet(), session: null });
    render(pageTree());
    const cells = await screen.findAllByDisplayValue('10');
    fireEvent.change(cells[0], { target: { value: '11' } });
    expect(await screen.findByText('保存に失敗しました。')).toBeInTheDocument();
    expect(mocks.patchSheet).toHaveBeenCalledWith('sheet-1', expect.objectContaining({
      results: expect.arrayContaining([expect.objectContaining({ pieceIndex: 0, value: '11' })]),
    }), 'test-client');
    fireEvent.change(cells[0], { target: { value: '10' } });
    await waitFor(() => expect(screen.queryByText('保存に失敗しました。')).not.toBeInTheDocument());
    expect(mocks.patchSheet).toHaveBeenLastCalledWith('sheet-1', changed('10', '10', '11'), 'test-client');
  });

  it('autosaves only on edits and preserves messages from other operations', async () => {
    vi.useFakeTimers();
    const draft = buildDraftSheet();
    mocks.getSheet.mockResolvedValue({ sheet: draft, session: null });
    serveSheet(draft);
    await act(async () => { render(pageTree()); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
    expect(mocks.patchSheet).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '手動保存' }));
    await act(async () => {});
    expect(screen.getByText('保存しました。')).toBeInTheDocument();
    fireEvent.change(screen.getAllByDisplayValue('10')[0], { target: { value: '11' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(mocks.patchSheet).toHaveBeenCalledTimes(2);
    expect(screen.getByText('保存しました。')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
    expect(mocks.patchSheet).toHaveBeenCalledTimes(2);
    fireEvent.change(screen.getByLabelText('個数'), { target: { value: '1' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(mocks.patchSheet).toHaveBeenCalledTimes(3);
    expect(mocks.patchSheet).toHaveBeenLastCalledWith('sheet-1', expect.objectContaining({ quantity: 1 }), 'test-client');
  });

  it('cancels scheduled autosaves and does not PATCH during or after finalization', async () => {
    vi.useFakeTimers();
    const draft = buildDraftSheet();
    mocks.getSheet.mockResolvedValue({ sheet: draft, session: null });
    serveSheet(draft);
    let finishFinalize!: (value: { sheet: PartMeasurementSheetDto }) => void;
    mocks.finalizeSheet.mockImplementation(() => new Promise(resolve => { finishFinalize = resolve; }));
    await act(async () => { render(pageTree()); });
    fireEvent.change(screen.getAllByDisplayValue('10')[0], { target: { value: '11' } });
    fireEvent.click(screen.getByRole('button', { name: '確定' }));
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
    expect(mocks.patchSheet).toHaveBeenCalledOnce();
    expect(mocks.finalizeSheet).toHaveBeenCalledOnce();
    expect(screen.getByLabelText('個数')).toBeDisabled();
    expect(screen.getByDisplayValue('11')).toBeDisabled();
    expect(screen.queryByTitle('セルコピー（同項目の次の空欄へ）')).not.toBeInTheDocument();
    const results = [{ ...draft.results[0], value: '11.5' }, draft.results[1]];
    await act(async () => { finishFinalize({ sheet: { ...draft, results, status: 'FINALIZED' } }); });
    expect(screen.getByDisplayValue('11.5')).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
    expect(mocks.patchSheet).toHaveBeenCalledOnce();
    expect(screen.getByText('確定しました。')).toBeInTheDocument();
  });

  it.each(['', '  誤登録  '])('U74 validates the reason and reloads after invalidation: %j', async reason => {
    const invalidated = { ...buildSheet(), status: 'INVALIDATED' };
    mocks.getSheet.mockResolvedValueOnce({ sheet: buildSheet(), session: null })
      .mockResolvedValueOnce({ sheet: { ...invalidated, quantity: 3 }, session: null });
    mocks.invalidateSheet.mockResolvedValue({ sheet: invalidated, session: null });
    render(pageTree());
    const button = await screen.findByRole('button', { name: '無効化' });
    expect(within(screen.getByRole('region', { name: '操作とシート概要' })).getAllByRole('button')[0]).toBe(button);
    fireEvent.click(button);
    fireEvent.change(screen.getByLabelText('無効化理由（必須）'), { target: { value: reason } });
    fireEvent.click(screen.getByRole('button', { name: '無効化する' }));
    if (reason) {
      expect(await screen.findByDisplayValue('3')).toBeDisabled();
      expect(mocks.invalidateSheet).toHaveBeenCalledWith('sheet-1', '誤登録');
      expect(mocks.getSheet).toHaveBeenCalledTimes(2);
    } else {
      expect(screen.getByText('無効化理由を入力してください。')).toBeInTheDocument();
      expect(mocks.invalidateSheet).not.toHaveBeenCalled();
    }
  });

  it('separates draft cancellation from save and places back before the confirmed cancellation', async () => {
    mocks.getSheet.mockResolvedValue({ sheet: { ...buildSheet(), status: 'DRAFT' }, session: null });
    render(pageTree());
    const cancel = await screen.findByRole('button', { name: '下書き取消' });
    const actions = within(screen.getByRole('region', { name: '操作とシート概要' })).getAllByRole('button');
    expect(actions[0]).toBe(cancel);
    expect(actions.at(-1)).toBe(screen.getByRole('button', { name: '手動保存' }));
    expect(cancel).toHaveClass('mr-6', 'min-h-11', '!border-[#e5484d]', '!text-[#e5484d]');
    fireEvent.click(cancel);
    const back = screen.getByRole('button', { name: '戻る' });
    expect(back.nextElementSibling).toBe(screen.getByRole('button', { name: '取消する' }));
    fireEvent.click(back);
    expect(screen.queryByRole('button', { name: '取消する' })).not.toBeInTheDocument();
    expect(mocks.cancelSheet).not.toHaveBeenCalled();
    fireEvent.click(cancel);
    fireEvent.click(screen.getByRole('button', { name: '取消する' }));
    expect(mocks.cancelSheet).not.toHaveBeenCalled();
    expect(screen.getByText('取消理由を入力してください。')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('取消理由（必須）'), { target: { value: '誤登録' } });
    fireEvent.click(screen.getByRole('button', { name: '取消する' }));
    await waitFor(() => expect(mocks.cancelSheet).toHaveBeenCalledWith('sheet-1', '誤登録', 'test-client'));
    expect(await screen.findByText('measurement list')).toBeInTheDocument();
  });

  it.each(['閉じる', '引き継ぐ'])('places close before lock transfer and preserves %s behavior', async (action) => {
    const draft = { ...buildSheet(), status: 'DRAFT' as const };
    mocks.getSheet.mockResolvedValue({ sheet: draft, session: null });
    mocks.nfcEvent = { uid: 'employee-tag', timestamp: '2026-10-13T00:00:00Z' };
    mocks.patchSheet.mockRejectedValue({ response: { status: 409 } });
    mocks.transferLock.mockResolvedValue({ sheet: draft, session: null });
    render(pageTree());
    const close = await screen.findByRole('button', { name: '閉じる' });
    expect(close.nextElementSibling).toBe(screen.getByRole('button', { name: '引き継ぐ' }));
    fireEvent.click(screen.getByRole('button', { name: action }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '引き継ぐ' })).not.toBeInTheDocument());
    if (action === '閉じる') {
      expect(mocks.transferLock).not.toHaveBeenCalled();
    } else {
      expect(mocks.transferLock).toHaveBeenCalledWith('sheet-1', { confirm: true }, 'test-client');
    }
  });

  it('U38 saves the latest quantity and values after taking over the lock', async () => {
    const draft = buildDraftSheet();
    const latest = { ...draft, quantity: 1, results: [{ ...draft.results[0], value: '15' }] };
    mocks.getSheet.mockResolvedValue({ sheet: draft, session: null });
    mocks.patchSheet.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'PART_MEASUREMENT_EDIT_LOCKED' } } })
      .mockResolvedValue({ sheet: latest, session: null });
    mocks.transferLock.mockResolvedValue({ sheet: latest, session: null });
    render(pageTree());
    fireEvent.click(await screen.findByRole('button', { name: '手動保存' }));
    fireEvent.click(await screen.findByRole('button', { name: '引き継ぐ' }));
    await screen.findByText('編集ロックを引き継ぎました。');
    fireEvent.click(screen.getByRole('button', { name: '手動保存' }));
    await screen.findByText('保存しました。');
    expect(mocks.patchSheet).toHaveBeenLastCalledWith('sheet-1', { base: { results: [] } }, 'test-client');
    expect(screen.getByDisplayValue('15')).toBeInTheDocument();
  });

  it('U205 applies the employee tag read during the lock after taking over', async () => {
    const draft = buildDraftSheet();
    const signed = { ...draft, employeeNameSnapshot: 'B さん' };
    mocks.getSheet.mockResolvedValue({ sheet: draft, session: null });
    mocks.nfcEvent = { uid: 'tag-b', timestamp: '2026-12-08T00:00:00Z' };
    mocks.patchSheet.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'PART_MEASUREMENT_EDIT_LOCKED' } } })
      .mockResolvedValue({ sheet: signed, session: null });
    mocks.transferLock.mockResolvedValue({ sheet: draft, session: null });
    render(pageTree());
    fireEvent.click(await screen.findByRole('button', { name: '引き継ぐ' }));
    await screen.findByText('編集ロックを引き継ぎました。');
    await waitFor(() => expect(mocks.patchSheet).toHaveBeenCalledTimes(2));
    expect(mocks.patchSheet).toHaveBeenLastCalledWith('sheet-1', { employeeTagUid: 'tag-b' }, 'test-client');
    expect(mocks.patchSheet.mock.invocationCallOrder[1]).toBeGreaterThan(mocks.transferLock.mock.invocationCallOrder[0]);
  });

  it('U205 forgets the employee tag read during the lock when the takeover prompt is closed', async () => {
    const draft = buildDraftSheet();
    const locked = { response: { status: 409, data: { errorCode: 'PART_MEASUREMENT_EDIT_LOCKED' } } };
    mocks.getSheet.mockResolvedValue({ sheet: draft, session: null });
    mocks.nfcEvent = { uid: 'tag-b', timestamp: '2026-12-08T00:00:00Z' };
    mocks.patchSheet.mockRejectedValueOnce(locked).mockRejectedValueOnce(locked).mockResolvedValue({ sheet: draft, session: null });
    mocks.transferLock.mockResolvedValue({ sheet: draft, session: null });
    render(pageTree());
    fireEvent.click(await screen.findByRole('button', { name: '閉じる' }));
    fireEvent.click(screen.getByRole('button', { name: '手動保存' }));
    fireEvent.click(await screen.findByRole('button', { name: '引き継ぐ' }));
    await screen.findByText('編集ロックを引き継ぎました。');
    const tagPatches = mocks.patchSheet.mock.calls.filter(([, body]) => body.employeeTagUid === 'tag-b');
    expect(tagPatches).toHaveLength(1); // ロック中に断られた1回だけ。引き継ぎ後に送らない
    expect(mocks.patchSheet).toHaveBeenCalledTimes(2);
  });

  it('U40 closes cancellation and clears its reason when selecting another sheet', async () => {
    mockTwoDraftSheets();
    render(pageTree());
    fireEvent.click(await screen.findByRole('button', { name: '下書き取消' }));
    fireEvent.change(screen.getByLabelText('取消理由（必須）'), { target: { value: '測定表1の誤登録' } });
    fireEvent.click(screen.getByRole('button', { name: /測定表2/ }));
    await screen.findAllByDisplayValue('20');
    expect(screen.queryByRole('button', { name: '取消する' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '下書き取消' }));
    expect(screen.getByLabelText('取消理由（必須）')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: '取消する' }));
    expect(mocks.cancelSheet).not.toHaveBeenCalled();
  });

  it('U41 waits for the in-flight autosave before switching sheets', async () => {
    vi.useFakeTimers();
    const { first, second, session } = mockTwoDraftSheets();
    const finishSave = deferSave();
    mocks.patchSheet.mockResolvedValue({ sheet: second, session });
    await act(async () => { render(pageTree()); });
    fireEvent.change(screen.getAllByDisplayValue('10')[0], { target: { value: '11' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(mocks.patchSheet).toHaveBeenCalledOnce();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /測定表2/ })); });
    expect(screen.getByDisplayValue('11')).toBeDisabled();
    expect(mocks.getSheet).toHaveBeenCalledOnce();
    await finishSave(first);
    expect(screen.getAllByDisplayValue('20')).toHaveLength(2);
    expect(screen.getByTestId('page-context')).toHaveTextContent('FH002');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '手動保存' })); });
    expect(mocks.patchSheet).toHaveBeenLastCalledWith(second.id, { base: { results: [] } }, 'test-client');
  });

  it('U41 saves the previous sheet’s debounced edit when editing the next sheet', async () => {
    vi.useFakeTimers();
    const { first, second, session } = mockTwoDraftSheets();
    const finishSave = deferSave();
    mocks.patchSheet.mockResolvedValue({ sheet: second, session });
    await act(async () => { render(pageTree()); });
    fireEvent.change(screen.getAllByDisplayValue('10')[0], { target: { value: '11' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /測定表2/ })); });
    expect(mocks.getSheet).toHaveBeenCalledOnce();
    await finishSave(first);
    fireEvent.change(screen.getAllByDisplayValue('20')[0], { target: { value: '21' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(mocks.patchSheet).toHaveBeenNthCalledWith(1, first.id, expect.objectContaining({
      results: expect.arrayContaining([expect.objectContaining({ pieceIndex: 0, value: '11' })]),
    }), 'test-client');
    expect(mocks.patchSheet).toHaveBeenLastCalledWith(second.id, expect.objectContaining({
      results: expect.arrayContaining([expect.objectContaining({ pieceIndex: 0, value: '21' })]),
    }), 'test-client');
  });

  it.each([0, 600])('retains the edited sheet when a delayed save fails during a switch at %i ms', async delay => {
    vi.useFakeTimers();
    const { first } = mockTwoDraftSheets();
    let fail!: (error: Error) => void;
    mocks.patchSheet.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }))
      .mockResolvedValueOnce({ sheet: first });
    await act(async () => { render(pageTree()); });
    fireEvent.change(screen.getAllByDisplayValue('10')[0], { target: { value: '11' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(delay); });
    const next = screen.getByRole('button', { name: /測定表2/ });
    await act(async () => { fireEvent.click(next); });
    expect(mocks.patchSheet).toHaveBeenCalledOnce();
    expect(mocks.getSheet).toHaveBeenCalledOnce();
    await act(async () => { fail(new Error('offline')); });
    expect(screen.getByText('保存に失敗しました。')).toBeInTheDocument();
    expect(screen.getByDisplayValue('11')).toBeEnabled();
    await act(async () => { fireEvent.click(next); });
    expect(mocks.patchSheet).toHaveBeenLastCalledWith(first.id, changed('11', '10', '11'), 'test-client');
    expect(screen.getAllByDisplayValue('20')).toHaveLength(2);
  });

  it('allows explicit discard after a lock conflict without retrying the rejected edit', async () => {
    mockTwoDraftSheets();
    mocks.patchSheet.mockRejectedValue({ response: { status: 409, data: { errorCode: 'PART_MEASUREMENT_EDIT_LOCKED' } } });
    render(pageTree());
    fireEvent.change((await screen.findAllByDisplayValue('10'))[0], { target: { value: '11' } });
    const back = screen.getByRole('button', { name: '一覧へ' });
    fireEvent.click(back);
    fireEvent.click(await screen.findByRole('button', { name: '閉じる' }));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    try {
      await act(async () => { fireEvent.click(back); });
      expect(confirm).toHaveBeenCalledOnce();
      expect(screen.getByDisplayValue('11')).toBeDisabled();
      fireEvent.click(back);
      expect(await screen.findByText('measurement list')).toBeInTheDocument();
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(mocks.patchSheet).toHaveBeenCalledOnce();
    } finally {
      confirm.mockRestore();
    }
  });

  it('can switch sheets after discarding a blank quantity locked by an NFC conflict', async () => {
    mockTwoDraftSheets();
    mocks.patchSheet.mockRejectedValue({ response: { status: 409, data: { errorCode: 'PART_MEASUREMENT_EDIT_LOCKED' } } });
    const view = render(pageTree());
    fireEvent.change(await screen.findByLabelText('個数'), { target: { value: '' } });
    mocks.nfcEvent = { uid: 'tag-b', timestamp: '2026-12-08T00:00:00Z' };
    view.rerender(pageTree());
    fireEvent.click(await screen.findByRole('button', { name: '閉じる' }));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      fireEvent.click(screen.getByRole('button', { name: /測定表2/ }));
      expect(confirm).toHaveBeenCalledOnce();
      expect(await screen.findAllByDisplayValue('20')).toHaveLength(2);
      expect(mocks.patchSheet).toHaveBeenCalledOnce();
    } finally {
      confirm.mockRestore();
    }
  });

  it('allows discarding a quantity change when the template has no items to save', async () => {
    const sheet = buildDraftSheet();
    sheet.template!.items = [];
    mocks.getSheet.mockResolvedValue({ sheet, session: null });
    render(pageTree());
    fireEvent.change(await screen.findByLabelText('個数'), { target: { value: '3' } });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      fireEvent.click(screen.getByRole('button', { name: '一覧へ' }));
      expect(confirm).toHaveBeenCalledOnce();
      expect(await screen.findByText('measurement list')).toBeInTheDocument();
      expect(mocks.patchSheet).not.toHaveBeenCalled();
    } finally {
      confirm.mockRestore();
    }
  });

  it('U42 sends the manual save after the in-flight autosave and drops the not-yet-sent one', async () => {
    vi.useFakeTimers();
    const draft = buildDraftSheet();
    mocks.getSheet.mockResolvedValue({ sheet: draft, session: null });
    const finishSave = deferSave();
    mocks.patchSheet.mockResolvedValue({ sheet: draft, session: null });
    await act(async () => { render(pageTree()); });
    const cell = screen.getAllByDisplayValue('10')[0];
    fireEvent.change(cell, { target: { value: '11' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    fireEvent.change(cell, { target: { value: '12' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    fireEvent.change(cell, { target: { value: '13' } });
    fireEvent.click(screen.getByRole('button', { name: '手動保存' }));
    await act(async () => {});
    const savedValues = () => mocks.patchSheet.mock.calls.map(([, body]) => body.results[0].value);
    const beforeFirstResponse = savedValues();
    await finishSave(draft);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(savedValues()).toEqual(['11', '13']);
    expect(beforeFirstResponse).toEqual(['11']);
    expect(screen.getByText('保存しました。')).toBeInTheDocument();
  });

  it.each([2, 3])('U43 copies only into a fully blank row (quantity %i)', async quantity => {
    const draft = buildDraftSheet();
    const [item] = draft.template!.items;
    draft.template!.items.push({ ...item, id: 'item-2', sortOrder: 1 });
    draft.quantity = quantity;
    draft.results[1].value = '22';
    draft.results.push({ id: 'result-extra', pieceIndex: 0, templateItemId: 'item-2', value: '17' });
    mocks.getSheet.mockResolvedValue({ sheet: draft, session: null });
    render(pageTree());
    fireEvent.click(await screen.findByRole('button', { name: '行→' }));
    const [, , partialRow, emptyRow] = screen.getAllByRole('row');
    expect(within(partialRow).getByDisplayValue('22')).toBeInTheDocument();
    expect(within(partialRow).getByDisplayValue('')).toBeInTheDocument();
    if (emptyRow) {
      expect(within(emptyRow).getByDisplayValue('10')).toBeInTheDocument();
      expect(within(emptyRow).getByDisplayValue('17')).toBeInTheDocument();
    }
  });

  it('sets the trimmed part and path, preserves context on unrelated renders, and clears on unmount', async () => {
    const onChange = vi.fn();
    const view = render(pageTree(onChange));
    await waitFor(() => expect(screen.getByTestId('page-context')).toHaveTextContent('FH001'));
    expect(JSON.parse(screen.getByTestId('page-context').textContent!)).toEqual({
      path: '/kiosk/part-measurement/edit/sheet-1', entity: { kind: 'partNumber', value: 'FH001' },
    });
    const changes = onChange.mock.calls.length;
    view.rerender(pageTree(onChange));
    expect(onChange).toHaveBeenCalledTimes(changes);
    expect(mocks.getSheet).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText('leave page'));
    expect(screen.getByTestId('page-context')).toHaveTextContent('null');
  });

  it.each(['', '   '])('clears the context when the next sheet has no part: %j', async fhincd => {
    mocks.getSheet.mockResolvedValueOnce({ sheet: buildSheet(), session: null })
      .mockResolvedValueOnce({ sheet: buildSheet(fhincd, 'sheet-2'), session: null });
    render(pageTree());
    await waitFor(() => expect(screen.getByTestId('page-context')).toHaveTextContent('FH001'));
    fireEvent.click(screen.getByText('next sheet'));
    await waitFor(() => expect(mocks.getSheet).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('page-context')).toHaveTextContent('null'));
  });

  it('updates the context for the next part', async () => {
    mocks.getSheet.mockResolvedValueOnce({ sheet: buildSheet(), session: null })
      .mockResolvedValueOnce({ sheet: buildSheet('FH002', 'sheet-2'), session: null });
    render(pageTree());
    await waitFor(() => expect(screen.getByTestId('page-context')).toHaveTextContent('FH001'));
    fireEvent.click(screen.getByText('next sheet'));
    await waitFor(() => expect(screen.getByTestId('page-context')).toHaveTextContent('FH002'));
    expect(JSON.parse(screen.getByTestId('page-context').textContent!)).toEqual({
      path: '/kiosk/part-measurement/edit/sheet-2', entity: { kind: 'partNumber', value: 'FH002' },
    });
  });

  it('waits for an in-flight autosave before saving and finalizing', async () => {
    vi.useFakeTimers();
    const draft = buildDraftSheet();
    mocks.getSheet.mockResolvedValue({ sheet: draft, session: null });
    let finishAutosave!: (value: { sheet: PartMeasurementSheetDto }) => void;
    mocks.patchSheet.mockImplementationOnce(() => new Promise(resolve => { finishAutosave = resolve; }))
      .mockResolvedValue({ sheet: draft, session: null });
    mocks.finalizeSheet.mockResolvedValue({ sheet: { ...draft, status: 'FINALIZED' }, session: null });
    await act(async () => { render(pageTree()); });
    fireEvent.change(screen.getAllByDisplayValue('10')[0], { target: { value: '10.12' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(mocks.patchSheet).toHaveBeenCalledOnce();
    fireEvent.change(screen.getByDisplayValue('10.12'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: '確定' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
    expect(mocks.patchSheet).toHaveBeenCalledOnce();
    expect(mocks.finalizeSheet).not.toHaveBeenCalled();
    const saved = { ...draft, results: [{ ...draft.results[0], value: '10.12' }, draft.results[1]] };
    await act(async () => { finishAutosave({ sheet: saved }); });
    expect(mocks.patchSheet).toHaveBeenCalledTimes(2);
    expect(mocks.patchSheet).toHaveBeenLastCalledWith('sheet-1', changed('10', '10.12'), 'test-client');
    expect(mocks.finalizeSheet).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
    expect(mocks.patchSheet).toHaveBeenCalledTimes(2);
    expect(screen.getByText('確定しました。')).toBeInTheDocument();
  });

  it.each([
    ['自分の値で上書き', '11'],
    ['保存済みの値を使う', '12'],
  ])('shows a value conflict with the own input kept, then follows %s', async (button, expected) => {
    mocks.getSheet.mockResolvedValue({ sheet: buildDraftSheet(), session: null });
    mocks.patchSheet.mockRejectedValueOnce(valueConflict(0, 'item-1', '12'));
    render(pageTree());
    fireEvent.change((await screen.findAllByDisplayValue('10'))[0], { target: { value: '11' } });
    expect(await screen.findByText('別端末が値を保存済み')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: '個体1 寸法 11 12' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('11')).toBeDisabled();
    expect(screen.getByRole('button', { name: '手動保存' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '確定' })).toBeDisabled();
    expect(screen.queryByText('別の端末が保存した値と食い違っています。')).not.toBeInTheDocument();

    const server = buildDraftSheet();
    server.results[0].value = '12';
    serveSheet(server);
    fireEvent.click(screen.getByRole('button', { name: button }));
    await waitFor(() => expect(mocks.patchSheet).toHaveBeenCalledTimes(2));
    expect(mocks.patchSheet).toHaveBeenLastCalledWith('sheet-1',
      expected === '11' ? changed('11', '12') : { base: { results: [] } }, 'test-client');
    expect(await screen.findByDisplayValue(expected)).toBeEnabled();
    expect(screen.queryByText('別端末が値を保存済み')).not.toBeInTheDocument();
  });

  it('does not finalize when the save just before it brings in values from another terminal', async () => {
    const draft = buildDraftSheet();
    mocks.getSheet.mockResolvedValue({ sheet: draft, session: null });
    serveSheet({ ...draft, results: [draft.results[0], { ...draft.results[1], value: '10.5' }] });
    render(pageTree());
    await screen.findAllByDisplayValue('10');
    fireEvent.click(screen.getByRole('button', { name: '確定' }));
    expect(await screen.findByText('別の端末の値が入りました。確かめてから確定してください。')).toBeInTheDocument();
    expect(screen.getByDisplayValue('10.5')).toBeEnabled();
    expect(mocks.finalizeSheet).not.toHaveBeenCalled();
  });

  it('keeps another terminal’s value that arrived while the next save was waiting', async () => {
    vi.useFakeTimers();
    const draft = buildDraftSheet();
    mocks.getSheet.mockResolvedValue({ sheet: draft, session: null });
    const finishSave = deferSave();
    await act(async () => { render(pageTree()); });
    const cell = screen.getAllByDisplayValue('10')[0];
    fireEvent.change(cell, { target: { value: '11' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    fireEvent.change(cell, { target: { value: '12' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    const other = { ...draft, results: [{ ...draft.results[0], value: '11' }, { ...draft.results[1], value: '10.5' }] };
    serveSheet(other);
    await finishSave(other);
    expect(mocks.patchSheet).toHaveBeenLastCalledWith('sheet-1', changed('12', '11'), 'test-client');
    expect(screen.getByDisplayValue('10.5')).toBeInTheDocument();
    expect(screen.getByDisplayValue('12')).toBeInTheDocument();
  });

});
