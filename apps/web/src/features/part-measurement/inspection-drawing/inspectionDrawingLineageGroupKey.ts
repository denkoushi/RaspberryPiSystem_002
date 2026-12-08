import type { KioskInspectionDrawingTemplateSummaryDto } from '../types';

/** 検査図面一覧で版の履歴をまとめる単位。工順が違えば別の履歴にする。 */
export function inspectionDrawingLineageGroupKey(template: KioskInspectionDrawingTemplateSummaryDto): string {
  const fkojun = template.fkojun?.trim() ?? '';
  if (template.siblingGroupId) return `sibling:${template.siblingGroupId}::${fkojun}`;
  return `${template.fhincd}::${template.processGroup ?? 'none'}::${template.resourceCd}::${fkojun}`;
}
