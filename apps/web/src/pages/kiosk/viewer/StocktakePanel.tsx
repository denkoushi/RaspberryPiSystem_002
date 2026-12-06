import { STOCKTAKE_PHOTO_SLOTS, stocktakeHasPart, stocktakeHasPhoto, stocktakePartKey, type StocktakePart, type StocktakeMailScope, type StocktakeTargetDto } from '@raspi-system/slip-match-core';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { deleteStocktakeTarget, mailStocktakePdf, setStocktakePart, stocktakeErrorMessage, stocktakeTargetsQuery } from '../../../api/domains/stocktake';
import { Dialog } from '../../../components/ui/Dialog';
import { normalizeMachineName } from '../../../features/kiosk/productionSchedule/machineName';
import { alnumRows } from '../../../features/kiosk/viewer/viewerSearch';
import { keyBase } from '../../../features/kiosk/viewer/ViewerSearchOverlay';
import {
  filterStocktakeTargets, groupStocktakeTargets, stocktakeFilters, StocktakeMarks, StocktakePartCandidates,
  stocktakePartLine, StocktakePartName, StocktakePhoto, stocktakeTotal
} from '../../../features/stocktake/stocktakeView';
import { formatTokyoDateTime } from '../../../lib/tokyo-date-time';

import type { StocktakeFilter } from '../../../features/stocktake/stocktakeView';
import type { FormEvent } from 'react';

const segment = 'inline-flex shrink-0 overflow-hidden rounded-xl border border-inv-line2';
const chip = 'h-11 whitespace-nowrap bg-inv-s2 px-3.5 text-base font-bold text-inv-muted aria-pressed:bg-inv-cyan aria-pressed:text-inv-cyan-ink';
const button = 'rounded-xl border border-inv-line2 bg-inv-s2 px-4 font-extrabold text-inv-text disabled:opacity-50';
const mailKeys = [...alnumRows.flat().filter(key => /^[0-9A-Z-]$/.test(key)).map(key => key.toLowerCase()), '.', '_', 'クリア', '⌫'];
const dialog = '!rounded-[18px] !border-inv-line2 !bg-inv-s1 !text-inv-text [color-scheme:dark]';


function ShelfAndCount({ target }: { target: StocktakeTargetDto }) {
  return <>棚 <b className="break-all text-inv-amber">{target.shelfName ?? '—'}</b>
    {'\u3000'}個数 <b className="text-[#fb923c]">{target.countedQuantity ?? '—'}</b></>;
}

function StocktakeDetail({ target, siblings, onLink, onDelete }: {
  target: StocktakeTargetDto; siblings: StocktakeTargetDto[]; onLink: () => void; onDelete: () => void;
}) {
  return <div className="grid h-[330px] max-h-[36dvh] shrink-0 grid-cols-[repeat(3,minmax(0,1fr))_minmax(0,0.8fr)] gap-2.5 border-t-2 border-inv-line2 bg-inv-s1 p-3">
    {STOCKTAKE_PHOTO_SLOTS.map(slot => <div key={slot} className="grid min-h-0 min-w-0 place-items-center overflow-hidden rounded-[10px] bg-inv-s3 text-inv-faint">
      {stocktakeHasPhoto(target, slot) ? <StocktakePhoto target={target} slot={slot} fit="contain" /> : '写真' + slot + 'なし'}
    </div>)}
    <div className="flex min-w-0 flex-col gap-1.5 overflow-y-auto">
      <h3 className="break-words text-[22px] font-black"><StocktakePartName target={target} tablet /></h3>
      {stocktakeHasPart(target) ? <p className="text-[15px]">
        製番 <b className="break-all">{target.fseiban}</b>{'\u3000'}品番 <b className="break-all">{target.fhincd}</b>
      </p> : <button type="button" onClick={onLink}
        className="min-h-[52px] self-start rounded-xl border-2 border-inv-red bg-inv-s2 px-3 text-lg font-black text-inv-red">
        部品を決める
      </button>}
      <p className="text-[15px]"><ShelfAndCount target={target} /></p>
      {siblings.length > 1 && <p className="text-[15px]">
        同じ部品 {siblings.map((record, index) => <span key={record.id}>
          {index > 0 && '、'}<b className="break-all text-inv-amber">{record.shelfName ?? '棚なし'}</b> ×{record.countedQuantity ?? '—'}
        </span>)}{'\u3000'}合計 <b className="text-[#fb923c]">×{stocktakeTotal(siblings) ?? '—'}</b>
      </p>}
      {([['移動票', target.transferOrderBarcodeRaw, 'border-inv-cyan'], ['現品票', target.actualSlipRaw, 'border-inv-violet']] as const)
        .map(([label, value, color]) => <section key={label} className={'rounded-[10px] border-t-[3px] bg-inv-s2 px-2.5 py-1.5 ' + color}>
          <h4 className="text-[13px] text-inv-muted">{label}</h4>
          <p className={'break-all font-mono text-lg font-extrabold' + (value && target.slipMatch === false ? ' text-inv-red' : '')}>{value ?? '—'}</p>
        </section>)}
      <button type="button" onClick={onDelete}
        className="min-h-[52px] shrink-0 self-start rounded-xl border-2 border-inv-red bg-inv-s2 px-3 text-lg font-black text-inv-red">
        この記録を消す
      </button>
    </div>
  </div>;
}

