import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';

import { listPartMeasurementDrawingOcrCandidates } from '../../../api/domains/part-measurement';
import {
  getInspectionDrawingPlacementProposals,
  postInspectionDrawingPlacementDecisions
} from '../../../api/domains/part-measurement-placement';
import { createHaizenClientRecordId } from '../../mobile-placement/haizen/offline/haizenOfflineQueueStore';

import { resolveInspectionDrawingCandidateTolerance } from './inspectionDrawingCandidateTolerance';
import { recordPlacementEvents, recordPlacementRejection, retryPlacementEvents } from './inspectionDrawingPlacementEvents';
import { filterExistingPlacementRows, numberPlacementProposals, proposalToDrawingPoint } from './proposalToDrawingPoint';
import { round6 } from './toleranceFields';

import type { PartMeasurementDrawingOcrCandidateDto, PartMeasurementProcessGroup } from '../types';
import type { InspectionDrawingPoint, InspectionDrawingUndoAction } from './types';
import type { DrawingPlacementProposal, DrawingPlacementUnplaced } from '../../../api/domains/part-measurement-placement';

export type DrawingProposalTab = 'proposals' | 'unplaced' | 'confirmed';

type ProposalOverride = { reading?: boolean } & Pick<DrawingPlacementProposal, 'anchorXRatio' | 'anchorYRatio'> &
  Partial<Pick<DrawingPlacementProposal, 'nominalValue' | 'lowerLimit' | 'upperLimit' | 'dimensionText'>>;

function ocrCandidateLimits(candidate: PartMeasurementDrawingOcrCandidateDto, nominalValue: number, label: string) {
  const offset = (raw: string | null) =>
    raw !== null && Number.isFinite(Number(raw)) ? round6(nominalValue + Number(raw)) : null;
  const tolerance = resolveInspectionDrawingCandidateTolerance(candidate, nominalValue, label);
  return { lowerLimit: offset(tolerance.lowerTolerance), upperLimit: offset(tolerance.upperTolerance) };
}

function emptySession(visualTemplateId: string | null, processGroup: PartMeasurementProcessGroup) {
  return {
    visualTemplateId, processGroup,
    dismissed: [] as string[],
    overrides: {} as Record<string, ProposalOverride>,
    pending: {} as Record<string, string>,
    positions: {} as Record<string, { xRatio: number; yRatio: number }>,
    selectedId: null as string | null,
    armedId: null as string | null,
    analysisPending: false,
    tab: 'proposals' as DrawingProposalTab
  };
}

/** A row the AI could not place has no server record to approve or reject. */
const hasServerRecord = (row: DrawingPlacementProposal) => !('reason' in row);

