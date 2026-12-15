import clsx from 'clsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { usePalletTrackingTimeline } from '../../api/hooks';
import { PalletSeibanShelf } from '../../features/pallet-tracking/PalletSeibanShelf';
import { PalletTrackingCanvas } from '../../features/pallet-tracking/PalletTrackingCanvas';
import { drawCamera, drawMap } from '../../features/pallet-tracking/palletTrackingDraw';
import { PalletTrackingLanes } from '../../features/pallet-tracking/PalletTrackingLanes';
import {
  autoCamera,
  availableFrames,
  buildLanes,
  eventStarts,
  formatClock,
  formatRangeText,
  frameIndexAt,
  framesByCamera,
  groupSamples,
  isCalibrated,
  jstDateString,
  loadStepPath,
  mapBounds,
  mapPoint,
  OBJECT_COLORS,
  objectColor,
  resolveRange,
  STALE_SEC,
  sampleAt,
  selectedIndex,
  staleThreshold,
  transferAt,
  upcomingFrameIds
} from '../../features/pallet-tracking/palletTrackingModel';
import { usePalletFrameImage } from '../../features/pallet-tracking/usePalletFrameImage';
import { usePalletPartLinks } from '../../features/pallet-tracking/usePalletPartLinks';
import { clamp } from '../../lib/number-utils';

import type { PalletDropTarget } from '../../features/pallet-tracking/PalletTrackingCanvas';
import type { CameraBox, MapMarker } from '../../features/pallet-tracking/palletTrackingDraw';
import type { RangeMode } from '../../features/pallet-tracking/palletTrackingModel';

const LIVE_REFRESH_MS = 30_000;
const SPEEDS = [1, 10, 30] as const;
const RANGES: { mode: Exclude<RangeMode, 'date'>; label: string }[] = [
  { mode: 'hour', label: '直近1時間' },
  { mode: 'hours4', label: '4時間' },
  { mode: 'today', label: '今日' }
];
const BTN = 'h-10 whitespace-nowrap rounded-md border border-[#3a3f44] bg-[#202326] px-3.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white';
const BTN_ON = '!border-[#f1f2f0] !bg-[#f1f2f0] font-bold !text-[#17191b]';

