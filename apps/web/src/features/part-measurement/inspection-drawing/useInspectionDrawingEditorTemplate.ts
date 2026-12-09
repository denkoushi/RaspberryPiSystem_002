import { useCallback, useEffect, useRef, useState } from 'react';

import {
  activatePartMeasurementTemplate,
  changeKioskInspectionDrawingTemplateProcessGroup,
  getKioskInspectionDrawingTemplate
} from '../../../api/client';
import { getApiErrorMessage } from '../../../api/errors';
import { mapTemplateFixedCountToFormString } from '../selfInspectionTemplateForm';

import { confirmInspectionDrawingChange } from './confirmInspectionDrawingChange';
import {
  buildInspectionDrawingCreateDirtySnapshot,
  normalizeInspectionDrawingProcessGroup,
  templateToCreateDraft
} from './inspectionDrawingCreateDraft';
import { mergeSavedInspectionDrawingPoints } from './inspectionDrawingCreateSave';
import { resolveVisualTemplateById } from './inspectionDrawingVisualLibraryHelpers';
import {
  parseInspectionDrawingProcessGroupFromSearch,
  parseInspectionDrawingSourceTemplateIdFromSearch,
  parseInspectionDrawingVisualTemplateIdFromSearch
} from './kioskInspectionDrawingRoutes';
import { templateItemToDrawingPoint } from './markerNumbering';
import { loadTabletDrawingVisual, readTabletInspectionDrawingData } from './tabletInspectionDrawingData';

import type {
  PartMeasurementProcessGroup,
  PartMeasurementTemplateDto,
  PartMeasurementVisualTemplateDto,
  SelfInspectionMode
} from '../types';
import type { DrawingOcrCandidateState } from './drawingOcrCandidateState';
import type {
  InspectionDrawingCreateDraftForm,
  InspectionDrawingCreateDirtySnapshot,
  InspectionDrawingSourceTemplateDraft,
  InspectionDrawingVisualSource
} from './inspectionDrawingCreateDraft';
import type { InspectionDrawingPoint } from './types';
import type { TabletDrawingForm } from './useTabletInspectionDrawingDraft';
import type { Dispatch, RefObject, SetStateAction } from 'react';

