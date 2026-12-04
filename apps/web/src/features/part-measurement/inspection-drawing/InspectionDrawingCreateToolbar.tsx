import clsx from 'clsx';
import { Link } from 'react-router-dom';

import { Button, buttonClassName } from '../../../components/ui/Button';

import {
  INSPECTION_DRAWING_CREATE_SAVE_STATUS_LABEL,
  type InspectionDrawingCreateSaveStatus
} from './inspectionDrawingCreateDraft';
import {
  inspectionDrawingKioskDisabledButtonClass,
  inspectionDrawingKioskToggleInactiveClass
} from './inspectionDrawingKioskUi';
import { inspectionDrawingSopTargetProps } from './inspectionDrawingSopAnnotations';

import type { ReactNode } from 'react';

export type InspectionDrawingToolbarMode = 'place' | 'callout' | 'dimX' | 'dimY' | 'test' | 'guidedTrial';

type Props = {
  mode: InspectionDrawingToolbarMode;
  onModeChange: (mode: InspectionDrawingToolbarMode) => void;
  hasDrawingImage: boolean;
  hasMeasurementPoints: boolean;
  onSave?: () => void;
  saveDisabled?: boolean;
  saveBusy?: boolean;
  saveStatus?: InspectionDrawingCreateSaveStatus;
  /** 指定時は状態ラベルの代わりに表示（保存不可の理由など） */
  saveStatusText?: string | null;
  resources?: ReactNode;
  readOnly?: boolean;
  /** 指定時は保存ボタン右に戻るリンクを表示 */
  returnTo?: string;
  /** `returnTo` とセットで表示文言を渡す（例: 順位ボード / 一覧へ戻る） */
  returnLabel?: string;
  /** 保存済みテンプレートの帳票プレビュー（新しいタブ）。未保存変更は反映されない */
  savedPrintPath?: string;
  /** 画面固有の補助操作。右側操作群の戻るリンク直前に表示 */
  supplementalAction?: ReactNode;
};

export function InspectionDrawingCreateToolbar({
  mode,
  onModeChange,
  hasDrawingImage,
  hasMeasurementPoints,
  onSave,
  saveDisabled = false,
  saveBusy = false,
  saveStatus,
  saveStatusText,
  resources,
  readOnly = false,
  returnTo,
  returnLabel,
  savedPrintPath,
  supplementalAction
}: Props) {
  const toggleClass = (isActive: boolean) =>
    clsx('min-h-11', inspectionDrawingKioskToggleInactiveClass(isActive), inspectionDrawingKioskDisabledButtonClass);

  const testDisabled = readOnly || !hasDrawingImage || !hasMeasurementPoints;
  const guidedTrialDisabled = testDisabled;
  const saveBlocked = saveDisabled || saveBusy || !onSave;
  const saveStatusClassName = clsx(
    'inline-flex min-h-9 shrink-0 items-center rounded border px-1.5 text-[0.85rem] font-semibold',
    saveStatus === 'dirty' && 'border-amber-300/55 bg-amber-400/15 text-amber-100',
    saveStatus === 'blocked' && 'border-rose-300/55 bg-rose-400/10 text-rose-100',
    saveStatus === 'saved' && 'border-emerald-300/35 bg-emerald-400/10 text-emerald-100',
    saveStatus === 'saving' && 'border-cyan-300/45 bg-cyan-400/10 text-cyan-100',
    saveStatus === 'read_only' && 'border-sky-300/35 bg-sky-400/10 text-sky-100'
  );

  return (
    <div className="flex min-h-11 flex-wrap items-center gap-2">
      <div
        data-testid="inspection-drawing-create-toolbar-primary-actions"
        className="flex min-w-0 flex-wrap items-center gap-2"
      >
        <Button
          {...inspectionDrawingSopTargetProps('save-revision')}
          type="button"
          variant="primary"
          className={`min-h-11 ${inspectionDrawingKioskDisabledButtonClass}`}
          disabled={saveBlocked}
          onClick={onSave ? () => onSave() : undefined}
        >
          {saveBusy ? '保存中…' : '保存'}
        </Button>

        {saveStatus ? (
          <span
            data-testid="inspection-drawing-create-save-status"
            className={saveStatusClassName}
            aria-live="polite"
            title={saveStatusText ?? undefined}
          >
            {saveStatusText || INSPECTION_DRAWING_CREATE_SAVE_STATUS_LABEL[saveStatus]}
          </span>
        ) : null}

        {savedPrintPath ? (
          <Link
            {...inspectionDrawingSopTargetProps('saved-report')}
            to={savedPrintPath}
            target="_blank"
            rel="noopener noreferrer"
            title="未保存の変更は反映されません"
            className={buttonClassName('ghostOnDark', 'inline-flex min-h-11 items-center text-[1rem]')}
          >
            保存済み帳票
          </Link>
        ) : null}
      </div>

      {resources}

      <div
        data-testid="inspection-drawing-create-toolbar-secondary-actions"
        className="ml-auto flex flex-wrap items-center gap-2"
      >
        <Button
          {...inspectionDrawingSopTargetProps('test-input')}
          type="button"
          aria-pressed={mode === 'test'}
          variant="secondary"
          className={toggleClass(mode === 'test')}
          disabled={testDisabled}
          onClick={() => onModeChange('test')}
        >
          テスト入力
        </Button>
        <Button
          {...inspectionDrawingSopTargetProps('guided-trial')}
          type="button"
          aria-pressed={mode === 'guidedTrial'}
          variant="secondary"
          className={toggleClass(mode === 'guidedTrial')}
          disabled={guidedTrialDisabled}
          onClick={() => onModeChange('guidedTrial')}
        >
          ガイド試行
        </Button>

        {supplementalAction}

        {returnTo && returnLabel ? (
          <Link
            {...inspectionDrawingSopTargetProps('return-library')}
            to={returnTo}
            className={buttonClassName('ghostOnDark', 'inline-flex min-h-11 items-center text-[1rem]')}
          >
            {returnLabel}
          </Link>
        ) : null}
      </div>
    </div>
  );
}
