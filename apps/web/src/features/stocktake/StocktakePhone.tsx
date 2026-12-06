import { combineStocktakeSlipMatch, isStocktakeComplete, STOCKTAKE_PHOTO_SLOTS, stocktakeHasPart, stocktakeHasPhoto, stocktakePartKey, type StocktakePart, type StocktakeSlipPart, type StocktakeSlipKind, type StocktakeTargetDto } from '@raspi-system/slip-match-core';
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

import {
  filterStocktakeTargets, groupStocktakeTargets, stocktakeFilters, StocktakeMarks, StocktakePartCandidates,
  stocktakePartLine, StocktakePartName, StocktakePlaceTag, StocktakePhoto, stocktakeTotal
} from './stocktakeView';

import type { StocktakeFilter } from './stocktakeView';
import type { ShelfPhotoData } from '../mobile-placement/shelfPhoto/resizeShelfPhoto';

const panel = 'rounded-[14px] border border-[var(--hp-line)] bg-[var(--hp-panel)]';
const fieldButton = 'flex h-[60px] w-full items-center gap-2.5 rounded-[14px] border-2 bg-[var(--hp-panel)] px-3.5 text-left font-black disabled:opacity-50';
const sectionTitle = 'text-[13px] font-extrabold ' + hp.muted;
const slipLabels = { transfer: '移動票', actual: '現品票', find: '移動票か現品票', link: '移動票か現品票' };
const shelfRow = panel + ' flex h-12 shrink-0 items-center gap-2.5 rounded-xl px-3 text-left font-extrabold';
const addShelf = shelfRow + ' justify-center border-dashed ' + hp.muted;
const dockPrimary = hp.bottomPrimary + ' gap-2 bg-[var(--hp-ink)]';
const dockSecondary = panel + ' h-[58px] shrink-0 px-4 font-extrabold disabled:opacity-50';
const quantityControl = 'h-[60px] rounded-[14px] border-2 border-[#fb923c]/55 bg-[var(--hp-panel)] font-black disabled:opacity-35';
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

