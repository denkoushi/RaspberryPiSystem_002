import { isValidTestBarMinutes, isValidTestBarPartName, stepTestBarMinutes, TEST_BAR_MINUTES } from '@raspi-system/shared-types';
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';

import { usePlanningBoardTestBarPartCandidates } from '../../../api/hooks/production-schedule/grinding-planning-board-test-bar-parts';
import { Dialog } from '../../../components/ui/Dialog';
import { normalizeFullMachineName } from '../productionSchedule/machineName';

import { PlanningBoardPartSearchKeyboard, PlanningBoardPartSearchModeButtons, usePlanningBoardPartSearch } from './PlanningBoardPartSearchKeyboard';

import type { GrindingPlanningBoardTestBarPartCandidatesResponse } from '@raspi-system/shared-types';

const dialogClass = '!my-0 flex h-[calc(100dvh-2rem)] !w-[1144px] !max-w-[calc(100vw-2rem)] flex-col !border-slate-600 !bg-slate-950 !text-slate-100';
const formClass = 'flex min-h-0 flex-1 flex-col overflow-y-auto';

type Candidates = GrindingPlanningBoardTestBarPartCandidatesResponse;
const candidateTabs = { recent: '前に使った', machine: '機種名', part: '部品名' } as const;
type CandidateTab = keyof typeof candidateTabs;

function useTestBarPartPicker(candidates: Candidates | undefined, initialQuery = '') {
  const [chosenTab, setChosenTab] = useState<CandidateTab | null>(null);
  const choices = useMemo(() => ({
    recent: [...new Set((candidates?.recent ?? []).map(normalizeFullMachineName))].filter(Boolean).slice(0, 30).map(partName => ({ partName })),
    machine: (candidates?.parts ?? []).filter(part => part.machineStock),
    part: (candidates?.parts ?? []).filter(part => !part.machineStock)
  }), [candidates]);
  const hasMachines = choices.machine.length > 0;
  const tab = chosenTab && (chosenTab !== 'machine' || hasMachines) ? chosenTab
    : choices.recent.length ? 'recent' : hasMachines ? 'machine' : 'part';
  const search = usePlanningBoardPartSearch(choices[tab], initialQuery);
  const changeTab = (next: CandidateTab | null) => {
    setChosenTab(next);
    search.setQuery('');
  };
  return { tab, hasMachines, search, changeTab };
}

function TestBarHeaderRow({ name, picker, disabled, children }: {
  name: string; picker: ReturnType<typeof useTestBarPartPicker>; disabled: boolean; children: ReactNode;
}) {
  return <div className="flex shrink-0 flex-wrap items-center gap-3">
    <h2 className="w-[348px] max-w-full truncate text-lg font-semibold">{name}</h2>
    <PlanningBoardPartSearchModeButtons search={picker.search} disabled={disabled} />
    {children}
  </div>;
}

function TestBarPartPicker({ picker, disabled, loading, defaultName, input, inputLabel }: {
  picker: ReturnType<typeof useTestBarPartPicker>;
  disabled: boolean; loading: boolean; defaultName?: string; input: RefObject<HTMLInputElement | null>; inputLabel?: string;
}) {
  const { tab, hasMachines, search, changeTab } = picker;
  const value = search.query.trim();
  const names = tab === 'recent' ? search.hits.map(part => part.partName)
    : [...new Set(search.hits.map(part => normalizeFullMachineName(part.partName)))];
  return <div className="mt-3 grid min-h-[34rem] flex-1 grid-rows-[auto_minmax(140px,1fr)] gap-3 min-[721px]:min-h-0 min-[721px]:grid-cols-[max-content_minmax(0,1fr)] min-[721px]:grid-rows-1">
    <div className="min-w-0 min-[721px]:overflow-y-auto">
      <PlanningBoardPartSearchKeyboard search={search} disabled={disabled} compact inputRef={input} inputLabel={inputLabel} />
    </div>
    <div className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[10px] border border-slate-600" aria-busy={loading}>
      <div className="flex shrink-0 flex-wrap items-center gap-1 bg-slate-800 p-1.5">
        {(Object.keys(candidateTabs) as CandidateTab[]).filter(key => key !== 'machine' || hasMachines).map(key =>
          <button key={key} type="button" aria-pressed={tab === key} disabled={disabled}
            onClick={() => { if (key !== tab) changeTab(key); }} className={`min-h-11 rounded-md px-2 font-bold ${tab === key ? 'bg-violet-300 text-indigo-950' : 'text-slate-300'}`}>
            {candidateTabs[key]}
          </button>)}
        <span className="ml-auto px-2 text-sm tabular-nums text-slate-400">{names.length}件</span>
      </div>
      <div role="group" aria-label="部品候補" className="min-h-0 flex-1 overflow-y-auto">
        {(defaultName ? ['', ...names] : names).map(name => <button key={name} type="button" aria-pressed={value === name}
          disabled={disabled || loading} onClick={() => search.setQuery(name)}
          className={`flex min-h-14 w-full items-center break-words border-t border-slate-600 px-3 py-1.5 text-left [overflow-wrap:anywhere] disabled:opacity-40 ${value === name ? 'bg-violet-400/20 font-bold text-violet-100' : ''}`}>
          {name || defaultName}
        </button>)}
      </div>
    </div>
  </div>;
}

