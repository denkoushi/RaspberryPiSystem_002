
import { MANUFACTURING_ORDER_DIGIT_LENGTH, normalizeManufacturingOrderScanText } from '@raspi-system/shared-types';
import { useEffect, useMemo, useState } from 'react';

import { BarcodeScanModal, KIOSK_STANDARD_BARCODE_SCAN_SESSION } from '../../../features/barcode-scan';
import { BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE } from '../../../features/barcode-scan/formatPresets';
import { useKioskPlant } from '../../../features/kiosk/plant/useKioskPlant';
import { HaizenIcon } from '../../../features/mobile-placement/haizen/HaizenIcon';
import { useTabletDrawingRotation } from '../../../features/part-measurement/inspection-drawing/tabletInspectionDrawingRoutes';
import { KIOSK_SELF_INSPECTION_RECORD_APPROVALS_PATH, kioskSelfInspectionSessionPath } from '../../../features/part-measurement/selfInspectionRoutes';
import { selfInspectionStatusLabel } from '../../../features/part-measurement/selfInspectionTableModel';
import { tabletInspectionPath } from '../../../features/part-measurement/selfInspectionTabletRoutes';
import { SelfInspectionWorkflowModal } from '../../../features/part-measurement/SelfInspectionWorkflowModal';
import { WorkInstructionTargetChips } from '../../../features/work-instructions/WorkInstructionTargetChips';
import { WorkInstructionViewerDialog } from '../../../features/work-instructions/WorkInstructionViewerDialog';
import { useSelfInspectionList } from '../useSelfInspectionList';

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
    machineName: session.machineName,
    resourceCd: session.resourceCd,
    scheduleRowId: session.scheduleRowId ?? '',
    selfInspectionResourceCd: session.resourceCd,
    selfInspectionTemplateId: session.scheduleRowId ? session.templateId : null,
    selfInspectionEntryPath: kioskSelfInspectionSessionPath(session.id),
    status: session.status,
    progress: `${session.completedEntryCount}/${session.requiredEntryCount}`
  };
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

export default function TabletSelfInspectionList() {
  useTabletDrawingRotation();
  const [plant, setPlant] = useKioskPlant();
  return <InspectionList key={plant} plant={plant} setPlant={setPlant} />;
}

function InspectionList({ plant, setPlant }: {
  plant: ReturnType<typeof useKioskPlant>[0];
  setPlant: ReturnType<typeof useKioskPlant>[1];
}) {
  const list = useSelfInspectionList(plant, tabletInspectionPath);
  const [keys, showKeys] = useState(false);
  const [camera, setCamera] = useState(false);
  const query = list.productNo.toUpperCase();
  const { filteredWipSessions, searchTableRows, rows, hasSearchInput, acceptPartScan, clearWorkInstructions } = list;
  const shown = useMemo(() => {
    const sessions = filteredWipSessions.map(sessionTarget);
    if (!hasSearchInput) return sessions.filter(row => matches(row, query));
    const extra = new Set(searchTableRows.filter(row => row.kind === 'session').map(row => row.id));
    return [...rows, ...sessions.filter(row => extra.has(row.id))];
  }, [filteredWipSessions, hasSearchInput, query, rows, searchTableRows]);
  const part = shown[0]?.fhincd;
  const uniquePart = part && shown.every(row => row.fhincd === part) &&
    !(hasSearchInput && (list.hasMore || list.page > 1)) ? part : '';
  useEffect(() => {
    if (uniquePart) acceptPartScan(uniquePart, { autoFallback: false });
    else clearWorkInstructions();
  }, [acceptPartScan, clearWorkInstructions, uniquePart]);

  const edit = (value: string) => list.handleProductFilterChange(value);

  return <section className="tsi tsi-list" inert={list.isIssuingPaper}>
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
          onChange={event => list.handleResourceFilterChange(event.target.value)} />
        <button className="tsi-btn !bg-transparent" onClick={list.handleClear}>クリア</button>
        {uniquePart && <WorkInstructionTargetChips targets={list.instructionTargets} counts={list.instructionTargetCounts}
          similarMatch={list.instructionSimilarMatch} onSelect={list.openInstructionTarget} />}
      </div>
      <button className="tsi-btn ml-auto" onClick={() => list.navigate(tabletInspectionPath(KIOSK_SELF_INSPECTION_RECORD_APPROVALS_PATH))}>
        記録確認・承認
      </button>
    </header>
    {keys && <div className="tsi-keys">
      {letters.map(key => <button key={key} onClick={() => edit(query + key)}>{key}</button>)}
      <button className="!border-rose-400/40 !text-xs text-rose-400" onClick={() => edit(query.slice(0, -1))}>1字消す</button>
      <button className="!text-[13px]" onClick={() => showKeys(false)}>しまう</button>
    </div>}
    {list.scanStatus?.kind === 'error' && <p role="alert">{list.scanStatus.message}</p>}
    <div className="min-h-0 flex-1 overflow-auto p-2">
      <table className="w-full text-left text-[15px]">
        <thead><tr>{['製番', '製造order', '品名・状態', '機種名', '資源'].map(label => <th key={label}>{label}</th>)}</tr></thead>
        <tbody>{shown.map(row => {
          const wip = row.status === 'in_progress';
          return <tr key={row.id} onClick={() => list.openInspectionRow(row)}>
            <td>{row.fseiban}</td>
            <td><button>{row.productNo}</button></td>
            <td className="!whitespace-normal leading-tight">{row.fhincd}
              <small className="block text-[13px] text-slate-400">{row.fhinmei}{' '}
                <span className={wip ? 'bg-amber-900 text-amber-200' : 'bg-slate-800 text-slate-300'}>
                  {wip ? '仕掛中' : selfInspectionStatusLabel(row.status)}{'progress' in row && ` ${row.progress}`}
                </span>
              </small>
            </td>
            <td>{row.machineName}</td><td>{row.resourceCd}</td>
          </tr>;
        })}</tbody>
      </table>
      {hasSearchInput && (list.hasMore || list.page > 1) && <div className="mt-2 flex justify-center gap-2">
        <button className="tsi-btn" aria-label="前のページ" disabled={list.page <= 1} onClick={() => list.setPage(list.page - 1)}>‹</button>
        <button className="tsi-btn" aria-label="次のページ" disabled={!list.hasMore} onClick={() => list.setPage(list.page + 1)}>›</button>
      </div>}
    </div>
    {camera && <BarcodeScanModal open tablet showInstructions={false} formats={BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE}
      engine="auto-native" {...KIOSK_STANDARD_BARCODE_SCAN_SESSION} onAbort={() => setCamera(false)}
      onSuccess={text => {
        setCamera(false);
        showKeys(false);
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
