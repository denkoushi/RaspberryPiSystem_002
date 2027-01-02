import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useMatch, useNavigate, useParams } from 'react-router-dom';

import {
  finalizeInspectionDrawingEvaluationSheet,
  finalizePartMeasurementSheet,
  getPartMeasurementSheet,
  getResolvedClientKey,
  patchInspectionDrawingEvaluationSheet,
  patchPartMeasurementSheet
} from '../../api/client';
import { getApiErrorMessage } from '../../api/errors';
import { Button } from '../../components/ui/Button';
import {
  getInspectionDrawingEditAccess,
  InspectionDrawingCanvas,
  InspectionDrawingCanvasZoomControls,
  InspectionDrawingCreateHeaderBand,
  inspectionDrawingCanvasColumnClassName,
  useInspectionDrawingZoom,
  InspectionDrawingValuePanel,
  inspectionDrawingKioskDisabledButtonClass,
  inspectionDrawingSideAsideClassName,
  KIOSK_INSPECTION_DRAWING_LIBRARY_PATH,
  templateItemToDrawingPoint,
  templateSupportsInspectionDrawing
} from '../../features/part-measurement/inspection-drawing';
import { MeasurementSheetConflictCard } from '../../features/part-measurement/MeasurementSheetConflictCard';
import {
  isRejectedByServer,
  MeasurementSheetDraft,
  readMeasurementSheetConflict,
  resultKey,
  type MeasurementSheetConflict,
  type MeasurementSheetPatch
} from '../../features/part-measurement/measurementSheetDraft';
import { usePartMeasurementDrawingBlobUrl, resolveKioskDrawingDisplayWidth } from '../../features/part-measurement/usePartMeasurementDrawingBlobUrl';
import { useNfcStream } from '../../hooks/useNfcStream';

import { isPartMeasurementEditLockedError, usePartMeasurementSheetActions } from './usePartMeasurementSheetActions';

import type { InspectionDrawingPoint } from '../../features/part-measurement/inspection-drawing/types';
import type { PartMeasurementSheetDto } from '../../features/part-measurement/types';

const AUTOSAVE_MS = 600;
const PIECE_INDEX = 0 as const;

export function KioskInspectionDrawingEditPage() {
  const { sheetId } = useParams<{ sheetId: string }>();
  return <InspectionDrawingSheetEditor key={sheetId} sheetId={sheetId} />;
}

