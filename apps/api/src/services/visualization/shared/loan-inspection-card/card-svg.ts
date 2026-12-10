import type { Md3Tokens } from '../../renderers/_design-system/md3.js';
import { dark, darkCard, darkText, fitDarkTextSize } from '../signage-dark.js';
import type { LoanInspectionBodyLine } from './display.types.js';
import {
  LOAN_INSPECTION_CARD_CORNER_RADIUS_PX,
  LOAN_INSPECTION_CARD_INNER_PAD_PX,
  LOAN_INSPECTION_NAME_HEADER_BASELINE_YPX,
  LOAN_INSPECTION_NAMES_START_YPX,
} from './card-metrics.js';
import type { LoanInspectionCardChrome } from './card-palette.js';
import { estimateTextWidth } from './instrument-name-text.js';

type BuildCardParams = {
  x: number;
  y: number;
  cardWidth: number;
  cardHeight: number;
  scale: number;
  t: Md3Tokens;
  chrome: LoanInspectionCardChrome;
  employeeName: string;
  activeLoanCount: number;
  returnedLoanCount: number;
  bodyLines: readonly LoanInspectionBodyLine[];
};

export function buildLoanInspectionCardSvgFragment(params: BuildCardParams): string {
  const { x, y, cardWidth, cardHeight, scale, chrome, employeeName, activeLoanCount, returnedLoanCount, bodyLines } =
    params;
  const hasActive = activeLoanCount > 0 || bodyLines.some((line) => line.tone === 'primary');
  const hasEntries = chrome.hasLoans || hasActive || returnedLoanCount > 0 || bodyLines.some((line) => line.tone === 'muted');
  const innerPad = LOAN_INSPECTION_CARD_INNER_PAD_PX * scale;
  const textLeft = x + innerPad;
  const textRight = x + cardWidth - innerPad;
  const contentWidth = textRight - textLeft;
  const headerY = y + LOAN_INSPECTION_NAME_HEADER_BASELINE_YPX * scale;
  const counts = `貸出中 ${activeLoanCount} / 返却 ${returnedLoanCount}`;
  const countSize = fitDarkTextSize(counts, contentWidth * 0.57, 16 * scale);
  const nameSize = fitDarkTextSize(employeeName, contentWidth - estimateTextWidth(counts, countSize) * 1.08 - 10 * scale, 22 * scale);

  let lineY = y + LOAN_INSPECTION_NAMES_START_YPX * scale;
  const body = bodyLines.map((line, index) => {
    const lineHeight = line.lineHeight || bodyLines[index + 1]?.lineHeight || 0;
    const baseline = lineY + lineHeight * 0.76;
    lineY += line.lineHeight;
    if (line.isSpacer) return '';
    const fill = line.tone === 'primary' ? dark.blue : line.tone === 'muted' ? dark.sub : hasEntries ? dark.ink : dark.mute;
    return darkText(line.text, textLeft + (line.xOffset ?? 0), baseline, line.fontSize, fill, line.tone === 'primary' ? 700 : 500);
  }).join('');

  return `<g>
    ${darkCard(x, y, cardWidth, cardHeight, LOAN_INSPECTION_CARD_CORNER_RADIUS_PX, hasActive ? 'blue' : undefined, hasEntries)}
    ${darkText(employeeName, textLeft, headerY, nameSize, hasEntries ? dark.ink : dark.sub, 700)}
    ${darkText(counts, textRight, headerY, countSize, hasActive ? dark.blue : dark.sub, 500, 'end')}
    ${body}
  </g>`;
}
