import { buildDefaultInspectionDrawingMeasurementLabelSettings } from '@raspi-system/shared-types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PART_MEASUREMENT_DRAWING_FILE_LABEL } from '../../features/part-measurement/partMeasurementDrawingFileInput';

import { KioskInspectionDrawingCreatePage } from './KioskInspectionDrawingCreatePage';

import type { createPartMeasurementTemplate } from '../../api/client';
import type { DrawingPlacementResponse } from '../../api/domains/part-measurement-placement';
import type { InspectionDrawingCanvas } from '../../features/part-measurement/inspection-drawing/InspectionDrawingCanvas';
import type {
  PartMeasurementDrawingOcrStatusDto,
  PartMeasurementTemplateDto,
  PartMeasurementVisualTemplateDto
} from '../../features/part-measurement/types';
import type { ComponentProps } from 'react';

const apiMocks = vi.hoisted(() => ({
  getTemplate: vi.fn(),
  getVisual: vi.fn(),
  listVisuals: vi.fn(),
  labelSettings: vi.fn(),
  ocrStatus: vi.fn(),
  fhincdCandidates: vi.fn(),
  activeExists: vi.fn(),
  activeResourceCds: vi.fn(),
  createTemplate: vi.fn(),
  reviseTemplate: vi.fn(),
  changeProcessGroup: vi.fn(),
  createGroup: vi.fn(),
  addResources: vi.fn(),
  reviseGroup: vi.fn(),
  placementProposals: vi.fn(),
  previewDrawing: vi.fn(),
  confirm: vi.fn()
}));

vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/client')>('../../api/client');
  return {
    ...actual,
    addKioskInspectionDrawingTemplateResources: apiMocks.addResources,
    getResolvedClientKey: vi.fn(() => 'test-client-key'),
    getKioskInspectionDrawingTemplate: apiMocks.getTemplate,
    getPartMeasurementVisualTemplate: apiMocks.getVisual,
    listPartMeasurementVisualTemplates: apiMocks.listVisuals,
    listInspectionDrawingMeasurementLabelSettings: apiMocks.labelSettings,
    getPartMeasurementVisualTemplateOcrStatus: apiMocks.ocrStatus,
    listInspectionDrawingFhincdCandidates: apiMocks.fhincdCandidates,
    existsActivePartMeasurementTemplate: apiMocks.activeExists,
    listActivePartMeasurementTemplateResourceCds: apiMocks.activeResourceCds,
    createPartMeasurementTemplate: apiMocks.createTemplate,
    previewPartMeasurementDrawing: apiMocks.previewDrawing,
    reviseKioskInspectionDrawingTemplate: apiMocks.reviseTemplate,
    changeKioskInspectionDrawingTemplateProcessGroup: apiMocks.changeProcessGroup,
    createKioskInspectionDrawingTemplateGroup: apiMocks.createGroup,
    reviseKioskInspectionDrawingTemplateGroup: apiMocks.reviseGroup
  };
});

vi.mock('../../api/hooks', async () => {
  const actual = await vi.importActual<typeof import('../../api/hooks')>('../../api/hooks');
  return {
    ...actual,
    useKioskProductionScheduleResources: () => ({
      data: { resources: ['R001', 'R002', 'R003'], resourceNameMap: {} }
    })
  };
});

vi.mock('../../api/domains/part-measurement-placement', () => ({
  getInspectionDrawingPlacementProposals: apiMocks.placementProposals,
  postInspectionDrawingPlacementDecisions: vi.fn(async () => ({ updated: 0 }))
}));

vi.mock('../../features/part-measurement/usePartMeasurementDrawingBlobUrl', () => ({
  KIOSK_DRAWING_EDITOR_DISPLAY_WIDTH: 4096,
  usePartMeasurementDrawingBlobUrl: (path: string | null) => ({
    blobUrl: path ? 'blob:test-drawing' : null,
    error: null
  })
}));