function InspectionDrawingSheetEditor({ sheetId }: { sheetId: string | undefined }) {
  const navigate = useNavigate();
  const clientKey = getResolvedClientKey();
  const isActiveRoute = useMatch('/kiosk/part-measurement/inspection/edit/:sheetId');
  const [sheet, setSheet] = useState<PartMeasurementSheetDto | null>(null);
  const editAccess = useMemo(() => getInspectionDrawingEditAccess(sheet), [sheet]);
  const isEvaluation = editAccess.mode === 'evaluation';
  const isProduction = editAccess.mode === 'production';
  const nfcEnabled = Boolean(isActiveRoute && sheet?.status === 'DRAFT' && editAccess.allowed);
  const nfcEvent = useNfcStream(nfcEnabled);
  const lastNfcKeyRef = useRef<string | null>(null);
  const lockedTagRef = useRef<{ sheetId: string; uid: string } | null>(null); // 編集ロック中に読んだ社員証。引き継ぎ後に反映する
  const autosaveRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [draft] = useState(() => new MeasurementSheetDraft()); // 画面の値の正本。points は表示用の写し
  const [conflict, setConflict] = useState<MeasurementSheetConflict | null>(null);
  const conflictRef = useRef<MeasurementSheetConflict | null>(null);
  const othersChangedRef = useRef(0); // 保存の応答で他の端末の値が入った回数
  const resumeAutosaveRef = useRef(false);
  const [points, setPoints] = useState<InspectionDrawingPoint[]>([]);
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [messageState, setMessageState] = useState<{ text: string; autosave: boolean } | null>(null);
  const message = messageState?.text;
  const setMessage = useCallback((text: string | null) => {
    setMessageState(text === null ? null : { text, autosave: false });
  }, []);
  const finalizingRef = useRef(false);
  const pendingAutosaveRef = useRef<Promise<void> | null>(null);
  const { zoom, zoomIn, zoomOut, fitToView, resetZoom, fitGeneration } = useInspectionDrawingZoom();

  const drawingPath = sheet?.template?.visualTemplate?.drawingImageRelativePath;
  const { blobUrl: drawingBlobUrl, error: drawingLoadError } = usePartMeasurementDrawingBlobUrl(drawingPath, {
    displayWidth: resolveKioskDrawingDisplayWidth()
  });

  useEffect(() => {
    resetZoom();
  }, [drawingBlobUrl, resetZoom]);

  const supportsDrawing = useMemo(
    () => templateSupportsInspectionDrawing(sheet?.template?.items, drawingPath),
    [sheet?.template?.items, drawingPath]
  );

  const showDraft = useCallback((s: PartMeasurementSheetDto) => {
    const items = [...(s.template?.items ?? [])].sort((a, b) => a.sortOrder - b.sortOrder);
    const next = items.map((it) => templateItemToDrawingPoint(it, draft.cells[resultKey(PIECE_INDEX, it.id)] ?? ''));
    setPoints(next);
    setSelectedPointId((cur) => cur ?? next[0]?.id ?? null);
  }, [draft]);

  const showConflict = useCallback((next: MeasurementSheetConflict | null) => {
    conflictRef.current = next;
    setConflict(next);
  }, []);

  const syncPointsFromSheet = useCallback((s: PartMeasurementSheetDto) => {
    draft.reset(s);
    draft.quantityInput = '1';
    showConflict(null);
    showDraft(s);
  }, [draft, showConflict, showDraft]);

  const load = useCallback(async () => {
    if (!sheetId) return;
    setBusy(true);
    try {
      const { sheet: s } = await getPartMeasurementSheet(sheetId, clientKey);
      setSheet(s);
      syncPointsFromSheet(s);
    } catch (e: unknown) {
      const err = e as { response?: { data?: { message?: string } } };
      setMessage(err.response?.data?.message ?? '読み込みに失敗しました。');
    } finally {
      setBusy(false);
    }
  }, [sheetId, clientKey, syncPointsFromSheet, setMessage]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    return () => {
      if (autosaveRef.current) clearTimeout(autosaveRef.current);
    };
  }, []);

  const { cards, lifecycleButton, csvButton, locked, reportLock } = usePartMeasurementSheetActions({
    sheetId, status: sheet?.status, clientKey, busy, setBusy, setMessage, load, production: isProduction,
    runDraftAction: async (action) => {
      if (finalizingRef.current) return;
      finalizingRef.current = true;
      if (autosaveRef.current) clearTimeout(autosaveRef.current);
      try {
        await pendingAutosaveRef.current;
        await action();
      } finally {
        finalizingRef.current = false;
        // 引き継ぎの間は予約できないので、残った入力はここで予約する。
        if (resumeAutosaveRef.current) {
          resumeAutosaveRef.current = false;
          if (draft.hasUnsaved(sheet?.template?.items ?? [])) autosaveRef.current = setTimeout(runAutosave, AUTOSAVE_MS);
        }
      }
    },
    onCancelled: () => { void navigate(KIOSK_INSPECTION_DRAWING_LIBRARY_PATH); },
    onLockTransferred: async () => {
      const tag = lockedTagRef.current;
      lockedTagRef.current = null;
      if (!tag || tag.sheetId !== sheetId) return;
      try {
        const { sheet: updated } = await patchSheet(tag.sheetId, { employeeTagUid: tag.uid });
        setSheet(updated);
      } catch (e: unknown) {
        setMessage(getApiErrorMessage(e, '社員タグの反映に失敗しました。'));
      }
    },
    onLockPromptClosed: () => { lockedTagRef.current = null; },
    onSheetUpdated: ({ sheet: updated }) => {
      setSheet(updated);
      if (updated.status !== 'DRAFT') {
        syncPointsFromSheet(updated);
        return;
      }
      draft.merge(updated);
      resumeAutosaveRef.current = true;
      showDraft(updated);
    }
  });

  const statusReadOnly =
    sheet?.status === 'FINALIZED' || sheet?.status === 'CANCELLED' || sheet?.status === 'INVALIDATED';
  const readOnly = statusReadOnly || !editAccess.allowed || locked || conflict !== null;

  const patchSheet = useCallback(
    async (id: string, body: { employeeTagUid?: string } & Partial<MeasurementSheetPatch>) => {
      if (!isEvaluation) return patchPartMeasurementSheet(id, body, clientKey);
      const firstPiece = <T extends object>(r: T) => ({ ...r, pieceIndex: PIECE_INDEX });
      return patchInspectionDrawingEvaluationSheet(id, {
        employeeTagUid: body.employeeTagUid,
        quantity: body.quantity === undefined ? undefined : 1,
        results: body.results?.map(firstPiece),
        base: body.base && { results: body.base.results.map(firstPiece) }
      }, clientKey);
    },
    [clientKey, isEvaluation]
  );

  const finalizeSheet = useCallback(
    async (id: string) => {
      if (isEvaluation) {
        return finalizeInspectionDrawingEvaluationSheet(id, clientKey);
      }
      return finalizePartMeasurementSheet(id, clientKey);
    },
    [clientKey, isEvaluation]
  );

  useEffect(() => {
    if (!nfcEvent || !sheet || readOnly || sheet.status !== 'DRAFT' || !editAccess.allowed) return;
    const key = `${nfcEvent.uid}:${nfcEvent.timestamp}`;
    if (lastNfcKeyRef.current === key) return;
    lastNfcKeyRef.current = key;
    void (async () => {
      try {
        const { sheet: updated } = await patchSheet(sheet.id, { employeeTagUid: nfcEvent.uid });
        lockedTagRef.current = null;
        setSheet(updated);
        setMessage(null);
      } catch (e: unknown) {
        const err = e as { response?: { data?: { message?: string } } };
        if (isPartMeasurementEditLockedError(e)) {
          lockedTagRef.current = { sheetId: sheet.id, uid: nfcEvent.uid };
          draft.markHeldByOther();
        }
        reportLock(e);
        setMessage(err.response?.data?.message ?? '社員タグの反映に失敗しました。');
      }
    })();
  }, [nfcEvent, sheet, readOnly, editAccess.allowed, patchSheet, setMessage, reportLock, draft]);

  const selectedPoint = points.find((p) => p.id === selectedPointId) ?? null;

  /** 送る中身は、順番が来て送る瞬間の画面から作る。 */
  const flushSave = useCallback(
    async () => {
      if (!sheet || !editAccess.allowed || sheet.status !== 'DRAFT') return;
      const patch = draft.buildPatch(sheet.template?.items ?? []);
      try {
        const { sheet: updated } = await patchSheet(sheet.id, patch);
        if (draft.merge(updated, patch)) othersChangedRef.current += 1;
        setSheet(updated);
        showDraft(updated);
      } catch (e: unknown) {
        if (!isRejectedByServer(e)) draft.markUnconfirmed(patch);
        if (isPartMeasurementEditLockedError(e)) draft.markHeldByOther();
        const found = readMeasurementSheetConflict(e);
        if (found) {
          showConflict(found);
          setMessageState((prev) => prev?.autosave ? null : prev);
        }
        throw e;
      }
    },
    [sheet, editAccess.allowed, patchSheet, draft, showDraft, showConflict]
  );

  const runAutosave = useCallback(() => {
    if (finalizingRef.current) return;
    pendingAutosaveRef.current = (pendingAutosaveRef.current ?? Promise.resolve()).then(() => {
      if (finalizingRef.current || conflictRef.current) return;
      return flushSave();
    }).then(() => {
      if (!finalizingRef.current) setMessageState((prev) => prev?.autosave ? null : prev);
    }).catch((e: unknown) => {
      if (finalizingRef.current) return;
      reportLock(e);
      if (readMeasurementSheetConflict(e)) return;
      const err = e as { response?: { data?: { message?: string } } };
      setMessageState({ text: err.response?.data?.message ?? '保存に失敗しました。', autosave: true });
    });
  }, [flushSave, reportLock]);

  const scheduleSave = useCallback(() => {
    if (autosaveRef.current) clearTimeout(autosaveRef.current);
    if (finalizingRef.current || !sheet || sheet.status !== 'DRAFT' || readOnly) return;
    autosaveRef.current = setTimeout(runAutosave, AUTOSAVE_MS);
  }, [runAutosave, sheet, readOnly]);

  const updatePointValue = (id: string, testValue: string) => {
    if (!sheet || finalizingRef.current || readOnly) return;
    draft.cells = { ...draft.cells, [resultKey(PIECE_INDEX, id)]: testValue };
    showDraft(sheet);
    scheduleSave();
  };

  const resolveConflict = (keep: 'saved' | 'mine') => {
    if (!sheet || !conflict) return;
    draft.resolveConflict(conflict, keep);
    showConflict(null);
    showDraft(sheet);
    runAutosave();
  };

  const handleFinalize = async () => {
    if (!sheet || !editAccess.allowed || sheet.status !== 'DRAFT' || finalizingRef.current || conflictRef.current) return;
    finalizingRef.current = true;
    if (autosaveRef.current) clearTimeout(autosaveRef.current);
    setBusy(true);
    const othersChanged = othersChangedRef.current;
    try {
      await pendingAutosaveRef.current;
      if (conflictRef.current) return;
      await flushSave();
      if (othersChangedRef.current !== othersChanged) {
        setMessage('別の端末の値が入りました。確かめてから確定してください。');
        return;
      }
      const { sheet: finalized } = await finalizeSheet(sheet.id);
      setSheet(finalized);
      setMessage('確定しました。');
    } catch (e: unknown) {
      reportLock(e);
      if (readMeasurementSheetConflict(e)) return;
      const err = e as { response?: { data?: { message?: string } } };
      setMessage(err.response?.data?.message ?? '確定に失敗しました。');
    } finally {
      finalizingRef.current = false;
      setBusy(false);
    }
  };

  if (!sheetId) {
    return <p className="p-4 text-amber-200">記録表IDがありません。</p>;
  }

  if (sheet && !editAccess.allowed) {
    return (
      <div className="flex flex-col gap-3 p-4 text-white">
        <p className="text-sm text-amber-200">{editAccess.reason}</p>
        <Link
          to={`/kiosk/part-measurement/edit/${sheetId}`}
          className="text-sm font-semibold text-blue-200 underline"
        >
          表形式の測定画面を開く
        </Link>
      </div>
    );
  }

  if (sheet && !supportsDrawing) {
    return (
      <div className="flex flex-col gap-3 p-4 text-white">
        <p className="text-amber-200">この記録表は図面中心UIの対象外です（座標・上下限が未設定）。</p>
        <Link
          to={`/kiosk/part-measurement/edit/${sheetId}`}
          className="text-sm font-semibold text-blue-200 underline"
        >
          表形式の測定画面を開く
        </Link>
      </div>
    );
  }

  const contextBanner = isProduction ? (
    <p className="text-[0.98rem] text-emerald-200/90">図面付き本番記録です。保存・確定は通常の記録表 API で行います。</p>
  ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-2 text-white">
      {cards}
      {conflict ? (
        <MeasurementSheetConflictCard
          conflict={conflict}
          cells={draft.cells}
          quantityInput={draft.quantityInput}
          items={sheet?.template?.items ?? []}
          showPieceNumber={false}
          busy={busy}
          onResolve={resolveConflict}
        />
      ) : null}
      {contextBanner}
      <InspectionDrawingCreateHeaderBand
        centerSlot={
          drawingBlobUrl ? (
            <InspectionDrawingCanvasZoomControls
              enabled={Boolean(drawingBlobUrl)}
              onZoomIn={zoomIn}
              onZoomOut={zoomOut}
              onFitToView={fitToView}
            />
          ) : undefined
        }
        metadata={
          <>
            <p className="text-[1.3rem] font-semibold leading-snug">
              {sheet ? `${sheet.productNo} / ${sheet.fhincd}` : '読み込み中…'}
            </p>
            {sheet ? (
              <p className="text-sm text-white/75">
                {sheet.status}
                {sheet.employeeNameSnapshot ? ` / ${sheet.employeeNameSnapshot}` : ''}
              </p>
            ) : null}
          </>
        }
        toolbar={
          <div className="flex flex-wrap items-center gap-2">
            {lifecycleButton}
            <Button type="button" variant="secondary" onClick={() => void navigate(KIOSK_INSPECTION_DRAWING_LIBRARY_PATH)}>
              検査図面一覧
            </Button>
            {sheet?.status === 'DRAFT' && !locked && !conflict ? (
              <Button
                type="button"
                variant="primary"
                className={inspectionDrawingKioskDisabledButtonClass}
                onClick={() => void handleFinalize()}
                disabled={busy}
              >
                確定
              </Button>
            ) : null}
            {csvButton}
          </div>
        }
      />

      {message ? <p className="text-sm font-semibold text-amber-200">{message}</p> : null}
      {drawingLoadError ? <p className="text-sm text-red-300">{drawingLoadError}</p> : null}

      <div className="flex min-h-0 flex-1 flex-col gap-2 lg:flex-row">
        <div className={inspectionDrawingCanvasColumnClassName}>
          {drawingBlobUrl ? (
            <InspectionDrawingCanvas
              imageUrl={drawingBlobUrl}
              points={points}
              mode="test"
              zoom={zoom}
              fitGeneration={fitGeneration}
              selectedPointId={selectedPointId}
              onSelectPoint={setSelectedPointId}
              onAddPoint={() => {
                /* 記録画面では点追加不可 */
              }}
            />
          ) : (
            <p className="text-sm text-white/70">{busy ? '読み込み中…' : '図面を読み込み中…'}</p>
          )}
        </div>
        <aside className={inspectionDrawingSideAsideClassName}>
          <InspectionDrawingValuePanel
            point={selectedPoint}
            readOnly={busy || readOnly || sheet?.status !== 'DRAFT'}
            onValueChange={(v) => {
              if (!selectedPoint) return;
              updatePointValue(selectedPoint.id, v);
            }}
          />
        </aside>
      </div>
    </div>
  );
}
