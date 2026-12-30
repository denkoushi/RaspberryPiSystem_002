import { buildDefaultInspectionDrawingMeasurementLabelSettings } from '@raspi-system/shared-types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BrowserRouter, Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mobileLocalDataStore } from '../../features/mobile-placement/local-data/mobileLocalDataStore';
import { loadTabletDrawingImage, tabletDrawingStorageKey } from '../../features/part-measurement/inspection-drawing/tabletInspectionDrawingData';
import { TabletInspectionDrawingLibraryRoute } from '../../features/part-measurement/inspection-drawing/TabletInspectionDrawingLibrary';
import { tabletDrawingConflictMessage, tabletDrawingOutbox } from '../../features/part-measurement/inspection-drawing/tabletInspectionDrawingOutbox';
import { TABLET_INSPECTION_DRAWING_EDITOR_ROUTE, TABLET_INSPECTION_DRAWING_LIBRARY_PATH, tabletEditorPaths } from '../../features/part-measurement/inspection-drawing/tabletInspectionDrawingRoutes';

import TabletInspectionDrawingCreatePage from './TabletInspectionDrawingCreatePage';

import type { DrawingPlacementResponse } from '../../api/domains/part-measurement-placement';
import type { TabletInspectionDrawingCanvas } from '../../features/part-measurement/inspection-drawing/TabletInspectionDrawingCanvas';
import type { TabletDrawingDraft } from '../../features/part-measurement/inspection-drawing/useTabletInspectionDrawingDraft';
import type { PartMeasurementTemplateDto, PartMeasurementVisualTemplateDto } from '../../features/part-measurement/types';
import type { ComponentProps } from 'react';

const mocks = vi.hoisted(() => ({
  getTemplate: vi.fn(),
  listTemplates: vi.fn(),
  revise: vi.fn(),
  reviseGroup: vi.fn(),
  addResources: vi.fn(),
  getVisual: vi.fn(),
  getImage: vi.fn(),
  placement: vi.fn(),
  decisions: vi.fn(),
  create: vi.fn()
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
      objectStoreNames: { contains: (name: string) => tables.has(`${database}:${name}`) },
      close() {},
      get: async (name: string, key: string) => store(name).get(key),
      getAll: async (name: string) => [...table(name).values()],
      getAllKeys: async (name: string, range: { lower: string; upper: string }) =>
        [...table(name).keys()].filter((key) => key >= range.lower && key <= range.upper),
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
  listKioskInspectionDrawingTemplates: mocks.listTemplates,
  listInspectionDrawingFhincdCandidates: vi.fn().mockResolvedValue([]),
  listActivePartMeasurementTemplateResourceCds: vi.fn().mockResolvedValue(['R001']),
  createPartMeasurementTemplate: mocks.create,
  reviseKioskInspectionDrawingTemplate: mocks.revise,
  reviseKioskInspectionDrawingTemplateGroup: mocks.reviseGroup,
  addKioskInspectionDrawingTemplateResources: mocks.addResources,
  getPartMeasurementVisualTemplate: mocks.getVisual,
  listPartMeasurementVisualTemplates: vi.fn().mockResolvedValue([]),
  listInspectionDrawingMeasurementLabelSettings: vi.fn().mockResolvedValue(buildDefaultInspectionDrawingMeasurementLabelSettings()),
  getPartMeasurementVisualTemplateOcrStatus: vi.fn().mockResolvedValue({ status: 'failed' })
}));

