import { isValidTestBarMinutes, isValidTestBarPartName, stepTestBarMinutes, TEST_BAR_MINUTES } from '@raspi-system/shared-types';
import { useEffect, useRef, useState } from 'react';

import { usePlanningBoardTestBarPartCandidates } from '../../../api/hooks/production-schedule/grinding-planning-board-test-bar-parts';
import { Dialog } from '../../../components/ui/Dialog';
import { normalizeFullMachineName } from '../productionSchedule/machineName';

import { PlanningBoardPartSearchKeyboard, usePlanningBoardPartSearch } from './PlanningBoardPartSearchKeyboard';

import type { GrindingPlanningBoardTestBarPartCandidatesResponse } from '@raspi-system/shared-types';

const nameInputClass = 'h-12 w-full min-w-0 rounded-lg border border-violet-400 bg-slate-800 px-3';
const dialogClass = '!my-0 !max-w-[960px] overflow-y-auto !border-slate-600 !bg-slate-950 !text-slate-100';

type PartCandidate = GrindingPlanningBoardTestBarPartCandidatesResponse['parts'][number];
// Full-width and half-width spellings of the same name collapse into one half-width row.
const uniqueByLabel = (parts: readonly PartCandidate[]) => [...parts.reduce((byLabel, part) => {
  const label = normalizeFullMachineName(part.partName);
  const seen = byLabel.get(label);
  byLabel.set(label, { ...part, label, machineStock: Boolean(seen?.machineStock || part.machineStock) });
  return byLabel;
}, new Map<string, PartCandidate & { label: string }>()).values()];

function TestBarPartCandidates({ parts, value, onSelect, disabled, loading, defaultName }: {
  parts: GrindingPlanningBoardTestBarPartCandidatesResponse['parts']; value: string; onSelect: (value: string) => void;
  disabled: boolean; loading: boolean; defaultName?: string;
}) {
  const rows = uniqueByLabel(defaultName ? [{ partName: '', machineStock: false }, ...parts] : parts);
  return <div className="mt-3 min-w-0 overflow-hidden rounded-[10px] border border-slate-600" aria-busy={loading}>
    <div className="bg-slate-800 px-3 py-2 text-right text-sm tabular-nums text-slate-400">{rows.length - (defaultName ? 1 : 0)}件</div>
    <div role="group" aria-label="部品候補" className="max-h-[352px] overflow-y-auto">
      {rows.map((part) => <button key={part.label} type="button" aria-pressed={value === part.label}
        disabled={disabled || loading} onClick={() => onSelect(part.label)}
        className={`flex min-h-12 w-full items-center justify-between gap-2 border-t border-slate-600 px-3 py-1.5 text-left disabled:opacity-40 ${value === part.label ? 'bg-violet-400/20 font-bold text-violet-100' : ''}`}>
        <span className="min-w-0 break-words">{part.label || defaultName}</span>{part.machineStock && <span aria-hidden="true" className="text-xs font-bold text-amber-400">★</span>}
      </button>)}
    </div>
  </div>;
}

