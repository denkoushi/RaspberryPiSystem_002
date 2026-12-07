import { isInspectionDrawingDepthLabel, resolveInspectionDrawingGeneralToleranceForNominal } from '@raspi-system/shared-types';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { listPartMeasurementDrawingOcrCandidates } from '../../../api/domains/part-measurement';
import {
  getInspectionDrawingPlacementProposals,
  postInspectionDrawingPlacementDecisions
} from '../../../api/domains/part-measurement-placement';

import { hasInspectionDrawingFit } from './hasInspectionDrawingFit';
import { filterExistingPlacementRows, numberPlacementProposals, proposalToDrawingPoint } from './proposalToDrawingPoint';

import type { PartMeasurementDrawingOcrCandidateDto, PartMeasurementProcessGroup } from '../types';
import type { InspectionDrawingPoint } from './types';
import type { DrawingPlacementProposal, DrawingPlacementUnplaced } from '../../../api/domains/part-measurement-placement';

export type DrawingProposalTab = 'proposals' | 'unplaced' | 'confirmed';

type ProposalOverride = { reading?: boolean } & Pick<DrawingPlacementProposal, 'anchorXRatio' | 'anchorYRatio'> &
  Partial<Pick<DrawingPlacementProposal, 'nominalValue' | 'lowerLimit' | 'upperLimit' | 'dimensionText'>>;

// 寸法図の明記公差 → 深さは下限を基準値にする → 普通公差 → 読めなければ上下限なし。
function ocrCandidateLimits(candidate: PartMeasurementDrawingOcrCandidateDto, nominalValue: number, label: string) {
  const round = (value: number) => Math.round(value * 1e6) / 1e6;
  const offset = (raw: string | null | undefined) =>
    raw != null && raw.trim() && Number.isFinite(Number(raw)) ? round(nominalValue + Number(raw)) : null;
  const lower = offset(candidate.suggestedLowerTolerance);
  const upper = offset(candidate.suggestedUpperTolerance);
  if (candidate.source === 'dimensionMap' && (lower !== null || upper !== null)) {
    return { lowerLimit: lower, upperLimit: upper };
  }
  if (isInspectionDrawingDepthLabel(label)) return { lowerLimit: nominalValue, upperLimit: null };
  const general = hasInspectionDrawingFit(candidate.dimensionText ?? candidate.rawText)
    ? null
    : resolveInspectionDrawingGeneralToleranceForNominal(nominalValue);
  return general === null
    ? { lowerLimit: null, upperLimit: null }
    : { lowerLimit: offset(`-${general}`), upperLimit: offset(general) };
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
    tab: 'proposals' as DrawingProposalTab
  };
}

export function useInspectionDrawingPlacementProposals({
  visualTemplateId, processGroup, enabled, clientKey, points, onPointsChange, onSelectPoint, onPlaceMode
}: {
  visualTemplateId: string | null;
  processGroup: PartMeasurementProcessGroup;
  enabled: boolean;
  clientKey?: string;
  points: InspectionDrawingPoint[];
  onPointsChange: (points: InspectionDrawingPoint[]) => void;
  onSelectPoint: (id: string | null) => void;
  onPlaceMode: () => void;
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
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false
  });
  const data = enabled && query.data?.status === 'ready' ? query.data : undefined;
  const visible = <T extends { id: string }>(rows: T[]) =>
    rows.filter((row) => !current.dismissed.includes(row.id));
  const proposals = numberPlacementProposals(
    filterExistingPlacementRows(visible(data?.proposals ?? []).map((row) => {
      const position = current.positions[row.id];
      return position ? { ...row, ...current.overrides[row.id], markerXRatio: position.xRatio, markerYRatio: position.yRatio } : row;
    }), points), points
  );
  const unplaced = filterExistingPlacementRows(visible(data?.unplaced ?? []), points);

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
  const approveRows = (rows: DrawingPlacementProposal[]) => {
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
      next.push(point);
      pending[row.id] = point.id;
      dismissed.push(row.id);
    }
    if (next.length === points.length) return;
    onPointsChange(next);
    onSelectPoint(next[next.length - 1].id);
    setSession((previous) => ({ ...previous, pending, dismissed, selectedId: null, armedId: null }));
  };
  const reject = (row: DrawingPlacementProposal) => {
    if (!enabled || !visualTemplateId) return;
    setSession((previous) => ({ ...previous, dismissed: [...previous.dismissed, row.id], selectedId: null }));
    void postInspectionDrawingPlacementDecisions(visualTemplateId, { rejectedIds: [row.id], processGroup }, clientKey)
      .catch((error: unknown) => console.warn('AI案の却下記録に失敗しました。', error));
  };
  const arm = (row: DrawingPlacementUnplaced) => {
    onPlaceMode();
    setSession((previous) => ({ ...previous, armedId: previous.armedId === row.id ? null : row.id, tab: 'unplaced' }));
  };
  const placeArmed = (x: number, y: number): boolean => {
    const row = unplaced.find((candidate) => candidate.id === current.armedId);
    if (!row) return false;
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
    void postInspectionDrawingPlacementDecisions(visualTemplateId, { approvedIds, approvedPositions }, clientKey)
      .catch((error: unknown) => console.warn('AI案の承認記録に失敗しました。', error));
  };

  return {
    proposals, unplaced, sourceDrawingName: data?.sourceDrawingName ?? null,
    selectedProposalId: current.selectedId, armedId: current.armedId, tab: current.tab,
    setTab, selectProposal, moveProposal, isReading, approve: (row: DrawingPlacementProposal) => approveRows([row]),
    approveAll: () => approveRows(proposals), reject, arm, placeArmed, flushApprovals
  };
}

export type InspectionDrawingPlacementProposals = ReturnType<typeof useInspectionDrawingPlacementProposals>;
