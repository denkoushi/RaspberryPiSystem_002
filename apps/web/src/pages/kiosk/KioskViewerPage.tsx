import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Suspense, lazy, memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { viewerStocktakeTargetKeysQuery, viewerStocktakeTargetsQuery, type TargetList } from '../../api/domains/stocktake';
import { preopenHeldCameraStream, SCAN_CAMERA_HOLD_MS, unpinHeldCameraStream } from '../../features/barcode-scan/heldCameraStream';
import { buildHaizenDueRows, formatHaizenBranch } from '../../features/kiosk/haizen/haizenDueRows';
import { formatHaizenClock, timeSincePlaced } from '../../features/kiosk/haizen/haizenSearch';
import { haizenShelfName } from '../../features/kiosk/haizen/haizenShelfName';
import { HaizenShelfPhoto } from '../../features/kiosk/haizen/HaizenShelfPhoto';
import { effectiveVerifyResult, filterVerifyRecordsByResult, RecheckBadge, verifyResults } from '../../features/kiosk/haizen/haizenVerifyResult';
import { invCard } from '../../features/kiosk/inventory/inventoryUi';
import { normalizeMachineName } from '../../features/kiosk/productionSchedule/machineName';
import { buildViewerSearchIndex, emptyViewerSearchWords, matchesViewerSearch, normalizeViewerValue, normalizeViewerWords, viewerSearchFields, viewerShelfNames, viewerShelfValue } from '../../features/kiosk/viewer/viewerSearch';
import { ViewerSearchOverlay } from '../../features/kiosk/viewer/ViewerSearchOverlay';
import { VIEWER_START_PAGE_LABELS } from '../../features/kiosk/viewer/viewerStartPage';
import { ViewerStartPageButton } from '../../features/kiosk/viewer/ViewerStartPageButton';
import { viewerWorkTabs } from '../../features/kiosk/viewer/viewerTiles';
import { useMobileLinkStatus } from '../../features/mobile-placement/connectivity';
import { isHaizenNativeAvailable } from '../../features/mobile-placement/haizenNative';
import { pushClientKeyToNative } from '../../features/mobile-placement/nativeLocalData';
import { nativeShelfPhotoUrl } from '../../features/mobile-placement/shelfPhoto/deviceShelfPhotos';
import { stocktakeCameraConstraints } from '../../features/mobile-placement/shelfPhoto/shelfPhotoCameraConstraints';
import { useServerUnreachableOnWifi } from '../../features/mobile-placement/sync/networkGate';
import { TailscaleOffBand } from '../../features/mobile-placement/sync/TailscaleOffBand';
import { tabletInspectionList } from '../../features/part-measurement/selfInspectionTabletRoutes';
import { countStocktakeTargetsByShelf, hasStocktakePart } from '../../features/stocktake/stocktakeItemTarget';
import { emptyStocktakeSearchWords, stocktakeSearchFields } from '../../features/stocktake/stocktakeSearch';

import { useStocktakeEnabled } from './viewer/useStocktakeEnabled';
import { useStocktakeItemToggle, type StocktakeItemToggle } from './viewer/useStocktakeItemToggle';
import { useViewerData, useViewerDataUpdatedAt } from './viewer/useViewerData';

import type { HaizenOverviewRow } from '../../api/domains/mobile-placement';
import type { HaizenVerifyRecord } from '../../features/kiosk/haizen/haizenRecordTypes';
import type { ViewerMenuTab, ViewerMoreTab } from '../../features/kiosk/viewer/ViewerMoreMenu';
import type { ViewerSearchWords } from '../../features/kiosk/viewer/viewerSearch';
import type { ViewerScreenPage } from '../../features/kiosk/viewer/viewerStartPage';
import type { ViewerWorkTab } from '../../features/kiosk/viewer/ViewerWorkScreens';
import type { RegisteredShelfEntryDto } from '../../features/mobile-placement/registeredShelves/types';
import type { StocktakeSearchWords } from '../../features/stocktake/stocktakeSearch';
import type { ComponentProps } from 'react';

const isNative = isHaizenNativeAvailable;
const ViewerMobileScreens = lazy(() => import('./viewer/ViewerMobileScreens'));
const ViewerSignageSwitch = lazy(() => import('../../features/kiosk/viewer/ViewerSignageSwitch'));
const ViewerMoreMenu = lazy(() => import('../../features/kiosk/viewer/ViewerMoreMenu'));
const SetupPhotoViewer = lazy(() => import('../../features/work-instructions/SetupPhotoViewer'));
const TabletInspectionDrawingLibrary = lazy(() => import('../../features/part-measurement/inspection-drawing/TabletInspectionDrawingLibrary'));
let loadedStocktakePanel: typeof import('./viewer/StocktakePanel').StocktakePanel | undefined;
const loadStocktakePanel = () => import('./viewer/StocktakePanel').then(({ StocktakePanel }) => {
  loadedStocktakePanel = StocktakePanel;
  return { default: StocktakePanel };
});
const LazyStocktakePanel = lazy(loadStocktakePanel);
/** Wait until the shelf list is up and the screen is left untouched before prewarming screens. */
const WORK_PREWARM_DELAY_MS = 3000;

