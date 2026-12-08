import { isPointCommitEligible } from '../selfInspectionGuidedFocus';

import { resolveMeasurementPointInputStatus, type MeasurementPointInputStatus } from './measurementPointInputStatus';

import type { InspectionDrawingPointToleranceOptions } from './markerNumbering';
import type { InspectionDrawingPoint } from './types';

export type GuidedTrialValueCommitSource =
  | 'dropdown'
  | 'hundredths_button'
  | 'enter'
  | 'blur'
  | 'blur_without_guide'
  | 'manual_switch';

export type GuidedTrialValueCommitPayload = {
  pointId: string;
  value: string;
  source: GuidedTrialValueCommitSource;
};

export type GuidedTrialPointInputStatus = MeasurementPointInputStatus;

export type GuidedTrialFocusRequest = {
  pointId: string;
  requestId: number;
  zoom: number;
};

export type GuidedTrialFocusTarget = {
  pointId: string;
  zoom: number;
  focusRequest: GuidedTrialFocusRequest;
};

export const GUIDED_TRIAL_ZOOM = 1.5;

export function sortGuidedTrialPointsStable(points: InspectionDrawingPoint[]): InspectionDrawingPoint[] {
  return [...points]
    .map((point, index) => ({ point, index }))
    .sort((a, b) => {
      if (a.point.markerNo !== b.point.markerNo) return a.point.markerNo - b.point.markerNo;
      return a.index - b.index;
    })
    .map(({ point }) => point);
}

export function resolveGuidedTrialPointInputStatus(
  point: InspectionDrawingPoint,
  options?: InspectionDrawingPointToleranceOptions
): GuidedTrialPointInputStatus {
  return resolveMeasurementPointInputStatus(point, options);
}

function isGuidedTrialPointComplete(point: InspectionDrawingPoint, status: GuidedTrialPointInputStatus): boolean {
  return isPointCommitEligible(status, point.valueKind === 'judgement');
}

export function shouldAdvanceGuidedTrialOnCommit(source: GuidedTrialValueCommitSource): boolean {
  return source === 'dropdown' || source === 'hundredths_button' || source === 'enter' || source === 'blur';
}

export function resolveGuidedTrialInitialTarget(
  points: InspectionDrawingPoint[],
  requestId: number,
  options?: InspectionDrawingPointToleranceOptions
): GuidedTrialFocusTarget | null {
  const pointId = findFirstPendingGuidedTrialPointId(points, options);
  if (!pointId) return null;
  return createGuidedTrialFocusTarget(pointId, requestId);
}

export function resolveGuidedTrialResumeTarget(
  points: InspectionDrawingPoint[],
  requestId: number,
  options?: InspectionDrawingPointToleranceOptions
): GuidedTrialFocusTarget | null {
  return resolveGuidedTrialInitialTarget(points, requestId, options);
}

function findFirstPendingGuidedTrialPointId(
  points: InspectionDrawingPoint[],
  options?: InspectionDrawingPointToleranceOptions
): string | null {
  const sorted = sortGuidedTrialPointsStable(points);
  return sorted.find((pt) => !isGuidedTrialPointComplete(pt, resolveGuidedTrialPointInputStatus(pt, options)))?.id ?? null;
}

function findNextGuidedTrialPointIdAfter(
  points: InspectionDrawingPoint[],
  afterPointId: string,
  options?: InspectionDrawingPointToleranceOptions
): string | null {
  const sorted = sortGuidedTrialPointsStable(points);
  const afterIndex = sorted.findIndex((pt) => pt.id === afterPointId);
  if (afterIndex < 0) return findFirstPendingGuidedTrialPointId(points, options);
  for (let i = afterIndex + 1; i < sorted.length; i += 1) {
    const point = sorted[i]!;
    if (!isGuidedTrialPointComplete(point, resolveGuidedTrialPointInputStatus(point, options))) return point.id;
  }
  return null;
}

export function createGuidedTrialFocusTarget(
  pointId: string,
  requestId: number,
  zoom = GUIDED_TRIAL_ZOOM
): GuidedTrialFocusTarget {
  return {
    pointId,
    zoom,
    focusRequest: { pointId, requestId, zoom }
  };
}

export function applyGuidedTrialValue(input: InspectionDrawingPointToleranceOptions & {
  points: InspectionDrawingPoint[];
  commit: GuidedTrialValueCommitPayload;
  nextFocusRequestId: number;
}):
  | {
      kind: 'stay';
      points: InspectionDrawingPoint[];
      pointId: string;
      inputStatus: GuidedTrialPointInputStatus;
    }
  | {
      kind: 'advance';
      points: InspectionDrawingPoint[];
      pointId: string;
      next: GuidedTrialFocusTarget | null;
    } {
  const nextPoints = input.points.map((pt) =>
    pt.id === input.commit.pointId ? { ...pt, testValue: input.commit.value } : pt
  );
  const committed = nextPoints.find((pt) => pt.id === input.commit.pointId);
  if (!committed) {
    return { kind: 'stay', points: nextPoints, pointId: input.commit.pointId, inputStatus: 'invalid' };
  }
  const inputStatus = resolveGuidedTrialPointInputStatus(committed, input);
  if (!shouldAdvanceGuidedTrialOnCommit(input.commit.source) || !isGuidedTrialPointComplete(committed, inputStatus)) {
    return { kind: 'stay', points: nextPoints, pointId: input.commit.pointId, inputStatus };
  }
  const nextPointId = findNextGuidedTrialPointIdAfter(nextPoints, input.commit.pointId, input);
  if (!nextPointId) {
    return { kind: 'advance', points: nextPoints, pointId: input.commit.pointId, next: null };
  }
  return {
    kind: 'advance',
    points: nextPoints,
    pointId: input.commit.pointId,
    next: createGuidedTrialFocusTarget(nextPointId, input.nextFocusRequestId)
  };
}

export function fingerprintGuidedTrialPoints(points: InspectionDrawingPoint[]): string {
  return points.map((p) => `${p.id}:${p.markerNo}`).join('|');
}
