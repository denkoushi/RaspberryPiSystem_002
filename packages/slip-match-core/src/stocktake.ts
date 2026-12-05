export const STOCKTAKE_PHOTO_SLOTS = [1, 2, 3] as const;

export type StocktakeSlipKind = 'transfer' | 'actual';
export type StocktakeMailScope = 'all' | 'todo';

export type StocktakeTargetDto = {
  id: string;
  machineName: string | null;
  fseiban: string;
  partName: string;
  quantity: number | null;
  fhincd: string;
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

type StocktakeEvidence = Pick<StocktakeTargetDto, 'shelfCodeRaw' | 'transferOrderBarcodeRaw' | 'actualSlipRaw' | 'slipMatch'> & {
  photos: readonly { slot: number }[];
};

export function stocktakeHasPhoto(target: { photos: readonly { slot: number }[] }, slot: number): boolean {
  return target.photos.some(photo => photo.slot === slot);
}

export function isStocktakeComplete(target: StocktakeEvidence): boolean {
  return Boolean(target.shelfCodeRaw)
    && STOCKTAKE_PHOTO_SLOTS.every(slot => stocktakeHasPhoto(target, slot))
    && stocktakeHasSlip(target)
    && target.slipMatch !== false;
}
