import { isInspectionDrawingGaugeJudgement } from '@raspi-system/shared-types';
import clsx from 'clsx';
import { useEffect, useMemo, useRef, useState } from 'react';

import { kioskInputClassName } from '../../../features/kiosk/kioskTheme';
import { resolveSelfInspectionTemplateItemInputStatus, savedTemplateItemToleranceBounds } from '../selfInspectionTemplateItemInputStatus';

import {
  inspectionDrawingBoundedSelectShellClassName,
  inspectionDrawingMeasurementValueSelectClassName,
  isSelfInspectionSessionChromeFocusTarget
} from './inspectionDrawingKioskUi';
import { formatInspectionDrawingToleranceDisplay } from './inspectionDrawingToleranceDisplay';
import { toleranceBoundsFromPoint } from './markerNumbering';
import {
  MEASUREMENT_POINT_INPUT_STATUS_LABEL,
  resolveMeasurementPointInputStatus
} from './measurementPointInputStatus';
import { formatInspectionDrawingPointDisplayName } from './measurementPointSupplement';
import {
  applyHundredthsDigitToDimensionValue,
  applyThousandthsDigitToDimensionValue,
  buildSelfInspectionDimensionTenthsOptions,
  resolveSelfInspectionDimensionKeypadDigitCount,
  resolveSelfInspectionMeasurementValueInputKind
} from './selfInspectionDimensionValueInput';
import { buildSelfInspectionMeasurementValueOptions } from './selfInspectionMeasurementValueOptions';

import type { PartMeasurementTemplateItemDto } from '../types';
import type { InspectionDrawingPointToleranceOptions } from './markerNumbering';
import type { InspectionDrawingPoint } from './types';

export type InspectionDrawingValueInputMode = 'free_only' | 'self_inspection_options';

export type InspectionDrawingValueCommitPayload = {
  pointId: string;
  value: string;
  source: 'dropdown' | 'hundredths_button' | 'enter' | 'blur' | 'blur_without_guide';
};

type Props = InspectionDrawingPointToleranceOptions & {
  point: InspectionDrawingPoint | null;
  savedTemplateItem?: PartMeasurementTemplateItemDto;
  readOnly?: boolean;
  onValueChange: (value: string) => void;
  /** デフォルトは自由入力。自主検査セッションのみ `self_inspection_options` */
  valueInputMode?: InspectionDrawingValueInputMode;
  /** 確定入力（dropdown / Enter / blur）。自主検査ガイド用 */
  onCommitValue?: (payload: InspectionDrawingValueCommitPayload) => void;
  /**
   * blur 重複抑止のスコープ（例: 入力件 index）。未指定時は測定点 ID のみ。
   * 同一 template 測定点 ID が複数入力件で再利用される自主検査向け。
   */
  valueCommitScopeKey?: string;
  hundredthsKeypadLayout?: 'standard' | 'singleRowCompact';
  showInputStatus?: boolean;
};

const STATUS_CLASS: Record<string, string> = {
  empty: 'text-slate-400',
  ok: 'text-emerald-400',
  ng: 'text-red-400',
  tolerance_error: 'text-amber-300',
  invalid: 'text-amber-300'
};

function dimensionDigitSlotClassName(active: boolean): string {
  return clsx(
    'inline-flex h-6 w-5 items-center justify-center rounded border bg-slate-800 p-0 leading-none',
    active ? 'border-amber-300' : 'border-white/20'
  );
}

