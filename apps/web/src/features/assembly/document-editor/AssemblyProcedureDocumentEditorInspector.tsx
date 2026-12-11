import { OVERLAY_DEFAULT_FONT_SIZE_RATIO } from '@raspi-system/shared-types';
import { memo, useState } from 'react';

import { Button } from '../../../components/ui/Button';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog';
import { Input } from '../../../components/ui/Input';
import { isOverlayTextBlankOrPlaceholder } from '../../overlays/overlayDraft';

import {
  convertOverlayShapeKind,
  isPhoto,
  lineEndpointsForDirection,
  updateOverlayBBox
} from './assemblyDocumentEditorDraft';
import { AssemblyProcedurePhotoBadgeFields } from './AssemblyProcedurePhotoBadgeFields';
import { AssemblyProcedurePhotoTranscriptFields, type ReadPhotoText } from './AssemblyProcedurePhotoTranscriptFields';
import { ProcedureVoiceInput } from './ProcedureVoiceInput';
import { useProcedureVoiceInput, type useProcedureMeetingInput } from './useProcedureVoiceInput';

import type { ImageRotationDirection } from './assemblyDocumentEditorDraft';
import type { useProcedureLiveMeeting } from './useProcedureLiveMeeting';
import type { ProcedurePhotoBadges } from './useProcedurePhotoBadges';
import type { AssemblyProcedureOverlayElement, ProcedurePhotoShootingTarget } from '@raspi-system/shared-types';

