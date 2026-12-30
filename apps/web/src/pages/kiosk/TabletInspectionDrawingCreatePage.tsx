import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';

import { invButtonGo, invSeg } from '../../features/kiosk/inventory/inventoryUi';
import { createHaizenClientRecordId } from '../../features/mobile-placement/haizen/offline/haizenOfflineQueueStore';
import { confirmInspectionDrawingChange } from '../../features/part-measurement/inspection-drawing/confirmInspectionDrawingChange';
import { inspectionDrawingPointHasCalloutTip } from '../../features/part-measurement/inspection-drawing/inspectionDrawingCalloutTip';
import { sortInspectionDrawingPointsByMarkerNo } from '../../features/part-measurement/inspection-drawing/markerNumbering';
import { TabletInspectionDrawingCanvas } from '../../features/part-measurement/inspection-drawing/TabletInspectionDrawingCanvas';
import { TabletInspectionDrawingMetadata } from '../../features/part-measurement/inspection-drawing/TabletInspectionDrawingMetadata';
import { TabletInspectionDrawingPointControls } from '../../features/part-measurement/inspection-drawing/TabletInspectionDrawingPointControls';
import { TabletInspectionDrawingPointStrip } from '../../features/part-measurement/inspection-drawing/TabletInspectionDrawingPointStrip';
import { TABLET_INSPECTION_DRAWING_LIBRARY_PATH, tabletEditorPaths, useTabletDrawingRotation } from '../../features/part-measurement/inspection-drawing/tabletInspectionDrawingRoutes';
import { tabletAction, tabletVersion } from '../../features/part-measurement/inspection-drawing/tabletInspectionDrawingUi';
import { useInspectionDrawingEditor } from '../../features/part-measurement/inspection-drawing/useInspectionDrawingEditor';
import { useInspectionDrawingUnsavedChangesGuard } from '../../features/part-measurement/inspection-drawing/useInspectionDrawingUnsavedChangesGuard';
import { TabletDrawingRecoveryContext } from '../../features/part-measurement/inspection-drawing/useTabletInspectionDrawingDraft';
import { showTouchPress } from '../../features/part-measurement/touchPress';
import { KIOSK_DRAWING_EDITOR_DISPLAY_WIDTH } from '../../features/part-measurement/usePartMeasurementDrawingBlobUrl';
import { useMediaQuery } from '../../hooks/useMediaQuery';

import type { InspectionDrawingPoint, InspectionDrawingUndoAction } from '../../features/part-measurement/inspection-drawing/types';

const layout = {
  portrait: 'grid-rows-[56px_minmax(0,1fr)_auto_auto] [grid-template-areas:"header"_"drawing"_"points"_"controls"]',
  landscape: 'grid-cols-[minmax(0,5fr)_minmax(0,3fr)] grid-rows-[56px_minmax(0,1fr)_auto] [grid-template-areas:"header_header"_"drawing_points"_"drawing_controls"]'
};

export default function TabletInspectionDrawingCreatePage() {
  const { templateId } = useParams<{ templateId: string }>();
  const { search, state } = useLocation();
  const navigate = useNavigate();
  const [newDraftId] = useState(createHaizenClientRecordId);
  const [reload, setReload] = useState(0);
  const [conflict, setConflict] = useState(false);
  const action = useRef<((keepDraft: boolean) => void) | null>(null);
  const onRecovered = useCallback((id: string) => {
    if (id === templateId) setReload((value) => value + 1);
    else void navigate(tabletEditorPaths.edit(id), { replace: true });
  }, [navigate, templateId]);
  const recovery = useMemo(() => ({ action, setConflict, onRecovered }), [onRecovered]);
  const params = new URLSearchParams(search);
  const idInUrl = params.get('draftId');
  params.delete('draftId');
  const editorSearch = params.toString();
  useTabletDrawingRotation();
  useEffect(() => {
    if (templateId || idInUrl) return;
    const next = new URLSearchParams(search);
    next.set('draftId', newDraftId);
    void navigate({ search: next.toString() }, { replace: true });
  }, [idInUrl, navigate, newDraftId, search, templateId]);
  const draftKey = templateId ? `template:${templateId}` : `new:${idInUrl ?? newDraftId}`;
  return <TabletDrawingRecoveryContext.Provider value={recovery}>
    <TabletEditor key={`${draftKey}:${reload}`} draftKey={draftKey} templateId={templateId}
      search={editorSearch ? `?${editorSearch}` : ''} savedMessage={(state as { savedMessage?: string } | null)?.savedMessage}
      conflict={conflict} recover={(keepDraft) => action.current?.(keepDraft)} />
  </TabletDrawingRecoveryContext.Provider>;
}