export function InspectionDrawingValuePanel({
  point,
  savedTemplateItem,
  readOnly,
  onValueChange,
  valueInputMode = 'free_only',
  onCommitValue,
  valueCommitScopeKey = '',
  hundredthsKeypadLayout = 'standard',
  showInputStatus = true,
  measurementLabelSettings
}: Props) {
  const lastBlurCommitRef = useRef<{
    scopeKey: string;
    pointId: string;
    value: string;
  } | null>(null);
  const [dimensionTenthsBase, setDimensionTenthsBase] = useState<string | null>(null);
  /** 千分台まで入れる点で、百分台だけ押された未確定の桁 */
  const [pendingHundredthsDigit, setPendingHundredthsDigit] = useState<number | null>(null);

  useEffect(() => {
    lastBlurCommitRef.current = null;
    setDimensionTenthsBase(null);
    setPendingHundredthsDigit(null);
  }, [point?.id, valueCommitScopeKey]);

  const measurementValueInputKind = useMemo(() => {
    if (!point || valueInputMode !== 'self_inspection_options') {
      return 'standard_options' as const;
    }
    return resolveSelfInspectionMeasurementValueInputKind(point);
  }, [point, valueInputMode]);

  const optionResult = useMemo(() => {
    if (!point || valueInputMode !== 'self_inspection_options') {
      return null;
    }
    const savedBounds = savedTemplateItem && savedTemplateItemToleranceBounds(savedTemplateItem);
    const buildOptions = measurementValueInputKind === 'dimension_hundredths'
      ? buildSelfInspectionDimensionTenthsOptions
      : buildSelfInspectionMeasurementValueOptions;
    return buildOptions(point, { measurementLabelSettings }, savedBounds);
  }, [measurementLabelSettings, measurementValueInputKind, point, savedTemplateItem, valueInputMode]);

  const emitCommit = (value: string, source: InspectionDrawingValueCommitPayload['source']) => {
    if (!point || !onCommitValue || readOnly) return;
    const prev = lastBlurCommitRef.current;
    if (
      (source === 'blur' || source === 'blur_without_guide') &&
      prev !== null &&
      prev.scopeKey === valueCommitScopeKey &&
      prev.pointId === point.id &&
      prev.value === value
    ) {
      return;
    }
    if (source === 'blur' || source === 'blur_without_guide') {
      lastBlurCommitRef.current = { scopeKey: valueCommitScopeKey, pointId: point.id, value };
    }
    onCommitValue({ pointId: point.id, value, source });
  };

  const isSelfInspectionOptions = valueInputMode === 'self_inspection_options';
  const panelClassName = clsx(
    'flex flex-col rounded-lg border border-white/15 bg-slate-900/60 text-white',
    isSelfInspectionOptions ? 'gap-1.5 p-1.5' : 'gap-3 p-4'
  );
  const headerClassName = isSelfInspectionOptions ? 'flex flex-wrap items-baseline gap-x-2' : undefined;
  const pointNameClassName = clsx('font-bold', isSelfInspectionOptions ? 'text-sm' : 'text-lg');

  if (!point) {
    return (
      <div className={clsx('rounded border border-white/15 bg-slate-900/80 text-sm text-white/60', isSelfInspectionOptions ? 'p-1.5' : 'p-4')}>
        図面上の測定点を選んでください。
      </div>
    );
  }

  const inputStatus = savedTemplateItem
    ? resolveSelfInspectionTemplateItemInputStatus(savedTemplateItem, point.testValue)
    : resolveMeasurementPointInputStatus(point, { measurementLabelSettings });

  if (point.valueKind === 'judgement') {
    const isGauge = isInspectionDrawingGaugeJudgement({ valueKind: point.valueKind, label: point.name });
    const pointDisplayName = formatInspectionDrawingPointDisplayName(point);
    const chooseJudgement = (value: 'PASS' | 'FAIL') => {
      if (readOnly) return;
      onValueChange(value);
      emitCommit(value, 'dropdown');
    };
    return (
      <div className={panelClassName} data-testid="inspection-drawing-value-panel">
        <div className={headerClassName}>
          <p className={pointNameClassName}>
            {pointDisplayName}（No.{point.markerNo}）
          </p>
          <p className={isSelfInspectionOptions ? 'text-sm text-white/80' : 'text-2xl text-white/80'}>
            {isGauge ? '栓ゲージの判定' : '管用ネジ形状の判定'}
          </p>
          {isGauge ? <p className="text-sm text-white/80">{formatInspectionDrawingToleranceDisplay(point)}</p> : null}
        </div>
        <div className="grid grid-cols-2 gap-2" role="group" aria-label={isGauge ? '栓ゲージの判定' : '管用ネジの判定'}>
          <button
            type="button"
            disabled={readOnly}
            className={clsx(
              'rounded-md border font-extrabold disabled:cursor-not-allowed disabled:opacity-40',
              isSelfInspectionOptions ? 'min-h-11 text-lg' : 'min-h-16 text-xl',
              point.testValue === 'PASS'
                ? 'border-emerald-300 bg-emerald-400 text-emerald-950'
                : 'border-emerald-300/40 bg-emerald-950/40 text-emerald-100 hover:bg-emerald-900/60',
              'press-color'
            )}
            onClick={() => chooseJudgement('PASS')}
          >
            OK
          </button>
          <button
            type="button"
            disabled={readOnly}
            className={clsx(
              'rounded-md border font-extrabold disabled:cursor-not-allowed disabled:opacity-40',
              isSelfInspectionOptions ? 'min-h-11 text-lg' : 'min-h-16 text-xl',
              point.testValue === 'FAIL'
                ? 'border-red-300 bg-red-400 text-red-950'
                : 'border-red-300/40 bg-red-950/40 text-red-100 hover:bg-red-900/60',
              'press-color'
            )}
            onClick={() => chooseJudgement('FAIL')}
          >
            NG
          </button>
        </div>
        {showInputStatus ? (
          <p className={clsx('text-base font-bold', STATUS_CLASS[inputStatus])} data-testid="inspection-drawing-input-status">
            {MEASUREMENT_POINT_INPUT_STATUS_LABEL[inputStatus]}
          </p>
        ) : null}
      </div>
    );
  }

  const hasToleranceError = savedTemplateItem
    ? resolveSelfInspectionTemplateItemInputStatus(savedTemplateItem, '') === 'tolerance_error'
    : 'error' in toleranceBoundsFromPoint(point, { measurementLabelSettings });

  const showDropdown =
    optionResult?.mode === 'dropdown_and_free' && optionResult.options.length > 0;
  const showDimensionHundredths =
    isSelfInspectionOptions && measurementValueInputKind === 'dimension_hundredths' && showDropdown;
  const dimensionKeypadDigitCount = showDimensionHundredths
    ? resolveSelfInspectionDimensionKeypadDigitCount(point)
    : 1;
  const dimensionKeypadSource = dimensionTenthsBase ?? point.testValue;
  const dimensionEntryInProgress = dimensionTenthsBase !== null || pendingHundredthsDigit !== null;
  const dimensionTenthsPrefix = dimensionEntryInProgress
    ? (applyHundredthsDigitToDimensionValue(dimensionKeypadSource, 0)?.slice(0, -1) ?? '')
    : '';
  const dimensionActiveSlot = pendingHundredthsDigit === null ? 0 : 1;
  const dropdownHint =
    optionResult?.mode === 'free_only' && optionResult.reason && isSelfInspectionOptions
      ? optionResult.reason
      : null;
  const toleranceClassName = isSelfInspectionOptions ? 'text-base font-semibold text-white/90' : 'text-sm text-white/70';
  const pointDisplayName = formatInspectionDrawingPointDisplayName(point);

  const compactInputClassName = '!min-h-8 !px-2';
  const manualInputField = (
    <input
      value={point.testValue}
      onChange={(e) => {
        setDimensionTenthsBase(null);
        setPendingHundredthsDigit(null);
        onValueChange(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || readOnly) return;
        e.preventDefault();
        emitCommit(point.testValue, 'enter');
      }}
      onBlur={(e) => {
        const value = point.testValue;
        emitCommit(
          value,
          isSelfInspectionSessionChromeFocusTarget(e.relatedTarget) ? 'blur_without_guide' : 'blur'
        );
      }}
      disabled={readOnly}
      inputMode="decimal"
      className={clsx(
        kioskInputClassName,
        'box-border w-full min-w-0 max-w-full',
        isSelfInspectionOptions && compactInputClassName
      )}
      autoFocus={!showDropdown}
      key={
        onCommitValue
          ? valueCommitScopeKey
            ? `${valueCommitScopeKey}:${point.id}`
            : point.id
          : undefined
      }
    />
  );

  const handleDimensionHundredthsClick = (digit: number) => {
    if (!point || readOnly) return;
    if (dimensionKeypadDigitCount === 2 && pendingHundredthsDigit === null) {
      if (!applyHundredthsDigitToDimensionValue(dimensionKeypadSource, digit)) return;
      setPendingHundredthsDigit(digit);
      return;
    }
    const value =
      pendingHundredthsDigit === null
        ? applyHundredthsDigitToDimensionValue(dimensionKeypadSource, digit)
        : applyThousandthsDigitToDimensionValue(dimensionKeypadSource, pendingHundredthsDigit, digit);
    if (!value) return;
    setDimensionTenthsBase(null);
    setPendingHundredthsDigit(null);
    onValueChange(value);
    emitCommit(value, 'hundredths_button');
  };

  return (
    <div className={panelClassName} data-testid="inspection-drawing-value-panel">
      <div className={headerClassName}>
        <p className={pointNameClassName}>
          {pointDisplayName}（No.{point.markerNo}）
        </p>
        <p className={toleranceClassName}>
          {hasToleranceError
            ? '基準・公差を設定してください'
            : formatInspectionDrawingToleranceDisplay(point, { includeLegacyReason: true })}
        </p>
      </div>
      {isSelfInspectionOptions && showDropdown ? (
        <div className="grid grid-cols-2 gap-1.5">
          <label className="grid min-w-0 gap-0.5 text-sm font-semibold">
            測定値選択
            <div className={inspectionDrawingBoundedSelectShellClassName}>
              <select
                value=""
                disabled={readOnly}
                className={clsx(inspectionDrawingMeasurementValueSelectClassName, compactInputClassName)}
                onChange={(e) => {
                  const v = e.target.value;
                  if (!v) return;
                  if (showDimensionHundredths) {
                    setDimensionTenthsBase(v);
                    setPendingHundredthsDigit(null);
                    return;
                  }
                  setDimensionTenthsBase(null);
                  onValueChange(v);
                  emitCommit(v, 'dropdown');
                }}
              >
                <option value=""></option>
                {optionResult.options.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
          </label>
          <label className="grid min-w-0 gap-0.5 text-sm font-semibold">
            測定値（直接入力）
            {manualInputField}
          </label>
          {showDimensionHundredths ? (
            <div className="col-span-2 grid gap-0.5 rounded border border-white/10 bg-slate-950/40 p-1">
              <div className="flex items-center justify-between gap-2 text-sm">
                <span className="font-semibold text-white/75">
                  {dimensionKeypadDigitCount === 2 ? '百分台・千分台' : '百分台'}
                </span>
                <div
                  className="flex items-center gap-0.5 font-mono text-base text-amber-200"
                  data-testid="inspection-drawing-dimension-digit-slots"
                >
                  <span>{dimensionTenthsPrefix}</span>
                  {dimensionKeypadDigitCount === 2 ? (
                    <button
                      type="button"
                      aria-label="百分台を入れ直す"
                      disabled={readOnly}
                      className={dimensionDigitSlotClassName(dimensionEntryInProgress && dimensionActiveSlot === 0)}
                      onClick={() => setPendingHundredthsDigit(null)}
                    >
                      {pendingHundredthsDigit ?? ''}
                    </button>
                  ) : (
                    <span className={dimensionDigitSlotClassName(dimensionEntryInProgress)} />
                  )}
                  {dimensionKeypadDigitCount === 2 ? (
                    <span className={dimensionDigitSlotClassName(dimensionActiveSlot === 1)} />
                  ) : null}
                </div>
              </div>
              <div
                className={clsx(
                  'grid gap-1',
                  hundredthsKeypadLayout === 'singleRowCompact' ? 'grid-cols-10' : 'grid-cols-5'
                )}
                data-testid="inspection-drawing-hundredths-keypad"
              >
                {Array.from({ length: 10 }, (_, digit) => (
                  <button
                    key={digit}
                    type="button"
                    disabled={readOnly || (!dimensionTenthsBase && !point.testValue.trim())}
                    className={clsx(
                      // transition-none は、保存で次の件へ移ったときに、薄くなるのを遅らせないため(index.css の data-saving)。
                      'min-w-0 rounded-md border border-white/20 bg-slate-950/60 font-bold text-white transition-none hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40',
                      hundredthsKeypadLayout === 'singleRowCompact'
                        ? 'h-[22px] min-h-[22px] text-base leading-none'
                        : 'min-h-11 text-lg',
                      'press-color'
                    )}
                    onClick={() => handleDimensionHundredthsClick(digit)}
                  >
                    {digit}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <>
          {showDropdown ? (
            <label className="grid gap-1 text-sm font-semibold">
              測定値選択
              <div className={inspectionDrawingBoundedSelectShellClassName}>
                <select
                  value=""
                  disabled={readOnly}
                  className={inspectionDrawingMeasurementValueSelectClassName}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (!v) return;
                    onValueChange(v);
                    emitCommit(v, 'dropdown');
                  }}
                >
                  <option value=""></option>
                  {optionResult.options.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>
            </label>
          ) : null}
          <label className={clsx('grid text-sm font-semibold', isSelfInspectionOptions ? 'gap-0.5' : 'gap-1')}>
            測定値{showDropdown ? '（直接入力）' : ''}
            {manualInputField}
          </label>
        </>
      )}
      {dropdownHint ? <p className="text-xs text-white/55">{dropdownHint}</p> : null}
      {showInputStatus ? (
        <p className={clsx('text-base font-bold', STATUS_CLASS[inputStatus])} data-testid="inspection-drawing-input-status">
          {MEASUREMENT_POINT_INPUT_STATUS_LABEL[inputStatus]}
        </p>
      ) : null}
    </div>
  );
}
