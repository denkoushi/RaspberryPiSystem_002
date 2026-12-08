import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useMatch, useNavigate, useParams } from 'react-router-dom';

import {
  cancelPartMeasurementSheet,
  downloadPartMeasurementSheetCsv,
  finalizePartMeasurementSheet,
  getPartMeasurementSheet,
  getResolvedClientKey,
  patchPartMeasurementSheet,
  transferPartMeasurementEditLock
} from '../../api/client';
import { useHermesPageContext } from '../../components/hermes/HermesPageContext';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Input } from '../../components/ui/Input';
import * as editHelpers from '../../features/part-measurement/kioskPartMeasurementEditHelpers';
import { KioskPartMeasurementEditTopStrip } from '../../features/part-measurement/KioskPartMeasurementEditTopStrip';
import { KioskPartMeasurementSessionSheetCards } from '../../features/part-measurement/KioskPartMeasurementSessionSheetCards';
import { KioskPartMeasurementSheetMetaBlock } from '../../features/part-measurement/KioskPartMeasurementSheetMetaBlock';
import {
  resolveKioskPartMeasurementSheetEditPath,
  shouldRedirectTableEditToInspectionDrawing
} from '../../features/part-measurement/kioskPartMeasurementSheetNavigation';
import { KIOSK_PART_MEASUREMENT_VALUE_INPUT_CLASSNAME } from '../../features/part-measurement/kioskPartMeasurementTableUi';
import { usePartMeasurementDrawingBlobUrl } from '../../features/part-measurement/usePartMeasurementDrawingBlobUrl';
import { useNfcStream } from '../../hooks/useNfcStream';

import { enqueueKeyedSave } from './partMeasurementSaveQueue';

import type { PartMeasurementSessionSummaryDto, PartMeasurementSheetDto } from '../../features/part-measurement/types';

const AUTOSAVE_MS = 600;