vi.mock('../../api/hooks', () => ({
  useKioskProductionScheduleResources: () => ({ data: { resources: ['R001', 'R002'] } })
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

function renderPage(path = tabletEditorPaths.edit(template.id), library = false, browser = false) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Router = browser ? BrowserRouter : MemoryRouter;
  if (browser) window.history.replaceState(null, '', path);
  render(
    <QueryClientProvider client={queryClient}>
      <Router initialEntries={[path]}>
        <Routes>
          <Route path={TABLET_INSPECTION_DRAWING_EDITOR_ROUTE} element={<TabletInspectionDrawingCreatePage />} />
          <Route path={TABLET_INSPECTION_DRAWING_LIBRARY_PATH} element={library ? <>
            <TabletInspectionDrawingLibraryRoute />
            {browser && <Link to="/kiosk/viewer">棚の閲覧</Link>}
          </> : <p>タブレット一覧</p>} />
          <Route path="/kiosk/viewer" element={<p>棚の閲覧</p>} />
        </Routes>
      </Router>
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
    vi.stubGlobal('IDBKeyRange', { bound: (lower: string, upper: string) => ({ lower, upper }) });
    vi.stubGlobal('URL', Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => 'blob:drawing'), revokeObjectURL: vi.fn()
    }));
    vi.stubGlobal('confirm', vi.fn(() => true));
    mocks.getTemplate.mockResolvedValue(template);
    mocks.listTemplates.mockResolvedValue([]);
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

  it('ends the undo opportunity as soon as a number key is touched', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '図面に配置' }));
    fireEvent.click(button('一点削除'));
    expect(button('元に戻す')).toBeVisible();
    fireEvent.pointerDown(tenkey().getByRole('button', { name: 'C', exact: true }));
    fireEvent.pointerDown(tenkey().getByRole('button', { name: '7', exact: true }));
    expect(numberField('基準値')).toHaveValue('7');
    expect(screen.queryByRole('button', { name: '元に戻す' })).toBeNull();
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

  it.each(['pagehide', 'unmount'])('records a rejection when the page is left without another operation: %s', async (way) => {
    renderPage(tabletEditorPaths.create(visual.id, 'cutting'));
    fireEvent.click(button('閉じる'));
    fireEvent.click(await screen.findByRole('button', { name: 'AI案 1' }));
    fireEvent.click(button('却下'));
    expect(mocks.decisions).not.toHaveBeenCalled();
    if (way === 'pagehide') fireEvent(window, new Event('pagehide'));
    else cleanup();
    expect(mocks.decisions).toHaveBeenCalledExactlyOnceWith(
      visual.id, { rejectedIds: [proposal.id], processGroup: 'cutting' }, 'tablet-key'
    );
  });

  it.each(['pagehide', 'unmount'])('records a tracked rejection when the page is left: %s', async (way) => {
    mocks.placement.mockResolvedValue({
      status: 'ready', runId: 'run-a', proposals: [{ ...proposal, markerAtRatio: true }], unplaced: []
    });
    renderPage(tabletEditorPaths.create(visual.id, 'cutting'));
    fireEvent.click(button('閉じる'));
    await waitFor(() => expect(mocks.decisions).toHaveBeenCalledOnce());
    fireEvent.click(button('AI案 1'));
    await waitFor(() => expect(mocks.decisions).toHaveBeenCalledTimes(2));
    fireEvent.click(button('却下'));
    expect(mocks.decisions).toHaveBeenCalledTimes(2);
    if (way === 'pagehide') fireEvent(window, new Event('pagehide'));
    else cleanup();
    expect(mocks.decisions).toHaveBeenCalledTimes(3);
    expect(mocks.decisions).toHaveBeenLastCalledWith(visual.id, {
      runId: 'run-a', processGroup: 'cutting',
      events: [{ eventKey: expect.any(String), action: 'REJECTED', proposalId: proposal.id }]
    }, 'tablet-key');
  });

  it('logs only visible markers and commits deletion after the undo opportunity', async () => {
    mocks.placement.mockResolvedValue({
      status: 'ready', runId: 'run-a', proposals: [{ ...proposal, markerAtRatio: true }], unplaced: []
    });
    renderPage(tabletEditorPaths.create(visual.id, 'cutting'));
    fireEvent.click(button('閉じる'));
    await waitFor(() => expect(mocks.decisions).toHaveBeenCalledOnce());
    expect(mocks.decisions.mock.calls[0][1].events).toMatchObject([{ action: 'OPENED' }]);
    fireEvent.click(button('AI案 1'));
    await waitFor(() => expect(mocks.decisions).toHaveBeenCalledTimes(2));
    expect(mocks.decisions.mock.calls[1][1].events).toMatchObject([{ action: 'SHOWN', proposalId: proposal.id }]);
    fireEvent.click(button('却下'));
    fireEvent.click(button('元に戻す'));
    fireEvent.click(button('すべて承認'));
    fireEvent.click(button('一点削除'));
    fireEvent.click(button('元に戻す'));
    fireEvent.click(button('その他'));
    fireEvent.click(button('全削除'));
    expect(mocks.decisions).toHaveBeenCalledTimes(2);
    fireEvent.click(button('丸数字'));
    await waitFor(() => expect(mocks.decisions).toHaveBeenCalledTimes(3));
    expect(mocks.decisions.mock.calls[2][1].events).toMatchObject([{
      action: 'DISCARDED_BEFORE_SAVE', pointKey: expect.any(String), proposalId: proposal.id, xRatio: 0.25, yRatio: 0.5
    }]);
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
      saveId: expect.any(String), name: template.name, visualTemplateId: visual.id, selfInspectionMode: 'full',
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

  it('recovers a sent revision after local cleanup fails without publishing it twice on reopen', async () => {
    await editNominal();
    const remove = vi.spyOn(tabletDrawingOutbox, 'remove').mockRejectedValueOnce(new Error('storage unavailable'));
    fireEvent.click(button('保存'));
    await waitFor(() => expect(remove).toHaveBeenCalledOnce());
    expect((await tabletDrawingOutbox.list())[0]).toMatchObject({ status: 'sent' });
    expect(mocks.revise).toHaveBeenCalledOnce();
    cleanup();
    renderPage();
    expect(await screen.findByText('保存しました。履歴から旧版を確認できます。')).toBeVisible();
    expect(await tabletDrawingOutbox.list()).toHaveLength(0);
    expect(mocks.revise).toHaveBeenCalledOnce();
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

  it('confirms its own save when only the reply was lost, instead of reporting a conflict', async () => {
    mocks.revise.mockRejectedValueOnce(Object.assign(new Error('lost'), { isAxiosError: true, response: { status: 504 } }));
    await editNominal();
    fireEvent.click(button('保存'));
    await waitFor(async () => expect((await tabletDrawingOutbox.list())[0]).toMatchObject({ status: 'pending', attempted: true }));
    mocks.getTemplate.mockResolvedValue({ ...template, isActive: false });
    setOnline(false);
    setOnline(true);
    expect(await screen.findByText('保存しました。履歴から旧版を確認できます。')).toBeVisible();
    const [[, first], [, second]] = mocks.revise.mock.calls;
    expect(first.saveId).toEqual(expect.any(String));
    expect(second).toEqual(first);
  });

  it('replays the exact tracked revision from the offline draft without fetching new proposals', async () => {
    const placementOrigin = { pointKey: crypto.randomUUID(), proposalId: proposal.id };
    const tracked = { ...template, runId: 'run-saved', items: [{ ...template.items[0], placementOrigin }] };
    mocks.getTemplate.mockResolvedValue(tracked);
    mocks.revise.mockResolvedValue({ ...tracked, version: 4 });
    await editNominal();
    setOnline(false);
    fireEvent.click(button('保存'));
    await screen.findByText('未送信');
    const [record] = await tabletDrawingOutbox.list();
    expect(record.request.body).toMatchObject({
      placementFeedback: { runId: tracked.runId, processGroup: 'cutting', saveId: expect.any(String) },
      items: [{ placementOrigin, nominalValue: 42 }]
    });
    cleanup();
    renderPage();
    await screen.findByText('未送信');
    setOnline(true);
    await waitFor(() => expect(mocks.revise).toHaveBeenCalledExactlyOnceWith(template.id, record.request.body, 'tablet-key'));
    expect(mocks.placement).not.toHaveBeenCalled();
    expect(mocks.decisions).not.toHaveBeenCalled();
  });

  it('records the approval of a sibling drawing\'s proposal when a restored tracked draft is saved', async () => {
    await editNominal();
    await waitFor(() => expect(storedDraftCount()).toBe(1));
    cleanup();
    const stored = (await mobileLocalDataStore.readFeatureData<TabletDrawingDraft>(
      tabletDrawingStorageKey(`draft:template:${template.id}`)
    ))!;
    await mobileLocalDataStore.writeFeatureData(tabletDrawingStorageKey('draft:new:draft-run'), {
      ...stored, base: null, form: {
        ...stored.form, visualSource: 'pickExisting', selectedVisualTemplateId: visual.id, resourceCds: ['R001'], points: [],
        selectedPointId: null, tracking: { runId: 'run-a', visualTemplateId: visual.id, processGroup: 'cutting' }
      }
    });
    // Proposals borrowed from a sibling drawing arrive without a run of this drawing.
    mocks.placement.mockResolvedValue({ status: 'ready', sourceDrawingName: '図面', proposals: [proposal], unplaced: [] });
    mocks.create.mockResolvedValue({ ...template, id: 'template-2', version: 1 });
    renderPage(tabletEditorPaths.resume('draft-run'));
    fireEvent.click(button('閉じる'));
    fireEvent.click(await screen.findByRole('button', { name: 'AI案 1' }));
    fireEvent.click(pointStrip().getByRole('button', { name: '承認', exact: true }));
    await waitFor(() => expect(button('保存')).toBeEnabled());
    fireEvent.click(button('保存'));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledOnce());
    const [body] = mocks.create.mock.calls[0];
    expect(body.placementFeedback).toMatchObject({ runId: 'run-a' });
    expect(body.items[0].placementOrigin?.proposalId).toBeUndefined();
    await waitFor(() => expect(mocks.decisions).toHaveBeenCalledWith(
      visual.id, expect.objectContaining({ approvedIds: [proposal.id], processGroup: 'cutting' }), 'tablet-key'
    ));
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

  it('rebases a conflicting draft onto the active version and sends only on the next save', async () => {
    await editNominal();
    const latest = { ...template, id: 'template-2', version: 4 };
    mocks.getTemplate.mockImplementation(async (id: string) => id === latest.id ? latest : { ...template, isActive: false });
    mocks.listTemplates.mockResolvedValue([latest]);
    fireEvent.click(button('保存'));
    const rebase = await screen.findByRole('button', { name: '最新に載せ替え' });
    expect(button('保存')).toBeDisabled();
    fireEvent.click(rebase);
    await waitFor(() => expect(button('保存')).toBeEnabled());
    expect(numberField('基準値')).toHaveValue('42');
    expect(storedDraftCount()).toBe(1);
    expect(await tabletDrawingOutbox.list()).toEqual([]);
    expect(mocks.revise).not.toHaveBeenCalled();
    fireEvent.click(button('保存'));
    await waitFor(() => expect(mocks.revise).toHaveBeenCalledExactlyOnceWith(latest.id, expect.objectContaining({
      items: [expect.objectContaining({ nominalValue: 42 })]
    }), 'tablet-key'));
  });

  it('discards both the conflicting draft and its outbox record and reloads server content', async () => {
    await editNominal();
    mocks.revise.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409 } });
    fireEvent.click(button('保存'));
    const discard = await screen.findByRole('button', { name: '下書きを捨てる' });
    mocks.getTemplate.mockResolvedValue({
      ...template, items: [{ ...template.items[0]!, nominalValue: '11' }]
    });
    expect(await tabletDrawingOutbox.list()).toHaveLength(1);
    fireEvent.click(discard);
    await waitFor(() => expect(numberField('基準値')).toHaveValue('11'));
    expect(storedDraftCount()).toBe(0);
    expect(await tabletDrawingOutbox.list()).toEqual([]);
  });

  it('saves the edited draft against the group returned by resource addition', async () => {
    await editNominal();
    const group = {
      id: 'group-1', displayName: template.name, fhincd: template.fhincd, processGroup: template.processGroup,
      activeResourceCds: ['R001', 'R002'], updatedAt: '2026-12-09T00:00:00Z'
    };
    const updated = { ...template, siblingGroupId: group.id, siblingGroup: group };
    mocks.addResources.mockImplementation(async () => {
      mocks.getTemplate.mockResolvedValue(updated);
      return { group };
    });
    mocks.reviseGroup.mockResolvedValue({ templates: [{ ...updated, version: 4 }] });
    fireEvent.click(button('品番・工程・図面・資源を開く'));
    fireEvent.click(button('＋ 資源追加'));
    const option = await screen.findByRole('checkbox', { name: 'R002' });
    await waitFor(() => expect(option).toBeEnabled());
    fireEvent.click(option);
    fireEvent.click(button('追加'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '資源追加' })).toBeNull());
    fireEvent.click(within(screen.getByRole('dialog', { name: 'テンプレート' })).getByRole('button', { name: '閉じる' }));
    fireEvent.click(button('保存'));
    await waitFor(() => expect(mocks.reviseGroup).toHaveBeenCalledExactlyOnceWith(group.id, expect.objectContaining({
      items: [expect.objectContaining({ nominalValue: 42 })]
    }), 'tablet-key'));
    expect(screen.queryByRole('button', { name: '最新に載せ替え' })).toBeNull();
  });

  it('reloads the uncached template list once when connectivity returns', async () => {
    setOnline(false);
    mocks.listTemplates.mockResolvedValue([{ ...template, itemCount: 1, updatedAt: '2026-12-09' }]);
    renderPage(TABLET_INSPECTION_DRAWING_LIBRARY_PATH, true);
    expect(await screen.findByText('検査図面テンプレートの取得に失敗しました。')).toBeVisible();
    expect(mocks.listTemplates).not.toHaveBeenCalled();
    setOnline(true);
    expect(await screen.findByRole('link', { name: '編集' })).toBeVisible();
    setOnline(true);
    expect(mocks.listTemplates).toHaveBeenCalledOnce();
  });

  it('refreshes the stored template list when connectivity returns', async () => {
    const listed = { ...template, itemCount: 1, updatedAt: '2026-12-09' };
    mocks.listTemplates.mockResolvedValue([listed]);
    renderPage(TABLET_INSPECTION_DRAWING_LIBRARY_PATH, true);
    expect(await screen.findByText('PART-9000')).toBeVisible();
    cleanup();
    setOnline(false);
    renderPage(TABLET_INSPECTION_DRAWING_LIBRARY_PATH, true);
    expect(await screen.findByText('PART-9000')).toBeVisible();
    mocks.listTemplates.mockResolvedValue([{ ...listed, fhincd: 'PART-9001' }]);
    setOnline(true);
    expect(await screen.findByText('PART-9001')).toBeVisible();
  });

  it('lists local drafts and queue states, refreshes on sync, and opens the same new draft', async () => {
    await editNominal();
    await waitFor(() => expect(storedDraftCount()).toBe(1));
    cleanup();
    const stored = (await mobileLocalDataStore.readFeatureData<TabletDrawingDraft>(
      tabletDrawingStorageKey(`draft:template:${template.id}`)
    ))!;
    await mobileLocalDataStore.writeFeatureData(tabletDrawingStorageKey('draft:new:draft-123'), {
      ...stored, base: null, form: { ...stored.form, selectedVisualLabel: '書きかけ図面', fhincd: '新規品番' }
    });
    const request = {
      kind: 'revise' as const, id: 'queued', message: '保存しました。',
      body: { name: '未送信図面', visualTemplateId: visual.id, items: [] }
    };
    const pending = {
      clientRecordId: tabletDrawingStorageKey('draft:template:queued'), clientKey: 'tablet-key',
      draftId: 'queue-1', base: null, request, status: 'pending' as const, scannedAt: '2026-12-09'
    };
    setOnline(false);
    await tabletDrawingOutbox.put(pending);
    await tabletDrawingOutbox.put({
      ...pending, clientRecordId: tabletDrawingStorageKey('draft:template:failed'), draftId: 'queue-2',
      request: { ...request, body: { ...request.body, name: '競合した図面' } },
      status: 'needs_check', reason: tabletDrawingConflictMessage
    });
    renderPage(TABLET_INSPECTION_DRAWING_LIBRARY_PATH, true);
    const band = within(await screen.findByRole('region', { name: '端末の下書きと送信状況' }));
    expect(band.getByRole('link', { name: '未送信図面 未送信' })).toHaveAttribute('href', tabletEditorPaths.edit('queued'));
    expect(band.getByRole('link', { name: `競合した図面 ${tabletDrawingConflictMessage}` })).toHaveAttribute('href', tabletEditorPaths.edit('failed'));
    expect(band.getByRole('link', { name: '図面 下書き' })).toHaveAttribute('href', tabletEditorPaths.edit(template.id));
    setOnline(true);
    expect(await band.findByRole('link', { name: /送信済み 保存しました。/ })).toBeVisible();
    const draftLink = band.getByRole('link', { name: '書きかけ図面 下書き' });
    expect(draftLink).toHaveAttribute('href', tabletEditorPaths.resume('draft-123'));
    fireEvent.click(draftLink);
    await waitFor(() => expect(button('品番・工程・図面・資源を開く')).toHaveTextContent('新規品番'));
  });

  it('allows rotation on the library and editor until navigation leaves inspection drawings', async () => {
    const setRotationAllowed = vi.fn();
    vi.stubGlobal('HaizenNative', { setRotationAllowed });
    mocks.listTemplates.mockResolvedValue([{ ...template, itemCount: 1, updatedAt: '2026-12-09' }]);
    renderPage(TABLET_INSPECTION_DRAWING_LIBRARY_PATH, true, true);
    expect(setRotationAllowed).toHaveBeenLastCalledWith(true);
    fireEvent.click(await screen.findByRole('link', { name: '編集' }));
    await screen.findByRole('main', { name: '検査図面テンプレート' });
    fireEvent.click(screen.getByRole('link', { name: '一覧へ戻る' }));
    await screen.findByRole('region', { name: '検査図面' });
    expect(setRotationAllowed).not.toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole('link', { name: '棚の閲覧' }));
    expect(setRotationAllowed).toHaveBeenLastCalledWith(false);
  });

  it('assigns the lightweight viewer URL from the library back button', () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    renderPage(TABLET_INSPECTION_DRAWING_LIBRARY_PATH, true);
    fireEvent.click(button('閲覧へ戻る'));
    expect(assign).toHaveBeenCalledExactlyOnceWith('/kiosk/viewer');
  });

  it('reads the full-width drawing from device storage on the second open', async () => {
    const image = await loadTabletDrawingImage(visual.drawingImageRelativePath, 4096);
    expect(await loadTabletDrawingImage(visual.drawingImageRelativePath, 4096)).toBe(image);
    expect(mocks.getImage).toHaveBeenCalledExactlyOnceWith('/drawing.png?w=4096', { responseType: 'blob' });
  });
});