function numberValue(value: string, fallback: number): number {
  if (value.trim() === '') return fallback;
  const next = Number(value);
  return Number.isFinite(next) ? next : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function ratioToPercent(ratio: number): number {
  return Math.round(ratio * 1000) / 10;
}

export function percentToRatio(percent: number): number {
  return percent / 100;
}

export const AssemblyProcedureDocumentEditorInspector = memo(function AssemblyProcedureDocumentEditorInspector({
  element,
  onUpdate,
  meeting,
  live,
  onDuplicate,
  onClose,
  onDelete,
  onBringForward,
  onSendBackward,
  onBringToFront,
  onSendToBack,
  onReplaceImage,
  onRotateImage,
  canQueueRotation = false,
  onRefetchTextCandidates,
  readOnly = false,
  busy = false,
  textReadOnly = false,
  voiceInputEnabled = false,
  voiceContext,
  documentId,
  readPhotoText,
  photoBadges,
  onPhotoShootingTarget,
  holderToken
}: {
  element: AssemblyProcedureOverlayElement | null;
  onDuplicate?: () => void;
  onClose?: () => void;
  onUpdate: (element: AssemblyProcedureOverlayElement) => void;
  meeting?: ReturnType<typeof useProcedureMeetingInput>;
  live?: ReturnType<typeof useProcedureLiveMeeting>;
  onDelete: () => void;
  onBringForward: (id: string) => void;
  onSendBackward: (id: string) => void;
  onBringToFront: (id: string) => void;
  onSendToBack: (id: string) => void;
  onReplaceImage?: () => void;
  canQueueRotation?: boolean;
  onRotateImage?: (direction: ImageRotationDirection) => void;
  onRefetchTextCandidates: () => void;
  readOnly?: boolean;
  busy?: boolean;
  textReadOnly?: boolean;
  voiceInputEnabled?: boolean;
  voiceContext?: string;
  documentId?: string;
  readPhotoText?: ReadPhotoText;
  photoBadges?: ProcedurePhotoBadges;
  onPhotoShootingTarget?: (target: ProcedurePhotoShootingTarget) => void;
  holderToken?: string | null;
}) {
  const [deleteOpen, setDeleteOpen] = useState(false);
  const voice = useProcedureVoiceInput(
    element?.kind === 'TEXT' ? element : null, voiceInputEnabled && !readOnly && !busy && !textReadOnly,
    onUpdate, voiceContext, documentId, element?.pageIndex, holderToken,
  );
  if (!element) return null;

  const patch = (next: Partial<AssemblyProcedureOverlayElement>) => onUpdate({ ...element, ...next } as AssemblyProcedureOverlayElement);
  const patchTextStyle = (next: NonNullable<Extract<AssemblyProcedureOverlayElement, { kind: 'TEXT' }>['style']>) => {
    if (element.kind !== 'TEXT') return;
    patch({ style: { ...(element.style ?? {}), ...next } });
  };
  const bbox = element.bbox;

  return (
    <aside className="flex min-h-0 w-full flex-col gap-3 text-[15px] text-[#eef3f6]" aria-label="オーバーレイ編集" aria-disabled={readOnly}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xl font-black">{element.kind === 'TEXT' ? '文章' : element.kind === 'IMAGE' ? '画像' : '図形・記号'}</h2>
        <button type="button" aria-label="属性を閉じる" onClick={onClose} className="h-11 w-11 rounded-lg border border-[#344252] text-[#9fadb9]">✕</button>
      </div>
      <fieldset disabled={readOnly} className="contents">
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="ghostOnDark" className="min-h-11" onClick={onDuplicate}>複製</Button>
        <Button type="button" variant="danger" className="min-h-11 !px-2 text-xs" onClick={() => setDeleteOpen(true)}>
          削除
        </Button>
      </div>

      {element.kind === 'TEXT' ? (
        <fieldset className="grid gap-1 font-semibold [@container_assembly-details_(width<300px)]:[&_button.h-16]:col-span-full">
          <legend>文章</legend>
          <textarea
            data-kiosk-sop-target="assembly-document-editor-text-value"
            readOnly={textReadOnly || (live !== undefined && live.status !== 'idle')}
            value={element.text}
            onChange={(event) => { voice.manualEdit(); patch({ text: event.target.value }); }}
            className="min-h-24 min-w-0 rounded border border-slate-500 bg-white px-2 py-2 text-lg text-slate-900"
          />
          {voiceInputEnabled || (meeting && meeting.status !== 'idle') || (live && live.status !== 'idle') ? <ProcedureVoiceInput voice={voice} meeting={meeting} live={live} empty={isOverlayTextBlankOrPlaceholder(element.text)} disabled={readOnly || busy || textReadOnly} /> : null}
          <Button
            type="button"
            variant="ghostOnDark"
            className="min-h-11 !px-2 text-xs"
            disabled={busy}
            onClick={onRefetchTextCandidates}
          >
            この範囲で候補を再取得
          </Button>
          <div className="grid grid-cols-2 gap-1.5 [@container_assembly-details_(width<300px)]:grid-cols-1">
            <label className="grid gap-0.5 text-sm font-semibold">
              文字サイズ比率 (%)
              <Input
                type="number"
                min={0.5}
                max={20}
                step={0.5}
                value={ratioToPercent(element.style?.fontSizeRatio ?? OVERLAY_DEFAULT_FONT_SIZE_RATIO)}
                className="min-h-11 min-w-0 !px-2 text-lg"
                onChange={(event) => patchTextStyle({ fontSizeRatio: clamp(percentToRatio(numberValue(event.target.value, (element.style?.fontSizeRatio ?? OVERLAY_DEFAULT_FONT_SIZE_RATIO) * 100)), 0.005, 0.2) })}
              />
            </label>
            <label className="grid gap-0.5 text-sm font-semibold">
              文字色
              <Input
                type="color"
                value={element.style?.color ?? '#0f172a'}
                className="min-h-11 min-w-0 !p-1 text-lg"
                onChange={(event) => patchTextStyle({ color: event.target.value })}
              />
            </label>
            <label className="grid gap-0.5 text-sm font-semibold">
              太さ
              <select
                value={element.style?.fontWeight ?? 'normal'}
                onChange={(event) => patchTextStyle({ fontWeight: event.target.value as 'normal' | 'bold' })}
                className="min-h-11 min-w-0 rounded border border-slate-500 bg-white px-2 text-lg text-slate-900"
              >
                <option value="normal">標準</option>
                <option value="bold">太字</option>
              </select>
            </label>
            <label className="grid gap-0.5 text-sm font-semibold">
              揃え
              <select
                value={element.style?.align ?? 'start'}
                onChange={(event) => patchTextStyle({ align: event.target.value as 'start' | 'center' | 'end' })}
                className="min-h-11 min-w-0 rounded border border-slate-500 bg-white px-2 text-lg text-slate-900"
              >
                <option value="start">左</option>
                <option value="center">中央</option>
                <option value="end">右</option>
              </select>
            </label>
          </div>
        </fieldset>
      ) : null}

      {element.kind === 'IMAGE' ? (
        <fieldset className="grid gap-1 font-semibold">
          <legend>画像</legend>
          <Button
            type="button"
            variant="ghostOnDark"
            data-kiosk-sop-target="assembly-document-editor-image-asset"
            className="min-h-11 [@container_assembly-details_(width<300px)]:!px-2"
            disabled={busy || readOnly}
            onClick={onReplaceImage}
          >
            素材から差し替え
          </Button>
          {isPhoto(element) ? (
            <div className="grid grid-cols-2 gap-2">
              {(['left', 'right'] as const).map(direction => {
                const label = direction === 'left' ? '左に回す' : '右に回す';
                return (
                  <Button key={direction} type="button" variant="ghostOnDark" className="inline-flex min-h-11 items-center justify-center !px-2"
                    aria-label={label} title={label}
                    disabled={(busy && !canQueueRotation) || readOnly || !element.assetId} onClick={() => onRotateImage?.(direction)}>
                    <svg aria-hidden="true" className="h-6 w-6 shrink-0" viewBox="0 0 24 24" fill="none"
                      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path transform={direction === 'left' ? 'translate(24 0) scale(-1 1)' : undefined}
                        d="M20 4v6h-6m6 0-3.2-3.2A8 8 0 1 0 20 15" />
                    </svg>
                  </Button>
                );
              })}
            </div>
          ) : null}
          <label className="grid gap-0.5 text-sm font-semibold">
            画像の収まり
            <select
              value={element.objectFit ?? 'contain'}
              onChange={(event) => patch({ objectFit: event.target.value as typeof element.objectFit })}
              className="min-h-11 min-w-0 rounded border border-slate-500 bg-white px-2 text-lg text-slate-900"
            >
              <option value="contain">全体表示</option>
              <option value="cover">枠いっぱい</option>
              <option value="fill">引き伸ばす</option>
            </select>
          </label>
        </fieldset>
      ) : null}

      {photoBadges && onPhotoShootingTarget && isPhoto(element) ? <AssemblyProcedurePhotoBadgeFields
        key={`${element.id}:${element.assetId}`}
        image={element}
        view={photoBadges}
        disabled={busy || readOnly}
        onTarget={onPhotoShootingTarget}
        onChange={photoProcessBadge => onUpdate({ ...element, photoProcessBadge })}
      /> : null}

      {isPhoto(element) ? <AssemblyProcedurePhotoTranscriptFields
        key={JSON.stringify([documentId, element.id, element.assetId, element.transcript])}
        image={element}
        readText={readPhotoText}
        disabled={busy || readOnly}
        onConfirm={transcript => patch({ transcript })}
      /> : null}

      {element.kind === 'SHAPE' ? (
        <fieldset className="grid gap-1 font-semibold">
          <legend>図形</legend>
          <select
            data-kiosk-sop-target="assembly-document-editor-shape-kind"
            value={element.shape}
            onChange={(event) => onUpdate(convertOverlayShapeKind(element, event.target.value as typeof element.shape))}
            className="min-h-11 min-w-0 rounded border border-slate-500 bg-white px-2 text-lg text-slate-900"
          >
            <option value="RECTANGLE">矩形</option>
            <option value="ELLIPSE">楕円</option>
            <option value="LINE">線</option>
            <option value="ARROW">矢印</option>
          </select>
          <div className="grid grid-cols-2 gap-1.5 [@container_assembly-details_(width<300px)]:grid-cols-1">
            {([
              ['strokeColor', '線色', element.strokeColor ?? '#dc2626'],
              ['fillColor', '塗り色', element.fillColor ?? 'transparent'],
              ['strokeWidthRatio', '線幅比率 (%)', element.strokeWidthRatio ?? 0.008]
            ] as const).map(([key, label, value]) => (
              <label key={key} className="grid gap-0.5 text-sm font-semibold">
                {label}
                <Input
                  type={key === 'strokeWidthRatio' ? 'number' : key === 'fillColor' ? 'text' : 'color'}
                  min={key === 'strokeWidthRatio' ? 0.1 : undefined}
                  max={key === 'strokeWidthRatio' ? 20 : undefined}
                  step={key === 'strokeWidthRatio' ? 0.5 : undefined}
                  value={key === 'strokeWidthRatio' ? ratioToPercent(Number(value)) : value}
                  className="min-h-11 min-w-0 !px-2 text-lg"
                  onChange={(event) => patch({ [key]: key === 'strokeWidthRatio' ? clamp(percentToRatio(numberValue(event.target.value, Number(value) * 100)), 0.001, 0.2) : event.target.value })}
                />
              </label>
            ))}
          </div>
          {(element.shape === 'LINE' || element.shape === 'ARROW') ? (
            <fieldset className="grid gap-1 rounded border border-white/10 p-2 [@container_assembly-details_(width<300px)]:px-1">
              <legend className="px-1 text-xs font-bold text-white/70">線分の始点・終点</legend>
              <div role="group" aria-label="向き" className="grid gap-1">
                <span className="text-sm font-semibold">向き</span>
                <div className="grid grid-cols-3 gap-1.5 [@container_assembly-details_(width<300px)]:gap-1">
                  {([
                    ['up-left', '左上へ', '↖'], ['up', '上へ', '↑'], ['up-right', '右上へ', '↗'],
                    ['left', '左へ', '←'], null, ['right', '右へ', '→'],
                    ['down-left', '左下へ', '↙'], ['down', '下へ', '↓'], ['down-right', '右下へ', '↘']
                  ] as const).map((option) => option ? (
                    <Button
                      key={option[0]}
                      type="button"
                      variant="ghostOnDark"
                      aria-label={option[1]}
                      className="min-h-11 min-w-11 text-xl [@container_assembly-details_(width<300px)]:!px-1"
                      disabled={readOnly}
                      onClick={() => patch(lineEndpointsForDirection(bbox, option[0]))}
                    >
                      <span aria-hidden="true">{option[2]}</span>
                    </Button>
                  ) : <span key="center" aria-hidden="true" />)}
                </div>
              </div>
              <Button
                type="button"
                variant="ghostOnDark"
                className="min-h-11"
                disabled={readOnly}
                onClick={() => patch({
                  start: element.end ?? { xRatio: bbox.xRatio + bbox.widthRatio, yRatio: bbox.yRatio + bbox.heightRatio },
                  end: element.start ?? { xRatio: bbox.xRatio, yRatio: bbox.yRatio }
                })}
              >
                向きを反転
              </Button>
              <div className="grid grid-cols-2 gap-1.5 [@container_assembly-details_(width<300px)]:grid-cols-1">
                {([
                  ['start', '始点', element.start ?? { xRatio: bbox.xRatio, yRatio: bbox.yRatio }],
                  ['end', '終点', element.end ?? { xRatio: bbox.xRatio + bbox.widthRatio, yRatio: bbox.yRatio + bbox.heightRatio }]
                ] as const).flatMap(([pointKey, pointLabel, point]) => (
                  (['xRatio', 'yRatio'] as const).map((axis) => (
                    <label key={`${pointKey}-${axis}`} className="grid gap-0.5 text-sm font-semibold">
                      {pointLabel} {axis === 'xRatio' ? 'X' : 'Y'} (%)
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        step={0.5}
                        value={ratioToPercent(point[axis])}
                        className="min-h-11 min-w-0 !px-2 text-lg"
                        onChange={(event) => patch({ [pointKey]: { ...point, [axis]: Math.max(0, Math.min(1, percentToRatio(numberValue(event.target.value, point[axis] * 100)))) } })}
                      />
                    </label>
                  ))
                ))}
              </div>
            </fieldset>
          ) : null}
        </fieldset>
      ) : null}

      <fieldset className="grid gap-1 rounded border border-white/10 p-2">
        <legend className="px-1 text-xs font-bold text-white/70">位置と大きさ（元ページに対する %）</legend>
        <div className="grid grid-cols-2 gap-1.5 [@container_assembly-details_(width<300px)]:grid-cols-1">
          {([
            ['xRatio', '左'],
            ['yRatio', '上'],
            ['widthRatio', '幅'],
            ['heightRatio', '高さ']
          ] as const).map(([key, label]) => (
            <label key={key} className="grid gap-0.5 text-sm font-semibold">
              {label} (%)
              <Input
                type="number"
                data-kiosk-sop-target={key === 'xRatio' ? 'assembly-document-editor-position-x' : undefined}
                min={0}
                max={100}
                step={0.5}
                value={ratioToPercent(bbox[key])}
                className="min-h-11 min-w-0 !px-2 text-lg"
                onChange={(event) => onUpdate(updateOverlayBBox(element, { ...bbox, [key]: percentToRatio(numberValue(event.target.value, bbox[key] * 100)) }))}
              />
            </label>
          ))}
        </div>
      </fieldset>

      <label className="grid gap-1 text-sm font-semibold">
        不透明度 (%)
        <Input
          type="number"
          min={0}
          max={100}
          step={0.5}
          value={ratioToPercent(element.opacity ?? 1)}
          className="min-h-11 min-w-0 !px-2 text-lg"
          onChange={(event) => patch({ opacity: clamp(percentToRatio(numberValue(event.target.value, (element.opacity ?? 1) * 100)), 0, 1) })}
        />
      </label>

      <fieldset className="grid gap-1 rounded border border-white/10 p-2">
        <legend className="px-1 text-xs font-bold text-white/70">重なり順とマスク</legend>
        <div className="grid grid-cols-2 gap-1.5 [@container_assembly-details_(width<300px)]:[&>button]:!px-1">
          <Button type="button" variant="ghostOnDark" className="min-h-11 !px-2 text-xs" onClick={() => onBringToFront(element.id)}>
            最前面へ
          </Button>
          <Button type="button" variant="ghostOnDark" className="min-h-11 !px-2 text-xs" onClick={() => onBringForward(element.id)}>
            前面へ
          </Button>
          <Button type="button" variant="ghostOnDark" className="min-h-11 !px-2 text-xs" onClick={() => onSendBackward(element.id)}>
            背面へ
          </Button>
          <Button type="button" variant="ghostOnDark" className="min-h-11 !px-2 text-xs" onClick={() => onSendToBack(element.id)}>
            最背面へ
          </Button>
        </div>
        {(element.kind === 'TEXT' || element.kind === 'IMAGE') ? (
          <>
            <label className="flex min-h-11 items-center gap-2 text-sm font-semibold">
              <input
                type="checkbox"
                checked={element.mask?.enabled ?? false}
                onChange={(event) => patch({ mask: { enabled: event.target.checked, color: element.mask?.color ?? '#ffffff' } })}
              />
              白マスクを有効化
            </label>
            <label className="grid min-h-11 grid-cols-[auto_1fr] items-center gap-2 text-sm font-semibold">
              <span>マスク色</span>
              <Input
                type="color"
                value={element.mask?.color ?? '#ffffff'}
                className="min-h-11 min-w-0 !p-1 text-lg"
                onChange={(event) => patch({ mask: { enabled: element.mask?.enabled ?? true, color: event.target.value } })}
              />
            </label>
          </>
        ) : null}
      </fieldset>
      </fieldset>

      <ConfirmDialog
        isOpen={deleteOpen}
        title="オーバーレイを削除"
        description="このオーバーレイを削除します。保存前なら元に戻せます。"
        confirmLabel="削除"
        cancelLabel="キャンセル"
        tone="danger"
        onConfirm={() => {
          setDeleteOpen(false);
          onDelete();
        }}
        onCancel={() => setDeleteOpen(false)}
      />
    </aside>
  );
});
