import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import {
  assignAssemblyFormalIdentifier,
  correctAssemblyFormalIdentifier,
  linkAssemblyWorkUnits,
  listAssemblyTraceabilityWorkUnits,
  reassignAssemblyWorkUnit,
  resolveAssemblyTraceabilityWorkUnit,
  unlinkAssemblyWorkUnits,
  verifyKioskAssemblyTraceabilityAccessPassword
} from '../../api/client';
import { Button, buttonClassName } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import {
  formatAssemblyTimestamp,
  KIOSK_ASSEMBLY_HOME_PATH,
  normalizeAssemblyUpperIdentifier,
  readAssemblyApiErrorMessage
} from '../../features/assembly';
import { useSerialBarcodeStream } from '../../features/barcode-scan';

import type {
  AssemblyGenealogyNodeDto,
  AssemblyTraceabilityDetailDto,
  AssemblyTraceabilityWorkUnitDto
} from '../../features/assembly/types';

type ScanTarget = 'parent' | 'child' | 'formal';
type PendingAction =
  | { kind: 'unlink'; linkId: string; workId: string }
  | { kind: 'reassign'; linkId: string; workId: string }
  | { kind: 'correct'; assignmentId: string; formalId: string };

function workUnitCaption(unit: AssemblyTraceabilityWorkUnitDto): string {
  return [unit.workId, unit.productNo, unit.targetUnit].filter(Boolean).join(' / ');
}

function GenealogyNode({ node }: { node: AssemblyGenealogyNodeDto }) {
  return (
    <li className="grid gap-1 border-l border-cyan-300/35 pl-3">
      <span className="font-semibold">{workUnitCaption(node.workUnit)}</span>
      <span className="text-xs text-white/60">{node.workUnit.status === 'completed' ? '完了' : node.workUnit.status}</span>
      {node.children.length > 0 ? (
        <ul className="grid gap-2 pl-2">
          {node.children.map((child) => <GenealogyNode key={child.workUnit.id} node={child} />)}
        </ul>
      ) : null}
    </li>
  );
}

