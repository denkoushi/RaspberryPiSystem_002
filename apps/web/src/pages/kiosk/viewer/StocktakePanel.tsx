import { STOCKTAKE_PHOTO_SLOTS, stocktakeHasPart, stocktakeHasPhoto, stocktakeHasSlip, stocktakeMailLabel, stocktakeMailParts, stocktakePartMatchKey, type StocktakeMailScope, type StocktakeTargetDto } from '@raspi-system/slip-match-core';
import { useEffect, useMemo, useRef, useState } from 'react';

import { Dialog } from '../../../components/ui/Dialog';
import { BARCODE_FORMAT_PRESET_ALL_COMMON, BarcodeScanModal, KIOSK_STANDARD_BARCODE_SCAN_SESSION } from '../../../features/barcode-scan';
import { SCAN_CAMERA_HOLD_MS } from '../../../features/barcode-scan/heldCameraStream';
import { normalizeMachineName } from '../../../features/kiosk/productionSchedule/machineName';
import { alnumRows, matchesViewerSearch, normalizeViewerWords } from '../../../features/kiosk/viewer/viewerSearch';
import { keyBase, SearchKeyboardOverlay } from '../../../features/kiosk/viewer/ViewerSearchOverlay';
import { stocktakeCameraConstraints } from '../../../features/mobile-placement/shelfPhoto/shelfPhotoCameraConstraints';
import { buildStocktakeItemSearchIndex } from '../../../features/stocktake/stocktakeItemTarget';
import { stocktakeSearchFields, type StocktakeSearchWords } from '../../../features/stocktake/stocktakeSearch';
import {
  buildStocktakeSearchIndex, filterStocktakeTargets, groupStocktakeTargets, stocktakeUnlinkedFirst, stocktakeViewerFilters, StocktakePartName
} from '../../../features/stocktake/stocktakeView';
import { formatTokyoDateTime } from '../../../lib/tokyo-date-time';

import { startStocktakeMail, useStocktakeMailSend } from './stocktakeMailSend';
import { StocktakeDock, StocktakeRecord } from './StocktakeRecord';
import { useStagedRowCount } from './useStagedRowCount';
import { useViewerStocktakeRecord } from './useViewerStocktakeRecord';

import type { StocktakeItemToggle } from './useStocktakeItemToggle';
import type { HaizenOverviewRow } from '../../../api/domains/mobile-placement';
import type { StocktakeViewerFilter } from '../../../features/stocktake/stocktakeView';
import type { FormEvent } from 'react';

const segment = 'inline-flex shrink-0 overflow-hidden rounded-xl border border-inv-line2';
const chip = 'h-11 whitespace-nowrap bg-inv-s2 px-3.5 text-base font-bold text-inv-muted aria-pressed:bg-inv-cyan aria-pressed:text-inv-cyan-ink';
const buttonBase = 'rounded-xl border border-inv-line2 bg-inv-s2 px-4 font-extrabold disabled:opacity-50';
const button = buttonBase + ' text-inv-text';
const mailKeys = [...alnumRows.flat().filter(key => /^[0-9A-Z-]$/.test(key)).map(key => key.toLowerCase()), '.', '_', 'クリア', '⌫'];
const STOCKTAKE_SCAN_CAMERA = { holdMs: SCAN_CAMERA_HOLD_MS, constraints: stocktakeCameraConstraints };
const targetButton = 'h-14 w-[120px] shrink-0 rounded-xl border-2 text-[22px] font-black disabled:opacity-50 '
  + 'border-dashed border-inv-line2 text-inv-faint aria-pressed:border-0 aria-pressed:bg-inv-text aria-pressed:text-inv-bg';
const dialog = '!rounded-[18px] !border-inv-line2 !bg-inv-s1 !text-inv-text [color-scheme:dark]';

