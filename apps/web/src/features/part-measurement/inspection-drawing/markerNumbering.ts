import {
  INSPECTION_DRAWING_DEPTH_MODE_MEASURED,
  INSPECTION_DRAWING_DEPTH_MODE_THROUGH,
  INSPECTION_DRAWING_THROUGH_SENTINEL_LIMIT,
  isInspectionDrawingDepthLabel,
  isInspectionDrawingGaugeJudgement,
  isInspectionDrawingThroughDepthMode,
  MEASUREMENT_DECIMAL_PLACES,
  normalizeInspectionDrawingDepthMode,
  resolveInspectionDrawingToleranceKindForLabel,
  type InspectionDrawingMeasurementLabelSetting
} from '@raspi-system/shared-types';

import { createHaizenClientRecordId } from '../../mobile-placement/haizen/offline/haizenOfflineQueueStore';

import {
  buildInspectionDrawingMeasurementPoint,
  parseInspectionDrawingMeasurementPointSupplement
} from './measurementPointSupplement';
import {
  dbAbsoluteBoundsToToleranceRawFields,
  formatToleranceRawNumber,
  inferDecimalPlacesFromToleranceRaw,
  parseToleranceRawFields,
  type ParsedToleranceBounds
} from './toleranceFields';

import type { PartMeasurementTemplateItemDto } from '../types';
import type { InspectionDrawingPoint } from './types';

