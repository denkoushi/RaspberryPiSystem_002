import type {
  SelfInspectionMachineBoardDetailPage,
  SelfInspectionMachineBoardPartItem,
  SelfInspectionMachineBoardPartStatus,
  SelfInspectionMachineBoardEntryProgress,
  SelfInspectionMachineBoardResourceProgress,
  SelfInspectionMachineBoardSummaryPage,
} from '../../part-measurement/self-inspection-machine-board.types.js';
import type { SelfInspectionMachineBoardOutcomeStatus } from '../../part-measurement/self-inspection-machine-board-outcome.js';
import {
  buildSelfInspectionMachineBoardPageCapNotes,
  statusLabel,
  toHalfWidthMachineName,
} from './self-inspection-machine-board-format.js';
import {
  SELF_INSPECTION_SIGNAGE_LIST,
  computeSelfInspectionSignageCardHeight,
} from './layout-contracts.js';
import {
  countSelfInspectionMachineBoardCardResources,
  flattenSummaryPageParts,
} from './self-inspection-machine-board-layout.js';
import {
  dark, darkBackground, darkDefs, darkFont, darkText, fitDarkTextSize,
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

/** 完了(合格)カードの文字色。 */
const DONE_INK = '#7d8895';
const FULL_GREEN = '#1f9d63';
const PAGE_INK = '#9fb0bf';
const MACHINE_INK = '#9aa6b2';
/** 太字の幅の見積もりに足す余裕。 */
const BOLD_MARGIN = 1.12;

function cardMachineText(card: SelfInspectionMachineBoardPartItem, fallback: string): string {
  return toHalfWidthMachineName(card.normalizedMachineName ?? card.machineName ?? fallback);
}

function isDone(status: BoardStatus): boolean {
  return status === 'pass' || status === 'completed';
}

/** right はバッジの右端。検査対象外のときは同じ位置に文字だけを表示する。 */
function countBadge(
  prefix: '測' | '検',
  progress: SelfInspectionMachineBoardEntryProgress | undefined,
  right: number,
  centerY: number,
): { svg: string; width: number } {
  const size = 24;
  const prefixSize = 19;
  const padX = 12;
  const height = 34;
  const label = progress ? `${progress.confirmedEntryCount}/${progress.requiredEntryCount}` : '−';
  const labelWidth = estimateTextWidth(progress ? label : '0/0', size) * 1.04;
  const width = prefixSize + 5 + labelWidth + 2 * padX;
  const x = right - width;
  const full = progress && progress.requiredEntryCount > 0 &&
    progress.confirmedEntryCount >= progress.requiredEntryCount;
  const ink = full ? '#ffffff' : progress ? dark.ink : dark.sub;
  const baseline = centerY + size * 0.35;
  const background = progress
    ? `<rect x="${x}" y="${centerY - height / 2}" width="${width}" height="${height}" rx="${height / 2}" fill="${full ? FULL_GREEN : '#ffffff'}"${full ? '' : ' fill-opacity="0.16"'}/>`
    : '';
  return {
    width,
    svg: background +
      darkText(prefix, x + padX, baseline, prefixSize, ink, 700) +
      darkText(label, x + padX + prefixSize + 5 + labelWidth / 2, baseline, size, ink, 700, 'middle'),
  };
}

function buildCardSvg(card: SelfInspectionMachineBoardPartItem, machineName: string, y: number): { svg: string; height: number } {
  const list = SELF_INSPECTION_SIGNAGE_LIST;
  const status = normalizeStatus(card.outcome ?? card.status);
  const done = isDone(status);
  const rejected = status === 'rejected';
  const ink = done ? DONE_INK : dark.ink;
  const resources = cardResources(card);
  const height = computeSelfInspectionSignageCardHeight(countSelfInspectionMachineBoardCardResources(card));
  const gap = list.columnGap;
  const x = list.padX;
  const cardWidth = 1920 - 2 * list.padX;
  const left = x + list.cardPadX;
  const nameX = left + list.columns.seiban + gap;
  const resX = nameX + list.columns.name + gap;
  const statusX = x + cardWidth - list.cardPadX - list.columns.status;
  const top = y + list.cardPadY;
  const firstBaseline = top + 29;
  const resWidth = statusX - gap - resX;

  const seibanSize = fitDarkTextSize(card.fseiban, list.columns.seiban / BOLD_MARGIN, 30);
  const partSize = fitDarkTextSize(card.fhinmei, list.columns.name / 1.06, 28);
  const machine = cardMachineText(card, machineName);
  const machineSize = fitDarkTextSize(machine, list.columns.name / 1.06, 24);

  const cellWidth = (resWidth - gap) / 2;
  const resourcesSvg = resources.map((resource, i) => {
    const cellX = resX + (i % 2) * (cellWidth + gap);
    const rowTop = top + Math.floor(i / 2) * list.resourceLineHeight;
    const centerY = rowTop + 18.2;
    const right = cellX + cellWidth;
    const inspection = countBadge('検', resource.inspectorProgress, right, centerY);
    const measurement = countBadge('測', resource, right - inspection.width - 8, centerY);
    const name = resourceDisplayName(resource);
    const nameSize = fitDarkTextSize(name, (cellWidth - measurement.width - inspection.width - 18) / 1.06, 28);
    return darkText(name, cellX, rowTop + 29, nameSize, ink, 400) + measurement.svg + inspection.svg;
  }).join('');

  const svg = `<g data-simb-card="true">
    <rect x="${x + 0.5}" y="${y + 0.5}" width="${cardWidth - 1}" height="${height - 1}" rx="${list.cardRadius}" fill="#ffffff" fill-opacity="0.07"${rejected ? ` stroke="${dark.red}" stroke-opacity="0.7"` : ' stroke="#ffffff" stroke-opacity="0.1"'}/>
    ${darkText(card.fseiban, left, firstBaseline, seibanSize, ink, 700)}
    ${darkText(card.fhinmei, nameX, firstBaseline, partSize, ink, 400)}
    ${machine ? darkText(machine, nameX, firstBaseline + 32, machineSize, done ? DONE_INK : MACHINE_INK, 400) : ''}
    ${resourcesSvg}
    ${darkText(statusLabel(status), statusX, firstBaseline, 28, rejected ? dark.red : ink, 700)}
  </g>`;
  return { svg, height };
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
  pageIndex: number;
  pageCount: number;
  cards: SelfInspectionMachineBoardPartItem[];
  capNote?: string;
  width: number;
  height: number;
}): string {
  const list = SELF_INSPECTION_SIGNAGE_LIST;
  const width = 1920;
  const height = args.height * width / args.width;
  const bodyHeight = Math.max(1, height - list.bodyTop - list.padBottom);

  let y = 0;
  const cardsSvg = args.cards.map((card) => {
    const built = buildCardSvg(card, args.machineName, y);
    y += built.height + list.cardGap;
    return built.svg;
  }).join('');
  const usedHeight = Math.max(0, y - list.cardGap);
  // 1枚だけでも画面に入らないときは、はみ出す分を縮めて入れる。
  const scale = usedHeight > bodyHeight ? bodyHeight / usedHeight : 1;
  const cardsGroup = scale < 1
    ? `<g transform="translate(${list.padX} ${list.bodyTop}) scale(${scale}) translate(${-list.padX} 0)">${cardsSvg}</g>`
    : `<g transform="translate(0 ${list.bodyTop})">${cardsSvg}</g>`;

  const pageLabel = args.pageCount > 0 ? `${args.pageIndex + 1} / ${args.pageCount}` : '0 / 0';
  const pageText = pageLabel + (args.capNote ?? '');
  const pageSize = fitDarkTextSize(pageText, width - 2 * list.padX - 300, 28);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${args.width}" height="${args.height}" viewBox="0 0 ${width} ${height}" font-family="${darkFont}">
    ${darkDefs()}${darkBackground()}
    ${darkText('自主検査', list.padX, 72, 48, dark.ink, 800)}
    ${darkText(pageText, width - list.padX, 72, pageSize, PAGE_INK, 400, 'end')}
    ${cardsSvg ? cardsGroup : darkText('対象部品がありません', list.padX, list.bodyTop + 32, 24, dark.sub)}
  </svg>`;
}

export function buildSelfInspectionMachineBoardSummarySvg(
  page: SelfInspectionMachineBoardSummaryPage,
  width: number,
  height: number
): string {
  return buildPageSvg({
    machineName: page.machineName,
    pageIndex: page.pageIndex,
    pageCount: page.pageCount,
    cards: flattenSummaryPageParts(page),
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
