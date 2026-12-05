import { combineStocktakeSlipMatch, isStocktakeComplete, STOCKTAKE_PHOTO_SLOTS, type StocktakeSlipKind, type StocktakeTargetDto } from '@raspi-system/slip-match-core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import {
  findStocktakeTarget, putStocktakePhoto, setStocktakeShelf, setStocktakeSlip, stocktakeErrorMessage, stocktakeTargetsQuery
} from '../../api/domains/stocktake';
import { BARCODE_FORMAT_PRESET_ALL_COMMON, BarcodeScanModal, KIOSK_STANDARD_BARCODE_SCAN_SESSION } from '../barcode-scan';
import { haizenShelfName } from '../kiosk/haizen/haizenShelfName';
import { normalizeMachineName } from '../kiosk/productionSchedule/machineName';
import { HaizenHeader } from '../mobile-placement/haizen/HaizenHeader';
import { HaizenIcon } from '../mobile-placement/haizen/HaizenIcon';
import { HaizenSheet } from '../mobile-placement/haizen/HaizenSheet';
import { ShelfPhotoCamera } from '../mobile-placement/shelfPhoto/ShelfPhotoCamera';
import { haizenPhoneStyle, hp } from '../mobile-placement/ui/haizenPhoneTokens';
import { useRegisteredShelves } from '../mobile-placement/useRegisteredShelves';

import { filterStocktakeTargets, stocktakeFilters, StocktakeMarks, stocktakePartLine, StocktakePhoto } from './stocktakeView';

import type { StocktakeFilter } from './stocktakeView';
import type { ShelfPhotoData } from '../mobile-placement/shelfPhoto/resizeShelfPhoto';

const panel = 'rounded-[14px] border border-[var(--hp-line)] bg-[var(--hp-panel)]';
const fieldButton = 'flex h-[60px] w-full items-center gap-2.5 rounded-[14px] border-2 bg-[var(--hp-panel)] px-3.5 text-left font-black disabled:opacity-50';
const sectionTitle = 'text-[13px] font-extrabold ' + hp.muted;
const slipLabels = { transfer: '移動票', actual: '現品票', find: '移動票か現品票' };
const slipKinds = ['transfer', 'actual'] as const;

function ShelfSheet({ onClose, onSelect }: { onClose: () => void; onSelect: (code: string) => void }) {
  const shelves = useRegisteredShelves();
  return <HaizenSheet title="棚を選ぶ" onClose={onClose}>
    <h2 className="text-[17px] font-black">棚を選ぶ</h2>
    {shelves.isError && <p role="alert" className="text-[var(--hp-ng)]">棚を表示できません</p>}
    <div className="grid grid-cols-2 gap-2">
      {shelves.data?.shelves.map(shelf =>
        <button key={shelf.shelfCodeRaw} type="button" onClick={() => onSelect(shelf.shelfCodeRaw)}
          className="min-h-[52px] rounded-xl border border-[var(--hp-line)] bg-[var(--hp-bg)] px-2 text-[17px] font-black text-[var(--hp-shelf)]">
          {haizenShelfName(shelf)}
        </button>
      )}
    </div>
  </HaizenSheet>;
}