export function useInspectionDrawingPlacementProposals({
  visualTemplateId, processGroup, enabled, clientKey, points, selectedPointId, onPointsChange, onSelectPoint, onPlaceMode,
  onUndoableAction, markersVisible = true, savedRunId, restoredSession
}: {
  visualTemplateId: string | null;
  processGroup: PartMeasurementProcessGroup;
  enabled: boolean;
  markersVisible?: boolean;
  savedRunId?: string;
  restoredSession?: InspectionDrawingPoint['placedDuring'];
  clientKey?: string;
  points: InspectionDrawingPoint[];
  selectedPointId: string | null;
  onPointsChange: (points: InspectionDrawingPoint[]) => void;
  onSelectPoint: (id: string | null) => void;
  onPlaceMode: () => void;
  onUndoableAction?: (action: InspectionDrawingUndoAction) => void;
}) {
  const [session, setSession] = useState(() => emptySession(visualTemplateId, processGroup));
  const readingRequests = useRef(new Map<string, ProposalOverride>());
  useEffect(() => {
    readingRequests.current.clear();
    setSession(emptySession(visualTemplateId, processGroup));
  }, [visualTemplateId, processGroup]);
  useEffect(() => {
    if (!enabled) setSession((previous) => ({ ...previous, armedId: null }));
  }, [enabled]);
  const current = session.visualTemplateId === visualTemplateId && session.processGroup === processGroup ? session : emptySession(visualTemplateId, processGroup);
  const query = useQuery({
    queryKey: ['inspection-drawing-placement-proposals', visualTemplateId, processGroup, clientKey],
    queryFn: () => getInspectionDrawingPlacementProposals(visualTemplateId!, processGroup, clientKey),
    enabled: enabled && Boolean(visualTemplateId),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchInterval: ({ state }) => state.data?.status === 'map-pending'
      ? Math.min(5000 * 2 ** (state.dataUpdateCount - 1), 60_000)
      : false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false
  });
  const analysisPending = query.data?.status === 'map-pending';
  // Choose the tab before committing the first render with AI rows, so the editor stays mounted.
  if (current === session && current.analysisPending !== analysisPending) {
    setSession({
      ...current,
      analysisPending,
      tab: query.data?.status === 'ready' && selectedPointId !== null ? 'confirmed' : current.tab
    });
  }
  const data = enabled && query.data?.status === 'ready' ? query.data : undefined;
  const visible = <T extends { id: string }>(rows: T[]) =>
    rows.filter((row) => !current.dismissed.includes(row.id));
  const unplacedRows = filterExistingPlacementRows(visible(data?.unplaced ?? []), points);
  const positionedUnplaced = unplacedRows.flatMap((row, index) => {
    const position = current.positions[row.id];
    return position ? [{
      ...row, sortOrder: Number.MAX_SAFE_INTEGER - unplacedRows.length + index,
      markerXRatio: position.xRatio, markerYRatio: position.yRatio, markerAtRatio: true as const,
      anchorXRatio: null, anchorYRatio: null, dimensionText: null
    }] : [];
  });
  const proposals = numberPlacementProposals(
    [...filterExistingPlacementRows(visible(data?.proposals ?? []).map((row) => {
      const position = current.positions[row.id];
      return position ? { ...row, ...current.overrides[row.id], markerXRatio: position.xRatio, markerYRatio: position.yRatio } : row;
    }), points), ...positionedUnplaced], points
  );
  const unplaced = unplacedRows.filter((row) => !current.positions[row.id]);

  const restoredRunId = restoredSession?.visualTemplateId === visualTemplateId && restoredSession.processGroup === processGroup
    ? restoredSession.runId : undefined;
  const runId = savedRunId ?? query.data?.runId ?? restoredRunId;
  const tracking = useMemo(() => runId && visualTemplateId ? { runId, visualTemplateId, processGroup } : undefined,
    [runId, visualTemplateId, processGroup]);
  // A saved or restored run can differ from the run (or sibling drawing) whose proposals are on screen.
  const proposalTracking = tracking && data?.runId === tracking.runId ? tracking : undefined;
  const observed = useRef(new Set<string>());
  useEffect(() => {
    const retry = () => { void retryPlacementEvents(clientKey); };
    retry();
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [clientKey]);
  useEffect(() => {
    if (!data?.runId || !tracking) return;
    const key = tracking.runId + ':' + processGroup;
    const first = !observed.current.has(key);
    observed.current.add(key);
    const shown = markersVisible && proposalTracking ? proposals.filter(({ id }) => {
      const marker = key + ':' + id;
      if (observed.current.has(marker)) return false;
      observed.current.add(marker);
      return true;
    }) : [];
    recordPlacementEvents(tracking, clientKey, [
      ...(first ? [{ eventKey: createHaizenClientRecordId(), action: 'OPENED' as const }] : []),
      ...shown.map(({ id }) => ({ eventKey: createHaizenClientRecordId(), action: 'SHOWN' as const, proposalId: id }))
    ]);
  }, [tracking, proposalTracking, clientKey, data, processGroup, markersVisible, proposals]);

  const discard = (removed: InspectionDrawingPoint[]) => {
    for (const { placementOrigin, pendingApproval, placedDuring } of removed) {
      if (!placementOrigin?.proposalId || !pendingApproval || !placedDuring) continue;
      recordPlacementEvents(placedDuring, clientKey, [{
        action: 'DISCARDED_BEFORE_SAVE', eventKey: createHaizenClientRecordId(),
        pointKey: placementOrigin.pointKey, proposalId: placementOrigin.proposalId, ...pendingApproval
      }]);
    }
  };
  const isReading = (id: string) => Boolean(current.overrides[id]?.reading || readingRequests.current.has(id));
  const setTab = (tab: DrawingProposalTab) =>
    setSession((previous) => ({ ...previous, tab, armedId: null, selectedId: tab === 'proposals' ? previous.selectedId : null }));
  const selectProposal = (id: string) => {
    onSelectPoint(null);
    setSession((previous) => ({ ...previous, selectedId: id, tab: 'proposals', armedId: null }));
  };
  const moveProposal = (id: string, position: { xRatio: number; yRatio: number }) => {
    const row = proposals.find((proposal) => proposal.id === id);
    if (!enabled || !visualTemplateId || !row) return;
    if (row.markerAtRatio) {
      // The anchor and the numbers come from the precomputed drawing analysis; dragging only moves the marker.
      onSelectPoint(null);
      setSession((previous) => ({
        ...previous,
        positions: { ...previous.positions, [id]: {
          xRatio: Math.max(0, Math.min(1, position.xRatio)), yRatio: Math.max(0, Math.min(1, position.yRatio))
        } },
        selectedId: id, tab: 'proposals', armedId: null
      }));
      return;
    }
    const override: ProposalOverride = {
      ...current.overrides[id], reading: true, anchorXRatio: Math.max(0, Math.min(1, position.xRatio)),
      anchorYRatio: Math.max(0, Math.min(1, position.yRatio))
    };
    readingRequests.current.set(id, override);
    onSelectPoint(null);
    setSession((previous) => ({
      ...previous, overrides: { ...previous.overrides, [id]: override },
      positions: { ...previous.positions, [id]: { xRatio: override.anchorXRatio!, yRatio: override.anchorYRatio! } },
      selectedId: id, tab: 'proposals', armedId: null
    }));
    void listPartMeasurementDrawingOcrCandidates(visualTemplateId, {
      xRatio: override.anchorXRatio!, yRatio: override.anchorYRatio!, markerNo: row.markerNo,
      limit: 5, measurementLabel: row.measurementLabel.trim() || null, depthMode: row.depthMode,
      calloutTipXRatio: null, calloutTipYRatio: null
    }, clientKey).then(({ candidates: [candidate] }) => {
      const value = candidate?.valueText.trim();
      const nominalValue = value ? Number(value) : NaN;
      return candidate && Number.isFinite(nominalValue) ? {
        nominalValue, dimensionText: candidate.dimensionText ?? candidate.rawText,
        ...ocrCandidateLimits(candidate, nominalValue, row.measurementLabel)
      } : {};
    }).catch((error: unknown) => {
      console.warn('AI案のOCR候補取得に失敗しました。', error);
      return {};
    }).then((updated) => {
      if (readingRequests.current.get(id) !== override) return;
      setSession((previous) => previous.overrides[id] !== override ? previous : {
        ...previous,
        overrides: { ...previous.overrides, [id]: { ...override, ...updated, reading: false } }
      });
      readingRequests.current.delete(id);
    });
  };
  const rememberApproval = (message: string) => {
    onUndoableAction?.({
      message,
      undo: () => {
        onPointsChange(points);
        onSelectPoint(selectedPointId);
        setSession((previous) => ({
          ...previous, pending: current.pending, dismissed: current.dismissed, selectedId: current.selectedId
        }));
      }
    });
  };
  const approveRows = (rows: DrawingPlacementProposal[], all = false) => {
    if (rows.some((row) => isReading(row.id))) return;
    const next = [...points];
    const pending = { ...current.pending };
    const dismissed = [...current.dismissed];
    for (const requested of rows) {
      const row = proposals.find((proposal) => proposal.id === requested.id);
      if (!row) continue;
      if (row.markerXRatio === null || row.markerYRatio === null) continue;
      const position = current.positions[row.id];
      const point = proposalToDrawingPoint(
        row, next, position?.xRatio ?? row.markerXRatio, position?.yRatio ?? row.markerYRatio
      );
      // Keep the saved point and the human-approved position identical.
      point.xRatio = position?.xRatio ?? row.markerXRatio;
      point.yRatio = position?.yRatio ?? row.markerYRatio;
      if (proposalTracking) {
        point.placementOrigin = { pointKey: createHaizenClientRecordId(), proposalId: row.id };
        point.placedDuring = proposalTracking;
        point.pendingApproval = { xRatio: point.xRatio, yRatio: point.yRatio };
      } else if (hasServerRecord(row)) pending[row.id] = point.id;
      next.push(point);
      dismissed.push(row.id);
    }
    if (next.length === points.length) return;
    onPointsChange(next);
    onSelectPoint(next[next.length - 1].id);
    setSession((previous) => ({ ...previous, pending, dismissed, selectedId: null, armedId: null }));
    rememberApproval(all ? 'AI案をすべて承認しました' : `${next[next.length - 1].markerNo} を承認しました`);
  };
  const reject = (row: DrawingPlacementProposal) => {
    if (!enabled || !visualTemplateId) return;
    setSession((previous) => ({ ...previous, dismissed: [...previous.dismissed, row.id], selectedId: null }));
    const recorded = hasServerRecord(row);
    const commit = () => {
      if (!recorded) return;
      if (proposalTracking) {
        recordPlacementEvents(proposalTracking, clientKey, [{ action: 'REJECTED', eventKey: createHaizenClientRecordId(), proposalId: row.id }]);
        return;
      }
      recordPlacementRejection({ visualTemplateId, processGroup }, clientKey, [row.id]);
    };
    if (onUndoableAction) {
      const markerNo = proposals.find((proposal) => proposal.id === row.id)?.markerNo;
      onUndoableAction({
        message: (markerNo === undefined ? 'AI案を却下しました' : `${markerNo} を却下しました`)
          + (recorded ? '(保存を押さなくても残ります)' : ''),
        commit,
        undo: () => setSession((previous) => ({
          ...previous, dismissed: current.dismissed, selectedId: current.selectedId
        }))
      });
    } else {
      commit();
    }
  };
  const arm = (row: DrawingPlacementUnplaced) => {
    onPlaceMode();
    setSession((previous) => ({ ...previous, armedId: previous.armedId === row.id ? null : row.id, tab: 'unplaced' }));
  };
  const placeArmed = (x: number, y: number): boolean => {
    const row = unplaced.find((candidate) => candidate.id === current.armedId);
    if (!row) return false;
    if (onUndoableAction) {
      setSession((previous) => ({
        ...previous, positions: { ...previous.positions, [row.id]: { xRatio: x, yRatio: y } },
        armedId: null, selectedId: row.id, tab: 'proposals'
      }));
      return true;
    }
    const point = proposalToDrawingPoint(row, points, x, y);
    onPointsChange([...points, point]);
    onSelectPoint(point.id);
    setSession((previous) => ({
      ...previous, dismissed: [...previous.dismissed, row.id], armedId: null, tab: 'confirmed'
    }));
    return true;
  };
  // Only call after the template save succeeds, using the exact points sent to that save.
  const flushApprovals = (savedPoints: InspectionDrawingPoint[]) => {
    // Approved points deleted before save are not approvals.
    const approvedPositions = Object.entries(current.pending).flatMap(([id, pointId]) => {
      const point = savedPoints.find((candidate) => candidate.id === pointId);
      return point ? [{ id, xRatio: point.xRatio, yRatio: point.yRatio }] : [];
    });
    const approvedIds = approvedPositions.map(({ id }) => id);
    setSession((previous) => previous.visualTemplateId === visualTemplateId && previous.processGroup === processGroup
      ? { ...previous, pending: {} }
      : previous);
    if (!visualTemplateId || !approvedIds.length) return;
    void postInspectionDrawingPlacementDecisions(visualTemplateId, { processGroup, approvedIds, approvedPositions }, clientKey)
      .catch((error: unknown) => console.warn('AI案の承認記録に失敗しました。', error));
  };

  return {
    tracking, discard, proposals, unplaced, sourceDrawingName: data?.sourceDrawingName ?? null,
    selectedProposalId: current.selectedId, armedId: current.armedId, tab: current.tab,
    setTab, selectProposal, moveProposal, isReading, approve: (row: DrawingPlacementProposal) => approveRows([row]),
    approveAll: () => approveRows(proposals, true), reject, arm, placeArmed, flushApprovals
  };
}

export type InspectionDrawingPlacementProposals = ReturnType<typeof useInspectionDrawingPlacementProposals>;
