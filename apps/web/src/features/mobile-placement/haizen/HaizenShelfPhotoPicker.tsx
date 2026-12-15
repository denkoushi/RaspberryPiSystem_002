import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';

import { Dialog } from '../../../components/ui/Dialog';
import { retryMobileServer, useMobileConnectivity } from '../connectivity';
import { isHaizenSpeechAvailable, recognizeSpeechNative, stopSpeechNative } from '../haizenNative';
import { sortShelvesBySetting } from '../registeredShelves';
import { readRegisteredShelvesSavedAt } from '../shelfListCache';
import { ShelfPhoto } from '../shelfPhoto/ShelfPhoto';
import { haizenPhoneStyle, haizenTabletStyle, hp } from '../ui/haizenPhoneTokens';

import { HaizenConnectionNotice } from './HaizenConnectionNotice';
import { HaizenHeader } from './HaizenHeader';
import { HaizenShelfPhotoViewer } from './HaizenShelfPhotoViewer';
import { matchShelfBySpeech } from './matchShelfBySpeech';
import { prioritizeShelves } from './partShelfOrder';

import type { RegisteredShelfEntryDto } from '../registeredShelves';

/** Only one list may hold the native recognizer; the compact list stays mounted under the full-screen picker. */
let speechActive = false;

type ShelfPhotoListProps = {
  onVoiceSelect?: (code: string) => void;
  shelfCounts?: Record<string, number>;
  shelves: RegisteredShelfEntryDto[]; previousShelfCodes: string[]; selected: string;
  loading: boolean; error: boolean; onRetry: () => void; onSelect: (code: string) => void;
  wide?: boolean;
};

