import type {
  SelfInspectionMachineBoardDetailPage,
  SelfInspectionMachineBoardPartItem,
  SelfInspectionMachineBoardPartStatus,
  SelfInspectionMachineBoardResourceProgress,
  SelfInspectionMachineBoardSummaryPage,
} from '../../part-measurement/self-inspection-machine-board.types.js';
import type { SelfInspectionMachineBoardOutcomeStatus } from '../../part-measurement/self-inspection-machine-board-outcome.js';
import {
  buildSelfInspectionMachineBoardPageCapNotes,
  formatUpdatedAt,
  statusColor,
  statusLabel,
  truncateTextToWidth,
} from './self-inspection-machine-board-format.js';
import {
  SELF_INSPECTION_SIGNAGE_BODY_TOP,
  SELF_INSPECTION_SIGNAGE_BOTTOM_PAD,
  SELF_INSPECTION_SIGNAGE_CARD_LAYOUT,
} from './layout-contracts.js';
import {
  countSelfInspectionMachineBoardCardResources,
  flattenSummaryPageParts,
} from './self-inspection-machine-board-layout.js';
import {
  dark, darkBackground, darkCard, darkDefs, darkFont, darkText, fitDarkTextSize, type DarkTint,
} from '../../visualization/shared/signage-dark.js';
import { estimateTextWidth } from '../../visualization/shared/loan-inspection-card/instrument-name-text.js';

type BoardStatus = SelfInspectionMachineBoardPartStatus | SelfInspectionMachineBoardOutcomeStatus;

/** 第1波の型へ後続で追加される表示名を、型所有範囲外でも先行参照する。 */
type ResourceWithDisplayName = SelfInspectionMachineBoardResourceProgress & {
  resourceDisplayName?: string;
};

function normalizeStatus(status: BoardStatus | undefined): BoardStatus {
  return status ?? 'not_started';
}

function cardResources(card: SelfInspectionMachineBoardPartItem): SelfInspectionMachineBoardResourceProgress[] {
  if (card.resources && card.resources.length > 0) {
    return card.resources;
  }

  const resourceCds = card.resourceCds && card.resourceCds.length > 0 ? card.resourceCds : ['—'];
  return resourceCds.map((resourceCd, index) => ({
    resourceCd,
    confirmedEntryCount: index === 0 ? card.completedEntryCount : 0,
    completedEntryCount: index === 0 ? card.completedEntryCount : 0,
    requiredEntryCount: index === 0 ? card.requiredEntryCount : 0,
    progressLabel: index === 0 ? card.progressLabel : '0/0',
    status: 'not_started',
    outcome: 'not_started',
    scheduleRowIds: card.scheduleRowIds ?? [card.scheduleRowId],
  }));
}

function resourceDisplayName(resource: SelfInspectionMachineBoardResourceProgress): string {
  const displayName = (resource as ResourceWithDisplayName).resourceDisplayName?.trim();
  return displayName || '名称未登録';
}

const TINT_BY_STATUS: Partial<Record<BoardStatus, DarkTint>> = {
  pass: 'green', completed: 'green', pending: 'violet', review_pending: 'violet',
  rejected: 'red', in_progress: 'amber',
};

