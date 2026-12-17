import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import {
  captureJigPhoto, getJigFrame, getJigMachines, getJigPlacement, getJigTypes, saveJigPlacement, scanJigOrder,
  type JigMachine, type JigSlot
} from '../../api/domains/jig-placement';
import { getApiErrorMessage } from '../../api/errors';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { BarcodeScanModal, BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE, KIOSK_STANDARD_BARCODE_SCAN_SESSION } from '../../features/barcode-scan';
import { useKeyboardWedgeScan } from '../../features/barcode-scan/useKeyboardWedgeScan';
import { useSerialBarcodeStream } from '../../features/barcode-scan/useSerialBarcodeStream';
import { JigImage } from '../../features/jig-placement/JigImage';
import { JigInstructions } from '../../features/jig-placement/JigInstructions';
import { PALLET_VIZ_SELECTED_MACHINE_LS_KEY } from '../../features/kiosk/pallet-visualization/palletVisualizationStorage';
import { normalizeMachineName } from '../../features/kiosk/productionSchedule/machineName';

import '../../features/jig-placement/jig-placement.css';

export function KioskJigPlacementPage() {
  const machines = useQuery({ queryKey: ['jig-machines'], queryFn: getJigMachines });
  const [cd, setCd] = useState(() => localStorage.getItem(PALLET_VIZ_SELECTED_MACHINE_LS_KEY));
  const machine = machines.data?.find(m => m.machineCd === cd) ?? machines.data?.[0];
  if (!machine) return <p role="status" className="text-white">
    {machines.isError ? '加工機を取得できません' : machines.isLoading ? '読込中…' : '加工機未登録'}
  </p>;
  return <JigStation key={machine.machineCd} machine={machine} machines={machines.data ?? []} selectMachine={setCd} />;
}

type StationProps = { machine: JigMachine; machines: JigMachine[]; selectMachine: (cd: string) => void };

