import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  getPartMeasurementVisualTemplateOcrStatus,
  listPartMeasurementDrawingOcrCandidates
} from '../../../api/client';

import { useInspectionDrawingEditor } from './useInspectionDrawingEditor';

import type { ReactNode } from 'react';

vi.mock('../../../api/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../api/client')>(),
  getResolvedClientKey: () => 'test-client-key',
  listInspectionDrawingMeasurementLabelSettings: vi.fn().mockResolvedValue([]),
  getPartMeasurementVisualTemplateOcrStatus: vi.fn(),
  listPartMeasurementDrawingOcrCandidates: vi.fn()
}));

vi.mock('../../../api/hooks', () => ({
  useKioskProductionScheduleResources: () => ({ data: undefined })
}));

async function setup() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useInspectionDrawingEditor({
    templateId: undefined,
    search: '',
    drawingDisplayWidth: 4096,
    onTemplateVersionChange: vi.fn()
  }), { wrapper });
  await waitFor(() => expect(result.current.pointEditor.measurementLabelSettings).toEqual([]));
  return result;
}

const dimension = (text: string, nominal: number, xRatio: number, kind: 'len' | 'hole') => ({
  text, nominal, xRatio, yRatio: 0.5, kind, upperTolerance: null, lowerTolerance: null, depth: null, tileId: 'r0c0'
});
const dimensionData = {
  image: { width: 1000, height: 1000 },
  dimensions: [dimension('30', 30, 0.5, 'len'), dimension('φ8', 8, 0.6, 'hole')]
};

async function setupWithDrawing(data: Partial<typeof dimensionData>) {
  vi.mocked(listPartMeasurementDrawingOcrCandidates).mockReset().mockResolvedValue({ status: 'completed', candidates: [] } as never);
  vi.mocked(getPartMeasurementVisualTemplateOcrStatus).mockReset().mockResolvedValue({
    visualTemplateId: 'visual-1',
    status: 'completed',
    dimensionMap: { status: 'completed', dimensionCount: 2, finishedAt: null, ...data }
  } as never);
  const result = await setup();
  act(() => { result.current.drawing.applyPickExistingVisual({ id: 'visual-1', name: '図面', drawingImageRelativePath: '/a.png' } as never); });
  await act(async () => {});
  return result;
}

describe('useInspectionDrawingEditor', () => {
  it('shows candidates from the dimension data without asking the server, and reorders them by name', async () => {
    const result = await setupWithDrawing(dimensionData);
    const values = () => result.current.pointEditor.selectedPointOcrState?.candidates.map((c) => c.valueText);

    act(() => result.current.pointEditor.addPoint?.(0.5, 0.5));
    expect(values()).toEqual(['30', '8']);

    act(() => result.current.pointEditor.handlePointChange(result.current.pointEditor.selectedPointId!, { name: '穴径' }));
    expect(values()).toEqual(['8', '30']);
    expect(listPartMeasurementDrawingOcrCandidates).not.toHaveBeenCalled();
  });

  it('asks the server when the response has no dimension data', async () => {
    const result = await setupWithDrawing({});

    await act(async () => result.current.pointEditor.addPoint?.(0.5, 0.5));

    expect(listPartMeasurementDrawingOcrCandidates).toHaveBeenCalled();
  });

  it('adds a numbered point at the requested position and selects it', async () => {
    const result = await setup();

    act(() => result.current.pointEditor.addPoint?.(0.2, 0.4));

    const { points, selectedPoint } = result.current.pointEditor;
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({ markerNo: 1, xRatio: 0.2, yRatio: 0.4 });
    expect(selectedPoint).toBe(points[0]);
  });

  it('swaps marker numbers without moving the points and restores them on undo', async () => {
    const result = await setup();
    act(() => result.current.pointEditor.addPoint?.(0.2, 0.4));
    act(() => result.current.pointEditor.addPoint?.(0.6, 0.8));
    const original = result.current.pointEditor.points;

    act(() => result.current.pointEditor.swapSelectedMarkerNo(1));

    expect(result.current.pointEditor.points).toEqual([
      { ...original[0], markerNo: 2 },
      { ...original[1], markerNo: 1 }
    ]);
    expect(result.current.pointEditor.markerSwapUndo).toMatchObject({ fromMarkerNo: 2, toMarkerNo: 1 });

    act(() => result.current.pointEditor.undoMarkerSwap());

    expect(result.current.pointEditor.points).toEqual(original);
    expect(result.current.pointEditor.selectedPointId).toBe(original[1]?.id);
    expect(result.current.pointEditor.markerSwapUndo).toBeNull();
  });

  it('deletes only the selected point and reuses its marker number', async () => {
    const result = await setup();
    act(() => result.current.pointEditor.addPoint?.(0.2, 0.4));
    act(() => result.current.pointEditor.addPoint?.(0.6, 0.8));
    const [first, second] = result.current.pointEditor.points;
    act(() => result.current.pointEditor.handleSelectPointFromList(first!.id));

    act(() => result.current.pointEditor.removeSelected());

    expect(result.current.pointEditor.points).toEqual([second]);
    expect(result.current.pointEditor.selectedPoint).toBeNull();
    act(() => result.current.pointEditor.addPoint?.(0.3, 0.7));
    expect(result.current.pointEditor.selectedPoint).toMatchObject({ markerNo: 1, xRatio: 0.3, yRatio: 0.7 });
  });
});
