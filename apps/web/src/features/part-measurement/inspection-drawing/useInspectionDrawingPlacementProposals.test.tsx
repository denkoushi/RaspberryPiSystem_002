import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { listPartMeasurementDrawingOcrCandidates } from '../../../api/domains/part-measurement';
import {
  getInspectionDrawingPlacementProposals,
  postInspectionDrawingPlacementDecisions
} from '../../../api/domains/part-measurement-placement';


import { retryPlacementEvents } from './inspectionDrawingPlacementEvents';
import { drawingPointToTemplateItemInput } from './markerNumbering';
import { useInspectionDrawingPlacementProposals } from './useInspectionDrawingPlacementProposals';

import type { InspectionDrawingPoint } from './types';
import type { DrawingPlacementResponse } from '../../../api/domains/part-measurement-placement';
import type { ReactNode } from 'react';

vi.mock('../../../api/domains/part-measurement', () => ({ listPartMeasurementDrawingOcrCandidates: vi.fn() }));

vi.mock('../../../api/domains/part-measurement-placement', () => ({
  getInspectionDrawingPlacementProposals: vi.fn(),
  postInspectionDrawingPlacementDecisions: vi.fn()
}));

const first = {
  id: 'proposal-1', sortOrder: 0, measurementLabel: '内径', measurementPoint: '内径（裏面）',
  nominalValue: 56, lowerLimit: 55.98, upperLimit: 56.03, decimalPlaces: 3,
  depthMode: 'measured' as const, valueKind: 'numeric' as const, markerXRatio: 0.3, markerYRatio: 0.4,
  anchorXRatio: null, anchorYRatio: null, dimensionText: 'Φ56 h7'
};
const response: DrawingPlacementResponse = {
  status: 'ready', sourceDrawingName: '兄弟図面.png',
  proposals: [first, { ...first, id: 'proposal-2', sortOrder: 1, nominalValue: 20 }],
  unplaced: [{ ...first, id: 'unplaced-1', nominalValue: 30, reason: 'no-candidate' }]
};

function setup(enabled = true, tracked: Pick<Parameters<typeof useInspectionDrawingPlacementProposals>[0], 'savedRunId' | 'restoredSession' | 'onUndoableAction'> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onPlaceMode = vi.fn();
  const onSelectPoint = vi.fn();
  const saveApi = vi.fn().mockResolvedValue({});
  const wrapper = ({ children }: { children: ReactNode }) =>
    <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook(({ id, editable, processGroup }) => {
    const [points, setPoints] = useState<InspectionDrawingPoint[]>([]);
    const placement = useInspectionDrawingPlacementProposals({
      visualTemplateId: id, processGroup, enabled: editable, clientKey: 'kiosk-key',
      points, selectedPointId: null, onPointsChange: setPoints, onPlaceMode, onSelectPoint, ...tracked
    });
    const save = async () => {
      // Same save contract as the page: only points, then notify after success.
      const items = points.map((point, index) => drawingPointToTemplateItemInput(point, index));
      await saveApi({ items });
      placement.flushApprovals(points);
    };
    return { placement, points, setPoints, save };
  }, { wrapper, initialProps: { id: 'visual-1', editable: enabled, processGroup: 'cutting' as 'cutting' | 'grinding' } });
  return { ...hook, saveApi, onPlaceMode, onSelectPoint };
}

