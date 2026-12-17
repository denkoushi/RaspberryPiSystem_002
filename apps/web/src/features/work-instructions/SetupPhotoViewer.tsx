import { useInfiniteQuery } from '@tanstack/react-query';
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { getSetupPhotos, type SetupPhotoRow, type SetupPhotoTarget } from '../../api/domains/work-instructions';
import { useProtectedImageBlobUrl } from '../../hooks/useProtectedImageBlobUrl';
import { normalizeWorkInstructionPartNumber } from '../../lib/workInstructionRules';
import { BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE, BarcodeScanModal, KIOSK_STANDARD_BARCODE_SCAN_SESSION } from '../barcode-scan';
import { normalizeMachineName } from '../kiosk/productionSchedule/machineName';
import { HaizenIcon } from '../mobile-placement/haizen/HaizenIcon';
import { haizenSurface } from '../mobile-placement/ui/haizenPhoneTokens';
import { ImageOverlayFrame } from '../overlays/ImageOverlayFrame';

import { workInstructionRendererAssets } from './workInstructionRendererAssets';
import './setupPhotoViewer.css';

type Navigation = { tablet?: boolean; onBack: () => void };
const targets = ['すべて', '研削', '切削'] as const;

function heading(row: SetupPhotoRow) {
  return row.partNumber || row.partsName || normalizeMachineName(row.machine);
}

function subtitle(row: SetupPhotoRow) {
  return [row.partNumber && row.partsName, normalizeMachineName(row.machine)].filter(Boolean).join('・');
}

function usePhotoRows(filters: { q?: string; target?: SetupPhotoTarget; partNumber?: string }, enabled = true) {
  return useInfiniteQuery({
    queryKey: ['work-instructions', 'setup-photos', filters],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => getSetupPhotos({ ...filters, limit: filters.partNumber ? 100 : 20, offset: pageParam }, signal),
    getNextPageParam: page => page.hasMore ? page.offset + page.limit : undefined,
    staleTime: 60_000,
    enabled
  });
}

function useNearScrollOnce<T extends HTMLElement>(rootMargin: string) {
  const ref = useRef<T>(null);
  const [isNear, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const target = ref.current;
    if (!target || isNear) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setNear(true);
    }, { root: target.closest('.sp-scroll'), rootMargin });
    observer.observe(target);
    return () => observer.disconnect();
  }, [isNear, rootMargin]);
  return { ref, isNear };
}

function NextPage({ load }: { load: ReturnType<typeof usePhotoRows>['fetchNextPage'] }) {
  const { ref, isNear } = useNearScrollOnce<HTMLSpanElement>('400px');
  useEffect(() => {
    if (isNear) void load({ cancelRefetch: false });
  }, [isNear, load]);
  return <span ref={ref} className="block size-px shrink-0" aria-hidden="true" />;
}

function MoreRows({ query }: { query: ReturnType<typeof usePhotoRows> }) {
  if (query.isError) {
    return <button type="button" className="sp-button sp-more" disabled={query.isFetching}
      onClick={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())}>
      再読み込み
    </button>;
  }
  return query.hasNextPage && !query.isFetching
    ? <NextPage key={query.data?.pages.length} load={query.fetchNextPage} /> : null;
}

function PhotoImage({ photo, width }: { photo: SetupPhotoRow['photos'][number]; width?: 320 | 1080 }) {
  const path = '/work-instructions/assets/' + photo.assetId;
  const { blobUrl, error } = useProtectedImageBlobUrl(width ? path + '/thumbnail?width=' + width : path);
  if (error) return <span role="alert">{error}</span>;
  if (!blobUrl) return width ? null : <PhotoImage photo={photo} width={1080} />;
  if (width !== 320 && photo.overlays.length) {
    return <ImageOverlayFrame imageUrl={blobUrl} protectedImage={false} overlays={photo.overlays}
      assets={workInstructionRendererAssets(photo.overlayAssets)} />;
  }
  return <img src={blobUrl} alt="" decoding="async" />;
}