function StocktakeDeleteDialog({ target, onClose, onDeleted }: {
  target: StocktakeTargetDto; onClose: () => void; onDeleted: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function remove() {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      await deleteStocktakeTarget(target.id);
      await onDeleted();
    } catch (failure) {
      setError(stocktakeErrorMessage(failure, '記録を消せません'));
      setPending(false);
    }
  }

  return <Dialog isOpen onClose={() => { if (!pending) onClose(); }} ariaLabel="この記録を消す" size="lg"
    className={dialog + ' w-full max-w-[620px] !p-[22px]'} overlayZIndex={65}>
    <div className="flex flex-col gap-3.5" aria-busy={pending}>
      <h2 className="break-words text-2xl font-black">{stocktakeHasPart(target) ? target.partName ?? target.fhincd : '部品未定'}</h2>
      <p className="text-lg text-inv-muted">棚 <b className="break-all text-inv-amber">{target.shelfName ?? '—'}</b></p>
      {error && <p role="alert" className="text-inv-red">{error}</p>}
      <div className="flex justify-end gap-2.5">
        <button type="button" className={button + ' h-14 px-6 text-xl'} onClick={onClose} disabled={pending}>やめる</button>
        <button type="button" className="h-14 rounded-xl border-2 border-inv-red bg-inv-s2 px-6 text-xl font-black text-inv-red disabled:opacity-50"
          onClick={() => void remove()} disabled={pending}>消す</button>
      </div>
    </div>
  </Dialog>;
}

function StocktakeLinkDialog({ target, onClose, onLinked }: {
  target: StocktakeTargetDto; onClose: () => void; onLinked: (saved: StocktakeTargetDto) => Promise<void>;
}) {
  const [search, setSearch] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function link(part: StocktakePart) {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      await onLinked(await setStocktakePart(target.id, part));
    } catch (failure) {
      setError(stocktakeErrorMessage(failure, '部品を決められません'));
    } finally {
      setPending(false);
    }
  }

  return <Dialog isOpen onClose={() => { if (!pending) onClose(); }} ariaLabel="部品を決める" size="lg"
    className={dialog + ' w-full max-w-[620px] !p-[22px]'} overlayZIndex={65}>
    <div className="flex flex-col gap-3.5" aria-busy={pending}>
      <h2 className="text-2xl font-black">部品を決める</h2>
      <div className="flex flex-wrap items-center gap-3.5">
        <div className="flex gap-1.5">
          {STOCKTAKE_PHOTO_SLOTS.map(slot => <div key={slot} className="h-[120px] w-[90px] overflow-hidden rounded-lg bg-inv-s3">
            {stocktakeHasPhoto(target, slot) && <StocktakePhoto target={target} slot={slot} />}
          </div>)}
        </div>
        <p className="text-lg text-inv-muted"><ShelfAndCount target={target} /></p>
      </div>
      <input aria-label="部品を探す" placeholder="製番・品番・品名" maxLength={100} value={search} onChange={event => setSearch(event.target.value)}
        className="h-14 rounded-xl border-2 border-inv-line2 bg-inv-bg px-3.5 font-mono text-[22px]" />
      {error && <p role="alert" className="text-inv-red">{error}</p>}
      <StocktakePartCandidates search={search} busy={pending} onSelect={part => void link(part)} tablet />
      <div className="flex justify-end">
        <button type="button" className={button + ' h-14 px-6 text-xl'} onClick={onClose} disabled={pending}>やめる</button>
      </div>
    </div>
  </Dialog>;
}

