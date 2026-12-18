export * from './inspection-drawing-tolerance-kind.js';
export * from './inspection-drawing-depth-mode.js';
export * from './inspection-drawing-digit-search.js';
export * from './self-inspection-reduction.js';
export * from './self-inspection-cpk.js';
export * from './measurement-decimal-places.js';

export function isInspectionDrawingGaugeLabel(label: string): boolean {
  const normalized = label.trim();
  return normalized === '穴径' || normalized === '内径';
}

export function isInspectionDrawingGaugeJudgement(item: { valueKind?: string | null; label: string | null | undefined }): boolean {
  return String(item.valueKind ?? '').toLowerCase() === 'judgement' && isInspectionDrawingGaugeLabel(String(item.label ?? ''));
}
export * from './resource-cd-max-length.js';
