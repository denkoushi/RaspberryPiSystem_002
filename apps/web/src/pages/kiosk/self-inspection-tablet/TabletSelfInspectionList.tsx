
import { MANUFACTURING_ORDER_DIGIT_LENGTH, normalizeManufacturingOrderScanText } from '@raspi-system/shared-types';
import { useEffect, useMemo, useState } from 'react';

import { useKioskConfig } from '../../../api/hooks/kiosk';
import { useDeployStatus } from '../../../api/hooks/system';
import { BarcodeScanModal, KIOSK_STANDARD_BARCODE_SCAN_SESSION } from '../../../features/barcode-scan';
import { BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE } from '../../../features/barcode-scan/formatPresets';
import { normalizeMachineName } from '../../../features/kiosk/productionSchedule/machineName';
import { useKioskSeamlessWebUpdate } from '../../../features/kiosk/useKioskSeamlessWebUpdate';
import { ViewerStartPageButton } from '../../../features/kiosk/viewer/ViewerStartPageButton';
import { HaizenIcon } from '../../../features/mobile-placement/haizen/HaizenIcon';
import { useTabletDrawingRotation } from '../../../features/part-measurement/inspection-drawing/tabletInspectionDrawingRoutes';
import { formatSelfInspectionResourceName } from '../../../features/part-measurement/selfInspectionListFormatters';
import { KIOSK_SELF_INSPECTION_RECORD_APPROVALS_PATH, kioskSelfInspectionSessionPath } from '../../../features/part-measurement/selfInspectionRoutes';
import { selfInspectionStageLabel } from '../../../features/part-measurement/selfInspectionTableModel';
import { tabletInspectionPath } from '../../../features/part-measurement/selfInspectionTabletRoutes';
import { SelfInspectionWorkflowModal } from '../../../features/part-measurement/SelfInspectionWorkflowModal';
import { showTouchPress } from '../../../features/part-measurement/touchPress';
import { WorkInstructionTargetChips } from '../../../features/work-instructions/WorkInstructionTargetChips';
import { WorkInstructionViewerDialog } from '../../../features/work-instructions/WorkInstructionViewerDialog';
import { formatTokyoDateTime } from '../../../lib/tokyo-date-time';
import { useSelfInspectionList } from '../useSelfInspectionList';

import type { useKioskPlant } from '../../../features/kiosk/plant/useKioskPlant';
import type { SelfInspectionWorkflowTarget } from '../../../features/part-measurement/SelfInspectionWorkflowModal';
import type { SelfInspectionSessionSummaryDto } from '../../../features/part-measurement/types';

import './tabletInspection.css';

