import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';

import { ConfirmDialog } from '../../../components/ui/ConfirmDialog';
import { useBackNavigationGuard } from '../../../features/navigation/useBackNavigationGuard';
import { useTabletDrawingRotation } from '../../../features/part-measurement/inspection-drawing/tabletInspectionDrawingRoutes';
import { SelfInspectionAutosaveBadge } from '../../../features/part-measurement/SelfInspectionAutosaveBadge';
import { listSelfInspectionEntrySlots } from '../../../features/part-measurement/selfInspectionEntrySlots';
import { findFirstPendingPointId, sortPointsByMarkerNoStable } from '../../../features/part-measurement/selfInspectionGuidedFocus';
import { selfInspectionModeDisplayLabel } from '../../../features/part-measurement/selfInspectionModeDisplayLabel';
import { resolveCurrentEntryDraftSaveBlockReason } from '../../../features/part-measurement/selfInspectionSessionActionState';
import { tabletInspectionList } from '../../../features/part-measurement/selfInspectionTabletRoutes';
import { resolveSelfInspectionTemplateItemInputStatus } from '../../../features/part-measurement/selfInspectionTemplateItemInputStatus';
import { showTouchPress } from '../../../features/part-measurement/touchPress';
import { KIOSK_DRAWING_EDITOR_DISPLAY_WIDTH } from '../../../features/part-measurement/usePartMeasurementDrawingBlobUrl';
import { useMountedRef } from '../../../lib/useMountedRef';
import { SELF_INSPECTION_LEAVE_LOCK_MS, useSelfInspectionLeaveLock } from '../useSelfInspectionLeaveLock';
import { useSelfInspectionSessionActions } from '../useSelfInspectionSessionActions';
import { useSelfInspectionSessionContext } from '../useSelfInspectionSessionContext';

import { TabletLeaveDialog } from './TabletLeaveDialog';
import { TabletMeasurementInput } from './TabletMeasurementInput';
import { TabletPointList } from './TabletPointList';
import { TabletSessionDrawing } from './TabletSessionDrawing';
import { WorkerPicker } from './WorkerPicker';

import './tabletInspection.css';

