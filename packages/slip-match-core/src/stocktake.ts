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
  slipMatch: boolean | null;
  slipLinkedAt: string | null;
  photos: { slot: number; updatedAt: string }[];
  updatedAt: string;
};

export function stocktakeHasSlip(target: Pick<StocktakeTargetDto, 'transferOrderBarcodeRaw' | 'actualSlipRaw'>): boolean {
  return Boolean(target.transferOrderBarcodeRaw || target.actualSlipRaw);
}

type StocktakeEvidence = Pick<StocktakeTargetDto, 'shelfCodeRaw' | 'transferOrderBarcodeRaw' | 'actualSlipRaw'> & {
  photos: readonly { slot: number }[];
};

export function isStocktakeComplete(target: StocktakeEvidence): boolean {
  return Boolean(target.shelfCodeRaw)
    && STOCKTAKE_PHOTO_SLOTS.every(slot => target.photos.some(photo => photo.slot === slot))
    && stocktakeHasSlip(target);
}
