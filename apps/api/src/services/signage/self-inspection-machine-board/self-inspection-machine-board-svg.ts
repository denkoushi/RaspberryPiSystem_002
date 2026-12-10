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
  toHalfWidthMachineName,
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
  const displayName = toHalfWidthMachineName((resource as ResourceWithDisplayName).resourceDisplayName ?? '');
  return displayName || '名称未登録';
}

const TINT_BY_STATUS: Partial<Record<BoardStatus, DarkTint>> = {
  pass: 'green', completed: 'green', pending: 'violet', review_pending: 'violet',
  rejected: 'red', in_progress: 'amber',
};

/** 品名の行に機械名が並ばないとき、品名の下の行に足す高さ(設計 px)。 */
const MACHINE_LINE_EXTRA = 32;

function cardMachineText(card: SelfInspectionMachineBoardPartItem, fallback: string): string {
  return toHalfWidthMachineName(card.normalizedMachineName ?? card.machineName ?? fallback);
}

/** 品名と機械名が1行に並ぶか。標準は 32px/24px、dense は 26px/20px。 */
function machineFitsOnPartRow(card: SelfInspectionMachineBoardPartItem, fallback: string, width: number, dense: boolean): boolean {
  const machine = cardMachineText(card, fallback);
  if (!machine) return true;
  const partSize = dense ? 26 : 32;
  const machineSize = dense ? 20 : 24;
  return estimateTextWidth(card.fhinmei, partSize) * 1.06 + 20 + estimateTextWidth(machine, machineSize) * 1.06 <= width;
}

