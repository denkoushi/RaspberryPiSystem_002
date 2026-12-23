import { alternateRowGroups } from '@raspi-system/shared-types';
import { useMemo } from 'react';

import { addAlternatePart, compareAlternateParts, movableAlternatePiece, stepAlternatePart, type AlternatePart } from './gantt/planningBoardAlternateOrder';
import { resolveGrindingPlanningBoardResource } from './sortGrindingPlanningBoardItems';

import type { PlanningBoardAllocation } from './types';
import type { AlternateMove, AlternateRows, GrindingPlanningBoardItem } from '@raspi-system/shared-types';

export const LIST_ICON_CLASS = 'grid h-11 w-11 place-items-center text-base text-slate-400 hover:bg-slate-800 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-300 disabled:opacity-25 disabled:hover:bg-transparent';

type ChangeChecks = (keys: string[], checked: boolean) => void;

export function PlanningBoardAlternateCheck({ label, parts, checked, onChange, disabled }: {
  label: string;
  parts: AlternatePart[];
  checked: ReadonlyMap<string, number>;
  onChange: ChangeChecks;
  disabled: boolean;
}) {
  const count = parts.filter(part => checked.has(part.key)).length;
  const all = count > 0 && count === parts.length;
  return (
    <button type="button" data-no-drag role="checkbox" aria-label={label} aria-checked={all || (count > 0 ? 'mixed' : false)}
      disabled={disabled || !parts.length} onClick={() => onChange(parts.map(part => part.key), !all)}
      className="grid h-11 w-11 shrink-0 place-items-center rounded text-amber-300 hover:bg-amber-400/10 disabled:opacity-40">
      <span className={`grid h-6 w-6 place-items-center rounded border border-amber-400 text-sm font-bold ${count ? 'bg-amber-400 text-slate-950' : ''}`}>
        {count && !all ? '−' : '⇄'}
      </span>
    </button>
  );
}

/** The part rows under each seiban, and which of them the resource filter leaves visible. */
export function usePlanningBoardSeibanRows({ items, allocation, selection, showAlternate, registeredFseibans, alternateRows, checked }: {
  items: readonly GrindingPlanningBoardItem[] | undefined;
  allocation: PlanningBoardAllocation | undefined;
  selection: readonly string[];
  showAlternate: boolean;
  registeredFseibans: readonly string[];
  alternateRows: AlternateRows;
  checked: ReadonlyMap<string, number>;
}) {
  const movable = useMemo(() => {
    const ownSeibans = new Set<string>();
    const bySeiban = new Map<string, Map<string, AlternatePart>>();
    if (!items || !allocation) return { ownSeibans, bySeiban };
    for (const item of items) {
      const resource = resolveGrindingPlanningBoardResource(item, allocation) ?? '未設定';
      if (!selection.length || selection.includes(resource)) ownSeibans.add(item.fseiban);
      if (!showAlternate || !movableAlternatePiece(item, resource)) continue;
      let parts = bySeiban.get(item.fseiban);
      if (!parts) {
        parts = new Map();
        bySeiban.set(item.fseiban, parts);
      }
      addAlternatePart(parts, item, resource);
    }
    return { ownSeibans, bySeiban };
  }, [items, allocation, selection, showAlternate]);
  // Rows come from every movable part, so a resource filter only hides rows and never reorders them.
  return useMemo(() => {
    const own = new Map<string, AlternatePart[]>();
    const visible = new Map<string, AlternatePart>();
    const defaults = new Map<string, string[]>();
    const sorted = [...movable.bySeiban].map(([seiban, parts]) => [seiban, [...parts.values()].sort((a, b) => compareAlternateParts(a, b, checked))] as const);
    for (const [seiban, parts] of sorted) {
      defaults.set(seiban, parts.map(part => part.key));
      const filtered = selection.length ? parts.filter(part => selection.includes(part.resource)) : parts;
      own.set(seiban, filtered);
      for (const part of filtered) if (checked.has(part.key) || filtered.length >= 2) visible.set(part.key, part);
    }
    const groups = alternateRowGroups(registeredFseibans, alternateRows, defaults);
    const rows = new Map(groups.map(group => [group.seiban, group.keys.flatMap(key => visible.get(key) ?? [])]));
    /** The rows seen before a check changes, for each changed part's own seiban. */
    const viewedRows = (keys: readonly string[]) => {
      const changed = new Set(keys);
      return Object.fromEntries(groups.filter(group => own.get(group.seiban)?.some(part => changed.has(part.key)))
        .map(group => [group.seiban, group.keys]));
    };
    return { own, ownSeibans: movable.ownSeibans, visible, groups, rows, viewedRows };
  }, [movable, selection, checked, registeredFseibans, alternateRows]);
}

export function PlanningBoardSeibanPartRows({ host, shown, lists, checked, showResource, disabled, onChange, onMove }: {
  host: string;
  shown: readonly string[];
  lists: ReturnType<typeof usePlanningBoardSeibanRows>;
  checked: ReadonlyMap<string, number>;
  showResource: boolean;
  disabled: boolean;
  onChange: ChangeChecks;
  onMove: (button: HTMLElement, move: AlternateMove) => void;
}) {
  return lists.rows.get(host)?.map(part => {
    const own = part.item.fseiban, name = `${own} ${part.item.fhincd} ${part.resource}`, isChecked = checked.has(part.key);
    return (
      <div key={part.key} data-row={part.key} data-drag={isChecked ? 'part' : undefined}
        className="col-span-full flex min-w-0 items-center gap-2 border-t border-slate-800 pl-8 text-xs">
        <PlanningBoardAlternateCheck label={`${name}を交互`} parts={[part]} checked={checked} onChange={onChange} disabled={disabled} />
        <span className="min-w-0 flex-1 truncate text-slate-200">
          {own !== host && <span className="mr-1.5 font-mono">{own}</span>}{part.item.fhinmei}
        </span>
        <span className="truncate font-mono text-slate-300">{part.item.fhincd}</span>
        {showResource && <b className="font-mono text-sky-300">{part.resource}</b>}
        <span className="shrink-0 font-mono text-amber-200">×{part.units.size}</span>
        {isChecked ? ([-1, 1] as const).map(step => {
          const move = stepAlternatePart(lists.groups, shown, key => lists.visible.has(key), part.key, step);
          return <button key={step} type="button" data-no-drag className={`${LIST_ICON_CLASS} shrink-0 ${step === 1 ? '-ml-2' : ''}`}
            aria-label={`${name}を${step === -1 ? '上' : '下'}へ`} disabled={disabled || !move}
            onClick={event => onMove(event.currentTarget, move!)}>{step === -1 ? '↑' : '↓'}</button>;
        }) : <span className="w-[5.5rem] shrink-0" />}
      </div>
    );
  }) ?? null;
}