export function PlanningBoardTestBarDialog({ sequence, resource: initialResource, legacyResources, onInsert, onClose }: {
  sequence: number; resource: string; legacyResources?: readonly string[];
  onInsert: (resource: string, minutes: number, partName: string | null) => Promise<boolean>; onClose: () => void;
}) {
  const [minutes, setMinutes] = useState('30');
  const [resource, setResource] = useState(initialResource);
  const { data: candidates, isLoading: candidatesLoading } = usePlanningBoardTestBarPartCandidates(resource);
  const picker = useTestBarPartPicker(candidates);
  const partName = picker.search.query.trim();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const value = Number(minutes);
  const valid = isValidTestBarMinutes(value) && isValidTestBarPartName(partName, true);
  const step = (delta: number) => setMinutes(String(stepTestBarMinutes(isValidTestBarMinutes(value) ? value : 30, delta)));
  return <Dialog isOpen ariaLabel="テスト加工" onClose={onClose} initialFocusRef={input}
    size="full" overlayZIndex={90} overlayClassName="!items-center" className={dialogClass}>
    <form className={formClass} onSubmit={(event) => { event.preventDefault(); if (!valid || pending) return;
      setPending(true); setFailed(false); void onInsert(resource, value, partName || null).then((saved) => { if (saved) onClose(); else { setPending(false); setFailed(true); } });
    }}>
      <TestBarHeaderRow name={normalizeFullMachineName(partName) || `テスト${sequence}`} picker={picker} disabled={pending}>
        <div className="flex items-center gap-1.5">
          <label htmlFor="planning-test-minutes" className="mr-1 text-sm text-slate-400">時間(分)</label>
          <div className="flex gap-1.5">
            <button type="button" aria-label="時間を5分減らす" className="h-11 w-11 rounded border border-slate-600 text-xl" disabled={pending || value <= TEST_BAR_MINUTES.min} onClick={() => step(-TEST_BAR_MINUTES.step)}>−</button>
            <input id="planning-test-minutes" type="number" min={TEST_BAR_MINUTES.min} max={TEST_BAR_MINUTES.max} step={TEST_BAR_MINUTES.step} value={minutes} disabled={pending}
              onChange={(event) => setMinutes(event.target.value)} className="h-11 w-[90px] min-w-0 rounded border border-slate-600 bg-slate-900 text-center font-mono text-lg" />
            <button type="button" aria-label="時間を5分増やす" className="h-11 w-11 rounded border border-slate-600 text-xl" disabled={pending || value >= TEST_BAR_MINUTES.max} onClick={() => step(TEST_BAR_MINUTES.step)}>＋</button>
          </div>
        </div>
        <div className="flex gap-3"><button type="submit" disabled={!valid || pending} className="h-12 w-[140px] rounded-lg bg-violet-300 font-bold text-indigo-950 disabled:opacity-40">差し込む</button>
          <button type="button" onClick={onClose} disabled={pending} className="h-12 w-[140px] rounded-lg border border-slate-600">やめる</button></div>
      </TestBarHeaderRow>
      {legacyResources && legacyResources.length >= 2 && <div role="group" aria-label="機械" className="mt-3 flex shrink-0 flex-wrap gap-1.5">
        {legacyResources.map((cd) => <button key={cd} type="button" aria-pressed={resource === cd} disabled={pending}
          onClick={() => { if (resource !== cd) { setResource(cd); picker.changeTab(null); } }}
          className={`h-11 min-w-[72px] rounded-lg border px-3 font-mono text-base font-bold ${resource === cd ? 'border-violet-300 bg-violet-300 text-indigo-950' : 'border-slate-600'}`}>{cd}</button>)}
      </div>}
      <TestBarPartPicker picker={picker} disabled={pending} loading={candidatesLoading} defaultName={`テスト${sequence}`} input={input} />
      {failed && <p role="alert" className="mt-2 text-sm text-rose-300">差し込めませんでした。</p>}
    </form>
  </Dialog>;
}

export function PlanningBoardTestBarRenameDialog({ name, resource, onRename, onClose }: {
  name: string; resource?: string; onRename: (partName: string) => boolean; onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { data, isLoading } = usePlanningBoardTestBarPartCandidates(resource);
  const picker = useTestBarPartPicker(data, normalizeFullMachineName(name));
  const partName = picker.search.query.trim();
  const valid = isValidTestBarPartName(partName);
  useEffect(() => { input.current?.select(); }, []);

  return <Dialog isOpen ariaLabel="名前を書き換える" onClose={onClose} initialFocusRef={input}
    size="full" overlayZIndex={90} overlayClassName="!items-center" className={dialogClass}>
    <form className={formClass} onSubmit={(event) => { event.preventDefault(); if (valid && onRename(partName)) onClose(); }}>
      <TestBarHeaderRow name={normalizeFullMachineName(name)} picker={picker} disabled={false}>
        <div className="flex gap-3">
          <button type="submit" disabled={!valid} className="h-12 w-[140px] rounded-lg bg-violet-300 font-bold text-indigo-950 disabled:opacity-40">決める</button>
          <button type="button" onClick={onClose} className="h-12 w-[140px] rounded-lg border border-slate-600">やめる</button>
        </div>
      </TestBarHeaderRow>
      <TestBarPartPicker picker={picker} disabled={false} loading={isLoading} input={input} inputLabel="名前" />
    </form>
  </Dialog>;
}