// Exercise the page's add-point callback without jsdom image geometry/pointer capture.
// The sidebar, metadata, validation and payload mapping remain real components/code.
vi.mock('../../features/part-measurement/inspection-drawing/InspectionDrawingCanvas', () => ({
  InspectionDrawingCanvas: ({ onAddPoint, onSetCalloutTip }: ComponentProps<typeof InspectionDrawingCanvas>) => (
    <>
    <button type="button" disabled={!onAddPoint} onClick={() => onAddPoint?.(0.25, 0.5)}>
      テスト用の測定点配置
    </button>
    <button type="button" onClick={() => onSetCalloutTip?.(0.8, 0.7)}>テスト用の矢視配置</button>
    </>
  )
}));

const visual: PartMeasurementVisualTemplateDto = {
  id: 'visual-1',
  name: '図面71-A61',
  drawingImageRelativePath: '/api/storage/part-measurement-drawings/visual-1.png',
  isActive: true,
  createdAt: '2026-07-10T00:00:00.000Z',
  updatedAt: '2026-07-10T00:00:00.000Z'
};

const template: PartMeasurementTemplateDto = {
  id: 'template-1',
  fhincd: 'PART-9000',
  resourceCd: 'R001',
  fkojun: '10',
  processGroup: 'cutting',
  templateScope: 'three_key',
  candidateFhinmei: null,
  name: '既存の検査テンプレート',
  version: 3,
  isActive: true,
  selfInspectionMode: 'full',
  selfInspectionFixedCount: null,
  selfInspectionSampleSize: null,
  visualTemplateId: visual.id,
  visualTemplate: visual,
  siblingGroupId: null,
  siblingGroup: null,
  items: [{
    id: 'point-1',
    sortOrder: 0,
    datumSurface: '—',
    measurementPoint: '穴径',
    measurementLabel: '穴径',
    displayMarker: '1',
    unit: null,
    allowNegative: true,
    decimalPlaces: 3,
    markerXRatio: '0.25',
    markerYRatio: '0.5',
    nominalValue: '10',
    lowerLimit: '9.9',
    upperLimit: '10.1'
  }]
};

const ocrStatus: PartMeasurementDrawingOcrStatusDto = {
  id: 'ocr-1',
  visualTemplateId: visual.id,
  status: 'failed',
  ocrVersion: 'v1',
  drawingImageFingerprint: 'test-fingerprint',
  engine: null,
  imageWidth: null,
  imageHeight: null,
  tokenCount: 0,
  payloadBytes: 0,
  queuePriority: 0,
  attemptCount: 1,
  failureReason: 'OCR unavailable',
  ocrStartedAt: null,
  ocrFinishedAt: null,
  lastQueuedAt: null,
  nextAttemptAt: null,
  updatedAt: visual.updatedAt
};

const readyPlacement: DrawingPlacementResponse = {
  status: 'ready', sourceDrawingName: '兄弟図面', proposals: [{
    id: 'proposal-1', sortOrder: 0, measurementLabel: '外径', measurementPoint: null,
    nominalValue: 20, lowerLimit: null, upperLimit: null, depthMode: 'measured', valueKind: 'numeric',
    decimalPlaces: 3, markerXRatio: 0.6, markerYRatio: 0.7,
    anchorXRatio: null, anchorYRatio: null, dimensionText: null
  }], unplaced: []
};

// Explicit expected values: do not derive the oracle using the page's mapper.
const expectedItem = {
  sortOrder: 0,
  datumSurface: '—',
  measurementPoint: '穴径',
  measurementLabel: '穴径',
  displayMarker: '1',
  unit: null,
  allowNegative: true,
  decimalPlaces: 3,
  markerXRatio: 0.25,
  markerYRatio: 0.5,
  calloutTipXRatio: null,
  calloutTipYRatio: null,
  calloutDims: [],
  nominalValue: 10,
  lowerLimit: 9.9,
  upperLimit: 10.1,
  depthMode: 'measured',
  valueKind: 'numeric'
} satisfies Parameters<typeof createPartMeasurementTemplate>[0]['items'][number] & {
  calloutTipXRatio: null;
  calloutTipYRatio: null;
  depthMode: 'measured';
  valueKind: 'numeric';
};

const createPath = '/kiosk/part-measurement/inspection/create';
const editPath = '/kiosk/part-measurement/inspection/templates/template-1/edit';

async function renderPage(path = createPath, nextPath?: string) {
  await act(async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[path]}>
          {nextPath && <Link to={nextPath}>別工程で新規作成</Link>}
          <Routes>
            <Route path={createPath} element={<KioskInspectionDrawingCreatePage />} />
            <Route
              path="/kiosk/part-measurement/inspection/templates/:templateId/edit"
              element={<KioskInspectionDrawingCreatePage />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
  });
}

