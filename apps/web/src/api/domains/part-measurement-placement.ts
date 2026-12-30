import { api } from '../http';

import type { PartMeasurementProcessGroup } from '../../features/part-measurement/types';

export type DrawingPlacementRow = {
  id: string;
  measurementLabel: string;
  measurementPoint: string | null;
  nominalValue: number;
  lowerLimit: number | null;
  upperLimit: number | null;
  depthMode: 'measured' | 'through';
  valueKind: 'numeric' | 'judgement';
  decimalPlaces: number;
};

export type DrawingPlacementProposal = DrawingPlacementRow & {
  sortOrder: number;
  markerXRatio: number | null;
  markerYRatio: number | null;
  anchorXRatio: number | null;
  anchorYRatio: number | null;
  dimensionText: string | null;
  /** Baseline proposals only: draw the marker at markerX/YRatio; the anchor is the callout tip. */
  markerAtRatio?: true;
  /** Set only when a proposal points at a shape such as a screw; the tip is kept after approval. */
  calloutTipXRatio?: number;
  calloutTipYRatio?: number;
};

export type DrawingPlacementUnplaced = DrawingPlacementRow & { reason: 'no-candidate' };

export type PlacementEvent =
  | { eventKey: string; action: 'OPENED' }
  | { eventKey: string; action: 'SHOWN' | 'REJECTED'; proposalId: string }
  | { eventKey: string; action: 'DISCARDED_BEFORE_SAVE'; proposalId: string; pointKey: string; xRatio: number; yRatio: number };

export type DrawingPlacementResponse = {
  runId?: string;
  status: 'ready' | 'map-pending' | 'no-sibling';
  sourceDrawingName: string | null;
  proposals: DrawingPlacementProposal[];
  unplaced: DrawingPlacementUnplaced[];
};

export async function getInspectionDrawingPlacementProposals(visualTemplateId: string, processGroup: PartMeasurementProcessGroup, clientKey?: string) {
  const { data } = await api.get<DrawingPlacementResponse>(
    `/part-measurement/visual-templates/${visualTemplateId}/placement-proposals`,
    { params: { processGroup }, headers: clientKey ? { 'x-client-key': clientKey } : undefined }
  );
  return data;
}

export async function postInspectionDrawingPlacementDecisions(
  visualTemplateId: string,
  body: { runId: string; processGroup: PartMeasurementProcessGroup; events: PlacementEvent[] } | {
    events?: never;
    runId?: never;
    approvedIds?: string[];
    rejectedIds?: string[];
    processGroup?: PartMeasurementProcessGroup;
    approvedPositions?: Array<{ id: string; xRatio: number; yRatio: number }>;
  },
  clientKey?: string
) {
  const { data } = await api.post<{ updated: number }>(
    `/part-measurement/visual-templates/${visualTemplateId}/placement-proposals/decisions`,
    body,
    {
      headers: clientKey ? { 'x-client-key': clientKey } : undefined,
      // A decision may be sent while the page is being left. Browsers refuse keepalive bodies over 64 KiB.
      adapter: 'fetch',
      fetchOptions: { keepalive: JSON.stringify(body).length < 60_000 }
    }
  );
  return data;
}
