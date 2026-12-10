import type { LoanInspectionBodyLine, LoanInspectionTableRow } from './display.types.js';
import {
  layoutBodyWithinMaxHeight as defaultLayoutBodyWithinMaxHeight,
  type LayoutBodyWithinMaxHeightParams,
  type LayoutBodyWithinMaxHeightResult,
} from './layout-body.js';
import {
  LOAN_INSPECTION_CARD_BOTTOM_PAD_PX,
  LOAN_INSPECTION_CARD_INNER_PAD_PX,
  LOAN_INSPECTION_NAMES_START_YPX,
} from './card-metrics.js';
import { parseRowInstrumentEntries } from './row-instrument-entries.js';

export type LoanInspectionCardPlacement = {
  row: LoanInspectionTableRow;
  x: number;
  y: number;
  width: number;
  height: number;
  col: number;
  bodyLines: LoanInspectionBodyLine[];
};

export type LoanInspectionCardColumns = {
  detailColumn: string;
  namesColumn: string;
};

export type LayoutBodyWithinMaxHeightFn = (
  params: LayoutBodyWithinMaxHeightParams,
) => LayoutBodyWithinMaxHeightResult;

/** 並べ替え済みの順序を保ち、各列を上から詰める。 */
export function planLoanInspectionCardPlacements(params: {
  rows: readonly LoanInspectionTableRow[];
  columns: LoanInspectionCardColumns;
  cardsTop: number;
  cardsAreaHeight: number;
  padding: number;
  cardWidth: number;
  cardGap: number;
  numColumns: number;
  scale: number;
  layoutBodyWithinMaxHeight?: LayoutBodyWithinMaxHeightFn;
}): { placements: LoanInspectionCardPlacement[]; truncated: boolean; placedCount: number; totalRows: number } {
  const {
    rows, columns, cardsTop, cardsAreaHeight, padding, cardWidth, cardGap, numColumns, scale,
    layoutBodyWithinMaxHeight = defaultLayoutBodyWithinMaxHeight,
  } = params;
  const cards = rows.map((row) => ({
    row,
    ...layoutBodyWithinMaxHeight({
      entries: parseRowInstrumentEntries(row, columns),
      maxWidthPx: cardWidth - 2 * LOAN_INSPECTION_CARD_INNER_PAD_PX * scale,
      baseFontPx: 14 * scale,
      scale,
      maxHeight: cardsAreaHeight,
      namesStartY: LOAN_INSPECTION_NAMES_START_YPX * scale,
      bottomPad: LOAN_INSPECTION_CARD_BOTTOM_PAD_PX * scale,
    }),
  }));

  const columnsNeeded = (height: number): number => {
    let colCount = 1;
    let used = 0;
    for (const card of cards) {
      if (used > 0 && used + card.height > height) {
        colCount += 1;
        used = 0;
      }
      used += card.height + cardGap;
    }
    return colCount;
  };

  // 各列の最大高さを抑えつつ、収まらない倍率でも全件の座標を返す。
  let low = cards.reduce((max, card) => Math.max(max, card.height), 0);
  let high = Math.max(low, cards.reduce((sum, card) => sum + card.height + cardGap, 0));
  while (high - low > 0.5) {
    const middle = (high + low) / 2;
    if (columnsNeeded(middle) <= numColumns) high = middle;
    else low = middle;
  }
  let col = 0;
  let used = 0;
  const placements = cards.map((card) => {
    if (used > 0 && used + card.height > high) {
      col += 1;
      used = 0;
    }
    const placement = { ...card, col, width: cardWidth, x: padding + col * (cardWidth + cardGap), y: cardsTop + used };
    used += card.height + cardGap;
    return placement;
  });
  const truncated = placements.some((card) => card.y + card.height > cardsTop + cardsAreaHeight);
  return { placements, truncated, placedCount: placements.length, totalRows: rows.length };
}
