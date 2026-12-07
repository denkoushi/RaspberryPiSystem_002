import type { InspectionPointStatus } from './types';

export function parseMeasurementNumber(raw: string): number | null {
  const trimmed = raw.trim().replace(/,/g, '');
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

export function evaluateMeasurementValue(
  value: number | null,
  lower: number,
  upper: number | null
): InspectionPointStatus {
  if (value === null) return 'empty';
  if (upper === null) return value >= lower ? 'ok' : 'ng';
  const lo = Math.min(lower, upper);
  const hi = Math.max(lower, upper);
  if (value >= lo && value <= hi) return 'ok';
  return 'ng';
}

export function statusForPoint(testValue: string, lower: number, upper: number | null): InspectionPointStatus {
  return evaluateMeasurementValue(parseMeasurementNumber(testValue), lower, upper);
}