function StocktakePanel(props: ComponentProps<typeof LazyStocktakePanel>) {
  // A resolved import still makes lazy suspend on its first render. Keep the chosen component for this mount.
  const [Panel] = useState(() => loadedStocktakePanel ?? LazyStocktakePanel);
  return <Panel {...props} />;
}

const ViewerStocktakePanel = memo(StocktakePanel);
const emptyStocktake: TargetList = { targets: [], completed: 0, mailDomain: null };
const emptyPlacements: HaizenOverviewRow[] = [];

function RetryShelfPhoto({ setFailed }: { setFailed: (failed: boolean) => void }) {
  const updatedAt = useViewerDataUpdatedAt();
  const failedAt = useRef(updatedAt);
  useEffect(() => {
    if (updatedAt !== failedAt.current) setFailed(false);
  }, [updatedAt, setFailed]);
  return null;
}

function ShelfImage({ shelf, fill = false }: { shelf: RegisteredShelfEntryDto; fill?: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [shelf.photoUpdatedAt]);
  if (!isNative()) return <HaizenShelfPhoto shelf={shelf} fill={fill} />;
  return <div className={`${fill ? 'h-full' : 'aspect-[4/3]'} w-full bg-inv-s3`}>
    {shelf.photoUpdatedAt && !failed
      ? <img loading="lazy" decoding="async" src={nativeShelfPhotoUrl(shelf.shelfCodeRaw, shelf.photoUpdatedAt)} alt={`棚 ${shelf.shelfCodeRaw} の外観写真`} className="h-full w-full object-cover" onError={() => setFailed(true)} />
      : <span className="grid h-full place-items-center text-base text-inv-muted">{shelf.photoUpdatedAt ? '写真を表示できません' : '写真なし'}{failed && <RetryShelfPhoto setFailed={setFailed} />}</span>}
  </div>;
}

const tabClass = (on: boolean) => `h-12 shrink-0 whitespace-nowrap px-3.5 text-lg font-extrabold max-[900px]:px-2 ${on ? 'bg-inv-cyan text-inv-cyan-ink' : 'bg-inv-s2 text-inv-muted'}`;
const chipClass = (on: boolean, width = 'px-3.5') => `h-11 ${width} text-base font-bold ${on ? 'bg-inv-cyan text-inv-cyan-ink' : 'bg-inv-s2 text-inv-muted'}`;
const navButton = 'inline-flex h-12 shrink-0 items-center justify-center rounded-xl border border-inv-line2 bg-inv-s2 text-lg font-bold text-inv-text';

function PartCard({ row, now, focused = false, item, enabled }: { row: HaizenOverviewRow; now: number; focused?: boolean; item: StocktakeItemToggle; enabled: boolean | undefined }) {
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => { if (focused) ref.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }); }, [focused]);
  const facts: [string, string][] = [['製番', row.fseiban || '—'], ['品番', row.fhincd || '—'], ['製造オーダー', row.manufacturingOrderBarcodeRaw], ['機種名', normalizeMachineName(row.machineName) || '—'], ['分配', formatHaizenBranch(row.branchNo)]];
  const targetable = hasStocktakePart(row) && enabled !== false;
  const on = item.isTarget(row);
  const card = `relative flex flex-col gap-1.5 rounded-[14px] border px-4 py-3 text-left text-inv-text transition-colors duration-700 ${targetable ? 'pr-[156px]' : ''} ${focused ? 'border-inv-cyan bg-inv-cyan/15 ring-2 ring-inv-cyan' : 'border-inv-line bg-inv-s2'}`;
  const body = <>
    <span className="flex items-baseline gap-3"><span className="m-0 flex-1 text-[26px] font-black">{row.fhinmei || '—'}</span><span className="text-[22px] font-extrabold tabular-nums">{timeSincePlaced(row.updatedAt, now)}</span></span>
    <span className="m-0 flex flex-wrap gap-x-5 gap-y-1 tabular-nums">
      {facts.map(([label, value]) => <span key={label} className="flex items-baseline gap-1.5"><span className="text-sm text-inv-muted">{label}</span>{' '}<span className="m-0 font-mono text-xl font-bold">{value}</span></span>)}
    </span>
    {targetable && item.ready && <span aria-hidden className={`absolute right-4 top-1/2 grid h-14 w-[120px] -translate-y-1/2 place-items-center rounded-xl text-[22px] font-black ${on ? 'bg-inv-text text-inv-bg' : 'border-2 border-dashed border-inv-line2 text-inv-faint'}`}>対象</span>}
  </>;
  return targetable
    ? <button ref={element => { ref.current = element; }} type="button" aria-pressed={on} aria-current={focused || undefined} disabled={!item.canToggle(row)} onClick={() => void item.toggle(row)} className={`${card} w-full disabled:opacity-60`}>{body}</button>
    : <article ref={element => { ref.current = element; }} aria-current={focused || undefined} className={card}>{body}</article>;
}

