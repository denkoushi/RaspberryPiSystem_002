import { STOCKTAKE_PHOTO_SLOTS, type StocktakeMailScope, type StocktakeTargetDto } from '@raspi-system/slip-match-core';
import { useEffect, useState } from 'react';

import { mailStocktakePdf, stocktakeErrorMessage } from '../../../api/domains/stocktake';
import { Dialog } from '../../../components/ui/Dialog';
import { normalizeMachineName } from '../../../features/kiosk/productionSchedule/machineName';
import {
  filterStocktakeTargets, stocktakeFilters, StocktakeMarks, stocktakePartLine, StocktakePhoto
} from '../../../features/stocktake/stocktakeView';

import type { StocktakeFilter } from '../../../features/stocktake/stocktakeView';
import type { FormEvent } from 'react';

const segment = 'inline-flex shrink-0 overflow-hidden rounded-xl border border-inv-line2';
const chip = 'h-11 whitespace-nowrap bg-inv-s2 px-3.5 text-base font-bold text-inv-muted aria-pressed:bg-inv-cyan aria-pressed:text-inv-cyan-ink';
const button = 'rounded-xl border border-inv-line2 bg-inv-s2 px-4 font-extrabold text-inv-text disabled:opacity-50';
const dialog = '!rounded-[18px] !border-inv-line2 !bg-inv-s1 !text-inv-text [color-scheme:dark]';

const tokyoTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

function StocktakeDetail({ target }: { target: StocktakeTargetDto }) {
  return <div className="grid h-[330px] max-h-[36dvh] shrink-0 grid-cols-[repeat(3,minmax(0,1fr))_minmax(0,0.8fr)] gap-2.5 border-t-2 border-inv-line2 bg-inv-s1 p-3">
    {STOCKTAKE_PHOTO_SLOTS.map(slot => <div key={slot} className="grid min-h-0 min-w-0 place-items-center overflow-hidden rounded-[10px] bg-inv-s3 text-inv-faint">
      {target.photos.some(photo => photo.slot === slot) ? <StocktakePhoto target={target} slot={slot} fit="contain" /> : '写真' + slot + 'なし'}
    </div>)}
    <div className="flex min-w-0 flex-col gap-1.5 overflow-y-auto">
      <h3 className="break-words text-[22px] font-black">{target.partName}</h3>
      <p className="text-[15px]">
        製番 <b className="break-all">{target.fseiban}</b>{'\u3000'}品番 <b className="break-all">{target.fhincd}</b>
      </p>
      <p className="text-[15px]">棚 <b className="break-all text-inv-amber">{target.shelfName ?? '—'}</b></p>
      {([['移動票', target.transferOrderBarcodeRaw, 'border-inv-cyan'], ['現品票', target.actualSlipRaw, 'border-inv-violet']] as const)
        .map(([label, value, color]) => <section key={label} className={'rounded-[10px] border-t-[3px] bg-inv-s2 px-2.5 py-1.5 ' + color}>
          <h4 className="text-[13px] text-inv-muted">{label}</h4>
          <p className={'break-all font-mono text-lg font-extrabold' + (value && target.slipMatch === false ? ' text-inv-red' : '')}>{value ?? '—'}</p>
        </section>)}
    </div>
  </div>;
}