function StocktakeMailDialog({ targets, domain, onClose }: {
  targets: StocktakeTargetDto[]; domain: string; onClose: () => void;
}) {
  const [scope, setScope] = useState<StocktakeMailScope>('all');
  const [localPart, setLocalPart] = useState('');
  const [previewTime] = useState(() => formatTokyoDateTime(new Date()));
  const rows = filterStocktakeTargets(targets, scope);

  function send(event: FormEvent) {
    event.preventDefault();
    startStocktakeMail(localPart.trim(), scope);
    onClose();
  }

  return <Dialog isOpen onClose={onClose} ariaLabel="PDF をメールで送る" size="lg"
    className={dialog + ' w-full max-w-[620px] !p-[22px]'} overlayZIndex={65}>
    <form onSubmit={send} className="flex flex-col gap-3.5">
      <h2 className="text-2xl font-black">PDF をメールで送る</h2>
      <div className="flex flex-wrap gap-2">
        {([['all', '全部'], ['todo', '入力中だけ']] as const).map(([key, label]) => <button type="button"
          key={key} aria-pressed={scope === key} onClick={() => setScope(key)}
          className={button + ' h-[52px] text-lg aria-pressed:border-inv-cyan aria-pressed:bg-inv-cyan aria-pressed:text-inv-cyan-ink'}>{label}</button>)}
      </div>
      <div className="max-h-[300px] overflow-auto rounded-md [@media(max-height:900px)]:max-h-[150px] bg-white p-3 text-[11px] text-[#111] [color-scheme:light]">
        <strong>{stocktakeMailLabel(rows.length, 1, stocktakeMailParts(rows.length))}{'\u3000'}{previewTime}</strong>
        {rows.slice(0, 4).map(target => {
          const slips = [target.transferOrderBarcodeRaw, target.actualSlipRaw].filter(Boolean).join(' / ');
          return <div key={target.id} className="mt-2 border-t-2 border-[#111] pt-1.5">
            <div className="flex items-baseline gap-3 font-bold">
              <span className="min-w-0 flex-1 truncate text-[17px]">{stocktakeHasPart(target) ? target.partName ?? target.fhincd : '部品未定'}</span>
              <span className="shrink-0 text-[15px]">{target.shelfName || '—'}</span>
              <span className="w-14 shrink-0 text-right"><small className="text-[10px] font-normal text-[#555]">個数 </small><span className="text-[26px] leading-none">{target.countedQuantity ?? ''}</span></span>
            </div>
            <div className="flex flex-wrap gap-x-4 text-[13px] font-bold">
              {[target.fseiban || '—', target.fhincd || '—', normalizeMachineName(target.machineName) || '—'].map((value, index) => <span key={index}>{value}</span>)}
              {slips && <span className={target.slipMatch === false ? 'text-[#b91c1c]' : ''}>{slips}</span>}
            </div>
            <div aria-hidden className="mt-1 flex justify-between">{STOCKTAKE_PHOTO_SLOTS.map(slot => <span key={slot}
              className={'h-[128px] w-[160px] ' + (stocktakeHasPhoto(target, slot) ? 'bg-[#ccc]' : 'border border-dashed border-[#aaa]')} />)}</div>
          </div>;
        })}
      </div>
      <label className="flex flex-wrap items-baseline gap-2 text-lg text-inv-muted">
        宛先
        <input required maxLength={64} autoCapitalize="none" spellCheck={false} inputMode="none" value={localPart}
          aria-label="宛先" onChange={event => setLocalPart(event.target.value)}
          className="min-w-0 max-w-52 flex-1 border-b-2 border-inv-line2 bg-inv-bg px-2 py-1 font-mono font-bold text-inv-text" />
        <strong className="break-all font-mono text-inv-text">@{domain}</strong>
      </label>
      <div className="grid grid-cols-10 gap-1.5">
        {mailKeys.map(key => <button key={key} type="button"
          aria-label={key === '⌫' ? '1文字消す' : undefined}
          onClick={() => setLocalPart(value => key === 'クリア' ? '' : key === '⌫' ? value.slice(0, -1) : (value + key).slice(0, 64))}
          className={`${keyBase} ${key.length > 1 || key === '⌫' ? 'text-lg' : 'text-2xl'} text-inv-text`}>{key}</button>)}
      </div>
      <div className="flex justify-end gap-2.5">
        <button type="button" className={button + ' h-14 px-6 text-xl'} onClick={onClose}>やめる</button>
        <button className="h-14 rounded-xl bg-inv-cyan px-6 text-xl font-black text-inv-cyan-ink disabled:opacity-50"
          type="submit" disabled={!localPart.trim()}>送る</button>
      </div>
    </form>
  </Dialog>;
}

