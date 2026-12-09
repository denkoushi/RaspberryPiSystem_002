import {
  buildDefaultInspectionDrawingMeasurementLabelSettings,
  buildInspectionDrawingToleranceCandidateValuesForLabel,
  INSPECTION_DRAWING_DEPTH_MODE_MEASURED,
  INSPECTION_DRAWING_DEPTH_MODE_THROUGH,
  isInspectionDrawingDepthLabel,
  isInspectionDrawingGaugeLabel,
  isInspectionDrawingThroughDepthMode,
  resolveInspectionDrawingToleranceKindForLabel,
  type InspectionDrawingMeasurementLabelSetting
} from '@raspi-system/shared-types';
import clsx from 'clsx';
import { useEffect, useState, type ReactNode } from 'react';

import { Button } from '../../../components/ui/Button';
import { Input } from '../../../components/ui/Input';

import { resolveInspectionDrawingCandidateTolerance } from './inspectionDrawingCandidateTolerance';
import {
  inspectionDrawingBoundedSelectClassName,
  inspectionDrawingBoundedSelectShellClassName,
  inspectionDrawingPointNameInlineClassName,
  inspectionDrawingPointNameInlineLabelClassName,
  inspectionDrawingPointSettingDeleteButtonClassName,
  inspectionDrawingPointSettingInputClassName,
  inspectionDrawingPointSettingNominalInlineClassName,
  inspectionDrawingPointSettingNominalInputClassName,
  inspectionDrawingPointSettingPanelClassName,
  inspectionDrawingPointSettingSingleRowClassName
} from './inspectionDrawingKioskUi';
import {
  buildMeasurementLabelSelectOptions,
  INSPECTION_DRAWING_MEASUREMENT_LABEL_OPTIONS
} from './inspectionDrawingMeasurementLabelOptions';
import { inspectionDrawingSopTargetProps } from './inspectionDrawingSopAnnotations';
import { buildGeometricTolerancePointPatch } from './markerNumbering';
import {
  INSPECTION_DRAWING_SURFACE_SIDE_OPTIONS,
  INSPECTION_DRAWING_THREAD_NOMINAL_OPTIONS
} from './measurementPointSupplement';

import type {
  PartMeasurementDrawingOcrCandidateDto,
  PartMeasurementDrawingOcrStatus
} from '../types';
import type { InspectionDrawingPoint } from './types';

type Props = {
  point: InspectionDrawingPoint;
  disabled?: boolean;
  onChange: (patch: Partial<InspectionDrawingPoint>) => void;
  onRemove?: () => void;
  onRemoveAll?: () => void;
  ocrCandidates?: PartMeasurementDrawingOcrCandidateDto[];
  ocrCandidateStatus?: PartMeasurementDrawingOcrStatus | null;
  ocrCandidateLoading?: boolean;
  ocrCandidateError?: string | null;
  /** 候補を押したとき。2 つの和のときは candidate を渡さない */
  onApplyOcrCandidate?: (valueText: string, candidate?: PartMeasurementDrawingOcrCandidateDto) => void;
  measurementLabelSettings?: readonly InspectionDrawingMeasurementLabelSetting[];
  /** 丸数字/矢視モード行（Sidebar が組み立てる） */
  modeChrome?: ReactNode;
  /** 使用中の丸数字（入替先の候補） */
  markerNos?: readonly number[];
  /** 選択点の丸数字を指定番号と入れ替える */
  onSwapMarkerNo?: (targetMarkerNo: number) => void;
};

const DEFAULT_MEASUREMENT_LABEL_SETTINGS = buildDefaultInspectionDrawingMeasurementLabelSettings();

const toleranceCandidateChipClassName =
  'min-h-7 rounded border border-cyan-300/40 bg-cyan-950/70 px-2 text-cyan-50 disabled:opacity-50';

/** 候補 2 つの和。浮動小数の誤差（0.1+0.2）を落とす */
export function formatCandidateSum(sum: number): string {
  return String(Number(sum.toFixed(4)));
}

type ToleranceCandidateInputProps = {
  value: string;
  candidateValues: readonly string[];
  disabled: boolean;
  onValueChange: (value: string) => void;
};

