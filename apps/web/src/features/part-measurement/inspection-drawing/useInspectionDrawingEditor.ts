import {
  buildDefaultInspectionDrawingMeasurementLabelSettings,
  type InspectionDrawingMeasurementLabelSetting,
  rankPartMeasurementDrawingDimensionMapCandidates,
  serializeDrawingDimensionMapCandidate
} from '@raspi-system/shared-types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  addKioskInspectionDrawingTemplateResources,
  existsActivePartMeasurementTemplate,
  getResolvedClientKey,
  listActivePartMeasurementTemplateResourceCds,
  listInspectionDrawingMeasurementLabelSettings,
  listPartMeasurementVisualTemplates
} from '../../../api/client';
import { getApiErrorMessage } from '../../../api/errors';
import { useKioskProductionScheduleResources } from '../../../api/hooks';
import { formatResourceCdWithJapaneseNames } from '../../kiosk/leaderOrderBoard/formatResourceCdWithJapaneseNames';
import { usePartMeasurementDrawingBlobUrl } from '../usePartMeasurementDrawingBlobUrl';
import { usePartMeasurementDrawingLocalPreview } from '../usePartMeasurementDrawingLocalPreview';

import { confirmInspectionDrawingChange } from './confirmInspectionDrawingChange';
import { drawingCandidateInput } from './drawingOcrCandidateState';
import {
  inspectionDrawingCreateKeyCollisionMessage,
  isConfirmedInspectionDrawing,
  normalizeUniqueInspectionDrawingResourceCds,
  resolveInspectionDrawingCreateKeyCollision,
  type InspectionDrawingCreateDirtySnapshot,
  type InspectionDrawingSourceTemplateDraft,
  type InspectionDrawingVisualSource
} from './inspectionDrawingCreateDraft';
import { runInspectionDrawingCreateSave, type PendingDrawingSave } from './inspectionDrawingCreateSave';
import {
  inspectionDrawingBlobFetchPath,
  inspectionDrawingCanvasImageUrl,
  inspectionDrawingHasImageSource
} from './inspectionDrawingTemplateImageDisplay';
import { INSPECTION_DRAWING_VISUAL_PICKER_LIMIT } from './inspectionDrawingVisualLibraryConstants';
import { templateItemToDrawingPoint } from './markerNumbering';
import { loadTabletDrawingVisuals, readTabletInspectionDrawingData, useTabletDrawingImage } from './tabletInspectionDrawingData';
import { useInspectionDrawingDimensionModeReset } from './useInspectionDrawingDimensionModeReset';
import { useInspectionDrawingEditorOcr } from './useInspectionDrawingEditorOcr';
import { useInspectionDrawingEditorTemplate } from './useInspectionDrawingEditorTemplate';
import { useInspectionDrawingGuidedTrial } from './useInspectionDrawingGuidedTrial';
import { useInspectionDrawingPlacementProposals } from './useInspectionDrawingPlacementProposals';
import { useInspectionDrawingPointEditor } from './useInspectionDrawingPointEditor';
import { useInspectionDrawingSaveStatus } from './useInspectionDrawingSaveStatus';
import { useInspectionDrawingZoom } from './useInspectionDrawingZoom';
import { useTabletInspectionDrawingDraft } from './useTabletInspectionDrawingDraft';

import type {
  PartMeasurementProcessGroup,
  PartMeasurementTemplateDto,
  PartMeasurementVisualTemplateDto,
  SelfInspectionMode
} from '../types';
import type { DrawingOcrCandidateState } from './drawingOcrCandidateState';
import type { InspectionDrawingToolbarMode } from './InspectionDrawingCreateToolbar';
import type { InspectionDrawingPoint, InspectionDrawingUndoAction } from './types';
import type { MarkerSwapUndo } from './useInspectionDrawingPointEditor';

