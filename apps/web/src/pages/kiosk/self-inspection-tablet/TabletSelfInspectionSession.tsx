import { useMutation } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';

import { api, getResolvedClientKey, type SelfInspectionMeasurementActorAuthenticationDto } from '../../../api/client';
import { useKioskEmployees } from '../../../api/hooks';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog';
import { useKioskPlant } from '../../../features/kiosk/plant/useKioskPlant';
import { useTabletDrawingRotation } from '../../../features/part-measurement/inspection-drawing/tabletInspectionDrawingRoutes';
import { SelfInspectionAutosaveBadge } from '../../../features/part-measurement/SelfInspectionAutosaveBadge';
import { listSelfInspectionEntrySlots } from '../../../features/part-measurement/selfInspectionEntrySlots';
import { findFirstPendingPointId } from '../../../features/part-measurement/selfInspectionGuidedFocus';
import { selfInspectionModeDisplayLabel } from '../../../features/part-measurement/selfInspectionModeDisplayLabel';
import { resolveCurrentEntryDraftSaveBlockReason } from '../../../features/part-measurement/selfInspectionSessionActionState';
import { tabletInspectionList } from '../../../features/part-measurement/selfInspectionTabletRoutes';
import { resolveSelfInspectionTemplateItemInputStatus } from '../../../features/part-measurement/selfInspectionTemplateItemInputStatus';
import { KIOSK_DRAWING_EDITOR_DISPLAY_WIDTH } from '../../../features/part-measurement/usePartMeasurementDrawingBlobUrl';
import { useSelfInspectionSessionActions } from '../useSelfInspectionSessionActions';
import { getSelfInspectionApiErrorMessage, useSelfInspectionSessionContext } from '../useSelfInspectionSessionContext';

import { TabletMeasurementInput } from './TabletMeasurementInput';
import { TabletSessionDrawing } from './TabletSessionDrawing';

import './tabletInspection.css';

const sessionPath = (id: string) => `${tabletInspectionList}/sessions/${id}`;
type Authentication = SelfInspectionMeasurementActorAuthenticationDto;

function WorkerPicker({ sessionId, onAuthenticated }: {
  sessionId: string;
  onAuthenticated: (authentication: Authentication) => void;
}) {
  const [open, setOpen] = useState(true);
  const clientKey = getResolvedClientKey();
  const employees = useKioskEmployees(clientKey);
  const [plant] = useKioskPlant();
  const workers = useMemo(() => {
    const department = plant === 'sendai' ? '仙台 製造部' : '製造部';
    const matches = employees.data?.filter(worker => worker.department === department && worker.section === '機械課');
    return matches?.length ? matches : employees.data;
  }, [employees.data, plant]);
  const confirm = useMutation({
    mutationFn: async (employeeId: string) => {
      const { data } = await api.post<{ authentication: Authentication }>(
        `/part-measurement/self-inspection/sessions/${sessionId}/measurement-actor-name-authentications`,
        { employeeId }
      );
      return data.authentication;
    }
  });
  return <div className="tsi-gate">
    <div>
      <button className="text-lg font-bold text-cyan-200" aria-expanded={open} onClick={() => setOpen(!open)}>作業者</button>
      {confirm.isError && <p role="alert">{getSelfInspectionApiErrorMessage(confirm.error, '作業者の確認に失敗しました。')}</p>}
      {open && <div className="grid grid-cols-3 gap-2 overflow-y-auto">
        {workers?.map(worker => <button className="tsi-btn" key={worker.id}
          disabled={confirm.isPending} onClick={() => confirm.mutate(worker.id, { onSuccess: onAuthenticated })}>{worker.displayName}</button>)}
      </div>}
    </div>
  </div>;
}

export default function TabletSelfInspectionSession() {
  useTabletDrawingRotation();
  const { sessionId } = useParams();
  return <Session key={sessionId} />;
}

