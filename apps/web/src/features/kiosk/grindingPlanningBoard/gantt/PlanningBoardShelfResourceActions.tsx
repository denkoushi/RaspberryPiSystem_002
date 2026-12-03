import type { GrindingPlanningBoardResourceMinutesResponse } from '@raspi-system/shared-types';

/** 「品番の値 N」の N。上の段と棚で同じ数を出す。 */
export function planningBoardValueCount(minutes: GrindingPlanningBoardResourceMinutesResponse | undefined, resourceCds: readonly string[]) {
  return minutes?.values.filter((value) => resourceCds.includes(value.resourceCd)).length ?? 0;
}

/** 品番の値の窓を開け閉めするボタン。高さだけ置き場所ごとに className で渡す。 */
export function PlanningBoardValueSheetButton({ open, count, onToggle, className }: { open?: boolean; count: number; onToggle?: () => void; className: string }) {
  return <button type="button" aria-expanded={open} onClick={onToggle}
    className={`${className} shrink-0 whitespace-nowrap rounded-md border border-amber-500 px-3 text-sm font-bold text-amber-300`}>
    品番の値 {count} {open ? '▼' : '▲'}
  </button>;
}

/** 棒を差し込む「＋」。大きさと角の丸みだけ置き場所ごとに className で渡す。 */
export function PlanningBoardTestBarAddButton({ selecting, disabled, onClick, className }: { selecting?: boolean; disabled?: boolean; onClick: () => void; className: string }) {
  return <button type="button" aria-label="棒を差し込む" aria-pressed={selecting} disabled={disabled} onClick={onClick}
    className={`${className} w-11 shrink-0 border pb-0.5 font-extrabold leading-none disabled:opacity-40`}
    style={{ borderColor: '#a78bfa', background: selecting ? '#c4b5fd' : 'rgba(167,139,250,.15)', color: selecting ? '#1e1b4b' : '#c4b5fd' }}>＋</button>;
}

type Props = {
  sheetOpen: boolean;
  valueCount: number;
  onToggleSheet: () => void;
  onTestBarAdd?: () => void;
  testBarSelecting?: boolean;
  testBarDisabled: boolean;
};

/** 製番の棚のテンキーの右に置く「品番の値」と「＋」。上の段の同じボタンと状態を共有する。 */
export function PlanningBoardShelfResourceActions({ sheetOpen, valueCount, onToggleSheet, onTestBarAdd, testBarSelecting, testBarDisabled }: Props) {
  return <>
    <PlanningBoardValueSheetButton open={sheetOpen} count={valueCount} onToggle={onToggleSheet} className="h-[30px]" />
    {onTestBarAdd && <PlanningBoardTestBarAddButton selecting={testBarSelecting} disabled={testBarDisabled} onClick={onTestBarAdd} className="h-[30px] rounded-md text-[20px]" />}
  </>;
}

/** 品番の値の出どころ(独自/共有)を切り替える対象の資源CDだけを返す。 */
export function planningBoardMinutesSourceChanges<S>(source: S, ownSelected: boolean, resourceCds: readonly string[] | undefined, singleResourceCd: string, ownSourceResourceCds: readonly string[] | undefined) {
  return (resourceCds ?? [singleResourceCd])
    .filter((resourceCd) => !resourceCds || (ownSourceResourceCds?.includes(resourceCd) ?? false) !== ownSelected)
    .map((resourceCd) => ({ resourceCd, source }));
}
