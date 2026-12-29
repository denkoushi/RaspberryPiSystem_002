import { isInspectionDrawingGaugeLabel } from './inspection-drawing-gauge-label.js';
import {
  extractInspectionDrawingFit,
  resolveInspectionDrawingGeneralToleranceForNominal,
  resolveInspectionDrawingToleranceKindForLabel,
  type InspectionDrawingMeasurementLabelSetting
} from './inspection-drawing-tolerance-kind.js';

/**
 * 丸数字を置いた位置と項目名から、寸法マップの寸法を候補として並べる。
 * 画像 AI は呼ばない。並べ方は Milestone 2 の実験（30 図面 330 項目）で決めた:
 * 項目名に合う種類で絞り、丸数字（指差し先端があればその近い方）からの距離順、同じ値は 1 件にまとめる。
 */

export const PART_MEASUREMENT_DRAWING_DIMENSION_KINDS = [
  'len',
  'ref',
  'basic',
  'angle',
  'radius',
  'hole',
  'thread',
  'gdt',
  'other'
] as const;

export type PartMeasurementDrawingDimensionKind = (typeof PART_MEASUREMENT_DRAWING_DIMENSION_KINDS)[number];

export type PartMeasurementDrawingDimension = {
  /** 図面のとおりの表記（例 "φ10.1+0.1/0深15"） */
  text: string;
  nominal: number;
  upperTolerance: number | null;
  lowerTolerance: number | null;
  kind: PartMeasurementDrawingDimensionKind;
  depth: number | null;
  /** 図面画像全体に対する文字中心の位置（0〜1） */
  xRatio: number;
  yRatio: number;
  tileId: string;
};

export type PartMeasurementDrawingDimensionMapCandidate = {
  /** 候補として入力欄に入れる値（深さ項目では深さ、それ以外は基準値） */
  valueText: string;
  /** 図面のとおりの表記 */
  dimensionText: string;
  kind: PartMeasurementDrawingDimension['kind'];
  distanceRatio: number;
  xRatio: number;
  yRatio: number;
  /** 上下限の案（± の相対値）。導けないものは null */
  suggestedUpperTolerance: string | null;
  suggestedLowerTolerance: string | null;
};

export type PartMeasurementDrawingDimensionMapCandidateInput = {
  xRatio: number;
  yRatio: number;
  calloutTipXRatio?: number | null;
  calloutTipYRatio?: number | null;
  measurementLabel?: string | null;
  depthMode?: 'measured' | 'through' | null;
  measurementLabelSettings?: readonly InspectionDrawingMeasurementLabelSetting[];
  limit?: number;
};

type WantedKind = 'depth' | 'hole' | 'gdt' | 'len';

const DEPTH_LABEL_PATTERN = /深さ|深サ/;
const H7_TOLERANCES = [
  [3, 0.010], [6, 0.012], [10, 0.015], [18, 0.018], [30, 0.021], [50, 0.025], [80, 0.030],
  [120, 0.035], [180, 0.040], [250, 0.046], [315, 0.052], [400, 0.057], [500, 0.063]
];

export function resolveWantedDimensionKind(
  measurementLabel: string | null | undefined,
  depthMode: 'measured' | 'through' | null | undefined,
  settings?: readonly InspectionDrawingMeasurementLabelSetting[]
): WantedKind {
  const label = (measurementLabel ?? '').trim();
  if (!label) return 'len';
  if (resolveInspectionDrawingToleranceKindForLabel(label, settings) === 'geometric') return 'gdt';
  if (DEPTH_LABEL_PATTERN.test(label) && depthMode !== 'through') return 'depth';
  if (isInspectionDrawingGaugeLabel(label)) return 'hole';
  return 'len';
}

export function matchesWantedKind(dimension: PartMeasurementDrawingDimension, wanted: WantedKind): boolean {
  switch (wanted) {
    case 'depth':
      return dimension.depth !== null;
    case 'hole':
      return dimension.kind === 'hole' || dimension.text.includes('φ');
    case 'gdt':
      return dimension.kind === 'gdt';
    default:
      return dimension.kind === 'len' || dimension.kind === 'ref' || dimension.kind === 'basic';
  }
}

export function candidateValue(dimension: PartMeasurementDrawingDimension, wanted: WantedKind): number | null {
  const value = wanted === 'depth' ? dimension.depth : dimension.nominal;
  return value !== null && Number.isFinite(value) ? value : null;
}

export function formatDimensionValue(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(4)));
}

function formatSignedTolerance(value: number): string {
  const text = formatDimensionValue(Math.abs(value));
  if (value === 0) return '0';
  return value > 0 ? `+${text}` : `-${text}`;
}

export function suggestExplicitTolerances(
  dimension: PartMeasurementDrawingDimension,
  value: number
): { upper: string | null; lower: string | null } | null {
  if (dimension.upperTolerance !== null && dimension.lowerTolerance !== null) {
    return {
      upper: formatSignedTolerance(dimension.upperTolerance),
      lower: formatSignedTolerance(dimension.lowerTolerance)
    };
  }
  if (dimension.upperTolerance !== null || dimension.lowerTolerance !== null) return null;

  const fit = extractInspectionDrawingFit(dimension.text);
  if (!fit) return null;
  const it7 = fit === 'H7' ? H7_TOLERANCES.find(([max]) => value <= max)?.[1] : null;
  // A stated fit without a table entry still prevents use of general tolerances.
  return it7 == null ? { upper: null, lower: null } : { upper: formatSignedTolerance(it7), lower: '0' };
}

