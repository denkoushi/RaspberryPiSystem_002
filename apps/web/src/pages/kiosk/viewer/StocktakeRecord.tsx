import { STOCKTAKE_PHOTO_SLOTS, stocktakeHasPart, stocktakeHasPhoto, type StocktakeTargetDto } from '@raspi-system/slip-match-core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { putStocktakePhoto, setStocktakeCount, stocktakeAllPartsQuery, viewerStocktakeRequest } from '../../../api/domains/stocktake';
import { Dialog } from '../../../components/ui/Dialog';
import { SCAN_CAMERA_HOLD_MS } from '../../../features/barcode-scan/heldCameraStream';
import { normalizeMachineName } from '../../../features/kiosk/productionSchedule/machineName';
import { StocktakePartPicker, StocktakeShelfPicker } from '../../../features/kiosk/viewer/StocktakePicker';
import { HaizenIcon } from '../../../features/mobile-placement/haizen/HaizenIcon';
import { ShelfPhotoCamera } from '../../../features/mobile-placement/shelfPhoto/ShelfPhotoCamera';
import { StocktakeCountForm } from '../../../features/stocktake/StocktakeCountForm';
import { StocktakePartName, StocktakePhoto } from '../../../features/stocktake/stocktakeView';

import { saveStocktakeCount, useStocktakeCountSave } from './stocktakeCountSaves';
import { uploadStocktakePhoto, useStocktakePhotoUploads } from './stocktakePhotoUploads';
import { useViewerData } from './useViewerData';

import type { useViewerStocktakeRecord } from './useViewerStocktakeRecord';
import type { ShelfPhotoData } from '../../../features/mobile-placement/shelfPhoto/resizeShelfPhoto';

const control = 'shrink-0 rounded-2xl border-2 border-inv-line2 bg-inv-s2 font-black disabled:opacity-50';
const label = 'shrink-0 whitespace-nowrap text-[30px] font-black text-inv-muted';
const dialog = '!m-auto !w-full !max-w-[736px] !rounded-[20px] !border-inv-line2 !bg-inv-s1 !p-7 !text-inv-text [color-scheme:dark]';
const dialogButton = control + ' h-20 px-9 text-[30px]';
type PhotoSlot = typeof STOCKTAKE_PHOTO_SLOTS[number];
type RecordFlow = ReturnType<typeof useViewerStocktakeRecord>;
// Photos taken in this session, shown from memory so the slot fills at once and is not fetched back.
type Shots = Partial<Record<number, string>>;

export function StocktakeDock({ recording, busy, onSecondary, onScan }: {
  recording?: boolean; busy: boolean; onSecondary: () => void; onScan: () => void;
}) {
  return <div className="flex shrink-0 items-center justify-between gap-3 border-t border-inv-line bg-inv-s1 px-[18px] py-3">
    <button type="button" className={control + ' h-[84px] px-8 text-[30px]'} disabled={busy} onClick={onSecondary}>
      {recording ? '一覧' : '票なしで記録'}
    </button>
    <button type="button" className="inline-flex h-[84px] shrink-0 items-center gap-3 rounded-2xl bg-inv-text px-9 text-[32px] font-black text-inv-bg disabled:opacity-50"
      disabled={busy} onClick={onScan}>
      <HaizenIcon name="scan" className="size-[38px]" />{recording ? '次の票を読む' : '票を読む'}
    </button>
  </div>;
}

function PhotoSlots({ target, shots, active, onPick }: {
  target: StocktakeTargetDto; shots: Shots; active?: PhotoSlot; onPick: (slot: PhotoSlot) => void;
}) {
  return <div className={'grid min-h-0 grid-cols-3 gap-3.5 ' + (active ? 'h-[300px] shrink-0' : 'max-h-[460px] flex-1 basis-[320px]')}>
    {STOCKTAKE_PHOTO_SLOTS.map(slot => {
      const shot = shots[slot];
      const filled = !!shot || stocktakeHasPhoto(target, slot);
      return <button key={slot} type="button" aria-label={'写真' + slot + (filled ? 'を撮り直す' : 'を撮る')}
        aria-pressed={active ? slot === active : undefined} onClick={() => onPick(slot)}
        className={`relative grid min-h-0 min-w-0 place-items-center overflow-hidden rounded-2xl border-[3px] border-inv-line2 bg-inv-s2 text-inv-muted aria-pressed:border-[5px] aria-pressed:border-solid aria-pressed:border-inv-text ${filled ? '' : 'border-dashed'}`}>
        {shot ? <img src={shot} alt={'写真' + slot} className="block h-full w-full object-cover" />
          : filled ? <StocktakePhoto target={target} slot={slot} /> : !active && <HaizenIcon name="photo" className="size-[88px]" />}
        <span className={`absolute left-2.5 top-2.5 rounded-[10px] px-[11px] py-1 text-[34px] font-black leading-none ${filled ? 'bg-inv-bg/80' : ''}`}>{slot}</span>
      </button>;
    })}
  </div>;
}

