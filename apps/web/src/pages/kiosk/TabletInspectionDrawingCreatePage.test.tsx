import { buildDefaultInspectionDrawingMeasurementLabelSettings } from '@raspi-system/shared-types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadTabletDrawingImage } from '../../features/part-measurement/inspection-drawing/tabletInspectionDrawingData';
import { TABLET_INSPECTION_DRAWING_EDITOR_ROUTE, TABLET_INSPECTION_DRAWING_LIBRARY_PATH, tabletEditorPaths } from '../../features/part-measurement/inspection-drawing/tabletInspectionDrawingRoutes';

import TabletInspectionDrawingCreatePage from './TabletInspectionDrawingCreatePage';

import type { DrawingPlacementResponse } from '../../api/domains/part-measurement-placement';
import type { TabletInspectionDrawingCanvas } from '../../features/part-measurement/inspection-drawing/TabletInspectionDrawingCanvas';
import type { PartMeasurementTemplateDto, PartMeasurementVisualTemplateDto } from '../../features/part-measurement/types';
import type { ComponentProps } from 'react';

const mocks = vi.hoisted(() => ({
  getTemplate: vi.fn(),
  revise: vi.fn(),
  getVisual: vi.fn(),
  getImage: vi.fn(),
  placement: vi.fn(),
  decisions: vi.fn()
}));

const tables = vi.hoisted(() => new Map<string, Map<string, unknown>>());
vi.mock('idb', () => ({
  openDB: async (database: string) => {
    const table = (store: string) => {
      const name = `${database}:${store}`;
      if (!tables.has(name)) tables.set(name, new Map());
      return tables.get(name)!;
    };
    const store = (name: string) => ({
      get: async (key: string) => table(name).get(key),
      delete: async (key: string) => { table(name).delete(key); }
    });
    return {
      get: async (name: string, key: string) => store(name).get(key),
      getAll: async (name: string) => [...table(name).values()],
      put: async (name: string, value: { clientRecordId?: string }, key = value.clientRecordId!) => {
        table(name).set(key, value);
      },
      delete: async (name: string, key: string) => store(name).delete(key),
      transaction: (name: string) => ({ store: store(name), done: Promise.resolve() })
    };
  }
}));

vi.mock('../../api/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../api/client')>(),
  api: { get: mocks.getImage },
  getResolvedClientKey: () => 'tablet-key',
  getKioskInspectionDrawingTemplate: mocks.getTemplate,
  reviseKioskInspectionDrawingTemplate: mocks.revise,
  getPartMeasurementVisualTemplate: mocks.getVisual,
  listPartMeasurementVisualTemplates: vi.fn().mockResolvedValue([]),
  listInspectionDrawingMeasurementLabelSettings: vi.fn().mockResolvedValue(buildDefaultInspectionDrawingMeasurementLabelSettings()),
  getPartMeasurementVisualTemplateOcrStatus: vi.fn().mockResolvedValue({ status: 'failed' })
}));

vi.mock('../../api/hooks', () => ({
  useKioskProductionScheduleResources: () => ({ data: undefined })
}));

vi.mock('../../api/domains/part-measurement-placement', () => ({
  getInspectionDrawingPlacementProposals: mocks.placement,
  postInspectionDrawingPlacementDecisions: mocks.decisions
}));

vi.mock('../../features/part-measurement/inspection-drawing/TabletInspectionDrawingCanvas', () => ({
  TabletInspectionDrawingCanvas: ({ onAddPoint }: ComponentProps<typeof TabletInspectionDrawingCanvas>) => (
    <button type="button" onClick={() => onAddPoint?.(0.25, 0.5)}>図面に配置</button>
  )
}));

const visual: PartMeasurementVisualTemplateDto = {
  id: 'visual-1', name: '図面', drawingImageRelativePath: '/drawing.png',
  isActive: true, createdAt: '2026-12-09', updatedAt: '2026-12-09'
};