/** Machine chips and the scrollable photo grid; shared by the full-screen picker and the 配膳 tab. */
export function HaizenShelfPhotoList({ priorityShelfCodes, onVoiceSelect, shelfCounts, shelves, previousShelfCodes, selected, loading, error, onRetry, onSelect, wide = false, compact = false, onView, disabled = false, onExpand, onScan, children, renderHeader, notice, allShelvesToggle }: ShelfPhotoListProps & {
  priorityShelfCodes?: string[];
  onScan?: () => void; compact?: boolean; onView?: (shelf: RegisteredShelfEntryDto) => void;
  /** Dims the grid until the 移動票 is read. */ disabled?: boolean;
  /** Shows a button that opens the full-screen picker. */ onExpand?: () => void;
  /** Loading or retry state between the chips and the grid. */ children?: ReactNode;
  allShelvesToggle?: { pressed: boolean; onToggle: () => void };
  renderHeader?: (speechButton: ReactNode) => ReactNode;
  /** Replaces the error message while the server cannot be reached. */ notice?: ReactNode;
}) {
  const [viewer, setViewer] = useState<RegisteredShelfEntryDto | null>(null);
  const [filter, setFilter] = useState(!shelfCounts && previousShelfCodes.length && (!selected || previousShelfCodes.includes(selected)) ? 'previous' : 'all');
  const [speechAvailable] = useState(isHaizenSpeechAvailable);
  const [listening, setListening] = useState(false);
  const listeningRef = useRef(false);
  const mounted = useRef(true);
  const [speechFilter, setSpeechFilter] = useState<{ text: string; codes: string[] } | null>(null);
  const latest = useRef({ shelves, previousShelfCodes, onSelect, onVoiceSelect, disabled });
  useEffect(() => { latest.current = { shelves, previousShelfCodes, onSelect, onVoiceSelect, disabled }; }, [shelves, previousShelfCodes, onSelect, onVoiceSelect, disabled]);
  const shelfKey = shelves.map((s) => s.shelfCodeRaw).join('\n');
  useEffect(() => { setSpeechFilter(null); }, [shelfKey]);
  useEffect(() => {
    mounted.current = true;
    if (!compact && speechActive) stopSpeechNative();
    return () => {
      mounted.current = false;
      if (listeningRef.current) stopSpeechNative();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- compact never changes for a mounted list
  useEffect(() => { if (disabled && listeningRef.current) stopSpeechNative(); }, [disabled]);
  const speech = async () => {
    setSpeechFilter(null);
    if (listeningRef.current) { stopSpeechNative(); return; }
    if (speechActive) return;
    listeningRef.current = true;
    speechActive = true;
    setListening(true);
    try {
      const spoken = await recognizeSpeechNative();
      const current = latest.current;
      if (!mounted.current || current.disabled || spoken.status !== 'ok') return;
      const match = matchShelfBySpeech(spoken.texts, current.shelves, current.previousShelfCodes);
      if (match?.shelves.length === 1) {
        setFilter('all');
        (current.onVoiceSelect ?? current.onSelect)(match.shelves[0].shelfCodeRaw);
      } else if (match) {
        setFilter('all');
        setSpeechFilter({ text: match.text, codes: match.shelves.map((s) => s.shelfCodeRaw) });
      }
    } catch {
      // Keep the selection unchanged when native recognition fails or is cancelled.
    } finally {
      listeningRef.current = false;
      speechActive = false;
      // Also when hidden by a tab switch: the list is kept, so its button must not stay lit.
      setListening(false);
    }
  };
  const speechButton = speechAvailable && <button type="button" aria-label="声で棚を選ぶ" aria-pressed={listening} disabled={disabled} onClick={speech}
    className={`${hp.iconButton} ${compact ? '!h-12 !w-12' : ''} aria-pressed:bg-[var(--hp-shelf)] aria-pressed:text-[var(--hp-bg)]`}>
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5">
      <rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8" />
    </svg>
  </button>;
  const sorted = sortShelvesBySetting(shelves);
  const machines = [...new Set(sorted.flatMap((s) => s.machineName ? [s.machineName] : []))];
  const filters = [...(previousShelfCodes.length ? [{ key: 'previous', label: '前回' }] : []), { key: 'all', label: '全部' },
    ...machines.map((name) => ({ key: `machine:${name}`, label: name }))];
  const filtered = speechFilter ? sorted.filter((s) => speechFilter.codes.includes(s.shelfCodeRaw)) : (compact ? sorted : filter === 'previous'
    ? previousShelfCodes.flatMap((code) => sorted.filter((s) => s.shelfCodeRaw === code))
    : sorted.filter((s) => filter === 'all' || `machine:${s.machineName}` === filter));
  const ordered = shelfCounts ? [...filtered].sort((a, b) => (shelfCounts[b.shelfCodeRaw] ?? 0) - (shelfCounts[a.shelfCodeRaw] ?? 0)) : filtered;
  const groups = new Map<string | null, RegisteredShelfEntryDto[]>();
  for (const shelf of ordered) {
    const name = shelfCounts ? null : shelf.machineName ?? null;
    const group = groups.get(name) ?? [];
    group.push(shelf);
    groups.set(name, group);
  }
  if (compact && priorityShelfCodes?.length) {
    const prioritized = prioritizeShelves([...groups.values()].flat(), priorityShelfCodes);
    groups.clear();
    groups.set(null, prioritized);
  }
  const pad = compact ? '' : 'px-3.5';
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tile = grid.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!grid.current || !tile) return;
    const box = grid.current.getBoundingClientRect();
    const rect = tile.getBoundingClientRect();
    if (rect.top < box.top || rect.bottom > box.bottom) grid.current.scrollTop += rect.top - box.top - 8;
  }, [selected, loading, error, shelves, filter, speechFilter]);
  return <>
    {renderHeader?.(speechButton)}
    {notice}
    {!compact && <div className={`flex shrink-0 items-center gap-1.5 pb-2 ${pad} ${disabled ? 'opacity-35' : ''}`}>
      <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto">
        {filters.map((f) => <button key={f.key} type="button" className={hp.chip} aria-pressed={filter === f.key} disabled={disabled} onClick={() => { setSpeechFilter(null); setFilter(f.key); }}>{f.label}</button>)}
      </div>
      {!renderHeader && speechButton}
      {onExpand && <button type="button" aria-label="大きい画面で選ぶ" className={`${hp.chip} !h-[52px] w-[52px] shrink-0 !px-0 !text-2xl`} disabled={disabled} onClick={onExpand}>⤢</button>}
    </div>}
    <div className="relative flex min-h-0 flex-1 flex-col">
    {speechFilter && <div className={`shrink-0 pb-2 ${pad} ${compact ? 'pr-24' : ''}`}>
      <button type="button" className={hp.chip} aria-label={`${speechFilter.text} の絞り込みを解除`} disabled={disabled} onClick={() => setSpeechFilter(null)}>{speechFilter.text} ×</button>
    </div>}
    {children}
    {loading ? <p className={hp.empty}>読込中…</p> : error ? !notice && <div role="alert" className={hp.empty}>棚を取得できませんでした <button className={hp.mini} onClick={onRetry}>再試行</button></div>
      : <div ref={grid} aria-disabled={disabled || undefined} className={`grid min-h-0 flex-1 auto-rows-max content-start gap-2 overflow-y-auto ${disabled ? 'pointer-events-none opacity-35' : ''} ${wide ? 'grid-cols-3' : 'grid-cols-2'} ${compact ? 'pb-2' : `${pad} ${hp.hermesBottomPadding}`}`}>
        {[...groups].map(([machineName, group]) => <Fragment key={machineName === null ? 'other' : `machine:${machineName}`}>
          {!compact && !shelfCounts && <h3 className="col-span-full flex items-baseline gap-2 pt-2 text-base font-bold">
            {machineName ?? 'その他'}<small className={`text-xs ${hp.muted}`}>{group.length}棚</small>
          </h3>}
          {group.map((s) => <HaizenShelfPhotoTile key={s.shelfCodeRaw} shelf={s} compact={compact}
            priority={compact && priorityShelfCodes?.includes(s.shelfCodeRaw)}
            selected={selected === s.shelfCodeRaw} previous={s.shelfCodeRaw === previousShelfCodes[0]}
            count={shelfCounts?.[s.shelfCodeRaw]} disabled={disabled} onClick={() => {
              setSpeechFilter(null);
              if (selected === s.shelfCodeRaw) (onView ?? setViewer)(s);
              else onSelect(s.shelfCodeRaw);
            }} />)}
        </Fragment>)}
        {!filtered.length && <p className={`${hp.empty} col-span-full`}>棚がありません</p>}
      </div>}
    </div>
    {compact && <div aria-label="棚の操作" className={`flex shrink-0 items-center gap-1.5 ${wide ? 'order-first pb-2' : 'pt-2'} ${disabled ? 'opacity-35' : ''}`}>
      {speechButton}
      {onScan && <button type="button" className={`${hp.iconButton} !h-12 !w-12 font-black`} disabled={disabled} onClick={onScan}>QR</button>}
      <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto">
        {allShelvesToggle && <button type="button" className={`${hp.chip} !h-12 !px-4 !text-base`}
          aria-pressed={allShelvesToggle.pressed} disabled={disabled}
          onClick={() => { setSpeechFilter(null); allShelvesToggle.onToggle(); }}>全部</button>}
        {(!allShelvesToggle || allShelvesToggle.pressed) && machines.map((name) => <button key={name} type="button" disabled={disabled} className={`${hp.chip} !h-12 !px-4 !font-mono !text-base`} onClick={() => {
          const tile = [...(grid.current?.querySelectorAll<HTMLElement>('[data-machine]') ?? [])].find((tile) => tile.dataset.machine === name);
          if (grid.current && tile) grid.current.scrollTo({ top: grid.current.scrollTop + tile.getBoundingClientRect().top - grid.current.getBoundingClientRect().top, behavior: 'auto' });
        }}>{name}</button>)}
      </div>
      {onExpand && <button type="button" aria-label="大きい画面で選ぶ" className={`${hp.iconButton} !h-12 !w-12 text-2xl`} disabled={disabled} onClick={onExpand}>⤢</button>}
    </div>}
    {viewer && <HaizenShelfPhotoViewer shelf={viewer} onClose={() => setViewer(null)} />}
  </>;
}

