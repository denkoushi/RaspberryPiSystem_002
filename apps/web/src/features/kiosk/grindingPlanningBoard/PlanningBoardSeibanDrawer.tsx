import { extractInspectionDrawingAsciiDigits } from '@raspi-system/shared-types';
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useSingleFlight } from '../../../hooks/useSingleFlight';
import { KioskDigitTenkey } from '../KioskDigitTenkey';
import { useDScheduleMinutesReceivedDates } from '../productionSchedule/DScheduleMinutesContext';
import { normalizeFullMachineName } from '../productionSchedule/machineName';
import { SeibanSearchRegister } from '../productionSchedule/SeibanSearchRegister';

import { addAlternatePart, alternatePartRanks, compareAlternateParts, moveAlternatePart, movableAlternatePiece, type AlternatePart } from './gantt/planningBoardAlternateOrder';
import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { formatPlanningBoardDate } from './planningBoardDateLabel';
import { PLANNING_BOARD_KEY_CLASS } from './planningBoardKeyClass';
import { PlanningBoardSeibanSearch } from './PlanningBoardSeibanSearch';
import { PlanningBoardSingleResourcePicker } from './PlanningBoardSingleResourcePicker';
import { planningBoardPair } from './planningBoardTwoMachine';
import { resolveGrindingPlanningBoardResource } from './sortGrindingPlanningBoardItems';
import { usePlanningBoardRowMotion } from './usePlanningBoardRowMotion';

import type { PlanningBoardAllocation } from './types';
import type { GrindingPlanningBoardItem, GrindingPlanningBoardSeibanCandidate } from '@raspi-system/shared-types';

const UNSET_MACHINE_NAME = '未設定';
const LETTER_KEYS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const LIST_ICON_CLASS = 'grid h-11 w-11 place-items-center text-base text-slate-400 hover:bg-slate-800 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-300 disabled:opacity-25 disabled:hover:bg-transparent';
const KEY_CLASS = `h-11 ${PLANNING_BOARD_KEY_CLASS}`;

function isCandidateOverdue(candidate: GrindingPlanningBoardSeibanCandidate, today: string): boolean {
  return candidate.dueDate < today;
}

function normalizeCandidateMachineName(value: string | null | undefined): string {
  return normalizeFullMachineName(value);
}

type CuttingSelection = {
  items: readonly GrindingPlanningBoardItem[];
  allocation: PlanningBoardAllocation;
  resources: readonly string[];
  resourceCd: string | null;
  resourceNameMap: Record<string, string[]>;
  resourceLocked: boolean;
  onResourceChange: (selection: string | null) => void;
  alternatePartKeys: readonly string[]; onAlternateOrder: (keys: string[], expectedKeys: string[], movedIds: string[]) => void;
  onAlternateChange: (keys: string[], checked: boolean) => void;
};

function AlternateCheck({ label, parts, checked, onChange, disabled }: {
  label: string;
  parts: AlternatePart[];
  checked: ReadonlyMap<string, number>;
  onChange: CuttingSelection['onAlternateChange'];
  disabled: boolean;
}) {
  const count = parts.filter(part => checked.has(part.key)).length;
  const all = count > 0 && count === parts.length;
  return (
    <button type="button" role="checkbox" aria-label={label} aria-checked={all || (count > 0 ? 'mixed' : false)}
      disabled={disabled || !parts.length} onClick={() => onChange(parts.map(part => part.key), !all)}
      className="grid h-11 w-11 shrink-0 place-items-center rounded text-amber-300 hover:bg-amber-400/10 disabled:opacity-40">
      <span className={`grid h-6 w-6 place-items-center rounded border border-amber-400 text-sm font-bold ${count ? 'bg-amber-400 text-slate-950' : ''}`}>
        {count && !all ? '−' : '⇄'}
      </span>
    </button>
  );
}

