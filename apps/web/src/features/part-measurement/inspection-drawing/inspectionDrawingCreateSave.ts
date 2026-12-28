import axios from 'axios';

import {
  createKioskInspectionDrawingTemplateGroup,
  createPartMeasurementTemplate,
  createPartMeasurementVisualTemplate,
  deleteUnusedPartMeasurementVisualTemplate,
  reviseKioskInspectionDrawingTemplate,
  reviseKioskInspectionDrawingTemplateGroup
} from '../../../api/client';
import { getApiErrorMessage } from '../../../api/errors';
import { isRetryableHttpError } from '../../../lib/retryable-http-error';
import { createHaizenClientRecordId } from '../../mobile-placement/haizen/offline/haizenOfflineQueueStore';
import { buildSelfInspectionTemplateApiBody } from '../selfInspectionTemplateForm';

import {
  drawingPointToTemplateItemInput,
  resolveInspectionDrawingPointSaveError,
  sortInspectionDrawingPointsByMarkerNo,
  templateItemToDrawingPoint
} from './markerNumbering';

import type { getResolvedClientKey } from '../../../api/client';
import type {
  PartMeasurementProcessGroup,
  PartMeasurementTemplateDto,
  SelfInspectionMode
} from '../types';
import type { usePartMeasurementDrawingLocalPreview } from '../usePartMeasurementDrawingLocalPreview';
import type {
  InspectionDrawingVisualSource,
  resolveInspectionDrawingCreateKeyCollisionForResources
} from './inspectionDrawingCreateDraft';
import type { InspectionDrawingPoint } from './types';
import type { useInspectionDrawingPlacementProposals } from './useInspectionDrawingPlacementProposals';
import type { InspectionDrawingMeasurementLabelSetting } from '@raspi-system/shared-types';
import type { Dispatch, SetStateAction } from 'react';

/** 返事が来ないときに保存をあきらめる時間。圏外の判定(15秒)の2倍 */
const SAVE_TIMEOUT_MS = 30_000;

export type PendingDrawingSave = {
  content: string;
  saveId: string;
  upload?: { file: File; name: string; id: string; cleanupToken: string };
};

export type InspectionDrawingCreateSaveContext = {
  pendingSave: { current: PendingDrawingSave | null };
  contentReadOnly: boolean;
  setMessage: Dispatch<SetStateAction<string | null>>;
  keyCollision: ReturnType<typeof resolveInspectionDrawingCreateKeyCollisionForResources>;
  keyCollisionMessage: string | null;
  saveBlockedByPreview: boolean;
  hasUnsavedChanges: boolean;
  fhincd: string;
  selectedResourceCds: string[];
  effectiveTemplateName: string;
  points: InspectionDrawingPoint[];
  measurementLabelSettings: InspectionDrawingMeasurementLabelSetting[];
  selfInspectionMode: SelfInspectionMode;
  selfInspectionFixedCount: string;
  isEditing: boolean;
  visualSource: InspectionDrawingVisualSource;
  saveFile: ReturnType<typeof usePartMeasurementDrawingLocalPreview>['saveFile'];
  selectedVisualTemplateId: string | null;
  previewError: ReturnType<typeof usePartMeasurementDrawingLocalPreview>['previewError'];
  hasLocalRenderablePreview: boolean;
  template: PartMeasurementTemplateDto | null;
  setBusy: Dispatch<SetStateAction<boolean>>;
  clientKey: ReturnType<typeof getResolvedClientKey>;
  templateId: string | undefined;
  groupSaveMode: 'group' | 'single';
  placement: ReturnType<typeof useInspectionDrawingPlacementProposals>;
  applySavedTemplate: (t: PartMeasurementTemplateDto, sentPoints: InspectionDrawingPoint[]) => void;
  onTemplateVersionChange: (id: string) => void;
  processGroup: PartMeasurementProcessGroup;
  fkojun: string;
  submit?: (request: InspectionDrawingSaveRequest, sentPoints: InspectionDrawingPoint[]) => Promise<void>;
};

export type InspectionDrawingSaveRequest = { message: string } & (
  | { kind: 'revise'; id: string; body: Parameters<typeof reviseKioskInspectionDrawingTemplate>[1] }
  | { kind: 'reviseGroup'; id: string; resourceCd: string; body: Parameters<typeof reviseKioskInspectionDrawingTemplateGroup>[1] }
  | { kind: 'create'; body: Parameters<typeof createPartMeasurementTemplate>[0] }
  | { kind: 'createGroup'; body: Parameters<typeof createKioskInspectionDrawingTemplateGroup>[0] }
);