function buildCardSvg(args: {
  card: SelfInspectionMachineBoardPartItem;
  machineName: string;
  updatedAt: Date;
  x: number;
  y: number;
  width: number;
  height: number;
  dense: boolean;
  scale: number;
}): string {
  const { card, x, y, width, height, dense, scale } = args;
  const status = normalizeStatus(card.outcome ?? card.status);
  const color = statusColor(status);
  const label = statusLabel(status);
  const resources = cardResources(card);
  const left = x + (dense ? 24 : 32);
  const right = x + width - (dense ? 22 : 32);
  const firstY = y + (dense ? 48 : 62) * scale;
  const secondY = y + (dense ? 88 : 112) * scale;
  const dividerY = y + (dense ? 104 : 136) * scale;
  const badgeSize = (dense ? 19 : 22) * scale;
  const badgeWidth = estimateTextWidth(label, badgeSize) + badgeSize * 1.4;
  const badgeHeight = badgeSize * 1.75;
  const badgeCenterY = firstY - badgeSize * 0.55;
  const date = card.updatedAt instanceof Date && !Number.isNaN(card.updatedAt.getTime()) ? card.updatedAt : args.updatedAt;
  const dateText = formatUpdatedAt(date);
  const dateSize = (dense ? 19 : 24) * scale;
  const dateRight = dense ? right : right - badgeWidth - 20 * scale;
  const continuation = card.isContinuation && card.continuationIndex != null && card.continuationCount != null
    ? `続き ${card.continuationIndex}/${card.continuationCount}`
    : '';
  const continuationSize = (dense ? 19 : 22) * scale;
  const gap = (dense ? 14 : 24) * scale;
  const continuationWidth = continuation ? estimateTextWidth(continuation, continuationSize) * 1.08 + gap : 0;
  const firstRowLimit = dense ? right - badgeWidth : dateRight - estimateTextWidth(dateText, dateSize) * 1.08;
  const seibanSize = fitDarkTextSize(card.fseiban, (firstRowLimit - left - continuationWidth) * 0.48, (dense ? 34 : 44) * scale);
  const continuationX = left + estimateTextWidth(card.fseiban, seibanSize) * 1.12 + gap;
  const machineX = continuationX + continuationWidth;
  const machine = card.normalizedMachineName ?? card.machineName ?? args.machineName;
  const machineSize = fitDarkTextSize(machine, firstRowLimit - machineX - gap, (dense ? 20 : 24) * scale);
  const partWidth = dense ? dateRight - estimateTextWidth(dateText, dateSize) * 1.08 - gap - left : right - left;
  const partSize = fitDarkTextSize(card.fhinmei, partWidth, (dense ? 26 : 32) * scale);

  const rowHeight = SELF_INSPECTION_SIGNAGE_CARD_LAYOUT[dense ? 'dense' : 'standard'].resourceRow * scale;
  const top = dividerY + Math.max(0, (y + height - dividerY - rowHeight * resources.length) / 2);
  const barX = x + width * (dense ? 0.36 : 0.42);
  const barH = (dense ? 8 : 10) * scale;
  const countSize = (dense ? 26 : 36) * scale;
  const barW = Math.max(0, right - barX - Math.max(
    (dense ? 82 : 118) * scale,
    ...resources.map((resource) => estimateTextWidth(resource.progressLabel, countSize) * 1.1 + gap),
  ));

  const rows = resources.map((resource, i) => {
    const rowY = top + rowHeight * (i + 0.5);
    const barY = rowY - barH / 2;
    const size = (dense ? 22 : 30) * scale;
    const complete = resource.requiredEntryCount > 0 && resource.confirmedEntryCount >= resource.requiredEntryCount;
    const fill = complete ? dark.green : dark.amber;
    const ratio = resource.requiredEntryCount > 0
      ? Math.min(1, Math.max(0, resource.confirmedEntryCount / resource.requiredEntryCount))
      : 0;
    return darkText(truncateTextToWidth(resourceDisplayName(resource), barX - left - gap, size), left, rowY + size * 0.32, size) +
      `<rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="${barH / 2}" fill="#ffffff" fill-opacity="0.08"/>` +
      (ratio > 0 ? `<rect x="${barX}" y="${barY}" width="${barW * ratio}" height="${barH}" rx="${barH / 2}" fill="${fill}"/>` : '') +
      darkText(resource.progressLabel, right, rowY + countSize * 0.32, countSize, complete ? dark.green : dark.ink, 700, 'end');
  }).join('');

  return `<g data-simb-card="true">
    ${darkCard(x, y, width, height, dense ? 20 : 24, TINT_BY_STATUS[status])}
    ${darkText(card.fseiban, left, firstY, seibanSize, dark.ink, 700)}
    ${continuation ? darkText(continuation, continuationX, firstY, continuationSize, dark.amber, 700) : ''}
    ${darkText(machine, machineX, firstY, machineSize, dark.sub, 500)}
    <rect x="${right - badgeWidth}" y="${badgeCenterY - badgeHeight / 2}" width="${badgeWidth}" height="${badgeHeight}" rx="${badgeHeight / 2}" fill="${color}" fill-opacity="0.16" stroke="${color}" stroke-opacity="0.55"/>
    ${darkText(label, right - badgeWidth / 2, badgeCenterY + badgeSize * 0.36, badgeSize, color, 700, 'middle')}
    ${darkText(dateText, dateRight, dense ? secondY : firstY, dateSize, dark.sub, 400, 'end')}
    ${darkText(card.fhinmei, left, secondY, partSize, dark.ink, 500)}
    <line x1="${left}" y1="${dividerY}" x2="${right}" y2="${dividerY}" stroke="#ffffff" stroke-opacity="0.08"/>
    ${rows}
  </g>`;
}

function buildDetailCard(page: SelfInspectionMachineBoardDetailPage): SelfInspectionMachineBoardPartItem {
  const outcome =
    page.status === 'completed'
      ? 'pass'
      : page.status === 'review_pending'
        ? 'pending'
        : page.status;
  return {
    scheduleRowId: `${page.fseiban}::${page.fhincd}`,
    fseiban: page.fseiban,
    productNo: '',
    fhincd: page.fhincd,
    fhinmei: page.fhinmei,
    status: page.status,
    completedEntryCount: 0,
    requiredEntryCount: 1,
    progressLabel: page.progressLabel,
    dueDate: null,
    isScheduled: false,
    machineName: page.machineName,
    normalizedMachineName: page.machineName,
    outcome,
    resources: [],
  };
}

