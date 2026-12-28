import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { issueSelfInspectionPaperReport, resolveSelfInspectionNfcTagUid } from '../../api/client';
import { getApiErrorMessage } from '../../api/errors';
import {
  useInvalidateSelfInspectionItem,
  useKioskProductionSchedule,
  useKioskProductionScheduleResources,
  useSelfInspectionNonconformities,
  useSelfInspectionSessions
} from '../../api/hooks';
import { useHermesPageContext } from '../../components/hermes/HermesPageContext';
import { useKeyboardWedgeScan } from '../../features/barcode-scan';
import { normalizeInspectionDrawingProcessGroup } from '../../features/part-measurement/inspection-drawing/inspectionDrawingCreateDraft';
import { kioskInspectionDrawingPaperReportPrintPath } from '../../features/part-measurement/inspection-drawing/kioskInspectionDrawingRoutes';
import { MANUFACTURING_ORDER_DIGIT_LENGTH, normalizeManufacturingOrderScanText } from '../../features/part-measurement/manufacturingOrderScan';
import { KIOSK_SELF_INSPECTION_LIST_PATH } from '../../features/part-measurement/selfInspectionRoutes';
import { buildProductFilterOptions, buildResourceFilterOptions, presentSelfInspectionCandidateRow, presentSelfInspectionSessionRow } from '../../features/part-measurement/selfInspectionTableModel';
import { type SelfInspectionWorkflowTarget } from '../../features/part-measurement/SelfInspectionWorkflowModal';
import { discardInspectorBorrowDrafts } from '../../features/part-measurement/useSelfInspectionEntryDrafts';
import { useSelfInspectionWorkInstructions } from '../../features/work-instructions/useSelfInspectionWorkInstructions';
import { useNfcStream } from '../../hooks/useNfcStream';

import type { ProductionScheduleRow } from '../../api/client';
import type { SelfInspectionTableRow } from '../../features/part-measurement/selfInspectionTableModel';
import type { SelfInspectionStatus } from '../../features/part-measurement/types';
import type { ProductionSchedulePlant } from '@raspi-system/shared-types';

export const CANDIDATE_PAGE_SIZE = 50;
const CANDIDATE_SEARCH_DEBOUNCE_MS = 400;
const WIP_REFETCH_INTERVAL_MS = 60_000;
/** 製番・品番テキストのみのときは API 走査を避けるための最小文字数（資源CD 併用時は不要） */
export const CANDIDATE_MIN_TEXT_SEARCH_LENGTH = 2;

type ScanStatus = {
  kind: 'waiting' | 'success' | 'error';
  message: string;
};

type EmployeeFilter = {
  employeeId: string;
  displayName: string;
};

type HidScanTarget = 'movement' | 'part' | null;

type SelfInspectionCandidateRow = SelfInspectionWorkflowTarget & {
  id: string;
  processGroup: 'cutting' | 'grinding';
  selfInspectionTemplateId: string;
  plannedQuantity: number | null;
  status: SelfInspectionStatus | null;
  updatedAt: string | null;
};

function mapEligibleRow(row: ProductionScheduleRow): SelfInspectionCandidateRow {
  const rowData = (row.rowData ?? {}) as Record<string, unknown>;
  const entryPath = row.selfInspectionEntryPath?.trim() ?? '';
  const templateId = row.selfInspectionTemplateId?.trim() ?? '';
  const plannedQuantity =
    typeof row.plannedQuantity === 'number' && Number.isFinite(row.plannedQuantity) && row.plannedQuantity >= 1
      ? Math.floor(row.plannedQuantity)
      : null;
  return {
    id: row.id,
    scheduleRowId: row.id,
    productNo: String(rowData.ProductNo ?? '').trim(),
    fseiban: String(rowData.FSEIBAN ?? '').trim(),
    resourceCd: String(rowData.FSIGENCD ?? '').trim(),
    fhincd: String(rowData.FHINCD ?? '').trim(),
    fhinmei: String(rowData.FHINMEI ?? '').trim(),
    fkojun: String(rowData.FKOJUN ?? '').trim() || null,
    machineName: typeof row.resolvedMachineName === 'string' ? row.resolvedMachineName.trim() : null,
    updatedAt: row.updatedAt ?? null,
    processGroup: normalizeInspectionDrawingProcessGroup(row.partMeasurementProcessGroup),
    plannedQuantity,
    selfInspectionTemplateCandidates: row.selfInspectionTemplateCandidates,
    selfInspectionTemplateId: templateId,
    selfInspectionEntryPath: entryPath.length > 0 ? entryPath : null,
    selfInspectionResourceCds: row.selfInspectionResourceCds ?? [],
    selfInspectionResourceCd: row.selfInspectionResourceCd ?? null,
    status: row.selfInspectionStatus ?? null
  };
}