export type PlanningBoardSeibanDrawerProps = {
  cutting?: CuttingSelection;
  searchItems?: readonly Pick<GrindingPlanningBoardItem, 'fseiban' | 'fhincd' | 'fhinmei'>[];
  isOpen: boolean;
  registeredFseibans: readonly string[];
  selectedFseibans: ReadonlySet<string>;
  machineNameBySeiban?: ReadonlyMap<string, string | null>;
  orderReadOnly?: boolean;
  orderBusy?: boolean;
  orderStatus?: string | null;
  registrationError?: string | null;
  onRefreshOrder?: () => void;
  onClose: () => void;
  onRegister: (fseiban: string) => Promise<boolean>;
  onRegisterMany: (fseibans: readonly string[]) => Promise<boolean>;
  onToggle: (fseiban: string) => void;
  onOpenDueDetail: (fseiban: string) => void;
  dueDetailTargetFseiban?: string | null;
  onClear: (shown: readonly string[]) => void;
  onMove: (fseiban: string, direction: 'up' | 'down' | 'top', shown?: readonly string[]) => void;
  candidates?: readonly GrindingPlanningBoardSeibanCandidate[];
  candidatesToday?: string;
  candidatesRangeStart?: string;
  candidatesRangeEnd?: string;
  candidatesLoading?: boolean;
  candidatesError?: boolean;
  candidateScopeKey?: string;
  showCompletedCandidates: boolean;
  onShowCompletedCandidatesChange: (show: boolean) => void;
};

const WEEKDAYS = '日月火水木金土';
function formatReceivedAt(iso: string | null): string {
  if (!iso) return '—';
  const jst = new Date(new Date(iso).getTime() + 9 * 3600_000);
  return `${jst.getUTCMonth() + 1}/${jst.getUTCDate()}(${WEEKDAYS[jst.getUTCDay()]}) ${jst.getUTCHours()}:${String(jst.getUTCMinutes()).padStart(2, '0')}`;
}