function TabletEditor({ templateId, search, draftKey, savedMessage, conflict, recover }: {
  templateId: string | undefined; search: string; draftKey: string; savedMessage?: string;
  conflict: boolean; recover: (keepDraft: boolean) => void;
}) {
  const navigate = useNavigate();
  const landscape = useMediaQuery('(orientation: landscape)');
  const [metadataOpen, setMetadataOpen] = useState(!templateId);
  const [moreOpen, setMoreOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [swappingPointId, setSwappingPointId] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ pointId: string; imageUrl: string | null } | null>(null);
  const [undoAction, setUndoAction] = useState<InspectionDrawingUndoAction | null>(null);
  const pendingUndo = useRef<InspectionDrawingUndoAction | null>(null);
  const finishUndo = useCallback(() => {
    const action = pendingUndo.current;
    if (!action) return;
    pendingUndo.current = null;
    setUndoAction(null);
    action.commit?.();
  }, []);
  // Leaving right after the operation, without another press, also ends the chance to undo it.
  useEffect(() => {
    window.addEventListener('pagehide', finishUndo);
    return () => {
      window.removeEventListener('pagehide', finishUndo);
      finishUndo();
    };
  }, [finishUndo]);
  const editor = useInspectionDrawingEditor({
    templateId,
    search,
    tabletDraftKey: draftKey,
    aiOpen,
    drawingDisplayWidth: KIOSK_DRAWING_EDITOR_DISPLAY_WIDTH,
    onTemplateVersionChange: (id, result) => {
      if (id !== templateId) void navigate(tabletEditorPaths.edit(id), { replace: true, state: { savedMessage: result } });
    },
    onUndoableAction: (action) => {
      finishUndo();
      pendingUndo.current = action;
      setUndoAction(action);
    }
  });
  const { template, metadata, busy, contentReadOnly, message, placement, guidedTrial, drawing, pointEditor, saving, zoomControls } = editor;
  useInspectionDrawingUnsavedChangesGuard(!contentReadOnly && saving.hasUnsavedChanges);
  const { mode, selectedPoint, selectedPointId, setMode } = pointEditor;
  const points = useMemo(() => sortInspectionDrawingPointsByMarkerNo(pointEditor.points), [pointEditor.points]);
  const swapping = swappingPointId !== null && swappingPointId === selectedPointId;
  const dimension = mode === 'dimX' || mode === 'dimY';
  const showAi = aiOpen && !contentReadOnly && mode !== 'test' && mode !== 'guidedTrial';
  const disabled = contentReadOnly || busy;

  const selectPoint = (point: InspectionDrawingPoint) => {
    finishUndo();
    if (swapping && point.id !== selectedPointId) {
      pointEditor.swapSelectedMarkerNo(point.markerNo);
    } else {
      pointEditor.handleSelectPointFromList(point.id);
      if (mode !== 'guidedTrial') setFocusRequest({ pointId: point.id, imageUrl: drawing.canvasImageUrl });
    }
    setAiOpen(false);
    setSwappingPointId(null);
  };
  const selectNextPoint = () => {
    const next = points[points.findIndex((point) => point.id === selectedPointId) + 1];
    if (!next) return false;
    selectPoint(next);
    return true;
  };
  const changeMode = (next: typeof mode) => {
    setMode(next);
    if (next === 'guidedTrial') setFocusRequest(null);
    placement.setTab('confirmed');
    setAiOpen(false);
    setSwappingPointId(null);
    setMoreOpen(false);
  };

  return (
    <main className={`relative grid h-dvh min-h-0 overflow-hidden bg-inv-bg text-inv-text [color-scheme:dark] ${layout[landscape ? 'landscape' : 'portrait']}`}
      aria-label="検査図面テンプレート"
      onClickCapture={(event) => {
        if (!(event.target instanceof Element)) return;
        const control = event.target.closest('button, a, input, select, label');
        if (control && !control.closest('[data-keeps-undo]')) finishUndo();
        if (moreOpen && !event.target.closest('[data-editor-more]')) setMoreOpen(false);
      }}
      onChangeCapture={finishUndo}
      // テンキーの数字は触れた瞬間に入るので、「元に戻す」はその前に終わらせる(click が来ない押し方だと「元に戻す」が残り、押すと入れた数字まで消えるため)。
      onPointerDownCapture={(event) => {
        if ((event.target as Element).closest('[aria-label="数字キー"]')) finishUndo();
      }}>
      <header onPointerDown={showTouchPress} className="flex min-w-0 items-center gap-2 border-b border-inv-line bg-inv-s1 px-2 [grid-area:header]">
        <Link to={TABLET_INSPECTION_DRAWING_LIBRARY_PATH} replace className={`${tabletAction} !px-0`} aria-label="一覧へ戻る">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
            <path d="M15 5l-7 7 7 7" />
          </svg>
        </Link>
        <button type="button" className="flex min-h-12 min-w-0 flex-1 items-center gap-2 rounded-lg border border-inv-line2 bg-inv-bg px-2.5 text-left text-[15px]"
          aria-label="品番・工程・図面・資源を開く" aria-haspopup="dialog" onClick={() => setMetadataOpen(true)}>
          <b className="truncate">{metadata.fhincd || '品番未入力'}</b>
          {template && <span className={tabletVersion}>v{template.version} {template.isActive ? '有効' : '履歴'}</span>}
        </button>
        <div className="flex shrink-0 gap-1 rounded-xl bg-inv-bg p-0.5" role="group" aria-label="置くもの">
          {([['place', '丸数字'], ['callout', '矢視'], ['dimX', '寸法']] as const).map(([value, label]) => {
            const pressed = value === 'dimX' ? dimension : mode === value;
            const unavailable = value === 'callout' ? !selectedPoint
              : value === 'dimX' && (!selectedPoint || !inspectionDrawingPointHasCalloutTip(selectedPoint));
            return (
              <button type="button" key={value} aria-pressed={pressed} className={`${invSeg(pressed)} min-h-12 !px-2.5`}
                disabled={disabled || !drawing.canvasImageUrl || unavailable} onClick={() => changeMode(value)}>{label}</button>
            );
          })}
        </div>
        {dimension && (
          <div className="flex shrink-0 gap-1 rounded-xl bg-inv-bg p-0.5" role="group" aria-label="寸法の向き">
            {([['dimX', 'X'], ['dimY', 'Y']] as const).map(([value, label]) => (
              <button type="button" key={value} className={`${invSeg(mode === value)} min-h-12 !min-w-12 !px-0`}
                aria-pressed={mode === value} disabled={disabled} onClick={() => setMode(value)}>{label}</button>
            ))}
          </div>
        )}
        <button type="button" className={`${tabletAction} !px-2.5 ${showAi ? '!border-rose-400 !bg-rose-700' : ''}`}
          aria-pressed={showAi} disabled={disabled || !drawing.canvasImageUrl || mode === 'guidedTrial'}
          onClick={() => {
            setSwappingPointId(null);
            if (showAi) placement.setTab('confirmed');
            else if (mode === 'test') setMode('place');
            setAiOpen(!showAi);
          }}>AI案 {placement.proposals.length + placement.unplaced.length}</button>
        <div className="relative" data-editor-more
          onKeyDown={(event) => { if (event.key === 'Escape') setMoreOpen(false); }}>
          <button type="button" className={`${tabletAction} !px-0`} aria-label="その他" aria-expanded={moreOpen}
            onClick={() => setMoreOpen(!moreOpen)}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
            </svg>
          </button>
          {moreOpen && (
            <div className="absolute right-0 top-full z-30 mt-1 flex w-[200px] flex-col gap-1 rounded-xl border border-inv-line2 bg-inv-s1 p-1.5">
              <button type="button" className={tabletAction} disabled={!drawing.canvasImageUrl || !points.length || busy}
                onClick={() => changeMode('test')}>テスト入力</button>
              <button type="button" className={tabletAction} disabled={disabled || !drawing.canvasImageUrl || !points.length}
                onClick={() => changeMode('guidedTrial')}>ガイド試行</button>
              <button type="button" className={`${tabletAction} !text-rose-200`} disabled={disabled || !points.length}
                onClick={() => { setMoreOpen(false); pointEditor.removeAllPoints(); }}>全削除</button>
              <button type="button" className={tabletAction} onClick={() => setMoreOpen(false)}>取消</button>
            </div>
          )}
        </div>
        <div className="relative shrink-0">
          <button type="button" className={`${invButtonGo} min-h-12 px-5`} disabled={saving.saveDisabled}
            title={saving.saveBlockLabel ?? undefined} onClick={() => void saving.handleSave()}>
            {busy ? '保存中…' : '保存'}
          </button>
          {(saving.pending || saving.feedback || savedMessage || conflict) && (
            <div role="status" className="absolute right-0 top-full z-30 mt-1 w-max max-w-[min(22rem,90vw)] rounded-lg border border-inv-line2 bg-inv-s2 px-3 py-2 text-sm">
              {saving.pending && <b className="text-amber-300">未送信</b>}
              {(saving.feedback || (!saving.pending && savedMessage)) && <div>{saving.feedback ?? savedMessage}</div>}
              {conflict && <div className="mt-1 flex flex-wrap gap-1">
                <button type="button" className={tabletAction} disabled={busy || editor.resources.resourceAddBusy}
                  onClick={() => recover(true)}>最新に載せ替え</button>
                <button type="button" className={tabletAction} disabled={busy || editor.resources.resourceAddBusy}
                  onClick={() => { if (confirmInspectionDrawingChange('下書きを捨てますか？')) recover(false); }}>下書きを捨てる</button>
              </div>}
            </div>
          )}
        </div>
      </header>

      <div className="relative flex min-h-0 min-w-0 flex-col overflow-hidden [grid-area:drawing]" data-keeps-undo>
        {drawing.canvasImageUrl ? (
          <TabletInspectionDrawingCanvas key={drawing.canvasImageUrl} imageUrl={drawing.canvasImageUrl} points={pointEditor.points}
            measurementLabelSettings={pointEditor.measurementLabelSettings}
            proposalMarkers={showAi ? placement.proposals : undefined} selectedProposalId={placement.selectedProposalId}
            mode={mode === 'guidedTrial' ? 'test' : mode} fitGeneration={zoomControls.fitGeneration}
            focusRequest={mode === 'guidedTrial' ? guidedTrial.focusRequest
              : focusRequest?.imageUrl === drawing.canvasImageUrl ? focusRequest : null}
            selectedPointId={selectedPointId} onSelectPoint={(id) => {
              const point = pointEditor.points.find((item) => item.id === id);
              if (point) selectPoint(point);
            }}
            onSelectProposal={(id) => { finishUndo(); placement.selectProposal(id); }}
            onProposalMove={disabled ? undefined : (id, position) => { finishUndo(); placement.moveProposal(id, position); }}
            onAddPoint={disabled || !pointEditor.addPoint ? undefined : (x, y) => {
              finishUndo();
              pointEditor.addPoint?.(x, y);
              if (!placement.armedId) setAiOpen(false);
              setSwappingPointId(null);
            }}
            onPointChange={disabled || swapping ? undefined : (id, patch) => { finishUndo(); pointEditor.handlePointChange(id, patch); }}
            onSetCalloutTip={disabled || !pointEditor.setCalloutTip ? undefined : (x, y) => {
              finishUndo();
              pointEditor.setCalloutTip?.(x, y);
            }}
            onCalloutDimsChange={disabled || !pointEditor.changeCalloutDims ? undefined : (id, dims) => {
              finishUndo();
              pointEditor.changeCalloutDims?.(id, dims);
            }}
            onCalloutDimsAdjust={disabled || !pointEditor.adjustCalloutDims ? undefined : (id, dims) => {
              finishUndo();
              pointEditor.adjustCalloutDims?.(id, dims);
            }} />
        ) : (
          <div className="grid flex-1 place-items-center text-inv-muted">
            {drawing.hasDrawingImage && !drawing.drawingLoadError ? '図面を読み込み中…' : '図面を選ぶとここに表示されます'}
          </div>
        )}
        <button type="button" onPointerDown={showTouchPress} className={`${tabletAction} absolute bottom-2 right-2 z-30 !px-0`}
          aria-label="全体を表示" disabled={!drawing.canvasImageUrl} onClick={() => { finishUndo(); zoomControls.fitToView(); }}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
            <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
          </svg>
        </button>
      </div>

      <div className="flex min-h-0 flex-col [grid-area:points] landscape:border-l landscape:border-inv-line">
        <TabletInspectionDrawingPointStrip points={points} selectedPointId={selectedPointId} placement={placement}
          showAi={showAi} swapping={swapping} disabled={disabled} onSelectPoint={selectPoint} />
      </div>
      <div onPointerDown={showTouchPress} className="[grid-area:controls] landscape:border-l landscape:border-inv-line">
        <TabletInspectionDrawingPointControls key={selectedPointId} editor={editor} landscape={landscape}
          swapping={swapping} onToggleSwap={() => { setAiOpen(false); setSwappingPointId(swapping ? null : selectedPointId); }}
          onNextPoint={selectNextPoint} />
      </div>

      <TabletInspectionDrawingMetadata editor={editor} open={metadataOpen} landscape={landscape}
        conflict={conflict} onClose={() => setMetadataOpen(false)} />
      {(undoAction || message || drawing.drawingLoadError) && (
        <div role="status" className="absolute left-1/2 top-[66px] z-40 flex min-h-12 w-max max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-2 rounded-xl border border-inv-line2 bg-inv-s2 px-3 text-[15px]">
          {undoAction?.message ?? drawing.drawingLoadError ?? message}
          {undoAction && (
            <button type="button" className={tabletAction} data-keeps-undo onClick={() => {
              pendingUndo.current = null;
              setUndoAction(null);
              undoAction.undo();
            }}>元に戻す</button>
          )}
        </div>
      )}
    </main>
  );
}
