import { useEffect } from 'react';

import { createHaizenClientRecordId } from '../../mobile-placement/haizen/offline/haizenOfflineQueueStore';

import { confirmInspectionDrawingChange } from './confirmInspectionDrawingChange';
import { shouldRequestDrawingOcrCandidates } from './drawingOcrCandidateState';
import {
  createInspectionDrawingPoint,
  mergeInspectionDrawingPointPatch,
  nextAvailableMarkerNo,
  sortInspectionDrawingPointsByMarkerNo,
  swapInspectionDrawingMarkerNo
} from './markerNumbering';
import { createInspectionDrawingCalloutDimsChangeHandler } from './useInspectionDrawingDimensionModeReset';

import type { InspectionDrawingToolbarMode } from './InspectionDrawingCreateToolbar';
import type { InspectionDrawingCalloutDim, InspectionDrawingPoint, InspectionDrawingUndoAction } from './types';
import type { useInspectionDrawingEditorOcr } from './useInspectionDrawingEditorOcr';
import type { useInspectionDrawingGuidedTrial } from './useInspectionDrawingGuidedTrial';
import type { useInspectionDrawingPlacementProposals } from './useInspectionDrawingPlacementProposals';
import type { Dispatch, SetStateAction } from 'react';

const MARKER_SWAP_UNDO_MS = 6000;

export type MarkerSwapUndo = {
  pointId: string;
  fromMarkerNo: number;
  toMarkerNo: number;
};