export function parseDisplayMarkerAsMarkerNo(displayMarker: string | null | undefined): number | null {
  if (displayMarker == null) return null;
  const trimmed = displayMarker.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

export function nextAvailableMarkerNo(points: Array<{ markerNo: number }>): number {
  const used = new Set(points.map((p) => p.markerNo));
  let candidate = 1;
  while (used.has(candidate)) {
    candidate += 1;
  }
  return candidate;
}

/** 選択点の丸数字を targetMarkerNo に変え、その番号を使っていた点と入れ替える（位置・設定は動かさない） */
export function swapInspectionDrawingMarkerNo<T extends { id: string; markerNo: number }>(
  points: readonly T[],
  pointId: string,
  targetMarkerNo: number
): T[] {
  const source = points.find((p) => p.id === pointId);
  if (!source || source.markerNo === targetMarkerNo) return [...points];
  const sourceMarkerNo = source.markerNo;
  return points.map((p) => {
    if (p.id === pointId) return { ...p, markerNo: targetMarkerNo };
    if (p.markerNo === targetMarkerNo) return { ...p, markerNo: sourceMarkerNo };
    return p;
  });
}

/** 保存順（sortOrder）を丸数字順に揃える。同番号は元の並びを保つ */
export function sortInspectionDrawingPointsByMarkerNo<T extends { markerNo: number }>(points: readonly T[]): T[] {
  return points
    .map((point, index) => ({ point, index }))
    .sort((a, b) => a.point.markerNo - b.point.markerNo || a.index - b.index)
    .map(({ point }) => point);
}

export function createInspectionDrawingPoint(
  xRatio: number,
  yRatio: number,
  markerNo: number
): InspectionDrawingPoint {
  return {
    id: createHaizenClientRecordId(),
    name: '',
    threadNominal: '',
    surfaceSide: '',
    supplementText: '',
    depthMode: INSPECTION_DRAWING_DEPTH_MODE_MEASURED,
    valueKind: 'numeric',
    markerNo,
    xRatio,
    yRatio,
    calloutTipXRatio: null,
    calloutTipYRatio: null,
    calloutDims: [],
    nominalRaw: '',
    upperToleranceRaw: '',
    lowerToleranceRaw: '',
    testValue: '',
    decimalPlaces: MEASUREMENT_DECIMAL_PLACES
  };
}

export function templateItemToDrawingPoint(
  item: PartMeasurementTemplateItemDto,
  testValue = ''
): InspectionDrawingPoint {
  const fromMarker = parseDisplayMarkerAsMarkerNo(item.displayMarker);
  const markerNo = fromMarker ?? item.sortOrder + 1;
  const depthMode = normalizeInspectionDrawingDepthMode(item.depthMode);
  const isThrough = depthMode === INSPECTION_DRAWING_DEPTH_MODE_THROUGH;
  const valueKind = item.valueKind === 'judgement' ? 'judgement' : 'numeric';
  const isGauge = isInspectionDrawingGaugeJudgement({ valueKind, label: item.measurementLabel });
  const nominalValue = parseOptionalNumber(item.nominalValue);
  const lowerLimit = parseOptionalNumber(item.lowerLimit);
  const upperLimit = parseOptionalNumber(item.upperLimit);
  const toleranceFields = (valueKind === 'judgement' && !isGauge) || isThrough
    ? {
        nominalRaw: '',
        upperToleranceRaw: '',
        lowerToleranceRaw: '',
        legacyAbsoluteBounds: undefined
      }
    : dbAbsoluteBoundsToToleranceRawFields({ nominalValue, lowerLimit, upperLimit, allowPartialLimits: isGauge });
  const { legacyAbsoluteBounds, ...raw } = toleranceFields;
  const supplement = parseInspectionDrawingMeasurementPointSupplement({
    measurementLabel: item.measurementLabel,
    measurementPoint: item.measurementPoint
  });
  return {
    id: item.id,
    ...(item.placementOrigin && { placementOrigin: item.placementOrigin }),
    name: item.measurementLabel,
    ...supplement,
    depthMode,
    valueKind,
    markerNo,
    xRatio: parseOptionalNumber(item.markerXRatio) ?? 0,
    yRatio: parseOptionalNumber(item.markerYRatio) ?? 0,
    calloutTipXRatio: parseOptionalNumber(item.calloutTipXRatio ?? null),
    calloutTipYRatio: parseOptionalNumber(item.calloutTipYRatio ?? null),
    calloutDims: item.calloutTipXRatio != null && item.calloutTipYRatio != null ? item.calloutDims ?? [] : [],
    ...raw,
    testValue,
    decimalPlaces: item.decimalPlaces,
    ...(legacyAbsoluteBounds ? { legacyAbsoluteBounds } : {})
  };
}

export function parseOptionalNumber(raw: string | null | undefined): number | null {
  if (raw == null || String(raw).trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function toleranceFieldsEdited(pt: Pick<InspectionDrawingPoint, 'lowerToleranceRaw' | 'upperToleranceRaw'>): boolean {
  return pt.lowerToleranceRaw.trim() !== '' || pt.upperToleranceRaw.trim() !== '';
}

export function getLegacyAbsoluteBounds(
  pt: Pick<InspectionDrawingPoint, 'name' | 'depthMode' | 'lowerToleranceRaw' | 'upperToleranceRaw' | 'legacyAbsoluteBounds'>,
  options: InspectionDrawingPointToleranceOptions = {}
): InspectionDrawingPoint['legacyAbsoluteBounds'] {
  if (toleranceFieldsEdited(pt) || pointUsesGeometricTolerance(pt, options) ||
      isInspectionDrawingThroughDepthMode(pt.depthMode)) return undefined;
  return pt.legacyAbsoluteBounds;
}

export type InspectionDrawingPointToleranceOptions = {
  measurementLabelSettings?: readonly InspectionDrawingMeasurementLabelSetting[];
};

export function pointUsesGeometricTolerance(
  pt: Pick<InspectionDrawingPoint, 'name'>,
  options: InspectionDrawingPointToleranceOptions = {}
): boolean {
  return (
    resolveInspectionDrawingToleranceKindForLabel(
      pt.name,
      options.measurementLabelSettings ?? []
    ) === 'geometric'
  );
}

export function isInspectionDrawingJudgementPoint(
  pt: Pick<InspectionDrawingPoint, 'valueKind'>
): boolean {
  return pt.valueKind === 'judgement';
}

function parseGeometricUpperLimitRaw(raw: string): number | { error: string } {
  const trimmed = raw.trim().replace(/,/g, '');
  if (!trimmed) {
    return { error: '上限値を入力してください' };
  }
  const upperLimit = Number(trimmed);
  if (!Number.isFinite(upperLimit)) {
    return { error: '上限値の形式が不正です' };
  }
  if (upperLimit < 0) {
    return { error: '上限値は0以上で入力してください' };
  }
  return upperLimit;
}

export function buildGeometricTolerancePointPatch(
  upperLimitRaw: string
): Pick<InspectionDrawingPoint, 'nominalRaw' | 'lowerToleranceRaw' | 'upperToleranceRaw' | 'legacyAbsoluteBounds'> {
  const parsed = parseGeometricUpperLimitRaw(upperLimitRaw);
  if (typeof parsed === 'object' && 'error' in parsed) {
    return {
      nominalRaw: upperLimitRaw,
      lowerToleranceRaw: '',
      upperToleranceRaw: '',
      legacyAbsoluteBounds: undefined
    };
  }
  return {
    nominalRaw: upperLimitRaw,
    lowerToleranceRaw: formatToleranceRawNumber(parsed === 0 ? 0 : -parsed),
    upperToleranceRaw: '0',
    legacyAbsoluteBounds: undefined
  };
}

function resolveNominalForLegacySeed(pt: InspectionDrawingPoint): number {
  const parsed = parseOptionalNumber(pt.nominalRaw);
  if (parsed != null) return parsed;
  if (pt.legacyAbsoluteBounds) {
    const { lowerLimit, upperLimit } = pt.legacyAbsoluteBounds;
    return (lowerLimit + upperLimit) / 2;
  }
  return 0;
}

// The kiosk template API requires both bounds when reopening a saved drawing.
const MISSING_UPPER_LIMIT_SAVE_ERROR = '上限公差を入力してください';

type PointToleranceBounds = Omit<ParsedToleranceBounds, 'upperLimit'> & { upperLimit: number | null };

export type ResolvedPointToleranceBounds =
  | ({ kind: 'absolute' } & PointToleranceBounds)
  | {
      kind: 'legacyAbsoluteOnly';
      lowerLimit: number;
      upperLimit: number;
    };

/** 通しの点は上下限を持たないので、決まった値(0)を上下限として保存・判定する。 */
export function throughPointToleranceBounds(): { lowerLimit: number; upperLimit: number } {
  return {
    lowerLimit: INSPECTION_DRAWING_THROUGH_SENTINEL_LIMIT,
    upperLimit: INSPECTION_DRAWING_THROUGH_SENTINEL_LIMIT
  };
}

/** 保存・判定用: legacy 絶対値のみのときは 0 基準へ変換しない */
export function resolvePointToleranceBoundsForSave(
  pt: InspectionDrawingPoint,
  options: InspectionDrawingPointToleranceOptions = {}
): ResolvedPointToleranceBounds | { error: string } {
  if (isInspectionDrawingJudgementPoint(pt)) {
    return { error: 'OK/NG判定には数値の基準値・公差を設定できません' };
  }
  if (isInspectionDrawingThroughDepthMode(pt.depthMode)) {
    return {
      kind: 'absolute',
      nominal: INSPECTION_DRAWING_THROUGH_SENTINEL_LIMIT,
      ...throughPointToleranceBounds()
    };
  }
  const legacyBounds = getLegacyAbsoluteBounds(pt, options);
  if (legacyBounds) {
    if (!pt.nominalRaw.trim()) {
      return {
        kind: 'legacyAbsoluteOnly',
        ...legacyBounds
      };
    }
    const nominalParsed = parseOptionalNumber(pt.nominalRaw);
    if (nominalParsed == null) {
      return { error: '基準値の形式が不正です' };
    }
    return {
      kind: 'absolute',
      nominal: nominalParsed,
      ...legacyBounds
    };
  }

  if (pointUsesGeometricTolerance(pt, options)) {
    const upperLimit = parseGeometricUpperLimitRaw(pt.nominalRaw);
    if (typeof upperLimit === 'object' && 'error' in upperLimit) {
      return upperLimit;
    }
    return {
      kind: 'absolute',
      nominal: upperLimit,
      lowerLimit: 0,
      upperLimit
    };
  }

  const noUpperLimit = isInspectionDrawingDepthLabel(pt.name) && !pt.upperToleranceRaw.trim();
  const parsed = parseToleranceRawFields({
    nominalRaw: pt.nominalRaw,
    lowerToleranceRaw: pt.lowerToleranceRaw,
    upperToleranceRaw: noUpperLimit ? pt.lowerToleranceRaw : pt.upperToleranceRaw
  });
  if ('error' in parsed) {
    return parsed;
  }
  return { kind: 'absolute', ...parsed, upperLimit: noUpperLimit ? null : parsed.upperLimit };
}

function resolveGaugeSpecification(pt: InspectionDrawingPoint) {
  const lower = pt.lowerToleranceRaw.trim();
  const upper = pt.upperToleranceRaw.trim();
  if (!lower && !upper && !pt.nominalRaw.trim()) {
    return {
      nominalValue: null,
      lowerLimit: pt.legacyAbsoluteBounds?.lowerLimit ?? null,
      upperLimit: pt.legacyAbsoluteBounds?.upperLimit ?? null
    };
  }
  const bounds = parseToleranceRawFields({
    nominalRaw: pt.nominalRaw,
    lowerToleranceRaw: lower || upper || '0',
    upperToleranceRaw: upper || lower || '0'
  });
  if ('error' in bounds) return bounds;
  return {
    nominalValue: bounds.nominal,
    lowerLimit: lower ? bounds.lowerLimit : pt.legacyAbsoluteBounds?.lowerLimit ?? null,
    upperLimit: upper ? bounds.upperLimit : pt.legacyAbsoluteBounds?.upperLimit ?? null
  };
}

export function drawingPointToTemplateItemInput(
  pt: InspectionDrawingPoint,
  sortOrder: number,
  options: InspectionDrawingPointToleranceOptions = {}
): {
  sortOrder: number;
  datumSurface: string;
  measurementPoint: string;
  measurementLabel: string;
  displayMarker: string | null;
  unit: string | null;
  allowNegative: boolean;
  decimalPlaces: number;
  placementOrigin?: InspectionDrawingPoint['placementOrigin'];
  markerXRatio: number;
  markerYRatio: number;
  calloutTipXRatio: number | null;
  calloutTipYRatio: number | null;
  calloutDims: NonNullable<InspectionDrawingPoint['calloutDims']>;
  nominalValue: number | null;
  lowerLimit: number | null;
  upperLimit: number | null;
  depthMode: 'measured' | 'through';
  valueKind: 'numeric' | 'judgement';
} {
  const label = pt.name.trim() || `測定点${pt.markerNo}`;
  const measurementPoint = buildInspectionDrawingMeasurementPoint(label, pt);
  const valueKind = isInspectionDrawingJudgementPoint(pt) ? 'judgement' : 'numeric';
  const depthMode = isInspectionDrawingThroughDepthMode(pt.depthMode)
    ? INSPECTION_DRAWING_DEPTH_MODE_THROUGH
    : INSPECTION_DRAWING_DEPTH_MODE_MEASURED;
  if (valueKind === 'judgement') {
    const isGauge = isInspectionDrawingGaugeJudgement({ valueKind, label });
    const specification = isGauge
      ? resolveGaugeSpecification(pt)
      : { nominalValue: null, lowerLimit: null, upperLimit: null };
    if ('error' in specification) throw new Error(specification.error);
    return {
      sortOrder,
      datumSurface: '—',
      measurementPoint,
      measurementLabel: isGauge ? label : 'ネジ穴深さ',
      displayMarker: String(pt.markerNo),
      unit: null,
      allowNegative: false,
      decimalPlaces: isGauge
        ? Math.min(6, Math.max(pt.decimalPlaces ?? 0, inferDecimalPlacesFromToleranceRaw(pt)))
        : 0,
      ...(pt.placementOrigin && { placementOrigin: pt.placementOrigin }),
      markerXRatio: pt.xRatio,
      markerYRatio: pt.yRatio,
      calloutTipXRatio: pt.calloutTipXRatio ?? null,
      calloutTipYRatio: pt.calloutTipYRatio ?? null,
      calloutDims: pt.calloutTipXRatio != null && pt.calloutTipYRatio != null ? pt.calloutDims ?? [] : [],
      ...specification,
      depthMode: INSPECTION_DRAWING_DEPTH_MODE_MEASURED,
      valueKind
    };
  }
  const bounds = resolvePointToleranceBoundsForSave(pt, options);
  if ('error' in bounds) throw new Error(bounds.error);
  if (bounds.upperLimit === null) throw new Error(MISSING_UPPER_LIMIT_SAVE_ERROR);
  const inferredDp =
    pointUsesGeometricTolerance(pt, options) && bounds.kind === 'absolute'
      ? inferDecimalPlacesFromToleranceRaw({
          nominalRaw: pt.nominalRaw,
          lowerToleranceRaw: '0',
          upperToleranceRaw: pt.nominalRaw
        })
      : inferDecimalPlacesFromToleranceRaw({
          nominalRaw: pt.nominalRaw,
          lowerToleranceRaw: pt.lowerToleranceRaw,
          upperToleranceRaw: pt.upperToleranceRaw
        });
  // 公差が粗く書かれていても、測定値は千分台まで保存できるようにする。
  const decimalPlaces = Math.min(
    6,
    Math.max(MEASUREMENT_DECIMAL_PLACES, pt.decimalPlaces ?? 0, inferredDp)
  );

  if (depthMode === INSPECTION_DRAWING_DEPTH_MODE_THROUGH) {
    return {
      sortOrder,
      datumSurface: '—',
      measurementPoint,
      measurementLabel: label,
      displayMarker: String(pt.markerNo),
      unit: null,
      allowNegative: true,
      decimalPlaces,
      ...(pt.placementOrigin && { placementOrigin: pt.placementOrigin }),
      markerXRatio: pt.xRatio,
      markerYRatio: pt.yRatio,
      calloutTipXRatio: pt.calloutTipXRatio ?? null,
      calloutTipYRatio: pt.calloutTipYRatio ?? null,
      calloutDims: pt.calloutTipXRatio != null && pt.calloutTipYRatio != null ? pt.calloutDims ?? [] : [],
      nominalValue: null,
      ...throughPointToleranceBounds(),
      depthMode,
      valueKind
    };
  }

  if (bounds.kind === 'legacyAbsoluteOnly') {
    return {
      sortOrder,
      datumSurface: '—',
      measurementPoint,
      measurementLabel: label,
      displayMarker: String(pt.markerNo),
      unit: null,
      allowNegative: true,
      decimalPlaces,
      ...(pt.placementOrigin && { placementOrigin: pt.placementOrigin }),
      markerXRatio: pt.xRatio,
      markerYRatio: pt.yRatio,
      calloutTipXRatio: pt.calloutTipXRatio ?? null,
      calloutTipYRatio: pt.calloutTipYRatio ?? null,
      calloutDims: pt.calloutTipXRatio != null && pt.calloutTipYRatio != null ? pt.calloutDims ?? [] : [],
      nominalValue: null,
      lowerLimit: bounds.lowerLimit,
      upperLimit: bounds.upperLimit,
      depthMode,
      valueKind
    };
  }
  return {
    sortOrder,
    datumSurface: '—',
    measurementPoint,
    measurementLabel: label,
    displayMarker: String(pt.markerNo),
    unit: null,
    allowNegative: true,
    decimalPlaces,
    ...(pt.placementOrigin && { placementOrigin: pt.placementOrigin }),
    markerXRatio: pt.xRatio,
    markerYRatio: pt.yRatio,
    calloutTipXRatio: pt.calloutTipXRatio ?? null,
    calloutTipYRatio: pt.calloutTipYRatio ?? null,
    calloutDims: pt.calloutTipXRatio != null && pt.calloutTipYRatio != null ? pt.calloutDims ?? [] : [],
    nominalValue: bounds.nominal,
    lowerLimit: bounds.lowerLimit,
    upperLimit: bounds.upperLimit,
    depthMode,
    valueKind
  };
}

export function toleranceBoundsFromPoint(
  pt: InspectionDrawingPoint,
  options: InspectionDrawingPointToleranceOptions = {}
): PointToleranceBounds | { error: string } {
  const bounds = resolvePointToleranceBoundsForSave(pt, options);
  if ('error' in bounds) return bounds;
  const { lowerLimit, upperLimit } = bounds;
  const nominal = bounds.kind === 'legacyAbsoluteOnly' ? (bounds.lowerLimit + bounds.upperLimit) / 2 : bounds.nominal;
  return { nominal, lowerLimit, upperLimit };
}

/** テンプレ保存前の測定点チェック */
export function resolveInspectionDrawingPointSaveError(
  pt: InspectionDrawingPoint,
  options: InspectionDrawingPointToleranceOptions = {}
): string | null {
  if (isInspectionDrawingJudgementPoint(pt)) {
    if (!isInspectionDrawingGaugeJudgement({ valueKind: 'judgement', label: pt.name })) return null;
    const specification = resolveGaugeSpecification(pt);
    return 'error' in specification ? specification.error : null;
  }
  const bounds = toleranceBoundsFromPoint(pt, options);
  if ('error' in bounds) return bounds.error;
  const legacyBounds = getLegacyAbsoluteBounds(pt, options);
  if (legacyBounds && (bounds.nominal < legacyBounds.lowerLimit || bounds.nominal > legacyBounds.upperLimit)) {
    return '基準値が合格範囲外です';
  }
  return bounds.upperLimit === null ? MISSING_UPPER_LIMIT_SAVE_ERROR : null;
}

/** 公差欄の明示編集時に legacy スナップショットを外し、必要なら legacy から offset を seed */
export function mergeInspectionDrawingPointPatch(
  point: InspectionDrawingPoint,
  patch: Partial<InspectionDrawingPoint>
): InspectionDrawingPoint {
  const next: InspectionDrawingPoint = { ...point, ...patch };
  if (!point.legacyAbsoluteBounds || !next.legacyAbsoluteBounds) {
    return next;
  }

  if (!patch.lowerToleranceRaw?.trim() && !patch.upperToleranceRaw?.trim()) {
    return next;
  }

  const legacy = point.legacyAbsoluteBounds;
  const rest: InspectionDrawingPoint = { ...next };
  delete rest.legacyAbsoluteBounds;

  const nominal = resolveNominalForLegacySeed({
    ...rest,
    legacyAbsoluteBounds: legacy
  });
  if (!rest.lowerToleranceRaw.trim()) {
    rest.lowerToleranceRaw = formatToleranceRawNumber(legacy.lowerLimit - nominal);
  }
  if (!rest.upperToleranceRaw.trim()) {
    rest.upperToleranceRaw = formatToleranceRawNumber(legacy.upperLimit - nominal);
  }
  return rest;
}
