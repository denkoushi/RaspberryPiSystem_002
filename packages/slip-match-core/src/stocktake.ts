import { normalizePurchaseFhinCdForMatching } from './purchase-fhincd-normalize.js';

export const STOCKTAKE_PHOTO_SLOTS = [1, 2, 3] as const;
// One mail carries this many targets; more are split over several mails.
export const STOCKTAKE_TARGETS_PER_MAIL = 60;

export function stocktakeMailParts(count: number) {
  return Math.max(1, Math.ceil(count / STOCKTAKE_TARGETS_PER_MAIL));
}

export function stocktakeMailLabel(count: number, part: number, parts: number) {
  return '棚卸 部品 ' + count + '件' + (parts > 1 ? ' (' + part + '/' + parts + ')' : '');
}

export type StocktakeSlipKind = 'transfer' | 'actual';
export type StocktakeMailScope = 'all' | 'todo';

export type StocktakeTargetDto = {
  id: string;
  machineName: string | null;
  fseiban: string | null;
  partName: string | null;
  quantity: number | null;
  fhincd: string | null;
  countedQuantity: number | null;
  listed: boolean;
  sortOrder: number;
  shelfCodeRaw: string | null;
  shelfName: string | null;
  shelfLinkedAt: string | null;
  transferOrderBarcodeRaw: string | null;
  actualSlipRaw: string | null;
  transferSlipMatch: boolean | null;
  actualSlipMatch: boolean | null;
  slipMatch: boolean | null;
  slipLinkedAt: string | null;
  photos: { slot: number; updatedAt: string }[];
  updatedAt: string;
};

export type StocktakePart = Pick<StocktakeTargetDto, 'partName' | 'machineName'> & { fseiban: string; fhincd: string };
export type StocktakeSlipPart = { part: StocktakePart; kind: StocktakeSlipKind | null; targetIds: string[] };

type StocktakePartPair = Pick<StocktakeTargetDto, 'fseiban' | 'fhincd'>;

export function stocktakeHasPart(target: StocktakePartPair): target is Pick<StocktakePart, 'fseiban' | 'fhincd'> {
  return Boolean(target.fseiban && target.fhincd);
}

export function stocktakePartKey(target: StocktakePartPair): string | null {
  return stocktakeHasPart(target) ? target.fseiban.toUpperCase() + '\0' + target.fhincd.toUpperCase() : null;
}

export function stocktakePartMatchKey(target: StocktakePartPair): string | null {
  return stocktakeHasPart(target)
    ? stocktakePartKey({ fseiban: target.fseiban, fhincd: normalizePurchaseFhinCdForMatching(target.fhincd) || target.fhincd })
    : null;
}

/** Records of the same part: the exact part number if any, otherwise those equal without a numeric branch suffix. */
export function stocktakeSamePartTargets<T extends StocktakePartPair>(targets: readonly T[], part: StocktakePartPair): T[] {
  const exactKey = stocktakePartKey(part);
  const matchKey = stocktakePartMatchKey(part);
  if (!matchKey) return [];
  const exact = targets.filter(target => stocktakePartKey(target) === exactKey);
  return exact.length ? exact : targets.filter(target => stocktakePartMatchKey(target) === matchKey);
}

export function stocktakeHasSlip(target: Pick<StocktakeTargetDto, 'transferOrderBarcodeRaw' | 'actualSlipRaw'>): boolean {
  return Boolean(target.transferOrderBarcodeRaw || target.actualSlipRaw);
}

export function combineStocktakeSlipMatch(target: Pick<StocktakeTargetDto,
  'transferOrderBarcodeRaw' | 'actualSlipRaw' | 'transferSlipMatch' | 'actualSlipMatch'>): boolean | null {
  const matches = [];
  if (target.transferOrderBarcodeRaw) matches.push(target.transferSlipMatch);
  if (target.actualSlipRaw) matches.push(target.actualSlipMatch);
  if (matches.includes(false)) return false;
  return matches.length > 0 && matches.every(match => match === true) ? true : null;
}

type StocktakeEvidence = Pick<StocktakeTargetDto, 'fseiban' | 'fhincd' | 'shelfCodeRaw' | 'countedQuantity' | 'transferOrderBarcodeRaw' | 'actualSlipRaw' | 'slipMatch'> & {
  photos: readonly { slot: number }[];
};

export function stocktakeHasPhoto(target: { photos: readonly { slot: number }[] }, slot: number): boolean {
  return target.photos.some(photo => photo.slot === slot);
}

export function isStocktakeComplete(target: StocktakeEvidence): boolean {
  return stocktakeHasPart(target)
    && Boolean(target.shelfCodeRaw)
    && target.countedQuantity != null
    && STOCKTAKE_PHOTO_SLOTS.every(slot => stocktakeHasPhoto(target, slot))
    && target.slipMatch !== false;
}
