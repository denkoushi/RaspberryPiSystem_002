import { compareSelfInspectionMachineBoardOutcomeStatus } from '../../part-measurement/self-inspection-machine-board-aggregation.js';
import {
  DEFAULT_SELF_INSPECTION_MACHINE_BOARD_DETAIL_TOP_N,
  DEFAULT_SELF_INSPECTION_MACHINE_BOARD_PARTS_PER_PAGE,
  MAX_SELF_INSPECTION_MACHINE_BOARD_DETAIL_TOP_N,
  MAX_SELF_INSPECTION_MACHINE_BOARD_PARTS_PER_PAGE,
  SELF_INSPECTION_MACHINE_BOARD_COLUMNS,
  SELF_INSPECTION_MACHINE_BOARD_MAX_ROWS_PER_PAGE,
  SELF_INSPECTION_MACHINE_BOARD_MIN_RESOURCE_ROW_HEIGHT,
  SELF_INSPECTION_MACHINE_BOARD_PAGE_BODY_HEIGHT,
  SELF_INSPECTION_SIGNAGE_LIST,
  computeSelfInspectionSignageCardHeight,
} from './layout-contracts.js';
import type {
  SelfInspectionMachineBoardDetailPage,
  SelfInspectionMachineBoardPage,
  SelfInspectionMachineBoardPartItem,
  SelfInspectionMachineBoardResourceProgress,
  SelfInspectionMachineBoardSummaryPage,
} from '../../part-measurement/self-inspection-machine-board.types.js';
import {
  computeSelfInspectionMachineBoardCardHeight,
  countSelfInspectionMachineBoardCardResources,
  flattenSummaryPageParts,
  maxSelfInspectionMachineBoardResourcesPerCard,
} from './self-inspection-machine-board-layout.js';

export function sanitizeSelfInspectionMachineBoardPartsPerPage(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_SELF_INSPECTION_MACHINE_BOARD_PARTS_PER_PAGE;
  }
  const n = Math.floor(value);
  if (n < 1) {
    return 1;
  }
  if (n > MAX_SELF_INSPECTION_MACHINE_BOARD_PARTS_PER_PAGE) {
    return MAX_SELF_INSPECTION_MACHINE_BOARD_PARTS_PER_PAGE;
  }
  return n;
}

export function sanitizeSelfInspectionMachineBoardDetailTopN(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_SELF_INSPECTION_MACHINE_BOARD_DETAIL_TOP_N;
  }
  const n = Math.floor(value);
  if (n < 0) {
    return 0;
  }
  if (n > MAX_SELF_INSPECTION_MACHINE_BOARD_DETAIL_TOP_N) {
    return MAX_SELF_INSPECTION_MACHINE_BOARD_DETAIL_TOP_N;
  }
  return n;
}

export function summaryPartsPageCount(partCount: number, partsPerPage: number): number {
  if (partsPerPage < 1 || partCount <= 0) {
    return 0;
  }
  return Math.ceil(partCount / partsPerPage);
}

export function sliceFlatPartsPage<T>(parts: T[], pageIndex: number, partsPerPage: number): T[] {
  if (partsPerPage < 1) {
    return [];
  }
  const start = pageIndex * partsPerPage;
  return parts.slice(start, start + partsPerPage);
}