function StocktakeTodo({ target }: { target: StocktakeTargetDto }) {
  const photos = target.photos.length;
  const marks: [string, boolean][] = [
    [target.countedQuantity == null ? '個数' : '×' + target.countedQuantity, target.countedQuantity != null],
    ['写真' + photos + '/' + STOCKTAKE_PHOTO_SLOTS.length, photos === STOCKTAKE_PHOTO_SLOTS.length],
    ['票', stocktakeHasSlip(target)]
  ];
  return <span className="grid justify-items-end gap-0.5 whitespace-nowrap text-[19px] leading-[1.3]">
    {marks.map(([label, done]) => <span key={label} className={done ? 'font-extrabold text-inv-muted' : 'font-black text-inv-red'}>{label}</span>)}
  </span>;
}

function TargetButton({ row, item }: { row: HaizenOverviewRow; item: StocktakeItemToggle }) {
  return <button type="button" className={targetButton} aria-pressed={item.isTarget(row)} aria-label={'対象 ' + (row.fhinmei ?? row.fhincd)}
    disabled={!item.canToggle(row)} onClick={() => void item.toggle(row)}>対象</button>;
}

export function StocktakePanel({ targets, completed, mailDomain, enabled, words, searchOpen, items, shelfName, item, onToggleEnabled, onWords, onCloseSearch }: {
  targets: StocktakeTargetDto[];
  completed: number;
  mailDomain: string | null;
  enabled: boolean | undefined;
  words: StocktakeSearchWords;
  searchOpen: boolean;
  items: HaizenOverviewRow[];
  shelfName: (code: string) => string;
  item: StocktakeItemToggle;
  onToggleEnabled: () => void;
  onWords: (words: StocktakeSearchWords) => void;
  onCloseSearch: () => void;
}) {
  const [filter, setFilter] = useState<StocktakeViewerFilter>('all');
  const [mailOpen, setMailOpen] = useState(false);
  const [notice, setNotice] = useState<{ text: string; mail?: boolean }>();
  const mail = useStocktakeMailSend();
  const sentSeen = useRef(mail.sent);
  const flow = useViewerStocktakeRecord(targets, text => setNotice({ text }));
  const { target, scan, busy } = flow;
  // The list is drawn in stages, so these are kept between the renders that add rows.
  const groups = useMemo(() => groupStocktakeTargets(targets), [targets]);
  const listFilter = filter === 'items' ? 'all' : filter;
  const visible = useMemo(() => stocktakeUnlinkedFirst(filterStocktakeTargets(targets, listFilter, words)), [targets, listFilter, words]);
  const searchIndex = useMemo(() => buildStocktakeSearchIndex(filterStocktakeTargets(targets, listFilter)), [targets, listFilter]);
  const itemIndex = useMemo(() => buildStocktakeItemSearchIndex(items, shelfName), [items, shelfName]);
  const visibleItems = useMemo(() => {
    const needles = normalizeViewerWords(words);
    return itemIndex.filter(entry => matchesViewerSearch(entry, needles));
  }, [itemIndex, words]);
  const [focusId, setFocusId] = useState<string | null>(null);
  const shownRows = filter === 'items' ? visibleItems : visible;
  const focusIndex = focusId ? shownRows.findIndex(entry => ('row' in entry ? entry.row.id : entry.id) === focusId) : -1;
  // The list is taken off while a record is open, so coming back draws it in stages again instead of all at once.
  const drawn = useStagedRowCount(target ? 0 : shownRows.length, target ? null : filter + '\0' + JSON.stringify(words), focusIndex + 1);
  const rows = useRef(new Map<string, HTMLElement>());
  const searching = searchOpen && !target && scan === null;

  const latest = useRef({ searchOpen, target, flow, onCloseSearch });
  latest.current = { searchOpen, target, flow, onCloseSearch };
  useEffect(() => { if (searchOpen && latest.current.target) latest.current.flow.open(null); }, [searchOpen]);
  useEffect(() => { if (target && latest.current.searchOpen) latest.current.onCloseSearch(); }, [target]);
  useEffect(() => { if (searchOpen && scan !== null) onCloseSearch(); }, [searchOpen, scan, onCloseSearch]);
  useEffect(() => {
    if (!focusId) return;
    rows.current.get(focusId)?.scrollIntoView?.({ block: 'center' });
    const timer = window.setTimeout(() => setFocusId(null), 3000);
    return () => window.clearTimeout(timer);
  }, [focusId]);

  useEffect(() => {
    if (mail.sent === sentSeen.current) return;
    sentSeen.current = mail.sent;
    setNotice({ text: '送りました', mail: true });
  }, [mail.sent]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return <><div className="relative flex min-h-0 flex-1 flex-col">
    {target ? <StocktakeRecord key={target.id} target={target} siblings={groups.get(stocktakePartMatchKey(target)) ?? []}
      targets={targets} flow={flow} /> : <div className="flex min-h-0 flex-1 flex-col" inert={scan !== null}>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-inv-line px-3 py-2.5">
        <div role="group" aria-label="絞り込み" className={segment}>
          {stocktakeViewerFilters.map(([key, label]) => <button key={key} type="button" className={chip}
            aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>)}
        </div>
        <span className="ml-1 text-xl font-black tabular-nums">{completed}<small className="text-[15px] font-bold text-inv-muted"> / {targets.length} 入力済</small></span>
        <button type="button" aria-pressed={enabled === true} disabled={enabled === undefined} onClick={onToggleEnabled}
          className={buttonBase + ' ml-auto h-12 text-lg text-inv-muted aria-pressed:border-inv-cyan aria-pressed:bg-inv-cyan aria-pressed:text-inv-cyan-ink'}>有効</button>
        <button type="button" className={button + ' h-12 text-lg'} disabled={!mailDomain || mail.sending || flow.countsUnsaved}
          onClick={() => { setNotice(undefined); setMailOpen(true); }}>{mail.sending ? '送信中…' : 'PDF をメール'}</button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {filter !== 'items' && !item.ready ? <p className="flex-1 p-3 text-inv-muted">読込中…</p>
          : (filter === 'items' ? visibleItems.length : visible.length) === 0 && <p className="m-auto text-[22px] text-inv-faint">ありません</p>}
        {filter === 'items' && visibleItems.slice(0, drawn).map(({ row }) => <div key={row.id} ref={element => { if (element) rows.current.set(row.id, element); else rows.current.delete(row.id); }}
          className={'grid w-full items-center gap-3 border-b px-3 py-3 '
            + (enabled === false ? 'grid-cols-[minmax(0,1fr)_auto] ' : 'grid-cols-[minmax(0,1fr)_auto_120px] ')
            + (focusId === row.id ? 'border-inv-cyan bg-inv-cyan/15 ring-2 ring-inv-cyan' : 'border-inv-line')}>
          <span className="min-w-0">
            <strong className="block truncate text-[22px] font-black">{row.fhinmei || '—'}</strong>
            <span className="block truncate font-mono text-[17px] text-inv-muted">{[row.fseiban, row.fhincd, normalizeMachineName(row.machineName)].filter(Boolean).join('\u3000')}</span>
          </span>
          <span className="whitespace-nowrap text-right text-[19px] font-extrabold text-inv-amber">{shelfName(row.shelfCodeRaw)}</span>
          {enabled !== false && <TargetButton row={row} item={item} />}
        </div>)}
        {filter !== 'items' && visible.slice(0, drawn).map(target => <button key={target.id} type="button" disabled={busy} ref={element => { if (element) rows.current.set(target.id, element); else rows.current.delete(target.id); }}
          onClick={() => { flow.clearError(); flow.open(target.id); }}
          className={'grid w-full grid-cols-[minmax(0,1fr)_92px] items-center gap-4 border-b py-3 pl-4 pr-3.5 text-left '
            + (focusId === target.id ? 'border-inv-cyan bg-inv-cyan/15 ring-2 ring-inv-cyan' : 'border-inv-line')}>
          <span className="min-w-0">
            <span className="flex items-baseline gap-4">
              <strong className="min-w-0 flex-1 truncate text-2xl font-black">
                <StocktakePartName target={target} places={groups.get(stocktakePartMatchKey(target))?.length} tablet />
              </strong>
              <span className={'shrink-0 whitespace-nowrap rounded-lg px-2.5 text-[22px] font-extrabold '
                + (target.shelfCodeRaw ? 'bg-inv-s3' : 'border border-inv-line2 text-inv-red')}>{target.shelfCodeRaw ? target.shelfName ?? target.shelfCodeRaw : '棚なし'}</span>
            </span>
            <span className="mt-1.5 flex items-center gap-3.5 whitespace-nowrap text-[22px] font-bold">
              {target.fseiban && <span className="font-mono">{target.fseiban}</span>}
              {target.fhincd && <span className="rounded-lg border border-inv-line2 px-2 font-mono">{target.fhincd}</span>}
              <span className="min-w-0 truncate text-inv-muted">{normalizeMachineName(target.machineName)}</span>
            </span>
          </span>
          <StocktakeTodo target={target} />
        </button>)}
      </div>
      {item.ready && <StocktakeDock busy={busy} onSecondary={() => flow.beginRecord()} onScan={() => { flow.clearError(); flow.setScan('next'); }} />}
      {flow.error && <p role="alert" className="pointer-events-none absolute bottom-[126px] right-5 rounded-2xl bg-inv-text px-6 py-3.5 text-[26px] font-black text-inv-bg">{flow.error}</p>}
    </div>}
    <BarcodeScanModal tablet open={scan !== null} formats={BARCODE_FORMAT_PRESET_ALL_COMMON} engine="auto-native" camera={STOCKTAKE_SCAN_CAMERA} {...KIOSK_STANDARD_BARCODE_SCAN_SESSION}
      title="移動票・現品票を読む" showInstructions={false} onSuccess={flow.scanSlip} onAbort={() => flow.setScan(null)} />
    {mailOpen && mailDomain && !flow.countsUnsaved && <StocktakeMailDialog targets={targets} domain={mailDomain} onClose={() => setMailOpen(false)} />}
    {notice && <div role="status" className={'pointer-events-none absolute z-20 bg-inv-text font-black text-inv-bg ' + (notice.mail
      ? 'bottom-[110px] left-1/2 -translate-x-1/2 rounded-[14px] px-[22px] py-3 text-center text-[22px]'
      : 'bottom-[126px] right-5 rounded-2xl px-6 py-3.5 text-[26px]')}>{notice.text}</div>}
  </div>
    {searching && filter === 'items' && <SearchKeyboardOverlay fields={stocktakeSearchFields} index={itemIndex} initialWords={words}
      onClose={onCloseSearch}
      renderHit={({ row }, picked) => <div key={row.id} className={'grid w-full items-center gap-3 border-0 border-b border-inv-line px-4 py-3 text-inv-text '
        + (enabled === false ? 'grid-cols-[minmax(0,1fr)_auto]' : 'grid-cols-[minmax(0,1fr)_auto_120px]')}>
        <button type="button" onClick={() => { onWords(picked); onCloseSearch(); setFocusId(row.id); }} className="min-w-0 border-0 bg-transparent p-0 text-left text-inv-text">
          <strong className="block truncate text-[30px] font-black">{row.fhinmei || '—'}</strong>
          <span className="block truncate text-[22px] font-bold text-inv-muted">製番 <b className="font-mono text-inv-text">{row.fseiban}</b>{'\u3000'}品番 <b className="font-mono text-inv-text">{row.fhincd}</b>{'\u3000'}{normalizeMachineName(row.machineName)}</span>
        </button>
        <span className="whitespace-nowrap text-right text-[22px] font-extrabold text-inv-amber">{shelfName(row.shelfCodeRaw)}</span>
        {enabled !== false && <TargetButton row={row} item={item} />}
      </div>} />}
    {searching && filter !== 'items' && <SearchKeyboardOverlay fields={stocktakeSearchFields} index={searchIndex} initialWords={words}
      onClose={onCloseSearch}
      renderHit={({ target: hit }, picked) => <button key={hit.id} type="button" onClick={() => { onWords(picked); onCloseSearch(); setFocusId(hit.id); }}
        className="grid w-full grid-cols-[minmax(0,1fr)_210px] items-center gap-3 border-0 border-b border-inv-line bg-transparent px-4 py-3 text-left text-inv-text">
        <span className="min-w-0"><strong className="block truncate text-2xl font-black"><StocktakePartName target={hit} tablet /></strong>
          <span className="text-lg text-inv-muted">製番 <b className="font-mono text-inv-text">{hit.fseiban || '—'}</b>{'\u3000'}品番 <b className="font-mono text-inv-text">{hit.fhincd || '—'}</b>{'\u3000'}{normalizeMachineName(hit.machineName)}</span></span>
        <span className="text-right text-[22px] font-extrabold text-inv-amber">{hit.shelfName ?? '—'}</span>
      </button>} />}
  </>;
}
