import { ACTIVE_BODY_FONT_SCALE, type LoanInspectionBodyLine } from '../../shared/loan-inspection-card/display.types.js';
import {
  buildBodyLinesForEntrySlice,
  computeLineHeightForFont,
  layoutBodyWithinMaxHeight,
  type LayoutBodyWithinMaxHeightParams,
  type LayoutBodyWithinMaxHeightResult,
} from '../../shared/loan-inspection-card/layout-body.js';
import { estimateTextWidth } from '../../shared/loan-inspection-card/instrument-name-text.js';

/** 管理番号と名称がそれぞれ1行に収まるときは、貸出中の吊具をまとめる。 */
export function layoutRiggingBodyWithinMaxHeight(
  params: LayoutBodyWithinMaxHeightParams,
): LayoutBodyWithinMaxHeightResult {
  const { entries, maxWidthPx, baseFontPx, scale, namesStartY, bottomPad } = params;
  const active = entries.filter((entry) => entry.kind === 'active');
  const numbers = active.map((entry) => entry.managementNumber || '—').join(' ・ ');
  const activeNames = active.map((entry) => entry.name || '—');
  const names = activeNames.every((name) => name === activeNames[0]) ? (activeNames[0] ?? '') : activeNames.join(' ・ ');
  const fontSize = Math.max(1, Math.round(baseFontPx * ACTIVE_BODY_FONT_SCALE));
  if (active.length === 0 || Math.max(estimateTextWidth(numbers, fontSize), estimateTextWidth(names, fontSize)) > maxWidthPx) {
    return layoutBodyWithinMaxHeight(params);
  }

  const lineHeight = computeLineHeightForFont(fontSize, scale);
  const returned = entries.filter((entry) => entry.kind === 'returned');
  const bodyLines: LoanInspectionBodyLine[] = [
    { text: numbers, fontSize, lineHeight, tone: 'primary' },
    { text: names, fontSize, lineHeight, tone: 'secondary' },
    ...buildBodyLinesForEntrySlice(returned, returned.length, maxWidthPx, baseFontPx, scale, 0),
  ];
  return {
    bodyLines,
    height: namesStartY + bodyLines.reduce((sum, line) => sum + line.lineHeight, 0) + bottomPad,
  };
}
