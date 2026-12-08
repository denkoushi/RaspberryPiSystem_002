import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

import { PART_MEASUREMENT_DRAWING_FILE_LABEL, PART_MEASUREMENT_DRAWING_FILE_REQUIRED_MESSAGE } from '../../features/part-measurement/partMeasurementDrawingFileInput';

import { KioskPartMeasurementTemplatePage } from './KioskPartMeasurementTemplatePage';

const { createTemplate, uploadDrawing } = vi.hoisted(() => ({
  createTemplate: vi.fn(), uploadDrawing: vi.fn()
}));
vi.mock('../../api/client', () => ({
  getResolvedClientKey: () => 'test-client',
  listPartMeasurementVisualTemplates: async () => [{ id: 'drawing-1', name: '既存図面A' }],
  createPartMeasurementTemplate: createTemplate,
  createPartMeasurementVisualTemplate: uploadDrawing
}));

beforeEach(() => {
  vi.resetAllMocks();
  render(<MemoryRouter initialEntries={[{ pathname: '/', state: {
    fhincd: 'PART-1', resourceCd: 'R1', processGroup: 'cutting'
  } }]}><KioskPartMeasurementTemplatePage /></MemoryRouter>);
  for (const label of ['基準面', '測定部位', '測定項目名']) {
    fireEvent.change(screen.getByPlaceholderText(label), { target: { value: label } });
  }
});

it('U110 requires a fresh file after switching away from upload mode', async () => {
  const uploadMode = screen.getByRole('radio', { name: '新規アップロード' });
  fireEvent.click(uploadMode);
  fireEvent.change(screen.getByLabelText(PART_MEASUREMENT_DRAWING_FILE_LABEL), {
    target: { files: [new File(['A'], 'a.png', { type: 'image/png' })] }
  });
  fireEvent.click(screen.getByRole('radio', { name: '図面なし' }));
  fireEvent.click(uploadMode);
  fireEvent.click(screen.getByRole('button', { name: '登録して有効化' }));

  await screen.findByText(PART_MEASUREMENT_DRAWING_FILE_REQUIRED_MESSAGE);
  expect(uploadDrawing).not.toHaveBeenCalled();
  expect(createTemplate).not.toHaveBeenCalled();
});

it('U111 prevents registration in pick mode until an existing drawing is selected', async () => {
  fireEvent.click(screen.getByRole('radio', { name: '既存から選択' }));
  const submit = screen.getByRole('button', { name: '登録して有効化' });
  expect(submit).toBeDisabled();
  fireEvent.click(submit);
  expect(createTemplate).not.toHaveBeenCalled();

  const drawing = await screen.findByRole('option', { name: '既存図面A' });
  fireEvent.change(drawing.closest('select')!, { target: { value: 'drawing-1' } });
  expect(submit).toBeEnabled();
});