export async function sendInspectionDrawingSave(request: InspectionDrawingSaveRequest, clientKey?: string, signal?: AbortSignal) {
  const abort: [AbortSignal?] = signal ? [signal] : [];
  switch (request.kind) {
    case 'revise':
      return reviseKioskInspectionDrawingTemplate(request.id, request.body, clientKey, ...abort);
    case 'reviseGroup': {
      const { templates } = await reviseKioskInspectionDrawingTemplateGroup(request.id, request.body, clientKey, ...abort);
      return templates.find((template) => template.resourceCd === request.resourceCd) ?? templates[0];
    }
    case 'create': return createPartMeasurementTemplate(request.body, clientKey, ...abort);
    case 'createGroup': return (await createKioskInspectionDrawingTemplateGroup(request.body, clientKey, ...abort)).templates[0];
  }
}

export function mergeSavedInspectionDrawingPoints(
  items: PartMeasurementTemplateDto['items'],
  sentPoints: InspectionDrawingPoint[],
  currentPoints: InspectionDrawingPoint[]
): InspectionDrawingPoint[] {
  const sentByKey = new Map(sentPoints.map((point) => [point.placementOrigin?.pointKey, point]));
  const savedById = new Map(items.flatMap((item) => {
    const sent = item.placementOrigin ? sentByKey.get(item.placementOrigin.pointKey) : sentPoints[item.sortOrder];
    return sent ? [[sent.id, { sent, item }] as const] : [];
  }));
  return sortInspectionDrawingPointsByMarkerNo(currentPoints.map((point) => {
    const saved = savedById.get(point.id);
    // Keep the editor ID so selection and pending OCR still refer to the same point.
    return saved?.sent === point
      ? { ...templateItemToDrawingPoint(saved.item, point.testValue), id: point.id }
      : saved?.item.placementOrigin && point.pendingApproval
        ? { ...point, pendingApproval: undefined }
        : point;
  }));
}

