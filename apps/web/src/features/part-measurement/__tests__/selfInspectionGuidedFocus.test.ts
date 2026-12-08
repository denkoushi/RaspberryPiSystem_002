import { describe, expect, it } from 'vitest';

import { resolveInspectionDrawingZoomFromDefaultSteps } from '../inspection-drawing/inspectionDrawingZoom';
import { templateItemToDrawingPoint } from '../inspection-drawing/markerNumbering';
import {
  applySelfInspectionGuidedCommit,
  buildEntryDrawingPoints,
  findFirstGuidedPointId,
  findFirstPendingPointId,
  findNextGuidedPointIdAfter,
  resolveResumeGuidedFocusTarget,
  resolveSelfInspectionGuidedZoom,
  shouldAdvanceGuideOnCommit,
  sortPointsByMarkerNoStable,
  SELF_INSPECTION_GUIDED_ZOOM,
  SELF_INSPECTION_GUIDED_ZOOM_STEPS
} from '../selfInspectionGuidedFocus';

import {
  makeSelfInspectionSessionDetailForTest,
  makeSelfInspectionTemplateItemForTest
} from './selfInspectionSessionTestFixtures';

import type { PartMeasurementTemplateItemDto } from '../types';

function makeItem(
  overrides: Partial<PartMeasurementTemplateItemDto> & { id: string; sortOrder: number }
): PartMeasurementTemplateItemDto {
  return makeSelfInspectionTemplateItemForTest(overrides);
}

function makeSession(items: PartMeasurementTemplateItemDto[]) {
  return makeSelfInspectionSessionDetailForTest({
    items,
    selfInspectionMode: 'single',
    expectedEntryCount: 1
  });
}

