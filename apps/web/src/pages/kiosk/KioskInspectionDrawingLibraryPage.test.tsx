import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { INSPECTION_DRAWING_LIBRARY_FILTERS_STORAGE_KEY } from '../../features/part-measurement/inspection-drawing/usePersistedInspectionDrawingLibraryFilters';
import { mockKioskSopFetch } from '../../test/mockKioskSopFetch';

import { KioskInspectionDrawingLibraryPage } from './KioskInspectionDrawingLibraryPage';

import type { KioskInspectionDrawingTemplateSummaryDto } from '../../features/part-measurement/types';

const apiMocks = vi.hoisted(() => ({
  listTemplates: vi.fn(),
  listVisuals: vi.fn(),
  retireTemplate: vi.fn(),
  confirm: vi.fn()
}));

vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/client')>('../../api/client');
  return {
    ...actual,
    getResolvedClientKey: vi.fn(() => undefined),
    listKioskInspectionDrawingTemplates: apiMocks.listTemplates,
    listPartMeasurementVisualTemplates: apiMocks.listVisuals,
    retirePartMeasurementTemplate: apiMocks.retireTemplate,
    updatePartMeasurementVisualTemplateName: vi.fn()
  };
});

vi.mock('../../api/hooks', async () => {
  const actual = await vi.importActual<typeof import('../../api/hooks')>('../../api/hooks');
  return {
    ...actual,
    useKioskProductionScheduleResources: () => ({
      data: { resources: ['R001'], resourceNameMap: {} }
    })
  };
});

const template: KioskInspectionDrawingTemplateSummaryDto = {
  id: 'template-1',
  fhincd: 'PART-9000',
  resourceCd: 'R001',
  processGroup: 'cutting',
  name: '図面71-A61 テンプレート',
  version: 1,
  isActive: true,
  selfInspectionMode: 'full',
  selfInspectionFixedCount: null,
  selfInspectionSampleSize: null,
  visualTemplateId: 'visual-1',
  visualTemplate: {
    id: 'visual-1',
    name: '図面71-A61',
    drawingImageRelativePath: '/api/storage/part-measurement-drawings/visual-1.png',
    isActive: true,
    createdAt: '2026-07-10T00:00:00.000Z',
    updatedAt: '2026-07-10T00:00:00.000Z'
  },
  siblingGroupId: null,
  siblingGroup: null,
  itemCount: 1,
  updatedAt: '2026-07-10T00:00:00.000Z'
};

const inactiveTemplate: KioskInspectionDrawingTemplateSummaryDto = {
  ...template,
  id: 'template-inactive',
  fhincd: 'PART-RETIRED',
  resourceCd: 'R002',
  name: '無効化済みテンプレート',
  version: 2,
  isActive: false,
  visualTemplateId: 'visual-inactive',
  visualTemplate: {
    ...template.visualTemplate!,
    id: 'visual-inactive',
    name: '無効化済み図面'
  }
};

function renderPage() {
  return render(
    <MemoryRouter>
      <KioskInspectionDrawingLibraryPage />
    </MemoryRouter>
  );
}

mockKioskSopFetch();