export function StocktakeRecord({ target, siblings, targets, flow }: {
  target: StocktakeTargetDto; siblings: StocktakeTargetDto[]; targets: StocktakeTargetDto[];
  flow: RecordFlow;
}) {
  const { data } = useViewerData(false);
  // Fetch the part list before the picker opens, so its keys narrow from the first press.
  useQuery({ ...stocktakeAllPartsQuery, enabled: !stocktakeHasPart(target) });
  const [countDraft, setCountDraft] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [cameraSlot, setCameraSlot] = useState<PhotoSlot | null>(null);
  const uploads = useStocktakePhotoUploads(target.id);
  const { pending } = uploads;
  // A shot stays until the server holds a different photo for that slot (taken on another device).
  const shots: Shots = Object.fromEntries(Object.entries(uploads.shots).filter(([slot]) => {
    const savedAt = uploads.saved[Number(slot)];
    const server = target.photos.find(photo => photo.slot === Number(slot));
    return !savedAt || !server || server.updatedAt === savedAt;
  }));
  const { busy, error, picker, scan, clearError } = flow;
  const linked = stocktakeHasPart(target);
  const countSave = useStocktakeCountSave(target.id);
  const quantity = countSave.count !== undefined ? countSave.count : target.countedQuantity;

  function saveCount(count: number | null) {
    return saveStocktakeCount(target.id, count,
      next => setStocktakeCount(target.id, next, viewerStocktakeRequest()), flow.mergeCount);
  }

  async function saveCountFromDialog(count: number | null) {
    clearError();
    if (await saveCount(count)) setCountDraft(null);
  }

  function capture(photo: ShelfPhotoData) {
    const slot = cameraSlot;
    if (slot === null) return;
    const taken = { ...shots, [slot]: true };
    const nextSlots = [...STOCKTAKE_PHOTO_SLOTS.slice(slot), ...STOCKTAKE_PHOTO_SLOTS.slice(0, slot - 1)];
    setCameraSlot(nextSlots.find(next => !taken[next] && !stocktakeHasPhoto(target, next)) ?? null);
    uploadStocktakePhoto(target.id, slot, photo, async () => {
      const saved = await putStocktakePhoto(target.id, slot, photo, viewerStocktakeRequest('photo'));
      await flow.updateTargets(records => records.map(record => record.id === target.id ? {
        ...record, updatedAt: saved.updatedAt,
        photos: [...record.photos.filter(photo => photo.slot !== slot), saved.photo]
      } : record));
      return saved.photo.updatedAt;
    });
  }

  function openSibling() {
    if (linked) flow.beginRecord({ fseiban: target.fseiban, fhincd: target.fhincd });
  }

  return <>
    <div className="flex min-h-0 flex-1 flex-col" inert={!!picker || scan !== null || cameraSlot !== null}>
      <div className="flex min-h-0 flex-1 flex-col gap-[18px] px-5 pb-[18px] pt-5">
        <div className="flex shrink-0 items-center gap-4 border-b border-inv-line pb-3.5">
          <div className="min-w-0 flex-1">
            <h3 className="text-[46px] font-black leading-[1.15]"><StocktakePartName target={target} tablet /></h3>
            <p className="mt-1.5 truncate font-mono text-[28px] font-bold leading-tight text-inv-muted">
              {linked ? [normalizeMachineName(target.machineName), target.fseiban, target.fhincd].filter(Boolean).join('　') : '製番・品番なし'}
            </p>
          </div>
          {!linked && <button type="button" disabled={busy} onClick={() => { clearError(); flow.setPicker('part'); }}
            className={control + ' h-[84px] px-[26px] text-[32px]'}>部品を決める</button>}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <span className={label}>棚</span>
          <button type="button" aria-label="棚を選ぶ" disabled={busy} onClick={() => { clearError(); flow.setPicker('shelf'); }}
            className="min-h-24 min-w-0 flex-1 break-words rounded-2xl border-[3px] border-inv-line2 bg-inv-s2 px-[22px] py-1 text-left font-black leading-[1.2] disabled:opacity-50">
            <span className={target.shelfName ? 'text-[34px] text-inv-amber' : 'text-[30px] text-inv-muted'}>{target.shelfName ?? '選ぶ'}</span>
          </button>
          <span className={label + ' ml-1'}>個数</span>
          <div className="flex shrink-0 gap-2">
            <button type="button" aria-label="1つ減らす" className={control + ' h-24 w-[74px] text-[46px]'}
              disabled={busy || !quantity} onClick={() => { clearError(); void saveCount((quantity ?? 0) - 1); }}>−</button>
            <button type="button" aria-label="個数を入れる" disabled={busy} onClick={() => { clearError(); setCountDraft(String(quantity ?? '')); }}
              className={control + ' h-24 w-[90px] font-mono tabular-nums ' + (quantity == null ? 'text-[28px] text-inv-muted' : quantity >= 1000 ? 'text-[26px]' : 'text-[46px]')}>
              {quantity ?? '未入力'}
            </button>
            <button type="button" aria-label="1つ増やす" className={control + ' h-24 w-[74px] text-[46px]'}
              disabled={busy || quantity === 99999} onClick={() => { clearError(); void saveCount((quantity ?? 0) + 1); }}>＋</button>
          </div>
        </div>
        <PhotoSlots target={target} shots={shots} onPick={slot => { if (!busy) { clearError(); setCameraSlot(slot); } }} />
        {linked && <div className="flex shrink-0 items-center gap-3.5">
          <span className={label}>別の棚</span>
          <div className="flex min-w-0 gap-3 overflow-x-auto">
            {siblings.filter(record => record.id !== target.id).map(record => <button type="button" key={record.id} disabled={busy}
              onClick={() => { clearError(); flow.open(record.id); }} className={control + ' flex h-20 items-center gap-3.5 px-[22px] text-[34px]'}>
              <span className="max-w-[270px] truncate text-inv-amber">{record.shelfName ?? '棚なし'}</span>
              <span className="font-mono text-[32px]">×{record.countedQuantity ?? '—'}</span>
            </button>)}
          </div>
          <button type="button" disabled={busy} onClick={openSibling}
            className={control + ' h-20 border-dashed px-[22px] text-[30px] text-inv-muted'}>＋ 別の棚にもある</button>
        </div>}
        <button type="button" disabled={busy || pending > 0 || countSave.saving} onClick={() => { clearError(); setDeleteOpen(true); }}
          className={control + ' h-[76px] self-start px-7 text-[30px] text-inv-red'}>この記録を消す</button>
      </div>
      <StocktakeDock recording busy={busy} onSecondary={() => { clearError(); flow.open(null); }} onScan={() => { clearError(); flow.setScan('next'); }} />
    </div>
    {picker === 'shelf' && <StocktakeShelfPicker shelves={data?.shelves.shelves ?? []} current={target.shelfCodeRaw} onPick={flow.pickShelf} onClose={() => flow.setPicker(null)} />}
    {picker === 'part' && scan === null && <StocktakePartPicker placements={data?.placements.rows ?? []} targets={targets} onPick={flow.pickPart}
      onScan={() => flow.setScan('link')} onClose={() => flow.setPicker(null)} />}
    {countDraft !== null && <Dialog isOpen ariaLabel="個数" onClose={() => { if (!busy) setCountDraft(null); }} className={dialog} overlayZIndex={65}>
      <StocktakeCountForm tablet draft={countDraft} onChange={setCountDraft} onSave={count => void saveCountFromDialog(count)} busy={busy || countSave.saving} error={error} />
    </Dialog>}
    {deleteOpen && <Dialog isOpen ariaLabel="この記録を消す" onClose={() => { if (!busy) setDeleteOpen(false); }}
      className={dialog + ' !max-w-[680px]'} overlayZIndex={65}>
      <div className="flex flex-col gap-[22px]">
        <h3 className="text-[44px] font-black leading-tight"><StocktakePartName target={target} tablet /></h3>
        <p className={label}>棚 <b className="ml-3.5 text-[40px] text-inv-amber">{target.shelfName ?? '—'}</b></p>
        {error && <p role="alert" className="text-[26px] font-black">{error}</p>}
        <div className="flex justify-end gap-3.5">
          <button type="button" disabled={busy} onClick={() => setDeleteOpen(false)} className={dialogButton}>やめる</button>
          <button type="button" disabled={busy} onClick={flow.remove} className={dialogButton + ' text-inv-red'}>消す</button>
        </div>
      </div>
    </Dialog>}
    {cameraSlot !== null && <ShelfPhotoCamera continuous holdCameraMs={SCAN_CAMERA_HOLD_MS} captureDisabled={busy} captureError={error} onCapture={capture} onClose={() => {
      clearError();
      setCameraSlot(null);
    }} renderCamera={({ videoRef, close, capture, captureDisabled, error }) =>
      <Dialog isOpen ariaLabel="写真を撮る" onClose={close} overlayZIndex={80} overlayClassName="!bottom-[72px] !overflow-hidden !p-0"
        className="!absolute !inset-0 !m-0 !flex !max-h-none !max-w-none !flex-col !gap-[18px] !rounded-none !border-0 !bg-[#050810] !px-5 !pb-[30px] !pt-5 !text-inv-text">
        <video ref={videoRef} autoPlay muted playsInline className="min-h-0 w-full flex-1 rounded-2xl border-2 border-inv-line2 bg-inv-bg object-contain" />
        <PhotoSlots target={target} shots={shots} active={cameraSlot} onPick={slot => { if (!busy) setCameraSlot(slot); }} />
        {error && <p role="alert" className="text-[26px] font-black">{error}</p>}
        <div className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-4">
          <button type="button" aria-label="撮る" disabled={captureDisabled} onClick={capture}
            className="col-start-2 size-32 rounded-full border-[7px] border-white bg-white/20 disabled:opacity-40" />
          <button type="button" aria-label="閉じる" onClick={close}
            className={control + ' size-28 justify-self-end text-[48px]'}>×</button>
        </div>
      </Dialog>} />}
    {error && !deleteOpen && countDraft === null && cameraSlot === null && <p role="alert"
      className="pointer-events-none absolute bottom-[126px] right-5 z-10 rounded-2xl bg-inv-text px-6 py-3.5 text-[26px] font-black text-inv-bg">{error}</p>}
  </>;
}
