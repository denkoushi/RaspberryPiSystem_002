import { drawRaster } from '../../../signage/raster/raster.js';

import type { RenderConfig, RenderOutput, TableVisualizationData, VisualizationData } from '../../visualization.types.js';
import { createMd3Tokens } from '../../renderers/_design-system/index.js';
import { planLoanInspectionCardPlacements, type LoanInspectionCardColumns, type LayoutBodyWithinMaxHeightFn } from './card-layout.js';
import { dark, darkBackground, darkDefs, darkFont, darkSplitPane, darkText, fitDarkTextSize } from '../signage-dark.js';
import { resolveLoanInspectionCardChrome } from './card-palette.js';
import { buildLoanInspectionCardSvgFragment } from './card-svg.js';
import { sortLoanInspectionRowsForDisplay } from './row-priority.js';
import type { LoanInspectionTableRow } from './display.types.js';

type LoanInspectionMetadata = {
  sectionEquals?: string;
  targetDate?: string;
  totalUsers?: number;
  inspectedUsers?: number;
  error?: string;
};

function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function buildMessageSvg(message: string, width: number, height: number, split: boolean): string {
  return `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg" font-family="${darkFont}">
    ${darkDefs()}${split ? '' : darkBackground()}
    ${darkText(message, width / 2, height / 2, Math.max(24, width / 40), dark.ink, 600, 'middle')}
  </svg>`;
}

export type LoanInspectionBoardRenderParams = {
  data: VisualizationData;
  config: RenderConfig;
  defaultTitle: string;
  errorPrefix: string;
  activeCountColumn: string;
  returnedCountColumn: string;
  columns: LoanInspectionCardColumns;
  numColumns?: number;
  /** 2分割の中で使う列数。指定すると、全画面の吊具と同じ大きさの文字から始めて入る大きさまで縮める。 */
  splitNumColumns?: number;
  sortOptions?: {
    employeeNameColumn?: string;
    inspectionCountColumn?: string;
  };
  layoutBodyWithinMaxHeight?: LayoutBodyWithinMaxHeightFn;
  resolveHasVisibleLoanState?: (
    row: LoanInspectionTableRow,
    counts: { activeLoanCount: number; returnedLoanCount: number },
    context: { inspectionCountColumn?: string },
  ) => boolean;
};

