import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../../../api/http';
// eslint-disable-next-line import/no-restricted-paths -- Test the tile through its actual viewer host.
import { KioskViewerPage } from '../../../pages/kiosk/KioskViewerPage';
import { mobileLocalDataStore } from '../../mobile-placement/local-data/mobileLocalDataStore';
import TabletInspectionDrawingLibrary from '../../part-measurement/inspection-drawing/TabletInspectionDrawingLibrary';

import type { KioskInspectionDrawingTemplateSummaryDto } from '../../part-measurement/types';

const date = '2026-12-09T00:00:00.000Z';
const visual = {
  id: 'visual-1',
  name: 'ブラケット',
  drawingImageRelativePath: '/api/storage/drawing.png',
  isActive: true,
  createdAt: date,
  updatedAt: date
};
const template: KioskInspectionDrawingTemplateSummaryDto = {
  id: 'template-1',
  fhincd: 'HMD100',
  resourceCd: '500',
  processGroup: 'cutting',
  name: 'ブラケット',
  version: 1,
  isActive: true,
  selfInspectionMode: 'full',
  selfInspectionFixedCount: null,
  selfInspectionSampleSize: null,
  visualTemplateId: visual.id,
  visualTemplate: visual,
  siblingGroupId: null,
  siblingGroup: null,
  itemCount: 8,
  updatedAt: date
};

function renderScreen(viewer = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      {viewer ? <KioskViewerPage /> : <TabletInspectionDrawingLibrary onBack={() => {}} />}
    </QueryClientProvider>
  );
}

function setLandscape(landscape: boolean) {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: query === '(orientation: landscape)' && landscape
  })));
}