/** About one screen of cards; the rest follow right after the first paint so opening a full shelf is not held by them. */
const FIRST_PART_CARDS = 10;

function ShelfPartCards({ rows, now, focusRowId, item, enabled }: { rows: HaizenOverviewRow[]; now: number; focusRowId: string | null; item: StocktakeItemToggle; enabled: boolean | undefined }) {
  const [all, setAll] = useState(rows.length <= FIRST_PART_CARDS);
  useEffect(() => {
    if (all) return;
    const frame = requestAnimationFrame(() => startTransition(() => setAll(true)));
    return () => cancelAnimationFrame(frame);
  }, [all]);
  // A part picked from search past the first screen shows every card at once, so it can still scroll to the center.
  const shown = all || rows.findIndex(row => row.id === focusRowId) >= FIRST_PART_CARDS ? rows : rows.slice(0, FIRST_PART_CARDS);
  return <>{shown.map(row => <PartCard key={row.id} row={row} now={now} focused={row.id === focusRowId} item={item} enabled={enabled} />)}</>;
}

function VerifyDetail({ record, shelvesByCode }: { record: HaizenVerifyRecord; shelvesByCode: ReadonlyMap<string, RegisteredShelfEntryDto> }) {
  const view = verifyResults[record.result];
  const code = record.placedShelfCodeRaw;
  const shelf = code ? shelvesByCode.get(code) ?? { shelfCodeRaw: code, isStructured: false, photoUpdatedAt: null } : null;
  const when = `${timeSincePlaced(record.verifiedAt, Date.now())} ・ ${record.deviceName}`;
  return <div className="grid h-[300px] shrink-0 grid-cols-[400px_minmax(0,1fr)] grid-rows-[300px] border-t-2 border-inv-line2 bg-inv-s1">
    <div className="relative h-[300px] w-[400px] overflow-hidden bg-inv-s3">
      {shelf && <><ShelfImage key={shelf.shelfCodeRaw} shelf={shelf} fill /><span className="absolute bottom-2.5 left-2.5 rounded-[10px] bg-inv-bg/85 px-3 py-1 text-[26px] font-black text-inv-amber">{haizenShelfName(shelf)}</span></>}
    </div>
    <div className="flex min-w-0 flex-col gap-2 overflow-hidden px-3.5 py-2.5">
      <div className="flex items-center gap-2.5">
        <div className="relative shrink-0"><span className={`flex h-9 w-9 items-center justify-center rounded-full text-xl font-extrabold ${view.color} ${view.background}`}>{view.mark}</span><RecheckBadge outcome={record.recheckOutcome} size="lg" /></div>
        <strong className={`text-[22px] ${view.color}`}>{view.label}</strong>
        <span className="flex-1 text-right text-sm text-inv-muted">{when}</span>
      </div>
      <h3 className="m-0 truncate text-[22px] font-black">{record.fhinmei || '—'}</h3>
      {(['transfer', 'actual'] as const).map(kind => <section key={kind} className={`${invCard} min-w-0 border-t-[3px] bg-inv-s2 px-2.5 py-1.5 ${kind === 'transfer' ? 'border-t-inv-cyan' : 'border-t-inv-violet'}`}>
        <h4 className="text-[13px] text-inv-muted">{kind === 'transfer' ? '移動票' : '現品票'}</h4>
        <p className="break-all font-mono text-xl font-extrabold">{(kind === 'transfer' ? record.transfer.orderNo : record.actual.slipNo) || '—'}</p>
        <p className="text-base">
          製番 <b className={`font-mono ${record.mismatch === 'fseiban' && kind === 'actual' ? 'text-inv-red' : ''}`}>{record[kind].fseiban || '—'}</b>
          {'\u3000'}品番 <b className={`font-mono ${record.mismatch === 'part' && kind === 'actual' ? 'text-inv-red' : ''}`}>{record[kind].partNo || '—'}</b>
        </p>
      </section>)}
    </div>
  </div>;
}

function ReadClock({ updatedAt }: { updatedAt: number | string | null | undefined }) {
  return updatedAt ? <>{formatHaizenClock(updatedAt)}<br />更新</> : null;
}

function ViewerReadClock() {
  return <ReadClock updatedAt={useViewerDataUpdatedAt()} />;
}