export function groupPartsBySeiban(
  parts: SelfInspectionMachineBoardPartItem[],
  order: 'due_date' | 'input' = 'due_date'
): {
  scheduled: SelfInspectionMachineBoardSummaryPage['scheduled'];
  unscheduled: SelfInspectionMachineBoardSummaryPage['unscheduled'];
} {
  if (order === 'input') {
    const contiguousGroups = (isScheduled: boolean) => {
      const groups: SelfInspectionMachineBoardSummaryPage['scheduled'] = [];
      for (const part of parts.filter((candidate) => candidate.isScheduled === isScheduled)) {
        const previous = groups[groups.length - 1];
        if (previous?.fseiban === part.fseiban) {
          previous.parts.push(part);
        } else {
          groups.push({
            fseiban: part.fseiban,
            dueDate: part.dueDate,
            parts: [part],
          });
        }
      }
      return groups;
    };
    return {
      scheduled: contiguousGroups(true),
      unscheduled: contiguousGroups(false),
    };
  }

  const scheduledMap = new Map<string, SelfInspectionMachineBoardPartItem[]>();
  const unscheduledMap = new Map<string, SelfInspectionMachineBoardPartItem[]>();

  for (const part of parts) {
    const target = part.isScheduled ? scheduledMap : unscheduledMap;
    const list = target.get(part.fseiban);
    if (list) {
      list.push(part);
    } else {
      target.set(part.fseiban, [part]);
    }
  }

  const toGroups = (map: Map<string, SelfInspectionMachineBoardPartItem[]>) => {
    const groups = [...map.entries()].map(([fseiban, groupParts]) => ({
      fseiban,
      dueDate: groupParts[0]?.dueDate ?? null,
      parts: groupParts,
    }));
    return groups.sort((a, b) => {
      const aTime = a.dueDate?.getTime() ?? Number.POSITIVE_INFINITY;
      const bTime = b.dueDate?.getTime() ?? Number.POSITIVE_INFINITY;
      if (aTime !== bTime) {
        return aTime - bTime;
      }
      return a.fseiban.localeCompare(b.fseiban);
    });
  };

  return {
    scheduled: toGroups(scheduledMap),
    unscheduled: toGroups(unscheduledMap),
  };
}

export function sumResources(
  resources: SelfInspectionMachineBoardResourceProgress[]
): Pick<SelfInspectionMachineBoardPartItem, 'completedEntryCount' | 'confirmedEntryCount' | 'requiredEntryCount' | 'progressLabel'> {
  const completedEntryCount = resources.reduce(
    (sum, resource) => sum + resource.confirmedEntryCount,
    0
  );
  const requiredEntryCount = resources.reduce(
    (sum, resource) => sum + resource.requiredEntryCount,
    0
  );
  return {
    completedEntryCount,
    confirmedEntryCount: completedEntryCount,
    requiredEntryCount,
    progressLabel: `${completedEntryCount}/${requiredEntryCount}`,
  };
}

/**
 * 1 枚のカードが最小行高でも縦に長すぎる場合の続きカードを作る。
 * resource 行を捨てず、カードの業務キーと表示項目は各断片へ引き継ぐ。
 */
export function splitSelfInspectionMachineBoardCard(
  part: SelfInspectionMachineBoardPartItem,
  maxResourcesPerCard: number
): SelfInspectionMachineBoardPartItem[] {
  const resources = part.resources ?? [];
  const chunkSize = Math.max(1, Math.floor(maxResourcesPerCard));
  if (resources.length <= chunkSize || resources.length === 0) {
    return [part];
  }

  const chunks: SelfInspectionMachineBoardPartItem[] = [];
  for (let offset = 0; offset < resources.length; offset += chunkSize) {
    const chunk = resources.slice(offset, offset + chunkSize);
    const progress = sumResources(chunk);
    chunks.push({
      ...part,
      ...progress,
      scheduleRowId: chunk[0]?.scheduleRowIds[0] ?? part.scheduleRowId,
      resources: chunk,
      resourceCds: chunk.map((resource) => resource.resourceCd),
      scheduleRowIds: [...new Set(chunk.flatMap((resource) => resource.scheduleRowIds))],
    });
  }
  const continuationCount = chunks.length;
  return chunks.map((chunk, index) => ({
    ...chunk,
    continuationIndex: index + 1,
    continuationCount,
    isContinuation: index > 0,
  }));
}

function cardHeightForPage(part: SelfInspectionMachineBoardPartItem, bodyHeight: number): number {
  const resourceCount = countSelfInspectionMachineBoardCardResources(part);
  const preferredHeight = computeSelfInspectionMachineBoardCardHeight({ resourceCount });
  if (preferredHeight <= bodyHeight) {
    return preferredHeight;
  }
  const minRowHeight = SELF_INSPECTION_MACHINE_BOARD_MIN_RESOURCE_ROW_HEIGHT;
  const compactHeight = computeSelfInspectionMachineBoardCardHeight({
    resourceCount,
    resourceRowHeight: minRowHeight,
  });
  // When compactHeight fits, SVG will use the reduced row height.  If it still
  // does not fit, splitSelfInspectionMachineBoardCard has bounded the count.
  return Math.min(bodyHeight, compactHeight);
}

type MachineBoardPageParts = SelfInspectionMachineBoardPartItem[];

