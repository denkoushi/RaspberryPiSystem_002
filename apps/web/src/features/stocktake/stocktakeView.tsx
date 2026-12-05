import { isStocktakeComplete, stocktakeHasSlip, type StocktakeTargetDto } from '@raspi-system/slip-match-core';

import { stocktakePhotoSource } from '../../api/domains/stocktake';
import { ProtectedImage } from '../../components/common/ProtectedImage';
import { normalizeMachineName } from '../kiosk/productionSchedule/machineName';
import { normalizeViewerValue } from '../kiosk/viewer/viewerSearch';

export const stocktakeFilters = [['all', '全部'], ['todo', '未完了'], ['done', '完了']] as const;
export type StocktakeFilter = typeof stocktakeFilters[number][0];

export function filterStocktakeTargets(targets: StocktakeTargetDto[], filter: StocktakeFilter, search = '') {
  const needle = normalizeViewerValue(search);
  return targets.filter(target =>
    (filter === 'all' || isStocktakeComplete(target) === (filter === 'done'))
    && (!needle || [target.fseiban, target.fhincd, target.partName, target.machineName]
      .some(value => value && normalizeViewerValue(value).includes(needle)))
  );
}

export function stocktakePartLine(target: StocktakeTargetDto) {
  return [target.fseiban, target.fhincd, normalizeMachineName(target.machineName) || null, target.quantity === null ? null : '×' + target.quantity]
    .filter(value => value !== null).join('\u3000');
}

export function StocktakeMarks({ target, tablet = false }: { target: StocktakeTargetDto; tablet?: boolean }) {
  const count = target.photos.length;
  const base = tablet
    ? 'grid h-10 place-items-center whitespace-nowrap rounded-[10px] border px-1 text-[17px] font-black'
    : 'grid h-[30px] min-w-[38px] place-items-center whitespace-nowrap rounded-lg border px-1.5 text-xs font-black';
  const inactive = tablet ? 'border-inv-line2 text-inv-faint' : 'border-[var(--hp-line)] text-[var(--hp-ink3)]';
  const shelf = tablet ? 'border-inv-amber bg-inv-amber text-inv-amber-ink' : 'border-[var(--hp-shelf)] bg-[var(--hp-shelf)] text-[#1a1200]';
  const photos = count === 3
    ? tablet ? 'border-inv-green bg-inv-green text-inv-green-ink' : 'border-[var(--hp-teal)] bg-[var(--hp-teal)] text-[#032a24]'
    : count ? tablet ? 'border-inv-green text-inv-green' : 'border-[var(--hp-teal)] text-[var(--hp-teal)]' : inactive;
  const slip = tablet ? 'border-inv-cyan bg-inv-cyan text-inv-cyan-ink' : 'border-[var(--hp-slip)] bg-[var(--hp-slip)] text-[#03202e]';
  return <>
    <span className={base + ' ' + (target.shelfCodeRaw ? shelf : inactive)}>棚</span>
    <span className={base + ' ' + photos}>写真{count}/3</span>
    <span className={base + ' ' + (stocktakeHasSlip(target) ? slip : inactive)}>票</span>
  </>;
}

export function StocktakePhoto({ target, slot, fit = 'cover' }: { target: StocktakeTargetDto; slot: number; fit?: 'cover' | 'contain' }) {
  return <ProtectedImage path={stocktakePhotoSource(target, slot)} alt={'写真' + slot}
    className={'block h-full w-full ' + (fit === 'cover' ? 'object-cover' : 'object-contain')} fallback={<span role="alert">写真を表示できません</span>} />;
}