export function useInspectionDrawingEditorTemplate({
  clientKey,
  templateId,
  search,
  isEditing,
  tablet,
  template,
  processGroup,
  resetLocalPreview,
  originalDrawingPointsRef,
  onTemplateVersionChange,
  setTemplate,
  setTemplateName,
  setTemplateNameAutoMode,
  setFhincd,
  setFkojun,
  setResourceCd,
  setResourceCds,
  setGroupSaveMode,
  setProcessGroup,
  setPoints,
  setSelectedPointId,
  setOcrCandidatesByPointId,
  setServerDrawingPath,
  setSelfInspectionMode,
  setSelfInspectionFixedCount,
  setVisualSource,
  setSelectedVisualTemplateId,
  setSelectedVisualLabel,
  setSavedSnapshot,
  setSourceTemplateDraft,
  setBusy,
  setMessage
}: {
  clientKey: string | undefined;
  templateId: string | undefined;
  search: string;
  isEditing: boolean;
  tablet: boolean;
  template: PartMeasurementTemplateDto | null;
  processGroup: PartMeasurementProcessGroup;
  resetLocalPreview: () => void;
  originalDrawingPointsRef: RefObject<{ points: InspectionDrawingPoint[]; selectedPointId: string | null } | null>;
  onTemplateVersionChange: (id: string) => void;
  setTemplate: Dispatch<SetStateAction<PartMeasurementTemplateDto | null>>;
  setTemplateName: Dispatch<SetStateAction<string>>;
  setTemplateNameAutoMode: Dispatch<SetStateAction<boolean>>;
  setFhincd: Dispatch<SetStateAction<string>>;
  setFkojun: Dispatch<SetStateAction<string>>;
  setResourceCd: Dispatch<SetStateAction<string>>;
  setResourceCds: Dispatch<SetStateAction<string[]>>;
  setGroupSaveMode: Dispatch<SetStateAction<'group' | 'single'>>;
  setProcessGroup: Dispatch<SetStateAction<PartMeasurementProcessGroup>>;
  setPoints: Dispatch<SetStateAction<InspectionDrawingPoint[]>>;
  setSelectedPointId: Dispatch<SetStateAction<string | null>>;
  setOcrCandidatesByPointId: Dispatch<SetStateAction<Record<string, DrawingOcrCandidateState>>>;
  setServerDrawingPath: Dispatch<SetStateAction<string | null>>;
  setSelfInspectionMode: Dispatch<SetStateAction<SelfInspectionMode>>;
  setSelfInspectionFixedCount: Dispatch<SetStateAction<string>>;
  setVisualSource: Dispatch<SetStateAction<InspectionDrawingVisualSource>>;
  setSelectedVisualTemplateId: Dispatch<SetStateAction<string | null>>;
  setSelectedVisualLabel: Dispatch<SetStateAction<string | null>>;
  setSavedSnapshot: Dispatch<SetStateAction<InspectionDrawingCreateDirtySnapshot | null>>;
  setSourceTemplateDraft: Dispatch<SetStateAction<InspectionDrawingSourceTemplateDraft | null>>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setMessage: Dispatch<SetStateAction<string | null>>;
}) {
  const prevSourceTemplateIdRef = useRef<string | null>(null);
  const prevVisualFromSearchRef = useRef<{
    visualTemplateId: string;
    processGroup: PartMeasurementProcessGroup | null;
  } | null>(null);
  const savedRouteIdRef = useRef<string | null>(null);
  const [loadedTabletKey, setLoadedTabletKey] = useState<string>();
  const getTemplate = useCallback((id: string) => {
    const load = () => getKioskInspectionDrawingTemplate(id, clientKey);
    return tablet ? readTabletInspectionDrawingData(`template:${id}`, load) : load();
  }, [clientKey, tablet]);

  const applyLoadedTemplate = useCallback(
    (loaded: PartMeasurementTemplateDto, sentPoints?: InspectionDrawingPoint[]) => {
      const loadedProcessGroup = normalizeInspectionDrawingProcessGroup(loaded.processGroup);
      const loadedPoints = loaded.items.map((item) => templateItemToDrawingPoint(item));
      const loadedSelfInspectionFixedCount = mapTemplateFixedCountToFormString(
        loaded.selfInspectionMode,
        loaded.selfInspectionFixedCount,
        loaded.selfInspectionSampleSize
      );
      originalDrawingPointsRef.current = null;
      setTemplate(loaded);
      setTemplateName(loaded.name);
      setTemplateNameAutoMode(false);
      setFhincd(loaded.fhincd);
      setFkojun(loaded.fkojun ?? '');
      setResourceCd(loaded.resourceCd);
      setResourceCds([loaded.resourceCd]);
      setGroupSaveMode(loaded.siblingGroupId ? 'group' : 'single');
      setProcessGroup(loadedProcessGroup);
      if (sentPoints) {
        setPoints((current) => mergeSavedInspectionDrawingPoints(loaded.items, sentPoints, current));
      } else {
        setPoints(loadedPoints);
        setSelectedPointId(loaded.items[0]?.id ?? null);
        setOcrCandidatesByPointId({});
      }
      setServerDrawingPath(loaded.visualTemplate?.drawingImageRelativePath ?? null);
      setSelfInspectionMode(loaded.selfInspectionMode);
      setSelfInspectionFixedCount(loadedSelfInspectionFixedCount);
      if (loaded.visualTemplateId?.trim()) {
        setVisualSource('pickExisting');
        setSelectedVisualTemplateId(loaded.visualTemplateId);
        setSelectedVisualLabel(loaded.visualTemplate?.name ?? null);
      } else {
        setVisualSource('unselected');
        setSelectedVisualTemplateId(null);
        setSelectedVisualLabel(null);
      }
      setSavedSnapshot(
        buildInspectionDrawingCreateDirtySnapshot({
          templateName: loaded.name,
          fhincd: loaded.fhincd,
          resourceCds: [loaded.resourceCd],
          fkojun: loaded.fkojun,
          processGroup: loadedProcessGroup,
          visualSource: loaded.visualTemplateId?.trim() ? 'pickExisting' : 'unselected',
          visualTemplateId: loaded.visualTemplateId?.trim() ? loaded.visualTemplateId : null,
          uploadPending: false,
          selfInspectionMode: loaded.selfInspectionMode,
          selfInspectionFixedCount: loadedSelfInspectionFixedCount,
          groupSaveMode: loaded.siblingGroupId ? 'group' : 'single',
          points: loadedPoints
        })
      );
      resetLocalPreview();
    },
    [
      originalDrawingPointsRef,
      resetLocalPreview,
      setFhincd,
      setFkojun,
      setGroupSaveMode,
      setOcrCandidatesByPointId,
      setPoints,
      setProcessGroup,
      setResourceCd,
      setResourceCds,
      setSavedSnapshot,
      setSelectedPointId,
      setSelectedVisualLabel,
      setSelectedVisualTemplateId,
      setSelfInspectionFixedCount,
      setSelfInspectionMode,
      setServerDrawingPath,
      setTemplate,
      setTemplateName,
      setTemplateNameAutoMode,
      setVisualSource
    ]
  );

  const resetBlankCreateForm = useCallback(() => {
    setSourceTemplateDraft(null);
    setTemplateName('');
    setTemplateNameAutoMode(true);
    setFhincd('');
    setFkojun('');
    setResourceCd('');
    setResourceCds([]);
    setGroupSaveMode('single');
    setProcessGroup('cutting');
    setPoints([]);
    setSelectedPointId(null);
    setOcrCandidatesByPointId({});
    setSelfInspectionMode('full');
    setSelfInspectionFixedCount('');
    setVisualSource('unselected');
    setSelectedVisualTemplateId(null);
    setSelectedVisualLabel(null);
    setServerDrawingPath(null);
    setSavedSnapshot(null);
    resetLocalPreview();
  }, [
    resetLocalPreview,
    setFhincd,
    setFkojun,
    setGroupSaveMode,
    setOcrCandidatesByPointId,
    setPoints,
    setProcessGroup,
    setResourceCd,
    setResourceCds,
    setSavedSnapshot,
    setSelectedPointId,
    setSelectedVisualLabel,
    setSelectedVisualTemplateId,
    setSelfInspectionFixedCount,
    setSelfInspectionMode,
    setServerDrawingPath,
    setSourceTemplateDraft,
    setTemplateName,
    setTemplateNameAutoMode,
    setVisualSource
  ]);

  const applyCreateDraft = useCallback(
    (draft: InspectionDrawingCreateDraftForm) => {
      setSourceTemplateDraft(draft.sourceDraft);
      setTemplateNameAutoMode(true);
      setTemplateName('');
      setFhincd(draft.fhincd);
      setFkojun(draft.fkojun ?? '');
      setResourceCd(draft.resourceCd);
      setResourceCds([draft.resourceCd]);
      setProcessGroup(draft.processGroup);
      setPoints(draft.points);
      setSelectedPointId(draft.points[0]?.id ?? null);
      setOcrCandidatesByPointId({});
      setSelfInspectionMode(draft.selfInspectionMode);
      setSelfInspectionFixedCount(draft.selfInspectionFixedCount);
      setSavedSnapshot(null);
      if (draft.visualTemplateId && draft.drawingImageRelativePath) {
        setVisualSource('pickExisting');
        setSelectedVisualTemplateId(draft.visualTemplateId);
        setSelectedVisualLabel(draft.visualTemplateName);
        setServerDrawingPath(draft.drawingImageRelativePath);
        resetLocalPreview();
      } else {
        setVisualSource('unselected');
        setSelectedVisualTemplateId(null);
        setSelectedVisualLabel(null);
        setServerDrawingPath(null);
      }
    },
    [
      resetLocalPreview,
      setFhincd,
      setFkojun,
      setOcrCandidatesByPointId,
      setPoints,
      setProcessGroup,
      setResourceCd,
      setResourceCds,
      setSavedSnapshot,
      setSelectedPointId,
      setSelectedVisualLabel,
      setSelectedVisualTemplateId,
      setSelfInspectionFixedCount,
      setSelfInspectionMode,
      setServerDrawingPath,
      setSourceTemplateDraft,
      setTemplateName,
      setTemplateNameAutoMode,
      setVisualSource
    ]
  );

  const applyInitialVisualPick = useCallback(
    (visual: Pick<PartMeasurementVisualTemplateDto, 'id' | 'name' | 'drawingImageRelativePath'>) => {
      resetLocalPreview();
      setVisualSource('pickExisting');
      setSelectedVisualTemplateId(visual.id);
      setSelectedVisualLabel(visual.name);
      setServerDrawingPath(visual.drawingImageRelativePath);
      setOcrCandidatesByPointId({});
      setSavedSnapshot(null);
    },
    [
      resetLocalPreview,
      setOcrCandidatesByPointId,
      setSavedSnapshot,
      setSelectedVisualLabel,
      setSelectedVisualTemplateId,
      setServerDrawingPath,
      setVisualSource
    ]
  );

  useEffect(() => {
    const appliedId = savedRouteIdRef.current;
    savedRouteIdRef.current = null;
    if (!templateId || appliedId === templateId) return;
    setBusy(true);
    setMessage(null);
    let cancelled = false;
    void (async () => {
      try {
        const loaded = await getTemplate(templateId);
        if (!cancelled) applyLoadedTemplate(loaded);
      } catch (e: unknown) {
        if (!cancelled) setMessage(getApiErrorMessage(e, 'テンプレートの読み込みに失敗しました。', { responseMessageOnly: true }));
      } finally {
        if (!cancelled) {
          setBusy(false);
          if (tablet) setLoadedTabletKey(templateId);
        }
      }
    })();
    return () => { if (tablet) cancelled = true; };
  }, [applyLoadedTemplate, getTemplate, setBusy, setMessage, tablet, templateId]);

  useEffect(() => {
    if (isEditing) return;

    const sourceId = parseInspectionDrawingSourceTemplateIdFromSearch(search);
    const prevSourceId = prevSourceTemplateIdRef.current;
    prevSourceTemplateIdRef.current = sourceId;

    if (!sourceId) {
      if (prevSourceId) {
        resetBlankCreateForm();
        setMessage(null);
        setBusy(false);
      }
      return;
    }

    if (prevSourceId !== sourceId) {
      resetBlankCreateForm();
    }

    let cancelled = false;
    setBusy(true);
    setMessage(null);
    void (async () => {
      try {
        const loaded = await getTemplate(sourceId);
        if (cancelled) return;
        if (!loaded.isActive) {
          resetBlankCreateForm();
          setMessage('有効版のみ雛形にできます。履歴版は流用できません。');
          return;
        }
        applyCreateDraft(templateToCreateDraft(loaded));
      } catch (e: unknown) {
        if (cancelled) return;
        resetBlankCreateForm();
        setMessage(getApiErrorMessage(e, '雛形テンプレートの読み込みに失敗しました。', { responseMessageOnly: true }));
      } finally {
        if (!cancelled) {
          setBusy(false);
          if (tablet) setLoadedTabletKey(search);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [applyCreateDraft, getTemplate, isEditing, resetBlankCreateForm, search, setBusy, setMessage, tablet]);

  const sourceIdFromSearch = parseInspectionDrawingSourceTemplateIdFromSearch(search);
  const visualIdFromSearch = parseInspectionDrawingVisualTemplateIdFromSearch(search);
  const processGroupFromSearch = parseInspectionDrawingProcessGroupFromSearch(search);

  useEffect(() => {
    if (isEditing) return;

    if (sourceIdFromSearch) {
      prevVisualFromSearchRef.current = null;
      return;
    }

    const previous = prevVisualFromSearchRef.current;
    if (!visualIdFromSearch) {
      prevVisualFromSearchRef.current = null;
      if (previous) {
        resetBlankCreateForm();
        setMessage(null);
      }
      return;
    }

    if (!tablet && previous?.visualTemplateId === visualIdFromSearch && previous.processGroup === processGroupFromSearch) {
      return;
    }

    prevVisualFromSearchRef.current = { visualTemplateId: visualIdFromSearch, processGroup: processGroupFromSearch };
    resetBlankCreateForm();
    if (processGroupFromSearch) setProcessGroup(processGroupFromSearch);
    setMessage(null);

    let cancelled = false;
    void (async () => {
      try {
        const visual = await (tablet ? loadTabletDrawingVisual : resolveVisualTemplateById)(visualIdFromSearch, clientKey);
        if (cancelled) return;
        if (!visual) {
          setMessage('指定の図面が見つかりませんでした。');
          return;
        }
        applyInitialVisualPick(visual);
      } catch {
        if (!cancelled) {
          setMessage('図面の読み込みに失敗しました。');
        }
      } finally {
        if (!cancelled && tablet) setLoadedTabletKey(search);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    applyInitialVisualPick,
    clientKey,
    isEditing,
    processGroupFromSearch,
    resetBlankCreateForm,
    search,
    setMessage,
    setProcessGroup,
    sourceIdFromSearch,
    tablet,
    visualIdFromSearch
  ]);

  const handleActivate = async () => {
    if (!templateId) return;
    setBusy(true);
    setMessage(null);
    try {
      const activated = await activatePartMeasurementTemplate(templateId, clientKey);
      const loaded = await getKioskInspectionDrawingTemplate(activated.id, clientKey);
      applyLoadedTemplate(loaded);
      setMessage('有効版にしました。編集できます。');
      if (activated.id !== templateId) {
        onTemplateVersionChange(activated.id);
      }
    } catch (e: unknown) {
      setMessage(getApiErrorMessage(e, '有効化に失敗しました。', { responseMessageOnly: true }));
    } finally {
      setBusy(false);
    }
  };

  const handleLineageLockedProcessGroupChange = async (next: PartMeasurementProcessGroup) => {
    if (!templateId || !template) return;
    const current = template.processGroup ?? processGroup;
    if (next === current) return;

    const label = next === 'cutting' ? '切削' : '研削';
    if (
      !confirmInspectionDrawingChange(
        `工程を${label}へ変更します。この図面の全バージョン（兄弟グループ含む）に適用されます。よろしいですか？`
      )
    ) {
      return;
    }

    setBusy(true);
    setMessage(null);
    try {
      const updated = await changeKioskInspectionDrawingTemplateProcessGroup(
        templateId,
        { processGroup: next },
        clientKey
      );
      const updatedProcessGroup = normalizeInspectionDrawingProcessGroup(updated.processGroup);
      setTemplate(updated);
      setProcessGroup(updatedProcessGroup);
      setSavedSnapshot((current) => current && { ...current, processGroup: updatedProcessGroup });
      setMessage(`工程を${label}へ変更しました。`);
    } catch (e: unknown) {
      setMessage(getApiErrorMessage(e, '工程の変更に失敗しました。', { responseMessageOnly: true }));
    } finally {
      setBusy(false);
    }
  };

  const applySavedTemplate = (saved: PartMeasurementTemplateDto, sentPoints: InspectionDrawingPoint[]) => {
    if (saved.id !== templateId) savedRouteIdRef.current = saved.id;
    applyLoadedTemplate(saved, sentPoints);
  };

  const restoreTabletForm = (form: TabletDrawingForm) => {
    setFhincd(form.fhincd);
    setFkojun(form.fkojun);
    setProcessGroup(form.processGroup);
    setResourceCd(form.resourceCd);
    setResourceCds(form.resourceCds);
    setTemplateName(form.templateName);
    setTemplateNameAutoMode(form.templateNameAutoMode);
    setSelfInspectionMode(form.selfInspectionMode);
    setSelfInspectionFixedCount(form.selfInspectionFixedCount);
    setGroupSaveMode(form.groupSaveMode);
    setVisualSource(form.visualSource);
    setSelectedVisualTemplateId(form.selectedVisualTemplateId);
    setSelectedVisualLabel(form.selectedVisualLabel);
    setServerDrawingPath(form.serverDrawingPath);
    setSourceTemplateDraft(form.sourceTemplateDraft);
    setPoints(form.points);
    setSelectedPointId(form.selectedPointId);
  };

  const initialKey = templateId ?? (sourceIdFromSearch || visualIdFromSearch ? search : undefined);
  return { handleActivate, handleLineageLockedProcessGroupChange, applySavedTemplate, restoreTabletForm,
    tabletInitialized: initialKey === undefined || initialKey === loadedTabletKey };
}