/**
 * 上下限の案。図面に明記された公差があればそれを使い、無ければ普通公差表（中級）から導く。
 * 深さは社内ルール（下限は基準値、上限は +0・+3・+5 のいずれか）の境目が未整理なので下限だけ出す。
 * 幾何公差は 0〜指定値。
 */
export function suggestTolerances(
  dimension: PartMeasurementDrawingDimension,
  wanted: WantedKind,
  value: number
): { upper: string | null; lower: string | null } {
  if (wanted === 'depth') {
    return { upper: null, lower: '0' };
  }
  if (wanted === 'gdt' || dimension.kind === 'gdt') {
    return { upper: '0', lower: formatSignedTolerance(-value) };
  }
  const explicit = suggestExplicitTolerances(dimension, value);
  if (explicit) return explicit;
  if (dimension.upperTolerance !== null) {
    return {
      upper: formatSignedTolerance(dimension.upperTolerance),
      lower: dimension.upperTolerance >= 0 ? '0' : null
    };
  }
  if (dimension.lowerTolerance !== null) {
    return {
      upper: dimension.lowerTolerance <= 0 ? '0' : null,
      lower: formatSignedTolerance(dimension.lowerTolerance)
    };
  }
  const general = resolveInspectionDrawingGeneralToleranceForNominal(value);
  if (general === null) return { upper: null, lower: null };
  return { upper: `+${general}`, lower: `-${general}` };
}

export function rankPartMeasurementDrawingDimensionMapCandidates(
  payload: { image: { width: number; height: number }; dimensions: PartMeasurementDrawingDimension[] },
  input: PartMeasurementDrawingDimensionMapCandidateInput
): PartMeasurementDrawingDimensionMapCandidate[] {
  const limit = Math.min(Math.max(input.limit ?? 5, 1), 20);
  const wanted = resolveWantedDimensionKind(input.measurementLabel, input.depthMode, input.measurementLabelSettings);
  // 距離は図面幅を 1 とし、縦は縦横比で補正する（実験と同じ尺度）。
  const aspect = payload.image.width > 0 && payload.image.height > 0 ? payload.image.width / payload.image.height : 1;
  const hasTip =
    typeof input.calloutTipXRatio === 'number' &&
    typeof input.calloutTipYRatio === 'number' &&
    Number.isFinite(input.calloutTipXRatio) &&
    Number.isFinite(input.calloutTipYRatio);
  const distanceFrom = (x: number, y: number, dimension: PartMeasurementDrawingDimension): number =>
    Math.hypot(dimension.xRatio - x, (dimension.yRatio - y) / aspect);
  const distance = (dimension: PartMeasurementDrawingDimension): number => {
    const fromMarker = distanceFrom(input.xRatio, input.yRatio, dimension);
    if (!hasTip) return fromMarker;
    return Math.min(fromMarker, distanceFrom(input.calloutTipXRatio as number, input.calloutTipYRatio as number, dimension));
  };

  const scored = payload.dimensions
    .map((dimension) => ({ dimension, value: candidateValue(dimension, wanted), distance: distance(dimension) }))
    .filter((entry): entry is { dimension: PartMeasurementDrawingDimension; value: number; distance: number } => entry.value !== null)
    .sort((a, b) => a.distance - b.distance || a.value - b.value);

  const preferred = scored.filter((entry) => matchesWantedKind(entry.dimension, wanted));
  const ordered = preferred.length >= limit ? preferred : [...preferred, ...scored.filter((entry) => !preferred.includes(entry))];

  const seen = new Set<number>();
  const candidates: PartMeasurementDrawingDimensionMapCandidate[] = [];
  for (const entry of ordered) {
    if (seen.has(entry.value)) continue;
    seen.add(entry.value);
    const tolerance = suggestTolerances(entry.dimension, wanted, entry.value);
    candidates.push({
      valueText: formatDimensionValue(entry.value),
      dimensionText: entry.dimension.text,
      kind: entry.dimension.kind,
      distanceRatio: entry.distance,
      xRatio: entry.dimension.xRatio,
      yRatio: entry.dimension.yRatio,
      suggestedUpperTolerance: tolerance.upper,
      suggestedLowerTolerance: tolerance.lower
    });
    if (candidates.length >= limit) break;
  }
  return candidates;
}

/** 寸法マップの候補を OCR 候補と同じ形で返す（画面は 1 つの候補行で扱う）。 */
export function serializeDrawingDimensionMapCandidate(candidate: PartMeasurementDrawingDimensionMapCandidate) {
  return {
    valueText: candidate.valueText,
    rawText: candidate.dimensionText,
    confidence: null,
    score: candidate.distanceRatio,
    distanceRatio: candidate.distanceRatio,
    xRatio: candidate.xRatio,
    yRatio: candidate.yRatio,
    widthRatio: 0,
    heightRatio: 0,
    passKind: 'full' as const,
    preprocessKind: 'raw' as const,
    rotation: 0,
    source: 'dimensionMap' as const,
    dimensionText: candidate.dimensionText,
    dimensionKind: candidate.kind,
    suggestedUpperTolerance: candidate.suggestedUpperTolerance,
    suggestedLowerTolerance: candidate.suggestedLowerTolerance
  };
}
