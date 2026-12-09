import {
  buildDefaultInspectionDrawingMeasurementLabelSettings,
  buildInspectionDrawingToleranceCandidateValuesForLabel,
  isInspectionDrawingDepthLabel,
  isInspectionDrawingGaugeLabel,
  isInspectionDrawingThroughDepthMode
} from '@raspi-system/shared-types';
import { useState } from 'react';

import { invLabel } from '../../kiosk/inventory/inventoryUi';

import { buildMeasurementLabelSelectOptions } from './inspectionDrawingMeasurementLabelOptions';
import { inspectionDrawingPointPositionPatch } from './inspectionDrawingPointPosition';
import {
  formatCandidateSum,
  inspectionDrawingDepthModePatch,
  inspectionDrawingOcrPointPatch,
  inspectionDrawingPointNamePatch,
  inspectionDrawingThreadNominalPatch
} from './inspectionDrawingPointSettings';
import { InspectionDrawingValuePanel } from './InspectionDrawingValuePanel';
import { buildGeometricTolerancePointPatch, isInspectionDrawingJudgementPoint, pointUsesGeometricTolerance } from './markerNumbering';
import { INSPECTION_DRAWING_SURFACE_SIDE_OPTIONS, INSPECTION_DRAWING_THREAD_NOMINAL_OPTIONS } from './measurementPointSupplement';
import { TabletInspectionDrawingTenkey, type TabletInspectionDrawingKey } from './TabletInspectionDrawingTenkey';
import { tabletAction, tabletDangerAction, tabletField } from './tabletInspectionDrawingUi';

import type { PartMeasurementDrawingOcrCandidateDto } from '../types';
import type { useInspectionDrawingEditor } from './useInspectionDrawingEditor';

const numericFields = [
  ['nominalRaw', '基準値', 'w-[150px]'],
  ['upperToleranceRaw', '上限公差', 'w-32'],
  ['lowerToleranceRaw', '下限公差', 'w-32']
] as const;
type NumericField = typeof numericFields[number][0];

const nudgeControls = [
  ['left', '◀', '左へ'], ['up', '▲', '上へ'], ['down', '▼', '下へ'], ['right', '▶', '右へ']
] as const;

const defaultSettings = buildDefaultInspectionDrawingMeasurementLabelSettings();
const row = 'flex min-w-0 items-center gap-2';
const label = `${invLabel} whitespace-nowrap`;
const candidateButton = 'min-h-12 shrink-0 rounded-full border border-cyan-700 bg-sky-950 px-3 text-[15px] font-bold text-cyan-100 disabled:opacity-40';

function editNumericValue(value: string, key: Exclude<TabletInspectionDrawingKey, '次へ' | '±'>) {
  switch (key) {
    case '⌫': return value.slice(0, -1);
    case 'C': return '';
    case '−': return value.startsWith('-') ? value.slice(1) : `-${value.replace(/^\+/, '')}`;
    case '.': return value.includes('.') ? value : `${value === '' || value === '-' ? `${value}0` : value}.`;
    default: return value + key;
  }
}

type Props = {
  editor: ReturnType<typeof useInspectionDrawingEditor>;
  landscape: boolean;
  swapping: boolean;
  onToggleSwap: () => void;
  onNextPoint: () => boolean;
};