export function KioskAssemblyTraceabilityPage() {
  const [searchParams] = useSearchParams();
  const initialWorkId = searchParams.get('workId') ?? '';
  const [accessPassword, setAccessPassword] = useState<string | null>(null);
  const [accessMessage, setAccessMessage] = useState<string | null>(null);
  const accessPromptShownRef = useRef(false);
  const [verifyingPassword, setVerifyingPassword] = useState(false);
  const [parentWorkId, setParentWorkId] = useState(initialWorkId);
  const [childWorkId, setChildWorkId] = useState('');
  const [formalDraft, setFormalDraft] = useState<string | null>(null);
  const [reassignParentWorkId, setReassignParentWorkId] = useState('');
  const [reason, setReason] = useState('');
  const [scanTarget, setScanTarget] = useState<ScanTarget>('parent');
  const [detail, setDetail] = useState<AssemblyTraceabilityDetailDto | null>(null);
  const formalId = formalDraft ?? detail?.root.formalIdentifier?.formalId ?? '';
  // 同じIDに戻った場合も、以前の照会・保存の応答は適用しない。
  const selection = useRef({ workId: '', saving: false, requested: false });
  const listRequest = useRef(0);
  const [completedUnits, setCompletedUnits] = useState<Array<AssemblyTraceabilityWorkUnitDto & { formalIdentifier: { id: string; formalId: string } | null }>>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [previousSaveErrors, setPreviousSaveErrors] = useState(() => new Map<string, string>());
  const statusMessage = [...previousSaveErrors.values(), message].filter(Boolean).join(' / ');
  const [busy, setBusy] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);

  const requestAccessPassword = useCallback(async () => {
    const password = typeof window !== 'undefined' ? window.prompt('製品構成・正式IDの管理パスワードを入力してください') : null;
    if (!password) {
      setAccessMessage('製品構成・正式IDの操作にはパスワード認証が必要です。');
      return;
    }
    setVerifyingPassword(true);
    try {
      const result = await verifyKioskAssemblyTraceabilityAccessPassword({ password });
      if (!result.success) {
        setAccessMessage('パスワードが違います。');
        return;
      }
      setAccessPassword(password);
      setAccessMessage(null);
    } catch {
      setAccessMessage('認証に失敗しました。ネットワーク接続を確認してください。');
    } finally {
      setVerifyingPassword(false);
    }
  }, []);

  useEffect(() => {
    if (accessPassword || accessPromptShownRef.current) return;
    accessPromptShownRef.current = true;
    void requestAccessPassword();
  }, [accessPassword, requestAccessPassword]);

  const reloadCompletedUnits = useCallback(async () => {
    if (!accessPassword) return;
    const request = ++listRequest.current;
    try {
      const units = await listAssemblyTraceabilityWorkUnits({ limit: 50 });
      if (request === listRequest.current) setCompletedUnits(units);
    } catch (error: unknown) {
      if (request === listRequest.current) setMessage(readAssemblyApiErrorMessage(error, '完成品一覧を取得できませんでした。'));
    }
  }, [accessPassword]);

  const closePendingAction = useCallback(() => {
    setPendingAction(null);
    setReason('');
    setReassignParentWorkId('');
  }, []);

  const changeParent = useCallback((workId: string, requested = false) => {
    const normalized = normalizeAssemblyUpperIdentifier(workId);
    const changed = selection.current.workId !== normalized;
    setParentWorkId(workId);
    if (!changed && selection.current.saving) return false;
    selection.current = { workId: normalized, saving: false, requested };
    setMessage(null);
    setBusy(false);
    if (!changed) return true;
    setDetail(null);
    setFormalDraft(null);
    setChildWorkId('');
    setScanTarget('parent');
    closePendingAction();
    return true;
  }, [closePendingAction]);

  const loadParent = useCallback(async (version: { workId: string }, savedFormalId?: string) => {
    if (!version.workId) {
      setMessage('親（完成品）の作業用IDを入力してください。');
      return;
    }
    setBusy(true);
    try {
      const next = await resolveAssemblyTraceabilityWorkUnit(version.workId);
      if (version !== selection.current) return;
      setDetail(next);
      if (savedFormalId !== undefined) setFormalDraft(current => current === savedFormalId ? null : current);
      setParentWorkId(next.workUnit.workId);
      setMessage(null);
    } catch (error: unknown) {
      if (version !== selection.current) return;
      setDetail(null);
      setMessage(readAssemblyApiErrorMessage(error, '作業用IDを確認できませんでした。'));
    } finally {
      if (version === selection.current) setBusy(false);
    }
  }, []);

  const resolveParent = useCallback((workId: string) => {
    if (changeParent(workId, true)) return loadParent(selection.current);
  }, [changeParent, loadParent]);

  useEffect(() => {
    if (!accessPassword || !initialWorkId) return;
    void resolveParent(initialWorkId);
  }, [accessPassword, initialWorkId, resolveParent]);

  useEffect(() => {
    void reloadCompletedUnits();
  }, [reloadCompletedUnits]);

  useSerialBarcodeStream(Boolean(accessPassword), (scanned) => {
    const normalized = normalizeAssemblyUpperIdentifier(scanned);
    if (!normalized) return;
    if (scanTarget === 'parent') {
      void resolveParent(normalized);
    } else if (scanTarget === 'child') {
      setChildWorkId(normalized);
    } else {
      setFormalDraft(normalized);
    }
  });

  const activeFormalAssignment = useMemo(
    () => detail?.formalIdentifierHistory.find((assignment) => assignment.supersededAt == null) ?? null,
    [detail]
  );

  const saveForParent = async (
    save: () => Promise<unknown>,
    onSaved: () => void,
    failure: string,
    savedFormalId?: string
  ) => {
    const version = selection.current;
    if (version.saving) return;
    version.saving = true;
    setPreviousSaveErrors(current => {
      if (!current.has(version.workId)) return current;
      const next = new Map(current);
      next.delete(version.workId);
      return next;
    });
    setBusy(true);
    try {
      await save();
      void reloadCompletedUnits();
      const current = selection.current;
      if (version !== current) {
        // A → B → A と戻った場合、保存より先に読み終わった A を更新する。
        if (current.requested && current.workId === version.workId && !current.saving) void resolveParent(current.workId);
        return;
      }
      onSaved();
      await loadParent(version, savedFormalId);
    } catch (error: unknown) {
      const reason = readAssemblyApiErrorMessage(error, failure);
      if (version === selection.current) setMessage(reason);
      else setPreviousSaveErrors(current => new Map(current).set(version.workId, `${version.workId} ${reason}`));
    } finally {
      version.saving = false;
      if (version === selection.current) setBusy(false);
    }
  };

  const linkChild = async () => {
    if (!accessPassword || !detail) return;
    await saveForParent(
      () => linkAssemblyWorkUnits({ parentWorkId: detail.workUnit.workId, childWorkId, accessPassword }),
      () => {
        setChildWorkId(current => current === childWorkId ? '' : current);
        setMessage('子アセンブリを紐付けました。');
      },
      '子アセンブリを紐付けできませんでした。'
    );
  };

  const assignFormalId = async () => {
    if (!accessPassword || !detail) return;
    await saveForParent(
      () => assignAssemblyFormalIdentifier({ workId: detail.root.workUnit.workId, formalId, accessPassword }),
      () => setMessage('正式IDを付与しました。'),
      '正式IDを付与できませんでした。',
      formalId
    );
  };

  const missingActionFields = [
    pendingAction?.kind === 'reassign' && !reassignParentWorkId.trim() ? '変更先を入力' : null,
    !reason.trim() ? '理由を入力' : null
  ].filter(Boolean).join('・');

  const confirmPendingAction = async () => {
    if (!accessPassword || !pendingAction || busy || missingActionFields) return;
    const action = pendingAction;
    await saveForParent(
      () => {
        if (action.kind === 'unlink') return unlinkAssemblyWorkUnits(action.linkId, { accessPassword, reason });
        if (action.kind === 'reassign') return reassignAssemblyWorkUnit(action.linkId, { parentWorkId: reassignParentWorkId, accessPassword, reason });
        return correctAssemblyFormalIdentifier(action.assignmentId, { formalId, accessPassword, reason });
      },
      () => {
        if (action.kind === 'unlink') setMessage(`${action.workId} の構成を解除しました。`);
        else if (action.kind === 'reassign') setMessage(`${action.workId} の親を変更しました。`);
        else setMessage(`正式ID ${action.formalId} を訂正しました。`);
        closePendingAction();
      },
      '変更を保存できませんでした。',
      action.kind === 'correct' ? formalId : undefined
    );
  };

  if (!accessPassword) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3 bg-slate-800 p-3 text-white">
        <section className="rounded border border-white/15 bg-slate-900/70 p-3">
          <h1 className="text-2xl font-bold">製品構成・正式ID</h1>
          <p className="mt-1 text-sm text-white/65">{accessMessage ?? 'パスワード認証中です。'}</p>
          <div className="mt-3 flex gap-2">
            <Button type="button" variant="secondary" disabled={verifyingPassword} onClick={() => void requestAccessPassword()}>認証する</Button>
            <Link to={KIOSK_ASSEMBLY_HOME_PATH} className={buttonClassName('ghostOnDark', 'inline-flex items-center')}>戻る</Link>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto bg-slate-800 p-3 text-white">
      <header className="flex flex-wrap items-end justify-between gap-3 rounded border border-white/15 bg-slate-900/70 p-3">
        <div>
          <h1 className="text-2xl font-bold">製品構成・正式ID</h1>
          <p className="mt-1 text-sm text-white/65">完了済みサブアセンブリを構成へ紐付け、最上位完成品へ正式IDを付与します。</p>
        </div>
        <Link to={KIOSK_ASSEMBLY_HOME_PATH} className={buttonClassName('ghostOnDark', 'inline-flex min-h-11 items-center')}>組立状況へ戻る</Link>
      </header>

      {statusMessage ? <p className="rounded border border-amber-300/30 bg-amber-500/10 px-3 py-2 text-sm font-semibold text-amber-100" role="status">{statusMessage}</p> : null}

      <main className="grid gap-3 xl:grid-cols-[minmax(21rem,0.8fr)_minmax(0,1.2fr)]">
        <section className="grid content-start gap-3 rounded border border-white/15 bg-slate-900/70 p-3">
          <h2 className="text-lg font-bold">完成品の作業用ID</h2>
          <div className="flex gap-2">
            <Input value={parentWorkId} onFocus={() => setScanTarget('parent')} onChange={(event) => changeParent(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void resolveParent(parentWorkId); }} placeholder="作業用IDをスキャンまたは入力" className="min-h-11" />
            <Button type="button" disabled={busy} onClick={() => void resolveParent(parentWorkId)}>確認</Button>
          </div>
          <p className="text-xs text-white/55">スキャナ入力先: 親（完成品）</p>
          <div className="grid gap-1 rounded border border-white/10 bg-slate-950/45 p-2">
            <h3 className="font-bold">完成済み・最上位の候補</h3>
            {completedUnits.length === 0 ? <p className="text-sm text-white/55">該当する完成品はありません。</p> : completedUnits.map((unit) => (
              <button key={unit.id} type="button" onClick={() => void resolveParent(unit.workId)} className="rounded border border-white/10 px-2 py-1.5 text-left text-sm hover:bg-slate-800">
                {workUnitCaption(unit)} <span className="ml-2 text-xs text-cyan-100">{unit.formalIdentifier?.formalId ?? '正式ID未登録'}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="grid content-start gap-3 rounded border border-white/15 bg-slate-900/70 p-3">
          {!detail ? <p className="text-white/60">完成品の作業用IDを確認すると、構成と正式IDを操作できます。</p> : <>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold">{workUnitCaption(detail.root.workUnit)}</h2>
                <p className="text-sm text-white/65">正式ID: {detail.root.formalIdentifier?.formalId ?? '未登録'}</p>
              </div>
              <span className="rounded bg-cyan-500/15 px-2 py-1 text-xs font-bold text-cyan-100">{detail.root.workUnit.status === 'completed' ? '完了済み' : detail.root.workUnit.status}</span>
            </div>

            {detail.workUnit.invalidation ? (
              <section
                className="grid gap-1 rounded border border-rose-300/35 bg-rose-500/10 p-3 text-sm"
                aria-label="作業用IDの削除履歴"
              >
                <h3 className="font-bold text-rose-100">削除済み（読み取り専用）</h3>
                <p>
                  削除日時: {formatAssemblyTimestamp(detail.workUnit.invalidation.invalidatedAt)}
                </p>
                <p>削除前状態: {detail.workUnit.invalidation.sourceState}</p>
                <p className="whitespace-pre-wrap break-words">
                  削除理由: {detail.workUnit.invalidation.reason}
                </p>
              </section>
            ) : null}

            <section className="grid gap-2 rounded border border-white/10 p-2">
              <h3 className="font-bold">子アセンブリを追加</h3>
              <div className="flex gap-2">
                <Input value={childWorkId} onFocus={() => setScanTarget('child')} onChange={(event) => setChildWorkId(event.target.value)} placeholder="完了済み子の作業用ID" className="min-h-11" />
                <Button type="button" disabled={busy || !childWorkId.trim()} onClick={() => void linkChild()}>紐付け</Button>
              </div>
              <p className="text-xs text-white/55">スキャナ入力先: 子アセンブリ。子は完了済みで、別の親へ未紐付けのIDだけ登録できます。</p>
              {detail.activeChildren.length === 0 ? <p className="text-sm text-white/55">有効な子アセンブリはありません。</p> : detail.activeChildren.map(({ linkId, workUnit }) => (
                <div key={linkId} className="flex flex-wrap items-center justify-between gap-2 rounded border border-white/10 bg-slate-950/45 p-2">
                  <span className="text-sm font-semibold">{workUnitCaption(workUnit)}</span>
                  <div className="flex gap-2">
                    <Button type="button" variant="ghostOnDark" className="min-h-11 text-xs" onClick={() => setPendingAction({ kind: 'reassign', linkId, workId: workUnit.workId })}>親変更</Button>
                    <Button type="button" variant="ghostOnDark" className="min-h-11 text-xs" onClick={() => setPendingAction({ kind: 'unlink', linkId, workId: workUnit.workId })}>解除</Button>
                  </div>
                </div>
              ))}
            </section>

            <section className="grid gap-2 rounded border border-white/10 p-2">
              <h3 className="font-bold">正式ID</h3>
              <div className="flex gap-2">
                <Input value={formalId} onFocus={() => setScanTarget('formal')} onChange={(event) => setFormalDraft(event.target.value)} placeholder="正式IDをスキャンまたは入力" className="min-h-11" />
                {activeFormalAssignment ? (
                  <Button type="button" disabled={busy || !formalId.trim()} onClick={() => setPendingAction({ kind: 'correct', assignmentId: activeFormalAssignment.id, formalId: activeFormalAssignment.formalId })}>訂正</Button>
                ) : (
                  <Button type="button" disabled={busy || !formalId.trim() || detail.root.workUnit.status !== 'completed'} onClick={() => void assignFormalId()}>付与</Button>
                )}
              </div>
              <p className="text-xs text-white/55">スキャナ入力先: 正式ID。正式IDは完了済みの最上位完成品だけに付与でき、過去の番号も再利用できません。</p>
              <ul className="grid gap-1 text-sm">
                {detail.formalIdentifierHistory.map((assignment) => <li key={assignment.id} className="rounded bg-slate-950/45 px-2 py-1">{assignment.formalId} / {assignment.supersededAt ? `訂正済み: ${assignment.supersedeReason ?? '-'}` : '現在有効'}</li>)}
              </ul>
            </section>

            <section className="grid gap-2 rounded border border-white/10 p-2">
              <h3 className="font-bold">構成ツリー</h3>
              <ul className="grid gap-2">{detail.genealogy.map((node) => <GenealogyNode key={node.workUnit.id} node={node} />)}</ul>
            </section>
          </>}
        </section>
      </main>

      <Dialog
        isOpen={pendingAction != null}
        title={pendingAction?.kind === 'unlink' ? '構成を解除しますか？' : pendingAction?.kind === 'reassign' ? '親を変更しますか？' : '正式IDを訂正しますか？'}
        description="理由を記録し、履歴は削除されません。"
        onClose={closePendingAction}
        size="md"
      >
        <div className="mt-3 grid gap-3">
          {pendingAction?.kind === 'reassign' ? <label className="grid gap-1 text-sm font-semibold">変更先 親作業用ID
            <Input value={reassignParentWorkId} onChange={(event) => setReassignParentWorkId(event.target.value)} className="min-h-11" />
          </label> : null}
          <label className="grid gap-1 text-sm font-semibold">理由
            <Input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="履歴に残す理由" className="min-h-11" />
          </label>
          {missingActionFields ? <p role="status" className="text-sm">{missingActionFields}</p> : null}
        </div>
        <div className="mt-4 flex gap-2">
          <Button type="button" variant="ghost" className="min-h-11 flex-1 !text-slate-700 hover:!text-slate-900" onClick={closePendingAction}>キャンセル</Button>
          <Button type="button" className="min-h-11 flex-1 bg-[#e5484d] text-white hover:bg-[#e5484d]/90" disabled={busy || !accessPassword || Boolean(missingActionFields)} onClick={() => void confirmPendingAction()}>確定する</Button>
        </div>
      </Dialog>
    </div>
  );
}
