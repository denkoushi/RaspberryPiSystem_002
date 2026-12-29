export function isInspectionDrawingGaugeLabel(label: string): boolean {
  const normalized = label.trim();
  return normalized === '穴径' || normalized === '内径';
}

export function isInspectionDrawingGaugeJudgement(item: { valueKind?: string | null; label: string | null | undefined }): boolean {
  return String(item.valueKind ?? '').toLowerCase() === 'judgement' && isInspectionDrawingGaugeLabel(String(item.label ?? ''));
}