function pointList() {
  return within(screen.getByRole('list', { name: '測定点一覧' }));
}

async function save() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
  });
}

async function fillNewDrawing() {
  await renderPage(`${createPath}?visualTemplateId=visual-1`);
  fireEvent.change(screen.getByRole('combobox', { name: '品番' }), { target: { value: ' PART-NEW ' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '＋ 資源追加' })); });
  fireEvent.click(screen.getByRole('checkbox', { name: 'R001' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '追加' })); });
  fireEvent.click(screen.getByRole('button', { name: 'テスト用の測定点配置' }));
  fireEvent.change(screen.getByRole('combobox', { name: '名称' }), { target: { value: '穴径' } });
  fireEvent.change(screen.getByRole('textbox', { name: '基準値' }), { target: { value: '10' } });
  fireEvent.change(screen.getByRole('textbox', { name: '上限公差' }), { target: { value: '+0.1' } });
  fireEvent.change(screen.getByRole('textbox', { name: '下限公差' }), { target: { value: '-0.1' } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
}

describe('KioskInspectionDrawingCreatePage', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    apiMocks.placementProposals.mockResolvedValue({ status: 'no-sibling', sourceDrawingName: null, proposals: [], unplaced: [] });
    apiMocks.getTemplate.mockResolvedValue(template);
    apiMocks.getVisual.mockResolvedValue(visual);
    apiMocks.listVisuals.mockResolvedValue([visual]);
    apiMocks.labelSettings.mockResolvedValue(buildDefaultInspectionDrawingMeasurementLabelSettings());
    // A terminal OCR state keeps manual entry available without polling/candidate requests.
    apiMocks.ocrStatus.mockResolvedValue(ocrStatus);
    apiMocks.fhincdCandidates.mockResolvedValue([]);
    apiMocks.activeExists.mockResolvedValue(false);
    apiMocks.confirm.mockReturnValue(true);
    vi.stubGlobal('confirm', apiMocks.confirm);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('renders a blank new drawing with metadata, drawing controls and an empty point list', async () => {
    await renderPage();

    expect(screen.getByRole('combobox', { name: '品番' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'テンプレ' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: '工順' })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: '検査数' })).toHaveValue('full');
    expect(screen.getByRole('button', { name: '切削' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '図面ソースを選択' })).toHaveTextContent('未選択');
    expect(screen.getByText('図面を選ぶとここに表示されます')).toBeVisible();
    expect(screen.getByText('測定点一覧')).toBeVisible();
    expect(screen.getByText('測定点がありません。図面上で点を置いてください。')).toBeVisible();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'テスト入力' })).toBeDisabled();
    expect(apiMocks.getTemplate).not.toHaveBeenCalled();
  });

  it('uses the URL process and updates it when only the process query changes', async () => {
    const visualPath = `${createPath}?visualTemplateId=visual-1`;
    await renderPage(`${visualPath}&processGroup=grinding`, `${visualPath}&processGroup=cutting`);
    expect(screen.getByRole('button', { name: '研削' })).toHaveAttribute('aria-pressed', 'true');
    expect(apiMocks.placementProposals).toHaveBeenCalledWith('visual-1', 'grinding', 'test-client-key');

    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: '別工程で新規作成' }));
    });
    expect(screen.getByRole('button', { name: '切削' })).toHaveAttribute('aria-pressed', 'true');
    expect(apiMocks.placementProposals).toHaveBeenLastCalledWith('visual-1', 'cutting', 'test-client-key');
  });

  it('requests proposals for the selected process on a new drawing', async () => {
    await renderPage(`${createPath}?visualTemplateId=visual-1`);
    expect(apiMocks.placementProposals).toHaveBeenCalledWith('visual-1', 'cutting', 'test-client-key');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '研削' }));
    });
    expect(apiMocks.placementProposals).toHaveBeenLastCalledWith('visual-1', 'grinding', 'test-client-key');
  });

  it('keeps the focused nominal input when pending analysis delivers AI proposals', async () => {
    apiMocks.placementProposals
      .mockResolvedValueOnce({ status: 'map-pending', sourceDrawingName: null, proposals: [], unplaced: [] })
      .mockResolvedValue(readyPlacement);
    await renderPage(`${createPath}?visualTemplateId=visual-1`);
    fireEvent.click(screen.getByRole('button', { name: 'テスト用の測定点配置' }));
    const nominal = screen.getByRole('textbox', { name: '基準値' });
    act(() => nominal.focus());
    fireEvent.change(nominal, { target: { value: '12.3' } });

    await act(async () => { await vi.advanceTimersByTimeAsync(5001); });

    expect(screen.getByRole('button', { name: '確定 1' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('textbox', { name: '基準値' })).toBe(nominal);
    expect(nominal).toHaveValue('12.3');
    expect(nominal).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'AI案 1' }));
    expect(screen.getByRole('button', { name: /AI案 .* 外径 を選択/ })).toBeVisible();
  });

  it('opens the AI tab when proposals are ready on the first request', async () => {
    apiMocks.placementProposals.mockResolvedValue(readyPlacement);
    await renderPage(`${createPath}?visualTemplateId=visual-1`);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByRole('button', { name: 'AI案 1' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('does not request AI proposals for a saved template', async () => {
    await renderPage(editPath);
    expect(apiMocks.getTemplate).toHaveBeenCalledWith('template-1', 'test-client-key');
    expect(apiMocks.placementProposals).not.toHaveBeenCalled();
  });

  it('requests AI proposals for a copied template only after the process changes', async () => {
    await renderPage(`${createPath}?sourceTemplateId=template-1`);
    expect(apiMocks.getTemplate).toHaveBeenCalledWith('template-1', 'test-client-key');
    expect(apiMocks.placementProposals).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '研削' }));
    });
    expect(apiMocks.placementProposals).toHaveBeenLastCalledWith('visual-1', 'grinding', 'test-client-key');
  });

  it('loads an edit route into locked metadata, editable fields and the selected marker', async () => {
    await renderPage(editPath);

    expect(apiMocks.getTemplate).toHaveBeenCalledWith('template-1', 'test-client-key');
    expect(screen.getByText('PART-9000')).toBeVisible();
    expect(screen.getByText('R001')).toBeVisible();
    expect(screen.queryByRole('combobox', { name: '品番' })).not.toBeInTheDocument();
    expect(screen.getByText('10', { selector: 'dd span' })).toBeVisible();
    expect(screen.queryByRole('textbox', { name: '工順' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'テンプレ' })).toHaveValue(template.name);
    expect(screen.getByRole('combobox', { name: '工程' })).toHaveValue('cutting');
    expect(screen.getByText('v3 · 有効')).toBeVisible();
    expect(screen.getByRole('button', { name: '図面ソースを選択' })).toHaveTextContent(visual.name);
    expect(pointList().getByRole('button', { name: /No\.1.*穴径/ })).toBeVisible();
    expect(screen.getByRole('combobox', { name: '名称' })).toHaveValue('穴径');
    expect(screen.getByRole('textbox', { name: '基準値' })).toHaveValue('10');
    expect(screen.getByRole('textbox', { name: '上限公差' })).toHaveValue('0.1');
    expect(screen.getByRole('textbox', { name: '下限公差' })).toHaveValue('-0.1');
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    expect(screen.getByText('保存済み')).toBeVisible();
  });

  it('blocks a conflicting resource and adds a free resource to a standalone template', async () => {
    apiMocks.activeResourceCds.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(['R002']);
    apiMocks.addResources.mockResolvedValue({ group: { id: 'group-1', activeResourceCds: ['R001', 'R003'] } });
    await renderPage(editPath);
    expect(screen.queryByText('保存範囲')).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'テンプレ' }), { target: { value: '未保存の名前' } });
    const trigger = screen.getByRole('button', { name: '＋ 資源追加' });
    await act(async () => { fireEvent.click(trigger); });
    const picker = within(screen.getByRole('dialog', { name: '資源追加' }));
    expect(picker.getByRole('alert')).toHaveTextContent('資源の重複確認に失敗しました。');
    expect(picker.getByRole('checkbox', { name: 'R003' })).toBeDisabled();
    expect(apiMocks.activeResourceCds).toHaveBeenCalledExactlyOnceWith({
      fhincd: template.fhincd, processGroup: template.processGroup, fkojun: template.fkojun
    });
    fireEvent.click(picker.getByRole('button', { name: '閉じる' }));
    await act(async () => { fireEvent.click(trigger); });
    const reopenedPicker = within(screen.getByRole('dialog', { name: '資源追加' }));
    expect(reopenedPicker.queryByRole('alert')).toBeNull();
    expect(reopenedPicker.getByRole('textbox')).not.toHaveFocus();
    expect(apiMocks.activeResourceCds).toHaveBeenCalledTimes(2);
    expect(apiMocks.activeExists).not.toHaveBeenCalled();
    expect(reopenedPicker.getByRole('checkbox', { name: /R002.*別テンプレあり/ })).toBeDisabled();
    expect(reopenedPicker.getByRole('button', { name: '追加' })).toBeDisabled();
    fireEvent.click(reopenedPicker.getByRole('checkbox', { name: 'R003' }));
    await act(async () => { fireEvent.click(reopenedPicker.getByRole('button', { name: '追加' })); });
    expect(apiMocks.addResources).toHaveBeenCalledExactlyOnceWith('template-1', ['R003']);
    expect(screen.getByText('R003')).toBeVisible();
    expect(screen.getByRole('radio', { name: '兄弟テンプレをまとめて改版' })).toBeChecked();
    expect(screen.getByRole('textbox', { name: 'テンプレ' })).toHaveValue('未保存の名前');
    expect(screen.getByText('未保存あり')).toBeVisible();
  });

  it('returns to marker placement when the callout is deleted in dimension mode', async () => {
    await renderPage(editPath);
    fireEvent.click(screen.getByRole('button', { name: '矢視', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: 'テスト用の矢視配置' }));
    fireEvent.click(screen.getByRole('button', { name: '寸法' }));
    fireEvent.click(screen.getByRole('button', { name: 'Y', exact: true }));
    expect(screen.getByRole('button', { name: '寸法' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(screen.getByTestId('inspection-drawing-place-callout-mode-row')).getByRole('button', { name: '矢視を削除' }));
    expect(screen.getByRole('button', { name: '丸数字', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '寸法' })).toBeDisabled();
  });

  it('loads sourceTemplateId as a new draft with an automatic name and a same-key save block', async () => {
    await renderPage(`${createPath}?sourceTemplateId=template-1`);

    expect(apiMocks.getTemplate).toHaveBeenCalledWith('template-1', 'test-client-key');
    expect(screen.getByText('既存テンプレートと重複')).toBeVisible();
    expect(screen.getByRole('combobox', { name: '品番' })).toHaveValue(template.fhincd);
    expect(screen.getByRole('textbox', { name: 'テンプレ' })).toHaveValue(`${visual.name} ${template.fhincd}`);
    expect(screen.getByRole('button', { name: 'R001 を外す' })).toBeEnabled();
    expect(pointList().getByRole('button', { name: /No\.1.*穴径/ })).toBeVisible();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    expect(apiMocks.createTemplate).not.toHaveBeenCalled();
  });

  it('adds an unnamed point, selects it and removes only that point', async () => {
    await renderPage(editPath);
    fireEvent.click(screen.getByRole('button', { name: 'テスト用の測定点配置' }));

    expect(pointList().getAllByRole('button')).toHaveLength(2);
    expect(pointList().getByRole('button', { name: /No\.2.*名称未選択/ })).toBeVisible();
    expect(screen.getByRole('combobox', { name: '名称' })).toHaveValue('');
    expect(screen.getByText('2番: 名称未入力')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '一点削除' }));
    expect(pointList().getAllByRole('button')).toHaveLength(1);
    expect(pointList().getByRole('button', { name: /No\.1.*穴径/ })).toBeVisible();
    expect(screen.queryByRole('combobox', { name: '名称' })).not.toBeInTheDocument();
    expect(apiMocks.reviseTemplate).not.toHaveBeenCalled();
  });

  it('updates a selected point field in the list and marks the form unsaved', async () => {
    await renderPage(editPath);
    fireEvent.change(screen.getByRole('textbox', { name: '基準値' }), { target: { value: '12' } });

    expect(screen.getByRole('textbox', { name: '基準値' })).toHaveValue('12');
    expect(pointList().getByRole('button')).toHaveTextContent('基準 12');
    expect(screen.getByText('未保存あり')).toBeVisible();
    expect(screen.getByRole('button', { name: '保存' })).toBeEnabled();
  });

  it('uses the configured dimension limits in test input and the guided trial', async () => {
    apiMocks.labelSettings.mockResolvedValue([{ label: '平面度', toleranceKind: 'dimension' }]);
    apiMocks.getTemplate.mockResolvedValue({
      ...template, items: [{ ...template.items[0], measurementPoint: '平面度', measurementLabel: '平面度' }]
    });
    await renderPage(editPath);

    fireEvent.click(screen.getByRole('button', { name: 'ガイド試行' }));
    fireEvent.change(screen.getByLabelText('測定値'), { target: { value: '9' } });
    fireEvent.blur(screen.getByLabelText('測定値'));
    expect(screen.getByTestId('inspection-drawing-input-status')).toHaveTextContent('NG');
    expect(screen.getByText('公差外のため次の測定点へは進みません。')).toBeVisible();
    fireEvent.change(screen.getByLabelText('測定値'), { target: { value: '10.1' } });
    fireEvent.blur(screen.getByLabelText('測定値'));
    expect(screen.getByTestId('inspection-drawing-input-status')).toHaveTextContent('OK');
    expect(screen.getByText('ガイド試行が終了しました（保存はされません）。')).toBeVisible();
  });

  it.each(['OK', 'NG'])('advances and skips a completed judgement point after choosing %s in the guided trial', async (judgement) => {
    const dimension = template.items[0];
    apiMocks.getTemplate.mockResolvedValue({
      ...template,
      items: [
        {
          ...dimension, id: 'judgement', measurementPoint: 'ネジ穴深さ', measurementLabel: 'ネジ穴深さ',
          valueKind: 'judgement', nominalValue: null, lowerLimit: null, upperLimit: null
        },
        { ...dimension, sortOrder: 1, displayMarker: '2' }
      ]
    });
    await renderPage(editPath);

    fireEvent.click(screen.getByRole('button', { name: 'ガイド試行' }));
    fireEvent.click(screen.getByRole('button', { name: judgement, exact: true }));

    const panel = screen.getByTestId('inspection-drawing-value-panel');
    expect(panel).toHaveTextContent('No.2');
    fireEvent.click(screen.getByRole('button', { name: '再開', exact: true }));
    expect(screen.getByTestId('inspection-drawing-value-panel')).toHaveTextContent('No.2');
  });

  it('restores the original drawing points when the next replacement fails to convert', async () => {
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = () => 'blob:replacement';
      static revokeObjectURL = vi.fn();
    });
    apiMocks.previewDrawing.mockRejectedValueOnce(new Error('conversion failed'));
    apiMocks.reviseTemplate.mockResolvedValue(template);
    await renderPage(editPath);
    fireEvent.change(screen.getByRole('textbox', { name: '基準値' }), { target: { value: '12' } });

    const upload = async (file: File) => {
      fireEvent.click(screen.getByRole('button', { name: '図面ソースを選択' }));
      await act(async () => {
        fireEvent.change(screen.getByLabelText(PART_MEASUREMENT_DRAWING_FILE_LABEL), { target: { files: [file] } });
      });
    };
    await upload(new File(['image'], 'replacement.png', { type: 'image/png' }));
    fireEvent.click(screen.getByRole('button', { name: 'テスト用の測定点配置' }));
    fireEvent.change(screen.getByRole('combobox', { name: '名称' }), { target: { value: '外径' } });

    await upload(new File(['pdf'], 'broken.pdf', { type: 'application/pdf' }));

    expect(screen.getByText(/前の図面に戻しました/)).toBeVisible();
    expect(pointList().getAllByRole('button')).toHaveLength(1);
    expect(pointList().getByRole('button', { name: /穴径/ })).toHaveTextContent('基準 12');
    await save();
    expect(apiMocks.reviseTemplate).toHaveBeenCalledExactlyOnceWith('template-1', expect.objectContaining({
      visualTemplateId: 'visual-1',
      items: [{ ...expectedItem, nominalValue: 12, lowerLimit: 11.9, upperLimit: 12.1 }]
    }), 'test-client-key', expect.any(AbortSignal));
  });

  it('confirms clearing all points and blocks saving the empty list', async () => {
    await renderPage(editPath);
    apiMocks.confirm.mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: '全削除' }));
    expect(pointList().getAllByRole('button')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '全削除' }));
    expect(apiMocks.confirm).toHaveBeenLastCalledWith('すべての測定点を削除します。続行しますか？');
    expect(screen.getByText('測定点がありません。図面上で点を置いてください。')).toBeVisible();
    expect(screen.getByText('測定点なし')).toBeVisible();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    await save();
    expect(apiMocks.reviseTemplate).not.toHaveBeenCalled();
  });

  it('creates a single-resource template with the automatic name and explicit numeric item payload', async () => {
    const created: PartMeasurementTemplateDto = {
      ...template, fhincd: 'PART-NEW', fkojun: '', name: `${visual.name} PART-NEW`
    };
    apiMocks.createTemplate.mockResolvedValue(created);
    apiMocks.getTemplate.mockResolvedValue(created);
    await fillNewDrawing();

    expect(apiMocks.getVisual).toHaveBeenCalledWith('visual-1', 'test-client-key');
    expect(apiMocks.activeExists).toHaveBeenCalledWith(
      { fhincd: 'PART-NEW', processGroup: 'cutting', resourceCd: 'R001', fkojun: '' },
      'test-client-key'
    );
    expect(screen.getByRole('button', { name: '保存' })).toBeEnabled();
    await save();

    expect(apiMocks.createTemplate).toHaveBeenCalledExactlyOnceWith({
      saveId: expect.any(String), templateScope: 'three_key',
      fhincd: 'PART-NEW',
      resourceCd: 'R001',
      processGroup: 'cutting',
      fkojun: '',
      name: `${visual.name} PART-NEW`,
      visualTemplateId: 'visual-1',
      selfInspectionMode: 'full',
      selfInspectionFixedCount: null,
      failIfActiveExists: true,
      items: [expectedItem]
    }, 'test-client-key', expect.any(AbortSignal));
    expect(apiMocks.reviseTemplate).not.toHaveBeenCalled();
    expect(apiMocks.createGroup).not.toHaveBeenCalled();
    expect(screen.getByText('PART-NEW')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'テンプレ' })).toHaveValue(created.name);
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
  });

  it('revises the existing template with changed name, inspection count and item bounds', async () => {
    const revised: PartMeasurementTemplateDto = {
      ...template, name: '改版後', version: 4, selfInspectionMode: 'fixed_count',
      selfInspectionFixedCount: 2, selfInspectionSampleSize: 2,
      items: [{ ...template.items[0]!, nominalValue: '12', lowerLimit: '11.9', upperLimit: '12.1' }]
    };
    apiMocks.reviseTemplate.mockResolvedValue(revised);
    await renderPage(editPath);
    fireEvent.change(screen.getByRole('textbox', { name: 'テンプレ' }), { target: { value: ' 改版後 ' } });
    fireEvent.change(screen.getByRole('combobox', { name: '検査数' }), { target: { value: 'fixed_count' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: '指定数' }), { target: { value: '2' } });
    fireEvent.change(screen.getByRole('textbox', { name: '基準値' }), { target: { value: '12' } });
    await save();

    expect(apiMocks.reviseTemplate).toHaveBeenCalledExactlyOnceWith('template-1', {
      name: '改版後',
      visualTemplateId: 'visual-1',
      selfInspectionMode: 'fixed_count',
      selfInspectionFixedCount: 2,
      detachFromSiblingGroup: false,
      saveId: expect.any(String),
      items: [{ ...expectedItem, nominalValue: 12, lowerLimit: 11.9, upperLimit: 12.1 }]
    }, 'test-client-key', expect.any(AbortSignal));
    expect(apiMocks.createTemplate).not.toHaveBeenCalled();
    expect(apiMocks.reviseGroup).not.toHaveBeenCalled();
    expect(screen.getByText('保存しました。履歴から旧版を確認できます。')).toBeVisible();
    expect(screen.getByText('v4 · 有効')).toBeVisible();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
  });

  it.each(['create', 'revise'] as const)('keeps points added or edited while %s is pending', async (operation) => {
    let finishSave!: (saved: PartMeasurementTemplateDto) => void;
    const pendingSave = new Promise<PartMeasurementTemplateDto>((resolve) => { finishSave = resolve; });
    (operation === 'create' ? apiMocks.createTemplate : apiMocks.reviseTemplate).mockReturnValue(pendingSave);
    if (operation === 'create') {
      await fillNewDrawing();
    } else {
      await renderPage(editPath);
      fireEvent.change(screen.getByRole('textbox', { name: 'テンプレ' }), { target: { value: '改版後' } });
    }
    await save();
    fireEvent.change(screen.getByRole('textbox', { name: '基準値' }), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'テスト用の測定点配置' }));
    const saved = {
      ...template, id: 'template-saved', version: 4,
      items: [{ ...template.items[0]!, id: 'saved-point' }]
    };
    apiMocks.getTemplate.mockResolvedValue(saved);
    await act(async () => { finishSave(saved); });

    expect(screen.getByText('v4 · 有効')).toBeVisible();
    expect(pointList().getAllByRole('button')).toHaveLength(2);
    expect(pointList().getByRole('button', { name: /No\.1.*穴径/ })).toHaveTextContent('基準 12');
    fireEvent.click(screen.getByRole('button', { name: '一点削除' }));
    expect(screen.getByText('未保存あり')).toBeVisible();
  });

  it('keeps edited points when the process change is saved', async () => {
    apiMocks.changeProcessGroup.mockResolvedValue({ ...template, processGroup: 'grinding' });
    await renderPage(editPath);
    fireEvent.change(screen.getByRole('textbox', { name: '基準値' }), { target: { value: '12' } });
    const process = screen.getByRole('combobox', { name: '工程' });
    await act(async () => {
      fireEvent.change(process, { target: { value: 'grinding' } });
    });

    expect(process).toHaveValue('grinding');
    expect(pointList().getByRole('button')).toHaveTextContent('基準 12');
    expect(screen.getByText('未保存あり')).toBeVisible();
    fireEvent.change(screen.getByRole('textbox', { name: '基準値' }), { target: { value: '10' } });
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
  });

  it('fetches the visual picker once per debounced query despite loading and result updates', async () => {
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: '図面ソースを選択' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(apiMocks.listVisuals).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByRole('textbox', { name: '検索' }), { target: { value: '71' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(apiMocks.listVisuals).toHaveBeenLastCalledWith({ q: '71', limit: expect.any(Number) }, 'test-client-key');
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(apiMocks.listVisuals).toHaveBeenCalledTimes(2);
  });

  it('blocks a new template with missing fhincd even when the drawing and item are ready', async () => {
    await fillNewDrawing();
    fireEvent.change(screen.getByRole('combobox', { name: '品番' }), { target: { value: '' } });

    expect(screen.getByText('品番未入力')).toBeVisible();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    await save();
    expect(apiMocks.createTemplate).not.toHaveBeenCalled();
    expect(apiMocks.createGroup).not.toHaveBeenCalled();
  });

  it('blocks fixed-count inspection until its required count is supplied', async () => {
    await renderPage(editPath);
    fireEvent.change(screen.getByRole('combobox', { name: '検査数' }), { target: { value: 'fixed_count' } });

    expect(screen.getByText('指定数では検査件数を入力してください')).toBeVisible();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    await save();
    expect(apiMocks.reviseTemplate).not.toHaveBeenCalled();
  });

  it.each([
    [{ response: { data: { message: '改版を保存できませんでした。' } } }, '改版を保存できませんでした。'],
    [new Error('offline'), '保存に失敗しました。']
  ])('shows save API error %j and keeps the edited form available', async (error, message) => {
    apiMocks.reviseTemplate.mockRejectedValue(error);
    await renderPage(editPath);
    fireEvent.change(screen.getByRole('textbox', { name: 'テンプレ' }), { target: { value: '未保存の名前' } });
    await save();

    expect(apiMocks.reviseTemplate).toHaveBeenCalledTimes(1);
    expect(screen.getByText(message)).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'テンプレ' })).toHaveValue('未保存の名前');
    expect(screen.getByRole('button', { name: '保存' })).toBeEnabled();
    expect(screen.getByText('未保存あり')).toBeVisible();
  });
});