export function StocktakePhone() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const query = useQuery(stocktakeTargetsQuery);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<StocktakeFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [shelfOpen, setShelfOpen] = useState(false);
  const [scan, setScan] = useState<StocktakeSlipKind | 'find' | null>(null);
  const [cameraSlots, setCameraSlots] = useState<number[]>([]);
  const [cameraError, setCameraError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const targets = query.data?.targets ?? [];
  const target = targets.find(target => target.id === selectedId);
  const slipMatch = target ? combineStocktakeSlipMatch(target) : null;
  const completed = query.data?.completed ?? 0;
  const visible = filterStocktakeTargets(targets, filter, search);

  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = window.setTimeout(() => setNotice(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function runOnline(action: () => Promise<void>, onError: (error: unknown) => void) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      if (navigator.onLine === false) throw new Error('オフラインです');
      await queryClient.cancelQueries({ queryKey: stocktakeTargetsQuery.queryKey });
      await action();
    } catch (error) {
      onError(error);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function updateTarget(id: string, update: (target: StocktakeTargetDto) => StocktakeTargetDto) {
    queryClient.setQueryData(stocktakeTargetsQuery.queryKey, old => {
      if (!old) return old;
      const targets = old.targets.map(target => target.id === id ? update(target) : target);
      return { ...old, targets, completed: targets.filter(isStocktakeComplete).length };
    });
  }

  const showFailure = (error: unknown, fallback: string) =>
    setNotice({ text: navigator.onLine ? stocktakeErrorMessage(error, fallback) : 'オフラインです', error: true });

  function selectShelf(code: string) {
    if (!target) return;
    setShelfOpen(false);
    void runOnline(async () => {
      const saved = await setStocktakeShelf(target.id, code);
      updateTarget(target.id, () => saved);
      setNotice({ text: '棚を保存しました' });
    }, error => showFailure(error, '棚を保存できません'));
  }

  function scanSlip(raw: string) {
    const kind = scan;
    setScan(null);
    if (!kind) return;
    if (kind === 'find') {
      void runOnline(async () => {
        const found = await findStocktakeTarget(raw);
        if (!targets.some(target => target.id === found.targetId)) {
          const refreshed = await query.refetch({ throwOnError: true });
          if (!refreshed.data?.targets.some(target => target.id === found.targetId)) {
            setNotice({ text: '部品が見つかりません', error: true });
            return;
          }
        }
        if (found.kind) {
          const saved = await setStocktakeSlip(found.targetId, found.kind, raw, true);
          updateTarget(found.targetId, () => saved);
        }
        setSelectedId(found.targetId);
        setNotice(found.kind ? { text: slipLabels[found.kind] + 'の部品を開きました' } : undefined);
      }, error => showFailure(error, '票を読み取れません'));
    } else if (target) {
      void runOnline(async () => {
        const saved = await setStocktakeSlip(target.id, kind, raw);
        updateTarget(target.id, () => saved);
        setNotice({ text: '票を保存しました' });
      }, error => showFailure(error, '票を保存できません'));
    }
  }

  function openCamera(slot: number) {
    if (!target) return;
    const missing = STOCKTAKE_PHOTO_SLOTS.filter(slot => !target.photos.some(photo => photo.slot === slot));
    setCameraError(undefined);
    setCameraSlots(missing.some(empty => empty === slot) ? missing : [slot]);
  }

  function savePhoto(photo: ShelfPhotoData) {
    const [slot, ...rest] = cameraSlots;
    if (!target || slot === undefined) return;
    setCameraError(undefined);
    void runOnline(async () => {
      const saved = await putStocktakePhoto(target.id, slot, photo);
      updateTarget(target.id, current => ({
        ...current, updatedAt: saved.updatedAt,
        photos: [...current.photos.filter(photo => photo.slot !== slot), saved.photo]
      }));
      setCameraSlots(current => current === cameraSlots ? rest : current);
      setNotice({ text: '写真を保存しました' });
    }, () => {
      const text = navigator.onLine === false ? 'オフラインです' : '写真を保存できません';
      setCameraError(text);
      setNotice({ text, error: true });
    });
  }

  function goNext() {
    const current = targets.findIndex(target => target.id === selectedId);
    const next = [...targets.slice(current + 1), ...targets.slice(0, current)].find(target => !isStocktakeComplete(target));
    setSelectedId(next?.id ?? null);
    setNotice(undefined);
  }

  function goBack() {
    if (busy) return;
    if (target) {
      setSelectedId(null);
      setNotice(undefined);
    } else navigate('/kiosk/mobile-placement');
  }

  return <main style={haizenPhoneStyle} className={hp.screen}>
    <div className={hp.content}>
      <HaizenHeader title="棚卸し" onBack={goBack} />
      {target ? <>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3.5 pb-3.5 pt-1">
          <section className={panel + ' p-3'}>
            <h2 className="mb-1.5 break-words text-[22px] font-black">{target.partName}</h2>
            <dl className="flex flex-wrap gap-x-3.5 gap-y-1">
              {([['製番', target.fseiban], ['品番', target.fhincd], ['機種名', normalizeMachineName(target.machineName) || null], ['個数', target.quantity]] as const)
                .map(([label, value]) => <div key={label} className="flex min-w-0 items-baseline gap-1.5">
                  <dt className={'shrink-0 text-xs ' + hp.faint}>{label}</dt>
                  <dd className="break-all font-mono text-[15px] font-bold">{value ?? '—'}</dd>
                </div>)}
            </dl>
          </section>
          <section className="space-y-1.5">
            <h3 className={sectionTitle}>棚</h3>
            <button type="button" disabled={busy} onClick={() => setShelfOpen(true)}
              className={fieldButton + ' border-[color-mix(in_srgb,var(--hp-shelf)_55%,var(--hp-line))]'}>
              <span className={'flex-1 truncate ' + (target.shelfName ? 'text-xl text-[var(--hp-shelf)]' : 'text-[17px] ' + hp.faint)}>
                {target.shelfName ?? '棚を選ぶ'}
              </span>
              <HaizenIcon name="scan" className="h-[22px] w-[22px] shrink-0" />
            </button>
          </section>
          <section className="space-y-1.5">
            <h3 className={sectionTitle}>写真</h3>
            <div className="grid grid-cols-3 gap-2">
              {STOCKTAKE_PHOTO_SLOTS.map(slot => {
                const filled = target.photos.some(photo => photo.slot === slot);
                return <button key={slot} type="button" disabled={busy} onClick={() => openCamera(slot)}
                  aria-label={'写真' + slot + (filled ? 'を撮り直す' : 'を撮る')}
                  className={'relative grid aspect-[3/4] min-h-0 place-items-center overflow-hidden rounded-xl border-2 bg-[var(--hp-panel)] text-[30px] font-light ' +
                    (filled ? 'border-[var(--hp-teal)]' : 'border-dashed border-[var(--hp-line)] ' + hp.faint)}>
                  {filled ? <StocktakePhoto target={target} slot={slot} /> : '＋'}
                  <span className={'absolute left-1.5 top-1 text-[13px] font-black ' + hp.muted}>{slot}</span>
                </button>;
              })}
            </div>
          </section>
          <section className="space-y-1.5">
            <h3 className={sectionTitle}>票</h3>
            {slipKinds.map(kind => {
              const raw = kind === 'transfer' ? target.transferOrderBarcodeRaw : target.actualSlipRaw;
              return <button key={kind} type="button" disabled={busy} onClick={() => setScan(kind)}
                className={fieldButton + (kind === 'transfer'
                  ? ' border-[color-mix(in_srgb,var(--hp-slip)_55%,var(--hp-line))]'
                  : ' border-[color-mix(in_srgb,var(--hp-actual)_55%,var(--hp-line))]')}>
                <span className={'w-[52px] shrink-0 text-sm ' + (kind === 'transfer' ? 'text-[var(--hp-slip)]' : 'text-[var(--hp-actual)]')}>
                  {slipLabels[kind]}
                </span>
                <span className={'truncate font-mono text-lg ' + (raw ? '' : hp.faint)}>{raw ?? '読み取る'}</span>
              </button>;
            })}
            {slipMatch !== null && <p className={'text-[13px] font-extrabold ' + (slipMatch ? 'text-[var(--hp-ok)]' : 'text-[var(--hp-ng)]')}>
              {slipMatch ? '製番・品番が合っています' : '製番か品番が違います'}
            </p>}
          </section>
        </div>
        <div className={hp.dock}>
          <button type="button" disabled={busy} onClick={goBack} className={panel + ' h-[58px] px-4 font-extrabold'}>一覧</button>
          <button type="button" disabled={busy} onClick={goNext} className={hp.bottomPrimary + ' bg-[var(--hp-ink)]'}>次の部品</button>
        </div>
      </> : <>
        <div className="flex shrink-0 gap-2 px-3.5 pb-2 pt-1.5">
          <input aria-label="探す" className={hp.input + ' flex-1'} placeholder="製番・品番・品名" value={search} onChange={event => setSearch(event.target.value)} />
          <button type="button" aria-label="票を読んで探す" disabled={busy} onClick={() => setScan('find')} className={hp.iconButton + ' !h-11 !w-11'}>
            <HaizenIcon name="scan" className="h-5 w-5" />
          </button>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 px-3.5 pb-2">
          {stocktakeFilters.map(([key, label]) => <button key={key} type="button" className={hp.chip}
            aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>)}
          <span className={'ml-auto whitespace-nowrap text-[13px] tabular-nums ' + hp.faint}>{completed} / {targets.length}</span>
        </div>
        <div className={hp.list}>
          {query.isError && <p role="alert" className="py-4 text-center text-[var(--hp-ng)]">部品を表示できません</p>}
          {query.isPending && <p className={hp.empty}>読込中…</p>}
          {query.data && (visible.length ? visible.map(target => <button key={target.id} type="button" disabled={busy} onClick={() => setSelectedId(target.id)}
              className={panel + ' grid grid-cols-[minmax(0,1fr)_auto] gap-x-2.5 gap-y-1.5 px-3 py-[11px] text-left'}>
              <strong className="truncate text-lg font-black">{target.partName}</strong>
              <span className="col-start-2 row-span-2 row-start-1 flex items-center gap-1"><StocktakeMarks target={target} /></span>
              <span className={'truncate font-mono text-[13px] ' + hp.muted}>{stocktakePartLine(target)}</span>
            </button>) : <p className={hp.empty}>ありません</p>)}
        </div>
      </>}
      {notice && !cameraSlots.length && <div role={notice.error ? 'alert' : 'status'}
        className={'pointer-events-none absolute inset-x-3 bottom-24 z-10 mx-auto w-fit rounded-2xl px-4 py-2.5 text-center text-[15px] font-black ' +
          (notice.error ? 'bg-[var(--hp-panel2)] text-[var(--hp-ng)]' : 'bg-[var(--hp-ink)] text-[var(--hp-bg)]')}>{notice.text}</div>}
    </div>
    {shelfOpen && <ShelfSheet onClose={() => setShelfOpen(false)} onSelect={selectShelf} />}
    <BarcodeScanModal open={scan !== null} formats={BARCODE_FORMAT_PRESET_ALL_COMMON} engine="auto-native" {...KIOSK_STANDARD_BARCODE_SCAN_SESSION}
      title={scan ? slipLabels[scan] + 'を読む' : undefined} showInstructions={false} onSuccess={scanSlip} onAbort={() => setScan(null)} />
    {target && cameraSlots.length > 0 && <ShelfPhotoCamera continuous title={'写真' + cameraSlots[0]} captureDisabled={busy} captureError={cameraError}
      onClose={() => setCameraSlots([])} onCapture={savePhoto} />}
  </main>;
}