const ShelfList = memo(function ShelfList({ hidden, shelves, rowsByShelf, targetsByShelf, onSelect }: {
  hidden: boolean;
  shelves: RegisteredShelfEntryDto[];
  rowsByShelf: Map<string, HaizenOverviewRow[]>;
  targetsByShelf: Map<string, number> | undefined;
  onSelect: (code: string) => void;
}) {
  return <div hidden={hidden} className={hidden ? undefined : 'grid min-h-0 flex-1 auto-rows-max grid-cols-2 content-start gap-3 overflow-y-auto p-3'}>
    {shelves.map(shelf => {
      const count = rowsByShelf.get(shelf.shelfCodeRaw)?.length ?? 0;
      const targets = targetsByShelf?.get(shelf.shelfCodeRaw.toUpperCase()) ?? 0;
      return <button key={shelf.shelfCodeRaw} type="button" aria-label={`棚 ${haizenShelfName(shelf)}`} onClick={() => onSelect(shelf.shelfCodeRaw)} className="flex flex-col overflow-hidden rounded-[14px] border border-inv-line bg-inv-s1 p-0 text-left text-inv-text">
        <div className="relative w-full"><ShelfImage key={shelf.shelfCodeRaw} shelf={shelf} /><span className="absolute left-2 top-2 flex gap-2 text-[26px] font-black">
          <span className={`rounded-[10px] px-3 py-1 ${count ? 'bg-inv-cyan text-inv-cyan-ink' : 'bg-inv-bg/85 text-inv-muted'}`}>{count ? `${count}件` : '空き'}</span>
          {targetsByShelf && <span className={`rounded-[10px] px-3 py-1 ${targets ? 'bg-inv-text text-inv-bg' : 'bg-inv-bg/85 text-inv-muted'}`}>対象{targets}件</span>}
        </span></div>
        <span className="px-3 py-2.5 text-[22px] font-extrabold">{haizenShelfName(shelf)}</span>
      </button>;
    })}
  </div>;
});

const ShelfDetails = memo(function ShelfDetails({ current, rowsByShelf, focusRowId, item, enabled }: {
  current: RegisteredShelfEntryDto;
  rowsByShelf: Map<string, HaizenOverviewRow[]>;
  focusRowId: string | null;
  item: StocktakeItemToggle;
  enabled: boolean | undefined;
}) {
  useViewerDataUpdatedAt(); // Keep the relative times current on successful reads.
  const now = Date.now();
  const shelfRows = rowsByShelf.get(current.shelfCodeRaw);
  const dueRows = useMemo(() => buildHaizenDueRows(shelfRows ?? [], []), [shelfRows]);
  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="relative h-[340px] w-full shrink-0 border-b-2 border-inv-line2">
      <ShelfImage key={current.shelfCodeRaw} shelf={current} fill />
      <span className="absolute bottom-3 left-3 rounded-xl bg-inv-bg/85 px-3.5 py-1 text-[28px] font-black">{haizenShelfName(current)}</span>
      <span className="absolute bottom-3 right-3 rounded-xl bg-inv-bg/85 px-3.5 py-1.5 text-[22px] font-extrabold">{shelfRows?.length ? `${shelfRows.length}件` : '空き'}</span>
    </div>
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3">
      <ShelfPartCards key={current.shelfCodeRaw} rows={dueRows} now={now} focusRowId={focusRowId} item={item} enabled={enabled} />
    </div>
  </div>;
});

type VerifyPeriod = 'today' | 'week';
type VerifyResultFilter = 'all' | HaizenVerifyRecord['result'];