export function TabletInspectionDrawingPointControls({ editor, landscape, swapping, onToggleSwap, onNextPoint }: Props) {
  const { pointEditor, guidedTrial, contentReadOnly, busy } = editor;
  const { selectedPoint: point, selectedPointOcrState: ocr, mode, measurementLabelSettings } = pointEditor;
  const [field, setField] = useState<NumericField>('nominalRaw');
  const [sum, setSum] = useState<{ first: string | null } | null>(null);
  const disabled = busy || contentReadOnly || !point;
  const settings = measurementLabelSettings.length ? measurementLabelSettings : defaultSettings;
  const judging = !!point && isInspectionDrawingJudgementPoint(point);
  const through = isInspectionDrawingThroughDepthMode(point?.depthMode);
  const pipeThread = point?.threadNominal === '管用';
  const geometric = !!point && pointUsesGeometricTolerance(point, { measurementLabelSettings: settings });
  const disableNumbers = disabled || judging || through;
  const testing = mode === 'test' || mode === 'guidedTrial';
  const activeField = geometric ? 'nominalRaw' : field;

  const writeNumber = (value: string) => pointEditor.changeSelectedPoint(geometric
    ? buildGeometricTolerancePointPatch(value)
    : { [activeField]: value });
  const writeSymmetricTolerance = (value: string) => {
    const magnitude = value.replace(/^[+−-]/, '');
    if (magnitude && Number.isFinite(Number(magnitude))) {
      pointEditor.changeSelectedPoint({ upperToleranceRaw: magnitude, lowerToleranceRaw: `-${magnitude}` });
    }
  };
  const handleKey = (key: TabletInspectionDrawingKey) => {
    if (!point) return;
    if (key === '次へ') {
      const nextField = numericFields[numericFields.findIndex(([name]) => name === activeField) + 1]?.[0];
      if (nextField && !geometric && !through && !judging) {
        setField(nextField);
      } else if (onNextPoint()) {
        setField('nominalRaw');
      }
      return;
    }
    if (key === '±') {
      if (activeField !== 'nominalRaw') writeSymmetricTolerance(point.upperToleranceRaw || point.lowerToleranceRaw);
      return;
    }
    writeNumber(editNumericValue(point[activeField], key));
  };
  const applyOcrCandidate = (candidate: PartMeasurementDrawingOcrCandidateDto) => {
    if (!point) return;
    if (!sum) {
      pointEditor.updatePoint(point.id, inspectionDrawingOcrPointPatch(point, candidate.valueText, candidate, settings));
    } else if (sum.first === null) {
      setSum({ first: candidate.valueText });
    } else {
      const total = Number(sum.first) + Number(candidate.valueText);
      setSum(null);
      if (Number.isFinite(total)) {
        pointEditor.updatePoint(point.id, inspectionDrawingOcrPointPatch(point, formatCandidateSum(total), undefined, settings));
      }
    }
  };

  return (
    <div className={`grid min-w-0 grid-cols-[minmax(0,1fr)_280px] gap-x-3 gap-y-2 px-3 py-2 ${landscape
      ? '[grid-template-areas:"settings_settings"_"candidates_keypad"_"actions_keypad"]'
      : '[grid-template-areas:"settings_keypad"_"candidates_keypad"_"actions_keypad"]'}`}>
      <div className="flex min-w-0 flex-col gap-2 [grid-area:settings]">
        <div className={row}>
          <span className={label}>測定点</span>
          <button type="button" className={`${tabletAction} !px-2 ${swapping ? '!border-amber-300 !bg-amber-900' : ''}`}
            aria-label="入れ替える番号" aria-pressed={swapping} disabled={disabled || pointEditor.points.length < 2}
            onClick={onToggleSwap}>{point?.markerNo ?? '−'} ⇄</button>
          <label className={`${row} ${label}`}>名称
            <select aria-label="名称" className={`${tabletField} w-40 !px-2`} value={point?.name ?? ''} disabled={disabled || pipeThread}
              onChange={(event) => point && pointEditor.changeSelectedPoint(inspectionDrawingPointNamePatch(point, event.target.value, settings))}>
              {buildMeasurementLabelSelectOptions(point?.name ?? '', settings).map(({ value, label: option }) => (
                <option key={value} value={value}>{option}</option>
              ))}
            </select>
          </label>
          {point && !pipeThread && isInspectionDrawingGaugeLabel(point.name) && (
            <button type="button" className={`${tabletAction} !px-2 ${judging ? '!border-cyan-300 !bg-cyan-950' : ''}`}
              aria-pressed={judging} disabled={disabled}
              onClick={() => pointEditor.changeSelectedPoint({ valueKind: judging ? 'numeric' : 'judgement' })}>ゲージ</button>
          )}
          {point && !judging && isInspectionDrawingDepthLabel(point.name) && (
            <button type="button" className={`${tabletAction} !px-2 ${through ? '!border-cyan-300 !bg-cyan-950' : ''}`}
              aria-pressed={through} disabled={disabled} onClick={() => {
                setField('nominalRaw');
                pointEditor.changeSelectedPoint(inspectionDrawingDepthModePatch(through ? 'measured' : 'through'));
              }}>通し</button>
          )}
        </div>
        <div className={row}>
          <label className={`${row} ${label}`}>面
            <select aria-label="面" className={`${tabletField} w-24 !px-1`} value={point?.surfaceSide ?? ''} disabled={disabled}
              onChange={(event) => pointEditor.changeSelectedPoint({ surfaceSide: event.target.value })}>
              <option value="">面なし</option>
              {INSPECTION_DRAWING_SURFACE_SIDE_OPTIONS.map((side) => (
                <option key={side} value={side}>{side === '正面' ? '表' : side === '背面' ? '裏' : side}</option>
              ))}
            </select>
          </label>
          <label className={`${row} ${label}`}>呼び径
            <select aria-label="呼び径" className={`${tabletField} w-[110px] !px-1`} value={point?.threadNominal ?? ''} disabled={disabled}
              onChange={(event) => point && pointEditor.changeSelectedPoint(inspectionDrawingThreadNominalPatch(point, event.target.value))}>
              <option value="">呼び径なし</option>
              {INSPECTION_DRAWING_THREAD_NOMINAL_OPTIONS.map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
          </label>
          <label className={`${row} ${label}`}>直接入力
            <input className={`${tabletField} w-24 !px-1`} placeholder="例: 2箇所" value={point?.supplementText ?? ''}
              disabled={disabled} onChange={(event) => pointEditor.changeSelectedPoint({ supplementText: event.target.value })} />
          </label>
        </div>
        <div className={row}>
          {numericFields.map(([name, caption, width]) => (
            <label key={name} className={`grid min-w-0 gap-1 ${label} ${width}`}>
              {caption}
              <input type="text" inputMode="none" readOnly placeholder="—" value={point?.[name] ?? ''}
                disabled={disableNumbers || (geometric && name !== 'nominalRaw')}
                onFocus={() => setField(name)} onClick={() => setField(name)}
                className={`${tabletField} h-[52px] border-2 text-right !text-[22px] font-extrabold tabular-nums ${activeField === name ? '!border-cyan-300 !bg-cyan-950' : ''}`} />
            </label>
          ))}
        </div>
      </div>
      <div className={`flex min-h-12 gap-1.5 [grid-area:candidates] [scrollbar-width:none] ${landscape
        ? 'max-h-[102px] flex-wrap content-start overflow-y-auto'
        : 'items-center overflow-x-auto'}`}>
        {!judging && !through && activeField === 'nominalRaw' && (
          <>
            {ocr?.loading && <span className={label}>OCR確認中</span>}
            {ocr?.error && <span role="alert" className={label}>{ocr.error}</span>}
            {!ocr?.loading && ocr?.status === 'failed' && <span role="status" className={label}>OCR失敗</span>}
            {ocr?.candidates.map((candidate) => (
              <button key={`${candidate.valueText}-${candidate.xRatio}-${candidate.yRatio}`} type="button"
                className={candidateButton} disabled={disabled} title={candidate.rawText}
                aria-pressed={sum ? sum.first === candidate.valueText : undefined} onClick={() => applyOcrCandidate(candidate)}>
                {candidate.dimensionText || candidate.valueText}
              </button>
            ))}
            {(ocr?.candidates.length ?? 0) >= 2 && (
              <button type="button" className={candidateButton} aria-label="2つの値の和" aria-pressed={sum !== null}
                disabled={disabled} onClick={() => setSum(sum ? null : { first: null })}>＋</button>
            )}
          </>
        )}
        {point && !disableNumbers && activeField !== 'nominalRaw' &&
          buildInspectionDrawingToleranceCandidateValuesForLabel(point.name, settings).map((value) => (
            <button key={value} type="button" className={candidateButton}
              onClick={() => value.startsWith('±') ? writeSymmetricTolerance(value.slice(1)) : writeNumber(value)}>{value}</button>
          ))}
      </div>
      <div className={`flex items-center gap-2 [grid-area:actions] ${landscape ? 'flex-col !items-start justify-between' : 'self-end'}`}>
        <button type="button" className={tabletDangerAction} disabled={disabled} onClick={pointEditor.removeSelected}>一点削除</button>
        <div className={landscape ? 'grid grid-cols-2 gap-1.5' : 'ml-auto flex gap-1.5'} role="group" aria-label="位置の微調整">
          {nudgeControls.map(([direction, glyph, caption]) => (
            <button type="button" key={direction} aria-label={caption} className={`${tabletAction} !px-0`} disabled={disabled}
              onClick={() => point && pointEditor.changeSelectedPoint(inspectionDrawingPointPositionPatch(point, direction))}>
              {glyph}
            </button>
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-col justify-end gap-2 [grid-area:keypad]">
        {testing ? (
          <>
            <div className="[&_button]:min-h-12 [&_input]:min-h-12 [&_select]:min-h-12">
              <InspectionDrawingValuePanel point={point} measurementLabelSettings={settings} readOnly={contentReadOnly || busy}
                onValueChange={pointEditor.changeTestValue}
                onCommitValue={mode === 'guidedTrial' ? guidedTrial.handleCommitValue : undefined} />
            </div>
            {mode === 'guidedTrial' && <button type="button" className={tabletAction} onClick={guidedTrial.resumeTrial}>再開</button>}
            {mode === 'guidedTrial' && guidedTrial.hint && <p role="status" className="text-sm text-inv-muted">{guidedTrial.hint}</p>}
          </>
        ) : (
          <TabletInspectionDrawingTenkey disabled={disableNumbers} nextDisabled={disabled} onKey={handleKey} landscape={landscape} />
        )}
      </div>
    </div>
  );
}
