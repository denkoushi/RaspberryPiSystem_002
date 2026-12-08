import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import {
  cancelPartMeasurementSheet,
  downloadPartMeasurementSheetCsv,
  invalidatePartMeasurementSheet,
  transferPartMeasurementEditLock
} from '../../api/client';
import { getApiErrorMessage } from '../../api/errors';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Input } from '../../components/ui/Input';

import type { PartMeasurementSheetDto } from '../../features/part-measurement/types';

type SheetAction = 'cancel' | 'invalidate';
type SheetResponse = Awaited<ReturnType<typeof transferPartMeasurementEditLock>>;
type SheetError = { response?: { status?: number; data?: { errorCode?: string } } };

/** 別端末の編集ロックで断られた応答か */
export function isPartMeasurementEditLockedError(e: unknown): boolean {
  const response = (e as SheetError | null)?.response;
  return response?.status === 409 && response.data?.errorCode === 'PART_MEASUREMENT_EDIT_LOCKED';
}

export function usePartMeasurementSheetActions({
  sheetId, status, clientKey, busy, setBusy, setMessage, runDraftAction, onCancelled, load, onSheetUpdated,
  onLockTransferred, onLockPromptClosed, production = true
}: {
  sheetId: string | undefined;
  status: PartMeasurementSheetDto['status'] | undefined;
  clientKey: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setMessage: (message: string | null) => void;
  runDraftAction: (action: () => Promise<void>) => Promise<void>;
  onCancelled: () => void;
  load: () => Promise<void>;
  onSheetUpdated: (response: SheetResponse) => void;
  onLockTransferred?: () => Promise<void>;
  onLockPromptClosed?: () => void;
  production?: boolean;
}) {
  const [dialog, setDialog] = useState<{ action: SheetAction; reason: string } | null>(null);
  const [lockPrompt, setLockPrompt] = useState<'open' | 'hidden' | null>(null);
  const view = useMemo(() => ({ sheetId }), [sheetId]);
  const activeView = useRef<typeof view | null>(null);

  useLayoutEffect(() => {
    activeView.current = view;
    setDialog(null);
    setLockPrompt(null);
    return () => { activeView.current = null; };
  }, [view]);

  const reportLock = useCallback((e: unknown, acceptAnyConflict = false) => {
    const response = (e as SheetError | null)?.response;
    if (production && activeView.current === view && response?.status === 409 &&
        (acceptAnyConflict || response.data?.errorCode === 'PART_MEASUREMENT_EDIT_LOCKED')) {
      setLockPrompt('open');
    }
  }, [production, view]);

  const runAction = async (action: () => Promise<void>, failure: string) => {
    setBusy(true);
    try {
      await action();
    } catch (e: unknown) {
      if (activeView.current !== view) return;
      reportLock(e);
      setMessage(getApiErrorMessage(e, failure));
    } finally {
      if (activeView.current === view) setBusy(false);
    }
  };

  const transferLock = () => {
    if (!sheetId || busy) return;
    void runAction(() => runDraftAction(async () => {
      const updated = await transferPartMeasurementEditLock(sheetId, { confirm: true }, clientKey);
      if (activeView.current !== view) return;
      onSheetUpdated(updated);
      setLockPrompt(null);
      setMessage('編集ロックを引き継ぎました。');
      await onLockTransferred?.();
    }), '引き継ぎに失敗しました。');
  };

  const action = status === 'DRAFT' ? 'cancel' : status === 'FINALIZED' ? 'invalidate' : null;
  const verb = action === 'cancel' ? '取消' : '無効化';
  const submit = () => {
    if (!sheetId || busy || !dialog || dialog.action !== action) return;
    const reason = dialog.reason.trim();
    if (!reason) {
      setMessage(`${verb}理由を入力してください。`);
      return;
    }
    void runAction(async () => {
      if (action === 'cancel') {
        await runDraftAction(async () => {
          await cancelPartMeasurementSheet(sheetId, reason, clientKey);
          if (activeView.current !== view) return;
          setDialog(null);
          onCancelled();
        });
      } else {
        const updated = await invalidatePartMeasurementSheet(sheetId, reason);
        if (activeView.current !== view) return;
        onSheetUpdated(updated);
        setDialog(null);
        await load();
        if (activeView.current === view) setMessage('無効化しました。');
      }
    }, `${verb}に失敗しました。`);
  };

  return {
    locked: status === 'DRAFT' && lockPrompt !== null,
    reportLock,
    lifecycleButton: production && action ? (
      <Button
        type="button"
        variant="ghostOnDark"
        className="mr-6 min-h-11 !border-[#e5484d] !text-[#e5484d] hover:!bg-[#e5484d]/10"
        onClick={() => setDialog({ action, reason: '' })}
        disabled={busy}
      >
        {action === 'cancel' ? '下書き取消' : '無効化'}
      </Button>
    ) : null,
    csvButton: sheetId && status === 'FINALIZED' ? (
      <Button type="button" variant="secondary" onClick={() => {
        void downloadPartMeasurementSheetCsv(sheetId, clientKey).catch(() => {
          if (activeView.current === view) setMessage('CSVダウンロードに失敗しました。');
        });
      }}>
        CSVダウンロード
      </Button>
    ) : null,
    cards: (
      <>
        {status === 'DRAFT' && lockPrompt === 'open' ? (
          <Card title="別端末が編集中">
            <p className="mb-2 text-sm text-slate-700">この端末で編集を引き継ぎますか？</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" className="min-h-11" onClick={() => { setLockPrompt('hidden'); onLockPromptClosed?.(); }}>
                閉じる
              </Button>
              <Button type="button" variant="primary" className="min-h-11" onClick={transferLock} disabled={busy}>
                引き継ぐ
              </Button>
            </div>
          </Card>
        ) : null}
        {dialog && dialog.action === action ? (
          <Card title={action === 'cancel' ? '下書きを取消' : '記録表を無効化'}>
            <label className="grid gap-1 text-sm font-semibold text-slate-700">
              {verb}理由（必須）
              <Input value={dialog.reason} onChange={(e) => setDialog({ ...dialog, reason: e.target.value })} className="text-slate-900" />
            </label>
            <div className="mt-2 flex gap-2">
              <Button type="button" variant="secondary" className="min-h-11" onClick={() => setDialog(null)}>
                戻る
              </Button>
              <Button type="button" variant="primary" className="min-h-11" onClick={submit} disabled={busy}>
                {verb}する
              </Button>
            </div>
          </Card>
        ) : null}
      </>
    )
  };
}
