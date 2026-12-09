import { useMemo } from 'react';

import { buildSelfInspectionTemplateApiBody } from '../selfInspectionTemplateForm';

import {
  buildInspectionDrawingCreateDirtySnapshot,
  inspectionDrawingCreateDirtySnapshotsEqual,
  resolveInspectionDrawingCreateSaveBlockLabel,
  resolveInspectionDrawingCreateSaveBlockReason,
  resolveInspectionDrawingCreateSaveStatus,
  suggestInspectionDrawingTemplateName
} from './inspectionDrawingCreateDraft';
import { resolveInspectionDrawingPointSaveError, sortInspectionDrawingPointsByMarkerNo } from './markerNumbering';

import type { InspectionDrawingCreateDirtySnapshot } from './inspectionDrawingCreateDraft';
import type { InspectionDrawingCreateSaveContext } from './inspectionDrawingCreateSave';

export function useInspectionDrawingSaveStatus({
  busy,
  contentReadOnly,
  fhincd,
  fkojun,
  groupSaveMode,
  hasLocalRenderablePreview,
  hasPendingLocalSelection,
  isEditing,
  keyCollision,
  measurementLabelSettings,
  points,
  previewError,
  previewResolving,
  processGroup,
  resourceAddBusy,
  saveFile,
  savedSnapshot,
  selectedResourceCds,
  selectedVisualLabel,
  selectedVisualTemplateId,
  selfInspectionFixedCount,
  selfInspectionMode,
  template,
  templateName,
  visualSource
}: Pick<InspectionDrawingCreateSaveContext,
  | 'contentReadOnly' | 'fhincd' | 'fkojun' | 'groupSaveMode' | 'hasLocalRenderablePreview'
  | 'isEditing' | 'keyCollision' | 'measurementLabelSettings' | 'points' | 'previewError'
  | 'processGroup' | 'saveFile' | 'selectedResourceCds' | 'selectedVisualTemplateId'
  | 'selfInspectionFixedCount' | 'selfInspectionMode' | 'template' | 'visualSource'
> & {
  busy: boolean;
  hasPendingLocalSelection: boolean;
  previewResolving: boolean;
  resourceAddBusy: boolean;
  savedSnapshot: InspectionDrawingCreateDirtySnapshot | null;
  selectedVisualLabel: string | null;
  templateName: string;
}) {
  const saveBlockedByPreview =
    visualSource === 'upload' &&
    (previewResolving ||
      Boolean(previewError) ||
      !hasLocalRenderablePreview ||
      (hasPendingLocalSelection && !saveFile));

  const suggestedTemplateName = useMemo(
    () =>
      suggestInspectionDrawingTemplateName({
        visualTemplateName: selectedVisualLabel,
        fhincd
      }),
    [fhincd, selectedVisualLabel]
  );
  const effectiveTemplateName = useMemo(
    () => templateName.trim() || suggestedTemplateName || (fhincd.trim() ? `検査図面 ${fhincd.trim()}` : ''),
    [fhincd, suggestedTemplateName, templateName]
  );

  const hasSaveReadyDrawing =
    visualSource === 'pickExisting'
      ? Boolean(selectedVisualTemplateId?.trim())
      : visualSource === 'upload'
        ? Boolean(saveFile && hasLocalRenderablePreview && !previewError && !previewResolving)
        : Boolean(isEditing && template?.visualTemplateId?.trim());

  const invalidPointMessage = useMemo(() => {
    for (const pt of sortInspectionDrawingPointsByMarkerNo(points)) {
      if (!pt.name.trim()) return `${pt.markerNo}番: 名称未入力`;
      const pointError = resolveInspectionDrawingPointSaveError(pt, { measurementLabelSettings });
      if (pointError) return `${pt.markerNo}番: ${pointError}`;
    }
    return null;
  }, [measurementLabelSettings, points]);
  const pointsValid = points.length > 0 && invalidPointMessage === null;

  const selfInspectionPayloadPreview = useMemo(
    () => buildSelfInspectionTemplateApiBody(selfInspectionMode, selfInspectionFixedCount),
    [selfInspectionFixedCount, selfInspectionMode]
  );

  const saveBlockReason = resolveInspectionDrawingCreateSaveBlockReason({
    contentReadOnly,
    busy,
    fhincd,
    resourceCds: selectedResourceCds,
    hasDrawing: hasSaveReadyDrawing,
    pointCount: points.length,
    pointsValid,
    selfInspectionValid: !('error' in selfInspectionPayloadPreview),
    keyCollision,
    saveBlockedByPreview
  });

  const saveBlockLabel = saveBlockReason
    ? resolveInspectionDrawingCreateSaveBlockLabel(
        saveBlockReason,
        saveBlockReason === 'invalid_points'
          ? invalidPointMessage
          : 'error' in selfInspectionPayloadPreview
            ? selfInspectionPayloadPreview.error
            : null
      )
    : null;

  const snapshotVisualTemplateId =
    visualSource === 'pickExisting'
      ? selectedVisualTemplateId
      : visualSource === 'unselected'
        ? template?.visualTemplateId ?? null
        : null;
  const currentSnapshot = useMemo(
    () =>
      buildInspectionDrawingCreateDirtySnapshot({
        templateName: effectiveTemplateName,
        fhincd,
        resourceCds: selectedResourceCds,
        fkojun,
        processGroup,
        visualSource,
        visualTemplateId: snapshotVisualTemplateId,
        uploadPending: visualSource === 'upload' && Boolean(saveFile || hasPendingLocalSelection),
        selfInspectionMode,
        selfInspectionFixedCount,
        groupSaveMode,
        points
      }),
    [
      effectiveTemplateName,
      fhincd,
      fkojun,
      groupSaveMode,
      hasPendingLocalSelection,
      points,
      processGroup,
      saveFile,
      selectedResourceCds,
      selfInspectionFixedCount,
      selfInspectionMode,
      snapshotVisualTemplateId,
      visualSource
    ]
  );
  const hasNewDraftContent =
    effectiveTemplateName.trim().length > 0 ||
    fhincd.trim().length > 0 ||
    fkojun.trim().length > 0 ||
    selectedResourceCds.length > 0 ||
    points.length > 0 ||
    Boolean(snapshotVisualTemplateId) ||
    visualSource !== 'unselected' ||
    selfInspectionMode !== 'full' ||
    selfInspectionFixedCount.trim().length > 0;
  const hasUnsavedChanges = savedSnapshot
    ? !inspectionDrawingCreateDirtySnapshotsEqual(savedSnapshot, currentSnapshot)
    : hasNewDraftContent;
  const saveStatus = resolveInspectionDrawingCreateSaveStatus({
    contentReadOnly,
    busy,
    saveBlockReason,
    dirty: hasUnsavedChanges
  });

  const saveDisabled = saveBlockReason !== null || !hasUnsavedChanges || resourceAddBusy;

  return {
    suggestedTemplateName,
    effectiveTemplateName,
    saveBlockedByPreview,
    saveDisabled,
    saveStatus,
    saveBlockLabel,
    hasUnsavedChanges
  };
}