function StocktakeMailDialog({ targets, domain, onClose, onSent }: {
  targets: StocktakeTargetDto[]; domain: string; onClose: () => void; onSent: () => void;
}) {
  const [scope, setScope] = useState<StocktakeMailScope>('all');
  const [localPart, setLocalPart] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [previewTime] = useState(() => formatTokyoDateTime(new Date()));
  const rows = filterStocktakeTargets(targets, scope);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError('');
    try {
      await mailStocktakePdf(localPart.trim(), scope);
      onSent();
    } catch (error) {
      setError(stocktakeErrorMessage(error, '送信できませんでした'));
    } finally {
      setPending(false);
    }
  }

  return <Dialog isOpen onClose={() => { if (!pending) onClose(); }} ariaLabel="PDF をメールで送る" size="lg"
    className={dialog + ' w-full max-w-[620px] !p-[22px]'} overlayZIndex={65}>
    <form onSubmit={send} className="flex flex-col gap-3.5" aria-busy={pending}>
      <h2 className="text-2xl font-black">PDF をメールで送る</h2>
      <div className="flex flex-wrap gap-2">
        {([['all', '全部'], ['todo', '入力中だけ']] as const).map(([key, label]) => <button type="button"
          key={key} aria-pressed={scope === key} disabled={pending} onClick={() => setScope(key)}
          className={button + ' h-[52px] text-lg aria-pressed:border-inv-cyan aria-pressed:bg-inv-cyan aria-pressed:text-inv-cyan-ink'}>{label}</button>)}
      </div>
      <div className="max-h-[300px] overflow-auto rounded-md [@media(max-height:900px)]:max-h-[150px] bg-white p-3 text-[11px] text-[#111] [color-scheme:light]">
        <strong>棚卸 部品 {rows.length}件{'\u3000'}{previewTime}</strong>
        <table className="w-full table-fixed border-collapse text-left [&_td]:border [&_td]:border-[#999] [&_td]:px-1 [&_td]:py-0.5 [&_th]:border [&_th]:border-[#999] [&_th]:px-1">
          <thead><tr>{['品名', '製番', '品番', '機種名', '棚', '個数', '移動票 / 現品票', '写真']
            .map(label => <th key={label} scope="col" className={label === '写真' ? 'w-[88px]' : ''}>{label}</th>)}</tr></thead>
          <tbody>{rows.slice(0, 6).map(target => <tr key={target.id} className="break-all">
            {[stocktakeHasPart(target) ? target.partName ?? target.fhincd : '部品未定', target.fseiban, target.fhincd,
              normalizeMachineName(target.machineName), target.shelfName, target.countedQuantity,
              [target.transferOrderBarcodeRaw, target.actualSlipRaw].filter(Boolean).join(' / ')]
              .map((value, index) => <td key={index}>{value}</td>)}
            <td><div aria-hidden className="flex gap-0.5">{STOCKTAKE_PHOTO_SLOTS.map(slot => <span key={slot}
              className={'h-[34px] w-[26px] ' + (stocktakeHasPhoto(target, slot) ? 'bg-[#ccc]' : 'border border-dashed border-[#aaa]')} />)}</div></td>
          </tr>)}</tbody>
        </table>
      </div>
      <label className="flex flex-wrap items-baseline gap-2 text-lg text-inv-muted">
        宛先
        <input required maxLength={64} disabled={pending} autoCapitalize="none" spellCheck={false} inputMode="none" value={localPart}
          aria-label="宛先" onChange={event => setLocalPart(event.target.value)}
          className="min-w-0 max-w-52 flex-1 border-b-2 border-inv-line2 bg-inv-bg px-2 py-1 font-mono font-bold text-inv-text" />
        <strong className="break-all font-mono text-inv-text">@{domain}</strong>
      </label>
      <div className="grid grid-cols-10 gap-1.5">
        {mailKeys.map(key => <button key={key} type="button" disabled={pending}
          aria-label={key === '⌫' ? '1文字消す' : undefined}
          onClick={() => setLocalPart(value => key === 'クリア' ? '' : key === '⌫' ? value.slice(0, -1) : (value + key).slice(0, 64))}
          className={`${keyBase} ${key.length > 1 || key === '⌫' ? 'text-lg' : 'text-2xl'} text-inv-text`}>{key}</button>)}
      </div>
      {error && <p role="alert" className="text-inv-red">{error}</p>}
      <div className="flex justify-end gap-2.5">
        <button type="button" className={button + ' h-14 px-6 text-xl'} onClick={onClose} disabled={pending}>やめる</button>
        <button className="h-14 rounded-xl bg-inv-cyan px-6 text-xl font-black text-inv-cyan-ink disabled:opacity-50"
          type="submit" disabled={pending || !localPart.trim()}>送る</button>
      </div>
    </form>
  </Dialog>;
}