export function KioskPartMeasurementEditPage() {
  const { sheetId } = useParams<{ sheetId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { setPageContext, clearPageContext } = useHermesPageContext();
  const clientKey = getResolvedClientKey();
  const isActiveRoute = useMatch('/kiosk/part-measurement/edit/:sheetId');
  const nfcEvent = useNfcStream(Boolean(isActiveRoute));
  const lastNfcKeyRef = useRef<string | null>(null);
  const scheduledSaveRef = useRef<{ timer: ReturnType<typeof setTimeout>; send: () => void } | null>(null);
  const editView = useMemo(() => ({ sheetId, savedCells: new Map<string, string | null | undefined>() }), [sheetId]);
  const activeViewRef = useRef<typeof editView | null>(null);
  const isCurrentView = useCallback(() => activeViewRef.current === editView, [editView]);

  const [loadedSheet, setSheet] = useState<PartMeasurementSheetDto | null>(null);
  const sheet = loadedSheet?.id === sheetId ? loadedSheet : null;
  const [session, setSession] = useState<PartMeasurementSessionSummaryDto | null>(null);
  const [quantityInput, setQuantityInput] = useState('');
  const [cellValues, setCellValues] = useState<Record<string, string>>({});
  const [messageState, setMessageState] = useState<{ text: string; autosave: boolean } | null>(null);
  const message = messageState?.text;
  const setMessage = useCallback((text: string | null) => {
    setMessageState(text === null ? null : { text, autosave: false });
  }, []);
  const autosavePausedRef = useRef(new Set<string>());
  const pendingSavesRef = useRef(new Map<string, Promise<void>>());
  const saveGenerationRef = useRef(new Map<string, number>()); // 手動保存が並んだら、未送信の自動保存は送らない
  const [busy, setBusy] = useState(false);
  // 他端末が編集中(409)の間は入力を止める。'hidden' は確認を閉じただけで、引き継ぐまで入力できない。
  const [lockPrompt, setLockPrompt] = useState<'open' | 'hidden' | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');

  const takeScheduledSave = useCallback(() => {
    const scheduled = scheduledSaveRef.current;
    if (scheduled) clearTimeout(scheduled.timer);
    scheduledSaveRef.current = null;
    return scheduled;
  }, []);

  useLayoutEffect(() => {
    activeViewRef.current = editView;
    takeScheduledSave()?.send();
    setSheet(null);
    setSession(null);
    setCancelOpen(false);
    setCancelReason('');
    setLockPrompt(null);
    return () => { activeViewRef.current = null; };
  }, [editView, takeScheduledSave]);

  useEffect(() => () => void takeScheduledSave(), [takeScheduledSave]);

  useEffect(() => {
    const value = sheet?.fhincd?.trim();
    if (value) {
      setPageContext({ path: location.pathname, entity: { kind: 'partNumber', value } });
    } else {
      clearPageContext();
    }
    return clearPageContext;
  }, [sheet?.fhincd, location.pathname, setPageContext, clearPageContext]);

  const syncSavedCells = useCallback((s: PartMeasurementSheetDto) => {
    const next: Record<string, string> = {};
    for (const r of s.results) {
      if (r.value !== null && r.value !== undefined && String(r.value).length > 0) {
        next[editHelpers.resultKey(r.pieceIndex, r.templateItemId)] = String(r.value);
      }
    }
    editView.savedCells = new Map(Object.entries(next));
    return next;
  }, [editView]);

  const syncCellsFromSheet = useCallback((s: PartMeasurementSheetDto) => {
    setCellValues(syncSavedCells(s));
    setQuantityInput(s.quantity != null ? String(s.quantity) : '');
  }, [syncSavedCells]);

  const load = useCallback(async () => {
    if (!sheetId) return;
    setBusy(true);
    setMessage(null);
    try {
      await pendingSavesRef.current.get(sheetId);
      if (!isCurrentView()) return;
      const { sheet: s, session: sess } = await getPartMeasurementSheet(sheetId, clientKey);
      if (!isCurrentView() || s.id !== sheetId) return;
      setSheet(s);
      setSession(sess);
      syncCellsFromSheet(s);
    } catch (e: unknown) {
      if (!isCurrentView()) return;
      const err = e as { response?: { data?: { message?: string } } };
      setMessage(err.response?.data?.message ?? '読み込みに失敗しました。');
    } finally {
      if (isCurrentView()) setBusy(false);
    }
  }, [sheetId, clientKey, syncCellsFromSheet, setMessage, isCurrentView]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!sheet || !sheetId) return;
    if (!shouldRedirectTableEditToInspectionDrawing(sheet)) return;
    const target = resolveKioskPartMeasurementSheetEditPath(sheet);
    if (target !== `/kiosk/part-measurement/edit/${sheetId}`) {
      void navigate(target, { replace: true });
    }
  }, [sheet, sheetId, navigate]);

  const buildResultsPayload = useCallback(
    (qty: number, cells: Record<string, string>, items: { id: string }[]) =>
      editHelpers.buildChangedResultsPayload(qty, cells, items, editView.savedCells),
    [editView]
  );

  const flushPatchSheet = useCallback(
    async (id: string, qty: number, cells: Record<string, string>, items: { id: string }[]) => {
      const results = buildResultsPayload(qty, cells, items);
      try {
        const { sheet: updated, session: nextSession } = await patchPartMeasurementSheet(
          id,
          { quantity: qty, results: results.length > 0 ? results : undefined },
          clientKey
        );
        syncSavedCells(updated);
        if (!isCurrentView() || updated.id !== sheetId) return;
        setSheet(updated);
        if (nextSession) setSession(nextSession);
      } catch (e: unknown) {
        editHelpers.forgetUnconfirmedCells(editView.savedCells, results, qty);
        const err = e as { response?: { status?: number; data?: { errorCode?: string } } };
        if (isCurrentView() && err.response?.status === 409 && err.response?.data?.errorCode === 'PART_MEASUREMENT_EDIT_LOCKED') {
          setLockPrompt('open');
        }
        throw e;
      }
    },
    [buildResultsPayload, clientKey, editView, isCurrentView, sheetId, syncSavedCells]
  );

  const queueSave = useCallback(
    <T,>(id: string, save: () => Promise<T>) => enqueueKeyedSave(pendingSavesRef.current, id, save),
    []
  );

  const scheduleSave = (quantity: string, cells: Record<string, string>) => {
    if (!sheet || sheet.status !== 'DRAFT' || autosavePausedRef.current.has(sheet.id)) return;
    takeScheduledSave();
    const items = sheet.template?.items ?? [];
    const n = editHelpers.parseQuantityInput(quantity);
    if (items.length === 0 || n === null) return;

    const generation = saveGenerationRef.current.get(sheet.id) ?? 0;
    const send = () => {
      void queueSave(sheet.id, async () => {
        if (autosavePausedRef.current.has(sheet.id) || (saveGenerationRef.current.get(sheet.id) ?? 0) !== generation) return;
        try {
          await flushPatchSheet(sheet.id, n, cells, items);
          if (isCurrentView()) setMessageState((prev) => prev?.autosave ? null : prev);
        } catch (e: unknown) {
          if (!isCurrentView() || autosavePausedRef.current.has(sheet.id)) return;
          const err = e as { response?: { data?: { message?: string } } };
          setMessageState({ text: err.response?.data?.message ?? '保存に失敗しました。', autosave: true });
        }
      });
    };
    const timer = setTimeout(() => { takeScheduledSave()?.send(); }, AUTOSAVE_MS);
    scheduledSaveRef.current = { timer, send };
  };

  useEffect(() => {
    if (!nfcEvent || !sheet || sheet.status !== 'DRAFT' || autosavePausedRef.current.has(sheet.id)) return;
    const key = `${nfcEvent.uid}:${nfcEvent.timestamp}`;
    if (lastNfcKeyRef.current === key) return;
    lastNfcKeyRef.current = key;
    void (async () => {
      try {
        const { sheet: updated, session: nextSession } = await queueSave(sheet.id, () =>
          patchPartMeasurementSheet(sheet.id, { employeeTagUid: nfcEvent.uid }, clientKey)
        );
        if (!isCurrentView() || updated.id !== sheetId) return;
        setSheet(updated);
        if (nextSession) setSession(nextSession);
        setMessage(null);
      } catch (e: unknown) {
        if (!isCurrentView()) return;
        const err = e as { response?: { data?: { message?: string }; status?: number; errorCode?: string } };
        if (err.response?.status === 409) setLockPrompt('open');
        setMessage(err.response?.data?.message ?? '社員タグの反映に失敗しました。');
      }
    })();
  }, [nfcEvent, sheet, clientKey, setMessage, isCurrentView, sheetId, queueSave]);

  const templateItems = sheet?.template?.items ?? [];
  const drawingPath = sheet?.template?.visualTemplate?.drawingImageRelativePath;
  const { blobUrl: drawingBlobUrl, error: drawingLoadError } = usePartMeasurementDrawingBlobUrl(drawingPath);

  const pieceCount = editHelpers.parseQuantityInput(quantityInput) ?? 0;

  const onCellChange = (pieceIndex: number, templateItemId: string, value: string) => {
    const k = editHelpers.resultKey(pieceIndex, templateItemId);
    const next = { ...cellValues, [k]: value };
    setCellValues(next);
    scheduleSave(quantityInput, next);
  };

  const isRowComplete = (p: number) => {
    if (templateItems.length === 0) return false;
    return templateItems.every((it) => {
      const v = cellValues[editHelpers.resultKey(p, it.id)];
      return v !== undefined && v.trim() !== '';
    });
  };

  const firstEmptyPieceIndex = () => {
    for (let p = 0; p < pieceCount; p += 1) {
      if (templateItems.every((it) => !cellValues[editHelpers.resultKey(p, it.id)]?.trim())) return p;
    }
    return -1;
  };

  const copyRowFrom = (fromPiece: number) => {
    if (!isRowComplete(fromPiece)) return;
    const to = firstEmptyPieceIndex();
    if (to < 0) return;
    const next = { ...cellValues };
    for (const it of templateItems) next[editHelpers.resultKey(to, it.id)] = cellValues[editHelpers.resultKey(fromPiece, it.id)] ?? '';
    setCellValues(next);
    scheduleSave(quantityInput, next);
    setMessage(null);
  };

  const copyCellFrom = (pieceIndex: number, templateItemId: string) => {
    const src = cellValues[editHelpers.resultKey(pieceIndex, templateItemId)]?.trim() ?? '';
    if (!src) return;
    let targetPiece = -1;
    for (let p = pieceIndex + 1; p < pieceCount; p += 1) {
      const cur = cellValues[editHelpers.resultKey(p, templateItemId)]?.trim() ?? '';
      if (!cur) {
        targetPiece = p;
        break;
      }
    }
    if (targetPiece < 0) {
      setMessage('同じ項目の空欄セルがありません。');
      return;
    }
    const next = { ...cellValues, [editHelpers.resultKey(targetPiece, templateItemId)]: src };
    setCellValues(next);
    scheduleSave(quantityInput, next);
    setMessage(null);
  };

  const handleManualSave = async () => {
    if (!sheet || sheet.status !== 'DRAFT') return;
    const items = sheet.template?.items ?? [];
    const n = editHelpers.parseQuantityInput(quantityInput);
    if (n === null || items.length === 0) return;
    setBusy(true);
    setMessage(null);
    try {
      takeScheduledSave();
      saveGenerationRef.current.set(sheet.id, (saveGenerationRef.current.get(sheet.id) ?? 0) + 1);
      await queueSave(sheet.id, () => flushPatchSheet(sheet.id, n, cellValues, items));
      if (isCurrentView()) setMessage('保存しました。');
    } catch (e: unknown) {
      if (!isCurrentView()) return;
      const err = e as { response?: { data?: { message?: string } } };
      setMessage(err.response?.data?.message ?? '保存に失敗しました。');
    } finally {
      if (isCurrentView()) setBusy(false);
    }
  };

  const handleFinalize = async () => {
    if (!sheet || sheet.status !== 'DRAFT' || autosavePausedRef.current.has(sheet.id)) return;
    const n = editHelpers.parseQuantityInput(quantityInput);
    if (n === null || n < 1) {
      setMessage('個数は1〜2000の整数で入力してください。');
      return;
    }
    autosavePausedRef.current.add(sheet.id);
    takeScheduledSave();
    setBusy(true);
    setMessage(null);
    try {
      const items = sheet.template?.items ?? [];
      const { sheet: finalized, session: nextSession } = await queueSave(sheet.id, async () => {
        await flushPatchSheet(sheet.id, n, cellValues, items);
        return finalizePartMeasurementSheet(sheet.id, clientKey);
      });
      if (!isCurrentView() || finalized.id !== sheetId) return;
      setSheet(finalized);
      syncCellsFromSheet(finalized);
      if (nextSession) setSession(nextSession);
      setMessage('確定しました。');
    } catch (e: unknown) {
      if (!isCurrentView()) return;
      const err = e as { response?: { data?: { message?: string } } };
      setMessage(err.response?.data?.message ?? '確定に失敗しました。');
    } finally {
      autosavePausedRef.current.delete(sheet.id);
      if (isCurrentView()) setBusy(false);
    }
  };

  const handleTransferLock = async () => {
    if (!sheetId || autosavePausedRef.current.has(sheetId)) return;
    autosavePausedRef.current.add(sheetId);
    takeScheduledSave();
    setBusy(true);
    try {
      const { sheet: updated, session: nextSession } = await queueSave(sheetId, () =>
        transferPartMeasurementEditLock(sheetId, { confirm: true }, clientKey)
      );
      if (!isCurrentView() || updated.id !== sheetId) return;
      setSheet(updated);
      if (nextSession) setSession(nextSession);
      syncCellsFromSheet(updated);
      setLockPrompt(null);
      setMessage('編集ロックを引き継ぎました。');
    } catch (e: unknown) {
      if (!isCurrentView()) return;
      const err = e as { response?: { data?: { message?: string } } };
      setMessage(err.response?.data?.message ?? '引き継ぎに失敗しました。');
    } finally {
      autosavePausedRef.current.delete(sheetId);
      if (isCurrentView()) setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!sheetId) return;
    const r = cancelReason.trim();
    if (!r) {
      setMessage('取消理由を入力してください。');
      return;
    }
    setBusy(true);
    try {
      await cancelPartMeasurementSheet(sheetId, r, clientKey);
      if (!isCurrentView()) return;
      setCancelOpen(false);
      void navigate('/kiosk/part-measurement');
    } catch (e: unknown) {
      if (!isCurrentView()) return;
      const err = e as { response?: { data?: { message?: string } } };
      setMessage(err.response?.data?.message ?? '取消に失敗しました。');
    } finally {
      if (isCurrentView()) setBusy(false);
    }
  };

  const readOnly = lockPrompt !== null || (sheet != null && autosavePausedRef.current.has(sheet.id)) ||
    ['FINALIZED', 'CANCELLED', 'INVALIDATED'].includes(sheet?.status ?? '');
  const scheduleFkojun = (location.state as { fkojun?: string | null } | null)?.fkojun;

  const canAppendAnotherTemplate = Boolean(session && !session.completedAt);

  const goAppendTemplatePick = async () => {
    if (!sheet || !session) return;
    const rc = sheet.resourceCdSnapshot?.trim() ?? '';
    if (!rc) {
      setMessage('資源CDのスナップショットがありません。一覧から開き直してください。');
      return;
    }
    setBusy(true);
    try {
      const state = await editHelpers.buildAppendTemplatePickState({ sheet, session, resourceCd: rc, scheduleFkojun, clientKey });
      if (!isCurrentView()) return;
      if (!state) {
        setMessage('日程の工順を特定できません。生産スケジュールから開き直してください。');
        return;
      }
      void navigate('/kiosk/part-measurement/template/pick', { state });
    } catch {
      if (isCurrentView()) setMessage('日程の照会に失敗しました。');
    } finally {
      if (isCurrentView()) setBusy(false);
    }
  };

  if (!sheetId) {
    return <p className="p-4 text-amber-200">記録表IDがありません。</p>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 p-4 text-white">
      {lockPrompt === 'open' ? (
        <Card title="別端末が編集中">
          <p className="mb-2 text-sm text-slate-700">この端末で編集を引き継ぎますか？</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" className="min-h-11" onClick={() => setLockPrompt('hidden')}>
              閉じる
            </Button>
            <Button type="button" variant="primary" className="min-h-11" onClick={() => void handleTransferLock()} disabled={busy}>
              引き継ぐ
            </Button>
          </div>
        </Card>
      ) : null}

      {cancelOpen ? (
        <Card title="下書きを取消">
          <label className="grid gap-1 text-sm font-semibold text-slate-700">
            取消理由（必須）
            <Input
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              className="text-slate-900"
            />
          </label>
          <div className="mt-2 flex gap-2">
            <Button type="button" variant="secondary" className="min-h-11" onClick={() => setCancelOpen(false)}>
              戻る
            </Button>
            <Button type="button" variant="primary" className="min-h-11" onClick={() => void handleCancel()} disabled={busy}>
              取消する
            </Button>
          </div>
        </Card>
      ) : null}

      {sheet && session ? (
        <KioskPartMeasurementSessionSheetCards
          session={session}
          activeSheetId={sheet.id}
          onSelectSheet={(id) => {
            if (id !== sheetId) void navigate(`/kiosk/part-measurement/edit/${id}`, { state: location.state });
          }}
        />
      ) : null}

      <KioskPartMeasurementEditTopStrip
        actions={
          <>
            {sheet?.status === 'DRAFT' ? (
              <Button type="button" variant="ghostOnDark" className="mr-6 min-h-11 !border-[#e5484d] !text-[#e5484d] hover:!bg-[#e5484d]/10" onClick={() => setCancelOpen(true)} disabled={busy}>
                下書き取消
              </Button>
            ) : null}
            <Button type="button" variant="secondary" onClick={() => void navigate('/kiosk/part-measurement')}>
              一覧へ
            </Button>
            {canAppendAnotherTemplate ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => void goAppendTemplatePick()}
                disabled={busy || !sheet}
              >
                別テンプレを追加
              </Button>
            ) : null}
            {sheet?.status === 'DRAFT' ? (
              <Button type="button" variant="secondary" className="min-h-11" onClick={() => void handleManualSave()} disabled={busy}>
                手動保存
              </Button>
            ) : null}
            {sheet?.status === 'FINALIZED' ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => void downloadPartMeasurementSheetCsv(sheet.id, clientKey)}
              >
                CSVダウンロード
              </Button>
            ) : null}
          </>
        }
        meta={
          sheet ? (
            <KioskPartMeasurementSheetMetaBlock
              sheet={sheet}
              quantityInput={quantityInput}
              onQuantityChange={(value) => {
                setQuantityInput(value);
                scheduleSave(value, cellValues);
              }}
              readOnly={readOnly}
            />
          ) : null
        }
      />

      {sheet ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
          <Card title="測定値" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {templateItems.length === 0 ? (
              <p className="text-sm text-amber-700">テンプレート項目がありません。</p>
            ) : pieceCount < 1 ? (
              <p className="text-sm text-slate-600">個数を入力すると入力欄が表示されます。</p>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden lg:flex-row lg:items-stretch">
                {drawingPath && drawingLoadError ? (
                  <div className="lg:max-w-[min(100%,480px)]">
                    <p className="mb-1 text-sm font-semibold text-slate-700">図面</p>
                    <p className="text-sm text-amber-700">{drawingLoadError}</p>
                  </div>
                ) : null}
                {drawingBlobUrl ? (
                  <div className="flex min-h-0 w-full shrink-0 flex-col self-stretch lg:max-w-[min(100%,480px)] lg:sticky lg:top-2">
                    <p className="mb-1 shrink-0 text-sm font-semibold text-slate-700">図面</p>
                    <div className="flex min-h-0 flex-1 overflow-auto rounded border border-slate-200 bg-white">
                      <img
                        src={drawingBlobUrl}
                        alt="部品測定図面"
                        className="max-h-full min-h-0 w-full object-contain [image-orientation:none]"
                      />
                    </div>
                  </div>
                ) : drawingPath && !drawingLoadError ? (
                  <p className="text-sm text-slate-600">図面を読み込み中…</p>
                ) : null}
                <div className="min-h-0 w-full min-w-0 flex-1 overflow-auto lg:w-auto">
                  <table className="w-max max-w-none border-collapse text-left text-sm text-slate-900">
                    <thead>
                      <tr className="border-b border-slate-300">
                        <th className="whitespace-nowrap p-2">個体</th>
                        <th className="w-24 whitespace-nowrap p-2">行</th>
                        {templateItems.map((it) => (
                          <th key={it.id} className="min-w-[8rem] max-w-[14rem] p-2 align-bottom">
                            {it.displayMarker != null && String(it.displayMarker).trim() !== '' ? (
                              <div className="mb-0.5 text-center text-lg font-bold leading-none text-slate-800">
                                {it.displayMarker}
                              </div>
                            ) : null}
                            <div className="font-semibold">{it.measurementLabel}</div>
                            <div className="text-xs font-normal text-slate-600">
                              基準 {it.datumSurface} / 部位 {it.measurementPoint}
                              {it.unit ? ` / ${it.unit}` : ''}
                            </div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {Array.from({ length: pieceCount }, (_, p) => (
                        <tr key={p} className="border-b border-slate-200">
                          <td className="p-2 font-semibold">{p + 1}</td>
                          <td className="p-1">
                            {!readOnly && isRowComplete(p) ? (
                              <Button
                                type="button"
                                variant="secondary"
                                className="px-2 py-1 text-xs"
                                title="行コピー"
                                onClick={() => copyRowFrom(p)}
                              >
                                行→
                              </Button>
                            ) : null}
                          </td>
                          {templateItems.map((it) => (
                            <td key={it.id} className="p-1 align-top">
                              <div className="flex items-start gap-1">
                                <Input
                                  value={cellValues[editHelpers.resultKey(p, it.id)] ?? ''}
                                  onChange={(e) => onCellChange(p, it.id, e.target.value)}
                                  disabled={readOnly}
                                  className={KIOSK_PART_MEASUREMENT_VALUE_INPUT_CLASSNAME}
                                  inputMode="decimal"
                                />
                                {!readOnly &&
                                (cellValues[editHelpers.resultKey(p, it.id)]?.trim() ?? '').length > 0 ? (
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    className="shrink-0 px-1 py-1 text-xs"
                                    title="セルコピー（同項目の次の空欄へ）"
                                    onClick={() => copyCellFrom(p, it.id)}
                                  >
                                    ⧉
                                  </Button>
                                ) : null}
                              </div>
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </Card>

          {sheet.status === 'DRAFT' ? (
            <div className="flex shrink-0 flex-wrap gap-2">
              <Button type="button" variant="primary" onClick={() => void handleFinalize()} disabled={busy}>
                確定
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        <p className="text-sm text-white/80">{busy ? '読み込み中…' : '記録表がありません。'}</p>
      )}

      {message ? <p className="text-sm font-semibold text-amber-200">{message}</p> : null}
    </div>
  );
}