export function HaizenShelfPhotoTile({ shelf: s, priority, compact, selected, previous, count, disabled, onClick }: {
  shelf: RegisteredShelfEntryDto;
  compact: boolean;
  selected: boolean;
  priority?: boolean;
  previous?: boolean;
  count?: number;
  disabled?: boolean;
  onClick: () => void;
}) {
  return <button type="button" aria-label={`棚 ${[s.machineName, s.direction, s.displayLabel].filter(Boolean).join(' ') || '写真'}`} aria-pressed={selected} disabled={disabled}
    data-machine={priority ? undefined : s.machineName} className={`relative overflow-hidden rounded-[14px] ${compact ? "border-[3px] border-[var(--hp-panel)]" : "border-2 border-[var(--hp-line)]"} bg-[var(--hp-panel)] text-left aria-pressed:border-[var(--hp-shelf)]`}
    onClick={onClick}>
    <span className="relative block">
      <ShelfPhoto shelf={s} label={s.direction || s.displayLabel || '棚'} className="aspect-[4/3] w-full" />
      {compact ? <span className="absolute inset-x-0 bottom-0 bg-[linear-gradient(to_bottom,transparent,rgba(0,0,0,.85)_50%)] px-2 pb-[5px] pt-[22px] leading-[1.15]"><span className={`block truncate font-mono text-xs font-bold ${hp.muted}`}>{s.machineName}</span><b className="block truncate text-xl font-black text-[var(--hp-shelf)]">{[s.direction, s.displayLabel].filter(Boolean).join(" ") || s.shelfCodeRaw}</b></span> : s.direction && <span className="absolute inset-x-0 block bottom-0 bg-[linear-gradient(to_bottom,transparent,rgba(0,0,0,0.78))] pt-4 px-2 pb-1.5">
        <b className="block truncate font-mono text-[var(--hp-shelf)] text-lg">{s.direction}</b>
      </span>}
    </span>
    {previous && <span className="absolute left-1.5 top-1.5 rounded-md bg-[var(--hp-shelf)] px-1.5 py-0.5 text-[11px] font-black text-[var(--hp-bg)]">前回</span>}
    {!!count && <span aria-label={`この製番 ${count}件`} className="absolute right-1.5 bottom-1.5 rounded-md bg-[var(--hp-shelf)] px-1.5 py-0.5 text-sm font-black text-[var(--hp-bg)]">{count}</span>}
    {compact && selected && <span aria-hidden className="absolute right-1.5 top-1.5 grid h-[30px] w-[30px] place-items-center rounded-full bg-[var(--hp-shelf)] text-xl font-black text-[var(--hp-bg)]">✓</span>}
    {!compact && <span className="block pt-1.5 px-2 pb-2"><span className={`block truncate text-xs ${hp.muted}`}>{s.displayLabel || '　'}</span></span>}
  </button>;
}

