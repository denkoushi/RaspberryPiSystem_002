import { combineStocktakeSlipMatch, STOCKTAKE_PHOTO_SLOTS, stocktakeHasPart, stocktakeHasPhoto, stocktakePartKey, type StocktakePart, type StocktakeSlipPart, type StocktakeSlipKind, type StocktakeTargetDto } from '@raspi-system/slip-match-core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import {
  createStocktakeTarget, deleteStocktakeTarget, findStocktakePart, putStocktakePhoto, setStocktakeCount, setStocktakePart, setStocktakeShelf,
  setStocktakeSlip, stocktakeErrorMessage, stocktakeTargetsQuery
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

import { updateStocktakeTargetsCache } from './stocktakeCache';
import { StocktakeCountForm } from './StocktakeCountForm';
import {
  filterStocktakeTargets, groupStocktakeTargets, stocktakeFilters, StocktakeMarks, StocktakePartCandidates,
  StocktakePartName, StocktakePlaceTag, StocktakePhoto, stocktakeTotal
} from './stocktakeView';

import type { StocktakeFilter } from './stocktakeView';
import type { ShelfPhotoData } from '../mobile-placement/shelfPhoto/resizeShelfPhoto';

const panel = 'rounded-[14px] border border-[var(--hp-line)] bg-[var(--hp-panel)]';
const grayButton = 'rounded-xl border-2 border-[var(--hp-line)] bg-[var(--hp-panel2)] font-black disabled:opacity-50';
const dashedButton = 'rounded-xl border-2 border-dashed border-[var(--hp-line)] font-black text-[var(--hp-ink2)] disabled:opacity-50';
const rowLabel = 'w-11 shrink-0 text-sm font-black ' + hp.muted;
const slipLabels = { transfer: '移動票', actual: '現品票', find: '移動票か現品票', link: '移動票か現品票' };
const dockPrimary = hp.bottomPrimary + ' gap-1.5 whitespace-nowrap bg-[var(--hp-ink)] !px-2 !text-[17px]';
const dockSecondary = panel + ' h-[58px] shrink-0 whitespace-nowrap px-3 text-[15px] font-extrabold disabled:opacity-50';
const sheetButton = grayButton + ' h-14 shrink-0 px-6 text-lg';
const slipKinds = ['transfer', 'actual'] as const;

function ShelfSheet({ current, onClose, onSelect }: { current: string | null; onClose: () => void; onSelect: (code: string) => void }) {
  const shelves = useRegisteredShelves();
  return <HaizenSheet title="棚を選ぶ" onClose={onClose}>
    <h2 className="text-[17px] font-black">棚を選ぶ</h2>
    {shelves.isError && <p role="alert" className="text-[var(--hp-ng)]">棚を表示できません</p>}
    <div className="flex flex-col">
      {shelves.data?.shelves.map(shelf =>
        <button key={shelf.shelfCodeRaw} type="button" onClick={() => onSelect(shelf.shelfCodeRaw)} aria-pressed={shelf.shelfCodeRaw === current}
          className="grid min-h-14 w-full grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)] items-center gap-3 border-b border-[var(--hp-line)] px-3 py-2 text-left aria-pressed:bg-[var(--hp-panel2)]">
          <span className={'truncate text-[15px] font-bold ' + hp.muted}>{shelf.machineName ? normalizeMachineName(shelf.machineName) : ''}</span>
          <span className="break-words text-right text-xl font-black leading-tight text-[var(--hp-shelf)]">{haizenShelfName(shelf)}</span>
        </button>
      )}
    </div>
  </HaizenSheet>;
}

function ShelfRecord({ target, onOpen, busy }: { target: StocktakeTargetDto; onOpen: () => void; busy: boolean }) {
  return <button type="button" className={grayButton + ' flex min-h-10 max-w-full shrink-0 items-center gap-2 self-start px-2.5 py-1 text-left text-sm'} disabled={busy} onClick={onOpen}>
    <span className="min-w-0 break-words text-[var(--hp-shelf)]">{target.shelfName ?? '棚なし'}</span>
    <span className="font-mono">{target.countedQuantity == null ? '—' : '×' + target.countedQuantity}</span>
  </button>;
}

