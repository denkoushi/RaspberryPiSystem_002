import { useMemo } from 'react';

import { normalizeFullMachineName } from '../productionSchedule/machineName';
import { normalizeViewerValue } from '../viewer/viewerSearch';
import { SearchKeyboardOverlay } from '../viewer/ViewerSearchOverlay';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

type Part = Pick<GrindingPlanningBoardItem, 'fseiban' | 'fhincd' | 'fhinmei'>;
const initialWords = { seiban: '', machine: '', part: '', name: '' };
const fields: [keyof typeof initialWords, string][] = [
  ['seiban', '製番'], ['machine', '機種名'], ['part', '品番'], ['name', '品名']
];

type Entry = typeof initialWords & {
  rank: number;
  fseiban: string;
  machineName: string;
  item?: Part;
  others: number;
};

export function buildSeibanSearchIndex(
  registered: readonly string[], items: readonly Part[], machines?: ReadonlyMap<string, string | null>
): Entry[] {
  // Pieces and operations of the same part count once.
  const parts = new Map<string, Map<string, Part>>();
  for (const item of items) {
    let group = parts.get(item.fseiban);
    if (!group) {
      group = new Map();
      parts.set(item.fseiban, group);
    }
    const key = item.fhincd || item.fhinmei;
    if (key && !group.get(key)?.fhinmei) group.set(key, item);
  }
  return registered.flatMap((fseiban, index) => {
    const machineName = normalizeFullMachineName(machines?.get(fseiban));
    const base = { rank: index + 1, fseiban, machineName, others: 0,
      seiban: normalizeViewerValue(fseiban), machine: normalizeViewerValue(machineName) };
    const group = parts.get(fseiban);
    if (!group?.size) return [{ ...base, part: '', name: '' }];
    return [...group.values()].map(item => ({
      ...base, item, part: normalizeViewerValue(item.fhincd ?? ''), name: normalizeViewerValue(item.fhinmei ?? '')
    }));
  });
}

// Match both fields on the same part before grouping by the original seiban.
export function groupSeibanHits(matches: Entry[]): Entry[] {
  const hits = new Map<string, Entry>();
  for (const entry of matches) {
    const hit = hits.get(entry.fseiban);
    if (hit) hit.others++;
    else hits.set(entry.fseiban, { ...entry });
  }
  return [...hits.values()];
}

export function PlanningBoardSeibanSearch({ registered, items, machines, disabled, onPick, onClose }: {
  registered: readonly string[];
  items: readonly Part[];
  machines?: ReadonlyMap<string, string | null>;
  disabled: boolean;
  onPick: (fseiban: string) => void;
  onClose: () => void;
}) {
  const index = useMemo(() => buildSeibanSearchIndex(registered, items, machines), [registered, items, machines]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-[#050810] [&>div]:h-full [&>div>div:first-child]:min-h-24 [&>div>div:first-child]:flex-1">
      <SearchKeyboardOverlay compact fields={fields} index={index} initialWords={initialWords}
        alnumFields={['seiban', 'part']} groupHits={groupSeibanHits} onClose={onClose}
        renderHit={({ fseiban, rank, machineName, item, others }, words) => (
          <button key={fseiban} type="button" disabled={disabled} onClick={() => onPick(fseiban)}
            className="grid w-full grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-2.5 border-b border-inv-line px-3.5 py-2.5 text-left text-inv-text enabled:hover:bg-violet-400/10 disabled:opacity-50">
            <span className="text-right font-mono text-[22px] font-black text-amber-400">{rank}</span>
            <span className="min-w-0">
              <span className="block truncate text-lg font-bold">
                <span className="mr-4 font-mono text-xl font-black">{fseiban}</span>
                {machineName || '機種名未登録'}
              </span>
              {(words.part || words.name) && item && (
                <span className="flex gap-3 text-[15px] text-slate-400">
                  <span className="truncate">{item.fhinmei}</span>
                  <b className="shrink-0 font-mono text-inv-text">{item.fhincd}</b>
                  {others > 0 && <span className="shrink-0">ほか {others}</span>}
                </span>
              )}
            </span>
          </button>
        )} />
    </div>
  );
}
