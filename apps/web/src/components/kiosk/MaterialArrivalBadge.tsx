import clsx from 'clsx';

import type { MaterialArrivalBasis, MaterialArrivalStatus } from '@raspi-system/shared-types';

export const materialArrivalLabels: Record<MaterialArrivalStatus, string> = {
  received: '入荷済',
  partial: '一部入荷済',
  ordered: '未入荷',
  unordered: '未発注'
};

const PRESENTATION: Record<MaterialArrivalStatus, string> = {
  received: 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200',
  partial: 'border-amber-400/65 bg-amber-500/20 text-amber-200',
  ordered: 'border-rose-400/70 bg-rose-500/20 text-rose-200',
  unordered: 'border-dashed border-slate-400/60 text-slate-300'
};

type Props = {
  status: MaterialArrivalStatus | null | undefined;
  basis?: MaterialArrivalBasis | null;
  className?: string;
  label?: string;
};

/** 材料（鋳物・鋼材など）の入荷状況バッジ。材料の購買行が無い部品では何も描かない。 */
export function MaterialArrivalBadge({ status, basis, className, label }: Props) {
  if (!status) return null;
  if (!Object.prototype.hasOwnProperty.call(PRESENTATION, status)) return null;
  return (
    <span
      className={clsx(
        'inline-block shrink-0 whitespace-nowrap rounded border px-1 py-0.5 text-[10px] leading-none',
        PRESENTATION[status],
        className
      )}
    >
      {label ?? `${basis === 'part' ? '部品' : '材料'}${materialArrivalLabels[status]}`}
    </span>
  );
}