function ShelfRecord({ target, onOpen, busy }: { target: StocktakeTargetDto; onOpen: () => void; busy: boolean }) {
  return <button type="button" className={shelfRow} disabled={busy} onClick={onOpen}>
    <span className="flex-1 truncate text-[var(--hp-shelf)]">{target.shelfName ?? '棚なし'}</span>
    <span className="font-mono text-[#fb923c]">{target.countedQuantity == null ? '—' : '×' + target.countedQuantity}</span>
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
      const current = old?.targets ?? [];
      const targets = current.map(target => target.id === id ? update(target) : target);
      return { mailDomain: old?.mailDomain ?? null, targets, completed: targets.filter(isStocktakeComplete).length };
    });
  }

  const showFailure = (error: unknown, fallback: string) =>
    setNotice({ text: navigator.onLine ? stocktakeErrorMessage(error, fallback) : 'オフラインです', error: true });

  function removeTarget() {
    if (!target) return;
    void runOnline(async () => {
      await deleteStocktakeTarget(target.id);
      queryClient.setQueryData(stocktakeTargetsQuery.queryKey, old => {
        const targets = (old?.targets ?? []).filter(record => record.id !== target.id);
        return { mailDomain: old?.mailDomain ?? null, targets, completed: targets.filter(isStocktakeComplete).length };
      });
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
      setNotice({ text: '棚を保存しました' });
    }, error => showFailure(error, '棚を保存できません'));
  }

  async function recordPart(input: Parameters<typeof createStocktakeTarget>[0], openShelf = false) {
    const saved = await createStocktakeTarget(input);
    queryClient.setQueryData(stocktakeTargetsQuery.queryKey, old => {
      const targets = [...(old?.targets ?? []).filter(target => target.id !== saved.id), saved];
      return { mailDomain: old?.mailDomain ?? null, targets, completed: targets.filter(isStocktakeComplete).length };
    });
    void queryClient.invalidateQueries({ queryKey: stocktakeTargetsQuery.queryKey });
    setHit(null);
    setSelectedId(saved.id);
    setShelfOpen(openShelf);
  }

  function addRecord(part?: Pick<StocktakePart, 'fseiban' | 'fhincd'>, slip?: { kind: StocktakeSlipKind; raw: string }) {
    void runOnline(async () => {
      await recordPart(part ? { fseiban: part.fseiban, fhincd: part.fhincd, slip } : {}, Boolean(part));
      if (!part) setNotice({ text: '票なしで記録を始めました' });
    }, error => showFailure(error, '記録を始められません'));
  }

  async function assignPart(part: StocktakePart, slip?: { kind: StocktakeSlipKind; raw: string }) {
    if (!target) return;
    const saved = await setStocktakePart(target.id, part);
    updateTarget(target.id, () => saved);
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
          await recordPart({ fseiban, fhincd, slip });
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
      <HaizenHeader title="棚卸し" onBack={goBack} />
      {target ? <>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3.5 pb-3.5 pt-1">
          {stocktakeHasPart(target) ? <section className={panel + ' p-3'}>
            <h2 className="mb-1.5 break-words text-[22px] font-black"><StocktakePartName target={target} /></h2>
            <dl className="flex flex-wrap gap-x-3.5 gap-y-1">
              {([['製番', target.fseiban], ['品番', target.fhincd], ['機種名', normalizeMachineName(target.machineName) || null]] as const)
                .map(([label, value]) => <div key={label} className="flex min-w-0 items-baseline gap-1.5">
                  <dt className={'shrink-0 text-xs ' + hp.faint}>{label}</dt>
                  <dd className="break-all font-mono text-[15px] font-bold">{value ?? '—'}</dd>
                </div>)}
            </dl>
          </section> : <section className="space-y-1.5">
            <h3 className={sectionTitle}>部品</h3>
            <button type="button" disabled={busy} onClick={() => { setNotice(undefined); setPartSearch(''); }}
              className={fieldButton + ' border-[var(--hp-ng)] text-xl text-[var(--hp-ng)]'}>部品を決める</button>
          </section>}
          <section className="space-y-1.5">
            <h3 className={sectionTitle}>棚</h3>
            <button type="button" disabled={busy} onClick={() => setShelfOpen(true)}
              className={fieldButton + ' border-[color-mix(in_srgb,var(--hp-shelf)_55%,var(--hp-line))]'}>
              <span className={'flex-1 truncate ' + (target.shelfName ? 'text-xl text-[var(--hp-shelf)]' : 'text-[17px] ' + hp.faint)}>
                {target.shelfName ?? '棚を選ぶ'}
              </span>
            </button>
          </section>
          <section className="space-y-1.5">
            <h3 className={sectionTitle}>個数</h3>
            <div className="flex gap-2">
              <button type="button" aria-label="1つ減らす" disabled={busy || !target.countedQuantity}
                className={quantityControl + ' w-[60px] shrink-0 text-[30px] text-[#fb923c]'}
                onClick={() => saveCount((target.countedQuantity ?? 0) - 1)}>−</button>
              <button type="button" aria-label="個数を入れる" disabled={busy}
                className={quantityControl + ' flex-1 ' + (target.countedQuantity == null ? 'text-[17px] ' + hp.faint : 'font-mono text-[30px] text-[#fb923c]')}
                onClick={() => { setNotice(undefined); setCountDraft(String(target.countedQuantity ?? '')); }}>
                {target.countedQuantity ?? '数を入れる'}
              </button>
              <button type="button" aria-label="1つ増やす" disabled={busy || target.countedQuantity === 99999}
                className={quantityControl + ' w-[60px] shrink-0 text-[30px] text-[#fb923c]'}
                onClick={() => saveCount((target.countedQuantity ?? 0) + 1)}>＋</button>
            </div>
          </section>
          <section className="space-y-1.5">
            <h3 className={sectionTitle}>写真</h3>
            <div className="grid grid-cols-3 gap-2">
              {STOCKTAKE_PHOTO_SLOTS.map(slot => {
                const filled = stocktakeHasPhoto(target, slot);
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
          {stocktakeHasPart(target) && <section className="flex flex-col gap-1.5">
            <h3 className={sectionTitle}>同じ部品の別の棚</h3>
            {siblings.filter(other => other.id !== target.id).map(other =>
              <ShelfRecord key={other.id} target={other} busy={busy} onOpen={() => setSelectedId(other.id)} />)}
            <button type="button" className={addShelf} disabled={busy} onClick={() => addRecord(target)}>＋ 別の棚にもある</button>
            {siblings.length > 1 && <p className={'text-[13px] font-extrabold ' + hp.muted}>
              {siblings.length}か所 合計 <b className="text-[#fb923c]">×{stocktakeTotal(siblings) ?? '—'}</b>
            </p>}
          </section>}
          <button type="button" className={addShelf + ' !border-solid border-[var(--hp-ng)] text-[var(--hp-ng)]'} disabled={busy}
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
        <div className="flex shrink-0 items-center gap-1.5 px-3.5 pb-2">
          {stocktakeFilters.map(([key, label]) => <button key={key} type="button" className={hp.chip + ' !px-2 min-[380px]:!px-[13px]'}
            aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>)}
          <span className={'ml-auto whitespace-nowrap text-[13px] tabular-nums ' + hp.faint}>{completed} / {targets.length}</span>
        </div>
        <div className={hp.list}>
          {query.isError && <p role="alert" className="py-4 text-center text-[var(--hp-ng)]">部品を表示できません</p>}
          {query.isPending && <p className={hp.empty}>読込中…</p>}
          {query.data && (visible.length ? visible.map(target => <button key={target.id} type="button" disabled={busy} onClick={() => setSelectedId(target.id)}
              className={panel + ' grid grid-cols-[minmax(0,1fr)_auto] gap-x-2.5 gap-y-1.5 px-3 py-[11px] text-left'}>
              <strong className="truncate text-lg font-black">
                <StocktakePartName target={target} places={groups.get(stocktakePartKey(target))?.length} />
              </strong>
              <span className="col-start-2 row-span-2 row-start-1 flex items-center gap-1"><StocktakeMarks target={target} /></span>
              <span className={'truncate font-mono text-[13px] ' + hp.muted}>{stocktakePartLine(target)}</span>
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
    {shelfOpen && <ShelfSheet onClose={() => setShelfOpen(false)} onSelect={selectShelf} />}
    {deleteOpen && target && <HaizenSheet title="この記録を消す" onClose={() => { if (!busy) setDeleteOpen(false); }}>
      <div className="flex flex-col gap-2.5">
        <h2 className="break-words text-[17px] font-black">{stocktakeHasPart(target) ? target.partName ?? target.fhincd : '部品未定'}</h2>
        <p className="font-extrabold text-[var(--hp-shelf)]">{target.shelfName ?? '—'}</p>
        {notice?.error && <p role="alert" className="text-[var(--hp-ng)]">{notice.text}</p>}
        <div className="flex gap-2">
          <button type="button" disabled={busy} onClick={() => setDeleteOpen(false)} className={dockSecondary + ' flex-1'}>やめる</button>
          <button type="button" disabled={busy} onClick={removeTarget}
            className={dockSecondary + ' flex-1 border-[var(--hp-ng)] text-[var(--hp-ng)]'}>消す</button>
        </div>
      </div>
    </HaizenSheet>}
    {hit && <HaizenSheet title={hit.part.partName ?? hit.part.fhincd} onClose={() => { if (!busy) setHit(null); }}>
      <h2 className="text-[17px] font-black">{hit.part.partName ?? hit.part.fhincd}<StocktakePlaceTag places={hitTargets.length} /></h2>
      <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto">
        {hitTargets.map(record => <ShelfRecord key={record.id} target={record} busy={busy} onOpen={() => openHit(record.id)} />)}
        <button type="button" className={addShelf} disabled={busy} onClick={() => addRecord(hit.part, hit.kind ? { kind: hit.kind, raw: hit.raw } : undefined)}>＋ 別の棚で記録する</button>
      </div>
      {notice?.error && <p role="alert" className="text-[var(--hp-ng)]">{notice.text}</p>}
    </HaizenSheet>}
    {countDraft !== null && <HaizenSheet title="個数" onClose={() => { if (!busy) setCountDraft(null); }}>
      <form className="flex flex-col gap-2.5" onSubmit={event => {
        event.preventDefault();
        saveCount(countDraft === '' ? null : Number(countDraft));
      }}>
        <h2 className="text-[17px] font-black">個数</h2>
        <input type="number" inputMode="numeric" min="0" max="99999" step="1" aria-label="個数"
          className="h-[72px] rounded-[14px] border-2 border-[#fb923c] bg-[var(--hp-bg)] text-center font-mono text-4xl font-black text-[#fb923c]"
          value={countDraft} onChange={event => setCountDraft(event.target.value)} onFocus={event => event.target.select()} />
        {notice?.error && <p role="alert" className="text-[var(--hp-ng)]">{notice.text}</p>}
        <button type="submit" disabled={busy} className={dockPrimary + ' !flex-none self-end px-6'}>保存</button>
      </form>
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