/** キオスク「パレット追跡」。置いてあるパレットの動きを、カメラのコマ・真上の地図・出来事の時間軸で見返す。 */
export function KioskPalletTrackingPage() {
  const [mode, setMode] = useState<RangeMode>('hour');
  const [date, setDate] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [selId, setSelId] = useState<string | null>(null);
  const [camSel, setCamSel] = useState<'auto' | number>('auto');
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(10);
  const [trailOn, setTrailOn] = useState(true);
  const [shelfOpen, setShelfOpen] = useState(false);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const cameraDrop = useRef<PalletDropTarget>(null);
  const mapDrop = useRef<PalletDropTarget>(null);
  const [at, setAt] = useState<number | null>(null);
  const atRef = useRef(0);

  useEffect(() => {
    if (mode === 'date') return undefined;
    const id = setInterval(() => setNowMs(Date.now()), LIVE_REFRESH_MS);
    return () => clearInterval(id);
  }, [mode]);

  const range = useMemo(() => resolveRange(mode, nowMs, date), [mode, nowMs, date]);
  const fromIso = new Date(range.fromMs).toISOString();
  const tl = usePalletTrackingTimeline({ from: fromIso, to: new Date(range.toMs).toISOString() }).data;

  const fromSec = tl ? Date.parse(tl.from) / 1000 : range.fromMs / 1000;
  const rangeSec = Math.max(1, tl ? (Date.parse(tl.to) - Date.parse(tl.from)) / 1000 : (range.toMs - range.fromMs) / 1000);
  const cameras = tl?.cameras ?? [];
  const objects = tl?.objects ?? [];
  const hitAt = (x: number, y: number) => {
    const index = cameraDrop.current?.(x, y) ?? mapDrop.current?.(x, y);
    return index == null ? null : objects[index]?.id ?? null;
  };
  const groups = useMemo(() => (tl ? groupSamples(tl) : []), [tl]);
  const frameLists = useMemo(() => (tl ? framesByCamera(tl.frames, tl.cameras.length) : []), [tl]);

  const lastFrame = Math.max(-1, ...frameLists.map((l) => l.at(-1)?.t ?? -1));
  if (at === null && tl && tl.from === fromIso) {
    setAt(fromSec + (lastFrame >= 0 ? lastFrame : rangeSec));
  }
  const t = clamp((at ?? fromSec + rangeSec) - fromSec, 0, rangeSec);

  // 最新コマでは撮影後に結び付けた札もすぐに見せる。
  const history = mode === 'date' || playing || Math.round(t * 1000) < Math.round(lastFrame * 1000);
  const { parts, change, failure } = usePalletPartLinks(objects, LIVE_REFRESH_MS,
    history ? Math.round((fromSec + t) * 1000) : undefined);

  const stale = useMemo(() => frameLists.map(staleThreshold), [frameLists]);
  const sel = selectedIndex(objects, selId);
  const pick = (index: number) => {
    const id = objects[index]?.id;
    if (id) setSelId(id);
  };
  const selGroup = useMemo(() => groups[sel] ?? [], [groups, sel]);
  const cam = camSel !== 'auto' && camSel < cameras.length ? camSel : autoCamera(selGroup, t);
  const frames = useMemo(() => availableFrames(frameLists[cam] ?? []), [frameLists, cam]);
  const frame = frames[frameIndexAt(frames, t)];
  const frameId = frame && t - frame.t <= (stale[cam] ?? STALE_SEC) ? frame.id : null;
  const image = usePalletFrameImage(frameId, playing ? upcomingFrameIds(frames, t, 2) : []);
  const aspect = image ? image.naturalWidth / image.naturalHeight : 4 / 3;
  const calibrated = isCalibrated(cameras);
  const color = sel >= 0 ? objectColor(objects[sel]) : OBJECT_COLORS[0];
  const events = tl?.events;

  const seek = useCallback((rel: number) => setAt(fromSec + clamp(rel, 0, rangeSec)), [fromSec, rangeSec]);
  const marks = useMemo(() => (events && sel >= 0 ? eventStarts(events, sel) : []), [events, sel]);
  const jump = (dir: 1 | -1) => {
    const cur = Math.floor(t);
    const v = dir > 0 ? marks.find((m) => m > cur) : marks.filter((m) => m < cur).at(-1);
    if (v !== undefined) seek(v);
  };
  const lanes = useMemo(() => (tl && sel >= 0 ? buildLanes(tl, sel, rangeSec) : { stops: [], moves: [], transfers: [] }), [tl, sel, rangeSec]);
  const loadPath = useMemo(() => loadStepPath(selGroup, rangeSec, 24, stale), [selGroup, rangeSec, stale]);
  const bounds = useMemo(() => mapBounds(groups, calibrated, aspect), [groups, calibrated, aspect]);

  useEffect(() => {
    atRef.current = at ?? fromSec + rangeSec;
  });
  const end = fromSec + rangeSec;
  useEffect(() => {
    if (!playing) return undefined;
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    const tick = (now: number) => {
      acc += Math.min(0.25, (now - last) / 1000) * speed;
      last = now;
      if (acc >= 1) {
        const step = Math.floor(acc);
        acc -= step;
        const next = atRef.current + step;
        setAt(Math.min(next, end));
        if (next >= end) {
          setPlaying(false);
          return;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, end]);

  const togglePlay = () => {
    if (!playing && t >= rangeSec) seek(0);
    setPlaying(!playing);
  };
  const toggleRef = useRef(togglePlay);
  const seekRef = useRef({ seek, t });
  useEffect(() => {
    toggleRef.current = togglePlay;
    seekRef.current = { seek, t };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const tag = el.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || el.isContentEditable) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        seekRef.current.seek(seekRef.current.t + (e.key === 'ArrowRight' ? 1 : -1));
      } else if (e.key === ' ' && tag !== 'BUTTON') {
        e.preventDefault();
        toggleRef.current();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const chooseMode = (next: RangeMode) => {
    setMode(next);
    setAt(null);
    setPlaying(false);
  };
  const mark = (index: number) => {
    const object = objects[index]!;
    return { index, label: object.label, color: objectColor(object), selected: index === sel,
      hovered: hoverId === object.id, parts: parts.get(object.id) };
  };
  const drawCameraPane = (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const boxes: CameraBox[] = [];
    objects.forEach((_, i) => {
      const s = sampleAt(groups[i] ?? [], t, cam, stale);
      if (s) boxes.push({ ...mark(i), currentFrame: s.t === frame?.t, x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2 });
    });
    const tr = events && sel >= 0 ? transferAt(events, sel, t) : null;
    const src = tr ? sampleAt(groups[tr.from] ?? [], t, cam, stale) : null;
    const inset = tr && src ? { color: objectColor(objects[tr.from]), label: objects[tr.from].label, x1: src.x1, y1: src.y1, x2: src.x2, y2: src.y2 } : null;
    const caption = `${cameras[cam]?.name ?? ''}  ${formatClock(fromSec + t, true)}`;
    return drawCamera(ctx, w, h, { image, caption, boxes, inset, people: frame?.people });
  };
  const drawMapPane = (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const markers: MapMarker[] = [];
    objects.forEach((_, i) => {
      const s = sampleAt(groups[i] ?? [], t, calibrated ? undefined : cam, stale);
      const p = s && mapPoint(s, calibrated, aspect);
      if (p) markers.push({ ...mark(i), ...p });
    });
    const trail = trailOn
      ? selGroup
          .filter((s) => s.t <= t && (calibrated || s.cam === cam))
          .map((s) => mapPoint(s, calibrated, aspect))
          .filter((p): p is { x: number; y: number } => p !== null)
      : [];
    return drawMap(ctx, w, h, { bounds, markers, trail, trailColor: color });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5 bg-[#17191b] p-2 text-[15px] tabular-nums text-[#f1f2f0]">
      <header className="flex shrink-0 flex-wrap items-center gap-x-[18px] gap-y-1.5">
        <h1 className="text-[17px] font-bold">{cameras[cam]?.name}</h1>
        <span>{formatRangeText(fromSec, fromSec + rangeSec)}</span>
        <div role="group" aria-label="対象" className="flex flex-wrap gap-1.5">
          {objects.map((o, i) => (
            <button key={o.id} type="button" aria-pressed={i === sel} className={clsx(BTN, 'flex items-center gap-2', i === sel && BTN_ON)} onClick={() => { setSelId(o.id); setCamSel('auto'); }}>
              <i className="h-[13px] w-[13px] flex-none shadow-[0_0_0_1px_#0006]" style={{ background: objectColor(o) }} />
              {o.label}
            </button>
          ))}
        </div>
        <div role="group" aria-label="時間帯" className="ml-auto flex flex-wrap gap-1.5">
          {RANGES.map((r) => (
            <button key={r.mode} type="button" aria-pressed={mode === r.mode} className={clsx(BTN, mode === r.mode && BTN_ON)} onClick={() => chooseMode(r.mode)}>
              {r.label}
            </button>
          ))}
          <input
            type="date"
            aria-label="日付"
            value={mode === 'date' ? date : ''}
            max={jstDateString(nowMs)}
            className={clsx(BTN, '[color-scheme:dark]', mode === 'date' && '!border-[#f1f2f0]')}
            onChange={(e) => {
              if (!e.target.value) return;
              setDate(e.target.value);
              chooseMode('date');
            }}
          />
        </div>
      </header>
      <div className={clsx('grid flex-1 grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)] gap-2', shelfOpen ? 'min-h-0' : 'min-h-[300px]')}>
        <div className="relative min-h-0 overflow-hidden bg-[#2b2e30]">
          <PalletTrackingCanvas label="カメラの静止画" draw={drawCameraPane} onPick={pick} dropRef={cameraDrop} />
        </div>
        <div className="relative min-h-0">
          <PalletTrackingCanvas label="真上の地図" draw={drawMapPane} onPick={pick} dropRef={mapDrop} />
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-[18px] gap-y-2 px-1.5">
        <span className="min-w-[98px] text-[22px] font-bold">{formatClock(fromSec + t, true)}</span>
        <div className="flex gap-1.5">
          <button type="button" aria-label="前の出来事" className={BTN} onClick={() => jump(-1)}>◀ 前</button>
          <button type="button" className={clsx(BTN, 'min-w-[76px]')} onClick={togglePlay}>{playing ? '停止' : '再生'}</button>
          <button type="button" aria-label="次の出来事" className={BTN} onClick={() => jump(1)}>次 ▶</button>
        </div>
        <div role="group" aria-label="速さ" className="flex gap-1.5">
          {SPEEDS.map((s) => (
            <button key={s} type="button" aria-pressed={speed === s} className={clsx(BTN, speed === s && BTN_ON)} onClick={() => setSpeed(s)}>{s}倍</button>
          ))}
        </div>
        <div role="group" aria-label="カメラ" className="flex flex-wrap gap-1.5">
          <button type="button" aria-pressed={camSel === 'auto'} className={clsx(BTN, camSel === 'auto' && BTN_ON)} onClick={() => setCamSel('auto')}>自動</button>
          {cameras.map((c, i) => (
            <button key={c.id} type="button" aria-pressed={camSel === i} className={clsx(BTN, camSel === i && BTN_ON)} onClick={() => setCamSel(i)}>{c.name}</button>
          ))}
        </div>
        <button type="button" aria-pressed={trailOn} className={clsx(BTN, trailOn && BTN_ON)} onClick={() => setTrailOn(!trailOn)}>軌跡</button>
        {failure && <span role="alert" className="text-rose-300">{failure}</span>}
        <button type="button" aria-expanded={shelfOpen} className={clsx(BTN, 'ml-auto', shelfOpen && BTN_ON)} onClick={() => setShelfOpen(!shelfOpen)}>製番</button>
      </div>
      <PalletTrackingLanes lanes={lanes} loadPath={loadPath} color={color} fromSec={fromSec} rangeSec={rangeSec} t={t} onSeek={seek} />
      {shelfOpen && <PalletSeibanShelf links={parts.get(objects[sel]?.id ?? '')} onClose={() => setShelfOpen(false)}
        hitAt={hitAt} onHover={setHoverId} onRemove={change}
        onDrop={input => { setSelId(input.objectId); change(input); }} />}
    </div>
  );
}