const VerifyHistory = memo(function VerifyHistory({
  hidden, shelvesByCode, data, shelfNames, needles, hasWord, period, setPeriod, result, setResult, recordId, setRecordId
}: {
  hidden: boolean;
  shelvesByCode: ReadonlyMap<string, RegisteredShelfEntryDto>;
  data: HaizenVerifyRecord[];
  shelfNames: ReturnType<typeof viewerShelfNames>;
  needles: ViewerSearchWords;
  hasWord: boolean;
  period: VerifyPeriod;
  setPeriod: (period: VerifyPeriod) => void;
  result: VerifyResultFilter;
  setResult: (result: VerifyResultFilter) => void;
  recordId: string | null;
  setRecordId: (id: string) => void;
}) {
  useViewerDataUpdatedAt(); // Keep the relative times and the day boundary current.
  const now = Date.now();
  const startOfToday = period === 'today' ? new Date(now).setHours(0, 0, 0, 0) : null;
  const periodRecords = useMemo(() => data.filter(record => {
    if (startOfToday !== null && !(Date.parse(record.verifiedAt) >= startOfToday)) return false;
    if (!hasWord) return true;
    const shelfValue = viewerShelfValue(shelfNames, record.placedShelfCodeRaw);
    const values = [record.transfer.orderNo, record.actual.slipNo, record.transfer.fseiban, record.actual.fseiban,
      record.transfer.partNo, record.actual.partNo, record.fhinmei, record.machineName].map(value => value ? normalizeViewerValue(value) : '');
    const compared = (field: string) => field === 'shelf' ? [shelfValue] : field === 'all' ? [...values, shelfValue] : values;
    return viewerSearchFields.every(([field]) => !needles[field] || compared(field).some(value => value.includes(needles[field])));
  }), [data, startOfToday, hasWord, shelfNames, needles]);
  const resultCounts = useMemo(() => {
    const counts = { all: periodRecords.length, match: 0, mismatch: 0, not_found: 0, error: 0 };
    for (const record of periodRecords) counts[effectiveVerifyResult(record)]++;
    return counts;
  }, [periodRecords]);
  const records = useMemo(() => filterVerifyRecordsByResult(periodRecords, result), [periodRecords, result]);
  const selected = records.find(record => record.id === recordId) ?? records[0];
  return <div hidden={hidden} className={hidden ? undefined : 'flex min-h-0 flex-1 flex-col'}>
    <div className="flex shrink-0 gap-2 border-b border-inv-line px-3 py-2.5">
      <div role="group" aria-label="期間" className="inline-flex overflow-hidden rounded-xl border border-inv-line2">
        {([['today', '今日'], ['week', '7日']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={period === value} className={chipClass(period === value, 'w-16')} onClick={() => setPeriod(value)}>{label}</button>)}
      </div>
      <div role="group" aria-label="結果" className="inline-flex overflow-hidden rounded-xl border border-inv-line2">
        {(['all', 'match', 'mismatch', 'not_found', 'error'] as const).map(value => <button key={value} type="button" aria-pressed={result === value} className={chipClass(result === value)} onClick={() => setResult(value)}>{value === 'all' ? '全部' : value === 'error' ? '照合できず' : verifyResults[value].label} {resultCounts[value]}</button>)}
      </div>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto">
      {records.length === 0 ? <p className="py-12 text-center text-inv-muted">記録はありません</p> : records.map(record => {
        const status = verifyResults[record.result];
        const code = record.placedShelfCodeRaw;
        const shelf = code ? shelvesByCode.get(code) : undefined;
        return <button key={record.id} type="button" aria-label={`${status.label} ${record.transfer.orderNo}`} onClick={() => setRecordId(record.id)} className={`grid w-full grid-cols-[48px_92px_minmax(0,1fr)_150px] items-center gap-2.5 border-b border-inv-line px-3 py-2.5 text-left text-inv-text ${record.id === selected?.id ? 'bg-inv-cyan/10' : ''}`}>
          <span className="relative"><span className={`flex h-10 w-10 items-center justify-center rounded-full text-[22px] font-extrabold ${status.color} ${status.background}`}>{status.mark}</span><RecheckBadge outcome={record.recheckOutcome} size="sm" /></span>
          <span className="text-xl font-extrabold tabular-nums">{timeSincePlaced(record.verifiedAt, now)}</span>
          <span className="min-w-0"><span className="block truncate text-[22px] font-black">{record.fhinmei || '—'}</span><span className="font-mono text-[17px] text-inv-muted">{record.transfer.orderNo}</span></span>
          <span className="text-right text-[19px] font-extrabold text-inv-amber">{shelf ? haizenShelfName(shelf) : code || '—'}</span>
        </button>;
      })}
    </div>
    {selected && <VerifyDetail record={selected} shelvesByCode={shelvesByCode} />}
  </div>;
});

/** ボタンから開いたときに ViewerMobileScreens を読み込まない画面。 */
const PAGES_WITHOUT_MOBILE_SCREENS: ViewerScreenPage[] = ['haizen', 'history', 'stocktake', 'inspectionDrawing', 'setupPhotos'];
/** 下のバー(高さ 72px)に重ならない知らせの位置。段取写真はバーの上に検索欄もある。 */
const BAR_NOTICE_BOTTOM = 88;
const SETUP_PHOTO_NOTICE_BOTTOM = 168;

export function KioskViewerPage({ startPage = 'haizen' }: { startPage?: ViewerScreenPage }) {
  const query = useViewerData();
  const online = useMobileLinkStatus();
  const tailscaleOff = useServerUnreachableOnWifi();
  const [view, setView] = useState<'haizen' | 'history' | 'stocktake' | ViewerWorkTab | ViewerMoreTab | 'inspectionDrawing' | 'setupPhotos'>(startPage);
  const [historyStarted, setHistoryStarted] = useState(startPage === 'history');
  const workTab = view === 'verify' || view === 'place' ? view : null;
  const stocktake = view === 'stocktake';
  const moreTab = view === 'haizen' || view === 'history' || stocktake || view === 'verify' || view === 'place' ? null : view;
  const inspectionDrawing = moreTab === 'inspectionDrawing';
  const ownNavigation = inspectionDrawing || moreTab === 'setupPhotos';
  const [mobileStarted, setMobileStarted] = useState(!PAGES_WITHOUT_MOBILE_SCREENS.includes(startPage));
  const [workPrewarmed, setWorkPrewarmed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [signageOpen, setSignageOpen] = useState(false);
  const mobileTab = workTab || moreTab;
  const selectMobile = (tab: ViewerWorkTab | ViewerMenuTab) => {
    setSearchOpen(false);
    setMenuOpen(false);
    if (tab === 'signage') {
      setSignageOpen(true);
      return;
    }
    if (tab === 'selfInspection') {
      // 閲覧アプリ(ViewerRoot)はルーターの外で動くので、検査図面と同じくページを移る。
      window.location.assign(tabletInspectionList);
      return;
    }
    setView(tab);
    if (tab !== 'inspectionDrawing' && tab !== 'setupPhotos') setMobileStarted(true);
  };
  const [shelfCode, setShelfCode] = useState<string | null>(null);
  const queryClient = useQueryClient();
  // The full list is read once on the shelf list so 棚卸 opens at once, and kept fresh only while 棚卸 is open.
  const stocktakeQuery = useQuery({ ...viewerStocktakeTargetsQuery, enabled: stocktake || view === 'haizen',
    staleTime: 30_000, refetchInterval: stocktake ? 30_000 : false, refetchOnWindowFocus: stocktake, refetchOnReconnect: stocktake });
  const refetchStocktake = stocktakeQuery.refetch;
  useEffect(() => {
    if (!stocktake) return;
    const state = queryClient.getQueryState(viewerStocktakeTargetsQuery.queryKey);
    if (state?.isInvalidated || (state?.dataUpdatedAt ?? 0) < Date.now() - 30_000) void refetchStocktake();
  }, [stocktake, queryClient, refetchStocktake]);
  const stocktakeKeysQuery = useQuery({ ...viewerStocktakeTargetKeysQuery, enabled: view === 'haizen', refetchInterval: 30_000 });
  const stocktakeData = stocktake ? stocktakeQuery.data : stocktakeKeysQuery.data;
  const [targetError, setTargetError] = useState<string>();
  const item = useStocktakeItemToggle(stocktakeData?.targets, setTargetError, !stocktake);
  const stocktakeEnabled = useStocktakeEnabled(stocktakeData, setTargetError);
  // 棚卸を開始ページにしていて棚卸が OFF だと分かったら、配膳の場所にする(起動のときの1回だけ)。
  const [checkStartStocktake, setCheckStartStocktake] = useState(startPage === 'stocktake');
  if (checkStartStocktake && (!stocktake || stocktakeEnabled.enabled !== undefined)) {
    setCheckStartStocktake(false);
    if (stocktake && stocktakeEnabled.enabled === false) setView('haizen');
  }
  useEffect(() => {
    if (!targetError) return;
    const timer = window.setTimeout(() => setTargetError(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [targetError]);
  const [stocktakeWords, setStocktakeWords] = useState<StocktakeSearchWords>(emptyStocktakeSearchWords);
  const [words, setWords] = useState<ViewerSearchWords>(emptyViewerSearchWords);
  const [searchOpen, setSearchOpen] = useState(false);
  const closeSearch = useCallback(() => setSearchOpen(false), []);
  const [focusRowId, setFocusRowId] = useState<string | null>(null);
  const [period, setPeriod] = useState<VerifyPeriod>('week');
  const [result, setResult] = useState<VerifyResultFilter>('all');
  const [recordId, setRecordId] = useState<string | null>(null);
  const data = query.data;
  const shelves = useMemo(() => data?.shelves.shelves ?? [], [data?.shelves.shelves]);
  useEffect(() => { pushClientKeyToNative(); }, []);
  const hasData = data !== undefined;
  useEffect(() => {
    if (!hasData || workPrewarmed) return;
    let timer: number | undefined;
    let idle: number | undefined;
    const start = () => {
      stopWaiting();
      if (!loadedStocktakePanel) {
        void loadStocktakePanel().catch(() => { /* A tab press can retry a failed preload. */ });
      }
      if (isNative()) startTransition(() => { setWorkPrewarmed(true); setMobileStarted(true); });
    };
    // Each touch restarts the wait, so prewarming runs while the hand is off the screen.
    const wait = () => {
      window.clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback(idle);
      idle = undefined;
      timer = window.setTimeout(() => {
        if (typeof window.requestIdleCallback === 'function') idle = window.requestIdleCallback(start, { timeout: 1000 });
        else start();
      }, WORK_PREWARM_DELAY_MS);
    };
    const stopWaiting = () => {
      window.removeEventListener('pointerdown', wait, true);
      window.clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback(idle);
    };
    wait();
    window.addEventListener('pointerdown', wait, true);
    return stopWaiting;
  }, [hasData, workPrewarmed]);
  useEffect(() => {
    if (!stocktake) return;
    preopenHeldCameraStream(stocktakeCameraConstraints);
    return () => unpinHeldCameraStream(SCAN_CAMERA_HOLD_MS);
  }, [stocktake]);
  useEffect(() => {
    if (!focusRowId) return;
    const timer = window.setTimeout(() => setFocusRowId(null), 3000);
    return () => window.clearTimeout(timer);
  }, [focusRowId]);
  const needles = useMemo(() => normalizeViewerWords(words), [words]);
  const hasWord = viewerSearchFields.some(([field]) => needles[field]);

  const rowsByShelf = useMemo(() => {
    const map = new Map<string, HaizenOverviewRow[]>();
    for (const row of data?.placements.rows ?? []) map.set(row.shelfCodeRaw, [...map.get(row.shelfCodeRaw) ?? [], row]);
    return map;
  }, [data?.placements.rows]);
  const shelfNames = useMemo(() => viewerShelfNames(shelves), [shelves]);
  const shelvesByCode = useMemo(() => {
    const map = new Map<string, RegisteredShelfEntryDto>();
    for (const shelf of shelves) {
      if (!map.has(shelf.shelfCodeRaw)) map.set(shelf.shelfCodeRaw, shelf);
    }
    return map;
  }, [shelves]);
  const itemShelfNames = useMemo(() => new Map(shelves.map(shelf => [shelf.shelfCodeRaw, haizenShelfName(shelf)])), [shelves]);
  const itemShelfName = useCallback((code: string) => itemShelfNames.get(code) ?? code, [itemShelfNames]);
  const searchIndex = useMemo(() => buildViewerSearchIndex(data?.placements.rows ?? [], shelves), [data?.placements.rows, shelves]);
  const matchedShelves = useMemo(() => new Set(searchIndex.filter(entry => matchesViewerSearch(entry, needles)).map(entry => entry.row.shelfCodeRaw)), [searchIndex, needles]);
  const stocktakeTargets = stocktakeEnabled.enabled ? stocktakeKeysQuery.data?.targets : undefined;
  const targetsByShelf = useMemo(() => stocktakeTargets && countStocktakeTargetsByShelf(stocktakeTargets, data?.placements.rows ?? []),
    [stocktakeTargets, data?.placements.rows]);
  const visibleShelves = useMemo(() => hasWord ? shelves.filter(shelf => matchedShelves.has(shelf.shelfCodeRaw)) : shelves, [shelves, hasWord, matchedShelves]);
  const pickHit = (picked: ViewerSearchWords, code: string, rowId: string) => {
    setWords(picked); setSearchOpen(false);
    if (mobileTab) setView('haizen');
    else if (view !== 'haizen') return;
    const found = shelves.some(shelf => shelf.shelfCodeRaw === code);
    setShelfCode(found ? code : null);
    setFocusRowId(found ? rowId : null);
  };
  const current = shelves.find(shelf => shelf.shelfCodeRaw === shelfCode) ?? null;
  const currentIndex = current ? visibleShelves.indexOf(current) : -1;
  const goShelf = (offset: number) => { const next = visibleShelves[currentIndex + offset]; if (next) setShelfCode(next.shelfCodeRaw); };

  const activeQuery = stocktake ? stocktakeQuery : query;
  const searchTerm = (stocktake ? stocktakeSearchFields.map(([field]) => stocktakeWords[field]) : viewerSearchFields.map(([field]) => words[field])).filter(Boolean).join('・');
  const updatedAt = stocktake ? stocktakeQuery.dataUpdatedAt : data?.dataUpdatedAt;
  const inShelf = view === 'haizen' && current !== null;
  const showShelfList = view === 'haizen' && !inShelf;
  const showHistory = view === 'history';
  const pressed = (tab: typeof view) => !menuOpen && view === tab;
  const moreSelected = menuOpen || moreTab !== null;

  return <section className="relative -m-4 flex min-h-0 flex-1 flex-col overflow-hidden bg-inv-bg text-inv-text [color-scheme:dark] [font-feature-settings:'palt']">
    <div className="contents" inert={signageOpen}>
    <div className={ownNavigation ? 'hidden' : 'order-1 flex h-[72px] shrink-0 items-center gap-2 border-t border-inv-line bg-inv-s1 pl-3 pr-[76px]'}>
      {inShelf ? <>
        <button type="button" className={`${navButton} px-3.5`} onClick={() => setShelfCode(null)}>‹ 棚の一覧</button>
        <button type="button" aria-label="前の棚" disabled={currentIndex <= 0} className={`${navButton} w-14 disabled:opacity-40`} onClick={() => goShelf(-1)}>‹</button>
        <button type="button" aria-label="次の棚" disabled={currentIndex < 0 || currentIndex >= visibleShelves.length - 1} className={`${navButton} w-14 disabled:opacity-40`} onClick={() => goShelf(1)}>›</button>
      </> : <div role="group" aria-label="画面" className="inline-flex shrink-0 overflow-hidden rounded-xl border border-inv-line2">
        <button type="button" aria-pressed={pressed('haizen')} className={tabClass(pressed('haizen'))} onClick={() => { setView('haizen'); setShelfCode(null); setMenuOpen(false); }}>{VIEWER_START_PAGE_LABELS.haizen}</button>
        <button type="button" aria-pressed={pressed('history')} className={tabClass(pressed('history'))} onClick={() => { setView('history'); setHistoryStarted(true); setShelfCode(null); setMenuOpen(false); }}>{VIEWER_START_PAGE_LABELS.history}</button>
        <button type="button" aria-pressed={pressed('stocktake')} className={tabClass(pressed('stocktake'))} onClick={() => { preopenHeldCameraStream(stocktakeCameraConstraints); setView('stocktake'); setSearchOpen(false); setMenuOpen(false); }}>{VIEWER_START_PAGE_LABELS.stocktake}</button>
      </div>}
      {!inShelf && <div role="group" aria-label="作業" className="inline-flex shrink-0 overflow-hidden rounded-xl border border-inv-line2">
        {viewerWorkTabs.map(([tab, label]) => <button key={tab} type="button" aria-pressed={pressed(tab)} className={tabClass(pressed(tab))} onClick={() => selectMobile(tab)}>{label}</button>)}
      </div>}
      <button type="button" aria-label="ほかの画面" aria-haspopup="dialog" aria-expanded={menuOpen} aria-pressed={moreSelected}
        className={`h-12 w-12 shrink-0 rounded-xl border border-inv-line2 text-xl font-black ${moreSelected ? 'bg-inv-cyan text-inv-cyan-ink' : 'bg-inv-s2 text-inv-muted'}`}
        onClick={() => { setSearchOpen(false); setMenuOpen(!menuOpen); }}>⋮</button>
      {!inShelf && !ownNavigation && <ViewerStartPageButton page={view} noticeBottom={BAR_NOTICE_BOTTOM} />}
      <span className="flex-1" />
      <button type="button" onClick={() => { setMenuOpen(false); setSearchOpen(true); }} className="h-12 min-w-0 max-w-[200px] truncate rounded-xl border border-inv-line2 bg-inv-s2 px-4 text-lg font-extrabold text-inv-text max-[900px]:px-2">{searchTerm || '検索'}</button>
      {searchTerm && <button type="button" aria-label="検索を消す" className={`${navButton} w-12 text-[22px]`} onClick={() => stocktake ? setStocktakeWords(emptyStocktakeSearchWords) : setWords(emptyViewerSearchWords)}>×</button>}
      {online || tailscaleOff
        ? <span className="w-16 shrink-0 text-right text-[13px] tabular-nums text-inv-faint">{!stocktake && updatedAt == null ? <ViewerReadClock /> : <ReadClock updatedAt={updatedAt} />}</span>
        : <span role="status" className="inline-flex h-12 w-16 shrink-0 items-center justify-center rounded-xl bg-inv-red text-xl font-black text-[#2b0606]">圏外</span>}
    </div>
    {mobileStarted && <Suspense fallback={mobileTab && !ownNavigation && <p className="flex-1 p-3 text-inv-muted">読込中…</p>}>
      <ViewerMobileScreens workTab={workTab} moreTab={ownNavigation ? null : moreTab} prewarmWork={workPrewarmed} />
    </Suspense>}
    {moreTab === 'setupPhotos' && <Suspense fallback={null}>
      <SetupPhotoViewer tablet onBack={() => { setView('haizen'); setMenuOpen(true); }}
        barAction={<ViewerStartPageButton page="setupPhotos" noticeBottom={SETUP_PHOTO_NOTICE_BOTTOM} />} />
    </Suspense>}
    {inspectionDrawing && <Suspense fallback={<p className="flex-1 p-3 text-inv-muted">読込中…</p>}>
      <TabletInspectionDrawingLibrary onBack={() => setView('haizen')} />
    </Suspense>}
    {!mobileTab && activeQuery.isError && (!stocktake || !activeQuery.data) && <p role="alert" className="flex-1 p-3 text-inv-red">データを表示できません</p>}
    {!mobileTab && !stocktake && activeQuery.isPending && <p className="flex-1 p-3 text-inv-muted">読込中…</p>}
    {stocktake && (stocktakeQuery.data || stocktakeQuery.isPending) && <Suspense fallback={<p className="flex-1 p-3 text-inv-muted">読込中…</p>}>
      <ViewerStocktakePanel {...(stocktakeQuery.data ?? emptyStocktake)} enabled={stocktakeEnabled.enabled} onToggleEnabled={stocktakeEnabled.toggle} words={stocktakeWords} searchOpen={searchOpen}
        items={data?.placements.rows ?? emptyPlacements} shelfName={itemShelfName} item={item}
        onWords={setStocktakeWords} onCloseSearch={closeSearch} />
    </Suspense>}
    {data && <ShelfList hidden={!showShelfList} shelves={visibleShelves} rowsByShelf={rowsByShelf} targetsByShelf={targetsByShelf} onSelect={setShelfCode} />}
    {data && inShelf && current && <ShelfDetails current={current} rowsByShelf={rowsByShelf} focusRowId={focusRowId} item={item} enabled={stocktakeEnabled.enabled} />}
    {data && historyStarted && <VerifyHistory hidden={!showHistory} shelvesByCode={shelvesByCode} data={data.verifyRecords.records} shelfNames={shelfNames} needles={needles} hasWord={hasWord}
      period={period} setPeriod={setPeriod} result={result} setResult={setResult} recordId={recordId} setRecordId={setRecordId} />}
    {!stocktake && searchOpen && <ViewerSearchOverlay index={searchIndex} shelves={shelves} initialWords={words} onPick={pickHit} onClose={() => setSearchOpen(false)} />}
    {targetError && <p role="alert" className="pointer-events-none absolute bottom-[126px] right-5 z-20 rounded-2xl bg-inv-text px-6 py-3.5 text-[26px] font-black text-inv-bg">{targetError}</p>}
    {menuOpen && <Suspense fallback={null}><ViewerMoreMenu onClose={() => setMenuOpen(false)} onSelect={selectMobile} /></Suspense>}
    </div>
    {signageOpen && <div className="absolute inset-0 z-30 flex min-h-0 flex-col overflow-hidden bg-inv-bg">
      <Suspense fallback={<p role="status" className="p-4 text-inv-muted">読込中…</p>}>
        <ViewerSignageSwitch onBack={() => setSignageOpen(false)} />
      </Suspense>
    </div>}
    <TailscaleOffBand />
  </section>;
}