function Session() {
  const ctx = useSelfInspectionSessionContext({ sessionPath, drawingWidth: KIOSK_DRAWING_EDITOR_DISPLAY_WIDTH, nameAuthDevice: true });
  const actions = useSelfInspectionSessionActions(ctx, tabletInspectionList);
  const { session, selectedEntryIndex: index, pendingOutOfToleranceCommit: pending } = ctx;
  const { selectedPoint: point, selectedItem: item, activeDraft } = actions;
  const actor = ctx.activeMeasurementActorAuthentication;
  const [menu, setMenu] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [inputRevision, resetInput] = useState(0);
  const slots = useMemo(() => session ? listSelfInspectionEntrySlots(session) : [], [session]);
  const slotIndex = slots.findIndex(slot => slot.entryIndex === index);
  const [first, setFirst] = useState(0);
  const committed = useRef<string | null>(null);

  function selectSlot(next: number) {
    if (next !== index) ctx.flushAutosave();
    ctx.prepareAutoAdvanceToEntry(next);
    ctx.setSelectedEntryIndex(next);
    ctx.setActionError(null);
    resetInput(current => current + 1);
  }

  useEffect(() => {
    if (slotIndex >= 0) setFirst(current => slotIndex < current || slotIndex >= current + 5 ? Math.floor(slotIndex / 5) * 5 : current);
  }, [slotIndex]);

  // ガイドが末尾まで進んだら、手動で飛ばした点を先に埋めてから次の個体へ移る。
  useEffect(() => {
    if (!session || !activeDraft || !committed.current || ctx.pendingOutOfToleranceCommit) return;
    const previous = committed.current;
    committed.current = null;
    if (previous !== point?.id) return;
    const remaining = findFirstPendingPointId(activeDraft.points, session.template.items,
      ctx.outOfToleranceAcknowledgedByEntryIndex[index]);
    if (remaining) ctx.resumeGuided();
    else if (slots[slotIndex + 1]) selectSlot(slots[slotIndex + 1].entryIndex);
    // 確定した値が下書きに入った時だけ動かす(個体の切り替えそのものでは動かさない)。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDraft, ctx.pendingOutOfToleranceCommit, point?.id]);

  // 確定済みの個体の修正は自動保存されないので、保存せずに離れる前に確かめる。
  const editingSaved = actions.hasUnsavedDraftChanges && (ctx.draftAutosaveStatus === 'unsynced' ||
    !!session?.entries.some(entry => entry.entryIndex === index && entry.persistenceStatus !== 'draft'));
  const back = <button className="tsi-btn" onClick={() => {
    ctx.flushAutosave();
    if (editingSaved) setLeaving(true);
    else ctx.navigate(tabletInspectionList);
  }}>一覧へ</button>;
  if (!session || !ctx.isSessionIdentityReady || !activeDraft || !point || !item) {
    return <div className="tsi flex items-center gap-2">{back}{ctx.resolveError ?? ctx.sessionQuery.error?.message}</div>;
  }

  const disabled = actions.isSessionInputLocked || !ctx.isDraftReadyForGuidedFocus ||
    ctx.isSessionPlaceholderData || ctx.completeSessionMutation.isPending || ctx.resetSessionMutation.isPending ||
    ctx.resetPhase !== null || !!pending;

  function commit(value: string, confirmed: boolean) {
    if (disabled || !item) return;
    const status = resolveSelfInspectionTemplateItemInputStatus(item, value);
    if (status !== 'ok' && status !== 'ng') return;
    const input = { pointId: item.id, entryIndex: index, value, source: 'dropdown' as const };
    if (status === 'ng' && item.valueKind !== 'judgement' && !confirmed) {
      ctx.setPendingOutOfToleranceCommit(input);
      return;
    }
    committed.current = item.id;
    if (confirmed) actions.commitAcknowledgedValue(input);
    else {
      actions.clearAcknowledgementIfChanged(value);
      actions.onValuePanelCommit(input);
    }
  }

  const slotButtons = <div className="tsi-slots">
    {first > 0 && <button aria-label="前へ" onClick={() => setFirst(first - 5)}>‹</button>}
    {slots.slice(first, first + 5).map(({ entryIndex }) => {
      const draft = ctx.draftValuesByEntryIndex[entryIndex];
      const saved = session.entries.some(entry => entry.entryIndex === entryIndex && entry.persistenceStatus !== 'draft');
      const filled = !!draft && !resolveCurrentEntryDraftSaveBlockReason(session, draft, ctx.outOfToleranceAcknowledgedByEntryIndex[entryIndex]);
      const done = saved && !(draft && actions.hasUnsavedDraftChanges && entryIndex === index) ? 'saved' : filled ? 'draft' : undefined;
      return <button key={entryIndex} aria-label={`${entryIndex + 1}件目`} data-done={done}
        aria-pressed={index === entryIndex} onClick={() => selectSlot(entryIndex)}>{entryIndex + 1}</button>;
    })}
    {first + 5 < slots.length && <button aria-label="次へ" onClick={() => setFirst(first + 5)}>›</button>}
  </div>;
  const completedReset = ctx.resetPhase === 'completed';
  return <section className="tsi tsi-session">
    <header>
      {back}
      <div className="tsi-meta">
        <b>{session.fhincd}</b>
        <span>{[session.fhinmei, session.productNo, session.resourceCd,
          selfInspectionModeDisplayLabel(session.selfInspectionMode, session.selfInspectionFixedCount) +
            (session.selfInspectionMode === 'full' ? ` ${ctx.requiredEntryCount}` : ''),
          actor?.employeeDisplayName].filter(Boolean).join(' · ')}</span>
      </div>
      <button className="tsi-btn tsi-guide" disabled={disabled || !ctx.guideActionsEnabled} onClick={ctx.resumeGuided}>ガイド</button>
      <div className="tsi-more">
        <button className="tsi-btn w-11 !p-0 !text-xl" aria-label="その他" aria-expanded={menu} onClick={() => setMenu(!menu)}>⋯</button>
        {menu && <div className="absolute right-0 top-12 z-20 rounded-lg border border-slate-700 bg-slate-900 p-1.5">
          <button className="tsi-btn !border-rose-600/50 !bg-transparent text-red-200" disabled={actions.resetDisabled || !actor}
            onClick={() => { setMenu(false); ctx.setResetPhase('destructive'); }}>初期化</button>
        </div>}
      </div>
      {actor && <SelfInspectionAutosaveBadge status={ctx.draftAutosaveStatus} savedAtLabel={ctx.draftAutosaveAtLabel} />}
      {!actor && !ctx.isSessionReadOnly && <s className="text-[13px] text-amber-200">自動保存</s>}
      <button className="tsi-btn tsi-save" disabled={!actor || !actions.saveActionState.enabled}
        onClick={() => void actions.persistCurrentEntry()}>入力を保存</button>
      <button className="tsi-btn !border-emerald-500 !bg-emerald-600 text-white"
        disabled={!actor || !actions.completeActionState.enabled} onClick={() => void actions.completeSession()}>自主検査を完了</button>
    </header>
    <div className="tsi-drawing">
      {ctx.drawingBlobUrl && <TabletSessionDrawing key={ctx.drawingBlobUrl} imageUrl={ctx.drawingBlobUrl}
        selected={point} points={activeDraft.points} statuses={activeDraft.inputStatusByPointId}
        onSelect={ctx.setSelectedPointId} />}
      {!ctx.isSessionReadOnly && !actor && <WorkerPicker sessionId={session.id} onAuthenticated={({ id, employee }) => {
        ctx.setActiveMeasurementActorAuthentication({ id, employeeDisplayName: employee.displayName });
        ctx.setActionError(null);
      }} />}
      {(ctx.actionError || ctx.drawingLoadError) && <p role="alert">{ctx.actionError || ctx.drawingLoadError}</p>}
    </div>
    <TabletMeasurementInput key={`${index}:${point.id}:${inputRevision}`} item={item} value={point.testValue}
      disabled={disabled} onCommit={commit} slots={slotButtons} />
    <ConfirmDialog isOpen={ctx.resetPhase !== null} tone="danger"
      title={completedReset ? '完了済みの実績を削除します' : '自主検査を初期化しますか？'}
      description={completedReset ? '完了済みを含む本番の入力実績がすべて削除され、最新図面の新しいセッションで再開します。この操作は取り消せません。'
        : actions.resetDestructiveDescriptionText}
      confirmLabel={completedReset ? '削除して再開' : '初期化する'}
      onCancel={() => ctx.setResetPhase(null)} onConfirm={() => {
        if (session.completedAt && !completedReset) ctx.setResetPhase('completed');
        else void actions.runSessionReset(completedReset);
      }} />
    <ConfirmDialog isOpen={leaving} title="保存していない入力があります" tone="danger"
      cancelLabel="戻る" confirmLabel="保存せずに一覧へ"
      onCancel={() => setLeaving(false)} onConfirm={() => ctx.navigate(tabletInspectionList)} />
    <ConfirmDialog isOpen={!!pending} title="公差外の測定値です"
      description={pending ? `測定値 ${pending.value} は合格範囲外です。再入力するか、公差外のまま次へ進みます。` : undefined}
      cancelLabel="再入力" confirmLabel="公差外のまま進む" tone="danger"
      onCancel={actions.cancelOutOfToleranceCommit} onConfirm={() => {
        committed.current = point.id;
        actions.confirmOutOfToleranceCommit();
      }} />
  </section>;
}