// Release off-screen thumbnails so that the blob cache stays bounded over many pages.
const Result = memo(function Result({ row, open }: { row: SetupPhotoRow; open: (row: SetupPhotoRow) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const button = ref.current;
    if (!button || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => setNear(entries[0].isIntersecting), {
      root: button.parentElement, rootMargin: '240px 0px'
    });
    observer.observe(button);
    return () => observer.disconnect();
  }, []);
  const meta = [row.shootingTarget || row.target, row.process, row.date].filter(Boolean).join('・');
  return <button type="button" ref={ref} className="sp-result" disabled={!row.photos.length} onClick={() => open(row)}>
    <span className="sp-thumbs">
      {row.photos.slice(0, 3).map((photo, i) => <span key={i}>
        {near && <PhotoImage photo={photo} width={320} />}
      </span>)}
    </span>
    <span className="sp-description">
      <span className="flex items-baseline gap-2">
        <b className="min-w-0 flex-1 truncate font-mono">{heading(row)}</b>
        <b className="sp-count">{row.photos.length}枚</b>
      </span>
      <span className="sp-meta"><span>{subtitle(row)}</span><span>{meta}</span></span>
    </span>
  </button>;
});

function Search({ tablet, onBack, open }: Navigation & { open: (row: SetupPhotoRow) => void }) {
  const [text, setText] = useState('');
  const [q, setQuery] = useState('');
  const [target, setTarget] = useState<SetupPhotoTarget>();
  const [scanning, setScanning] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(text.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [text]);
  const results = usePhotoRows({ q: q || undefined, target });
  return <>
    <div className="sp-search">
      <div className="sp-search-input">
        {!tablet && <button type="button" className="sp-button" aria-label="メニューに戻る" onClick={onBack}>‹</button>}
        <input aria-label="品番・部品名・機械" value={text} maxLength={200} onChange={event => setText(event.target.value)} />
        <button type="button" className="sp-scan" aria-label="移動票の部品番号を読む" onClick={() => setScanning(true)}>
          <HaizenIcon name="scan" />
        </button>
      </div>
      <div className="sp-switch">
        {targets.map(label => <button type="button" key={label} aria-pressed={(target ?? 'すべて') === label}
          onClick={() => setTarget(label === 'すべて' ? undefined : label)}>{label}</button>)}
      </div>
    </div>
    <div key={JSON.stringify([q, target])} className="sp-scroll" aria-busy={results.isFetching}>
      {results.data?.pages.map(page => page.rows.map(row => <Result key={row.id} row={row} open={open} />))}
      {results.isPending ? <p className="sp-state">読込中…</p>
        : results.isSuccess && !results.data.pages.some(page => page.rows.length) && <p className="sp-state">0件</p>}
      <MoreRows query={results} />
    </div>
    {tablet && <div className="sp-bar">
      <button type="button" className="sp-button" onClick={onBack}>‹ ほかの画面</button>
      <b className="ml-auto text-[22px] font-black">段取写真</b>
    </div>}
    {scanning && <BarcodeScanModal open tablet={tablet} showInstructions={false} engine="auto-native"
      formats={BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE} {...KIOSK_STANDARD_BARCODE_SCAN_SESSION}
      onAbort={() => setScanning(false)} onSuccess={value => {
        const part = normalizeWorkInstructionPartNumber(value);
        setText(part);
        setQuery(part);
        setTarget(undefined);
        setScanning(false);
      }} />}
  </>;
}

function AlbumPhoto({ row, index, open }: { row: SetupPhotoRow; index: number; open: () => void }) {
  const { ref, isNear } = useNearScrollOnce<HTMLButtonElement>('600px 0px');
  const photo = row.photos[index];
  return <div>
    <button ref={ref} type="button" className="sp-preview" aria-label={index + 1 + '枚目を大きく見る'} onClick={open}>
      {isNear && <PhotoImage photo={photo} width={1080} />}
      <b>{index + 1} / {row.photos.length}</b>
    </button>
    {photo.memo && <p>{photo.memo}</p>}
  </div>;
}