export async function renderLoanInspectionBoard(params: LoanInspectionBoardRenderParams): Promise<RenderOutput> {
  const {
    data,
    config,
    defaultTitle,
    errorPrefix,
    activeCountColumn,
    returnedCountColumn,
    columns,
    numColumns: fullNumColumns = 3,
    splitNumColumns,
    sortOptions,
    layoutBodyWithinMaxHeight,
    resolveHasVisibleLoanState,
  } = params;

  const { width, height } = config;
  const split = darkSplitPane in config;
  const numColumns = split && splitNumColumns ? splitNumColumns : fullNumColumns;
  const rasterize = async (svg: string): Promise<RenderOutput> => {
    return split
      ? { buffer: await drawRaster({ svg, format: 'png' }), contentType: 'image/png' }
      : { buffer: await drawRaster({ svg, format: 'jpeg', quality: 90 }), contentType: 'image/jpeg' };
  };

  if (data.kind !== 'table') {
    return rasterize(buildMessageSvg('可視化データが不正です', width, height, split));
  }

  const table = data as TableVisualizationData;
  const metadata = (table.metadata ?? {}) as LoanInspectionMetadata;
  if (metadata.error) {
    return rasterize(buildMessageSvg(`${errorPrefix}: ${metadata.error}`, width, height, split));
  }

  const title = (config.title ?? defaultTitle).replace('（点検可視化）', '').trim();
  const t = createMd3Tokens({ width, height });
  const compact = width < height * 1.3;
  const scale = Math.min(width / (compact ? 954 : 1920), height / (split ? 1032 : 1080));
  const padding = (compact ? 24 : 64) * scale;
  const targetDate = typeof metadata.targetDate === 'string' ? metadata.targetDate : '-';
  const titleFontSize = (compact ? 40 : 60) * scale;
  const dateFontSize = (compact ? 24 : 30) * scale;
  const headerBaselineY = (split ? 56 : compact ? 64 : 112) * scale;
  const cardsTop = (split ? 84 : compact ? 96 : 168) * scale;
  const cardsAreaHeight = height - cardsTop - (compact ? 20 * scale : padding);
  const cardGap = 14 * scale;
  const cardsAreaWidth = width - padding * 2;
  const hasVisibleLoanStateOf = (row: LoanInspectionTableRow): boolean => {
    const activeLoanCount = toNumber(row[activeCountColumn], 0);
    const returnedLoanCount = toNumber(row[returnedCountColumn], 0);
    return resolveHasVisibleLoanState
      ? resolveHasVisibleLoanState(
          row,
          { activeLoanCount, returnedLoanCount },
          { inspectionCountColumn: sortOptions?.inspectionCountColumn },
        )
      : activeLoanCount > 0 || returnedLoanCount > 0;
  };
  // 使っていない人(表示する状態が無い人)は出さない。
  const sortedRows = sortLoanInspectionRowsForDisplay(
    ((table.rows ?? []) as readonly LoanInspectionTableRow[]).filter(hasVisibleLoanStateOf),
    activeCountColumn,
    sortOptions,
  );
  let columnCount = numColumns;
  let cardScale = (split && splitNumColumns ? 1.3 : numColumns === 4 ? 1.35 : 1.1) * scale;
  const planAtScale = () => planLoanInspectionCardPlacements({
    rows: sortedRows,
    columns,
    cardsTop,
    cardsAreaHeight,
    padding,
    cardWidth: Math.max(1, (cardsAreaWidth - cardGap * (columnCount - 1)) / columnCount),
    cardGap,
    numColumns: columnCount,
    scale: cardScale,
    layoutBodyWithinMaxHeight,
  });
  let plan = planAtScale();
  const minCardScale = 0.6 * scale;
  const shrinkTo = (minimumScale: number) => {
    while (cardScale > minimumScale && plan.truncated) {
      cardScale = Math.max(minimumScale, cardScale - 0.02 * scale);
      plan = planAtScale();
    }
  };
  shrinkTo(minCardScale);
  if (plan.truncated) {
    // カードの設計上の最小幅を、通常の下限倍率で確保する。
    const minCardWidth = 240 * minCardScale;
    const maxColumns = Math.max(numColumns, Math.min(
      sortedRows.length,
      Math.floor((cardsAreaWidth + cardGap) / (minCardWidth + cardGap)),
    ));
    for (columnCount = numColumns + 1; columnCount <= maxColumns; columnCount += 1) {
      cardScale = scale;
      plan = planAtScale();
      shrinkTo(minCardScale);
      if (!plan.truncated) break;
    }
    if (plan.truncated) {
      let best: { scale: number; plan: typeof plan } | undefined;
      for (columnCount = numColumns; columnCount <= maxColumns; columnCount += 1) {
        cardScale = minCardScale;
        plan = planAtScale();
        shrinkTo(0.4 * scale);
        if (!plan.truncated && (!best || cardScale > best.scale)) {
          best = { scale: cardScale, plan };
        }
      }
      if (best) {
        cardScale = best.scale;
        plan = best.plan;
      }
    }
  }
  const cardsSvg = plan.placements
    .map((p) => {
      const { x, y, width: cardWidth, height: cardHeight, bodyLines } = p;
      const row = p.row;
      const employeeName = String(row['従業員名'] ?? '-');
      const activeLoanCount = toNumber(row[activeCountColumn], 0);
      const returnedLoanCount = toNumber(row[returnedCountColumn], 0);
      const hasVisibleLoanState = hasVisibleLoanStateOf(row);
      const chrome = resolveLoanInspectionCardChrome(t, hasVisibleLoanState);
      return buildLoanInspectionCardSvgFragment({
        x,
        y,
        cardWidth,
        cardHeight,
        scale: cardScale,
        t,
        chrome,
        employeeName,
        activeLoanCount,
        returnedLoanCount,
        bodyLines,
      });
    })
    .join('\n');
  const emptyMessage = sortedRows.length === 0
    ? darkText('対象従業員がありません', padding, cardsTop + 34 * scale, 18 * scale, dark.sub)
    : '';
  const clippedCount = plan.truncated
    ? plan.placements.filter((card) => card.y + card.height > height).length
    : 0;
  const overflowMessage = clippedCount > 0
    ? `<g stroke="${dark.bg}" stroke-width="${3 * scale}" paint-order="stroke">${darkText(
      `以降 ${clippedCount} 名は1画面に収まりません`, width - padding, height - 6 * scale, 16 * scale, dark.amber, 600, 'end',
    )}</g>`
    : '';
  const dateWidth = dateFontSize * targetDate.length;
  return rasterize(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg" font-family="${darkFont}">
    ${darkDefs()}${split ? '' : darkBackground()}
    ${darkText(title, padding, headerBaselineY, fitDarkTextSize(title, width - padding * 2 - dateWidth, titleFontSize), dark.ink, 700)}
    ${darkText(targetDate, width - padding, headerBaselineY, dateFontSize, dark.sub, 500, 'end')}
    ${cardsSvg}
    ${emptyMessage}
    ${overflowMessage}
  </svg>`);
}