const letters = [...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-'];

function sessionTarget(session: SelfInspectionSessionSummaryDto) {
  return {
    id: session.id,
    productNo: session.productNo,
    fseiban: session.fseiban ?? '',
    fhincd: session.fhincd,
    fhinmei: session.fhinmei,
    fkojun: session.fkojun,
    machineName: session.machineName,
    resourceCd: session.resourceCd,
    scheduleRowId: session.scheduleRowId ?? '',
    selfInspectionResourceCd: session.resourceCd,
    selfInspectionTemplateId: session.scheduleRowId ? session.templateId : null,
    selfInspectionEntryPath: kioskSelfInspectionSessionPath(session.id),
    status: session.status
  };
}

function participantLabel(names: readonly string[] | undefined) {
  const [first, ...others] = names ?? [];
  return others.length ? `${first} 他${others.length}` : first;
}

function matches(row: SelfInspectionWorkflowTarget, query: string) {
  return [row.productNo, row.fseiban, row.fhincd].some(value => value.toUpperCase().includes(query));
}

/**
 * 移動票(製造order)と、製番・品番のバーコードを読み分ける。
 * 製造orderの桁数の数字の並びが1つだけあるか、英字を含まずに製造orderへ正規化できれば移動票とみなし、それ以外は検索欄へ入れる。
 */
export function movementSlipOrderNo(text: string) {
  const normalized = text.normalize('NFKC');
  const runs = (normalized.match(/\d+/g) ?? []).filter(run => run.length === MANUFACTURING_ORDER_DIGIT_LENGTH);
  if (runs.length === 1) return runs[0];
  return /[A-Za-z]/.test(normalized) ? null : normalizeManufacturingOrderScanText(normalized);
}

export default function TabletSelfInspectionList({ plant, setPlant }: {
  plant: ReturnType<typeof useKioskPlant>[0];
  setPlant: ReturnType<typeof useKioskPlant>[1];
}) {
  useTabletDrawingRotation();
  // 開始ページにすると ViewerRoot を通らないので、端末の最終接続時刻の記録と新しい版への更新をここでも行う。
  useKioskConfig({ notifyOnChangeProps: [] });
  const { data: deployStatus } = useDeployStatus();
  useKioskSeamlessWebUpdate(window.location.pathname, deployStatus === undefined || deployStatus.isMaintenance, false);
  const list = useSelfInspectionList(plant, tabletInspectionPath);
  const [keys, showKeys] = useState(false);
  const [camera, setCamera] = useState(false);
  const [resource, setResource] = useState('');
  const query = list.productNo.toUpperCase();
  const { filteredWipSessions, resourceNameMap, searchTableRows, rows, hasSearchInput, acceptPartScan, clearWorkInstructions } = list;
  const shown = useMemo(() => {
    const sessions = filteredWipSessions.map(sessionTarget);
    if (!hasSearchInput) return sessions.filter(row => matches(row, query));
    const extra = new Set(searchTableRows.filter(row => row.kind === 'session').map(row => row.id));
    return [...rows, ...sessions.filter(row => extra.has(row.id))];
  }, [filteredWipSessions, hasSearchInput, query, rows, searchTableRows]);
  // 検索結果の行には測定の進みが無いので、同じ検査の仕掛中の記録から出す。記録が一覧の上限から漏れた行は段階が分からない
  const sessionByPath = useMemo(
    () => new Map(filteredWipSessions.map(session => [kioskSelfInspectionSessionPath(session.id), session])),
    [filteredWipSessions]
  );
  const resources = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of shown) if (row.resourceCd) counts.set(row.resourceCd, (counts.get(row.resourceCd) ?? 0) + 1);
    return [...counts].sort(([a], [b]) => a.localeCompare(b));
  }, [shown]);
  // 複数ページの検索結果は、そのページの件数しか数えられないので資源ボタンを出さない
  const paged = hasSearchInput && (list.hasMore || list.page > 1);
  const activeResource = !paged && resources.some(([code]) => code === resource) ? resource : '';
  const visible = activeResource ? shown.filter(row => row.resourceCd === activeResource) : shown;
  const pending = hasSearchInput ? list.candidateSearchPending || list.resourceWipPending : list.wipListPending;
  const failed = hasSearchInput ? list.candidateSearchFailed : list.wipListFailed;
  const emptyMessage = shown.length > 0 || list.hasMore || list.isTextSearchTooShort ? null
    : pending ? '読込中…'
      : failed ? (hasSearchInput ? '検索できませんでした。' : '仕掛中を読み込めませんでした。')
        : hasSearchInput ? '自主検査対象の候補がありません。' : '仕掛中の自主検査はありません。';
  const part = shown[0]?.fhincd;
  const uniquePart = part && shown.every(row => row.fhincd === part) && !paged ? part : '';
  useEffect(() => {
    if (uniquePart) acceptPartScan(uniquePart, { autoFallback: false });
    else clearWorkInstructions();
  }, [acceptPartScan, clearWorkInstructions, uniquePart]);

  const edit = (value: string) => {
    setResource('');
    list.handleProductFilterChange(value);
  };

  return <section className="tsi tsi-list" inert={list.isIssuingPaper} onPointerDown={showTouchPress}>
    <header>
      <button className="tsi-btn" onClick={() => window.location.assign('/kiosk/viewer')}>戻る</button>
      <h1 className="mx-1 text-xl font-bold">自主検査</h1>
      <div className="flex gap-1 rounded-lg border border-slate-800 bg-slate-950 p-[3px]">
        {(['mishima', 'sendai'] as const).map(value =>
          <button key={value} className="tsi-plant" aria-pressed={plant === value} onClick={() => setPlant(value)}>
            {value === 'mishima' ? '三島' : '仙台'}
          </button>)}
      </div>
      <div className="tsi-filters">
        <input aria-label="製造order / 製番 / 品番" placeholder="製造order・製番・品番" inputMode="none"
          readOnly value={query} onClick={() => showKeys(true)} />
        <button className="tsi-btn grid w-11 place-items-center !p-0" aria-label="製造order・製番・品番をスキャン"
          onClick={() => setCamera(true)}><HaizenIcon name="scan" className="size-[22px]" /></button>
        <input className="w-24" aria-label="資源CD" placeholder="581" value={list.resourceCd}
          onChange={event => { setResource(''); list.handleResourceFilterChange(event.target.value); }} />
        <button className="tsi-btn !bg-transparent" onClick={() => { setResource(''); list.handleClear(); }}>クリア</button>
        {uniquePart && <WorkInstructionTargetChips targets={list.instructionTargets} counts={list.instructionTargetCounts}
          similarMatch={list.instructionSimilarMatch} onSelect={list.openInstructionTarget} />}
      </div>
      <ViewerStartPageButton page="selfInspection" className="ml-auto h-11 w-11" noticeBottom={16} />
      <button className="tsi-btn" onClick={() => list.navigate(tabletInspectionPath(KIOSK_SELF_INSPECTION_RECORD_APPROVALS_PATH))}>
        記録確認・承認
      </button>
    </header>
    {keys && <div className="tsi-keys">
      {letters.map(key => <button key={key} onClick={() => edit(query + key)}>{key}</button>)}
      <button className="!border-rose-400/40 !text-xs text-rose-400" onClick={() => edit(query.slice(0, -1))}>1字消す</button>
      <button className="!text-[13px]" onClick={() => showKeys(false)}>しまう</button>
    </div>}
    {list.scanStatus?.kind === 'error' && <p role="alert">{list.scanStatus.message}</p>}
    {!paged && shown.length > 0 && <div className="tsi-resources">
      <button aria-pressed={!activeResource} onClick={() => setResource('')}>すべて <small>{shown.length}</small></button>
      {resources.map(([code, count]) =>
        <button key={code} aria-pressed={code === activeResource}
          onClick={() => setResource(code === activeResource ? '' : code)}>{code} <small>{count}</small></button>)}
    </div>}
    <div className="min-h-0 flex-1 overflow-auto">
      {emptyMessage && <div role="status" className="py-12 text-center text-white/60">{emptyMessage}</div>}
      {visible.map(row => {
        const session = sessionByPath.get(row.selfInspectionEntryPath ?? '');
        const stage = selfInspectionStageLabel(session?.status ?? row.status, session);
        const resourceName = formatSelfInspectionResourceName(row.resourceCd, resourceNameMap);
        return <button key={row.id} className="tsi-row" onClick={() => list.openInspectionRow(row)}>
          <span className="tsi-row-resource"><b>{row.resourceCd}</b>
            <small>{resourceName !== row.resourceCd && resourceName}</small></span>
          <span className="tsi-row-part">
            <span className="tsi-row-name"><strong>{row.fhinmei}</strong>
              {row.fkojun && <span className="tsi-row-fkojun" aria-label={`工順 ${row.fkojun}`}>{row.fkojun}</span>}</span>
            <small>{row.fhincd}</small><small>{normalizeMachineName(row.machineName)}</small></span>
          <span className="tsi-row-order"><span>{row.fseiban}</span><small>{row.productNo}</small></span>
          {session && <time dateTime={session.updatedAt}>{formatTokyoDateTime(new Date(session.updatedAt)).slice(5).replace('-', '/')}</time>}
          <span className="tsi-row-stage"><em data-stage={stage}>{stage}</em>
            <span>{participantLabel(session?.participantEmployeeNames)}</span></span>
          <b data-long={session && session.requiredEntryCount > 999 ? true : undefined}>
            {session && `${session.completedEntryCount}/${session.requiredEntryCount}`}</b>
        </button>;
      })}
      {paged && <div className="mt-2 flex justify-center gap-2">
        <button className="tsi-btn" aria-label="前のページ" disabled={list.page <= 1} onClick={() => list.setPage(list.page - 1)}>‹</button>
        <button className="tsi-btn" aria-label="次のページ" disabled={!list.hasMore} onClick={() => list.setPage(list.page + 1)}>›</button>
      </div>}
    </div>
    {camera && <BarcodeScanModal open tablet showInstructions={false} formats={BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE}
      engine="auto-native" {...KIOSK_STANDARD_BARCODE_SCAN_SESSION} onAbort={() => setCamera(false)}
      onSuccess={text => {
        setCamera(false);
        showKeys(false);
        setResource('');
        const orderNo = movementSlipOrderNo(text);
        if (orderNo) list.handleMovementScan(orderNo);
        else edit(text.normalize('NFKC').trim().toUpperCase());
      }} />}
    <SelfInspectionWorkflowModal key={list.inspectionWorkflowTarget?.scheduleRowId}
      target={list.inspectionWorkflowTarget} isIssuingPaper={list.isIssuingPaper}
      onClose={() => { if (!list.paperIssueInFlight.current) list.setInspectionWorkflowTarget(null); }}
      onOpenDigitalInput={list.handleOpenInspectionDigitalInput} onOpenPaperPrint={list.handleOpenInspectionPaperPrint} />
    {list.instructionTarget && <WorkInstructionViewerDialog isOpen partNumber={list.instructionPartNumber}
      shootingTarget={list.instructionTarget} group={list.instructionGroupQuery.data}
      manualSequence={list.instructionManualSequence} hasWorkInstruction={list.instructionHasWorkInstruction}
      isLoading={list.instructionGroupQuery.isLoading} onClose={list.closeInstructionViewer}
      errorMessage={list.instructionGroupQuery.isError ? '作業要領書の読み込みに失敗しました。' : undefined}
      nonconformityItems={list.nonconformitiesQuery.data} nonconformityIsLoading={list.nonconformitiesQuery.isLoading}
      nonconformityErrorMessage={list.nonconformitiesQuery.isError ? '不適合情報を取得できませんでした。' : undefined}
      onRetryNonconformities={() => void list.nonconformitiesQuery.refetch()} />}
  </section>;
}