export function HaizenShelfPhotoPicker({ onClose, onScan, onMaster, wide, ...list }: ShelfPhotoListProps & {
  onClose: () => void; onScan: () => void; onMaster?: () => void;
}) {
  const [viewer, setViewer] = useState<RegisteredShelfEntryDto | null>(null);
  const connected = useMobileConnectivity();
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true);
    await retryMobileServer();
    setRetrying(false);
  };
  // Whichever request proves the server is back, the shelves on screen are read again.
  const wasDisconnected = useRef(false);
  const { onRetry } = list;
  useEffect(() => {
    if (!connected) wasDisconnected.current = true;
    else if (wasDisconnected.current) {
      wasDisconnected.current = false;
      onRetry();
    }
  }, [connected, onRetry]);
  const palette = wide ? haizenTabletStyle : haizenPhoneStyle;
  return <div style={palette}><Dialog isOpen onClose={onClose} ariaLabel="棚を選ぶ" overlayZIndex={60}
    closeOnEsc={!viewer} trapFocus={!viewer}
    className={`!fixed !inset-0 !m-auto !flex !h-dvh !max-h-none !w-full ${wide ? '!max-w-none' : '!max-w-[480px]'} !flex-col !rounded-none !border-0 !bg-transparent !p-0`}>
    {/* The panel is portaled out of the outer div, so the palette and its colors live here. */}
    <div style={palette} className="flex min-h-0 flex-1 flex-col bg-[var(--hp-bg)] text-[var(--hp-ink)]">
      <HaizenShelfPhotoList {...list} wide={wide} onView={setViewer}
        notice={!connected && <HaizenConnectionNotice readAt={readRegisteredShelvesSavedAt()} busy={retrying} onRetry={() => void retry()} />}
        renderHeader={(speechButton) => <HaizenHeader title="棚を選ぶ" onBack={onClose}>
        <div className="ml-auto flex items-center gap-2.5">{speechButton}<button type="button" className={hp.mini} onClick={onScan}>QR</button></div>
      </HaizenHeader>} />
      {onMaster && <footer className={hp.dock}><button type="button" className={hp.mini} onClick={onMaster}>棚マスタ</button></footer>}
    </div>
  </Dialog>{viewer && <HaizenShelfPhotoViewer shelf={viewer} onClose={() => setViewer(null)} />}</div>;
}
