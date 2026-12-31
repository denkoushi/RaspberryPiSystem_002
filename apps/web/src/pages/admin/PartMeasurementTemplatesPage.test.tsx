import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createPartMeasurementVisualTemplate,
  deleteUnusedPartMeasurementVisualTemplate,
  getInspectionDrawingMeasurementLabelSettings,
  listPartMeasurementTemplates,
  revisePartMeasurementTemplate,
  updateInspectionDrawingMeasurementLabelSettings
} from '../../api/client';
import { PART_MEASUREMENT_DRAWING_FILE_LABEL } from '../../features/part-measurement/partMeasurementDrawingFileInput';

import { PartMeasurementTemplatesPage } from './PartMeasurementTemplatesPage';

import type { PartMeasurementTemplateDto } from '../../features/part-measurement/types';

vi.mock('../../api/client', () => ({
  activatePartMeasurementTemplate: vi.fn(),
  createPartMeasurementTemplate: vi.fn(),
  createPartMeasurementVisualTemplate: vi.fn(),
  deleteUnusedPartMeasurementVisualTemplate: vi.fn().mockResolvedValue(undefined),
  getInspectionDrawingMeasurementLabelSettings: vi.fn(),
  listPartMeasurementTemplates: vi.fn(),
  listPartMeasurementVisualTemplates: vi.fn().mockResolvedValue([]),
  retirePartMeasurementTemplate: vi.fn(),
  revisePartMeasurementTemplate: vi.fn(),
  updateInspectionDrawingMeasurementLabelSettings: vi.fn()
}));

const snapshot = { revision: null, settings: [{ label: '幅', toleranceKind: 'dimension' as const }] };

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PartMeasurementTemplatesPage />
    </QueryClientProvider>
  );
}

describe('PartMeasurementTemplatesPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getInspectionDrawingMeasurementLabelSettings).mockResolvedValue(snapshot);
    vi.mocked(listPartMeasurementTemplates).mockResolvedValue([]);
  });

  afterEach(() => vi.restoreAllMocks());

  it('lets the scope selector shrink below the width of its longest option', () => {
    renderPage();
    expect(screen.getByRole('combobox', { name: /登録スコープ/ })).toHaveClass('min-w-0');
  });

  it('blocks label saves after the initial request fails', async () => {
    vi.mocked(getInspectionDrawingMeasurementLabelSettings).mockRejectedValueOnce(new Error('network'));
    renderPage();
    await screen.findByText('取得に失敗しました。');

    const save = screen.getByRole('button', { name: '保存', exact: true });
    expect(save).toBeDisabled();
    fireEvent.click(save);
    expect(updateInspectionDrawingMeasurementLabelSettings).not.toHaveBeenCalled();
  });

  it('disables every label editing control until the save settles', async () => {
    let finish!: (value: typeof snapshot) => void;
    vi.mocked(updateInspectionDrawingMeasurementLabelSettings).mockImplementationOnce(
      () => new Promise<typeof snapshot>((resolve) => { finish = resolve; })
    );
    renderPage();

    const label = await screen.findByPlaceholderText('名称');
    fireEvent.click(screen.getByRole('button', { name: '保存', exact: true }));
    const save = vi.mocked(updateInspectionDrawingMeasurementLabelSettings);
    await waitFor(() => expect(save.mock.calls[0]?.[0]).toEqual({
      expectedRevision: snapshot.revision,
      settings: snapshot.settings
    }));

    expect(label).toBeDisabled();
    expect(screen.getByRole('combobox', { name: '公差種別 幅' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '削除' })).toBeDisabled();
    expect(screen.getAllByRole('button', { name: '行を追加' })[0]).toBeDisabled();
    await act(async () => finish(snapshot));
    await waitFor(() => expect(label).toBeEnabled());
  });

  it('aborts the upload on cancel and skips revision even if the upload resolves', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(listPartMeasurementTemplates).mockResolvedValueOnce([{
      id: 'template', isActive: true, templateScope: 'three_key', fhincd: 'P1',
      resourceCd: 'R1', processGroup: 'cutting', name: '記録表', selfInspectionMode: 'full',
      visualTemplateId: null,
      items: [{
        id: 'item', sortOrder: 0, datumSurface: 'A', measurementPoint: '1', measurementLabel: '幅',
        displayMarker: '', unit: '', allowNegative: true, decimalPlaces: 3
      }]
    } as PartMeasurementTemplateDto]);

    type UploadResult = Awaited<ReturnType<typeof createPartMeasurementVisualTemplate>>;
    let finish!: (value: UploadResult) => void;
    const upload = vi.mocked(createPartMeasurementVisualTemplate).mockImplementationOnce(
      () => new Promise<UploadResult>((resolve) => { finish = resolve; })
    );
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: '編集', exact: true }));
    fireEvent.click(screen.getByRole('radio', { name: '新規アップロード' }));
    const file = new File(['drawing'], 'drawing.png', { type: 'image/png' });
    const input = screen.getByLabelText(PART_MEASUREMENT_DRAWING_FILE_LABEL);
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(within(input.closest('form')!).getByRole('button', { name: '保存', exact: true }));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));

    const signal = upload.mock.calls[0][3];
    expect(signal?.aborted).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '編集をキャンセル' }));
    expect(signal?.aborted).toBe(true);

    await act(async () => finish({ visualTemplate: { id: 'uploaded' }, cleanupToken: 'token' } as UploadResult));
    expect(deleteUnusedPartMeasurementVisualTemplate).toHaveBeenCalledWith('uploaded', 'token');
    expect(revisePartMeasurementTemplate).not.toHaveBeenCalled();
  });
});