/**
 * 資源数を考慮した 2 列 row-major のページ分割。
 * 通常は 3 行 (最大 6 枚)、左右カードのうち高い方を行高として扱う。
 */
export function paginateSelfInspectionMachineBoardParts(args: {
  orderedParts: SelfInspectionMachineBoardPartItem[];
  partsPerPage: number;
  bodyHeight?: number;
  groupOrder?: 'due_date' | 'input';
}): MachineBoardPageParts[] {
  const partsPerPage = sanitizeSelfInspectionMachineBoardPartsPerPage(args.partsPerPage);
  if (partsPerPage < 1 || args.orderedParts.length === 0) {
    return [];
  }

  const bodyHeight = args.bodyHeight ?? SELF_INSPECTION_MACHINE_BOARD_PAGE_BODY_HEIGHT;
  const maxResourcesPerCard = maxSelfInspectionMachineBoardResourcesPerCard({ bodyHeight });
  const fragments = args.orderedParts.flatMap((part) =>
    splitSelfInspectionMachineBoardCard(part, maxResourcesPerCard)
  );
  const maxCardsPerPage = Math.min(
    partsPerPage,
    SELF_INSPECTION_MACHINE_BOARD_MAX_ROWS_PER_PAGE * SELF_INSPECTION_MACHINE_BOARD_COLUMNS
  );
  const pages: MachineBoardPageParts[] = [];
  let page: MachineBoardPageParts = [];

  const flush = (): void => {
    if (page.length > 0) {
      pages.push(page);
    }
    page = [];
  };

  for (const fragment of fragments) {
    if (page.length >= maxCardsPerPage) {
      flush();
    }
    const cards = flattenSummaryPageParts(groupPartsBySeiban([...page, fragment], args.groupOrder));
    let usedHeight = 0;
    for (let index = 0; index < cards.length; index += SELF_INSPECTION_MACHINE_BOARD_COLUMNS) {
      const left = cardHeightForPage(cards[index]!, bodyHeight);
      const right = cards[index + 1];
      usedHeight += right ? Math.max(left, cardHeightForPage(right, bodyHeight)) : left;
    }
    if (page.length > 0 && usedHeight > bodyHeight) {
      flush();
    }
    page.push(fragment);
  }
  flush();
  return pages;
}

export function buildFlatMachineBoardPages(args: {
  machineName: string;
  updatedAt: Date;
  orderedParts: SelfInspectionMachineBoardPartItem[];
  detailPages: SelfInspectionMachineBoardDetailPage[];
  partsPerPage: number;
  scheduleRowCap?: number;
  scheduleRowHasMore?: boolean;
  bodyHeight?: number;
  groupOrder?: 'due_date' | 'input';
}): SelfInspectionMachineBoardPage[] {
  const pageParts = paginateSelfInspectionMachineBoardParts({
    orderedParts: args.orderedParts,
    partsPerPage: args.partsPerPage,
    bodyHeight: args.bodyHeight,
    groupOrder: args.groupOrder,
  });
  const summaryPageCount = pageParts.length;
  const summaryPages: SelfInspectionMachineBoardSummaryPage[] = [];

  for (let pageIndex = 0; pageIndex < summaryPageCount; pageIndex += 1) {
    const grouped = groupPartsBySeiban(pageParts[pageIndex] ?? [], args.groupOrder);
    summaryPages.push({
      kind: 'summary',
      machineName: args.machineName,
      updatedAt: args.updatedAt,
      scheduled: grouped.scheduled,
      unscheduled: grouped.unscheduled,
      pageIndex,
      pageCount: summaryPageCount + args.detailPages.length,
      scheduleRowCap: args.scheduleRowCap,
      scheduleRowHasMore: args.scheduleRowHasMore,
    });
  }

  // 新しい自主検査ボードは部品カードだけを表示する。detailPages は旧
  // 呼び出し元の互換引数として受け取るが、ヒートストリップ詳細を混在させない。
  void args.detailPages;
  return summaryPages.map((page, index) => ({
    ...page,
    pageIndex: index,
    pageCount: summaryPageCount,
  }));
}

export function resolveMachineBoardPage(
  pages: SelfInspectionMachineBoardPage[],
  pageIndex: number
): SelfInspectionMachineBoardPage | null {
  if (pages.length === 0) {
    return null;
  }
  const normalized = ((pageIndex % pages.length) + pages.length) % pages.length;
  return pages[normalized] ?? null;
}

