import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

import { getResolvedClientKey } from '../../api/client';
import {
  useApproveSelfInspectionRecordApproval,
  useResolveSelfInspectionRecordApprovalApprover,
  useKioskConfig,
  useSelfInspectionInvalidation,
  useSelfInspectionInvalidations,
  useSelfInspectionRecordApprovalSession,
  useSelfInspectionRecordApprovals,
  useSelfInspectionRegistrationPolicy,
  useUpdateSelfInspectionRegistrationPolicy
} from '../../api/hooks';
import { KioskPlantToggleButton } from '../../features/kiosk/plant/KioskPlantToggleButton';
import { useKioskPlant } from '../../features/kiosk/plant/useKioskPlant';
import { SelfInspectionRecordApprovalDetail } from '../../features/part-measurement/selfInspectionRecordApproval/SelfInspectionRecordApprovalDetail';
import { SelfInspectionRecordApprovalList } from '../../features/part-measurement/selfInspectionRecordApproval/SelfInspectionRecordApprovalList';
import { SelfInspectionRecordApprovalToolbar } from '../../features/part-measurement/selfInspectionRecordApproval/SelfInspectionRecordApprovalToolbar';
import {
  buildSelfInspectionRecordApprovalListParams,
  readApiErrorMessage,
  type SelfInspectionRecordApprovalFilter
} from '../../features/part-measurement/selfInspectionRecordApproval/selfInspectionRecordApprovalViewModel';
import { SelfInspectionRegistrationPolicyDialog } from '../../features/part-measurement/selfInspectionRecordApproval/SelfInspectionRegistrationPolicyDialog';
import { KIOSK_SELF_INSPECTION_RECORD_APPROVALS_PATH } from '../../features/part-measurement/selfInspectionRoutes';
import { tabletInspectionPath, useSelfInspectionPath } from '../../features/part-measurement/selfInspectionTabletRoutes';
import { useNfcStream } from '../../hooks/useNfcStream';

import { WorkerPicker } from './self-inspection-tablet/WorkerPicker';

import type {
  SelfInspectionItemInvalidationDto,
  SelfInspectionRecordApprovalSessionListItemDto
} from '../../features/part-measurement/types';

const EMPTY_SESSIONS: SelfInspectionRecordApprovalSessionListItemDto[] = [];
const EMPTY_INVALIDATIONS: SelfInspectionItemInvalidationDto[] = [];

/**
 * The page owns data fetching and workflow state. All visual surfaces below
 * are prop-only components so they can be exercised without API hooks.
 */