describe('TabletInspectionDrawingLibrary', () => {
  it('saves the library as the start page of this terminal', async () => {
    renderScreen();
    fireEvent.click(screen.getByRole('button', { name: 'この画面を開始ページにする' }));
    expect(await screen.findByText('起動時に「検査図面」を開きます')).toBeInTheDocument();
    expect(localStorage.getItem('viewer-start-page')).toBe('inspectionDrawing');
    localStorage.removeItem('viewer-start-page');
  });

  beforeEach(() => {
    setLandscape(false);
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      switch (url) {
        case '/part-measurement/inspection-drawing/templates':
          return { data: { templates: config?.params?.fhincd || config?.params?.visualName ? [] : [template] } };
        case '/part-measurement/visual-templates':
          return { data: { visualTemplates: config?.params?.q ? [] : [visual] } };
        case '/kiosk/production-schedule/resources':
          return { data: { resources: ['500'] } };
        case '/kiosk/mobile-local-data/viewer':
          return { data: { shelves: { shelves: [] }, placements: { rows: [] }, verifyRecords: { records: [] } } };
        case '/mobile-placement/stocktake/targets':
          return { data: { targets: [], completed: 0, enabled: false } };
        default:
          throw new Error(`Unexpected request: ${url}`);
      }
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('切り替えボタンで縦向きの一覧を切り替える', async () => {
    renderScreen();
    const templates = screen.getByRole('region', { name: 'テンプレート' });
    expect(await within(templates).findByText('HMD100')).toBeVisible();
    expect(screen.queryByRole('region', { name: '図面ライブラリ' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '図面ライブラリ' }));
    const drawings = screen.getByRole('region', { name: '図面ライブラリ' });
    expect(await within(drawings).findByText('ブラケット')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'テンプレート' })).not.toBeInTheDocument();
  });

  it('端末への保存が終わらなくても、届いた一覧と履歴を表示する', async () => {
    vi.spyOn(mobileLocalDataStore, 'writeFeatureData').mockReturnValue(new Promise(() => {}));
    renderScreen();
    expect(await screen.findByText('HMD100')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '履歴' }));
    expect(await screen.findByRole('dialog')).toBeVisible();
  });

  it('一覧に無い古い版も、履歴に出す', async () => {
    const get = vi.mocked(api.get).getMockImplementation()!;
    vi.mocked(api.get).mockImplementation(async (url, config) =>
      url === '/part-measurement/inspection-drawing/templates' && config?.params?.fhincd
        ? { data: { templates: [template, { ...template, id: 'old-1', version: 0, isActive: false }] } }
        : get(url, config));
    renderScreen();
    fireEvent.click(await screen.findByRole('button', { name: '履歴' }));
    expect(await within(await screen.findByRole('dialog')).findByText('v0 履歴')).toBeVisible();
  });

  it('前回の図面を先に出している間は名称を変えられない', async () => {
    setLandscape(true);
    vi.spyOn(mobileLocalDataStore, 'readFeatureData').mockImplementation(async (key) =>
      (key.includes('visual-list:') ? [visual] : undefined) as never);
    const get = vi.mocked(api.get).getMockImplementation()!;
    let respond = () => {};
    const waiting = new Promise<void>((resolve) => { respond = resolve; });
    vi.mocked(api.get).mockImplementation(async (url, config) => {
      if (url === '/part-measurement/visual-templates') await waiting;
      return get(url, config);
    });
    renderScreen();
    const rename = await screen.findByRole('button', { name: '名称' });
    expect(rename).toBeDisabled();
    respond();
    await waitFor(() => expect(rename).toBeEnabled());
  });

  it('横向きでは一覧が並び、既存の作成画面へリンクする', async () => {
    setLandscape(true);
    renderScreen();
    const drawings = screen.getByRole('region', { name: '図面ライブラリ' });
    const templates = screen.getByRole('region', { name: 'テンプレート' });
    expect(drawings.nextElementSibling).toBe(templates);
    expect(drawings).toBeVisible();
    expect(templates).toBeVisible();
    expect(screen.queryByRole('button', { name: '図面ライブラリ' })).not.toBeInTheDocument();
    expect(await within(drawings).findByRole('link', { name: '研削' })).toHaveAttribute('href',
      '/kiosk/viewer/inspection-drawing/editor?visualTemplateId=visual-1&processGroup=grinding');
    expect(await within(templates).findByRole('link', { name: '編集' })).toHaveAttribute('href',
      '/kiosk/viewer/inspection-drawing/editor/template-1');
    await waitFor(() => expect(within(drawings).getByRole('button', { name: '切削' })).toBeDisabled());
  });

  it('図面名で両方の一覧を絞り込む', async () => {
    setLandscape(true);
    renderScreen();
    await waitFor(() => expect(screen.getAllByText('ブラケット')).toHaveLength(2));
    fireEvent.change(screen.getByRole('textbox', { name: '図面名' }), { target: { value: ' 別の図面 ' } });
    expect(await screen.findByText('条件に合う図面はありません。')).toBeVisible();
    expect(await screen.findByText('条件に合う検査図面はありません。')).toBeVisible();
    expect(api.get).toHaveBeenCalledWith('/part-measurement/visual-templates', expect.objectContaining({
      params: expect.objectContaining({ q: '別の図面' })
    }));
    expect(api.get).toHaveBeenCalledWith('/part-measurement/inspection-drawing/templates', expect.objectContaining({
      params: expect.objectContaining({ visualName: '別の図面' })
    }));
  });

  it('閲覧画面のタイルから一覧を開き、戻るボタンで閲覧に戻る', async () => {
    renderScreen(true);
    fireEvent.click(screen.getByRole('button', { name: 'ほかの画面' }));
    const menu = await screen.findByRole('dialog', { name: 'ほかの画面' });
    fireEvent.click(within(menu).getByRole('button', { name: '検査図面' }));
    expect(await screen.findByRole('region', { name: '検査図面' })).toBeVisible();
    expect(screen.queryByRole('dialog', { name: 'ほかの画面' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '閲覧へ戻る' }));
    expect(screen.queryByRole('region', { name: '検査図面' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '配膳の場所' })).toHaveAttribute('aria-pressed', 'true');
  });
});