function nfcResolveErrorMessage(kind: 'duplicate' | 'instrument' | 'instrument_unavailable' | 'unknown'): string {
  if (kind === 'instrument') return '氏名タグではありません。計測機器タグが読み取られました。';
  if (kind === 'instrument_unavailable') return '氏名タグではありません。使用不可の計測機器タグです。';
  if (kind === 'duplicate') return '同じUIDの登録が複数あるため氏名を特定できません。';
  return '未登録の氏名タグです。';
}

export function useSelfInspectionList(plant: ProductionSchedulePlant, entryPath?: (path: string) => string) {
  useEffect(discardInspectorBorrowDrafts, []);
  const navigate = useNavigate();
  const location = useLocation();
  const { setPageContext, clearPageContext } = useHermesPageContext();
  const [productNo, setProductNo] = useState('');
  const [resourceCd, setResourceCd] = useState('');
  const [debouncedProductNo, setDebouncedProductNo] = useState('');
  const [debouncedResourceCd, setDebouncedResourceCd] = useState('');
  const [scannedProductNo, setScannedProductNo] = useState('');
  const [hidScanTarget, setHidScanTarget] = useState<HidScanTarget>(null);
  const [nameScanArmed, setNameScanArmed] = useState(false);
  const [employeeFilter, setEmployeeFilter] = useState<EmployeeFilter | null>(null);
  const [scanStatus, setScanStatus] = useState<ScanStatus | null>(null);
  const [inspectionWorkflowTarget, setInspectionWorkflowTarget] = useState<SelfInspectionWorkflowTarget | null>(null);
  const paperIssueInFlight = useRef(false);
  const [isIssuingPaper, setIsIssuingPaper] = useState(false);
  useEffect(() => () => { paperIssueInFlight.current = false; }, []);
  const [invalidationRow, setInvalidationRow] = useState<SelfInspectionTableRow | null>(null);
  const [invalidationError, setInvalidationError] = useState<string | null>(null);
  const [hiddenInvalidatedIds, setHiddenInvalidatedIds] = useState<Set<string>>(() => new Set());
  const [page, setPage] = useState(1);
  const scanFocusRef = useRef<HTMLDivElement | null>(null);
  const autoOpenedScanKeyRef = useRef<string | null>(null);
  const lastNameNfcEventKeyRef = useRef<string | null>(null);
  const nameNfcRequestGenerationRef = useRef(0);
  const nfcEvent = useNfcStream(nameScanArmed);
  const {
    partNumber: instructionPartNumber,
    selectedTarget: instructionTarget,
    targets: instructionTargets,
    targetCounts: instructionTargetCounts,
    selectedManualSequence: instructionManualSequence,
    hasWorkInstruction: instructionHasWorkInstruction,
    manualErrorMessage: instructionManualErrorMessage,
    groupsQuery: instructionGroupsQuery,
    groupQuery: instructionGroupQuery,
    beginPartScan,
    acceptPartScan,
    openTarget: openInstructionTarget,
    closeViewer: closeInstructionViewer,
    clear: clearWorkInstructions,
    candidateDialog: instructionCandidateDialog,
    autoFallbackPending: instructionAutoFallbackPending,
    similarMatch: instructionSimilarMatch,
    learningErrorMessage: instructionLearningErrorMessage,
    canShortenPartNumber,
    canRestorePartNumber,
    shortenPartNumber,
    restorePartNumber,
    selectCandidate: selectInstructionCandidate,
    changeCandidatePage: changeInstructionCandidatePage,
    closeCandidateDialog: closeInstructionCandidateDialog,
    candidatePageSize: instructionCandidatePageSize
  } = useSelfInspectionWorkInstructions();
  useEffect(() => {
    const value = instructionPartNumber.trim();
    if (value) {
      setPageContext({ path: location.pathname, entity: { kind: 'partNumber', value } });
    } else {
      clearPageContext();
    }
    return clearPageContext;
  }, [instructionPartNumber, location.pathname, setPageContext, clearPageContext]);

  const restoredWorkInstructionSearchRef = useRef<string | null>(null);
  const movementScanArmed = hidScanTarget === 'movement';
  const partScanArmed = hidScanTarget === 'part';
  const invalidateItemMutation = useInvalidateSelfInspectionItem();
  const resourcesQuery = useKioskProductionScheduleResources({ plant });
  const nonconformitiesQuery = useSelfInspectionNonconformities(instructionPartNumber, {
    enabled: instructionTarget !== null
  });
  const resourceNameMap = useMemo(
    () => resourcesQuery.data?.resourceNameMap ?? {},
    [resourcesQuery.data?.resourceNameMap]
  );

  // The editor returns to this page with the source query so the viewer can
  // be reopened after a save/discard/back navigation. Keep this integration
  // here; the editor itself does not mutate the large self-inspection page.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const restoredPartNumber = params.get('partNumber')?.trim() ?? '';
    const restoredTarget = params.get('shootingTarget')?.trim() ?? '';
    const restoreKey = `${restoredPartNumber}\0${restoredTarget}`;
    if (!restoredPartNumber || !restoredTarget || restoredWorkInstructionSearchRef.current === restoreKey) return;
    restoredWorkInstructionSearchRef.current = restoreKey;
    const result = acceptPartScan(restoredPartNumber, { autoFallback: false });
    if (result.ok) openInstructionTarget(restoredTarget.normalize('NFKC').trim().toUpperCase());
  }, [acceptPartScan, location.search, openInstructionTarget]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedProductNo(productNo.trim());
      setDebouncedResourceCd(resourceCd.trim());
    }, CANDIDATE_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [productNo, resourceCd]);

  const trimmedSearch = debouncedProductNo;
  const trimmedResourceCd = debouncedResourceCd;
  const exactScannedProductNo = scannedProductNo.trim();
  const immediateSearch = productNo.trim();
  const immediateResourceCd = resourceCd.trim();
  const hasSearchInput = immediateSearch.length > 0 || immediateResourceCd.length > 0;
  const hasResourceFilter = trimmedResourceCd.length > 0;
  const hasScannedProductFilter = exactScannedProductNo.length > 0;
  const hasTextFilter =
    trimmedSearch.length >= CANDIDATE_MIN_TEXT_SEARCH_LENGTH ||
    (trimmedSearch.length > 0 && hasResourceFilter);
  const hasListFilters = hasScannedProductFilter || hasTextFilter || hasResourceFilter;
  const isTextSearchTooShort =
    !hasScannedProductFilter &&
    immediateSearch.length > 0 &&
    immediateSearch.length < CANDIDATE_MIN_TEXT_SEARCH_LENGTH &&
    immediateResourceCd.length === 0;

  const resourceWipSearch = hasResourceFilter && hasSearchInput;
  const wipResourceCd = resourceWipSearch ? trimmedResourceCd : undefined;
  // タブレットは検索結果の行にも測定の進みを出すので、検索中も更新を続ける
  const wipSessionOptions = { enabled: Boolean(entryPath) || !hasSearchInput || resourceWipSearch, refetchIntervalMs: WIP_REFETCH_INTERVAL_MS };
  const wipSessionsQuery = useSelfInspectionSessions({ plant, status: 'in_progress', resourceCd: wipResourceCd }, wipSessionOptions);
  const reviewPendingSessionsQuery = useSelfInspectionSessions({ plant, status: 'review_pending', resourceCd: wipResourceCd }, wipSessionOptions);

  const scheduleQuery = useKioskProductionSchedule(
    {
      q: hasScannedProductFilter ? undefined : trimmedSearch || undefined,
      productNos: hasScannedProductFilter ? exactScannedProductNo : undefined,
      resourceCds: trimmedResourceCd || undefined,
      page,
      pageSize: CANDIDATE_PAGE_SIZE,
      allowResourceOnly: true,
      plant,
      selfInspectionEligibleOnly: true
    },
    {
      enabled: hasListFilters,
      refetchIntervalMs: hasListFilters ? 60_000 : false
    }
  );

  const candidateSearchPending = immediateSearch !== trimmedSearch ||
    immediateResourceCd !== trimmedResourceCd || scheduleQuery.isPlaceholderData || scheduleQuery.isLoading;
  const rows = useMemo(
    () =>
      (candidateSearchPending ? [] : scheduleQuery.data?.rows ?? [])
        .map(mapEligibleRow)
        .filter((row) => !hiddenInvalidatedIds.has(row.id))
        .filter((row) => Boolean(row.selfInspectionEntryPath?.trim()) || Boolean(row.selfInspectionTemplateId?.trim())),
    [candidateSearchPending, hiddenInvalidatedIds, scheduleQuery.data?.rows]
  );

  const wipListLimit = Math.min(
    wipSessionsQuery.data?.listLimit ?? 200,
    reviewPendingSessionsQuery.data?.listLimit ?? 200
  );
  const mergedWipSessions = useMemo(
    () =>
      [...(reviewPendingSessionsQuery.isPlaceholderData ? [] : reviewPendingSessionsQuery.data?.sessions ?? []), ...(wipSessionsQuery.isPlaceholderData ? [] : wipSessionsQuery.data?.sessions ?? [])]
        .filter((session, index, sessions) => sessions.findIndex((row) => row.id === session.id) === index)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [reviewPendingSessionsQuery.data?.sessions, reviewPendingSessionsQuery.isPlaceholderData, wipSessionsQuery.data?.sessions, wipSessionsQuery.isPlaceholderData]
  );
  const filteredWipSessions = useMemo(
    () => mergedWipSessions.filter((session) =>
      !hiddenInvalidatedIds.has(session.id) &&
      (!employeeFilter || session.participantEmployees?.some(
        (participant) => participant.employeeId === employeeFilter.employeeId
      ))
    ).slice(0, wipListLimit),
    [employeeFilter, hiddenInvalidatedIds, mergedWipSessions, wipListLimit]
  );
  const displayedFilterSources = hasSearchInput ? rows : filteredWipSessions;
  const productOptions = useMemo(
    () => buildProductFilterOptions(displayedFilterSources),
    [displayedFilterSources]
  );
  const resourceOptions = useMemo(
    () => buildResourceFilterOptions([...displayedFilterSources, ...(resourcesQuery.data?.resourceItems ?? [])]),
    [displayedFilterSources, resourcesQuery.data?.resourceItems]
  );
  const wipTableRows = useMemo(
    () => filteredWipSessions.map((session) => presentSelfInspectionSessionRow(session, resourceNameMap)),
    [filteredWipSessions, resourceNameMap]
  );
  const wipListPending = Boolean(
    wipSessionsQuery.isLoading || wipSessionsQuery.isPlaceholderData ||
    reviewPendingSessionsQuery.isLoading || reviewPendingSessionsQuery.isPlaceholderData
  );
  const wipListFailed = !wipListPending && [wipSessionsQuery, reviewPendingSessionsQuery].some((query) => query.isError && !query.data);
  const resourceWipPending = resourceWipSearch && page === 1 && wipListPending;
  const resourceWipRows = resourceWipSearch && page === 1 && !candidateSearchPending && !resourceWipPending
    ? filteredWipSessions.filter((row) =>
      row.resourceCd.toUpperCase() === trimmedResourceCd.toUpperCase() &&
      (hasScannedProductFilter ? row.productNo === exactScannedProductNo :
        [row.productNo, row.fseiban, row.fhincd, row.fhinmei].some((value) =>
          (value ?? '').toUpperCase().includes(trimmedSearch.toUpperCase()))) &&
      !rows.some((candidate) => candidate.id === row.scheduleRowId ||
        (candidate.productNo === row.productNo && candidate.fseiban === row.fseiban &&
          candidate.fhincd === row.fhincd && candidate.selfInspectionTemplateId === row.templateId &&
          candidate.processGroup === row.processGroup &&
          (candidate.selfInspectionResourceCd || candidate.resourceCd) === row.resourceCd))
    ).map((row) => presentSelfInspectionSessionRow(row, resourceNameMap)) : [];
  const searchTableRows = rows.map((row) => presentSelfInspectionCandidateRow(row, resourceNameMap)).concat(resourceWipRows);
  // 資源CDの検索は仕掛中も合わせて出すので、仕掛中の取得だけ失敗して行が0件のときも検索失敗とする
  const candidateSearchFailed = !candidateSearchPending && ((scheduleQuery.isError && !scheduleQuery.data) ||
    (resourceWipSearch && wipListFailed && searchTableRows.length === 0));
  const wipListTruncated =
    wipSessionsQuery.data?.truncated === true ||
    reviewPendingSessionsQuery.data?.truncated === true ||
    mergedWipSessions.length > wipListLimit;
  const hasMore = !candidateSearchPending && scheduleQuery.data?.hasMore === true;

  const clearEmployeeFilter = useCallback(() => {
    nameNfcRequestGenerationRef.current += 1;
    setEmployeeFilter(null);
    setNameScanArmed(false);
    lastNameNfcEventKeyRef.current = null;
  }, []);

  const handleProductFilterChange = useCallback(
    (value: string) => {
      clearEmployeeFilter();
      setProductNo(value);
      setScannedProductNo('');
      setHidScanTarget(null);
      setScanStatus(null);
      autoOpenedScanKeyRef.current = null;
      setPage(1);
    },
    [clearEmployeeFilter]
  );

  const handleResourceFilterChange = useCallback(
    (value: string) => {
      clearEmployeeFilter();
      setResourceCd(value);
      setHidScanTarget(null);
      setScanStatus(null);
      autoOpenedScanKeyRef.current = null;
      setPage(1);
    },
    [clearEmployeeFilter]
  );

  const focusScanReceiver = useCallback(() => {
    window.setTimeout(() => scanFocusRef.current?.focus(), 0);
  }, []);

  const handleStartMovementScan = useCallback(() => {
    clearEmployeeFilter();
    setHidScanTarget('movement');
    setScanStatus({
      kind: 'waiting',
      message: '移動票の製造order番号を読み取ってください。'
    });
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement) activeElement.blur();
    focusScanReceiver();
  }, [clearEmployeeFilter, focusScanReceiver]);

  const handleMovementScan = useCallback((rawText: string) => {
    const normalized = normalizeManufacturingOrderScanText(rawText);
    setHidScanTarget(null);
    autoOpenedScanKeyRef.current = null;

    if (!normalized) {
      const raw = rawText.trim();
      setScanStatus({
        kind: 'error',
        message: raw
          ? `製造order番号は数字${MANUFACTURING_ORDER_DIGIT_LENGTH}桁です（読取値: ${raw}）。移動票を読み取り直してください。`
          : 'スキャン値が空です。移動票を読み取り直してください。'
      });
      return;
    }
    setProductNo(normalized);
    setDebouncedProductNo(normalized);
    setScannedProductNo(normalized);
    setScanStatus({ kind: 'success', message: `移動票: ${normalized}` });
    setPage(1);
  }, []);

  const handleStartPartScan = useCallback(() => {
    nameNfcRequestGenerationRef.current += 1;
    setNameScanArmed(false);
    lastNameNfcEventKeyRef.current = null;
    setHidScanTarget('part');
    beginPartScan();
    setScanStatus({
      kind: 'waiting',
      message: '移動票の部品番号（FHINCD）を読み取ってください。'
    });
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement) activeElement.blur();
    focusScanReceiver();
  }, [beginPartScan, focusScanReceiver]);

  const handlePartScan = useCallback(
    (rawText: string) => {
      setHidScanTarget(null);
      const result = acceptPartScan(rawText);
      if (!result.ok) {
        setScanStatus({ kind: 'error', message: 'スキャン値が空です。部品番号を読み取り直してください。' });
        return;
      }
      setScanStatus({ kind: 'success', message: `部品番号: ${result.partNumber}` });
    },
    [acceptPartScan]
  );

  const handleHidScan = useCallback(
    (rawText: string) => {
      if (hidScanTarget === 'movement') handleMovementScan(rawText);
      if (hidScanTarget === 'part') handlePartScan(rawText);
    },
    [handleMovementScan, handlePartScan, hidScanTarget]
  );

  useKeyboardWedgeScan({
    active: hidScanTarget !== null && instructionTarget === null && !isIssuingPaper,
    onScan: handleHidScan,
    minChars: 4
  });

  const handleStartNameScan = useCallback(() => {
    nameNfcRequestGenerationRef.current += 1;
    setHidScanTarget(null);
    setProductNo('');
    setResourceCd('');
    setDebouncedProductNo('');
    setDebouncedResourceCd('');
    setScannedProductNo('');
    setEmployeeFilter(null);
    autoOpenedScanKeyRef.current = null;
    lastNameNfcEventKeyRef.current = null;
    setPage(1);
    setNameScanArmed(true);
    setScanStatus({ kind: 'waiting', message: '氏名NFCタグを読み取ってください。' });
  }, []);

  useEffect(() => {
    if (instructionLearningErrorMessage) {
      setScanStatus({ kind: 'error', message: instructionLearningErrorMessage });
      return;
    }
    if (
      !instructionPartNumber ||
      hidScanTarget !== null ||
      nameScanArmed ||
      instructionGroupsQuery.isFetching ||
      instructionAutoFallbackPending
    ) {
      return;
    }
    if (instructionGroupsQuery.isError || (instructionManualErrorMessage && instructionTargets.length === 0)) {
      setScanStatus({ kind: 'error', message: '作業要領書の検索に失敗しました。' });
      return;
    }
    if (!instructionGroupsQuery.isSuccess) return;
    setScanStatus(
      instructionTargets.length > 0
        ? { kind: 'success', message: `部品番号: ${instructionPartNumber}` }
        : {
            kind: 'error',
            message: `部品番号「${instructionPartNumber}」の作業要領書がありません。`
          }
    );
  }, [
    hidScanTarget,
    nameScanArmed,
    instructionGroupsQuery.isError,
    instructionGroupsQuery.isFetching,
    instructionGroupsQuery.isSuccess,
    instructionAutoFallbackPending,
    instructionLearningErrorMessage,
    instructionManualErrorMessage,
    instructionPartNumber,
    instructionTargets.length
  ]);

  useEffect(() => {
    if (!nameScanArmed || !nfcEvent?.uid) return;
    const eventKey = nfcEvent.eventKey ?? `${nfcEvent.eventId ?? ''}:${nfcEvent.uid}:${nfcEvent.timestamp}`;
    if (lastNameNfcEventKeyRef.current === eventKey) return;
    lastNameNfcEventKeyRef.current = eventKey;
    setNameScanArmed(false);
    const requestGeneration = ++nameNfcRequestGenerationRef.current;

    void resolveSelfInspectionNfcTagUid(nfcEvent.uid)
      .then((result) => {
        if (requestGeneration !== nameNfcRequestGenerationRef.current) return;
        if (result.kind === 'employee') {
          setEmployeeFilter({ employeeId: result.employee.id, displayName: result.employee.displayName });
          setScanStatus({ kind: 'success', message: `氏名: ${result.employee.displayName}` });
          return;
        }
        setScanStatus({ kind: 'error', message: nfcResolveErrorMessage(result.kind) });
      })
      .catch(() => {
        if (requestGeneration !== nameNfcRequestGenerationRef.current) return;
        setScanStatus({ kind: 'error', message: '氏名タグの照合に失敗しました。' });
      });
  }, [nameScanArmed, nfcEvent]);

  const openInspectionRow = useCallback((row: SelfInspectionWorkflowTarget & { status: SelfInspectionStatus | null }) => {
    if (!entryPath || !row.status || row.status === 'not_started') setInspectionWorkflowTarget(row);
    else if (row.selfInspectionEntryPath) navigate(entryPath(row.selfInspectionEntryPath));
  }, [entryPath, navigate]);

  useEffect(() => {
    if (!hasScannedProductFilter || (!trimmedResourceCd && !entryPath) || scheduleQuery.isFetching || resourceWipPending || paperIssueInFlight.current) return;
    if (rows.length !== 1 || resourceWipRows.length > 0 || (entryPath && (hasMore || page !== 1 || scheduleQuery.isError))) return;
    const row = rows[0];
    const autoOpenKey = `${exactScannedProductNo}\0${trimmedResourceCd}\0${row.id}`;
    if (autoOpenedScanKeyRef.current === autoOpenKey) return;
    autoOpenedScanKeyRef.current = autoOpenKey;
    openInspectionRow(row);
  }, [openInspectionRow, entryPath, hasMore, page, scheduleQuery.isError, exactScannedProductNo, hasScannedProductFilter, resourceWipPending, resourceWipRows.length, rows, scheduleQuery.isFetching, trimmedResourceCd]);

  const handleOpenInspectionDigitalInput = useCallback(
    (target: SelfInspectionWorkflowTarget, selectedResourceCd: string) => {
      const path = target.selfInspectionEntryPath?.trim();
      if (!path) return;
      setInspectionWorkflowTarget(null);
      if (path.includes('/self-inspection/start?')) {
        const url = new URL(path, window.location.origin);
        url.searchParams.set('resourceCd', selectedResourceCd);
        if (target.selfInspectionTemplateId) url.searchParams.set('templateId', target.selfInspectionTemplateId);
        navigate((entryPath ?? String)(`${url.pathname}${url.search}`));
      } else {
        navigate((entryPath ?? String)(path));
      }
    },
    [entryPath, navigate]
  );

  const inspectionPaperPrintReturnTo = useMemo(
    () => `${location.pathname}${location.search}${location.hash}`,
    [location.hash, location.pathname, location.search]
  );

  const handleOpenInspectionPaperPrint = useCallback(
    async (target: SelfInspectionWorkflowTarget, selectedResourceCd: string) => {
      const templateId = target.selfInspectionTemplateId?.trim();
      if (!templateId || paperIssueInFlight.current) return;
      paperIssueInFlight.current = true;
      setIsIssuingPaper(true);
      try {
        const paper = await issueSelfInspectionPaperReport({
          templateId,
          productNo: target.productNo,
          scheduleRowId: target.scheduleRowId,
          fseiban: target.fseiban,
          fhincd: target.fhincd,
          fhinmei: target.fhinmei,
          resourceCd: selectedResourceCd,
          machineName: target.machineName
        });
        if (!paperIssueInFlight.current) return;
        setInspectionWorkflowTarget(null);
        navigate(entryPath ? entryPath(`${KIOSK_SELF_INSPECTION_LIST_PATH}/paper-reports/${paper.report.id}/print`)
          : kioskInspectionDrawingPaperReportPrintPath(paper.report.id, { returnTo: inspectionPaperPrintReturnTo }));
      } catch (error) {
        if (paperIssueInFlight.current) window.alert(getApiErrorMessage(error, '紙帳票の発行に失敗しました。', { responseOnly: true }));
      } finally {
        if (paperIssueInFlight.current) {
          paperIssueInFlight.current = false;
          setIsIssuingPaper(false);
        }
      }
    },
    [entryPath, inspectionPaperPrintReturnTo, navigate]
  );

  const handleClear = useCallback(() => {
    setProductNo('');
    setResourceCd('');
    setDebouncedProductNo('');
    setDebouncedResourceCd('');
    setScannedProductNo('');
    setHidScanTarget(null);
    setNameScanArmed(false);
    setEmployeeFilter(null);
    setScanStatus(null);
    autoOpenedScanKeyRef.current = null;
    lastNameNfcEventKeyRef.current = null;
    nameNfcRequestGenerationRef.current += 1;
    clearWorkInstructions();
    setPage(1);
  }, [clearWorkInstructions]);

  const handleOpenInvalidation = useCallback((row: SelfInspectionTableRow) => {
    setInspectionWorkflowTarget(null);
    setInvalidationError(null);
    setInvalidationRow(row);
  }, []);

  const handleConfirmInvalidation = useCallback(
    async (input: {
      row: SelfInspectionTableRow;
      accessPassword: string;
      reason: string;
      requestId: string;
    }) => {
      setInvalidationError(null);
      try {
        const invalidation = await invalidateItemMutation.mutateAsync({
          target: input.row.invalidationTarget,
          accessPassword: input.accessPassword,
          reason: input.reason,
          requestId: input.requestId
        });
        setHiddenInvalidatedIds((current) => {
          const next = new Set(current);
          next.add(input.row.id);
          next.add(invalidation.scheduleRowId);
          if (invalidation.sessionId) next.add(invalidation.sessionId);
          return next;
        });
        setInvalidationRow(null);
        setScanStatus({
          kind: 'success',
          message: `自主検査アイテムを削除しました: ${invalidation.productNoSnapshot}`
        });
      } catch (error) {
        setInvalidationError(getApiErrorMessage(error, '自主検査アイテムの削除に失敗しました。', { responseOnly: true }));
      }
    },
    [invalidateItemMutation]
  );

  return {
    handleMovementScan, filteredWipSessions, resourceNameMap, acceptPartScan, clearWorkInstructions,
    isIssuingPaper, movementScanArmed, setHidScanTarget, setScanStatus, handleStartMovementScan,
    nameScanArmed, setNameScanArmed, handleStartNameScan, navigate, productNo, productOptions,
    handleProductFilterChange, resourceCd, resourceOptions, handleResourceFilterChange, handleClear,
    scanFocusRef, scanStatus, instructionTargets, instructionTargetCounts,
    instructionSimilarMatch, openInstructionTarget, instructionManualErrorMessage,
    canShortenPartNumber, shortenPartNumber, canRestorePartNumber, restorePartNumber, partScanArmed,
    handleStartPartScan, hasSearchInput, isTextSearchTooShort, candidateSearchPending, candidateSearchFailed,
    resourceWipPending, hasListFilters, rows, page, hasMore, searchTableRows,
    handleOpenInvalidation, openInspectionRow, setInspectionWorkflowTarget, hasScannedProductFilter,
    exactScannedProductNo, scheduleQuery, setPage, wipListTruncated, wipListLimit, wipListPending, wipListFailed,
    employeeFilter, wipTableRows, instructionTarget,
    instructionPartNumber, instructionGroupQuery, instructionManualSequence,
    instructionHasWorkInstruction, nonconformitiesQuery, closeInstructionViewer,
    instructionCandidateDialog, instructionCandidatePageSize, selectInstructionCandidate,
    changeInstructionCandidatePage, closeInstructionCandidateDialog, inspectionWorkflowTarget,
    paperIssueInFlight, handleOpenInspectionDigitalInput, handleOpenInspectionPaperPrint,
    invalidationRow, invalidateItemMutation, invalidationError, setInvalidationRow,
    setInvalidationError, handleConfirmInvalidation,
  };
}
