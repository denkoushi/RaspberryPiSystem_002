export * from './inspection-drawing-tolerance-kind.js';
export * from './inspection-drawing-depth-mode.js';
export * from './inspection-drawing-digit-search.js';
export * from './self-inspection-reduction.js';
export * from './self-inspection-cpk.js';

export function isInspectionDrawingGaugeLabel(label: string): boolean {
  const normalized = label.trim();
  return normalized === '穴径' || normalized === '内径';
}