const sessionPath = (id: string) => `${tabletInspectionList}/sessions/${id}`;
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
  // 確認を開いた時点の状態を持ち、保存中に見出しやボタンが変わらないようにする。target が null なら一覧。
  const [leaving, setLeaving] = useState<{ target: number | null; saveable: boolean; editingSaved: boolean } | null>(null);
  const [savingToLeave, setSavingToLeave] = useState(false);
  const [inputRevision, resetInput] = useState(0);
  const slots = useMemo(() => session ? listSelfInspectionEntrySlots(session) : [], [session]);
  const points = useMemo(() => session && activeDraft ? sortPointsByMarkerNoStable(activeDraft.points, session.template.items) : [],
    [session, activeDraft]);
  const slotIndex = slots.findIndex(slot => slot.entryIndex === index);
  const [first, setFirst] = useState(0);
  const committed = useRef<string | null>(null);
  const mounted = useMountedRef();

  function selectPoint(pointId: string) {
    ctx.markUserStarted();
    ctx.setSelectedPointId(pointId);
  }

  function selectSlot(next: number) {
    if (next !== index) ctx.flushAutosave();
    moveToSlot(next);
  }

  function moveToSlot(next: number) {
    ctx.prepareAutoAdvanceToEntry(next);
    ctx.setSelectedEntryIndex(next);
    ctx.setActionError(null);
    resetInput(current => current + 1);
  }

  useEffect(() => {
    if (slotIndex >= 0) setFirst(current => slotIndex < current || slotIndex >= current + 5 ? Math.floor(slotIndex / 5) * 5 : current);
  }, [slotIndex]);

  // ガイドが末尾まで進んだら、手動で飛ばした点へ戻る。次の個体へは「入力を保存」で移る。
  useEffect(() => {
    if (!session || !activeDraft || !committed.current || ctx.pendingOutOfToleranceCommit) return;
    const previous = committed.current;
    committed.current = null;
    if (previous !== point?.id) return;
    const remaining = findFirstPendingPointId(activeDraft.points, session.template.items,
      ctx.outOfToleranceAcknowledgedByEntryIndex[index]);
    if (remaining) ctx.resumeGuided();
    // 確定した値が下書きに入った時だけ動かす(個体の切り替えそのものでは動かさない)。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDraft, ctx.pendingOutOfToleranceCommit, point?.id]);

  // 確定済みの個体の修正は自動保存されないので、保存せずに離れる前に確かめる。
  // 保存を送っている間は確かめない(離れた後も届くまで送る)。
  const editingSaved = actions.hasUnsavedDraftChanges && !actions.isSavingEntry && (ctx.draftAutosaveStatus === 'unsynced' ||
    !!session?.entries.some(entry => entry.entryIndex === index && entry.persistenceStatus !== 'draft'));
  const saveable = actions.saveActionState.enabled;
  const confirmLeave = (target: number | null) => setLeaving({ target, saveable, editingSaved });
  function leaveForList() {
    ctx.flushAutosave();
    if (saveable || editingSaved) confirmLeave(null);
    else ctx.navigate(tabletInspectionList);
  }
  const isLeaveLocked = useSelfInspectionLeaveLock(actions.isSavingEntry);
  useBackNavigationGuard(saveable || editingSaved || !!leaving || isLeaveLocked, () => {
    if (!leaving && !isLeaveLocked) leaveForList();
    return false;
  });
  // 一覧で端末の「戻る」を押したとき、離れたはずの入力画面へ戻らないよう履歴を置き換える。
  const leaveConfirmed = () => ctx.navigate(tabletInspectionList, { replace: true });
  async function saveAndLeave(target: number | null) {
    setSavingToLeave(true);
    // 通信が切れて長引くときは確認を閉じ、「一覧へ」で離れられるようにする。離れた後に終わっても、別の画面は動かさない。
    const timer = window.setTimeout(() => setLeaving(null), SELF_INSPECTION_LEAVE_LOCK_MS);
    // 失敗したら確認を閉じるだけで、今の件に留まってエラーを見せる。
    await actions.persistCurrentEntry(() => {
      if (target !== null) moveToSlot(target);
      else if (mounted.current) leaveConfirmed();
    });
    window.clearTimeout(timer);
    setSavingToLeave(false);
    setLeaving(null);
  }
  const back = <button className="tsi-btn" disabled={isLeaveLocked} onClick={leaveForList}>一覧へ</button>;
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
        aria-pressed={index === entryIndex} disabled={actions.isSavingEntry}
        onClick={() => entryIndex !== index && saveable ? confirmLeave(entryIndex) : selectSlot(entryIndex)}>{entryIndex + 1}</button>;
    })}
    {first + 5 < slots.length && <button aria-label="次へ" onClick={() => setFirst(first + 5)}>›</button>}
  </div>;
  const completedReset = ctx.resetPhase === 'completed';
  return <section className="tsi tsi-session" data-saving={actions.isSavingEntry || undefined} onPointerDown={showTouchPress}>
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
          <button className="tsi-btn !border-rose-600/50 !bg-transparent text-red-200" disabled={actions.resetDisabled || ctx.isEntryFreshnessPending || !actor}
            onClick={() => { setMenu(false); ctx.setResetPhase('destructive'); }}>初期化</button>
        </div>}
      </div>
      {actor && <SelfInspectionAutosaveBadge status={ctx.draftAutosaveStatus} savedAtLabel={ctx.draftAutosaveAtLabel} />}
      {!actor && !ctx.isSessionReadOnly && <s className="text-[13px] text-amber-200">自動保存</s>}
      <button className="tsi-btn tsi-save min-w-[102px]" data-save-button aria-label="入力を保存" disabled={!actor || !actions.saveActionState.enabled}
        onClick={() => void actions.persistCurrentEntry()}>{actions.isPersistingEntry ? '保存中' : '入力を保存'}</button>
      <button className="tsi-btn !border-emerald-500 !bg-emerald-600 text-white"
        disabled={!actor || !actions.completeActionState.enabled} onClick={() => void actions.completeSession()}>自主検査を完了</button>
    </header>
    <div className="tsi-work">
      <div className="tsi-drawing">
        {ctx.drawingBlobUrl && <TabletSessionDrawing key={ctx.drawingBlobUrl} imageUrl={ctx.drawingBlobUrl}
          selected={point} points={activeDraft.points} statuses={activeDraft.inputStatusByPointId}
          onSelect={selectPoint} />}
        {!ctx.isSessionReadOnly && !actor && <WorkerPicker sessionId={session.id} onAuthenticated={({ id, employee }) => {
          ctx.setActiveMeasurementActorAuthentication({ id, employeeDisplayName: employee.displayName });
          ctx.setActionError(null);
        }} />}
        {(ctx.actionError || ctx.drawingLoadError) && <p role="alert">{ctx.actionError || ctx.drawingLoadError}</p>}
      </div>
      <TabletPointList entryIndex={index} points={points} statuses={activeDraft.inputStatusByPointId}
        selectedId={point.id} onSelect={selectPoint} />
    </div>
    <TabletMeasurementInput key={`${index}:${point.id}:${inputRevision}`} item={item} value={point.testValue}
      disabled={disabled} onCommit={commit} onStart={ctx.markUserStarted} slots={slotButtons} />
    <ConfirmDialog isOpen={ctx.resetPhase !== null} tone="danger"
      title={completedReset ? '完了済みの実績を削除します' : '自主検査を初期化しますか？'}
      description={completedReset ? '完了済みを含む本番の入力実績がすべて削除され、最新図面の新しいセッションで再開します。この操作は取り消せません。'
        : actions.resetDestructiveDescriptionText}
      confirmLabel={completedReset ? '削除して再開' : '初期化する'}
      onCancel={() => ctx.setResetPhase(null)} onConfirm={() => {
        if (session.completedAt && !completedReset) ctx.setResetPhase('completed');
        else void actions.runSessionReset(completedReset);
      }} />
    {leaving && <TabletLeaveDialog destination={leaving.target === null ? '一覧へ' : `${leaving.target + 1}件目へ`}
      saveable={leaving.saveable} discardsValues={leaving.editingSaved && leaving.target === null} saving={savingToLeave}
      onCancel={() => setLeaving(null)} onDiscard={() => {
        setLeaving(null);
        if (leaving.target === null) leaveConfirmed();
        else selectSlot(leaving.target);
      }} onSave={() => void saveAndLeave(leaving.target)} />}
    <ConfirmDialog isOpen={!!pending} title="公差外の測定値です"
      description={pending ? `測定値 ${pending.value} は合格範囲外です。再入力するか、公差外のまま次へ進みます。` : undefined}
      cancelLabel="再入力" confirmLabel="公差外のまま進む" tone="danger"
      onCancel={actions.cancelOutOfToleranceCommit} onConfirm={() => {
        committed.current = point.id;
        actions.confirmOutOfToleranceCommit();
      }} />
  </section>;
}