function JigStation({ machine, machines, selectMachine }: StationProps) {
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const editing = params.get('mode') === 'register';
  const [palletNo, setPalletNo] = useState(1);
  const [scanOpen, setScanOpen] = useState(false);
  const [draft, setDraft] = useState<JigSlot[]>([]);
  const [selected, setSelected] = useState(-1);
  const [confirm, setConfirm] = useState(false);
  const resourceCd = machine.machineCd;
  const scan = useMutation({ mutationFn: (barcode: string) => scanJigOrder(resourceCd, barcode) });
  const order = scan.data;
  const key = { resourceCd, fhincd: order?.fhincd ?? '', palletNo };
  const planKey = ['jig-placement', key];
  const placement = useQuery({
    queryKey: planKey, queryFn: () => getJigPlacement(key), enabled: !!order, gcTime: 0, retry: false,
    refetchInterval: editing ? false : 30_000,
  });
  const types = useQuery({ queryKey: ['jig-types', 'active'], queryFn: () => getJigTypes(false), enabled: editing });
  const clearBoxes = () => { setDraft([]); setSelected(-1); };
  const capture = useMutation({
    mutationFn: async () => {
      const expectedUpdatedAt = placement.data!.plan?.updatedAt ?? null;
      return { ...await captureJigPhoto(key, order!.barcode), expectedUpdatedAt };
    },
    onSuccess: clearBoxes,
  });
  const photo = editing ? capture.data : undefined;
  const plan = placement.data?.plan;
  const alignment = !editing && plan?.alignmentId
    ? { alignmentId: plan.alignmentId, updatedAt: plan.updatedAt } : undefined;
  const frame = useQuery({
    queryKey: ['jig-frame', photo ? null : resourceCd, alignment],
    queryFn: ({ signal }) => getJigFrame(resourceCd, signal, alignment),
    enabled: !photo && !capture.isPending,
    gcTime: 0, retry: false, refetchInterval: 1000,
  });
  function changeMode(register: boolean) {
    const next = new URLSearchParams(params);
    if (register) next.set('mode', 'register');
    else next.delete('mode');
    setParams(next, { replace: true });
  }
  const save = useMutation({
    mutationFn: () => saveJigPlacement(key, photo!.photoId, draft, photo!.expectedUpdatedAt),
    onError: () => client.invalidateQueries({ queryKey: planKey }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: planKey });
      capture.reset();
      clearBoxes();
      changeMode(false);
    }
  });
  const busy = scan.isPending || capture.isPending || save.isPending || confirm;
  function resetDraft() {
    clearBoxes();
    capture.reset();
    save.reset();
  }
  function readBarcode(barcode: string) {
    setScanOpen(false);
    resetDraft();
    scan.mutate(barcode);
  }
  const active = !busy && !scanOpen && !photo;
  useKeyboardWedgeScan({ active, onScan: readBarcode });
  useSerialBarcodeStream(active, readBarcode);

  const live = !frame.isError && !photo && !capture.isPending ? frame.data : undefined;
  const changed = plan && live && plan.cameraId !== live.cameraId;
  const inactive = plan?.slots.some(s => !s.jigType.enabled);
  const slots = editing ? draft : (live && !placement.isError && !changed && !inactive ? plan?.slots ?? [] : []);
  const blob = photo?.blob ?? live?.blob;
  const current = draft[selected];
  const valid = !!photo && draft.length > 0 && draft.every(s => types.data?.some(t => t.id === s.jigType?.id));
  const update = (patch: Partial<JigSlot>) =>
    setDraft(draft.map((slot, i) => i === selected ? { ...slot, ...patch } : slot));

  const machineSelect = (
    <select className="jig-field" aria-label="資源CD" value={resourceCd} disabled={busy}
      onChange={event => selectMachine(event.target.value)}>
      {machines.map(m => <option key={m.machineCd} value={m.machineCd}>
        {editing ? `${m.machineCd} ${normalizeMachineName(m.machineName)}` : `${normalizeMachineName(m.machineName)}\u3000資源CD ${m.machineCd}`}
      </option>)}
    </select>
  );
  const pallets = Array.from({ length: machine.palletCount }, (_, i) => i + 1);
  const switchPallet = (n: number) => {
    if (palletNo === n) return;
    resetDraft();
    setPalletNo(n);
  };
  const scanButton = (
    <button className={`jig-button ${editing ? '' : order ? 'jig-scan' : 'jig-scan jig-primary'}`} disabled={busy} onClick={() => setScanOpen(true)}>
      {order && !editing ? '別の移動票' : '移動票スキャン'}
    </button>
  );
  const status = changed ? '段取場カメラ変更済み' : inactive ? '無効な治具があります' : !plan ? '配置未登録' : '';

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#0b1220] p-3 text-slate-100">
      <BarcodeScanModal open={scanOpen} formats={BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE}
        {...KIOSK_STANDARD_BARCODE_SCAN_SESSION} onSuccess={readBarcode} onAbort={() => setScanOpen(false)} />
      <header className="mb-2 flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-lg font-bold text-emerald-200">治具配置</h1>
        <button className="jig-button" aria-pressed={!editing} disabled={busy} onClick={() => changeMode(false)}>作業</button>
        <button className="jig-button" aria-pressed={editing} disabled={busy} onClick={() => changeMode(true)}>配置の登録</button>
        <Link className="jig-button ml-auto inline-flex items-center" to="/kiosk/pallet-visualization">パレット可視化</Link>
      </header>
      <div className="jig-layout">
        <div className="jig-camera">
          {blob ? <JigImage key={photo?.photoId ?? (alignment ? alignment.alignmentId + alignment.updatedAt : 'live')} blob={blob} slots={slots} selected={editing ? selected : undefined}
            requiresAlignment={!!alignment} markers={photo?.markers} corners={live?.corners} onSelect={photo ? setSelected : undefined}
            onDraw={photo && !busy && draft.length < 100 ? slot => {
              setDraft([...draft, slot]);
              setSelected(draft.length);
            } : undefined} /> :
            frame.isError && !capture.isPending && <p role="alert">カメラ映像を取得できません</p>}
        </div>
        <aside className="flex min-h-0 flex-col items-start gap-2.5 overflow-y-auto rounded-[10px] bg-[#111a2e] p-2.5">
          {editing ? <>
            {scanButton}
            <label className="jig-label w-full">品番<input readOnly className="jig-field" value={key.fhincd} /></label>
            <div className="grid w-full grid-cols-[minmax(0,1fr)_90px] gap-1.5">
              <label className="jig-label">資源CD{machineSelect}</label>
              <label className="jig-label">パレット<select className="jig-field" value={palletNo} disabled={busy}
                onChange={e => switchPallet(Number(e.target.value))}>
                {pallets.map(n => <option key={n}>{n}</option>)}
              </select></label>
            </div>
            <button className="jig-button" disabled={busy || !order || !placement.isSuccess} onClick={() => { save.reset(); capture.mutate(); }}>
              {photo ? '撮り直す' : '撮影'}
            </button>
            {capture.isError && <p role="alert">撮影できませんでした</p>}
          </> : <>
            {machineSelect}
            <div className="flex max-h-36 shrink-0 flex-wrap gap-1.5 overflow-y-auto">
              {pallets.map(n => <button key={n} className="jig-button" aria-pressed={palletNo === n}
                disabled={busy} onClick={() => switchPallet(n)}>パレット {n}</button>)}
            </div>
            {scanButton}
            {order && <dl className="grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-0.5 break-all text-[15px] font-semibold [&>dt]:font-normal [&>dt]:text-slate-400">
              <dt>製番</dt><dd>{order.fseiban}</dd><dt>品番</dt><dd>{order.fhincd}</dd>
              <dt>品名</dt><dd>{order.fhinmei}</dd><dt>工程</dt><dd>{order.processOrder || '—'}</dd>
            </dl>}
            {order && placement.isSuccess && status && <div className="flex flex-wrap items-center gap-2">
              <span role="status">{status}</span><button className="jig-button" onClick={() => changeMode(true)}>登録する</button>
            </div>}
          </>}
          {scan.isError && <p role="alert">{getApiErrorMessage(scan.error, '移動票を読み取れません')}</p>}
          {order && placement.isError && <p role="alert">配置を取得できません</p>}
          <ol className="flex w-full flex-col gap-1.5">
            {slots.map(({ jigType, angle }, i) => {
              const assigned = editing && jigType;
              const row = <>
                <span className="grid h-7 w-7 place-items-center rounded-full bg-slate-700 font-bold">{i + 1}</span>
                <span className="break-all">{jigType?.name ?? '—'}
                  {jigType && <small className="block text-slate-400">{jigType.code}{'\u3000'}{angle}°</small>}
                </span>
                <span className={assigned ? 'rounded-md bg-[#10b981] px-2 py-1 text-sm font-bold text-[#022c22]' : 'px-2 text-sm text-slate-400'}>
                  {assigned ? '済' : '未'}
                </span>
              </>;
              return <li key={i}>{editing ?
                <button className="jig-row" aria-pressed={i === selected} onClick={() => setSelected(i)}>{row}</button> :
                <div className="jig-row">{row}</div>}</li>;
            })}
          </ol>
          {editing && types.isError && <p role="alert">治具を取得できません</p>}
          {editing && current && <>
            <div className="grid w-full grid-cols-2 gap-1.5">
              {types.data?.map(t => <button key={t.id} className="jig-button justify-self-start break-all text-left"
                disabled={busy} aria-pressed={current.jigType?.id === t.id} onClick={() => update({ jigType: t })}>
                {t.name}<small className="block">{t.code}</small>
              </button>)}
              {types.data?.length === 0 && <span>治具未登録</span>}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {([0, 90, 180, 270] as const).map(angle => <button className="jig-button" key={angle}
                disabled={busy} aria-pressed={current.angle === angle} onClick={() => update({ angle })}>{angle}°</button>)}
              <button className="jig-button" disabled={busy} onClick={() => {
                setDraft(draft.filter((_, i) => i !== selected));
                setSelected(-1);
              }}>枠を削除</button>
            </div>
          </>}
          {editing ? <>
            {save.isError && <p role="alert">{getApiErrorMessage(save.error, '保存できませんでした')}</p>}
            <button className="jig-button jig-primary ml-auto mt-auto" disabled={busy || !valid || !placement.isSuccess}
              onClick={() => photo?.expectedUpdatedAt ? setConfirm(true) : save.mutate()}>保存</button>
          </> : order && <JigInstructions key={order.fhincd} part={order.fhincd} />}
        </aside>
      </div>
      <ConfirmDialog isOpen={confirm} title="登録済みの配置を上書きしますか？" confirmLabel="保存"
        onConfirm={() => { setConfirm(false); save.mutate(); }} onCancel={() => setConfirm(false)} />
    </div>
  );
}