export function KioskSelfInspectionRecordApprovalPage() {
  const location = useLocation();
  const pathFor = useSelfInspectionPath();
  const nameEnabled = useKioskConfig({ select: config => config.selfInspectionNameAuthEnabled === true }).data;
  const byName = pathFor === tabletInspectionPath || nameEnabled === true;
  const clientKey = getResolvedClientKey();
  const [filter, setFilter] = useState<SelfInspectionRecordApprovalFilter>('active');
  const [productNo, setProductNo] = useState('');
  const [resourceCd, setResourceCd] = useState('');
  const [plant, changePlant] = useKioskPlant();
  // URL で開いた記録は、工場を切り替えるまでだけ一覧外でも選んだままにする。
  const [urlSessionActive, setUrlSessionActive] = useState(true);
  const requestedSessionId = useMemo(
    () => (urlSessionActive ? new URLSearchParams(location.search).get('sessionId') : null),
    [location.search, urlSessionActive]
  );
  const [selectedId, setSelectedId] = useState<string | null>(() => requestedSessionId);

  const [approver, setApprover] = useState<{
    employeeCode: string;
    displayName: string;
    nfcTagUid: string;
  } | { id: string; displayName: string } | null>(null);
  const [approvalOperationActive, setApprovalOperationActive] = useState(false);
  const [nfcReading, setNfcReading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const lastProcessedNfcKeyRef = useRef<string | null>(null);
  const approvalOperationVersionRef = useRef(0);

  const [policyDialogOpen, setPolicyDialogOpen] = useState(false);
  const [policyPassword, setPolicyPassword] = useState('');
  const [policyDialogMessage, setPolicyDialogMessage] = useState<string | null>(null);
  const [policyMessage, setPolicyMessage] = useState<string | null>(null);

  // These are deliberately enabled on first render. The kiosk client-key is
  // supplied by the API client/interceptor; no shared-password gate is needed
  // to read the list, detail, invalidation history, or policy.
  const queryOptions = { enabled: true, clientKey };
  const registrationPolicyQuery = useSelfInspectionRegistrationPolicy(queryOptions);
  const updateRegistrationPolicyMutation = useUpdateSelfInspectionRegistrationPolicy();
  const requireMeasuringInstrumentTag =
    registrationPolicyQuery.data?.requireMeasuringInstrumentTag ?? false;

  const listParams = { ...buildSelfInspectionRecordApprovalListParams(filter, productNo, resourceCd), plant };
  // The API hook accepts the domain's parameter model. Keeping this value as a
  // variable also lets the completed_records scope flow through older clients
  // during a rolling web/API deployment.
  const listQuery = useSelfInspectionRecordApprovals(listParams, queryOptions);
  const sessions = listQuery.data?.sessions ?? EMPTY_SESSIONS;

  // Invalidations remain warm even while the user is viewing ordinary records.
  const invalidationListQuery = useSelfInspectionInvalidations(
    {
      plant,
      productNo: productNo.trim() || undefined,
      resourceCd: resourceCd.trim() || undefined
    },
    queryOptions
  );
  const invalidations = invalidationListQuery.data?.invalidations ?? EMPTY_INVALIDATIONS;

  const detailQuery = useSelfInspectionRecordApprovalSession(selectedId, {
    ...queryOptions,
    enabled: filter !== 'invalidated' && Boolean(selectedId)
  });
  const invalidationDetailQuery = useSelfInspectionInvalidation(selectedId, {
    ...queryOptions,
    enabled: filter === 'invalidated' && Boolean(selectedId)
  });
  const selectedSession = detailQuery.data ?? null;
  const selectedInvalidation = invalidationDetailQuery.data ?? null;

  const resolveApproverMutation = useResolveSelfInspectionRecordApprovalApprover();
  const approveMutation = useApproveSelfInspectionRecordApproval();

  const clearApprovalOperation = useCallback((clearMessage = true) => {
    approvalOperationVersionRef.current += 1;
    setApprovalOperationActive(false);
    setNfcReading(false);
    setApprover(null);
    lastProcessedNfcKeyRef.current = null;
    if (clearMessage) setStatusMessage(null);
  }, []);

  const handleFilterChange = useCallback(
    (nextFilter: SelfInspectionRecordApprovalFilter) => {
      if (nextFilter === filter) return;
      setFilter(nextFilter);
      setSelectedId(null);
      clearApprovalOperation();
      setPolicyMessage(null);
      setPolicyDialogOpen(false);
      setPolicyPassword('');
      setPolicyDialogMessage(null);
    },
    [clearApprovalOperation, filter]
  );

  const handleSelect = useCallback(
    (id: string | null, clearMessage = true) => {
      if (id === selectedId) return;
      setSelectedId(id);
      clearApprovalOperation(clearMessage);
    },
    [clearApprovalOperation, selectedId]
  );

  const handleOpenPolicyDialog = useCallback(() => {
    setPolicyPassword('');
    setPolicyDialogMessage(null);
    setPolicyDialogOpen(true);
  }, []);

  const handleCancelPolicyDialog = useCallback(() => {
    if (updateRegistrationPolicyMutation.isPending) return;
    setPolicyDialogOpen(false);
    setPolicyPassword('');
    setPolicyDialogMessage(null);
  }, [updateRegistrationPolicyMutation.isPending]);

  const handleSubmitPolicyDialog = useCallback(async () => {
    const accessPassword = policyPassword;
    if (accessPassword.trim().length === 0) {
      setPolicyDialogMessage('操作時パスワードを入力してください。');
      return;
    }

    const next = !requireMeasuringInstrumentTag;
    // Clear the input before awaiting the network response. The value is
    // passed only in this request and is never persisted or retained in UI.
    setPolicyPassword('');
    setPolicyDialogMessage(null);
    try {
      // `accessPassword` is added to the API hook/domain contract by the API
      // workstream. The variable form remains assignable to older clients.
      await updateRegistrationPolicyMutation.mutateAsync({
        requireMeasuringInstrumentTag: next,
        accessPassword
      });
      setPolicyDialogOpen(false);
      setPolicyMessage(`計測機器の使用前点検必須を${next ? 'ON' : 'OFF'}にしました。`);
    } catch (error: unknown) {
      setPolicyDialogMessage(
        readApiErrorMessage(error, '計測機器の使用前点検必須の切替に失敗しました。')
      );
    }
  }, [policyPassword, requireMeasuringInstrumentTag, updateRegistrationPolicyMutation]);

  const isInspectorFinalJudgement =
    selectedSession?.decisionWorkflow === 'INSPECTOR_FINAL_JUDGEMENT';
  const canStartApproval =
    !isInspectorFinalJudgement && selectedSession?.recordApprovalState === 'approvable';
  const canApprove = canStartApproval && approvalOperationActive && approver != null && !nfcReading;

  const approveDisabledReason = useMemo(() => {
    if (!selectedSession) return '承認する検査記録を選択してください。';
    if (selectedSession.recordApprovalState === 'inspector_measurement_pending') {
      return '検査員再測定がそろうと承認できます。';
    }
    if (selectedSession.recordApprovalState !== 'approvable') {
      return '入力と使用前点検がそろうと承認できます。';
    }
    if (byName) return null;
    if (!approvalOperationActive) return '「承認を開始」を押して社員タグを読み取ります。';
    if (!approver) return '承認者の社員NFCタグをタッチしてください。';
    return null;
  }, [approvalOperationActive, approver, byName, selectedSession]);

  const handleStartApproval = useCallback(() => {
    if (!canStartApproval) return;
    clearApprovalOperation(false);
    setApprovalOperationActive(true);
    setStatusMessage(byName ? null : '承認者の社員NFCタグをタッチしてください。');
  }, [byName, canStartApproval, clearApprovalOperation]);

  const handleCancelApproval = useCallback(() => {
    clearApprovalOperation();
  }, [clearApprovalOperation]);

  const handleApprove = useCallback(async () => {
    if (!selectedSession || !approver || !canApprove) return;
    setStatusMessage(null);
    try {
      await approveMutation.mutateAsync({
        sessionId: selectedSession.id,
        ...('nfcTagUid' in approver ? { approverEmployeeTagUid: approver.nfcTagUid } : { employeeId: approver.id }),
        comment: null
      });
      clearApprovalOperation(false);
      setStatusMessage('検査記録を承認し、自主検査を完了しました。');
    } catch (error: unknown) {
      setStatusMessage(readApiErrorMessage(error, '承認処理に失敗しました。'));
    }
  }, [approveMutation, approver, canApprove, clearApprovalOperation, selectedSession]);

  const isActiveRoute = location.pathname.startsWith(pathFor(KIOSK_SELF_INSPECTION_RECORD_APPROVALS_PATH));
  // Arming is explicit. During resolver I/O the stream is disabled so one tag
  // cannot produce concurrent reads or duplicate approver mutations.
  const nfcEvent = useNfcStream(!byName && isActiveRoute && approvalOperationActive && !nfcReading);

  useEffect(() => {
    if (byName || !isActiveRoute || !approvalOperationActive || nfcReading) return;
    if (filter === 'invalidated' || isInspectorFinalJudgement || !nfcEvent?.uid) return;
    const key = `${nfcEvent.uid}:${nfcEvent.timestamp ?? ''}`;
    if (lastProcessedNfcKeyRef.current === key) return;
    lastProcessedNfcKeyRef.current = key;
    const operationVersion = approvalOperationVersionRef.current;
    setNfcReading(true);
    setStatusMessage('承認者NFCを確認中です。');
    void resolveApproverMutation
      .mutateAsync({ uid: nfcEvent.uid })
      .then((result) => {
        if (operationVersion !== approvalOperationVersionRef.current) return;
        if (result.kind === 'employee') {
          setApprover(result.employee);
          setStatusMessage(`${result.employee.displayName} を承認者として読み取りました。`);
          return;
        }
        setApprover(null);
        if (result.kind === 'inactive') {
          setStatusMessage('有効な社員タグではありません。');
        } else if (result.kind === 'instrument') {
          setStatusMessage('計測機器タグでは承認できません。社員タグをタッチしてください。');
        } else if (result.kind === 'duplicate') {
          setStatusMessage('同一タグが社員と計測機器の両方に登録されています。');
        } else {
          setStatusMessage('未登録のNFCタグです。');
        }
      })
      .catch((error: unknown) => {
        if (operationVersion !== approvalOperationVersionRef.current) return;
        setApprover(null);
        setStatusMessage(readApiErrorMessage(error, '承認者NFCの確認に失敗しました。'));
      })
      .finally(() => {
        if (operationVersion === approvalOperationVersionRef.current) setNfcReading(false);
      });
  }, [
    approvalOperationActive,
    byName,
    filter,
    isActiveRoute,
    isInspectorFinalJudgement,
    nfcEvent,
    nfcReading,
    resolveApproverMutation
  ]);

  useEffect(() => {
    if (filter === 'invalidated') {
      if (invalidations.length === 0) {
        if (!invalidationListQuery.isLoading) handleSelect(null, false);
        return;
      }
      if (!selectedId || !invalidations.some((invalidation) => invalidation.id === selectedId)) {
        handleSelect(invalidations[0].id, false);
      }
      return;
    }

    if (sessions.length === 0) {
      if (!listQuery.isLoading && !requestedSessionId) handleSelect(null, false);
      return;
    }
    if (requestedSessionId && selectedId === requestedSessionId) return;
    if (!selectedId || !sessions.some((session) => session.id === selectedId)) {
      handleSelect(sessions[0].id, false);
    }
  }, [
    filter,
    handleSelect,
    invalidationListQuery.isLoading,
    invalidations,
    listQuery.isLoading,
    requestedSessionId,
    selectedId,
    sessions
  ]);

  const shownPlantRef = useRef(plant);
  useEffect(() => {
    if (shownPlantRef.current === plant) return;
    shownPlantRef.current = plant;
    setUrlSessionActive(false);
    handleSelect(null);
  }, [handleSelect, plant]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 bg-slate-800 p-3 text-white">
      <SelfInspectionRecordApprovalToolbar
        filter={filter}
        onFilterChange={handleFilterChange}
        productNo={productNo}
        resourceCd={resourceCd}
        onProductNoChange={setProductNo}
        onResourceCdChange={setResourceCd}
        onClearSearch={() => {
          setProductNo('');
          setResourceCd('');
        }}
        requireMeasuringInstrumentTag={requireMeasuringInstrumentTag}
        policyLoading={registrationPolicyQuery.isLoading}
        policyUpdatePending={updateRegistrationPolicyMutation.isPending}
        policyMessage={policyMessage}
        onOpenPolicyDialog={handleOpenPolicyDialog}
        showPolicyControl={filter !== 'invalidated'}
        plantControl={<KioskPlantToggleButton plant={plant} onPlantChange={changePlant} />}
      />

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] gap-3 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <SelfInspectionRecordApprovalList
          filter={filter}
          sessions={sessions}
          invalidations={invalidations}
          selectedId={selectedId}
          sessionsLoading={listQuery.isLoading}
          invalidationsLoading={invalidationListQuery.isLoading}
          loadFailed={
            filter === 'invalidated'
              ? invalidationListQuery.isError && !invalidationListQuery.data
              : listQuery.isError && !listQuery.data
          }
          truncated={
            filter === 'invalidated'
              ? invalidationListQuery.data?.truncated === true
              : listQuery.data?.truncated === true
          }
          onSelect={handleSelect}
        />

        <SelfInspectionRecordApprovalDetail
          filter={filter}
          selectedId={selectedId}
          selectedSession={selectedSession}
          selectedInvalidation={selectedInvalidation}
          sessionLoading={detailQuery.isLoading}
          invalidationLoading={invalidationDetailQuery.isLoading}
          requireMeasuringInstrumentTag={requireMeasuringInstrumentTag}
          approval={{
            approver,
            byName,
            picker: byName && approvalOperationActive && !approver ? <WorkerPicker onSelect={setApprover} /> : null,
            operationActive: approvalOperationActive,
            nfcReading,
            canStart: canStartApproval,
            canApprove,
            disabledReason: approveDisabledReason,
            statusMessage,
            approvePending: approveMutation.isPending,
            onStart: handleStartApproval,
            onCancel: handleCancelApproval,
            onApprove: () => void handleApprove()
          }}
        />
      </div>

      <SelfInspectionRegistrationPolicyDialog
        open={policyDialogOpen}
        requireMeasuringInstrumentTag={requireMeasuringInstrumentTag}
        password={policyPassword}
        pending={updateRegistrationPolicyMutation.isPending}
        message={policyDialogMessage}
        onPasswordChange={setPolicyPassword}
        onCancel={handleCancelPolicyDialog}
        onSubmit={() => void handleSubmitPolicyDialog()}
      />
    </div>
  );
}