export function PlanningBoardTestBarDialog({ sequence, resource: initialResource, legacyResources, onInsert, onClose }: {
  sequence: number; resource: string; legacyResources?: readonly string[];
  onInsert: (resource: string, minutes: number, partName: string | null) => Promise<boolean>; onClose: () => void;
}) {
  const [minutes, setMinutes] = useState('30');
  const [resource, setResource] = useState(initialResource);
  const [legacyName, setLegacyName] = useState('');
  const { data: candidates, isLoading: candidatesLoading } = usePlanningBoardTestBarPartCandidates(resource);
  const search = usePlanningBoardPartSearch(candidates?.parts);
  const { hits, query, setQuery } = search;
  const partName = legacyResources ? legacyName : query.trim();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const value = Number(minutes);
  const valid = isValidTestBarMinutes(value) && isValidTestBarPartName(partName, true);
  const step = (delta: number) => setMinutes(String(stepTestBarMinutes(isValidTestBarMinutes(value) ? value : 30, delta)));
  return <Dialog isOpen ariaLabel="テスト加工" title={normalizeFullMachineName(partName) || `テスト${sequence}`} onClose={onClose} initialFocusRef={input}
    size="full" overlayZIndex={90} overlayClassName="!items-center" className={dialogClass}>
    <form onSubmit={(event) => { event.preventDefault(); if (!valid || pending) return;
      setPending(true); setFailed(false); void onInsert(resource, value, partName || null).then((saved) => { if (saved) onClose(); else { setPending(false); setFailed(true); } });
    }}>
      {legacyResources && legacyResources.length >= 2 && <div role="group" aria-label="機械" className="mt-3 flex flex-wrap gap-1.5">
        {legacyResources.map((cd) => <button key={cd} type="button" aria-pressed={resource === cd} disabled={pending}
          onClick={() => { if (resource !== cd) { setResource(cd); setLegacyName(''); setQuery(''); } }}
          className={`h-11 min-w-[72px] rounded-lg border px-3 font-mono text-base font-bold ${resource === cd ? 'border-violet-300 bg-violet-300 text-indigo-950' : 'border-slate-600'}`}>{cd}</button>)}
      </div>}
      <div className={legacyResources ? 'mt-3 grid gap-3 min-[721px]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]' : undefined}>
        {legacyResources ? <PlanningBoardPartSearchKeyboard search={search} disabled={pending || candidatesLoading} />
          : <input ref={input} aria-label="部品検索" value={query} onChange={(event) => setQuery(event.target.value)} disabled={pending} className={nameInputClass} />}
        <TestBarPartCandidates parts={hits} value={partName} onSelect={legacyResources ? setLegacyName : setQuery}
          disabled={pending} loading={candidatesLoading} defaultName={`テスト${sequence}`} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1.5">
          <label htmlFor="planning-test-minutes" className="mr-1 text-sm text-slate-400">時間(分)</label>
          <div className="flex gap-1.5">
            <button type="button" aria-label="時間を5分減らす" className="h-11 w-11 rounded border border-slate-600 text-xl" disabled={pending || value <= TEST_BAR_MINUTES.min} onClick={() => step(-TEST_BAR_MINUTES.step)}>−</button>
            <input ref={legacyResources ? input : undefined} id="planning-test-minutes" type="number" min={TEST_BAR_MINUTES.min} max={TEST_BAR_MINUTES.max} step={TEST_BAR_MINUTES.step} value={minutes} disabled={pending}
              onChange={(event) => setMinutes(event.target.value)} className="h-11 w-[90px] min-w-0 rounded border border-slate-600 bg-slate-900 text-center font-mono text-lg" />
            <button type="button" aria-label="時間を5分増やす" className="h-11 w-11 rounded border border-slate-600 text-xl" disabled={pending || value >= TEST_BAR_MINUTES.max} onClick={() => step(TEST_BAR_MINUTES.step)}>＋</button>
          </div>
        </div>
        <div className="flex min-w-[260px] flex-1 gap-2"><button type="submit" disabled={!valid || pending} className="h-12 flex-1 rounded-lg bg-violet-300 font-bold text-indigo-950 disabled:opacity-40">差し込む</button>
          <button type="button" onClick={onClose} disabled={pending} className="h-12 flex-1 rounded-lg border border-slate-600">やめる</button></div>
      </div>
      {failed && <p role="alert" className="mt-2 text-sm text-rose-300">差し込めませんでした。</p>}
    </form>
  </Dialog>;
}

export function PlanningBoardTestBarRenameDialog({ name, resource, onRename, onClose }: {
  name: string; resource: string; onRename: (partName: string) => boolean; onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { data, isLoading } = usePlanningBoardTestBarPartCandidates(resource);
  const { hits, query, setQuery } = usePlanningBoardPartSearch(data?.parts, normalizeFullMachineName(name));
  const partName = query.trim();
  const valid = isValidTestBarPartName(partName);
  useEffect(() => { input.current?.select(); }, []);

  return <Dialog isOpen ariaLabel="名前を書き換える" title={normalizeFullMachineName(name)} onClose={onClose} initialFocusRef={input}
    size="full" overlayZIndex={90} overlayClassName="!items-center" className={dialogClass}>
    <form onSubmit={(event) => { event.preventDefault(); if (valid && onRename(partName)) onClose(); }}>
      <div className="flex gap-2">
        <input ref={input} aria-label="名前" value={query} onChange={(event) => setQuery(event.target.value)} className={nameInputClass} />
        <button type="button" aria-label="全部消す" className="h-12 w-12 shrink-0 rounded-lg border border-slate-600"
          onClick={() => { setQuery(''); input.current?.focus(); }}>×</button>
      </div>
      <TestBarPartCandidates parts={hits} value={partName} onSelect={setQuery} disabled={false} loading={isLoading} />
      <div className="mt-3 flex gap-2">
        <button type="submit" disabled={!valid} className="h-12 flex-1 rounded-lg bg-violet-300 font-bold text-indigo-950 disabled:opacity-40">決める</button>
        <button type="button" onClick={onClose} className="h-12 flex-1 rounded-lg border border-slate-600">やめる</button>
      </div>
    </form>
  </Dialog>;
}