describe('selfInspectionGuidedFocus', () => {
  it('guided zoom matches default + SELF_INSPECTION_GUIDED_ZOOM_STEPS', () => {
    expect(SELF_INSPECTION_GUIDED_ZOOM_STEPS).toBe(4);
    expect(resolveSelfInspectionGuidedZoom()).toBe(
      resolveInspectionDrawingZoomFromDefaultSteps(SELF_INSPECTION_GUIDED_ZOOM_STEPS)
    );
    expect(SELF_INSPECTION_GUIDED_ZOOM).toBe(2);
  });

  it('sorts by markerNo then template sortOrder then id', () => {
    const items = [
      makeItem({ id: 'b', sortOrder: 1, displayMarker: '2' }),
      makeItem({ id: 'a', sortOrder: 0, displayMarker: '1' }),
      makeItem({ id: 'c', sortOrder: 2, displayMarker: '2' })
    ];
    const withMarker = [
      { ...templateItemToDrawingPoint(items[0], ''), markerNo: 2 },
      { ...templateItemToDrawingPoint(items[1], ''), markerNo: 1 },
      { ...templateItemToDrawingPoint(items[2], ''), markerNo: 2 }
    ];
    const sorted = sortPointsByMarkerNoStable(withMarker, items);
    expect(sorted.map((p) => p.id)).toEqual(['a', 'b', 'c']);
  });

  it('findFirstPendingPointId returns smallest pending markerNo', () => {
    const items = [
      makeItem({ id: 'p1', sortOrder: 0, displayMarker: '1' }),
      makeItem({ id: 'p3', sortOrder: 2, displayMarker: '3' }),
      makeItem({ id: 'p2', sortOrder: 1, displayMarker: '2' })
    ];
    const session = makeSession(items);
    const draft = { p1: '10', p2: '', p3: '' };
    const points = buildEntryDrawingPoints(session, draft);
    expect(findFirstPendingPointId(points, items)).toBe('p2');
  });

  it('findFirstPendingPointId returns null when all points are OK', () => {
    const items = [
      makeItem({ id: 'p1', sortOrder: 0, displayMarker: '1' }),
      makeItem({ id: 'p2', sortOrder: 1, displayMarker: '2' })
    ];
    const session = makeSession(items);
    const draft = { p1: '10', p2: '10' };
    const points = buildEntryDrawingPoints(session, draft);
    expect(findFirstPendingPointId(points, items)).toBeNull();
  });

  it('findFirstPendingPointId treats acknowledged NG points as complete', () => {
    const items = [
      makeItem({ id: 'p1', sortOrder: 0, displayMarker: '1' }),
      makeItem({ id: 'p2', sortOrder: 1, displayMarker: '2' })
    ];
    const session = makeSession(items);
    const draft = { p1: '99', p2: '10' };
    const points = buildEntryDrawingPoints(session, draft);
    expect(findFirstPendingPointId(points, items, { p1: true })).toBeNull();
  });

  it('findFirstGuidedPointId focuses No.1 when all points are empty', () => {
    const items = [
      makeItem({ id: 'p1', sortOrder: 0, displayMarker: '1' }),
      makeItem({ id: 'p2', sortOrder: 1, displayMarker: '2' })
    ];
    const session = makeSession(items);
    const draft = { p1: '', p2: '' };
    const points = buildEntryDrawingPoints(session, draft);
    expect(findFirstGuidedPointId(points, items)).toBe('p1');
  });

  it('resolveResumeGuidedFocusTarget returns null when all points are OK', () => {
    const items = [
      makeItem({ id: 'p1', sortOrder: 0, displayMarker: '1' }),
      makeItem({ id: 'p2', sortOrder: 1, displayMarker: '2' })
    ];
    const session = makeSession(items);
    expect(
      resolveResumeGuidedFocusTarget({
        session,
        draft: { p1: '10', p2: '10' },
        requestId: 1
      })
    ).toBeNull();
  });

  it('advances on OK commit and skips to next pending marker', () => {
    const items = [
      makeItem({ id: 'p1', sortOrder: 0, displayMarker: '1' }),
      makeItem({ id: 'p2', sortOrder: 1, displayMarker: '2' })
    ];
    const session = makeSession(items);
    const result = applySelfInspectionGuidedCommit({
      session,
      entryIndex: 0,
      currentDraft: { p1: '', p2: '' },
      commit: { pointId: 'p1', entryIndex: 0, value: '10', source: 'dropdown' },
      nextFocusRequestId: 2
    });
    expect(result.kind).toBe('advance');
    if (result.kind === 'advance') {
      expect(result.next?.pointId).toBe('p2');
      expect(result.next?.zoom).toBe(SELF_INSPECTION_GUIDED_ZOOM);
      expect(result.next?.focusRequest.requestId).toBe(2);
      expect(result.next?.focusRequest.zoom).toBe(SELF_INSPECTION_GUIDED_ZOOM);
    }
  });

  it('stays on NG commit', () => {
    const items = [makeItem({ id: 'p1', sortOrder: 0, displayMarker: '1' })];
    const session = makeSession(items);
    const result = applySelfInspectionGuidedCommit({
      session,
      entryIndex: 0,
      currentDraft: { p1: '' },
      commit: { pointId: 'p1', entryIndex: 0, value: '99', source: 'enter' },
      nextFocusRequestId: 1
    });
    expect(result.kind).toBe('stay');
    if (result.kind === 'stay') {
      expect(result.inputStatus).toBe('ng');
    }
  });

  it('advances on acknowledged NG commit', () => {
    const items = [
      makeItem({ id: 'p1', sortOrder: 0, displayMarker: '1' }),
      makeItem({ id: 'p2', sortOrder: 1, displayMarker: '2' })
    ];
    const session = makeSession(items);
    const result = applySelfInspectionGuidedCommit({
      session,
      entryIndex: 0,
      currentDraft: { p1: '', p2: '' },
      commit: {
        pointId: 'p1',
        entryIndex: 0,
        value: '99',
        source: 'enter',
        outOfToleranceConfirmed: true
      },
      nextFocusRequestId: 3
    });
    expect(result.kind).toBe('advance');
    if (result.kind === 'advance') {
      expect(result.next?.pointId).toBe('p2');
    }
  });

  it('returns null next when all points are OK after commit', () => {
    const items = [makeItem({ id: 'p1', sortOrder: 0, displayMarker: '1' })];
    const session = makeSession(items);
    const result = applySelfInspectionGuidedCommit({
      session,
      entryIndex: 0,
      currentDraft: { p1: '' },
      commit: { pointId: 'p1', entryIndex: 0, value: '10', source: 'blur' },
      nextFocusRequestId: 5
    });
    expect(result.kind).toBe('advance');
    if (result.kind === 'advance') {
      expect(result.next).toBeNull();
    }
  });

  it('does not advance on manual_switch source', () => {
    const items = [
      makeItem({ id: 'p1', sortOrder: 0, displayMarker: '1' }),
      makeItem({ id: 'p2', sortOrder: 1, displayMarker: '2' })
    ];
    const session = makeSession(items);
    const result = applySelfInspectionGuidedCommit({
      session,
      entryIndex: 0,
      currentDraft: { p1: '10', p2: '' },
      commit: { pointId: 'p2', entryIndex: 0, value: '10', source: 'manual_switch' },
      nextFocusRequestId: 1
    });
    expect(result.kind).toBe('stay');
  });

  it('guided commit stays with tolerance_error when bounds are missing', () => {
    const item = makeItem({
      id: 'p1',
      sortOrder: 0,
      nominalValue: null,
      lowerLimit: null,
      upperLimit: null
    });
    const result = applySelfInspectionGuidedCommit({
      session: makeSession([item]),
      entryIndex: 0,
      currentDraft: {},
      commit: { pointId: item.id, entryIndex: 0, value: '10', source: 'enter' },
      nextFocusRequestId: 1
    });
    expect(result).toMatchObject({ kind: 'stay', inputStatus: 'tolerance_error' });
  });

  it('findNextGuidedPointIdAfter skips OK points', () => {
    const items = [
      makeItem({ id: 'p1', sortOrder: 0, displayMarker: '1' }),
      makeItem({ id: 'p2', sortOrder: 1, displayMarker: '2' }),
      makeItem({ id: 'p3', sortOrder: 2, displayMarker: '3' })
    ];
    const session = makeSession(items);
    const draft = { p1: '10', p2: '10', p3: '' };
    const points = buildEntryDrawingPoints(session, draft);
    expect(findNextGuidedPointIdAfter(points, items, 'p1')).toBe('p3');
  });

  it('findNextGuidedPointIdAfter skips acknowledged NG points', () => {
    const items = [
      makeItem({ id: 'p1', sortOrder: 0, displayMarker: '1' }),
      makeItem({ id: 'p2', sortOrder: 1, displayMarker: '2' }),
      makeItem({ id: 'p3', sortOrder: 2, displayMarker: '3' })
    ];
    const session = makeSession(items);
    const draft = { p1: '10', p2: '99', p3: '' };
    const points = buildEntryDrawingPoints(session, draft);
    expect(findNextGuidedPointIdAfter(points, items, 'p1', { p2: true })).toBe('p3');
  });

  it('resolveResumeGuidedFocusTarget uses guided zoom', () => {
    const items = [makeItem({ id: 'p1', sortOrder: 0, displayMarker: '1' })];
    const session = makeSession(items);
    const target = resolveResumeGuidedFocusTarget({
      session,
      draft: { p1: '' },
      requestId: 10
    });
    expect(target?.pointId).toBe('p1');
    expect(target?.zoom).toBe(SELF_INSPECTION_GUIDED_ZOOM);
    expect(target?.focusRequest.zoom).toBe(SELF_INSPECTION_GUIDED_ZOOM);
    expect(target?.focusRequest.requestId).toBe(10);
  });

  it('shouldAdvanceGuideOnCommit excludes blur_without_guide', () => {
    expect(shouldAdvanceGuideOnCommit('blur')).toBe(true);
    expect(shouldAdvanceGuideOnCommit('blur_without_guide')).toBe(false);
  });
});