function buildPageSvg(args: {
  machineName: string;
  updatedAt: Date;
  pageIndex: number;
  pageCount: number;
  cards: SelfInspectionMachineBoardPartItem[];
  dense?: boolean;
  capNote?: string;
  width: number;
  height: number;
}): string {
  const width = 1920;
  const height = args.height * width / args.width;
  const pad = 64;
  const bodyTop = SELF_INSPECTION_SIGNAGE_BODY_TOP;
  const bodyHeight = Math.max(1, height - bodyTop - SELF_INSPECTION_SIGNAGE_BOTTOM_PAD);
  const { columns, gap, header, resourceRow } = SELF_INSPECTION_SIGNAGE_CARD_LAYOUT[args.dense ? 'dense' : 'standard'];
  const cardWidth = (width - 2 * pad - gap * (columns - 1)) / columns;
  const rows: SelfInspectionMachineBoardPartItem[][] = [];
  for (let i = 0; i < args.cards.length; i += columns) rows.push(args.cards.slice(i, i + columns));

  const naturalHeights = rows.map((row) => header + resourceRow * Math.max(...row.map(countSelfInspectionMachineBoardCardResources)));
  const available = Math.max(1, bodyHeight - Math.max(0, rows.length - 1) * gap);
  const total = naturalHeights.reduce((sum, rowHeight) => sum + rowHeight, 0);
  const cardScale = total > available ? available / total : 1;
  const extra = !args.dense && rows.length === 3 ? Math.max(0, available - total) / rows.length : 0;
  let y = bodyTop;
  const cardsSvg = rows.map((row, i) => {
    const rowHeight = naturalHeights[i]! * cardScale + extra;
    const svg = row.map((card, column) => buildCardSvg({
      card,
      machineName: args.machineName,
      updatedAt: args.updatedAt,
      x: pad + column * (cardWidth + gap),
      y,
      width: cardWidth,
      height: rowHeight,
      dense: args.dense ?? false,
      scale: cardScale,
    })).join('');
    y += rowHeight + gap;
    return svg;
  }).join('');
  const title = '自主検査 部品別進捗';
  const pageLabel = args.pageCount > 0 ? `${args.pageIndex + 1} / ${args.pageCount}` : '0 / 0';
  const pageText = pageLabel + (args.capNote ?? '');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${args.width}" height="${args.height}" viewBox="0 0 ${width} ${height}" font-family="${darkFont}">
    ${darkDefs()}${darkBackground()}
    ${darkText(title, pad, 112, 60, dark.ink, 700)}
    ${darkText(pageText, width - pad, 108, fitDarkTextSize(pageText, width - 2 * pad - estimateTextWidth(title, 60) - 40, 30), dark.sub, 500, 'end')}
    ${cardsSvg || darkText('対象部品がありません', pad, bodyTop + 32, 24, dark.sub)}
  </svg>`;
}

export function buildDenseSelfInspectionMachineBoardSvg(
  page: SelfInspectionMachineBoardSummaryPage,
  width: number,
  height: number,
): string {
  return buildSummarySvg(page, width, height, true);
}

export function buildSelfInspectionMachineBoardSummarySvg(
  page: SelfInspectionMachineBoardSummaryPage,
  width: number,
  height: number
): string {
  return buildSummarySvg(page, width, height, false);
}

function buildSummarySvg(page: SelfInspectionMachineBoardSummaryPage, width: number, height: number, dense: boolean): string {
  return buildPageSvg({
    machineName: page.machineName,
    updatedAt: page.updatedAt,
    pageIndex: page.pageIndex,
    pageCount: page.pageCount,
    cards: flattenSummaryPageParts(page),
    dense,
    capNote: buildSelfInspectionMachineBoardPageCapNotes(page),
    width,
    height,
  });
}

/** 旧 VM の detail 入力もカード一枚へ変換し、詳細ヒートストリップは描画しない。 */
export function buildSelfInspectionMachineBoardDetailSvg(
  page: SelfInspectionMachineBoardDetailPage,
  width: number,
  height: number
): string {
  return buildPageSvg({
    machineName: page.machineName,
    updatedAt: page.updatedAt,
    pageIndex: page.pageIndex,
    pageCount: page.pageCount,
    cards: [buildDetailCard(page)],
    capNote: buildSelfInspectionMachineBoardPageCapNotes(page),
    width,
    height,
  });
}

export function buildSelfInspectionMachineBoardSvg(
  page: SelfInspectionMachineBoardSummaryPage | SelfInspectionMachineBoardDetailPage,
  width: number,
  height: number
): string {
  if (page.kind === 'detail') {
    return buildSelfInspectionMachineBoardDetailSvg(page, width, height);
  }
  return buildSelfInspectionMachineBoardSummarySvg(page, width, height);
}