describe('useInspectionDrawingPlacementProposals', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listPartMeasurementDrawingOcrCandidates).mockResolvedValue({ status: 'completed', candidates: [] });
    vi.mocked(getInspectionDrawingPlacementProposals).mockResolvedValue(response);
    vi.mocked(postInspectionDrawingPlacementDecisions).mockResolvedValue({ updated: 1 });
  });

  it('records a zero-proposal session and retries the failed event with its original key', async () => {
    vi.mocked(getInspectionDrawingPlacementProposals).mockResolvedValue({
      ...response, runId: 'run-zero', proposals: [], unplaced: []
    });
    const post = vi.mocked(postInspectionDrawingPlacementDecisions);
    post.mockRejectedValueOnce(new Error('offline'));
    const { result } = setup();
    await waitFor(() => expect(post).toHaveBeenCalledOnce());
    const original = post.mock.calls[0];
    expect(original[1]).toEqual({
      runId: 'run-zero', processGroup: 'cutting', events: [{ eventKey: expect.any(String), action: 'OPENED' }]
    });
    expect(result.current.placement.tracking?.runId).toBe('run-zero');
    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post.mock.calls[1]).toEqual(original);
  });

  it('drops events the server refuses instead of sending them forever', async () => {
    vi.mocked(getInspectionDrawingPlacementProposals).mockResolvedValue({
      ...response, runId: 'run-refused', proposals: [], unplaced: []
    });
    const post = vi.mocked(postInspectionDrawingPlacementDecisions);
    post.mockRejectedValueOnce(Object.assign(new Error('refused'), { isAxiosError: true, response: { status: 400 } }));
    setup();
    await waitFor(() => expect(post).toHaveBeenCalledOnce());
    await act(async () => { await retryPlacementEvents('kiosk-key'); });
    await act(async () => { await retryPlacementEvents('kiosk-key'); });
    expect(post).toHaveBeenCalledOnce();
  });

  it.each([
    ['a restored draft with sibling proposals', { restoredSession: { runId: 'run-old', visualTemplateId: 'visual-1', processGroup: 'cutting' as const } }, undefined],
    ['a saved template with a newer run', { savedRunId: 'run-old' }, 'run-new']
  ])('never attributes proposals to another run: %s', async (_name, tracked, runId) => {
    vi.mocked(getInspectionDrawingPlacementProposals).mockResolvedValue({ ...response, runId });
    const { result } = setup(true, tracked);
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(2));
    expect(result.current.placement.tracking?.runId).toBe('run-old');
    act(() => result.current.placement.approve(first));
    expect(result.current.points[0].placementOrigin).toBeUndefined();
    act(() => result.current.placement.reject(result.current.placement.proposals[0]));
    await act(() => result.current.save());
    const bodies = vi.mocked(postInspectionDrawingPlacementDecisions).mock.calls.map(([, body]) => body);
    expect(bodies).toContainEqual({ processGroup: 'cutting', rejectedIds: ['proposal-2'] });
    expect(bodies).toContainEqual(expect.objectContaining({ approvedIds: [first.id] }));
    expect(JSON.stringify(bodies)).not.toMatch(/SHOWN|REJECTED/);
  });

  it('keeps identical proposals distinct during batch approval, edits and deletion', async () => {
    vi.mocked(getInspectionDrawingPlacementProposals).mockResolvedValue({
      ...response, runId: 'run-batch', proposals: [first, { ...first, id: 'twin' }], unplaced: []
    });
    const { result, saveApi } = setup();
    const post = vi.mocked(postInspectionDrawingPlacementDecisions);
    await waitFor(() => expect(post).toHaveBeenCalledOnce());
    expect(post.mock.calls[0][1]).toMatchObject({
      events: [{ action: 'OPENED' }, { action: 'SHOWN', proposalId: first.id }, { action: 'SHOWN', proposalId: 'twin' }]
    });
    act(() => result.current.placement.approveAll());
    const [one, two] = result.current.points;
    expect(one.placementOrigin?.pointKey).not.toBe(two.placementOrigin?.pointKey);
    act(() => result.current.setPoints([{ ...two, name: '外径', nominalRaw: '15', xRatio: 0.8 }]));
    act(() => result.current.placement.discard([{ ...one, xRatio: 0.99 }]));
    await act(() => result.current.save());
    expect(saveApi.mock.lastCall?.[0].items[0].placementOrigin).toEqual({ pointKey: two.placementOrigin?.pointKey, proposalId: 'twin' });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post.mock.calls[1][1]).toMatchObject({ events: [{
      action: 'DISCARDED_BEFORE_SAVE', proposalId: first.id, pointKey: one.placementOrigin?.pointKey,
      xRatio: first.markerXRatio, yRatio: first.markerYRatio
    }] });
  });

  it('never puts unapproved proposals in the save payload and only posts approvals after save success', async () => {
    const { result, saveApi } = setup();
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(2));
    await act(() => result.current.save());
    expect(saveApi).toHaveBeenLastCalledWith({ items: [] });
    expect(postInspectionDrawingPlacementDecisions).not.toHaveBeenCalled();

    act(() => result.current.placement.approve(first));
    expect(result.current.points).toHaveLength(1);
    expect(result.current.placement.proposals).toHaveLength(1);
    expect(postInspectionDrawingPlacementDecisions).not.toHaveBeenCalled();
    saveApi.mockRejectedValueOnce(new Error('save failed'));
    await act(async () => {
      await expect(result.current.save()).rejects.toThrow('save failed');
    });
    expect(postInspectionDrawingPlacementDecisions).not.toHaveBeenCalled();
    expect(saveApi.mock.lastCall?.[0].items).toHaveLength(1);

    let finishSave!: () => void;
    saveApi.mockReturnValueOnce(new Promise<void>((resolve) => { finishSave = resolve; }));
    let saving!: Promise<void>;
    act(() => { saving = result.current.save(); });
    expect(postInspectionDrawingPlacementDecisions).not.toHaveBeenCalled();
    await act(async () => { finishSave(); await saving; });
    expect(postInspectionDrawingPlacementDecisions).toHaveBeenCalledWith(
      'visual-1', { processGroup: 'cutting', approvedIds: [first.id], approvedPositions: [{ id: first.id, xRatio: 0.3, yRatio: 0.4 }] }, 'kiosk-key'
    );
    await act(() => result.current.save());
    expect(postInspectionDrawingPlacementDecisions).toHaveBeenCalledTimes(1);
  });

  it('approves all in order, selects the last point, and skips deleted approved points at save', async () => {
    const { result, onSelectPoint } = setup();
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(2));
    act(() => result.current.placement.approveAll());
    expect(result.current.points.map((point) => point.markerNo)).toEqual([1, 2]);
    expect(result.current.points.map((point) => point.nominalRaw)).toEqual(['56', '20']);
    expect(onSelectPoint).toHaveBeenLastCalledWith(result.current.points[1].id);
    act(() => result.current.setPoints((points) => points.slice(1)));
    await act(() => result.current.save());
    expect(postInspectionDrawingPlacementDecisions).toHaveBeenCalledWith(
      'visual-1', { processGroup: 'cutting', approvedIds: ['proposal-2'], approvedPositions: [{ id: 'proposal-2', xRatio: 0.3, yRatio: 0.4 }] }, 'kiosk-key'
    );
  });

  it.each([
    { lowerLimit: 56, upperLimit: null, lowerToleranceRaw: '0', upperToleranceRaw: '' },
    { lowerLimit: 55.98, upperLimit: null, lowerToleranceRaw: '-0.02', upperToleranceRaw: '' },
    { lowerLimit: null, upperLimit: 56.03, lowerToleranceRaw: '', upperToleranceRaw: '0.03' }
  ])('keeps the specified tolerance on approval ($lowerLimit, $upperLimit)', async ({
    lowerLimit, upperLimit, lowerToleranceRaw, upperToleranceRaw
  }) => {
    const proposal = { ...first, lowerLimit, upperLimit };
    vi.mocked(getInspectionDrawingPlacementProposals).mockResolvedValue({ ...response, proposals: [proposal] });
    const { result } = setup();
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(1));

    act(() => result.current.placement.approve(proposal));

    expect(result.current.points[0]).toMatchObject({ nominalRaw: '56', lowerToleranceRaw, upperToleranceRaw });
  });

  it('moves the anchor, takes the latest OCR values, and approves the saved position', async () => {
    let resolveOld!: (result: Awaited<ReturnType<typeof listPartMeasurementDrawingOcrCandidates>>) => void;
    vi.mocked(listPartMeasurementDrawingOcrCandidates).mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
    const candidate = {
      valueText: '80', rawText: 'Φ80', dimensionText: 'Φ80 ±0.1', source: 'dimensionMap' as const, suggestedLowerTolerance: '-0.1',
      suggestedUpperTolerance: '0.2', confidence: 1, score: 1, distanceRatio: 0,
      xRatio: 0.6, yRatio: 0.7, widthRatio: 0.1, heightRatio: 0.1,
      passKind: 'full' as const, preprocessKind: 'raw' as const, rotation: 0
    };
    const { result } = setup();
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(2));
    act(() => result.current.placement.moveProposal(first.id, { xRatio: 0.4, yRatio: 0.5 }));
    expect(result.current.placement.selectedProposalId).toBe(first.id);
    expect(listPartMeasurementDrawingOcrCandidates).toHaveBeenLastCalledWith('visual-1', expect.objectContaining({ xRatio: 0.4, yRatio: 0.5 }), 'kiosk-key');
    vi.mocked(listPartMeasurementDrawingOcrCandidates).mockResolvedValueOnce({ status: 'completed', candidates: [candidate] });
    await act(async () => {
      result.current.placement.moveProposal(first.id, { xRatio: 0.6, yRatio: 0.7 });
      result.current.placement.approve(first);
      result.current.placement.approveAll();
    });
    expect(result.current.points).toEqual([]);
    await act(async () => resolveOld({ status: 'completed', candidates: [{ ...candidate, valueText: '99' }] }));
    expect(result.current.placement.proposals[0]).toMatchObject({
      anchorXRatio: 0.6, anchorYRatio: 0.7, nominalValue: 80,
      dimensionText: 'Φ80 ±0.1', lowerLimit: 79.9, upperLimit: 80.2
    });
    act(() => result.current.placement.approve(first));
    expect(result.current.points[0]).toMatchObject({
      nominalRaw: '80', xRatio: 0.6, yRatio: 0.7, calloutTipXRatio: 0.6, calloutTipYRatio: 0.7
    });
    act(() => result.current.placement.approveAll());
    await act(() => result.current.save());
    expect(postInspectionDrawingPlacementDecisions).toHaveBeenCalledWith('visual-1', {
      processGroup: 'cutting', approvedIds: [first.id, 'proposal-2'],
      approvedPositions: [{ id: first.id, xRatio: 0.6, yRatio: 0.7 }, { id: 'proposal-2', xRatio: 0.3, yRatio: 0.4 }]
    }, 'kiosk-key');
  });

  it('keeps values without a candidate, uses the general tolerance without a stated one, and clears overrides for another drawing', async () => {
    const { result, rerender } = setup();
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(2));
    await act(async () => result.current.placement.moveProposal(first.id, { xRatio: 1.2, yRatio: -0.2 }));
    expect(result.current.placement.proposals[0]).toMatchObject({
      anchorXRatio: 1, anchorYRatio: 0, nominalValue: 56, lowerLimit: 55.98, upperLimit: 56.03
    });
    vi.mocked(listPartMeasurementDrawingOcrCandidates).mockResolvedValueOnce({ status: 'completed', candidates: [{
      valueText: '80', rawText: 'Φ80', confidence: 1, score: 1, distanceRatio: 0,
      xRatio: 0.6, yRatio: 0.7, widthRatio: 0.1, heightRatio: 0.1,
      passKind: 'full', preprocessKind: 'raw', rotation: 0
    }] });
    await act(async () => result.current.placement.moveProposal(first.id, { xRatio: 0.6, yRatio: 0.7 }));
    expect(result.current.placement.proposals[0]).toMatchObject({
      nominalValue: 80, dimensionText: 'Φ80', lowerLimit: 79.7, upperLimit: 80.3
    });
    rerender({ id: 'visual-2', editable: true, processGroup: 'cutting' });
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(2));
    expect(result.current.placement.proposals[0].anchorXRatio).toBeNull();
  });

  it('leaves limits empty when rereading a fit without numeric tolerances', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(2));
    vi.mocked(listPartMeasurementDrawingOcrCandidates).mockResolvedValueOnce({ status: 'completed', candidates: [{
      valueText: '50', rawText: '50', dimensionText: 'φ50 G6', confidence: 1, score: 1, distanceRatio: 0,
      xRatio: 0.6, yRatio: 0.7, widthRatio: 0.1, heightRatio: 0.1,
      passKind: 'full', preprocessKind: 'raw', rotation: 0, source: 'dimensionMap',
      suggestedLowerTolerance: null, suggestedUpperTolerance: null
    }] });
    await act(async () => result.current.placement.moveProposal(first.id, { xRatio: 0.6, yRatio: 0.7 }));
    expect(result.current.placement.proposals[0]).toMatchObject({
      nominalValue: 50, dimensionText: 'φ50 G6', lowerLimit: null, upperLimit: null
    });
  });

  it.each(['single', 'all'])('uses moved proposal positions for %s approval and sends final saved point positions', async (kind) => {
    const { result } = setup();
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(2));
    await act(async () => result.current.placement.moveProposal(first.id, { xRatio: 0.6, yRatio: 0.7 }));
    expect(result.current.placement.proposals[0]).toMatchObject({ markerXRatio: 0.6, markerYRatio: 0.7 });
    expect(result.current.placement.proposals[1]).toMatchObject({ markerXRatio: 0.3, markerYRatio: 0.4 });
    expect(first).toMatchObject({ markerXRatio: 0.3, markerYRatio: 0.4 });
    act(() => kind === 'single' ? result.current.placement.approve(first) : result.current.placement.approveAll());
    expect(result.current.points[0]).toMatchObject({ xRatio: 0.6, yRatio: 0.7 });
    act(() => result.current.setPoints((points) => points.map((point, index) =>
      index === 0 ? { ...point, xRatio: 0.8, yRatio: 0.9 } : point)));
    await act(() => result.current.save());
    expect(postInspectionDrawingPlacementDecisions).toHaveBeenCalledWith('visual-1', {
      processGroup: 'cutting', approvedIds: kind === 'single' ? [first.id] : [first.id, 'proposal-2'],
      approvedPositions: [
        { id: first.id, xRatio: 0.8, yRatio: 0.9 },
        ...(kind === 'all' ? [{ id: 'proposal-2', xRatio: 0.3, yRatio: 0.4 }] : [])
      ]
    }, 'kiosk-key');
  });

  it('resets moved positions when the drawing changes', async () => {
    const { result, rerender } = setup();
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(2));
    act(() => result.current.placement.moveProposal(first.id, { xRatio: 0.8, yRatio: 0.9 }));
    rerender({ id: 'visual-2', editable: true, processGroup: 'cutting' });
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(2));
    expect(result.current.placement.proposals[0]).toMatchObject({ markerXRatio: 0.3, markerYRatio: 0.4 });
  });

  it('rejects immediately and does not let a failed decision affect the UI or save', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.mocked(postInspectionDrawingPlacementDecisions).mockRejectedValue(new Error('offline'));
    const { result } = setup();
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(2));
    act(() => result.current.placement.reject(first));
    expect(result.current.placement.proposals).toHaveLength(1);
    expect(postInspectionDrawingPlacementDecisions).toHaveBeenCalledWith(
      'visual-1', { rejectedIds: [first.id], processGroup: 'cutting' }, 'kiosk-key'
    );
    act(() => result.current.placement.approveAll());
    await act(async () => { await expect(result.current.save()).resolves.toBeUndefined(); });
    expect(warn).toHaveBeenCalledTimes(2);
    await act(() => result.current.save());
    expect(postInspectionDrawingPlacementDecisions).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('says that a rejection stays without saving, except for a row the server does not record', async () => {
    const onUndoableAction = vi.fn();
    const { result } = setup(true, { onUndoableAction });
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(2));
    act(() => result.current.placement.reject(result.current.placement.proposals[0]));
    expect(onUndoableAction.mock.lastCall![0].message).toBe('1 を却下しました(保存を押さなくても残ります)');
    act(() => result.current.placement.arm(result.current.placement.unplaced[0]));
    act(() => { result.current.placement.placeArmed(0.7, 0.8); });
    act(() => result.current.placement.reject(result.current.placement.proposals.find((row) => 'reason' in row)!));
    expect(onUndoableAction.mock.lastCall![0].message).toMatch(/ を却下しました$/);
  });

  it('arms an unplaced row, fills a normal point at the tap, and disarms after one placement', async () => {
    const { result, onPlaceMode } = setup();
    await waitFor(() => expect(result.current.placement.unplaced).toHaveLength(1));
    act(() => result.current.placement.arm(response.unplaced[0]));
    expect(onPlaceMode).toHaveBeenCalledOnce();
    expect(result.current.placement.armedId).toBe('unplaced-1');
    act(() => expect(result.current.placement.placeArmed(0.7, 0.8)).toBe(true));
    expect(result.current.points[0]).toMatchObject({
      name: '内径', nominalRaw: '30', depthMode: 'measured', valueKind: 'numeric',
      decimalPlaces: 3, xRatio: 0.7, yRatio: 0.8
    });
    expect(result.current.placement.armedId).toBeNull();
    expect(result.current.placement.unplaced).toEqual([]);
    act(() => expect(result.current.placement.placeArmed(0.2, 0.3)).toBe(false));
    await act(() => result.current.save());
    expect(postInspectionDrawingPlacementDecisions).not.toHaveBeenCalled();
  });

  it('does not fetch in disabled modes; fetches once despite edits and mode toggles', async () => {
    const { result, rerender } = setup(false);
    expect(getInspectionDrawingPlacementProposals).not.toHaveBeenCalled();
    rerender({ id: 'visual-1', editable: true, processGroup: 'cutting' });
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(2));
    act(() => result.current.placement.selectProposal(first.id));
    act(() => result.current.placement.arm(response.unplaced[0]));
    rerender({ id: 'visual-1', editable: false, processGroup: 'cutting' });
    expect(result.current.placement.proposals).toEqual([]);
    expect(result.current.placement.armedId).toBeNull();
    rerender({ id: 'visual-1', editable: true, processGroup: 'cutting' });
    expect(getInspectionDrawingPlacementProposals).toHaveBeenCalledTimes(1);
    expect(getInspectionDrawingPlacementProposals).toHaveBeenCalledWith('visual-1', 'cutting', 'kiosk-key');
  });

  it.each(['map-pending', 'no-sibling'] as const)('hides %s responses', async (status) => {
    vi.mocked(getInspectionDrawingPlacementProposals).mockResolvedValue({ ...response, status });
    const { result } = setup();
    await waitFor(() => expect(getInspectionDrawingPlacementProposals).toHaveBeenCalledOnce());
    expect(result.current.placement.proposals).toEqual([]);
    expect(result.current.placement.unplaced).toEqual([]);
  });

  it('backs off pending polls up to sixty seconds and stops on ready', async () => {
    vi.useFakeTimers();
    const fetchProposals = vi.mocked(getInspectionDrawingPlacementProposals);
    const pending = { ...response, status: 'map-pending' as const };
    fetchProposals.mockResolvedValue(pending);
    const { result, unmount } = setup();
    try {
      for (const [index, interval] of [5000, 10_000, 20_000, 40_000, 60_000, 60_000].entries()) {
        await act(async () => { await vi.advanceTimersByTimeAsync(interval - 1); });
        expect(fetchProposals).toHaveBeenCalledTimes(index + 1);
        await act(async () => { await vi.advanceTimersByTimeAsync(1); });
        expect(fetchProposals).toHaveBeenCalledTimes(index + 2);
      }
      expect(result.current.placement.proposals).toEqual([]);
      fetchProposals.mockResolvedValue(response);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_001); });
      expect(result.current.placement.proposals).toHaveLength(2);
      expect(result.current.placement.tab).toBe('proposals');
      expect(fetchProposals).toHaveBeenCalledTimes(8);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(fetchProposals).toHaveBeenCalledTimes(8);
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it('refetches and resets pending decisions, selection, tabs and armed items when process changes', async () => {
    const { result, rerender } = setup();
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(2));
    act(() => result.current.placement.approve(first));
    act(() => result.current.placement.selectProposal('proposal-2'));
    act(() => result.current.placement.arm(response.unplaced[0]));
    rerender({ id: 'visual-1', editable: true, processGroup: 'grinding' });
    expect(result.current.placement.selectedProposalId).toBeNull();
    expect(result.current.placement.armedId).toBeNull();
    expect(result.current.placement.tab).toBe('proposals');
    await waitFor(() => expect(getInspectionDrawingPlacementProposals).toHaveBeenCalledWith('visual-1', 'grinding', 'kiosk-key'));
    await act(() => result.current.save());
    expect(postInspectionDrawingPlacementDecisions).not.toHaveBeenCalled();
    act(() => result.current.setPoints([]));
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(2));
  });

  it('does not carry pending decisions or stale data to another drawing', async () => {
    const { result, rerender } = setup();
    await waitFor(() => expect(result.current.placement.proposals).toHaveLength(2));
    act(() => result.current.placement.approve(first));
    vi.mocked(getInspectionDrawingPlacementProposals).mockResolvedValue({
      status: 'no-sibling', proposals: [], unplaced: [], sourceDrawingName: null
    });
    rerender({ id: 'visual-2', editable: true, processGroup: 'cutting' });
    expect(result.current.placement.proposals).toEqual([]);
    await act(() => result.current.save());
    expect(postInspectionDrawingPlacementDecisions).not.toHaveBeenCalled();
  });
});