export async function runInspectionDrawingCreateSave(ctx: InspectionDrawingCreateSaveContext): Promise<void> {
  const {
    contentReadOnly,
    setMessage,
    keyCollision,
    keyCollisionMessage,
    saveBlockedByPreview,
    hasUnsavedChanges,
    fhincd,
    selectedResourceCds,
    effectiveTemplateName,
    points,
    measurementLabelSettings,
    selfInspectionMode,
    selfInspectionFixedCount,
    isEditing,
    visualSource,
    saveFile,
    selectedVisualTemplateId,
    previewError,
    hasLocalRenderablePreview,
    template,
    setBusy,
    clientKey,
    templateId,
    groupSaveMode,
    placement,
    applySavedTemplate,
    onTemplateVersionChange,
    processGroup,
    fkojun
  } = ctx;
  if (contentReadOnly) {
    setMessage('履歴版は閲覧のみです。編集するには有効化してください。');
    return;
  }
  if (keyCollision) {
    setMessage(keyCollisionMessage);
    return;
  }
  if (saveBlockedByPreview) {
    setMessage('図面のプレビュー変換が完了するまで保存できません。');
    return;
  }
  if (!hasUnsavedChanges) {
    setMessage('変更はありません。');
    return;
  }
  const f = fhincd.trim();
  const targetResourceCds = selectedResourceCds;
  const name = effectiveTemplateName || `検査図面 ${f}`;
  if (!f || targetResourceCds.length === 0) {
    setMessage('品番と資源CDを入力してください。');
    return;
  }
  if (points.length === 0) {
    setMessage('図面上に測定点を1つ以上置いてください。');
    return;
  }
  for (const pt of points) {
    if (!pt.name.trim()) {
      setMessage('すべての測定点に名称を入れてください。');
      return;
    }
    const pointError = resolveInspectionDrawingPointSaveError(pt, { measurementLabelSettings });
    if (pointError) {
      setMessage(`「${pt.name}」: ${pointError}`);
      return;
    }
  }

  const selfInspectionPayload = buildSelfInspectionTemplateApiBody(
    selfInspectionMode,
    selfInspectionFixedCount
  );
  if ('error' in selfInspectionPayload) {
    setMessage(selfInspectionPayload.error);
    return;
  }

  if (!isEditing) {
    if (visualSource === 'unselected') {
      setMessage('図面を選択するかアップロードしてください。');
      return;
    }
    if (visualSource === 'upload' && !saveFile) {
      setMessage('新規アップロードの図面ファイルを選んでください（PDFは1ページ目のみ・TIFF/TIFも可）。');
      return;
    }
    if (visualSource === 'pickExisting' && !selectedVisualTemplateId?.trim()) {
      setMessage('既存図面を選択してください。');
      return;
    }
  } else {
    if (
      visualSource === 'upload' &&
      (!saveFile || Boolean(previewError) || !hasLocalRenderablePreview)
    ) {
      setMessage('図面のプレビュー変換に失敗したか、ファイルが未選択です。');
      return;
    }
    if (visualSource === 'unselected' && !template?.visualTemplateId?.trim()) {
      setMessage('図面を設定してください。');
      return;
    }
  }

  setBusy(true);
  setMessage(null);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const previous = ctx.pendingSave.current;
  let upload: PendingDrawingSave['upload'];
  try {
    let visualTemplateId =
      visualSource === 'pickExisting'
        ? selectedVisualTemplateId
        : template?.visualTemplateId?.trim()
          ? template.visualTemplateId
          : null;

    if (visualSource === 'upload' && saveFile) {
      if (previous?.upload?.file === saveFile && previous.upload.name === name) {
        upload = previous.upload;
      } else {
        const created = await createPartMeasurementVisualTemplate(name, saveFile, clientKey);
        upload = { file: saveFile, name, id: created.visualTemplate.id, cleanupToken: created.cleanupToken };
      }
      visualTemplateId = upload.id;
    }

    if (!visualTemplateId?.trim()) {
      setMessage('図面の登録に失敗しました。もう一度お試しください。');
      return;
    }

    const sentPoints = sortInspectionDrawingPointsByMarkerNo(points);
    const tracking = placement.tracking?.visualTemplateId === visualTemplateId ? placement.tracking : undefined;
    const body = {
      ...(tracking && { placementFeedback: { processGroup, runId: tracking.runId, saveId: createHaizenClientRecordId() } }),
      name,
      visualTemplateId,
      selfInspectionMode: selfInspectionPayload.selfInspectionMode,
      selfInspectionFixedCount: selfInspectionPayload.selfInspectionFixedCount,
      items: sentPoints.map((pt, idx) => {
        const item = drawingPointToTemplateItemInput(pt, idx, { measurementLabelSettings });
        const context = pt.placedDuring;
        if (!tracking || (context
          ? context.runId !== tracking.runId || context.processGroup !== processGroup
          : template?.runId !== tracking.runId)) delete item.placementOrigin;
        return item;
      })
    };
    let request: InspectionDrawingSaveRequest;
    if (isEditing && templateId) {
      const groupId = template?.siblingGroupId;
      const detachFromSiblingGroup = Boolean(groupId && groupSaveMode === 'single');
      const message = detachFromSiblingGroup
        ? '個別改版として保存しました。この資源は兄弟グループから外れました。'
        : '保存しました。履歴から旧版を確認できます。';
      request = groupId && groupSaveMode === 'group'
        ? { kind: 'reviseGroup', id: groupId, resourceCd: template!.resourceCd, body: { ...body, sourceTemplateId: templateId }, message }
        : { kind: 'revise', id: templateId, body: { ...body, detachFromSiblingGroup }, message };
    } else {
      const createBody = { ...body, fhincd: f, processGroup, fkojun: fkojun.trim() };
      request = targetResourceCds.length >= 2
        ? {
          kind: 'createGroup',
          body: { ...createBody, displayName: name, resourceCds: targetResourceCds },
          message: `${targetResourceCds.length}件の資源へ保存しました。一覧では1グループとして表示されます。`
        }
        : {
          kind: 'create',
          body: { ...createBody, templateScope: 'three_key', resourceCd: targetResourceCds[0]!, failIfActiveExists: true },
          message: '保存しました。一覧から続けて編集できます。'
        };
    }
    const feedback = request.body.placementFeedback;
    const content = JSON.stringify(request, (key, value) => key === 'saveId' ? undefined : value);
    const saveId = previous?.content === content ? previous.saveId : feedback?.saveId ?? createHaizenClientRecordId();
    if (feedback) feedback.saveId = saveId;
    else request.body.saveId = saveId;
    if (ctx.submit) {
      await ctx.submit(request, sentPoints);
      return;
    }
    ctx.pendingSave.current = { content, saveId, upload };
    // 図面のファイルを送る時間は、回線によって長くなるので含めない
    timer = setTimeout(() => controller.abort(), SAVE_TIMEOUT_MS);
    const saved = await sendInspectionDrawingSave(request, clientKey, controller.signal);
    ctx.pendingSave.current = null;
    if (!saved) {
      setMessage('保存結果の取得に失敗しました。一覧を確認してください。');
      return;
    }
    placement.flushApprovals(sentPoints);
    applySavedTemplate(saved, sentPoints);
    setMessage(request.message);
    onTemplateVersionChange(saved.id);
  } catch (e: unknown) {
    // 応答不明なら再送に同じ図面IDが必要。明示的な拒否時だけ未使用図面を回収する。
    if (upload && axios.isAxiosError(e) && !isRetryableHttpError(e)) {
      ctx.pendingSave.current = null;
      void deleteUnusedPartMeasurementVisualTemplate(upload.id, upload.cleanupToken, clientKey).catch(() => undefined);
    }
    setMessage(getApiErrorMessage(e, '保存に失敗しました。', { responseMessageOnly: true }));
  } finally {
    clearTimeout(timer);
    setBusy(false);
  }
}
