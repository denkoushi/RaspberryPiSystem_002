import { describe, expect, it } from 'vitest';

import {
  createInspectionDrawingPoint,
  drawingPointToTemplateItemInput,
  getLegacyAbsoluteBounds,
  mergeInspectionDrawingPointPatch,
  nextAvailableMarkerNo,
  parseDisplayMarkerAsMarkerNo,
  resolveInspectionDrawingPointSaveError,
  sortInspectionDrawingPointsByMarkerNo,
  swapInspectionDrawingMarkerNo,
  templateItemToDrawingPoint
} from '../markerNumbering';

describe('markerNumbering', () => {
  it('reuses smallest missing markerNo after delete', () => {
    expect(nextAvailableMarkerNo([{ markerNo: 1 }, { markerNo: 3 }])).toBe(2);
    expect(nextAvailableMarkerNo([{ markerNo: 2 }, { markerNo: 3 }])).toBe(1);
  });

  it('swaps marker numbers between the selected point and the target owner', () => {
    const points = [
      { id: 'a', markerNo: 1 },
      { id: 'b', markerNo: 2 },
      { id: 'e', markerNo: 5 }
    ];
    expect(swapInspectionDrawingMarkerNo(points, 'a', 5)).toEqual([
      { id: 'a', markerNo: 5 },
      { id: 'b', markerNo: 2 },
      { id: 'e', markerNo: 1 }
    ]);
    expect(swapInspectionDrawingMarkerNo(points, 'a', 1)).toEqual(points);
    expect(swapInspectionDrawingMarkerNo(points, 'missing', 2)).toEqual(points);
  });

  it('orders points for save by marker number, not placement order', () => {
    const points = [
      { id: 'a', markerNo: 1 },
      { id: 'c', markerNo: 3 },
      { id: 'b', markerNo: 2 }
    ];
    expect(sortInspectionDrawingPointsByMarkerNo(points).map((p) => p.id)).toEqual(['a', 'b', 'c']);
  });

  it('parses numeric displayMarker', () => {
    expect(parseDisplayMarkerAsMarkerNo('12')).toBe(12);
    expect(parseDisplayMarkerAsMarkerNo('abc')).toBeNull();
  });

  it('falls back to sortOrder+1 for non-numeric displayMarker', () => {
    const pt = templateItemToDrawingPoint({
      id: 'i1',
      sortOrder: 4,
      datumSurface: 'A',
      measurementPoint: 'P',
      measurementLabel: 'L',
      displayMarker: '丸①',
      unit: null,
      allowNegative: true,
      decimalPlaces: 2,
      markerXRatio: '0.1',
      markerYRatio: '0.2',
      nominalValue: '10',
      lowerLimit: '9',
      upperLimit: '11'
    });
    expect(pt.markerNo).toBe(5);
    expect(pt.lowerToleranceRaw).toBe('-1');
    expect(pt.upperToleranceRaw).toBe('1');
  });

  it('preserves absolute limits when nominalValue is null on load and save without edits', () => {
    const pt = templateItemToDrawingPoint({
      id: 'i1',
      sortOrder: 0,
      datumSurface: 'A',
      measurementPoint: 'P',
      measurementLabel: 'L',
      displayMarker: '1',
      unit: null,
      allowNegative: true,
      decimalPlaces: 2,
      markerXRatio: '0.2',
      markerYRatio: '0.4',
      nominalValue: null,
      lowerLimit: '19.98',
      upperLimit: '20.02'
    });
    expect(pt.nominalRaw).toBe('');
    expect(pt.legacyAbsoluteBounds).toEqual({ lowerLimit: 19.98, upperLimit: 20.02 });

    const saved = drawingPointToTemplateItemInput(pt, 0);
    expect(saved.nominalValue).toBeNull();
    expect(saved.lowerLimit).toBe(19.98);
    expect(saved.upperLimit).toBe(20.02);
  });

  it('saves numeric items with at least thousandths even when the tolerance is written coarsely', () => {
    const saved = drawingPointToTemplateItemInput(
      {
        id: 'i1',
        name: '全幅',
        markerNo: 1,
        xRatio: 0.2,
        yRatio: 0.4,
        nominalRaw: '525',
        lowerToleranceRaw: '-0.8',
        upperToleranceRaw: '0.8',
        testValue: '',
        decimalPlaces: 1
      },
      0
    );

    expect(saved.decimalPlaces).toBe(3);
  });

  it('normalizes geometric tolerance save bounds to zero and upper value', () => {
    const saved = drawingPointToTemplateItemInput(
      {
        id: 'i1',
        name: '平行度',
        markerNo: 1,
        xRatio: 0.2,
        yRatio: 0.4,
        nominalRaw: '0.005',
        lowerToleranceRaw: '-0.005',
        upperToleranceRaw: '0',
        testValue: '',
        decimalPlaces: 3
      },
      0
    );

    expect(saved.nominalValue).toBe(0.005);
    expect(saved.lowerLimit).toBe(0);
    expect(saved.upperLimit).toBe(0.005);
  });

  it('normalizes configured geometric labels with 0.01 upper value', () => {
    const saved = drawingPointToTemplateItemInput(
      {
        id: 'i1',
        name: '幅',
        markerNo: 1,
        xRatio: 0.2,
        yRatio: 0.4,
        nominalRaw: '0.01',
        lowerToleranceRaw: '-0.01',
        upperToleranceRaw: '0',
        testValue: '',
        decimalPlaces: 3
      },
      0,
      { measurementLabelSettings: [{ label: '幅', toleranceKind: 'geometric' }] }
    );

    expect(saved.nominalValue).toBe(0.01);
    expect(saved.lowerLimit).toBe(0);
    expect(saved.upperLimit).toBe(0.01);
  });

  it('restores supplement fields only from measurementPoint after the label prefix', () => {
    const pt = templateItemToDrawingPoint({
      id: 'i1',
      sortOrder: 0,
      datumSurface: 'A',
      measurementPoint: 'ネジ穴ピッチ M10 正面 2箇所',
      measurementLabel: 'ネジ穴ピッチ',
      displayMarker: '1',
      unit: null,
      allowNegative: true,
      decimalPlaces: 2,
      markerXRatio: '0.2',
      markerYRatio: '0.4',
      nominalValue: '10',
      lowerLimit: '9.9',
      upperLimit: '10.1'
    });

    expect(pt.name).toBe('ネジ穴ピッチ');
    expect(pt.threadNominal).toBe('M10');
    expect(pt.surfaceSide).toBe('正面');
    expect(pt.supplementText).toBe('2箇所');
  });

  it('does not decompose existing labels that already contain supplement text', () => {
    const pt = templateItemToDrawingPoint({
      id: 'i1',
      sortOrder: 0,
      datumSurface: 'A',
      measurementPoint: 'ネジ穴ピッチ M10',
      measurementLabel: 'ネジ穴ピッチ M10',
      displayMarker: '1',
      unit: null,
      allowNegative: true,
      decimalPlaces: 2,
      markerXRatio: '0.2',
      markerYRatio: '0.4',
      nominalValue: '10',
      lowerLimit: '9.9',
      upperLimit: '10.1'
    });

    expect(pt.name).toBe('ネジ穴ピッチ M10');
    expect(pt.threadNominal).toBe('');
    expect(pt.surfaceSide).toBe('');
    expect(pt.supplementText).toBe('');
  });

  it('saves label and supplement into separate measurement fields', () => {
    const saved = drawingPointToTemplateItemInput(
      {
        id: 'i1',
        name: 'ネジ穴ピッチ',
        threadNominal: 'M10',
        surfaceSide: '両面',
        supplementText: '2箇所',
        markerNo: 1,
        xRatio: 0.2,
        yRatio: 0.4,
        nominalRaw: '10',
        lowerToleranceRaw: '-0.1',
        upperToleranceRaw: '+0.1',
        testValue: '',
        decimalPlaces: 3
      },
      0
    );

    expect(saved.measurementLabel).toBe('ネジ穴ピッチ');
    expect(saved.measurementPoint).toBe('ネジ穴ピッチ M10 両面 2箇所');
  });

  it('keeps legacy bounds when only name changes', () => {
    const pt = templateItemToDrawingPoint({
      id: 'i1',
      sortOrder: 0,
      datumSurface: 'A',
      measurementPoint: '外径',
      measurementLabel: '外径',
      displayMarker: '1',
      unit: null,
      allowNegative: true,
      decimalPlaces: 2,
      markerXRatio: '0.2',
      markerYRatio: '0.4',
      nominalValue: null,
      lowerLimit: '19.98',
      upperLimit: '20.02'
    });
    const updated = mergeInspectionDrawingPointPatch(pt, { name: '内径' });
    const saved = drawingPointToTemplateItemInput(updated, 0);
    expect(saved.lowerLimit).toBe(19.98);
    expect(saved.upperLimit).toBe(20.02);
  });

  it('detects legacy absolute-only row for display', () => {
    const pt = templateItemToDrawingPoint({
      id: 'i1',
      sortOrder: 0,
      datumSurface: 'A',
      measurementPoint: 'P',
      measurementLabel: 'L',
      displayMarker: '1',
      unit: null,
      allowNegative: true,
      decimalPlaces: 2,
      markerXRatio: '0.2',
      markerYRatio: '0.4',
      nominalValue: null,
      lowerLimit: '100.95',
      upperLimit: '101.05'
    });
    expect(getLegacyAbsoluteBounds(pt)).toEqual({ lowerLimit: 100.95, upperLimit: 101.05 });
  });

  it.each([
    ['9.94', '基準値が合格範囲外です'],
    ['9.95', null],
    ['10.05', null],
    ['10.06', '基準値が合格範囲外です']
  ])('checks nominal %s against legacy absolute bounds before saving', (nominalRaw, error) => {
    const point = {
      ...createInspectionDrawingPoint(0.2, 0.4, 1), name: '外径', nominalRaw,
      legacyAbsoluteBounds: { lowerLimit: 9.95, upperLimit: 10.05 }
    };
    expect(resolveInspectionDrawingPointSaveError(point)).toBe(error);
  });

  it('seeds both offsets when migrating legacy with one-sided edit', () => {
    const pt = templateItemToDrawingPoint({
      id: 'i1',
      sortOrder: 0,
      datumSurface: 'A',
      measurementPoint: 'P',
      measurementLabel: 'L',
      displayMarker: '1',
      unit: null,
      allowNegative: true,
      decimalPlaces: 2,
      markerXRatio: '0.2',
      markerYRatio: '0.4',
      nominalValue: null,
      lowerLimit: '100.95',
      upperLimit: '101.05'
    });
    const migrated = mergeInspectionDrawingPointPatch(pt, { lowerToleranceRaw: '-0.05' });
    expect(migrated.legacyAbsoluteBounds).toBeUndefined();
    expect(migrated.lowerToleranceRaw).toBe('-0.05');
    expect(migrated.upperToleranceRaw).toBe('0.05');

    const saved = drawingPointToTemplateItemInput(
      { ...migrated, nominalRaw: '101' },
      0
    );
    expect(saved.lowerLimit).toBe(100.95);
    expect(saved.upperLimit).toBe(101.05);
  });

  it('saves through depth mode with sentinel limits and reloads as through', () => {
    const pt = createInspectionDrawingPoint(0.2, 0.4, 3);
    pt.name = 'ネジ穴深さ';
    pt.depthMode = 'through';
    const saved = drawingPointToTemplateItemInput(pt, 0);
    expect(saved.depthMode).toBe('through');
    expect(saved.nominalValue).toBeNull();
    expect(saved.lowerLimit).toBe(0);
    expect(saved.upperLimit).toBe(0);

    const loaded = templateItemToDrawingPoint({
      id: 'item-through',
      sortOrder: 0,
      datumSurface: '—',
      measurementPoint: 'ネジ穴深さ',
      measurementLabel: 'ネジ穴深さ',
      displayMarker: '3',
      unit: null,
      allowNegative: true,
      decimalPlaces: 3,
      markerXRatio: '0.2',
      markerYRatio: '0.4',
      nominalValue: null,
      lowerLimit: '0',
      upperLimit: '0',
      depthMode: 'through'
    });
    expect(loaded.depthMode).toBe('through');
    expect(loaded.nominalRaw).toBe('');
    expect(loaded.lowerToleranceRaw).toBe('');
    expect(loaded.upperToleranceRaw).toBe('');
  });

  it.each([
    { upperToleranceRaw: '0.05', upperLimit: 10.05 },
    { upperToleranceRaw: '', upperLimit: null }
  ])('round-trips a gauge point with optional tolerances ($upperToleranceRaw)', ({ upperToleranceRaw, upperLimit }) => {
    const point = {
      ...createInspectionDrawingPoint(0.2, 0.4, 1),
      name: '穴径', valueKind: 'judgement' as const, nominalRaw: '10',
      lowerToleranceRaw: '-0.05', upperToleranceRaw
    };
    expect(resolveInspectionDrawingPointSaveError(point)).toBeNull();
    const saved = drawingPointToTemplateItemInput(point, 0);
    expect(saved).toMatchObject({
      measurementLabel: '穴径', valueKind: 'judgement',
      nominalValue: 10, lowerLimit: 9.95, upperLimit
    });

    expect(templateItemToDrawingPoint({
      ...saved, id: 'gauge', nominalValue: '10', lowerLimit: '9.95',
      upperLimit: upperLimit === null ? null : String(upperLimit),
      markerXRatio: '0.2', markerYRatio: '0.4', calloutTipXRatio: null, calloutTipYRatio: null
    })).toMatchObject({
      name: '穴径', valueKind: 'judgement', nominalRaw: '10', lowerToleranceRaw: '-0.05', upperToleranceRaw
    });
  });

  it('treats a pipe-thread judgement point as savable without tolerances', () => {
    const pt = {
      ...createInspectionDrawingPoint(0.2, 0.4, 1),
      name: 'ネジ穴深さ',
      threadNominal: '管用',
      valueKind: 'judgement' as const
    };
    expect(resolveInspectionDrawingPointSaveError(pt)).toBeNull();
    expect(drawingPointToTemplateItemInput(pt, 0)).toMatchObject({
      measurementLabel: 'ネジ穴深さ',
      measurementPoint: 'ネジ穴深さ 管用',
      valueKind: 'judgement',
      nominalValue: null,
      lowerLimit: null,
      upperLimit: null
    });
  });

  it('still reports missing tolerances for numeric points before saving', () => {
    const pt = { ...createInspectionDrawingPoint(0.2, 0.4, 1), name: '穴径' };
    expect(resolveInspectionDrawingPointSaveError(pt)).toBe('基準値を入力してください');
  });
});

describe('dimension round trip', () => {
  it('loads, saves and clears dimensions with the callout', () => {
    const dims = [{ dir: 'x' as const, baseXRatio: 0.1, baseYRatio: 0.2, offsetRatio: 0.05 }];
    const item = { id: 'dim', sortOrder: 0, datumSurface: 'A', measurementPoint: '幅', measurementLabel: '幅',
      unit: 'mm', allowNegative: true, decimalPlaces: 3, nominalValue: '10', lowerLimit: '9', upperLimit: '11',
      calloutTipXRatio: '0.8', calloutTipYRatio: '0.4', calloutDims: dims };
    const loaded = templateItemToDrawingPoint(item);
    expect(loaded.calloutDims).toEqual(dims);
    expect(drawingPointToTemplateItemInput(loaded, 0).calloutDims).toEqual(dims);
    expect(templateItemToDrawingPoint({ ...item, calloutDims: null }).calloutDims).toEqual([]);
    expect(templateItemToDrawingPoint({ ...item, calloutTipXRatio: null }).calloutDims).toEqual([]);
    expect(drawingPointToTemplateItemInput({ ...loaded, calloutTipYRatio: null }, 0).calloutDims).toEqual([]);
  });
});