export function StocktakePhone() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const query = useQuery(stocktakeTargetsQuery);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<StocktakeFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [shelfOpen, setShelfOpen] = useState(false);
  const [scan, setScan] = useState<StocktakeSlipKind | 'find' | 'link' | null>(null);
  const [hit, setHit] = useState<(StocktakeSlipPart & { raw: string }) | null>(null);
  const [partSearch, setPartSearch] = useState<string | null>(null);
  const [countDraft, setCountDraft] = useState<string | null>(null);
  const [cameraSlots, setCameraSlots] = useState<number[]>([]);
  const [cameraError, setCameraError] = useState<string>();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const targets = query.data?.targets ?? [];
  const target = targets.find(target => target.id === selectedId);
  const groups = groupStocktakeTargets(targets);
  const siblings = target ? groups.get(stocktakePartKey(target)) ?? [] : [];
  const hitTargets = hit ? targets.filter(target => hit.targetIds.includes(target.id)) : [];
  const slipMatch = target ? combineStocktakeSlipMatch(target) : null;
  const completed = query.data?.completed ?? 0;
  const matched = filterStocktakeTargets(targets, filter, search);
  const visible = [...matched.filter(target => !stocktakeHasPart(target)), ...matched.filter(stocktakeHasPart)];
  const recordScroll = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (recordScroll.current) recordScroll.current.scrollTop = 0;
  }, [selectedId]);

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
    updateStocktakeTargetsCache(queryClient, current => current.map(target => target.id === id ? update(target) : target));
  }

  const showFailure = (error: unknown, fallback: string) =>
    setNotice({ text: navigator.onLine ? stocktakeErrorMessage(error, fallback) : 'オフラインです', error: true });

  function removeTarget() {
    if (!target) return;
    void runOnline(async () => {
      await deleteStocktakeTarget(target.id);
      updateStocktakeTargetsCache(queryClient, targets => targets.filter(record => record.id !== target.id));
      void queryClient.invalidateQueries({ queryKey: stocktakeTargetsQuery.queryKey });
      setDeleteOpen(false);
      setSelectedId(null);
    }, error => showFailure(error, '記録を消せません'));
  }

  function selectShelf(code: string) {
    if (!target) return;
    setShelfOpen(false);
    void runOnline(async () => {
      const saved = await setStocktakeShelf(target.id, code);
      updateTarget(target.id, () => saved);
      // A blank record of the same part may have been merged away.
      void queryClient.invalidateQueries({ queryKey: stocktakeTargetsQuery.queryKey });
      setNotice({ text: '棚を保存しました' });
    }, error => showFailure(error, '棚を保存できません'));
  }

  async function recordPart(input: Parameters<typeof createStocktakeTarget>[0], openShelf = false) {
    const saved = await createStocktakeTarget(input);
    updateStocktakeTargetsCache(queryClient, targets => [...targets.filter(target => target.id !== saved.id), saved]);
    void queryClient.invalidateQueries({ queryKey: stocktakeTargetsQuery.queryKey });
    setHit(null);
    setSelectedId(saved.id);
    setShelfOpen(openShelf);
  }

  function addRecord(part?: Pick<StocktakePart, 'fseiban' | 'fhincd'>, slip?: { kind: StocktakeSlipKind; raw: string }) {
    void runOnline(async () => {
      await recordPart(part ? { fseiban: part.fseiban, fhincd: part.fhincd, slip } : {}, true);
      if (!part) setNotice({ text: '票なしで記録を始めました' });
    }, error => showFailure(error, '記録を始められません'));
  }

  async function assignPart(part: StocktakePart, slip?: { kind: StocktakeSlipKind; raw: string }) {
    if (!target) return;
    const saved = await setStocktakePart(target.id, part);
    updateTarget(target.id, () => saved);
    void queryClient.invalidateQueries({ queryKey: stocktakeTargetsQuery.queryKey });
    setPartSearch(null);
    if (slip) {
      const withSlip = await setStocktakeSlip(target.id, slip.kind, slip.raw, true);
      updateTarget(target.id, () => withSlip);
    }
    setNotice({ text: groups.has(stocktakePartKey(part))
      ? '部品を決めました。同じ部品の記録とつながりました' : '部品を決めました' });
  }

  function scanSlip(raw: string) {
    const kind = scan;
    setScan(null);
    if (!kind) return;
    void runOnline(async () => {
      if (kind === 'find' || kind === 'link') {
        const found = await findStocktakePart(raw);
        const slip = found.kind ? { kind: found.kind, raw } : undefined;
        if (kind === 'link') {
          await assignPart(found.part, slip);
        } else if (found.targetIds.length) {
          if (found.targetIds.some(id => !targets.some(target => target.id === id))) {
            await query.refetch({ throwOnError: true });
          }
          setHit({ ...found, raw });
        } else {
          const { fseiban, fhincd } = found.part;
          await recordPart({ fseiban, fhincd, slip }, true);
          setNotice({ text: '部品を記録しました' });
        }
      } else if (target) {
        const saved = await setStocktakeSlip(target.id, kind, raw);
        updateTarget(target.id, () => saved);
        setNotice({ text: '票を保存しました' });
      }
    }, error => showFailure(error, '票を読み取れません'));
  }

  function openHit(id: string) {
    if (!hit) return;
    setHit(null);
    void runOnline(async () => {
      if (hit.kind) {
        const saved = await setStocktakeSlip(id, hit.kind, hit.raw, true);
        updateTarget(id, () => saved);
      }
      setSelectedId(id);
    }, error => showFailure(error, '票を読み取れません'));
  }

  function saveCount(countedQuantity: number | null) {
    if (!target) return;
    void runOnline(async () => {
      const saved = await setStocktakeCount(target.id, countedQuantity);
      updateTarget(target.id, () => saved);
      setCountDraft(null);
    }, error => showFailure(error, '個数を保存できません'));
  }

  function openCamera(slot: number) {
    if (!target) return;
    const missing = STOCKTAKE_PHOTO_SLOTS.filter(slot => !stocktakeHasPhoto(target, slot));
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

  function goBack() {
    if (busy) return;
    if (target) {
      setSelectedId(null);
      setNotice(undefined);
    } else navigate('/kiosk/mobile-placement');
  }

  return <main style={haizenPhoneStyle} className={hp.screen}>
    <div className={hp.content}>
      <HaizenHeader title="棚卸" onBack={goBack} />
      {target ? <>
        <div ref={recordScroll} className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3.5 pb-3 pt-1">
          <div className="flex shrink-0 items-center gap-3 border-b border-[var(--hp-line)] pb-2.5">
            <div className="min-w-0 flex-1">
              <h2 className="break-words text-[23px] font-black leading-[1.15]"><StocktakePartName target={target} /></h2>
              <p className={'mt-1 flex flex-wrap gap-x-2.5 font-mono text-sm font-bold ' + hp.muted}>
                {stocktakeHasPart(target) ? [normalizeMachineName(target.machineName), target.fseiban, target.fhincd].filter(Boolean)
                  .map((value, index) => <span key={index} className="max-w-full break-all">{value}</span>) : '製番・品番なし'}
              </p>
            </div>
            {!stocktakeHasPart(target) && <button type="button" disabled={busy} onClick={() => { setNotice(undefined); setPartSearch(''); }}
              className={grayButton + ' h-12 shrink-0 border-[var(--hp-line)] bg-transparent px-3 text-[15px]'}>部品を決める</button>}
          </div>
          <div className="flex shrink-0 items-center gap-2.5">
            <span className={rowLabel}>棚</span>
            <button type="button" aria-label="棚を選ぶ" disabled={busy} onClick={() => setShelfOpen(true)}
              className={grayButton + ' min-h-[52px] min-w-0 flex-1 break-words px-3 py-1 text-left leading-[1.2]'}>
              <span className={target.shelfName ? 'text-xl text-[var(--hp-shelf)]' : 'text-lg ' + hp.muted}>{target.shelfName ?? '選ぶ'}</span>
            </button>
          </div>
          <div className="flex shrink-0 items-center gap-2.5">
            <span className={rowLabel}>個数</span>
            <button type="button" aria-label="1つ減らす" disabled={busy || !target.countedQuantity}
              className={grayButton + ' h-[52px] w-[52px] shrink-0 text-[28px]'}
              onClick={() => saveCount((target.countedQuantity ?? 0) - 1)}>−</button>
            <button type="button" aria-label="個数を入れる" disabled={busy}
              className={grayButton + ' h-[52px] w-[88px] shrink-0 font-mono tabular-nums ' + (target.countedQuantity == null ? 'text-base ' + hp.muted : 'text-[26px]')}
              onClick={() => { setNotice(undefined); setCountDraft(String(target.countedQuantity ?? '')); }}>
              {target.countedQuantity ?? '未入力'}
            </button>
            <button type="button" aria-label="1つ増やす" disabled={busy || target.countedQuantity === 99999}
              className={grayButton + ' h-[52px] w-[52px] shrink-0 text-[28px]'}
              onClick={() => saveCount((target.countedQuantity ?? 0) + 1)}>＋</button>
          </div>
          <div className="grid max-h-[300px] min-h-[150px] flex-1 basis-[150px] grid-cols-3 gap-2">
            {STOCKTAKE_PHOTO_SLOTS.map(slot => {
              const filled = stocktakeHasPhoto(target, slot);
              return <button key={slot} type="button" disabled={busy} onClick={() => openCamera(slot)}
                aria-label={'写真' + slot + (filled ? 'を撮り直す' : 'を撮る')}
                className={'relative grid min-h-0 place-items-center overflow-hidden rounded-xl border-2 border-[var(--hp-line)] bg-[var(--hp-panel2)] ' + hp.muted + (filled ? '' : ' border-dashed')}>
                {filled ? <StocktakePhoto target={target} slot={slot} /> : <HaizenIcon name="photo" className="size-10" />}
                <span className={'absolute left-1.5 top-1.5 rounded-lg px-2 py-0.5 text-[22px] font-black leading-none ' +
                  (filled ? 'bg-[color-mix(in_srgb,var(--hp-bg)_80%,transparent)]' : '')}>{slot}</span>
              </button>;
            })}
          </div>
          <div className="flex shrink-0 flex-col gap-1">
            <div className="flex items-center gap-2.5">
              <span className={rowLabel}>票</span>
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                {slipKinds.map(kind => {
                  const raw = kind === 'transfer' ? target.transferOrderBarcodeRaw : target.actualSlipRaw;
                  return <button key={kind} type="button" disabled={busy} onClick={() => setScan(kind)}
                    className={grayButton + ' flex h-11 min-w-0 items-center gap-2 px-2.5 text-left'}>
                    <span className={'shrink-0 text-xs ' + hp.muted}>{slipLabels[kind]}</span>
                    <span className={'min-w-0 truncate font-mono text-sm ' + (raw ? '' : hp.muted)}>{raw ?? '読み取る'}</span>
                  </button>;
                })}
              </div>
            </div>
            {slipMatch !== null && <p className={'text-[13px] font-extrabold ' + (slipMatch ? 'text-[var(--hp-ok)]' : 'text-[var(--hp-ng)]')}>
              {slipMatch ? '製番・品番が合っています' : '製番か品番が違います'}
            </p>}
          </div>
          {stocktakeHasPart(target) && <div className="flex shrink-0 items-start gap-2.5">
            <span className={rowLabel + ' pt-2.5'}>別の棚</span>
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div className="flex flex-wrap gap-2">
                {siblings.filter(other => other.id !== target.id).map(other =>
                  <ShelfRecord key={other.id} target={other} busy={busy} onOpen={() => setSelectedId(other.id)} />)}
                <button type="button" className={dashedButton + ' h-10 px-2.5 text-sm'} disabled={busy} onClick={() => addRecord(target)}>＋ 別の棚にもある</button>
              </div>
              {siblings.length > 1 && <p className={'text-[13px] font-extrabold ' + hp.muted}>
                {siblings.length}か所 合計 <b className="text-[var(--hp-ink)]">×{stocktakeTotal(siblings) ?? '—'}</b>
              </p>}
            </div>
          </div>}
          <button type="button" className={grayButton + ' h-11 shrink-0 self-start px-5 text-[15px] text-[var(--hp-ng)]'} disabled={busy}
            onClick={() => { setNotice(undefined); setDeleteOpen(true); }}>この記録を消す</button>
        </div>
        <div className={hp.dock}>
          <button type="button" disabled={busy} onClick={goBack} className={dockSecondary}>一覧</button>
          <button type="button" disabled={busy} onClick={() => setScan('find')} className={dockPrimary}>
            <HaizenIcon name="scan" className="h-6 w-6 shrink-0" />次の票を読む
          </button>
        </div>
      </> : <>
        <div className="flex shrink-0 gap-2 px-3.5 pb-2 pt-1.5">
          <input aria-label="探す" className={hp.input + ' flex-1'} placeholder="製番・品番・品名・棚" value={search} onChange={event => setSearch(event.target.value)} />
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 pb-2">
          <div role="group" aria-label="絞り込み" className="inline-flex shrink-0 overflow-hidden rounded-xl border border-[var(--hp-line)]">
            {stocktakeFilters.map(([key, label]) => <button key={key} type="button"
              className="h-10 whitespace-nowrap border-r border-[var(--hp-line)] px-2.5 text-sm font-bold text-[var(--hp-ink2)] last:border-r-0 aria-pressed:bg-[var(--hp-ink)] aria-pressed:text-[var(--hp-bg)]"
              aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>)}
          </div>
          <span className="ml-auto whitespace-nowrap text-xl font-black tabular-nums">{completed}<small className={'text-sm font-bold ' + hp.muted}> / {targets.length} 入力済</small></span>
        </div>
        <div className={hp.list}>
          {query.isError && <p role="alert" className="py-4 text-center text-[var(--hp-ng)]">部品を表示できません</p>}
          {query.isPending && <p className={hp.empty}>読込中…</p>}
          {query.data && (visible.length ? visible.map(target => <button key={target.id} type="button" disabled={busy} onClick={() => setSelectedId(target.id)}
              className={panel + ' flex shrink-0 items-center gap-2.5 px-3 py-2.5 text-left'}>
              <span className="min-w-0 flex-1">
                <strong className="block truncate text-[17px] font-black">
                  <StocktakePartName target={target} places={groups.get(stocktakePartKey(target))?.length} />
                </strong>
                <span className="mt-1 flex items-center gap-2 whitespace-nowrap text-sm font-bold">
                  <span className={'min-w-0 max-w-full shrink-0 truncate rounded-lg px-2 font-extrabold ' +
                    (target.shelfCodeRaw ? 'bg-[var(--hp-panel2)]' : 'border border-[var(--hp-line)] text-[var(--hp-ng)]')}>
                    {target.shelfCodeRaw ? target.shelfName ?? target.shelfCodeRaw : '棚なし'}
                  </span>
                  <span className={'min-w-0 truncate ' + hp.muted}>{normalizeMachineName(target.machineName)}</span>
                </span>
                <span className="mt-1 flex items-center gap-2 whitespace-nowrap text-sm font-bold">
                  {target.fseiban && <span className="shrink-0 font-mono">{target.fseiban}</span>}
                  {target.fhincd && <span className="min-w-0 truncate rounded-md border border-[var(--hp-line)] px-1.5 font-mono">{target.fhincd}</span>}
                </span>
              </span>
              <StocktakeMarks target={target} />
            </button>) : <p className={hp.empty}>ありません</p>)}
        </div>
        <div className={hp.dock}>
          <button type="button" disabled={busy || query.isPending} onClick={() => addRecord()} className={dockSecondary}>票なしで記録</button>
          <button type="button" disabled={busy || query.isPending} onClick={() => setScan('find')} className={dockPrimary}>
            <HaizenIcon name="scan" className="h-6 w-6 shrink-0" />票を読む
          </button>
        </div>
      </>}
      {notice && !cameraSlots.length && !hit && countDraft === null && partSearch === null && <div role={notice.error ? 'alert' : 'status'}
        className={'pointer-events-none absolute inset-x-3 bottom-24 z-10 mx-auto w-fit rounded-2xl px-4 py-2.5 text-center text-[15px] font-black ' +
          (notice.error ? 'bg-[var(--hp-panel2)] text-[var(--hp-ng)]' : 'bg-[var(--hp-ink)] text-[var(--hp-bg)]')}>{notice.text}</div>}
    </div>
    {shelfOpen && <ShelfSheet current={target?.shelfCodeRaw ?? null} onClose={() => setShelfOpen(false)} onSelect={selectShelf} />}
    {deleteOpen && target && <HaizenSheet title="この記録を消す" onClose={() => { if (!busy) setDeleteOpen(false); }}>
      <div className="flex flex-col gap-2.5">
        <h2 className="break-words text-[19px] font-black">{stocktakeHasPart(target) ? target.partName ?? target.fhincd : '部品未定'}</h2>
        <p className={'text-sm font-black ' + hp.muted}>棚 <b className="ml-2 text-lg text-[var(--hp-shelf)]">{target.shelfName ?? '—'}</b></p>
        {notice?.error && <p role="alert" className="text-[var(--hp-ng)]">{notice.text}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={() => setDeleteOpen(false)} className={sheetButton}>やめる</button>
          <button type="button" disabled={busy} onClick={removeTarget} className={sheetButton + ' text-[var(--hp-ng)]'}>消す</button>
        </div>
      </div>
    </HaizenSheet>}
    {hit && <HaizenSheet title={hit.part.partName ?? hit.part.fhincd} onClose={() => { if (!busy) setHit(null); }}>
      <h2 className="text-[17px] font-black">{hit.part.partName ?? hit.part.fhincd}<StocktakePlaceTag places={hitTargets.length} /></h2>
      <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto">
        {hitTargets.map(record => <ShelfRecord key={record.id} target={record} busy={busy} onOpen={() => openHit(record.id)} />)}
        <button type="button" className={dashedButton + ' h-12 self-start px-4'} disabled={busy} onClick={() => addRecord(hit.part, hit.kind ? { kind: hit.kind, raw: hit.raw } : undefined)}>＋ 別の棚で記録する</button>
      </div>
      {notice?.error && <p role="alert" className="text-[var(--hp-ng)]">{notice.text}</p>}
    </HaizenSheet>}
    {countDraft !== null && <HaizenSheet title="個数" onClose={() => { if (!busy) setCountDraft(null); }}>
      <StocktakeCountForm draft={countDraft} onChange={setCountDraft} onSave={saveCount} busy={busy}
        error={notice?.error ? notice.text : undefined} />
    </HaizenSheet>}
    {partSearch !== null && scan === null && <HaizenSheet title="部品を決める" onClose={() => { if (!busy) setPartSearch(null); }}>
      <h2 className="text-[17px] font-black">部品を決める</h2>
      <div className="flex gap-2">
        <input aria-label="部品を探す" placeholder="製番・品番・品名" maxLength={100} value={partSearch}
          className={hp.input + ' h-12 flex-1'} onChange={event => setPartSearch(event.target.value)} />
        <button type="button" aria-label="票を読んで決める" disabled={busy} onClick={() => setScan('link')}
          className={hp.iconButton + ' !h-12 !w-12'}><HaizenIcon name="scan" className="h-5 w-5" /></button>
      </div>
      {notice?.error && <p role="alert" className="text-[var(--hp-ng)]">{notice.text}</p>}
      <StocktakePartCandidates search={partSearch} busy={busy} onSelect={part =>
        void runOnline(() => assignPart(part), error => showFailure(error, '部品を決められません'))} />
    </HaizenSheet>}
    <BarcodeScanModal open={scan !== null} formats={BARCODE_FORMAT_PRESET_ALL_COMMON} engine="auto-native" {...KIOSK_STANDARD_BARCODE_SCAN_SESSION}
      title={scan ? slipLabels[scan] + 'を読む' : undefined} showInstructions={false} onSuccess={scanSlip} onAbort={() => setScan(null)} />
    {target && cameraSlots.length > 0 && <ShelfPhotoCamera continuous title={'写真' + cameraSlots[0]} captureDisabled={busy} captureError={cameraError}
      onClose={() => setCameraSlots([])} onCapture={savePhoto} />}
  </main>;
}