export function StocktakePanel({ targets, completed, mailDomain, search, searchOpen, onSearch, onCloseSearch }: {
  targets: StocktakeTargetDto[];
  completed: number;
  mailDomain: string | null;
  search: string;
  searchOpen: boolean;
  onSearch: (value: string) => void;
  onCloseSearch: () => void;
}) {
  const [filter, setFilter] = useState<StocktakeFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mailOpen, setMailOpen] = useState(false);
  const queryClient = useQueryClient();
  const [linkId, setLinkId] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const groups = groupStocktakeTargets(targets);
  const linkTarget = targets.find(target => target.id === linkId);
  const deleteTarget = targets.find(target => target.id === deleteId);
  const visible = filterStocktakeTargets(targets, filter, search);
  const selected = visible.find(target => target.id === selectedId) ?? visible[0];

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 1500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function onLinked(saved: StocktakeTargetDto) {
    const hadPart = groups.get(stocktakePartKey(saved))?.some(record => record.id !== saved.id);
    queryClient.setQueryData(stocktakeTargetsQuery.queryKey, old => old
      && { ...old, targets: old.targets.map(record => record.id === saved.id ? saved : record) });
    await queryClient.invalidateQueries({ queryKey: stocktakeTargetsQuery.queryKey });
    setSelectedId(saved.id);
    setLinkId(null);
    setNotice(hadPart ? '部品を決めました。同じ部品の記録とつながりました' : '部品を決めました');
  }

  async function onDeleted() {
    if (!deleteTarget) return;
    queryClient.setQueryData(stocktakeTargetsQuery.queryKey, old => old
      && { ...old, targets: old.targets.filter(record => record.id !== deleteTarget.id) });
    await queryClient.invalidateQueries({ queryKey: stocktakeTargetsQuery.queryKey });
    setSelectedId(null);
    setDeleteId(null);
  }

  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-inv-line px-3 py-2.5">
      <div role="group" aria-label="絞り込み" className={segment}>
        {stocktakeFilters.map(([key, label]) => <button key={key} type="button" className={chip}
          aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>)}
      </div>
      <span className="ml-1 text-xl font-black tabular-nums">{completed}<small className="text-[15px] font-bold text-inv-muted"> / {targets.length} 入力済</small></span>
      <button type="button" className={button + ' ml-auto h-12 text-lg'} disabled={!mailDomain}
        onClick={() => { setNotice(''); setMailOpen(true); }}>PDF をメール</button>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto">
      {visible.map(target => <button key={target.id} type="button" aria-current={target.id === selected?.id}
        onClick={() => setSelectedId(target.id)}
        className="grid w-full grid-cols-[minmax(0,1fr)_minmax(0,140px)_minmax(48px,76px)_minmax(52px,84px)_minmax(72px,96px)_minmax(48px,76px)] items-center gap-2.5 border-b border-inv-line px-3 py-3 text-left aria-[current=true]:bg-inv-cyan/[.14]">
        <span className="min-w-0">
          <strong className="block truncate text-[22px] font-black">
            <StocktakePartName target={target} places={groups.get(stocktakePartKey(target))?.length} tablet />
          </strong>
          <span className="block truncate font-mono text-[17px] text-inv-muted">{stocktakePartLine(target, true)}</span>
        </span>
        <span className="truncate text-right text-[19px] font-extrabold text-inv-amber">{target.shelfName ?? '—'}</span>
        <StocktakeMarks target={target} tablet />
      </button>)}
    </div>
    {selected && <StocktakeDetail target={selected} siblings={groups.get(stocktakePartKey(selected)) ?? []}
      onLink={() => { setNotice(''); setLinkId(selected.id); }} onDelete={() => { setNotice(''); setDeleteId(selected.id); }} />}
    {deleteTarget && <StocktakeDeleteDialog key={deleteTarget.id} target={deleteTarget} onClose={() => setDeleteId(null)} onDeleted={onDeleted} />}
    {linkTarget && <StocktakeLinkDialog key={linkTarget.id} target={linkTarget} onClose={() => setLinkId(null)} onLinked={onLinked} />}
    {mailOpen && mailDomain && <StocktakeMailDialog targets={targets} domain={mailDomain} onClose={() => setMailOpen(false)}
      onSent={() => { setMailOpen(false); setNotice('送りました'); }} />}
    {searchOpen && <Dialog isOpen onClose={onCloseSearch} ariaLabel="検索" className={dialog} overlayZIndex={65}>
      <form onSubmit={event => { event.preventDefault(); onCloseSearch(); }} className="flex gap-2">
        <input aria-label="検索" placeholder="製番・品番・品名" value={search} onChange={event => onSearch(event.target.value)}
          className="h-12 min-w-0 flex-1 rounded-xl border border-inv-line2 bg-inv-bg px-3 text-xl" />
        <button type="submit" className={button}>検索</button>
      </form>
    </Dialog>}
    {notice && <div role="status" className="pointer-events-none absolute bottom-[110px] left-1/2 z-10 -translate-x-1/2 rounded-[14px] bg-inv-text px-[22px] py-3 text-[22px] font-black text-center text-inv-bg">{notice}</div>}
  </div>;
}