function StocktakeMailDialog({ targets, domain, onClose, onSent }: {
  targets: StocktakeTargetDto[]; domain: string; onClose: () => void; onSent: () => void;
}) {
  const [scope, setScope] = useState<StocktakeMailScope>('all');
  const [localPart, setLocalPart] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [previewTime] = useState(() => tokyoTime.format(new Date()));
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
        {([['all', '全部'], ['todo', '未完了だけ']] as const).map(([key, label]) => <button type="button"
          key={key} aria-pressed={scope === key} disabled={pending} onClick={() => setScope(key)}
          className={button + ' h-[52px] text-lg aria-pressed:border-inv-cyan aria-pressed:bg-inv-cyan aria-pressed:text-inv-cyan-ink'}>{label}</button>)}
      </div>
      <div className="max-h-[300px] overflow-auto rounded-md bg-white p-3 text-[11px] text-[#111] [color-scheme:light]">
        <strong>棚卸し 対象部品 {rows.length}件{'\u3000'}{previewTime}</strong>
        <table className="w-full table-fixed border-collapse text-left [&_td]:border [&_td]:border-[#999] [&_td]:px-1 [&_td]:py-0.5 [&_th]:border [&_th]:border-[#999] [&_th]:px-1">
          <thead><tr>{['品名', '製番', '品番', '機種名', '個数', '棚', '移動票 / 現品票', '写真']
            .map(label => <th key={label} scope="col" className={label === '写真' ? 'w-[88px]' : ''}>{label}</th>)}</tr></thead>
          <tbody>{rows.slice(0, 6).map(target => <tr key={target.id} className="break-all">
            {[target.partName, target.fseiban, target.fhincd, normalizeMachineName(target.machineName), target.quantity, target.shelfName,
              [target.transferOrderBarcodeRaw, target.actualSlipRaw].filter(Boolean).join(' / ')]
              .map((value, index) => <td key={index}>{value}</td>)}
            <td><div aria-hidden className="flex gap-0.5">{STOCKTAKE_PHOTO_SLOTS.map(slot => <span key={slot}
              className={'h-[34px] w-[26px] ' + (target.photos.some(photo => photo.slot === slot) ? 'bg-[#ccc]' : 'border border-dashed border-[#aaa]')} />)}</div></td>
          </tr>)}</tbody>
        </table>
      </div>
      <label className="flex flex-wrap items-baseline gap-2 text-lg text-inv-muted">
        宛先
        <input required maxLength={64} disabled={pending} autoCapitalize="none" spellCheck={false} value={localPart}
          aria-label="宛先" onChange={event => setLocalPart(event.target.value)}
          className="min-w-0 max-w-52 flex-1 border-b-2 border-inv-line2 bg-inv-bg px-2 py-1 font-mono font-bold text-inv-text" />
        <strong className="break-all font-mono text-inv-text">@{domain}</strong>
      </label>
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
  const [sent, setSent] = useState(false);
  const visible = filterStocktakeTargets(targets, filter, search);
  const selected = visible.find(target => target.id === selectedId) ?? visible[0];

  useEffect(() => {
    if (!sent) return;
    const timer = window.setTimeout(() => setSent(false), 1500);
    return () => window.clearTimeout(timer);
  }, [sent]);

  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-inv-line px-3 py-2.5">
      <div role="group" aria-label="絞り込み" className={segment}>
        {stocktakeFilters.map(([key, label]) => <button key={key} type="button" className={chip}
          aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>)}
      </div>
      <span className="ml-1 text-xl font-black tabular-nums">{completed}<small className="text-[15px] font-bold text-inv-muted"> / {targets.length} 完了</small></span>
      <button type="button" className={button + ' ml-auto h-12 text-lg'} disabled={!mailDomain}
        onClick={() => { setSent(false); setMailOpen(true); }}>PDF をメール</button>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto">
      {visible.map(target => <button key={target.id} type="button" aria-current={target.id === selected?.id}
        onClick={() => setSelectedId(target.id)}
        className="grid w-full grid-cols-[minmax(0,1fr)_minmax(0,150px)_repeat(3,minmax(58px,96px))] items-center gap-2.5 border-b border-inv-line px-3 py-3 text-left aria-[current=true]:bg-inv-cyan/[.14]">
        <span className="min-w-0">
          <strong className="block truncate text-[22px] font-black">{target.partName}</strong>
          <span className="block truncate font-mono text-[17px] text-inv-muted">{stocktakePartLine(target)}</span>
        </span>
        <span className="truncate text-right text-[19px] font-extrabold text-inv-amber">{target.shelfName ?? '—'}</span>
        <StocktakeMarks target={target} tablet />
      </button>)}
    </div>
    {selected && <StocktakeDetail target={selected} />}
    {mailOpen && mailDomain && <StocktakeMailDialog targets={targets} domain={mailDomain} onClose={() => setMailOpen(false)}
      onSent={() => { setMailOpen(false); setSent(true); }} />}
    {searchOpen && <Dialog isOpen onClose={onCloseSearch} ariaLabel="検索" className={dialog} overlayZIndex={65}>
      <form onSubmit={event => { event.preventDefault(); onCloseSearch(); }} className="flex gap-2">
        <input aria-label="検索" placeholder="製番・品番・品名" value={search} onChange={event => onSearch(event.target.value)}
          className="h-12 min-w-0 flex-1 rounded-xl border border-inv-line2 bg-inv-bg px-3 text-xl" />
        <button type="submit" className={button}>検索</button>
      </form>
    </Dialog>}
    {sent && <div role="status" className="pointer-events-none absolute bottom-[110px] left-1/2 z-10 -translate-x-1/2 rounded-[14px] bg-inv-text px-[22px] py-3 text-[22px] font-black text-inv-bg">送りました</div>}
  </div>;
}