export function useInspectionDrawingPointEditor({
  contentReadOnly,
  points,
  setPoints,
  selectedPointId,
  setSelectedPointId,
  selectedPoint,
  mode,
  setMode,
  markerSwapUndo,
  setMarkerSwapUndo,
  ocr,
  placement,
  guidedTrial,
  onUndoableAction
}: {
  contentReadOnly: boolean;
  points: InspectionDrawingPoint[];
  setPoints: Dispatch<SetStateAction<InspectionDrawingPoint[]>>;
  selectedPointId: string | null;
  setSelectedPointId: Dispatch<SetStateAction<string | null>>;
  selectedPoint: InspectionDrawingPoint | null;
  mode: InspectionDrawingToolbarMode;
  setMode: Dispatch<SetStateAction<InspectionDrawingToolbarMode>>;
  markerSwapUndo: MarkerSwapUndo | null;
  setMarkerSwapUndo: Dispatch<SetStateAction<MarkerSwapUndo | null>>;
  ocr: ReturnType<typeof useInspectionDrawingEditorOcr>;
  placement: ReturnType<typeof useInspectionDrawingPlacementProposals>;
  guidedTrial: ReturnType<typeof useInspectionDrawingGuidedTrial>;
  onUndoableAction?: (action: InspectionDrawingUndoAction) => void;
}) {
  const {
    candidateSourceReady,
    ocrCandidatesByPointId,
    setOcrCandidatesByPointId,
    invalidateOcrCandidatesForPoint,
    requestOcrCandidatesForPoint
  } = ocr;

  const updatePoint = (id: string, patch: Partial<InspectionDrawingPoint>) => {
    if (contentReadOnly) return;
    setPoints((prev) =>
      prev.map((p) => (p.id === id ? mergeInspectionDrawingPointPatch(p, patch) : p))
    );
  };

  const handlePointChange = (
    pointId: string,
    patch: Pick<InspectionDrawingPoint, 'xRatio' | 'yRatio'> | Partial<InspectionDrawingPoint>
  ) => {
    if (contentReadOnly) return;
    const currentPoint = points.find((point) => point.id === pointId);
    if (!currentPoint) return;
    const nextPoint = mergeInspectionDrawingPointPatch(currentPoint, patch);
    updatePoint(pointId, patch);
    const labelChanged =
      Object.prototype.hasOwnProperty.call(patch, 'name') ||
      Object.prototype.hasOwnProperty.call(patch, 'depthMode');
    const positionChanged =
      (typeof patch.xRatio === 'number' && Math.abs(patch.xRatio - currentPoint.xRatio) >= 0.002) ||
      (typeof patch.yRatio === 'number' && Math.abs(patch.yRatio - currentPoint.yRatio) >= 0.002);
    if (labelChanged || positionChanged) {
      invalidateOcrCandidatesForPoint(pointId);
      requestOcrCandidatesForPoint(nextPoint);
    }
  };

  useEffect(() => {
    if (!candidateSourceReady) return;
    if (!selectedPoint) return;
    if (!shouldRequestDrawingOcrCandidates(ocrCandidatesByPointId[selectedPoint.id])) return;
    requestOcrCandidatesForPoint(selectedPoint);
  }, [candidateSourceReady, ocrCandidatesByPointId, requestOcrCandidatesForPoint, selectedPoint]);

  useEffect(() => {
    if (!markerSwapUndo) return;
    const timer = setTimeout(() => setMarkerSwapUndo(null), MARKER_SWAP_UNDO_MS);
    return () => clearTimeout(timer);
  }, [markerSwapUndo, setMarkerSwapUndo]);

  const swapSelectedMarkerNo = (targetMarkerNo: number) => {
    if (contentReadOnly || !selectedPoint || selectedPoint.markerNo === targetMarkerNo) return;
    const fromMarkerNo = selectedPoint.markerNo;
    setPoints((prev) => swapInspectionDrawingMarkerNo(prev, selectedPoint.id, targetMarkerNo));
    if (onUndoableAction) {
      onUndoableAction({
        message: `${fromMarkerNo} と ${targetMarkerNo} を入れ替えました`,
        undo: () => setPoints((previous) => swapInspectionDrawingMarkerNo(previous, selectedPoint.id, fromMarkerNo))
      });
    } else {
      setMarkerSwapUndo({ pointId: selectedPoint.id, fromMarkerNo, toMarkerNo: targetMarkerNo });
    }
  };

  const undoMarkerSwap = () => {
    if (!markerSwapUndo || contentReadOnly) return;
    const { pointId, fromMarkerNo } = markerSwapUndo;
    setPoints((prev) => swapInspectionDrawingMarkerNo(prev, pointId, fromMarkerNo));
    setMarkerSwapUndo(null);
  };

  const rememberDeletion = (message: string, removed: InspectionDrawingPoint[]) => {
    const commit = () => placement.discard(removed);
    if (!onUndoableAction) return commit();
    onUndoableAction({
      commit,
      message,
      undo: () => {
        setPoints(points);
        setSelectedPointId(selectedPointId);
      }
    });
  };

  const removeSelected = () => {
    if (contentReadOnly || !selectedPoint) return;
    const remaining = points.filter((point) => point.id !== selectedPoint.id);
    setPoints(remaining);
    setOcrCandidatesByPointId((prev) => {
      const next = { ...prev };
      delete next[selectedPoint.id];
      return next;
    });
    setSelectedPointId(onUndoableAction ? sortInspectionDrawingPointsByMarkerNo(remaining)[0]?.id ?? null : null);
    guidedTrial.resetTrialState();
    rememberDeletion(`${selectedPoint.markerNo} を削除しました`, [selectedPoint]);
  };

  const removeAllPoints = () => {
    if (contentReadOnly || points.length === 0) return;
    if (!confirmInspectionDrawingChange('すべての測定点を削除します。続行しますか？')) return;
    setPoints([]);
    setSelectedPointId(null);
    setOcrCandidatesByPointId({});
    guidedTrial.resetTrialState();
    rememberDeletion('全削除しました', points);
  };

  const handleSelectPointFromList = (id: string) => {
    placement.setTab('confirmed');
    if (mode === 'guidedTrial') {
      guidedTrial.handleManualSelect(id);
      return;
    }
    setSelectedPointId(id);
  };

  const addPoint = (x: number, y: number) => {
    if (placement.placeArmed(x, y)) return;
    const markerNo = nextAvailableMarkerNo(points);
    const pt = createInspectionDrawingPoint(x, y, markerNo);
    if (placement.tracking) {
      pt.placementOrigin = { pointKey: createHaizenClientRecordId() };
      pt.placedDuring = placement.tracking;
    }
    setPoints((prev) => [...prev, pt]);
    setSelectedPointId(pt.id);
    requestOcrCandidatesForPoint(pt);
  };

  const setCalloutTip = (x: number, y: number) => {
    if (!selectedPointId) return;
    updatePoint(selectedPointId, {
      calloutTipXRatio: Math.min(1, Math.max(0, x)),
      calloutTipYRatio: Math.min(1, Math.max(0, y))
    });
  };

  const adjustCalloutDims = (id: string, dims: InspectionDrawingCalloutDim[]) => {
    updatePoint(id, { calloutDims: dims });
  };

  const changeSelectedPoint = (patch: Partial<InspectionDrawingPoint>) => {
    if (!selectedPoint) return;
    handlePointChange(selectedPoint.id, patch);
  };

  const changeTestValue = (value: string) => {
    if (!selectedPoint) return;
    updatePoint(selectedPoint.id, { testValue: value });
  };

  return {
    markerSwapUndo,
    undoMarkerSwap,
    swapSelectedMarkerNo,
    removeSelected,
    removeAllPoints,
    updatePoint,
    handlePointChange,
    handleSelectPointFromList,
    changeSelectedPoint,
    changeTestValue,
    addPoint: contentReadOnly || mode !== 'place' ? undefined : addPoint,
    changeCalloutDims: contentReadOnly
      ? undefined
      : createInspectionDrawingCalloutDimsChangeHandler(mode, setMode, updatePoint),
    adjustCalloutDims: contentReadOnly ? undefined : adjustCalloutDims,
    setCalloutTip: contentReadOnly || mode !== 'callout' || !selectedPointId ? undefined : setCalloutTip
  };
}