function ToleranceCandidateInput({
  value,
  candidateValues,
  disabled,
  onValueChange
}: ToleranceCandidateInputProps) {
  const [draftValue, setDraftValue] = useState(value);
  const [isFocused, setIsFocused] = useState(false);

  useEffect(() => {
    setDraftValue(value);
  }, [value]);

  const showCandidates = isFocused && !disabled;

  return (
    <div className="relative">
      <Input
        type="text"
        inputMode="decimal"
        value={draftValue}
        onFocus={() => setIsFocused(true)}
        onBlur={() => setIsFocused(false)}
        onChange={(event) => {
          setDraftValue(event.target.value);
          onValueChange(event.target.value);
        }}
        className={inspectionDrawingPointSettingInputClassName}
        disabled={disabled}
      />
      {showCandidates ? (
        <div
          className="absolute left-0 right-0 top-full z-10 mt-1 flex min-h-8 flex-wrap items-center gap-1 rounded border border-cyan-300/20 bg-slate-950/95 p-1 text-[0.8rem] font-semibold shadow-md"
          role="listbox"
          aria-label="公差候補"
        >
          {candidateValues.map((candidate) => (
            <button
              key={candidate}
              type="button"
              role="option"
              disabled={disabled}
              className={toleranceCandidateChipClassName}
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onClick={() => {
                setDraftValue(candidate);
                onValueChange(candidate);
              }}
            >
              {candidate}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** 作成/編集画面右欄 — 測定点の名称・基準・公差（本番・開発プレビュー共通） */
export function InspectionDrawingPointSettingsPanel({
  point,
  disabled = false,
  onChange,
  onRemove,
  onRemoveAll,
  ocrCandidates = [],
  ocrCandidateStatus = null,
  ocrCandidateLoading = false,
  ocrCandidateError = null,
  onApplyOcrCandidate,
  measurementLabelSettings,
  modeChrome,
  markerNos = [],
  onSwapMarkerNo
}: Props) {
  const [markerPickerPointId, setMarkerPickerPointId] = useState<string | null>(null);
  /** 「＋」: 候補を 2 つ押して和を基準値にする（ピッチなど図面に無い寸法用）。先に押した値を持つ */
  const [sumMode, setSumMode] = useState(false);
  const [sumFirstValue, setSumFirstValue] = useState<string | null>(null);
  const candidateSignature = ocrCandidates.map((candidate) => candidate.valueText).join('|');
  useEffect(() => {
    setSumMode(false);
    setSumFirstValue(null);
  }, [point.id, candidateSignature]);
  const markerPickerOpen = markerPickerPointId === point.id;
  const setMarkerPickerOpen = (open: boolean) => setMarkerPickerPointId(open ? point.id : null);
  const canSwapMarkerNo = Boolean(onSwapMarkerNo) && !disabled && markerNos.length > 1;
  const effectiveMeasurementLabelSettings =
    measurementLabelSettings && measurementLabelSettings.length > 0
      ? measurementLabelSettings
      : DEFAULT_MEASUREMENT_LABEL_SETTINGS;
  const labelOptions = buildMeasurementLabelSelectOptions(point.name, effectiveMeasurementLabelSettings);
  const toleranceKind = resolveInspectionDrawingToleranceKindForLabel(
    point.name,
    effectiveMeasurementLabelSettings
  );
  const toleranceCandidateValues = buildInspectionDrawingToleranceCandidateValuesForLabel(
    point.name,
    effectiveMeasurementLabelSettings
  );
  const isGeometricTolerance = toleranceKind === 'geometric';
  const isPipeThreadJudgement = point.threadNominal === '管用';
  const showDepthMode = !isPipeThreadJudgement && isInspectionDrawingDepthLabel(point.name);
  const showGaugeMode = !isPipeThreadJudgement && isInspectionDrawingGaugeLabel(point.name);
  const isGauge = showGaugeMode && point.valueKind === 'judgement';
  const isThrough = showDepthMode && isInspectionDrawingThroughDepthMode(point.depthMode);
  const isAlternativeMode = isThrough || isGauge;
  const toleranceInputsDisabled = disabled || isThrough;
  const threadNominal = point.threadNominal ?? '';
  const surfaceSide = point.surfaceSide ?? '';
  const supplementText = point.supplementText ?? '';
  const showOcrCandidateRow =
    !isPipeThreadJudgement &&
    !isThrough &&
    (ocrCandidateLoading ||
      ocrCandidateError ||
      ocrCandidates.length > 0 ||
      ocrCandidateStatus === 'failed');
  const handleNameChange = (name: string) => {
    if (isPipeThreadJudgement) return;
    const nextKind = resolveInspectionDrawingToleranceKindForLabel(
      name,
      effectiveMeasurementLabelSettings
    );
    const nextDepthMode = isInspectionDrawingDepthLabel(name)
      ? point.depthMode ?? INSPECTION_DRAWING_DEPTH_MODE_MEASURED
      : INSPECTION_DRAWING_DEPTH_MODE_MEASURED;
    onChange({
      name,
      depthMode: nextDepthMode,
      ...(!isInspectionDrawingGaugeLabel(name) && point.valueKind === 'judgement'
        ? { valueKind: 'numeric' }
        : {}),
      ...(nextKind === 'geometric'
        ? buildGeometricTolerancePointPatch(point.nominalRaw)
        : {})
    });
  };
  const handleThreadNominalChange = (threadNominal: string) => {
    if (threadNominal === '管用') {
      onChange({
        threadNominal,
        name: 'ネジ穴深さ',
        valueKind: 'judgement',
        depthMode: INSPECTION_DRAWING_DEPTH_MODE_MEASURED,
        nominalRaw: '',
        upperToleranceRaw: '',
        lowerToleranceRaw: '',
        legacyAbsoluteBounds: undefined
      });
      return;
    }
    if (point.valueKind === 'judgement' || point.threadNominal === '管用') {
      onChange({
        threadNominal,
        valueKind: 'numeric',
        depthMode: INSPECTION_DRAWING_DEPTH_MODE_MEASURED
      });
      return;
    }
    onChange({ threadNominal });
  };
  const handleDepthModeChange = (next: typeof INSPECTION_DRAWING_DEPTH_MODE_MEASURED | typeof INSPECTION_DRAWING_DEPTH_MODE_THROUGH) => {
    if (next === INSPECTION_DRAWING_DEPTH_MODE_THROUGH) {
      onChange({
        depthMode: next,
        nominalRaw: '',
        upperToleranceRaw: '',
        lowerToleranceRaw: '',
        legacyAbsoluteBounds: undefined
      });
      return;
    }
    onChange({ depthMode: next });
  };
  const handleNominalBlur = () => {
    if (toleranceKind !== 'dimension' || isThrough) return;
    if (point.legacyAbsoluteBounds || point.upperToleranceRaw.trim() || point.lowerToleranceRaw.trim()) return;
    const nominalRaw = point.nominalRaw.trim().replace(/,/g, '');
    const nominal = Number(nominalRaw);
    if (!nominalRaw || !Number.isFinite(nominal)) return;
    // 管用ねじの判定は深さとして扱わない(showDepthMode と同じ)。
    const tolerance = resolveInspectionDrawingCandidateTolerance(null, nominal, isPipeThreadJudgement ? '' : point.name);
    const patch: Partial<InspectionDrawingPoint> = {};
    if (tolerance.upperTolerance !== null) patch.upperToleranceRaw = tolerance.upperTolerance;
    if (tolerance.lowerTolerance !== null) patch.lowerToleranceRaw = tolerance.lowerTolerance;
    if (Object.keys(patch).length > 0) onChange(patch);
  };
  const handleUpperLimitChange = (value: string) => {
    onChange(buildGeometricTolerancePointPatch(value));
  };
  const geometricRangeUpper = point.nominalRaw.trim() || '-';

  return (
    <div className={inspectionDrawingPointSettingPanelClassName}>
      <div className="flex items-center gap-2">
        <p className="text-[1.02rem] font-bold">測定点</p>
        {canSwapMarkerNo ? (
          <button
            type="button"
            aria-expanded={markerPickerOpen}
            aria-label={`番号 ${point.markerNo} を入れ替える`}
            className="inline-flex h-10 items-center gap-1 rounded-lg border-2 border-cyan-300 bg-cyan-950 px-2.5 text-[1.15rem] font-extrabold tabular-nums text-cyan-200"
            onClick={() => setMarkerPickerOpen(!markerPickerOpen)}
          >
            {point.markerNo}
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={3}>
              <path d="M4 20h4L19 9l-4-4L4 16z" />
            </svg>
          </button>
        ) : (
          <span className="text-[1.15rem] font-extrabold tabular-nums text-cyan-200">{point.markerNo}</span>
        )}
      </div>
      {canSwapMarkerNo && markerPickerOpen ? (
        <div
          className="rounded-lg border border-cyan-300/70 bg-cyan-950/60 p-1.5"
          role="group"
          aria-label="入れ替える番号"
        >
          <p className="mb-1 text-xs font-bold text-cyan-200">入れ替える番号</p>
          <div className="flex flex-wrap gap-1.5">
            {markerNos.map((no) => {
              const current = no === point.markerNo;
              return (
                <button
                  key={no}
                  type="button"
                  aria-pressed={current}
                  aria-label={`番号 ${no}`}
                  className={clsx(
                    'flex h-11 w-11 items-center justify-center rounded-full text-[1.05rem] font-extrabold tabular-nums',
                    current
                      ? 'bg-cyan-300 text-cyan-950'
                      : 'bg-white text-slate-900 ring-2 ring-slate-400'
                  )}
                  onClick={() => {
                    setMarkerPickerOpen(false);
                    if (!current) onSwapMarkerNo?.(no);
                  }}
                >
                  {no}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      {modeChrome}
      <label className={inspectionDrawingPointNameInlineClassName} title={point.name || '名称'}>
        <span className={inspectionDrawingPointNameInlineLabelClassName}>名称</span>
        <div className={clsx(inspectionDrawingBoundedSelectShellClassName, 'min-w-0 flex-1')}>
          <select
            {...inspectionDrawingSopTargetProps('measurement-name')}
            value={point.name}
            onChange={(e) => handleNameChange(e.target.value)}
            className={inspectionDrawingBoundedSelectClassName}
            disabled={disabled || isPipeThreadJudgement}
            aria-label="名称"
            title={point.name || '選択'}
          >
            {labelOptions.map((opt) => (
              <option key={`${opt.value}-${opt.label}`} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </label>
      {showDepthMode || showGaugeMode ? (
        <div
          {...(showDepthMode ? inspectionDrawingSopTargetProps('depth-mode') : {})}
          className="grid grid-cols-2 gap-1.5"
          role="group"
          aria-label={showGaugeMode ? 'ゲージ切替' : '通し切替'}
        >
          {[false, true].map((alternative) => (
            <button
              key={String(alternative)}
              type="button"
              disabled={disabled}
              className={
                alternative === isAlternativeMode
                  ? 'min-h-8 rounded-md bg-cyan-300 text-[0.82rem] font-extrabold text-cyan-950'
                  : 'min-h-8 rounded-md border border-white/15 bg-slate-950 text-[0.82rem] font-extrabold text-white/60'
              }
              aria-pressed={alternative === isAlternativeMode}
              onClick={() => showGaugeMode
                ? onChange({ valueKind: alternative ? 'judgement' : 'numeric' })
                : handleDepthModeChange(alternative ? INSPECTION_DRAWING_DEPTH_MODE_THROUGH : INSPECTION_DRAWING_DEPTH_MODE_MEASURED)}
            >
              {!alternative ? '測定' : showGaugeMode ? 'ゲージ' : '通し'}
            </button>
          ))}
        </div>
      ) : null}
      <div className={inspectionDrawingPointSettingSingleRowClassName}>
        <div
          {...inspectionDrawingSopTargetProps('face-thread')}
          className="grid grid-cols-[minmax(0,0.85fr)_minmax(0,1fr)_minmax(0,1.45fr)] gap-1.5"
        >
          <label className="grid min-w-0 gap-1 text-[0.82rem] font-semibold text-white/70">
            面
            <div className={inspectionDrawingBoundedSelectShellClassName}>
              <select
                value={surfaceSide}
                onChange={(e) => onChange({ surfaceSide: e.target.value })}
                className={inspectionDrawingBoundedSelectClassName}
                disabled={disabled}
                title={surfaceSide || '面なし'}
              >
                <option value="">面なし</option>
                {INSPECTION_DRAWING_SURFACE_SIDE_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
          </label>
          <label className="grid min-w-0 gap-1 text-[0.82rem] font-semibold text-white/70">
            呼び径
            <div className={inspectionDrawingBoundedSelectShellClassName}>
              <select
                value={threadNominal}
                onChange={(e) => handleThreadNominalChange(e.target.value)}
                className={inspectionDrawingBoundedSelectClassName}
                disabled={disabled}
                title={threadNominal || '呼び径なし'}
              >
                <option value="">呼び径なし</option>
                {INSPECTION_DRAWING_THREAD_NOMINAL_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
          </label>
          <label className="grid min-w-0 gap-1 text-[0.82rem] font-semibold text-white/70">
            直接入力
            <Input
              {...inspectionDrawingSopTargetProps('direct-label')}
              type="text"
              value={supplementText}
              onChange={(e) => onChange({ supplementText: e.target.value })}
              className={inspectionDrawingPointSettingInputClassName}
              disabled={disabled}
              placeholder="例: 2箇所"
            />
          </label>
        </div>
      </div>
      {isPipeThreadJudgement ? (
        <p className="rounded border border-cyan-300/25 bg-cyan-950/40 px-2 py-2 text-[0.9rem] font-semibold text-cyan-100">
          管用ネジ形状をOK/NGで判定します。数値の基準値・公差・測定／通しは設定しません。
        </p>
      ) : (
      <div className={inspectionDrawingPointSettingSingleRowClassName}>
        <div className="grid min-w-0 gap-1">
          <label
            className={inspectionDrawingPointSettingNominalInlineClassName}
            {...(!isGeometricTolerance ? inspectionDrawingSopTargetProps('nominal-value') : {})}
          >
            <span className="shrink-0 text-[1rem] font-semibold">
              {isGeometricTolerance ? '上限値' : '基準値'}
            </span>
            {isGeometricTolerance ? (
              <div className="w-[7.5rem] shrink-0">
                <ToleranceCandidateInput
                  value={point.nominalRaw}
                  candidateValues={toleranceCandidateValues}
                  onValueChange={handleUpperLimitChange}
                  disabled={toleranceInputsDisabled}
                />
              </div>
            ) : (
              <Input
                type="text"
                inputMode="decimal"
                value={point.nominalRaw}
                onChange={(e) => onChange({ nominalRaw: e.target.value })}
                onBlur={handleNominalBlur}
                className={inspectionDrawingPointSettingNominalInputClassName}
                disabled={toleranceInputsDisabled}
              />
            )}
          </label>
          {isThrough ? (
            <p className="rounded border border-cyan-300/25 bg-cyan-950/40 px-2 py-1 text-[0.82rem] font-semibold text-cyan-100">
              通し穴として記録します（基準値・公差なし / 判定スキップ）
            </p>
          ) : null}
          {showOcrCandidateRow ? (
            <div
              {...inspectionDrawingSopTargetProps('ocr-candidate')}
              className="flex min-h-8 flex-wrap items-center gap-1 text-[0.8rem] font-semibold"
            >
              {ocrCandidateLoading ? <span className="text-cyan-100/75">OCR確認中</span> : null}
              {!ocrCandidateLoading && ocrCandidateStatus === 'failed' ? (
                <span className="text-amber-200">OCR失敗</span>
              ) : null}
              {ocrCandidateError ? <span className="text-amber-200">{ocrCandidateError}</span> : null}
              {ocrCandidates.map((candidate) => (
                <button
                  key={`${candidate.valueText}-${candidate.xRatio}-${candidate.yRatio}`}
                  type="button"
                  disabled={disabled || !onApplyOcrCandidate}
                  className={clsx(
                    toleranceCandidateChipClassName,
                    sumMode && sumFirstValue === candidate.valueText && 'ring-2 ring-amber-300'
                  )}
                  aria-pressed={sumMode && sumFirstValue === candidate.valueText ? true : undefined}
                  onClick={() => {
                    if (!onApplyOcrCandidate) return;
                    if (!sumMode) {
                      onApplyOcrCandidate(candidate.valueText, candidate);
                      return;
                    }
                    if (sumFirstValue === null) {
                      setSumFirstValue(candidate.valueText);
                      return;
                    }
                    const sum = Number(sumFirstValue) + Number(candidate.valueText);
                    setSumMode(false);
                    setSumFirstValue(null);
                    if (!Number.isFinite(sum)) return;
                    onApplyOcrCandidate(formatCandidateSum(sum));
                  }}
                  title={`raw: ${candidate.rawText}`}
                >
                  {candidate.valueText}
                </button>
              ))}
              {ocrCandidates.length >= 2 ? (
                <button
                  type="button"
                  disabled={disabled || !onApplyOcrCandidate}
                  aria-label="2つの和"
                  aria-pressed={sumMode}
                  className={clsx(
                    toleranceCandidateChipClassName,
                    'min-w-8 px-2',
                    sumMode && 'bg-amber-400/25 ring-2 ring-amber-300'
                  )}
                  onClick={() => {
                    setSumMode((prev) => !prev);
                    setSumFirstValue(null);
                  }}
                  title="候補を2つ押して、その和を基準値にする"
                >
                  ＋
                </button>
              ) : null}
              {sumMode ? (
                <span className="text-amber-200">{sumFirstValue === null ? '1つ目' : `${sumFirstValue}＋`}</span>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
      )}
      {isPipeThreadJudgement || isThrough ? null : isGeometricTolerance ? (
        <p className="rounded border border-cyan-300/25 bg-cyan-950/40 px-2 py-1 text-[0.92rem] font-semibold text-cyan-100">
          合格範囲 0〜{geometricRangeUpper}
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-1.5">
          <label
            {...inspectionDrawingSopTargetProps('upper-tolerance')}
            className="grid gap-1 text-[1rem] font-semibold"
          >
            上限公差
            <ToleranceCandidateInput
              value={point.upperToleranceRaw}
              candidateValues={toleranceCandidateValues}
              onValueChange={(value) => onChange({ upperToleranceRaw: value })}
              disabled={toleranceInputsDisabled}
            />
          </label>
          <label
            {...inspectionDrawingSopTargetProps('lower-tolerance')}
            className="grid gap-1 text-[1rem] font-semibold"
          >
            下限公差
            <ToleranceCandidateInput
              value={point.lowerToleranceRaw}
              candidateValues={toleranceCandidateValues}
              onValueChange={(value) => onChange({ lowerToleranceRaw: value })}
              disabled={toleranceInputsDisabled}
            />
          </label>
        </div>
      )}
      {onRemove || onRemoveAll ? (
        <div className={onRemove && onRemoveAll ? 'grid grid-cols-2 gap-1.5' : 'grid grid-cols-1'}>
          {onRemove ? (
            <Button
              {...inspectionDrawingSopTargetProps('delete-one-point')}
              type="button"
              variant="secondary"
              className={inspectionDrawingPointSettingDeleteButtonClassName}
              disabled={disabled}
              onClick={onRemove}
            >
              一点削除
            </Button>
          ) : null}
          {onRemoveAll ? (
            <Button
              {...inspectionDrawingSopTargetProps('delete-all-points')}
              type="button"
              variant="secondary"
              className={inspectionDrawingPointSettingDeleteButtonClassName}
              disabled={disabled}
              onClick={onRemoveAll}
            >
              全削除
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** 将来の管理コンソール連携用（テスト・参照） */
export function getInspectionDrawingMeasurementLabelOptions(): readonly string[] {
  return INSPECTION_DRAWING_MEASUREMENT_LABEL_OPTIONS;
}
