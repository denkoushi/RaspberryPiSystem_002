import { fitDarkTextSize } from '../signage-dark.js';
import { formatLoanInspectionInstrumentLabel } from './format-instrument-label.js';
import type { LoanInspectionBodyLine, LoanInspectionInstrumentEntry } from './display.types.js';
import { presentationForInstrumentKind } from './instrument-presentation.js';
import { estimateTextWidth } from './instrument-name-text.js';

export function computeLineHeightForFont(fontPx: number, scale: number): number {
  return Math.max(fontPx * 1.43, 18 * scale);
}

export function buildEmptyBodyLines(baseFontPx: number, scale: number): LoanInspectionBodyLine[] {
  const { bodyFontScale } = presentationForInstrumentKind('active');
  const fontSize = scaleBodyFont(baseFontPx * bodyFontScale);
  return [{ text: '-', fontSize, lineHeight: computeLineHeightForFont(fontSize, scale), tone: 'secondary' }];
}

function scaleBodyFont(fontSize: number): number {
  return Math.max(1, Math.round(fontSize));
}

export function buildBodyLinesForEntrySlice(
  entries: readonly LoanInspectionInstrumentEntry[],
  take: number,
  maxWidthPx: number,
  baseFontPx: number,
  scale: number,
  gapPx: number,
): LoanInspectionBodyLine[] {
  const lines: LoanInspectionBodyLine[] = [];
  for (const entry of entries.slice(0, take)) {
    if (lines.length && gapPx > 0) {
      lines.push({ text: '', fontSize: 0, lineHeight: gapPx, tone: 'secondary', isSpacer: true });
    }
    const fontSize = scaleBodyFont(baseFontPx * presentationForInstrumentKind(entry.kind).bodyFontScale);
    const lineHeight = computeLineHeightForFont(fontSize, scale);
    if (entry.kind === 'returned') {
      const label = formatLoanInspectionInstrumentLabel(entry.name, entry.managementNumber) || entry.managementNumber || '-';
      lines.push({ text: label, fontSize: fitDarkTextSize(label, maxWidthPx, fontSize), lineHeight, tone: 'muted' });
      continue;
    }

    const number = entry.managementNumber || '—';
    const name = entry.name || '—';
    const nameX = estimateTextWidth(number, fontSize) * 1.12 + 14 * scale;
    const fitsOnOneLine = nameX + estimateTextWidth(name, fontSize) * 1.06 <= maxWidthPx;
    lines.push(
      { text: number, fontSize: fitDarkTextSize(number, maxWidthPx, fontSize), lineHeight: fitsOnOneLine ? 0 : lineHeight, tone: 'primary' },
      {
        text: name,
        fontSize: fitDarkTextSize(name, maxWidthPx, fontSize),
        lineHeight,
        tone: 'secondary',
        xOffset: fitsOnOneLine ? nameX : 0,
      },
    );
  }
  return lines;
}

export type LayoutBodyWithinMaxHeightParams = {
  entries: readonly LoanInspectionInstrumentEntry[];
  maxWidthPx: number;
  baseFontPx: number;
  scale: number;
  maxHeight: number;
  namesStartY: number;
  bottomPad: number;
};

export type LayoutBodyWithinMaxHeightResult = {
  bodyLines: LoanInspectionBodyLine[];
  height: number;
};

/** 高さは自然高を返し、盤面全体の倍率調整を呼び出し側に任せる。 */
export function layoutBodyWithinMaxHeight(
  params: LayoutBodyWithinMaxHeightParams,
): LayoutBodyWithinMaxHeightResult {
  const { entries, maxWidthPx, baseFontPx, scale, namesStartY, bottomPad } = params;
  const bodyLines = entries.length === 0
    ? buildEmptyBodyLines(baseFontPx, scale)
    : buildBodyLinesForEntrySlice(entries, entries.length, maxWidthPx, baseFontPx, scale, 0);
  return {
    bodyLines,
    height: namesStartY + bodyLines.reduce((sum, line) => sum + line.lineHeight, 0) + bottomPad,
  };
}