function signageOutcome(card: SelfInspectionMachineBoardPartItem) {
  const status = card.outcome ?? card.status;
  if (status === 'completed') return 'pass';
  if (status === 'review_pending') return 'pending';
  return status;
}

function compareSignageCards(
  a: SelfInspectionMachineBoardPartItem,
  b: SelfInspectionMachineBoardPartItem
): number {
  const aStatus = signageOutcome(a);
  const bStatus = signageOutcome(b);
  const statusDiff = compareSelfInspectionMachineBoardOutcomeStatus(aStatus, bStatus);
  if (statusDiff) return statusDiff;
  const completedDiff = aStatus === 'pass'
    ? (b.completedAt?.getTime() ?? 0) - (a.completedAt?.getTime() ?? 0)
    : 0;
  return completedDiff || (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0);
}

/** 一覧では1部品=1枚にするため、VM が分けた続きカードを1枚に戻す。 */
function mergeContinuationCards(cards: SelfInspectionMachineBoardPartItem[]): SelfInspectionMachineBoardPartItem[] {
  const merged: SelfInspectionMachineBoardPartItem[] = [];
  const byKey = new Map<string, number>();
  for (const card of cards) {
    if (!card.continuationCount || card.continuationCount < 2) {
      merged.push(card);
      continue;
    }
    const key = card.cardKey ?? `${card.fseiban}::${card.fhincd}`;
    const at = byKey.get(key);
    if (at === undefined) {
      byKey.set(key, merged.length);
      merged.push(card);
      continue;
    }
    const resources = [...(merged[at]!.resources ?? []), ...(card.resources ?? [])];
    merged[at] = {
      ...merged[at]!,
      ...sumResources(resources),
      resources,
      resourceCds: resources.map((resource) => resource.resourceCd),
      scheduleRowIds: [...new Set(resources.flatMap((resource) => resource.scheduleRowIds))],
    };
  }
  return merged.map((card) => (card.continuationCount && card.continuationCount > 1
    ? { ...card, continuationIndex: undefined, continuationCount: undefined, isContinuation: undefined }
    : card));
}

/**
 * サイネージ用に、全ページのカードを状態順に並べて画面の高さに入る分だけ1ページへ詰め直す。
 * 並びは描画でも保たれるよう、各ページは1つのグループにまとめる(製番でまとめ直さない)。
 */
export function repaginateSelfInspectionSignage(
  pages: SelfInspectionMachineBoardPage[],
  canvasHeight = 1080,
): SelfInspectionMachineBoardPage[] {
  const summaryPages = pages.filter((page): page is SelfInspectionMachineBoardSummaryPage => page.kind === 'summary');
  const firstPage = summaryPages[0];
  if (!firstPage) return pages;

  const cards = mergeContinuationCards(summaryPages.flatMap((page) => flattenSummaryPageParts(page)))
    .sort(compareSignageCards);
  const { bodyTop, padBottom, cardGap } = SELF_INSPECTION_SIGNAGE_LIST;
  const bodyHeight = canvasHeight - bodyTop - padBottom;

  const packed: MachineBoardPageParts[] = [];
  let current: MachineBoardPageParts = [];
  let used = 0;
  for (const card of cards) {
    const height = computeSelfInspectionSignageCardHeight(countSelfInspectionMachineBoardCardResources(card));
    if (current.length > 0 && used + cardGap + height > bodyHeight) {
      packed.push(current);
      current = [];
    }
    used = current.length === 0 ? height : used + cardGap + height;
    current.push(card);
  }
  if (current.length > 0) packed.push(current);

  const detailPages = pages.filter((page) => page.kind !== 'summary');
  const pageCount = packed.length + detailPages.length;
  return [
    ...packed.map((parts, pageIndex): SelfInspectionMachineBoardSummaryPage => ({
      ...firstPage,
      scheduled: [{ fseiban: parts[0]!.fseiban, dueDate: parts[0]!.dueDate, parts }],
      unscheduled: [],
      pageIndex,
      pageCount,
    })),
    ...detailPages.map((page, index) => ({ ...page, pageIndex: packed.length + index, pageCount })),
  ];
}