export function useInspectionDrawingEditor({
  templateId,
  search,
  drawingDisplayWidth,
  aiOpen, tabletDraftKey,
  onTemplateVersionChange,
  onUndoableAction
}: {
  templateId: string | undefined;
  search: string;
  drawingDisplayWidth: number;
  aiOpen?: boolean;
  tabletDraftKey?: string;
  onTemplateVersionChange: (id: string, message?: string) => void;
  onUndoableAction?: (action: InspectionDrawingUndoAction) => void;
}) {
  const clientKey = getResolvedClientKey();
  const resourcesQuery = useKioskProductionScheduleResources();
  const isEditing = Boolean(templateId);
  const tablet = tabletDraftKey !== undefined;

  const [processGroup, setProcessGroup] = useState<PartMeasurementProcessGroup>('cutting');
  const [fhincd, setFhincd] = useState('');
  const [fkojun, setFkojun] = useState('');
  const [resourceCd, setResourceCd] = useState('');
  const [resourceCds, setResourceCds] = useState<string[]>([]);
  const [templateName, setTemplateName] = useState('');
  const [templateNameAutoMode, setTemplateNameAutoMode] = useState(true);
  const [serverDrawingPath, setServerDrawingPath] = useState<string | null>(null);
  const [points, setPoints] = useState<InspectionDrawingPoint[]>([]);
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [markerSwapUndo, setMarkerSwapUndo] = useState<MarkerSwapUndo | null>(null);
  const [mode, setMode] = useState<InspectionDrawingToolbarMode>('place');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [template, setTemplate] = useState<PartMeasurementTemplateDto | null>(null);
  const [selfInspectionMode, setSelfInspectionMode] = useState<SelfInspectionMode>('full');
  const [selfInspectionFixedCount, setSelfInspectionFixedCount] = useState('');
  const [visualSource, setVisualSource] = useState<InspectionDrawingVisualSource>('unselected');
  const [selectedVisualTemplateId, setSelectedVisualTemplateId] = useState<string | null>(null);
  const [selectedVisualLabel, setSelectedVisualLabel] = useState<string | null>(null);
  const [sourceTemplateDraft, setSourceTemplateDraft] =
    useState<InspectionDrawingSourceTemplateDraft | null>(null);
  const [visuals, setVisuals] = useState<PartMeasurementVisualTemplateDto[]>([]);
  const [visualsLoading, setVisualsLoading] = useState(false);
  const [activeKeyExistsByResourceCd, setActiveKeyExistsByResourceCd] = useState<Record<string, boolean>>({});
  const [groupSaveMode, setGroupSaveMode] = useState<'group' | 'single'>('single');
  const [resourceAddBusy, setResourceAddBusy] = useState(false);
  const [measurementLabelSettings, setMeasurementLabelSettings] = useState<
    InspectionDrawingMeasurementLabelSetting[]
  >(() => buildDefaultInspectionDrawingMeasurementLabelSettings());
  const [savedSnapshot, setSavedSnapshot] =
    useState<InspectionDrawingCreateDirtySnapshot | null>(null);
  const { zoom, zoomIn, zoomOut, fitToView, resetZoom, fitGeneration, setZoomLevel } = useInspectionDrawingZoom();

  const {
    localPreviewUrl,
    saveFile,
    previewResolving,
    previewError,
    pendingPreviewFile,
    hasLocalRenderablePreview,
    hasPendingLocalSelection,
    selectFile,
    reset: resetLocalPreview
  } = usePartMeasurementDrawingLocalPreview(clientKey);

  const lineageLocked = isEditing;
  const readOnly = Boolean(lineageLocked && template && !template.isActive);
  const contentReadOnly = readOnly;

  const selectedPoint = useMemo(
    () => points.find((p) => p.id === selectedPointId) ?? null,
    [points, selectedPointId]
  );
  useInspectionDrawingDimensionModeReset(mode, setMode, selectedPoint);

  const resourceNameMap = useMemo(
    () => resourcesQuery.data?.resourceNameMap ?? {},
    [resourcesQuery.data?.resourceNameMap]
  );
  const resourceOptions = useMemo(() => {
    const unique = new Set(resourcesQuery.data?.resources ?? []);
    if (resourceCd.trim()) unique.add(resourceCd.trim());
    for (const cd of resourceCds) {
      if (cd.trim()) unique.add(cd.trim());
    }
    return [...unique].sort((a, b) => a.localeCompare(b, 'ja'));
  }, [resourceCd, resourceCds, resourcesQuery.data?.resources]);
  const resourceSelectOptions = useMemo(
    () =>
      resourceOptions.map((cd) => ({
        value: cd,
        label: formatResourceCdWithJapaneseNames(cd, resourceNameMap)
      })),
    [resourceNameMap, resourceOptions]
  );

  const selectedResourceCds = useMemo(
    () =>
      isEditing
        ? normalizeUniqueInspectionDrawingResourceCds(resourceCd.trim() ? [resourceCd] : [])
        : normalizeUniqueInspectionDrawingResourceCds(resourceCds),
    [isEditing, resourceCd, resourceCds]
  );

  const resourceCollisions = useMemo(() => {
    if (isEditing || !fhincd.trim()) return [];
    return selectedResourceCds.flatMap((cd) => {
      const collision = resolveInspectionDrawingCreateKeyCollision({
        fhincd,
        processGroup,
        fkojun,
        resourceCd: cd,
        sourceDraft: sourceTemplateDraft,
        activeExists: activeKeyExistsByResourceCd[cd] === true
      });
      return collision ? [{ cd, collision }] : [];
    });
  }, [activeKeyExistsByResourceCd, fhincd, fkojun, isEditing, processGroup, selectedResourceCds, sourceTemplateDraft]);
  const keyCollision = resourceCollisions[0]?.collision ?? null;
  const resourceChips = template?.isActive && template.siblingGroup?.activeResourceCds.length
    ? template.siblingGroup.activeResourceCds
    : selectedResourceCds;
  const loadConflictingResourceCds = useCallback(() => {
    const part = fhincd.trim();
    return part
      ? listActivePartMeasurementTemplateResourceCds({ fhincd: part, processGroup, fkojun })
      : Promise.resolve([]);
  }, [fhincd, fkojun, processGroup]);

  const keyCollisionMessage = keyCollision
    ? inspectionDrawingCreateKeyCollisionMessage(keyCollision)
    : null;

  const blobFetchPath = inspectionDrawingBlobFetchPath(serverDrawingPath, hasLocalRenderablePreview);
  const sharedImage = usePartMeasurementDrawingBlobUrl(tablet ? null : blobFetchPath, { displayWidth: drawingDisplayWidth });
  const tabletImage = useTabletDrawingImage(tablet ? blobFetchPath : null, drawingDisplayWidth);
  const { blobUrl: serverDrawingBlobUrl, error: drawingLoadError } = tablet ? tabletImage : sharedImage;

  const canvasImageUrl = inspectionDrawingCanvasImageUrl(localPreviewUrl, serverDrawingBlobUrl);
  const hasDrawingImage = inspectionDrawingHasImageSource(
    localPreviewUrl,
    serverDrawingPath,
    previewResolving
  );
  const visualTemplateIdForOcr =
    visualSource === 'pickExisting' && selectedVisualTemplateId?.trim()
      ? selectedVisualTemplateId
      : null;
  const showsConfirmedDrawing = isConfirmedInspectionDrawing({
    isEditing, template, sourceDraft: sourceTemplateDraft, visualTemplateId: visualTemplateIdForOcr, processGroup
  });
  const [restoredSession, setRestoredSession] = useState<InspectionDrawingPoint['placedDuring']>();
  const placement = useInspectionDrawingPlacementProposals({
    markersVisible: !tablet || Boolean(aiOpen && mode !== 'test'),
    savedRunId: showsConfirmedDrawing && isEditing ? template?.runId : undefined,
    restoredSession,
    visualTemplateId: visualTemplateIdForOcr, processGroup, clientKey, points, selectedPointId: selectedPoint?.id ?? null, onPointsChange: setPoints,
    enabled: Boolean(canvasImageUrl) && !contentReadOnly && mode !== 'guidedTrial' && !showsConfirmedDrawing,
    onSelectPoint: setSelectedPointId, onPlaceMode: () => setMode('place'), onUndoableAction
  });
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const load = () => listInspectionDrawingMeasurementLabelSettings(clientKey);
        const settings = await (tablet ? readTabletInspectionDrawingData('measurement-labels', load) : load());
        if (!cancelled) setMeasurementLabelSettings(settings);
      } catch {
        if (!cancelled) {
          setMeasurementLabelSettings(buildDefaultInspectionDrawingMeasurementLabelSettings());
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [clientKey, tablet]);

  const ocr = useInspectionDrawingEditorOcr(clientKey, visualTemplateIdForOcr);
  const { ocrCandidatesByPointId, setOcrCandidatesByPointId, visualOcrNotice } = ocr;
  const { localImage, localDimensions } = ocr;
  const { xRatio, yRatio, name, depthMode, calloutTipXRatio, calloutTipYRatio } = selectedPoint ?? {};
  const localOcrState = useMemo((): DrawingOcrCandidateState | undefined => {
    if (!localImage || !localDimensions || xRatio === undefined || yRatio === undefined || name === undefined) return undefined;
    const input = drawingCandidateInput({ xRatio, yRatio, name, depthMode, calloutTipXRatio, calloutTipYRatio });
    const candidates = rankPartMeasurementDrawingDimensionMapCandidates(
      { image: localImage, dimensions: localDimensions },
      { ...input, measurementLabelSettings: input.measurementLabel ? measurementLabelSettings : undefined }
    ).map(serializeDrawingDimensionMapCandidate);
    return { requestId: 0, loading: false, status: 'completed', candidates, error: null };
  }, [localImage, localDimensions, xRatio, yRatio, name, depthMode, calloutTipXRatio, calloutTipYRatio, measurementLabelSettings]);
  const selectedPointOcrState =
    localOcrState ?? (selectedPoint ? ocrCandidatesByPointId[selectedPoint.id] : undefined);

  const guidedTrial = useInspectionDrawingGuidedTrial({
    enabled: mode === 'guidedTrial',
    measurementLabelSettings,
    points,
    onPointsChange: setPoints,
    onSelectPointId: setSelectedPointId,
    hasDrawingReady: Boolean(canvasImageUrl),
    onZoomLevel: setZoomLevel
  });

  const {
    suggestedTemplateName, effectiveTemplateName, saveBlockedByPreview,
    saveDisabled, saveStatus, saveBlockLabel, hasUnsavedChanges
  } = useInspectionDrawingSaveStatus({
    busy, contentReadOnly, fhincd, fkojun, groupSaveMode, hasLocalRenderablePreview, hasPendingLocalSelection,
    isEditing, keyCollision, measurementLabelSettings, points, previewError, previewResolving, processGroup,
    resourceAddBusy, saveFile, savedSnapshot, selectedResourceCds, selectedVisualLabel, selectedVisualTemplateId,
    selfInspectionFixedCount, selfInspectionMode, template, templateName, visualSource
  });

  const drawingReplacePendingRef = useRef(false);
  const originalDrawingPointsRef = useRef<{ points: InspectionDrawingPoint[]; selectedPointId: string | null } | null>(null);
  const visualSearchRequestSeqRef = useRef(0);

  const handleTemplateNameChange = useCallback((value: string) => {
    setTemplateName(value);
    if (value.trim().length === 0) {
      setTemplateNameAutoMode(true);
    } else {
      setTemplateNameAutoMode(false);
    }
  }, []);

  const handleResourceCdsChange = useCallback((values: string[]) => {
    const normalized = normalizeUniqueInspectionDrawingResourceCds(values);
    setResourceCds(normalized);
    setResourceCd(normalized[0] ?? '');
  }, []);

  useEffect(() => {
    if (isEditing || !templateNameAutoMode) return;
    setTemplateName(suggestedTemplateName);
  }, [isEditing, suggestedTemplateName, templateNameAutoMode]);

  const clearPointsIfConfirmed = useCallback((): boolean => {
    if (points.length === 0) return true;
    return confirmInspectionDrawingChange(
      '図面を変更すると測定点がクリアされます。続行しますか？'
    );
  }, [points.length]);

  const applyPickExistingVisual = useCallback(
    (visual: PartMeasurementVisualTemplateDto): boolean => {
      if (selectedVisualTemplateId === visual.id) {
        setVisualSource('pickExisting');
        setSelectedVisualLabel(visual.name);
        setServerDrawingPath(visual.drawingImageRelativePath);
        return true;
      }
      if (!clearPointsIfConfirmed()) return false;
      resetLocalPreview();
      setVisualSource('pickExisting');
      setSelectedVisualTemplateId(visual.id);
      setSelectedVisualLabel(visual.name);
      setServerDrawingPath(visual.drawingImageRelativePath);
      setPoints([]);
      setSelectedPointId(null);
      setOcrCandidatesByPointId({});
      guidedTrial.resetTrialState();
      return true;
    },
    [clearPointsIfConfirmed, guidedTrial, resetLocalPreview, selectedVisualTemplateId, setOcrCandidatesByPointId]
  );

  const applyUploadVisual = useCallback(
    (file: File): boolean => {
      if (visualSource === 'pickExisting' || points.length > 0) {
        if (!clearPointsIfConfirmed()) return false;
      }
      setVisualSource('upload');
      setSelectedVisualTemplateId(null);
      setSelectedVisualLabel(null);
      setServerDrawingPath(null);
      setOcrCandidatesByPointId({});
      if (file && (points.length > 0 || visualSource === 'pickExisting')) {
        drawingReplacePendingRef.current = true;
      }
      selectFile(file);
      guidedTrial.resetTrialState();
      return true;
    },
    [clearPointsIfConfirmed, guidedTrial, points.length, selectFile, setOcrCandidatesByPointId, visualSource]
  );

  const loadVisualTemplates = useCallback(
    async (searchQuery?: string) => {
      const requestSeq = ++visualSearchRequestSeqRef.current;
      setVisualsLoading(true);
      try {
        const list = await (tablet ? loadTabletDrawingVisuals : listPartMeasurementVisualTemplates)(
          { q: searchQuery?.trim() || undefined, limit: INSPECTION_DRAWING_VISUAL_PICKER_LIMIT },
          clientKey
        );
        if (visualSearchRequestSeqRef.current === requestSeq) {
          setVisuals(list);
        }
      } catch {
        if (visualSearchRequestSeqRef.current === requestSeq) {
          setVisuals([]);
        }
      } finally {
        if (visualSearchRequestSeqRef.current === requestSeq) {
          setVisualsLoading(false);
        }
      }
    },
    [clientKey, tablet]
  );

  const { handleActivate, handleLineageLockedProcessGroupChange, applySavedTemplate, restoreTabletForm, tabletInitialized } =
    useInspectionDrawingEditorTemplate({
      clientKey, templateId, search, isEditing, tablet, template, processGroup, resetLocalPreview,
      originalDrawingPointsRef, onTemplateVersionChange,
      setTemplate, setTemplateName, setTemplateNameAutoMode, setFhincd, setFkojun, setResourceCd, setResourceCds,
      setGroupSaveMode, setProcessGroup, setPoints, setSelectedPointId, setOcrCandidatesByPointId,
      setServerDrawingPath, setSelfInspectionMode, setSelfInspectionFixedCount, setVisualSource,
      setSelectedVisualTemplateId, setSelectedVisualLabel, setSavedSnapshot, setSourceTemplateDraft, setBusy, setMessage
    });

  useEffect(() => {
    if (isEditing) {
      setActiveKeyExistsByResourceCd({});
      return;
    }
    const f = fhincd.trim();
    if (!f || selectedResourceCds.length === 0) {
      setActiveKeyExistsByResourceCd({});
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const entries = await Promise.all(
            selectedResourceCds.map(async (selectedResourceCd) => {
              const exists = await existsActivePartMeasurementTemplate(
                { fhincd: f, processGroup, resourceCd: selectedResourceCd, fkojun },
                clientKey
              );
              return [selectedResourceCd, exists] as const;
            })
          );
          if (!cancelled) {
            setActiveKeyExistsByResourceCd(Object.fromEntries(entries));
          }
        } catch {
          if (!cancelled) setActiveKeyExistsByResourceCd({});
        }
      })();
    }, 400);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [clientKey, fhincd, fkojun, isEditing, processGroup, selectedResourceCds]);

  useEffect(() => {
    resetZoom();
  }, [canvasImageUrl, resetZoom]);

  useEffect(() => {
    if (!drawingReplacePendingRef.current || !hasLocalRenderablePreview || !saveFile) return;
    drawingReplacePendingRef.current = false;
    setPoints([]);
    setSelectedPointId(null);
    setOcrCandidatesByPointId({});
    setMessage('図面を差し替えました。測定点を置き直してください。');
  }, [hasLocalRenderablePreview, saveFile, setOcrCandidatesByPointId]);

  useEffect(() => {
    if (isEditing && template && visualSource !== 'upload' && selectedVisualTemplateId === template.visualTemplateId) {
      originalDrawingPointsRef.current = { points, selectedPointId };
    }
  }, [isEditing, points, selectedPointId, selectedVisualTemplateId, template, visualSource]);

  useEffect(() => {
    if (!previewError) return;
    drawingReplacePendingRef.current = false;
    if (!isEditing || !template) return;

    resetLocalPreview();
    const original = originalDrawingPointsRef.current;
    setPoints(original?.points ?? template.items.map((item) => templateItemToDrawingPoint(item)));
    setSelectedPointId(original ? original.selectedPointId : template.items[0]?.id ?? null);
    setOcrCandidatesByPointId({});
    setMarkerSwapUndo(null);
    if (template.visualTemplateId?.trim() && template.visualTemplate) {
      setVisualSource('pickExisting');
      setSelectedVisualTemplateId(template.visualTemplateId);
      setSelectedVisualLabel(template.visualTemplate.name ?? null);
      setServerDrawingPath(template.visualTemplate.drawingImageRelativePath ?? null);
    } else {
      setVisualSource('unselected');
      setSelectedVisualTemplateId(null);
      setSelectedVisualLabel(null);
      setServerDrawingPath(null);
    }
    setMessage('図面のプレビュー変換に失敗しました。前の図面に戻しました。');
  }, [isEditing, previewError, resetLocalPreview, setOcrCandidatesByPointId, template]);

  const pointActions = useInspectionDrawingPointEditor({
    contentReadOnly, points, setPoints, selectedPointId, setSelectedPointId, selectedPoint,
    mode, setMode, markerSwapUndo, setMarkerSwapUndo, ocr, placement, guidedTrial, onUndoableAction
  });

  const submittedApprovals = useRef<(() => void) | null>(null);
  const tabletDraft = useTabletInspectionDrawingDraft({
    draftKey: tabletDraftKey, clientKey, initialized: tabletInitialized, template,
    form: {
      fhincd, fkojun, processGroup, resourceCd, resourceCds, templateName, templateNameAutoMode, selfInspectionMode,
      selfInspectionFixedCount, groupSaveMode, visualSource, selectedVisualTemplateId, selectedVisualLabel,
      serverDrawingPath, sourceTemplateDraft, points, selectedPointId, tracking: placement.tracking
    },
    restore: (form) => { setRestoredSession(form.tracking); restoreTabletForm(form); },
    onSaved: ({ saved, request, sentPoints }, newer) => {
      submittedApprovals.current?.();
      submittedApprovals.current = null;
      applySavedTemplate(saved, sentPoints ?? []);
      if (newer) restoreTabletForm(newer);
      onTemplateVersionChange(saved.id, request.message);
    }
  });

  const pendingSave = useRef<PendingDrawingSave | null>(null);
  const handleSave = () => runInspectionDrawingCreateSave({
    pendingSave,
    contentReadOnly, setMessage, keyCollision, keyCollisionMessage, saveBlockedByPreview, hasUnsavedChanges,
    fhincd, selectedResourceCds, effectiveTemplateName, points, measurementLabelSettings, selfInspectionMode,
    selfInspectionFixedCount, isEditing, visualSource, saveFile, selectedVisualTemplateId, previewError,
    hasLocalRenderablePreview, template, setBusy, clientKey, templateId, groupSaveMode, placement,
    applySavedTemplate, onTemplateVersionChange, processGroup, fkojun,
    submit: tablet ? async (request, sentPoints) => {
      submittedApprovals.current = () => placement.flushApprovals(sentPoints);
      await tabletDraft.submit(request, sentPoints);
    } : undefined
  });

  const handleAddResources = async (added: string[]) => {
    if (!isEditing) {
      handleResourceCdsChange([...selectedResourceCds, ...added]);
      return;
    }
    if (!template?.isActive) return;
    setResourceAddBusy(true);
    setMessage(null);
    try {
      const { group } = await addKioskInspectionDrawingTemplateResources(template.id, added);
      setTemplate((current) => current?.id === template.id
        ? { ...current, siblingGroupId: group.id, siblingGroup: group }
        : current);
      if (!template.siblingGroupId) {
        setGroupSaveMode('group');
        setSavedSnapshot((current) => current ? { ...current, groupSaveMode: 'group' } : current);
      }
      setMessage('資源を追加しました。保存済み最新版の内容をコピーしています。');
    } catch (e: unknown) {
      throw new Error(getApiErrorMessage(e, '資源追加に失敗しました。', { responseMessageOnly: true }));
    } finally {
      setResourceAddBusy(false);
    }
  };

  return {
    isEditing, lineageLocked, readOnly, contentReadOnly, template,
    busy: busy || !tabletDraft.ready || tabletDraft.sending,
    message, handleActivate, placement, guidedTrial,
    metadata: {
      fhincd,
      setFhincd,
      fkojun,
      setFkojun,
      processGroup,
      setProcessGroup,
      handleLineageLockedProcessGroupChange,
      templateName,
      handleTemplateNameChange,
      selfInspectionMode,
      setSelfInspectionMode,
      selfInspectionFixedCount,
      setSelfInspectionFixedCount
    },
    resources: {
      resourceChips,
      resourceSelectOptions,
      resourceNameMap,
      resourceCollisions,
      loadConflictingResourceCds,
      handleResourceCdsChange,
      selectedResourceCds,
      handleAddResources,
      resourceAddBusy
    },
    drawing: {
      visualSource,
      selectedVisualTemplateId,
      selectedVisualLabel,
      visuals,
      visualsLoading,
      applyPickExistingVisual,
      applyUploadVisual,
      loadVisualTemplates,
      canvasImageUrl,
      hasDrawingImage,
      drawingLoadError,
      previewError,
      previewResolving,
      pendingPreviewFile,
      visualOcrNotice
    },
    zoomControls: {
      zoom,
      zoomIn,
      zoomOut,
      fitToView,
      fitGeneration
    },
    pointEditor: {
      points,
      selectedPoint,
      selectedPointId,
      selectedPointOcrState,
      measurementLabelSettings,
      mode,
      setMode,
      ...pointActions
    },
    saving: {
      groupSaveMode,
      setGroupSaveMode,
      saveDisabled: saveDisabled || !tabletDraft.ready || tabletDraft.pending || tabletDraft.conflict || tabletDraft.sending,
      pending: tabletDraft.pending, feedback: tabletDraft.message,
      saveStatus,
      saveBlockLabel,
      hasUnsavedChanges,
      handleSave
    }
  };
}
