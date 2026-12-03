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
    <button type="button" aria-expanded={sheetOpen} onClick={onToggleSheet}
      className="h-[30px] shrink-0 whitespace-nowrap rounded-md border border-amber-500 px-3 text-sm font-bold text-amber-300">
      品番の値 {valueCount} {sheetOpen ? '▼' : '▲'}
    </button>
    {onTestBarAdd && <button type="button" aria-label="棒を差し込む" aria-pressed={testBarSelecting} disabled={testBarDisabled} onClick={onTestBarAdd}
      className="h-[30px] w-11 shrink-0 rounded-md border pb-0.5 text-[20px] font-extrabold leading-none disabled:opacity-40"
      style={{ borderColor: '#a78bfa', background: testBarSelecting ? '#c4b5fd' : 'rgba(167,139,250,.15)', color: testBarSelecting ? '#1e1b4b' : '#c4b5fd' }}>＋</button>}
  </>;
}

/** 品番の値の出どころ(独自/共有)を切り替える対象の資源CDだけを返す。 */
export function planningBoardMinutesSourceChanges<S>(source: S, ownSelected: boolean, resourceCds: readonly string[] | undefined, singleResourceCd: string, ownSourceResourceCds: readonly string[] | undefined) {
  return (resourceCds ?? [singleResourceCd])
    .filter((resourceCd) => !resourceCds || (ownSourceResourceCds?.includes(resourceCd) ?? false) !== ownSelected)
    .map((resourceCd) => ({ resourceCd, source }));
}