export function PlanningBoardSeibanDrawer({
  isOpen,
  cutting,
  searchItems = cutting?.items ?? [],
  registeredFseibans,
  selectedFseibans,
  machineNameBySeiban,
  onClose,
  onRegister,
  onRegisterMany,
  onToggle,
  onOpenDueDetail,
  dueDetailTargetFseiban,
  onClear,
  onMove,
  orderReadOnly = false,
  orderBusy = false,
  orderStatus = null,
  registrationError: externalRegistrationError = null,
  onRefreshOrder,
  candidates = [],
  candidatesToday,
  candidatesLoading = false,
  candidatesError = false,
  candidateScopeKey,
  showCompletedCandidates,
  onShowCompletedCandidatesChange
}: PlanningBoardSeibanDrawerProps) {
  const { gate } = usePlanningBoardOffline();
  const receivedDates = useDScheduleMinutesReceivedDates();
  const { run: runCandidateRegistration, pending: candidateRegistrationPending } = useSingleFlight();
  const hasSavedChecks = Boolean(cutting?.alternatePartKeys.length);
  const [alternateOverride, setAlternateOverride] = useState<boolean>();
  const showAlternate = cutting?.allocation === 'alternate' && (alternateOverride ?? hasSavedChecks);
  useEffect(() => {
    setAlternateOverride(current => isOpen ? current ?? hasSavedChecks : undefined);
  }, [isOpen, hasSavedChecks]);
  const [pickerAnchor, setPickerAnchor] = useState<HTMLElement | null>(null);
  const closePicker = useCallback(() => setPickerAnchor(null), []);
  const [searchOpen, setSearchOpen] = useState(false);
  const [moved, setMoved] = useState<string | null>(null);
  const movedRow = useRef<HTMLLIElement>(null);
  const firstSeiban = registeredFseibans[0];
  useLayoutEffect(() => {
    if (moved === firstSeiban) movedRow.current?.scrollIntoView?.({ block: 'nearest' });
  }, [moved, firstSeiban]);
  useEffect(() => {
    if (!moved) return;
    const timer = setTimeout(() => setMoved(null), 2500);
    return () => clearTimeout(timer);
  }, [moved]);
  const [query, setQuery] = useState('');
  const [registrationError, setRegistrationError] = useState<string | null>(null);
  const [selectedCandidates, setSelectedCandidates] = useState<ReadonlySet<string>>(new Set());
  const [collapsedMachineNames, setCollapsedMachineNames] = useState<ReadonlySet<string>>(new Set());
  const [machineNameDigitQuery, setMachineNameDigitQuery] = useState('');
  const [inputTarget, setInputTarget] = useState<'machine' | 'seiban'>('machine');
  const activeQuery = inputTarget === 'machine' ? machineNameDigitQuery : query;
  const hasCandidateQuery = activeQuery.trim().length > 0;
  const search = useMemo(() => ({ target: inputTarget, value: activeQuery }), [inputTarget, activeQuery]);
  const deferredSearch = useDeferredValue(search);
  const changeActiveQuery = (value: string) => {
    if (inputTarget === 'machine') setMachineNameDigitQuery(value);
    else { setQuery(value); setRegistrationError(null); }
  };
  const orderDisabled = orderReadOnly || orderBusy;
  const listCallbacks = useRef({ onToggle, onMove });
  useLayoutEffect(() => { listCallbacks.current = { onToggle, onMove }; }, [onToggle, onMove]);
  const toggleRegisteredSeiban = useCallback((fseiban: string) => listCallbacks.current.onToggle(fseiban), []);

  useEffect(() => {
    if (!isOpen) {
      setPickerAnchor(null);
      setSearchOpen(false);
      setMoved(null);
      setQuery('');
      setMachineNameDigitQuery('');
      setInputTarget('machine');
      setRegistrationError(null);
    }
  }, [isOpen]);

  useEffect(() => {
    setSelectedCandidates(new Set());
  }, [candidateScopeKey]);

  const indexedCandidates = useMemo(() => candidates.map((candidate) => {
    const machineName = normalizeCandidateMachineName(candidate.machineName);
    return {
      candidate,
      machineName,
      machineDigits: extractInspectionDrawingAsciiDigits(machineName),
      seibanText: candidate.fseiban.toLocaleLowerCase(),
      machineText: machineName.toLocaleLowerCase()
    };
  }), [candidates]);

  const visibleCandidates = useMemo(() => {
    if (!isOpen || !deferredSearch.value.trim()) return [];
    const normalized = normalizeCandidateMachineName(deferredSearch.value).toLocaleLowerCase();
    const digits = extractInspectionDrawingAsciiDigits(deferredSearch.value);
    return indexedCandidates.filter((entry) => {
      if (!showCompletedCandidates && entry.candidate.isCompleted) return false;
      return deferredSearch.target === 'machine'
        ? entry.machineDigits.includes(digits)
        : entry.seibanText.includes(normalized) || entry.machineText.includes(normalized);
    });
  }, [deferredSearch, indexedCandidates, isOpen, showCompletedCandidates]);

  const candidateGroups = useMemo(() => {
    const groups = new Map<string, GrindingPlanningBoardSeibanCandidate[]>();
    for (const entry of visibleCandidates) {
      const { candidate } = entry;
      const machineName = entry.machineName || UNSET_MACHINE_NAME;
      const group = groups.get(machineName) ?? [];
      group.push(candidate);
      groups.set(machineName, group);
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b, 'ja'));
  }, [visibleCandidates]);

  const selectedCandidatesForRegistration = useMemo(() => candidates.filter((candidate) =>
    selectedCandidates.has(candidate.fseiban) &&
    (!candidate.isCompleted || showCompletedCandidates) &&
    !registeredFseibans.includes(candidate.fseiban)
  ), [candidates, registeredFseibans, selectedCandidates, showCompletedCandidates]);
  const selectedCandidateCount = selectedCandidatesForRegistration.length;

  const toggleCandidate = useCallback((fseiban: string, selected: boolean) => {
    setSelectedCandidates((current) => {
      const next = new Set(current);
      if (selected) next.add(fseiban); else next.delete(fseiban);
      return next;
    });
  }, []);

  const registerSelectedCandidates = () => gate.attemptLocal() ? runCandidateRegistration(async () => {
    if (selectedCandidateCount === 0 || orderDisabled) return;
    const fseibans = selectedCandidatesForRegistration.map((candidate) => candidate.fseiban);
    const generation = gate.generation(); const saved = await onRegisterMany(fseibans);
    if (generation !== gate.generation()) return;
    if (saved) {
      setSelectedCandidates((current) => {
        const next = new Set(current);
        for (const fseiban of fseibans) next.delete(fseiban);
        return next;
      });
    }
  }) : Promise.resolve();

  const candidateCards = useMemo(() => (
    <div className="mt-2 grid max-h-[min(42vh,28rem)] grid-cols-2 items-start gap-1.5 overflow-y-auto pr-1">
      {candidateGroups.map(([machineName, group]) => {
        const collapsed = collapsedMachineNames.has(machineName);
        return (
          <div key={machineName} className="rounded border border-slate-800 bg-slate-950/80">
            <button
              type="button"
              className="flex min-h-11 w-full items-center justify-between gap-2 px-2 text-left text-xs font-semibold text-slate-200"
              aria-expanded={!collapsed}
              aria-label={`機種名${machineName}の候補を${collapsed ? '開く' : '閉じる'}`}
              onClick={() => setCollapsedMachineNames((current) => {
                const next = new Set(current);
                if (next.has(machineName)) next.delete(machineName); else next.add(machineName);
                return next;
              })}
            >
              <span className="truncate" title={machineName}>{machineName}</span>
              <span className="shrink-0 text-[10px] text-slate-500">{group.length}件 {collapsed ? '▸' : '▾'}</span>
            </button>
            {!collapsed ? (
              <div className="grid grid-cols-2 gap-1 border-t border-slate-800 p-1.5">
                {group.map((candidate) => {
                  const registered = registeredFseibans.includes(candidate.fseiban);
                  const selected = registered ? selectedFseibans.has(candidate.fseiban) : selectedCandidates.has(candidate.fseiban);
                  const overdue = candidatesToday ? isCandidateOverdue(candidate, candidatesToday) : false;
                  return (
                    <label
                      key={candidate.fseiban}
                      className={`grid min-h-11 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-0.5 rounded border px-2 ${
                        registered ? 'border-slate-800 bg-slate-900/50' : selected ? 'border-emerald-400/60 bg-emerald-950/40' : 'border-slate-800 bg-slate-900'
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="h-4 w-4 shrink-0 accent-emerald-400"
                        checked={selected}
                        disabled={orderDisabled}
                        onChange={(event) => registered ? toggleRegisteredSeiban(candidate.fseiban) : toggleCandidate(candidate.fseiban, event.target.checked)}
                        aria-label={registered ? `${candidate.fseiban}をボードに表示` : `${candidate.fseiban}を登録候補に選択`}
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-mono text-xs font-bold text-white">{candidate.fseiban}</span>
                        <span className={`block text-[10px] ${overdue ? 'font-bold text-rose-300' : 'text-slate-400'}`}>
                          {formatPlanningBoardDate(candidate.dueDate)}
                          <span className={`font-semibold ${registered ? 'text-cyan-300' : 'text-slate-500'}`}>
                            ・{registered ? '登録済み' : candidate.isCompleted ? '完了' : '未登録'}
                          </span>
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  ), [candidateGroups, candidatesToday, collapsedMachineNames, orderDisabled, registeredFseibans, selectedCandidates, selectedFseibans, toggleCandidate, toggleRegisteredSeiban]);

  const selection = useMemo(() => {
    const cd = cutting?.resourceCd;
    return cd ? planningBoardPair(cd, cutting.resources) ?? [cd] : [];
  }, [cutting?.resourceCd, cutting?.resources]);
  const selectResource = (resource: string) => {
    if (resource === '全部') {
      cutting?.onResourceChange(null);
      closePicker();
      return;
    }
    const next = selection.includes(resource) ? selection.filter(cd => cd !== resource) : [...selection, resource].slice(-2);
    cutting?.onResourceChange(next.join('+') || null);
  };
  const alternate = isOpen && showAlternate && cutting;
  const captureRows = usePlanningBoardRowMotion();
  const checked = useMemo(() => alternatePartRanks(cutting?.alternatePartKeys), [cutting?.alternatePartKeys]);
  const items = cutting?.items;
  const allocation = cutting?.allocation;
  const partsBySeiban = useMemo(() => {
    const bySeiban = new Map<string, Map<string, AlternatePart>>();
    if (!isOpen || !items || !allocation || (!selection.length && !showAlternate)) return bySeiban;
    for (const item of items) {
      const resource = resolveGrindingPlanningBoardResource(item, allocation) ?? '未設定';
      if (selection.length && !selection.includes(resource)) continue;
      let parts = bySeiban.get(item.fseiban);
      if (!parts) {
        parts = new Map();
        bySeiban.set(item.fseiban, parts);
      }
      if (showAlternate && movableAlternatePiece(item, resource)) addAlternatePart(parts, item, resource);
    }
    return bySeiban;
  }, [items, allocation, selection, isOpen, showAlternate]);

  const shown = useMemo(() => selection.length ? registeredFseibans.filter(value => partsBySeiban.has(value)) : registeredFseibans,
    [selection, registeredFseibans, partsBySeiban]);
  const moveRegisteredSeiban = useCallback((fseiban: string, direction: 'up' | 'down') => {
    if (selection.length) listCallbacks.current.onMove(fseiban, direction, shown);
    else listCallbacks.current.onMove(fseiban, direction);
  }, [selection, shown]);

  const registeredSeibanList = useMemo(() => isOpen && registeredFseibans.length > 0 ? (
    <ol className="mt-2 overflow-hidden rounded-md border border-slate-800" aria-label="登録製番">
      {registeredFseibans.map((fseiban, index) => {
        const visible = partsBySeiban.get(fseiban);
        const highlighted = moved === fseiban && index === 0;
        const filteredOut = selection.length > 0 && !visible;
        if (filteredOut && !highlighted) return null;
        const parts = visible ? [...visible.values()].sort((a, b) => compareAlternateParts(a, b, checked)) : [];
        const keys = parts.filter(part => checked.has(part.key)).map(part => part.key);
        const selected = selectedFseibans.has(fseiban);
        return (
          <li
            key={fseiban}
            ref={highlighted ? movedRow : undefined}
            className={`grid min-h-11 [content-visibility:auto] [contain-intrinsic-size:auto_2.75rem] ${alternate
              ? 'grid-cols-[2rem_2.75rem_minmax(0,1fr)_2.75rem_2.75rem]'
              : 'grid-cols-[2rem_minmax(0,1fr)_2.75rem_2.75rem]'} items-center border-t border-slate-800 first:border-t-0 ${
              highlighted ? 'bg-violet-950 shadow-[inset_4px_0_0_#a78bfa]' :
              selected ? 'bg-emerald-950 shadow-[inset_3px_0_0_#34d399]' : 'bg-slate-900'
            }`}
          >
            <span className="text-center font-mono text-xs font-semibold tabular-nums text-slate-500">{index + 1}</span>
            {alternate && (parts.length ? <AlternateCheck label={`製番${fseiban}を交互`} parts={parts} checked={checked}
              onChange={alternate.onAlternateChange} disabled={orderDisabled} /> : <span />)}
            <button
              type="button"
              aria-pressed={selected}
              className="flex min-h-11 min-w-0 items-center gap-2.5 px-2 text-left disabled:opacity-50"
              disabled={orderDisabled}
              onClick={() => toggleRegisteredSeiban(fseiban)}
            >
              <span
                aria-hidden="true"
                className={`grid h-[18px] w-[18px] shrink-0 place-items-center rounded border-2 text-xs font-black leading-none ${
                  selected ? 'border-emerald-400 bg-emerald-400 text-slate-950' : 'border-slate-600 text-transparent'
                }`}
              >
                ✓
              </span>
              <span className={`min-w-[9ch] shrink-0 font-mono text-sm font-bold ${selected ? 'text-white' : 'text-slate-300'}`}>{fseiban}</span>
              <span className={`min-w-0 truncate text-xs ${selected ? 'text-emerald-200' : 'text-slate-400'}`}>
                {normalizeCandidateMachineName(machineNameBySeiban?.get(fseiban)) || '機種名未登録'}
              </span>
            </button>
            <button
              type="button"
              className={LIST_ICON_CLASS}
              aria-label={`製番${fseiban}を上へ`}
              disabled={orderDisabled || filteredOut || fseiban === shown[0]}
              onClick={event => { captureRows(event.currentTarget, -1); moveRegisteredSeiban(fseiban, 'up'); }}
            >
              ↑
            </button>
            <button
              type="button"
              className={LIST_ICON_CLASS}
              aria-label={`製番${fseiban}を下へ`}
              disabled={orderDisabled || filteredOut || fseiban === shown.at(-1)}
              onClick={event => { captureRows(event.currentTarget, 1); moveRegisteredSeiban(fseiban, 'down'); }}
            >
              ↓
            </button>
            {alternate && parts.length >= 2 && parts.map((part, position) => (
              <div key={part.key} className="col-span-full flex min-w-0 items-center gap-2 border-t border-slate-800 pl-8 text-xs">
                <AlternateCheck label={`${fseiban} ${part.item.fhincd} ${part.resource}を交互`} parts={[part]} checked={checked}
                  onChange={alternate.onAlternateChange} disabled={orderDisabled} />
                <span className="min-w-0 flex-1 truncate text-slate-200">{part.item.fhinmei}</span>
                <span className="truncate font-mono text-slate-300">{part.item.fhincd}</span>
                {selection.length !== 1 && <b className="font-mono text-sky-300">{part.resource}</b>}
                <span className="shrink-0 font-mono text-amber-200">×{part.units.size}</span>
                {position < keys.length ? ([-1, 1] as const).map(step => <button key={step} type="button" className={`${LIST_ICON_CLASS} shrink-0 ${step === 1 ? '-ml-2' : ''}`}
                  aria-label={`${fseiban} ${part.item.fhincd} ${part.resource}を${step === -1 ? '上' : '下'}へ`} disabled={orderDisabled || position + step < 0 || position + step >= keys.length}
                  onClick={event => { captureRows(event.currentTarget, step); alternate.onAlternateOrder(moveAlternatePart(keys, position, step), keys, [keys[position]!]); }}>{step === -1 ? '↑' : '↓'}</button>)
                  : <span className="w-[5.5rem] shrink-0" />}
              </div>
            ))}
          </li>
        );
      })}
    </ol>
  ) : null, [isOpen, moved, alternate, partsBySeiban, selection, shown, checked, registeredFseibans, selectedFseibans, machineNameBySeiban, orderDisabled, toggleRegisteredSeiban, moveRegisteredSeiban, captureRows]);

  if (!isOpen) return null;

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/65" role="presentation" onClick={onClose} />
      <aside
        className="fixed bottom-0 left-0 top-[var(--planning-board-top-band,0px)] z-50 flex w-[min(40rem,92vw)] flex-col border-r border-slate-700 bg-slate-950 shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="planning-board-seiban-drawer-title"
      >
        <header className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-slate-800 px-3">
          <h2 id="planning-board-seiban-drawer-title" className="text-sm font-bold text-white">製番登録</h2>
          {receivedDates && (
            <div className="ml-auto flex min-w-0 flex-wrap justify-end gap-x-4 text-sm tabular-nums text-slate-400 [&>span]:whitespace-nowrap">
              <span className="mr-1.5">日程メール取得日</span>
              <span><span className="mr-1.5">D社</span><span className="text-slate-300">{formatReceivedAt(receivedDates.D_COMPANY)}</span></span>
              <span><span className="mr-1.5">一般</span><span className="text-slate-300">{formatReceivedAt(receivedDates.INTERNAL)}</span></span>
            </div>
          )}
          <button
            type="button"
            className="grid min-h-11 min-w-11 place-items-center rounded-md text-lg text-slate-300 hover:bg-slate-800 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-300"
            aria-label="製番登録ペインを閉じる"
            onClick={onClose}
          >
            ×
          </button>
        </header>
        {searchOpen && (
          <PlanningBoardSeibanSearch registered={registeredFseibans} items={searchItems} machines={machineNameBySeiban}
            disabled={orderDisabled} onClose={() => setSearchOpen(false)}
            onPick={(fseiban) => {
              onMove(fseiban, 'top');
              setSearchOpen(false);
              setMoved(fseiban);
            }} />
        )}
        <div hidden={searchOpen} className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          <div className="flex flex-wrap items-start gap-2">
            <div className="min-w-0 max-w-full">
            <SeibanSearchRegister
              showVoiceButton
              value={query}
              showKeyboardButton={false}
              onInputFocus={() => setInputTarget('seiban')}
              onChange={(value) => {
                setInputTarget('seiban');
                setQuery(value);
                setRegistrationError(null);
              }}
              onRegister={async (value) => {
                if (!gate.attemptLocal()) return false;
                const generation = gate.generation(); const saved = await onRegister(value);
                if (generation !== gate.generation()) return false;
                if (!saved) setRegistrationError('製番を登録できませんでした。入力値・重複・登録上限を確認してください。');
                return saved;
              }}
              inputPlaceholder="26-1041"
              inputType="search"
              inputDisabled={orderReadOnly}
              registerDisabled={orderDisabled}
              clearOnSuccess
              error={externalRegistrationError || registrationError ? (
                <div className="mt-1 flex items-start justify-between gap-2 text-xs text-rose-300" role="alert">
                  <span>{externalRegistrationError || registrationError}</span>
                  {onRefreshOrder ? <button type="button" className="min-h-9 shrink-0 rounded border border-rose-300/50 px-2 text-rose-200 hover:bg-rose-950/60" onClick={onRefreshOrder}>最新状態を取得</button> : null}
                </div>
              ) : null}
              inputClassName={`min-h-11 min-w-0 w-[10ch] [&::-webkit-search-cancel-button]:appearance-none rounded-md border bg-slate-900 px-2 font-mono text-sm text-white outline-none ${inputTarget === 'seiban' ? 'border-emerald-400 ring-1 ring-emerald-400/20' : 'border-slate-700'}`}
              keyboardButtonClassName="min-h-11 shrink-0 rounded-md border border-slate-700 bg-slate-900 px-2 text-xs font-semibold text-slate-300 hover:border-emerald-300 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-300"
              registerButtonClassName="min-h-11 shrink-0 rounded-md bg-emerald-400 px-3 text-xs font-bold text-slate-950 hover:bg-emerald-300 disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-300"
            />
            </div>
            <button
              type="button"
              onClick={() => setInputTarget('machine')}
              disabled={orderDisabled}
              aria-pressed={inputTarget === 'machine'}
              aria-label="機種名数字検索値"
              className={`flex h-11 w-28 items-center gap-1 rounded-md border bg-slate-900 px-2 text-sm text-white ${inputTarget === 'machine' ? 'border-emerald-400 ring-1 ring-emerald-400/20' : 'border-slate-700'}`}
            >
              <span className="shrink-0 text-xs text-slate-400">機種</span>
              <span className="min-w-0 flex-1 truncate font-mono">{machineNameDigitQuery || '—'}</span>
            </button>
            <label className="ml-auto flex min-h-11 shrink-0 items-center gap-1 text-xs text-slate-300">
              <input type="checkbox" className="accent-emerald-400" checked={showCompletedCandidates} onChange={(event) => onShowCompletedCandidatesChange(event.target.checked)} />
              完了表示
            </label>
          </div>
          <div className="mt-2 space-y-1" data-testid="planning-board-machine-name-search">
            <div className="grid grid-cols-[minmax(0,10fr)_1fr_1fr_1fr] gap-1">
              <KioskDigitTenkey value={activeQuery} onChange={changeActiveQuery} disabled={orderDisabled} maxLength={100} ariaLabel="共通数字テンキー" showReset={false} className="grid grid-cols-10 gap-1" keyClassName={KEY_CLASS} />
              <button type="button" className={KEY_CLASS} disabled={orderDisabled || query.length >= 100} onClick={() => { setInputTarget('seiban'); setQuery(`${query}-`); setRegistrationError(null); }} aria-label="製番にハイフンを入力">−</button>
              <button type="button" className={KEY_CLASS} disabled={orderDisabled || activeQuery.length === 0} onClick={() => changeActiveQuery(activeQuery.slice(0, -1))} aria-label="入力を1文字削除">⌫</button>
              <button type="button" className={KEY_CLASS} disabled={orderDisabled || activeQuery.length === 0} onClick={() => changeActiveQuery('')} aria-label="入力をリセット">↺</button>
            </div>
            <div className="grid grid-cols-[repeat(13,minmax(0,1fr))] gap-1" role="group" aria-label="製番アルファベットキー">
              {LETTER_KEYS.map((letter) => (
                <button key={letter} type="button" className={KEY_CLASS} disabled={orderDisabled || query.length >= 100} onClick={() => { setInputTarget('seiban'); setQuery(`${query}${letter}`); setRegistrationError(null); }}>{letter}</button>
              ))}
            </div>
          </div>
          {orderStatus ? <p className="mt-2 text-xs text-slate-400" role="status">{orderStatus}</p> : null}
          <section className="mt-2" aria-label="納期候補" aria-busy={search !== deferredSearch}>
            {selectedCandidateCount > 0 ? (
              <div className="mt-2 rounded border border-emerald-400/40 bg-emerald-950/40 p-2">
                <div className="grid grid-cols-2 gap-0.5 text-xs text-emerald-100">
                  {selectedCandidatesForRegistration.map((candidate) => (
                    <div key={candidate.fseiban} className="min-w-0 truncate">
                      {candidate.fseiban} · {normalizeCandidateMachineName(candidate.machineName) || '機種名未登録'}
                    </div>
                  ))}
                </div>
                <div className="mt-2 flex justify-end">
                  <button
                    type="button"
                    className="min-h-11 shrink-0 whitespace-nowrap rounded bg-emerald-400 px-3 text-xs font-bold text-slate-950 hover:bg-emerald-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-300 disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label="選択した製番を登録"
                    disabled={orderDisabled || candidateRegistrationPending}
                    aria-busy={candidateRegistrationPending}
                    onClick={() => void registerSelectedCandidates()}
                  >
                    登録
                  </button>
                </div>
              </div>
            ) : null}
            {hasCandidateQuery && candidatesLoading && candidates.length === 0 ? <p className="mt-2 text-xs text-slate-500">候補を取得中…</p> : null}
            {hasCandidateQuery && candidatesError ? <p className="mt-2 text-xs text-rose-300" role="alert">候補を取得できませんでした。再試行します。</p> : null}
            {hasCandidateQuery && search === deferredSearch && !candidatesLoading && !candidatesError && candidateGroups.length === 0 ? <p className="mt-2 text-xs text-slate-500">該当する候補はありません。</p> : null}
            {hasCandidateQuery ? candidateCards : null}
          </section>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-slate-300">登録製番（OR）<span className="ml-1.5 font-normal text-slate-500">{registeredFseibans.length}</span></span>
            <button type="button" aria-label="登録製番を探す" onClick={() => { closePicker(); setMoved(null); setSearchOpen(true); }}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-violet-400 bg-slate-900 px-3 text-sm font-bold text-violet-300">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
                <circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.5 15.5 21 21" />
              </svg>
              探す
            </button>
            <div className="ml-auto flex flex-wrap items-center gap-1">
              {cutting && <>
                <button type="button" aria-label="資源" aria-expanded={Boolean(pickerAnchor)} disabled={cutting.resourceLocked}
                  className="min-h-11 rounded-md border border-sky-500 px-3 text-sm font-bold text-sky-300 disabled:opacity-50"
                  onClick={event => setPickerAnchor(pickerAnchor ? null : event.currentTarget)}>
                  {cutting.resourceCd ?? '資源'}
                </button>
                {pickerAnchor && <PlanningBoardSingleResourcePicker anchor={pickerAnchor} placement="right"
                  resources={['全部', ...cutting.resources.filter(cd => cd !== '未設定')]} resourceCd={cutting.resourceCd}
                  selectedResources={selection.length ? selection : ['全部']} resourceNameMap={cutting.resourceNameMap}
                  onSelect={selectResource} onClose={closePicker} />}
                {allocation === 'alternate' && <button type="button" aria-pressed={showAlternate} onClick={() => setAlternateOverride(!showAlternate)}
                  className={`min-h-11 rounded-md border border-amber-400 px-3 text-sm font-bold ${showAlternate ? 'bg-amber-400 text-slate-950' : 'text-amber-300'}`}>
                  交互
                </button>}
              </>}
              <button
                type="button"
                className="min-h-11 rounded-md px-2 text-xs font-semibold text-cyan-300 hover:bg-slate-900 hover:text-cyan-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50"
                onClick={() => {
                  if (dueDetailTargetFseiban) onOpenDueDetail(dueDetailTargetFseiban);
                }}
                disabled={!dueDetailTargetFseiban}
                aria-label={dueDetailTargetFseiban ? `製番${dueDetailTargetFseiban}の納期詳細を開く` : '納期詳細を開く（製番未選択）'}
              >
                納期詳細{dueDetailTargetFseiban ? `: ${dueDetailTargetFseiban}` : ''}
              </button>
              <button
                type="button"
                className="min-h-11 rounded-md px-2 text-xs font-semibold text-slate-400 hover:bg-slate-900 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-300"
                onClick={() => onClear(shown)}
                disabled={orderDisabled || (selection.length > 0 && !shown.length)}
              >
                全て解除
              </button>
            </div>
          </div>
          {registeredSeibanList}
          {registeredFseibans.length === 0 ? <p className="mt-4 text-xs text-slate-500">登録製番がありません。</p> : null}
        </div>
      </aside>
    </>
  );
}