const template: PartMeasurementTemplateDto = {
  id: 'template-1', fhincd: 'PART-9000', fkojun: '10', processGroup: 'cutting', resourceCd: 'R001',
  name: '検査テンプレート', version: 3, isActive: true, templateScope: 'three_key', candidateFhinmei: null,
  selfInspectionMode: 'full', selfInspectionFixedCount: null, selfInspectionSampleSize: null,
  visualTemplateId: visual.id, visualTemplate: visual, siblingGroupId: null, siblingGroup: null,
  items: [{
    id: 'point-1', sortOrder: 0, datumSurface: '—', measurementPoint: '穴径', measurementLabel: '穴径',
    displayMarker: '1', unit: null, allowNegative: true, decimalPlaces: 3,
    markerXRatio: '0.25', markerYRatio: '0.5', nominalValue: '10', lowerLimit: '9.9', upperLimit: '10.1'
  }]
};

const proposal: DrawingPlacementResponse['proposals'][number] = {
  id: 'proposal-1', sortOrder: 0, measurementLabel: '穴径', measurementPoint: '穴径', nominalValue: 10,
  lowerLimit: 9.9, upperLimit: 10.1, depthMode: 'measured', valueKind: 'numeric', decimalPlaces: 3,
  markerXRatio: 0.25, markerYRatio: 0.5, anchorXRatio: null, anchorYRatio: null, dimensionText: null
};

function renderPage(path = tabletEditorPaths.edit(template.id)) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={TABLET_INSPECTION_DRAWING_EDITOR_ROUTE} element={<TabletInspectionDrawingCreatePage />} />
          <Route path={TABLET_INSPECTION_DRAWING_LIBRARY_PATH} element={<p>タブレット一覧</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const numberField = (name: string) => screen.getByRole('textbox', { name });
const pointStrip = () => within(screen.getByRole('group', { name: '測定点一覧' }));
const tenkey = () => within(screen.getByRole('group', { name: '数字キー' }));
const pressKeys = (...keys: string[]) => {
  for (const name of keys) fireEvent.click(tenkey().getByRole('button', { name, exact: true }));
};

const setOnline = (online: boolean) => act(() => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
  window.dispatchEvent(new Event(online ? 'online' : 'offline'));
});
const storedDraftCount = () => [...(tables.get('mobile-local-data-v1:metadata')?.keys() ?? [])]
  .filter((key) => key.includes('"draft:')).length;
const editNominal = async () => {
  renderPage();
  await waitFor(() => expect(numberField('基準値')).toHaveValue('10'));
  await waitFor(() => expect(tenkey().getByRole('button', { name: 'C', exact: true })).toBeEnabled());
  pressKeys('C', '4', '2');
  await waitFor(() => expect(button('保存')).toBeEnabled());
};

describe('TabletInspectionDrawingCreatePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tables.clear();
    vi.stubGlobal('indexedDB', {});
    vi.stubGlobal('URL', Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => 'blob:drawing'), revokeObjectURL: vi.fn()
    }));
    vi.stubGlobal('confirm', vi.fn(() => true));
    mocks.getTemplate.mockResolvedValue(template);
    mocks.getVisual.mockResolvedValue(visual);
    mocks.getImage.mockResolvedValue({ data: new Blob(['drawing'], { type: 'image/png' }) });
    mocks.revise.mockResolvedValue({ ...template, version: 4 });
    mocks.placement.mockResolvedValue({ status: 'ready', sourceDrawingName: '図面', proposals: [proposal], unplaced: [] });
    mocks.decisions.mockResolvedValue({ updated: 1 });
  });

  afterEach(async () => {
    await act(async () => cleanup());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('changes from stacked to side-by-side on rotation and preserves the edited value and field', async () => {
    const media = new EventTarget();
    let landscape = false;
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      get matches() { return landscape; },
      addEventListener: media.addEventListener.bind(media),
      removeEventListener: media.removeEventListener.bind(media)
    })));
    renderPage();
    expect(await screen.findByRole('button', { name: '図面に配置' })).toBeVisible();
    await waitFor(() => expect(numberField('基準値')).toHaveValue('10'));
    await waitFor(() => expect(tenkey().getByRole('button', { name: 'C', exact: true })).toBeEnabled());
    const editor = screen.getByRole('main', { name: '検査図面テンプレート' });
    expect(editor).toHaveClass('[grid-template-areas:"header"_"drawing"_"points"_"controls"]');
    pressKeys('C', '2', '次へ');
    act(() => {
      landscape = true;
      media.dispatchEvent(new Event('change'));
    });
    expect(editor).toHaveClass('[grid-template-areas:"header_header"_"drawing_points"_"drawing_controls"]');
    expect(numberField('基準値')).toHaveValue('2');
    pressKeys('C', '3');
    expect(numberField('上限公差')).toHaveValue('3');
    fireEvent.click(screen.getByRole('link', { name: '一覧へ戻る' }));
    expect(screen.getByText('タブレット一覧')).toBeVisible();
  });

  it('uses the mock key order and advances from nominal to both tolerances and the next point', async () => {
    mocks.getTemplate.mockResolvedValue({
      ...template,
      items: [...template.items, { ...template.items[0]!, id: 'point-2', sortOrder: 1, displayMarker: '2', nominalValue: '20', lowerLimit: '19', upperLimit: '21' }]
    });
    renderPage();
    await waitFor(() => expect(numberField('基準値')).toHaveValue('10'));
    await waitFor(() => expect(tenkey().getByRole('button', { name: 'C', exact: true })).toBeEnabled());
    expect(tenkey().getAllByRole('button').map((key) => key.textContent)).toEqual([
      '7', '8', '9', '⌫', '4', '5', '6', 'C', '1', '2', '3', '−', '0', '.', '±', '次へ'
    ]);
    expect(numberField('基準値')).toHaveAttribute('inputmode', 'none');
    pressKeys('C', '1', '2', '.', '3', '4', '⌫', '次へ', 'C', '.', '2', '次へ', 'C', '−', '.', '3');
    expect(numberField('基準値')).toHaveValue('12.3');
    expect(numberField('上限公差')).toHaveValue('0.2');
    expect(numberField('下限公差')).toHaveValue('-0.3');
    pressKeys('±');
    expect(numberField('下限公差')).toHaveValue('-0.2');
    pressKeys('次へ');
    expect(numberField('基準値')).toHaveValue('20');
    pressKeys('C', '5');
    expect(numberField('基準値')).toHaveValue('5');
  });

  it('undoes swapping numbers, deleting one point and deleting all points', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '図面に配置' }));
    expect(pointStrip().getAllByRole('button')).toHaveLength(2);
    fireEvent.click(button('入れ替える番号'));
    fireEvent.click(pointStrip().getByRole('button', { name: /^1\s*穴径/ }));
    expect(pointStrip().getByRole('button', { pressed: true })).toHaveTextContent(/^1/);
    fireEvent.click(button('元に戻す'));
    expect(pointStrip().getByRole('button', { pressed: true })).toHaveTextContent(/^2/);
    fireEvent.click(button('一点削除'));
    expect(pointStrip().getAllByRole('button')).toHaveLength(1);
    fireEvent.click(button('元に戻す'));
    expect(pointStrip().getAllByRole('button')).toHaveLength(2);
    fireEvent.click(button('その他'));
    fireEvent.click(button('全削除'));
    expect(pointStrip().queryAllByRole('button')).toHaveLength(0);
    fireEvent.click(button('元に戻す'));
    expect(pointStrip().getAllByRole('button')).toHaveLength(2);
  });

  it('undoes AI approval and rejection and records a rejection once the next operation starts', async () => {
    renderPage(tabletEditorPaths.create(visual.id, 'cutting'));
    fireEvent.click(button('閉じる'));
    fireEvent.click(await screen.findByRole('button', { name: 'AI案 1' }));
    fireEvent.click(pointStrip().getByRole('button', { name: '承認', exact: true }));
    expect(numberField('基準値')).toHaveValue('10');
    fireEvent.click(button('元に戻す'));
    expect(numberField('基準値')).toHaveValue('');
    fireEvent.click(button('却下'));
    expect(mocks.decisions).not.toHaveBeenCalled();
    fireEvent.click(button('元に戻す'));
    fireEvent.click(button('却下'));
    fireEvent.click(button('丸数字'));
    expect(screen.queryByRole('button', { name: '元に戻す' })).toBeNull();
    expect(mocks.decisions).toHaveBeenCalledExactlyOnceWith(
      visual.id, { rejectedIds: [proposal.id], processGroup: 'cutting' }, 'tablet-key'
    );
  });

  it('lets a placed AI suggestion be reviewed before it becomes a measurement point', async () => {
    mocks.placement.mockResolvedValue({
      status: 'ready', sourceDrawingName: '図面', proposals: [],
      unplaced: [{ ...proposal, reason: 'no-candidate' }]
    });
    renderPage(tabletEditorPaths.create(visual.id, 'cutting'));
    fireEvent.click(button('閉じる'));
    fireEvent.click(await screen.findByRole('button', { name: 'AI案 1' }));
    fireEvent.click(button('置く'));
    fireEvent.click(button('図面に配置'));
    expect(numberField('基準値')).toHaveValue('');
    fireEvent.click(button('すべて承認'));
    expect(numberField('基準値')).toHaveValue('10');
    fireEvent.click(button('元に戻す'));
    expect(button('承認')).toBeVisible();
  });

  it('calls the kiosk revision API with the edited nominal value and absolute bounds', async () => {
    renderPage();
    await waitFor(() => expect(numberField('基準値')).toHaveValue('10'));
    await waitFor(() => expect(tenkey().getByRole('button', { name: 'C', exact: true })).toBeEnabled());
    pressKeys('C', '1', '2');
    fireEvent.click(button('保存'));
    await waitFor(() => expect(mocks.revise).toHaveBeenCalledExactlyOnceWith(template.id, {
      name: template.name, visualTemplateId: visual.id, selfInspectionMode: 'full',
      selfInspectionFixedCount: null, detachFromSiblingGroup: false,
      items: [expect.objectContaining({ displayMarker: '1', nominalValue: 12, lowerLimit: 11.9, upperLimit: 12.1 })]
    }, 'tablet-key'));
  });

  it('writes the edited draft after typing and restores it on reopening', async () => {
    await editNominal();
    expect(storedDraftCount()).toBe(0);
    await waitFor(() => expect(storedDraftCount()).toBe(1));
    cleanup();
    renderPage();
    await waitFor(() => expect(numberField('基準値')).toHaveValue('42'));
    expect(mocks.revise).not.toHaveBeenCalled();
  });

  it('removes the submitted draft when the server confirms the save', async () => {
    await editNominal();
    await waitFor(() => expect(storedDraftCount()).toBe(1));
    fireEvent.click(button('保存'));
    expect(await screen.findByText('保存しました。履歴から旧版を確認できます。')).toBeVisible();
    expect(storedDraftCount()).toBe(0);
  });

  it('shows an offline submission and reports success after reconnecting', async () => {
    await editNominal();
    setOnline(false);
    fireEvent.click(button('保存'));
    expect(await screen.findByText('未送信')).toBeVisible();
    expect(mocks.revise).not.toHaveBeenCalled();
    setOnline(true);
    expect(await screen.findByText('保存しました。履歴から旧版を確認できます。')).toBeVisible();
    expect(mocks.revise).toHaveBeenCalledOnce();
  });

  it('retains the submitted record across reopening and retries it upon reconnection', async () => {
    await editNominal();
    setOnline(false);
    fireEvent.click(button('保存'));
    await screen.findByText('未送信');
    cleanup();
    renderPage();
    expect(await screen.findByText('未送信')).toBeVisible();
    expect(numberField('基準値')).toHaveValue('42');
    expect(mocks.revise).not.toHaveBeenCalled();
    setOnline(true);
    expect(await screen.findByText('保存しました。履歴から旧版を確認できます。')).toBeVisible();
    expect(mocks.revise).toHaveBeenCalledOnce();
  });

  it('preserves the draft and reports the server reason on a version conflict', async () => {
    mocks.revise.mockRejectedValueOnce({
      isAxiosError: true, response: { status: 409, data: { message: '他端末で改版されました。' } }
    });
    await editNominal();
    fireEvent.click(button('保存'));
    expect(await screen.findByText(/版がぶつかりました。.*他端末で改版されました。/)).toBeVisible();
    expect(storedDraftCount()).toBe(1);
    expect(numberField('基準値')).toHaveValue('42');
  });

  it('reads the full-width drawing from device storage on the second open', async () => {
    const image = await loadTabletDrawingImage(visual.drawingImageRelativePath, 4096);
    expect(await loadTabletDrawingImage(visual.drawingImageRelativePath, 4096)).toBe(image);
    expect(mocks.getImage).toHaveBeenCalledExactlyOnceWith('/drawing.png?w=4096', { responseType: 'blob' });
  });
});