/** 工程の機械名を2列で省略せずに置けるか。置けない機械名があるカードは1列にする。 */
function resourceColumns(card: SelfInspectionMachineBoardPartItem, cardWidth: number, dense: boolean): 1 | 2 {
  const inner = cardWidth - (dense ? 46 : 64);
  const colWidth = (inner - (dense ? 32 : 56)) / 2;
  const nameBase = dense ? 22 : 32;
  const countSize = dense ? 26 : 36;
  return cardResources(card).every((resource) => estimateTextWidth(resourceDisplayName(resource), nameBase) * 1.06
    <= colWidth - estimateTextWidth(resource.progressLabel, countSize) * 1.1 - 16) ? 2 : 1;
}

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
  /** カード上端から資源行までの設計 px(同じ段のカードでそろえる)。区切り線はその少し上。 */
  header: number;
  /** 機械名を品名の下の行に出す(設計倍率で品名と並ばない)。 */
  machineBelow: boolean;
  /** 工程を並べる列の数。 */
  columns: 1 | 2;
}): string {
  const { card, x, y, width, height, dense, scale } = args;
  const status = normalizeStatus(card.outcome ?? card.status);
  const color = statusColor(status);
  const label = statusLabel(status);
  const resources = cardResources(card);
  const left = x + (dense ? 24 : 32);
  const right = x + width - (dense ? 22 : 32);
  const firstY = y + (dense ? 50 : 66) * scale;
  const secondY = y + (dense ? 88 : 112) * scale;
  const thirdY = secondY + (dense ? 26 : MACHINE_LINE_EXTRA) * scale;
  const dividerY = y + (args.header - (dense ? 22 : 14)) * scale;
  const badgeSize = (dense ? 19 : 24) * scale;
  const badgeWidth = estimateTextWidth(label, badgeSize) + badgeSize * 1.4;
  const badgeHeight = badgeSize * 1.75;
  const badgeCenterY = firstY - badgeSize * 0.7;
  const date = card.updatedAt instanceof Date && !Number.isNaN(card.updatedAt.getTime()) ? card.updatedAt : args.updatedAt;
  const dateText = formatUpdatedAt(date);
  const dateSize = (dense ? 19 : 24) * scale;
  const dateRight = right - badgeWidth - (dense ? 12 : 18) * scale;
  const continuation = card.isContinuation && card.continuationIndex != null && card.continuationCount != null
    ? `続き ${card.continuationIndex}/${card.continuationCount}`
    : '';
  const continuationSize = (dense ? 19 : 22) * scale;
  const gap = (dense ? 14 : 24) * scale;
  const continuationWidth = continuation ? estimateTextWidth(continuation, continuationSize) * 1.08 + gap : 0;
  const dateLeft = dateRight - estimateTextWidth(dateText, dateSize) * 1.08;
  const seibanSize = fitDarkTextSize(card.fseiban, (dateLeft - left - continuationWidth - gap) / 1.12, (dense ? 34 : 44) * scale);
  const continuationX = left + estimateTextWidth(card.fseiban, seibanSize) * 1.12 + gap;

  const machine = cardMachineText(card, args.machineName);
  const partBaseSize = (dense ? 26 : 32) * scale;
  const machineSize = (dense ? 20 : 24) * scale;
  const sameRow = !machine || !args.machineBelow;
  const partWidth = sameRow && machine
    ? right - left - estimateTextWidth(machine, machineSize) * 1.06 - 20 * scale
    : right - left;
  const partSize = fitDarkTextSize(card.fhinmei, partWidth, partBaseSize);

  const rowHeight = SELF_INSPECTION_SIGNAGE_CARD_LAYOUT[dense ? 'dense' : 'standard'].resourceRow * scale;
  const { columns } = args;
  const resourceRows = Math.ceil(resources.length / columns);
  const top = dividerY + Math.max(0, (y + height - dividerY - rowHeight * resourceRows) / 2);
  const colGap = (dense ? 32 : 56) * scale;
  const colWidth = columns === 2 ? (right - left - colGap) / 2 : right - left;
  const nameBase = (dense ? 22 : 32) * scale;
  const countSize = (dense ? 26 : 36) * scale;

  const rows = resources.map((resource, i) => {
    const colLeft = left + (i % columns) * (colWidth + colGap);
    const colRight = colLeft + colWidth;
    const rowY = top + rowHeight * (Math.floor(i / columns) + 0.5);
    const baseline = rowY + countSize * 0.32;
    const complete = resource.requiredEntryCount > 0 && resource.confirmedEntryCount >= resource.requiredEntryCount;
    const countColor = complete ? dark.green : resource.confirmedEntryCount > 0 ? dark.amber : dark.sub;
    const nameWidth = colWidth - estimateTextWidth(resource.progressLabel, countSize) * 1.1 - 16 * scale;
    // 機械名は省略しない。1列でも入らないときだけ入る大きさまで縮める。
    const name = resourceDisplayName(resource);
    return darkText(name, colLeft, baseline, fitDarkTextSize(name, nameWidth / 1.06, nameBase)) +
      darkText(resource.progressLabel, colRight, baseline, countSize, countColor, 700, 'end');
  }).join('');

  return `<g data-simb-card="true">
    ${darkCard(x, y, width, height, dense ? 20 : 24, TINT_BY_STATUS[status])}
    ${darkText(card.fseiban, left, firstY, seibanSize, dark.ink, 700)}
    ${continuation ? darkText(continuation, continuationX, firstY, continuationSize, dark.amber, 700) : ''}
    ${darkText(dateText, dateRight, badgeCenterY + dateSize * 0.36, dateSize, dark.sub, 400, 'end')}
    <rect x="${right - badgeWidth}" y="${badgeCenterY - badgeHeight / 2}" width="${badgeWidth}" height="${badgeHeight}" rx="${badgeHeight / 2}" fill="${color}" fill-opacity="0.16" stroke="${color}" stroke-opacity="0.55"/>
    ${darkText(label, right - badgeWidth / 2, badgeCenterY + badgeSize * 0.36, badgeSize, color, 700, 'middle')}
    ${darkText(card.fhinmei, left, secondY, partSize, dark.ink, 500)}
    ${machine ? darkText(machine, right, sameRow ? secondY : thirdY, machineSize, dark.sub, 500, 'end') : ''}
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

  const dense = args.dense ?? false;
  const rowHeaders = rows.map((row) => header + (row.some((card) => !machineFitsOnPartRow(
    card, args.machineName, (cardWidth - (dense ? 46 : 64)), dense,
  )) ? (dense ? 26 : MACHINE_LINE_EXTRA) : 0));
  const available = Math.max(1, bodyHeight - Math.max(0, rows.length - 1) * gap);
  const rowHeight = (row: SelfInspectionMachineBoardPartItem[], i: number, columnsOf: (card: SelfInspectionMachineBoardPartItem) => 1 | 2) =>
    rowHeaders[i]! + resourceRow * Math.max(...row.map((card) => Math.ceil(countSelfInspectionMachineBoardCardResources(card) / columnsOf(card))));
  // 長い機械名のカードは1列にするが、それでページ全体が縮むなら、その段は2列のまま名前だけを縮める。
  const twoColumnHeights = rows.map((row, i) => rowHeight(row, i, () => 2));
  let spare = available - twoColumnHeights.reduce((sum, h) => sum + h, 0);
  const rowColumns = rows.map((row, i) => {
    const wanted = rowHeight(row, i, (card) => resourceColumns(card, cardWidth, dense));
    if (wanted - twoColumnHeights[i]! <= spare) {
      spare -= wanted - twoColumnHeights[i]!;
      return (card: SelfInspectionMachineBoardPartItem) => resourceColumns(card, cardWidth, dense);
    }
    return () => 2 as const;
  });
  const naturalHeights = rows.map((row, i) => rowHeight(row, i, rowColumns[i]!));
  const total = naturalHeights.reduce((sum, rowHeight) => sum + rowHeight, 0);
  const cardScale = total > available ? available / total : 1;
  const extra = rows.length === 3 ? Math.max(0, available - total) / rows.length : 0;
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
      header: rowHeaders[i]!,
      machineBelow: !machineFitsOnPartRow(card, args.machineName, cardWidth - (dense ? 46 : 64), dense),
      columns: rowColumns[i]!(card),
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