function Album({ row, select, tablet, onBack }: Navigation & { row: SetupPhotoRow; select: (row: SetupPhotoRow) => void }) {
  const siblings = usePhotoRows({ partNumber: row.partNumber || undefined }, !!row.partNumber);
  const rows = row.partNumber ? siblings.data?.pages.flatMap(page => page.rows.filter(r => r.photos.length)) ?? [] : [];
  if (siblings.hasNextPage && !rows.some(r => r.id === row.id)) rows.unshift(row);
  const [index, setIndex] = useState<number | null>(null);
  return <>
    <div className="sp-screen" hidden={index !== null}>
      <div className="sp-bar">
        <button type="button" className="sp-button" aria-label="一覧に戻る" onClick={onBack}>{tablet ? '‹ 一覧' : '‹'}</button>
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <b className="truncate font-mono">{heading(row)}</b>
          <span className="sp-sub truncate">{subtitle(row)}</span>
        </span>
        {row.partNumber && (rows.length > 1 || siblings.hasNextPage || siblings.isError) && <div className="sp-switch">
          {rows.map(other => {
            const label = other.target || other.shootingTarget || other.process || other.date;
            const repeat = rows.some(r => r.id !== other.id && r.target === other.target);
            return <button type="button" key={other.id} onClick={() => select(other)} aria-pressed={row.id === other.id}>
              {label}{repeat && label !== other.date ? '・' + other.date : ''}
            </button>;
          })}
          <MoreRows query={siblings} />
        </div>}
      </div>
      <div className="sp-scroll sp-album" key={row.id}>
        {row.photos.map((_, i) => <AlbumPhoto key={i} row={row} index={i} open={() => setIndex(i)} />)}
      </div>
    </div>
    {index !== null && <Original key={index} tablet={tablet} row={row} index={index}
      onBack={() => setIndex(null)} move={setIndex} />}
  </>;
}

function Original({ tablet, row, index, onBack, move }: Navigation & {
  row: SetupPhotoRow; index: number; move: (index: number) => void;
}) {
  const [zoom, setZoom] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const photo = row.photos[index];
  const total = row.photos.length;
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  }, [zoom]);
  const arrows = <>
    <button type="button" className="sp-button" aria-label="前の写真" onClick={() => move((index + total - 1) % total)}>‹</button>
    <button type="button" className="sp-button" aria-label="次の写真" onClick={() => move((index + 1) % total)}>›</button>
  </>;
  return <div className="sp-screen sp-original">
    <div className="sp-bar">
      <button type="button" className="sp-button" aria-label="写真の一覧に戻る" onClick={onBack}>{tablet ? '‹ 写真の一覧' : '‹'}</button>
      {tablet && arrows}
      <b className="shrink-0 tabular-nums">{index + 1} / {total}</b>
      <b className="sp-sub ml-auto truncate font-mono">{heading(row)}</b>
    </div>
    <div ref={viewport} className="sp-zoom">
      <button type="button" aria-label="拡大" aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
        <PhotoImage photo={photo} />
      </button>
    </div>
    {photo.memo && <p>{photo.memo}</p>}
    {!tablet && <div className="sp-arrows">{arrows}</div>}
  </div>;
}

export default function SetupPhotoViewer({ tablet = false, onBack }: Navigation) {
  const [row, setRow] = useState<SetupPhotoRow | null>(null);
  const surface = haizenSurface(tablet);
  return <section style={surface.style} className={surface.className + ' setup-photos'} data-tablet={tablet}>
    <div className="sp-screen" hidden={!!row}>
      <Search tablet={tablet} onBack={onBack} open={setRow} />
    </div>
    {row && <Album tablet={tablet} row={row} select={setRow} onBack={() => setRow(null)} />}
  </section>;
}

export function SetupPhotoPhone() {
  const navigate = useNavigate();
  return <SetupPhotoViewer onBack={() => navigate('/kiosk/mobile-placement', { replace: true, state: { openHaizenMenu: true } })} />;
}