describe('KioskInspectionDrawingLibraryPage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    apiMocks.listTemplates.mockResolvedValue([template]);
    apiMocks.listVisuals.mockResolvedValue([template.visualTemplate]);
    apiMocks.retireTemplate.mockResolvedValue({});
    apiMocks.confirm.mockReturnValue(true);
    vi.stubGlobal('confirm', apiMocks.confirm);
  });

  it('removes only the two title-bar navigation buttons', async () => {
    renderPage();
    await screen.findAllByText('図面71-A61');

    expect(screen.queryByRole('button', { name: '部品測定へ' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '新規' })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: '図面名数字テンキー' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'この画面の操作手順を開く' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '雛形' })).toBeInTheDocument();
  });

  it('opens the library sheet in the same page', async () => {
    renderPage();
    await screen.findAllByText('図面71-A61');

    fireEvent.click(screen.getByRole('button', { name: 'この画面の操作手順を開く' }));

    const frame = await screen.findByTitle('検査図面 操作取説 — 一覧・検索');
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    expect(frame.getAttribute('srcdoc')).toContain('.sheet[data-sheet="library-entry-search"]');
  });

  it.each([null, 'sibling-1'])('groups history by trimmed process order for sibling %s', async (siblingGroupId) => {
    apiMocks.listTemplates.mockResolvedValue([
      { ...template, fkojun: '10', siblingGroupId },
      { ...template, id: 'template-2', fkojun: '20', siblingGroupId },
      { ...template, id: 'old-10', fkojun: ' 10 ', siblingGroupId, isActive: false }
    ]);
    renderPage();

    const historyButtons = await screen.findAllByRole('button', { name: '履歴' });
    expect(historyButtons).toHaveLength(2);
    fireEvent.click(historyButtons[0]!);
    const history = within(screen.getByRole('dialog'));
    expect(history.getAllByRole('button', { name: '編集' })).toHaveLength(1);
    expect(history.getByRole('button', { name: '表示' })).toBeVisible();
  });

  it.each([null, 'group'])('shows history across sibling changes without unrelated resources (%s)', async (siblingGroupId) => {
    const current = { ...template, siblingGroupId, version: 3 };
    const previous = { ...template, siblingGroupId: siblingGroupId ? null : 'group', id: 'old', version: 2, isActive: false };
    const unrelated = { ...previous, id: 'other', siblingGroupId: 'another-group', resourceCd: 'R002', version: 1 };
    apiMocks.listTemplates.mockImplementation(({ includeInactive }: { includeInactive?: boolean }) =>
      Promise.resolve(includeInactive ? [current, previous, unrelated] : [current])
    );
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '履歴' }));
    const history = within(screen.getByRole('dialog'));
    expect(await history.findByText('v2 履歴')).toBeVisible();
    expect(history.getAllByRole('button', { name: '表示' })).toHaveLength(1);
  });

  it('shows the versions of every resource of a grouped drawing, including those before grouping', async () => {
    const current = { ...template, siblingGroupId: 'group', version: 3 };
    const mate = { ...current, id: 'mate', resourceCd: 'R002', version: 2 };
    const mateBefore = { ...mate, id: 'mate-before', siblingGroupId: null, version: 1, isActive: false };
    apiMocks.listTemplates.mockImplementation(({ includeInactive }: { includeInactive?: boolean }) =>
      Promise.resolve(includeInactive ? [current, mate, mateBefore] : [current, mate])
    );
    renderPage();
    fireEvent.click((await screen.findAllByRole('button', { name: '履歴' }))[0]!);
    const history = within(screen.getByRole('dialog'));
    expect(await history.findByText('v1 履歴 R002')).toBeVisible();
    expect(history.getByText('v2 有効 R002')).toBeVisible();
  });

  it('keeps the later versions of a detached resource out of the history of the group it left', async () => {
    const current = { ...template, siblingGroupId: 'group', version: 3 };
    const detachedBefore = { ...current, id: 'left-before', resourceCd: 'R002', version: 4, isActive: false };
    const detachedNow = { ...detachedBefore, id: 'left-now', siblingGroupId: null, version: 5, isActive: true };
    apiMocks.listTemplates.mockImplementation(({ includeInactive }: { includeInactive?: boolean }) =>
      Promise.resolve(includeInactive ? [current, detachedBefore, detachedNow] : [current, detachedNow])
    );
    renderPage();
    const buttons = await screen.findAllByRole('button', { name: '履歴' });
    fireEvent.click(buttons.find((button) => button.closest('tr')?.textContent?.includes('R001'))!);
    const history = within(screen.getByRole('dialog'));
    expect(await history.findByText('v4 履歴 R002')).toBeVisible();
    expect(history.queryByText('v5 有効 R002')).toBeNull();
  });

  it('shows only its own versions for a group whose every resource has left', async () => {
    const before = { ...template, id: 'left-before', siblingGroupId: 'group', version: 4, isActive: false };
    const now = { ...template, id: 'left-now', siblingGroupId: null, version: 5 };
    apiMocks.listTemplates.mockImplementation(({ includeInactive }: { includeInactive?: boolean }) =>
      Promise.resolve(includeInactive ? [now, before] : [now])
    );
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '無効ON' }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: '履歴' })).toHaveLength(2));
    fireEvent.click(screen.getAllByRole('button', { name: '履歴' })[1]!);
    const history = within(screen.getByRole('dialog'));
    expect(await history.findByText('v4 履歴')).toBeVisible();
    expect(history.queryByText('v5 有効')).toBeNull();
  });

  it('shows every version of the lineage in the history dialog even when the list loads only active ones', async () => {
    const oldVersion = { ...template, id: 'old-1', version: 0, isActive: false };
    apiMocks.listTemplates.mockImplementation(({ includeInactive }: { includeInactive?: boolean }) =>
      Promise.resolve(includeInactive ? [template, oldVersion] : [template])
    );
    renderPage();

    fireEvent.click((await screen.findAllByRole('button', { name: '履歴' }))[0]!);
    const history = within(screen.getByRole('dialog'));
    expect(history.getAllByRole('button', { name: '編集' })).toHaveLength(1);
    expect(await history.findByRole('button', { name: '表示' })).toBeVisible();
  });

  it('prefers the versions read on opening the history over the older list', async () => {
    const revised = { ...template, id: 'new-1', version: template.version + 1 };
    apiMocks.listTemplates.mockImplementation(({ includeInactive }: { includeInactive?: boolean }) =>
      Promise.resolve(includeInactive ? [revised, { ...template, isActive: false }] : [template])
    );
    renderPage();

    fireEvent.click((await screen.findAllByRole('button', { name: '履歴' }))[0]!);
    const history = within(screen.getByRole('dialog'));
    expect(await history.findByRole('button', { name: '表示' })).toBeVisible();
    expect(history.getAllByRole('button', { name: '編集' })).toHaveLength(1);
    expect(history.getByText(`v${revised.version} 有効`)).toBeVisible();
  });

  it('keeps the listed version and says so when the history cannot be read', async () => {
    apiMocks.listTemplates.mockImplementation(({ includeInactive }: { includeInactive?: boolean }) =>
      includeInactive ? Promise.reject(new Error('offline')) : Promise.resolve([template])
    );
    renderPage();

    fireEvent.click((await screen.findAllByRole('button', { name: '履歴' }))[0]!);
    expect(await screen.findByText('履歴の取得に失敗しました。')).toBeInTheDocument();
    expect(within(screen.getByRole('dialog')).getAllByRole('button', { name: '編集' })).toHaveLength(1);

    apiMocks.listTemplates.mockResolvedValue([template]);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    fireEvent.click(screen.getAllByRole('button', { name: '履歴' })[0]!);
    await waitFor(() => expect(screen.queryByText('履歴の取得に失敗しました。')).not.toBeInTheDocument());
  });

  it('keeps the retire action visible and uses 無効ON/OFF to show or hide inactive templates', async () => {
    apiMocks.listTemplates.mockImplementation(({ includeInactive }: { includeInactive?: boolean }) =>
      Promise.resolve(includeInactive ? [template, inactiveTemplate] : [template])
    );
    renderPage();
    await screen.findAllByText('図面71-A61');

    expect(screen.getByRole('button', { name: '無効', exact: true })).toBeEnabled();
    expect(screen.queryByText('PART-RETIRED')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '無効ON' }));
    await screen.findByText('PART-RETIRED');
    expect(screen.getAllByRole('button', { name: '無効', exact: true })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: '無効', exact: true }).filter((button) => button.hasAttribute('disabled'))).toHaveLength(1);
    expect(apiMocks.listTemplates).toHaveBeenLastCalledWith(
      expect.objectContaining({ includeInactive: true })
    );

    fireEvent.click(screen.getByRole('button', { name: '無効OFF' }));
    await waitFor(() => expect(screen.queryByText('PART-RETIRED')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '無効', exact: true })).toBeEnabled();
    expect(apiMocks.listTemplates).toHaveBeenLastCalledWith(
      expect.objectContaining({ includeInactive: false })
    );

    fireEvent.click(screen.getByRole('checkbox', { name: '履歴' }));
    await waitFor(() =>
      expect(apiMocks.listTemplates).toHaveBeenLastCalledWith(
        expect.objectContaining({ includeInactive: true })
      )
    );
    expect(screen.queryByText('PART-RETIRED')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '無効', exact: true })).toBeEnabled();
  });

  it('keeps confirmation and hides a newly retired template while inactive items are off', async () => {
    let isRetired = false;
    apiMocks.listTemplates.mockImplementation(({ includeInactive }: { includeInactive?: boolean }) =>
      Promise.resolve(isRetired ? (includeInactive ? [{ ...template, isActive: false }] : []) : [template])
    );
    apiMocks.retireTemplate.mockImplementation(() => {
      isRetired = true;
      return Promise.resolve({});
    });
    renderPage();
    await screen.findAllByText('図面71-A61');

    const retireButton = screen.getByRole('button', { name: '無効', exact: true });

    apiMocks.confirm.mockReturnValueOnce(false);
    fireEvent.click(retireButton);
    expect(apiMocks.retireTemplate).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '無効ON' })).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(retireButton);
    await waitFor(() => expect(apiMocks.retireTemplate).toHaveBeenCalledWith('template-1'));
    await waitFor(() => expect(screen.queryByText('PART-9000')).not.toBeInTheDocument());
    expect(screen.getByText(/テンプレートを無効化しました/)).toBeInTheDocument();
  });

  it('locks the inactive visibility toggle and prevents duplicate retire requests while one is pending', async () => {
    let resolveRetire: (() => void) | undefined;
    apiMocks.retireTemplate.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveRetire = resolve;
        })
    );
    renderPage();
    await screen.findAllByText('図面71-A61');

    const retireButton = screen.getByRole('button', { name: '無効', exact: true });
    fireEvent.click(retireButton);
    fireEvent.click(retireButton);

    expect(apiMocks.retireTemplate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '無効ON' })).toBeDisabled();
    expect(retireButton).toBeDisabled();

    resolveRetire?.();
    await waitFor(() => expect(screen.getByRole('button', { name: '無効ON' })).not.toBeDisabled());
  });

  it('debounces one drawing-name digit query and sends it to both server lists', async () => {
    renderPage();
    await screen.findAllByText('図面71-A61');
    apiMocks.listTemplates.mockClear();
    apiMocks.listVisuals.mockClear();

    const keypad = screen.getByRole('group', { name: '図面名数字テンキー' });
    for (const digit of ['7', '1', '6', '1']) {
      fireEvent.click(within(keypad).getByRole('button', { name: digit, exact: true }));
    }

    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 450));
    });

    await waitFor(() =>
      expect(apiMocks.listTemplates).toHaveBeenCalledWith(
        expect.objectContaining({ digitQuery: '7161', fhincd: undefined })
      )
    );
    await waitFor(() =>
      expect(apiMocks.listVisuals).toHaveBeenCalledWith(
        expect.objectContaining({ digitQuery: '7161', limit: 41 }),
        undefined
      )
    );
  });

  it('restores the saved process, resource and digit query', async () => {
    window.localStorage.setItem(
      INSPECTION_DRAWING_LIBRARY_FILTERS_STORAGE_KEY,
      JSON.stringify({ schemaVersion: 1, processFilter: 'grinding', resourceCd: 'R001', digitQuery: '716', savedAt: Date.now() })
    );
    renderPage();
    await screen.findAllByText('図面71-A61');

    expect(screen.getByRole('combobox', { name: '工程' })).toHaveValue('grinding');
    expect(screen.getByRole('combobox', { name: '資源CD' })).toHaveValue('R001');
    expect(screen.getByLabelText('入力した数字')).toHaveTextContent('716');
  });
});
