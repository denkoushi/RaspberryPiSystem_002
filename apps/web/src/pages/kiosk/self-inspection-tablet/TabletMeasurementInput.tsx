import { useEffect, useMemo, useState } from 'react';

import { formatInspectionDrawingToleranceDisplay } from '../../../features/part-measurement/inspection-drawing/inspectionDrawingToleranceDisplay';
import { templateItemToDrawingPoint } from '../../../features/part-measurement/inspection-drawing/markerNumbering';
import { formatInspectionDrawingPointDisplayName } from '../../../features/part-measurement/inspection-drawing/measurementPointSupplement';
import {
  applyHundredthsDigitToDimensionValue, applyThousandthsDigitToDimensionValue,
  buildSelfInspectionDimensionTenthsOptions, resolveSelfInspectionDimensionKeypadDigitCount,
  resolveSelfInspectionMeasurementValueInputKind
} from '../../../features/part-measurement/inspection-drawing/selfInspectionDimensionValueInput';
import { buildSelfInspectionMeasurementValueOptions } from '../../../features/part-measurement/inspection-drawing/selfInspectionMeasurementValueOptions';
import { TabletInspectionDrawingTenkey, type TabletInspectionDrawingKey } from '../../../features/part-measurement/inspection-drawing/TabletInspectionDrawingTenkey';
import { buildSelfInspectionFingerValues, type FingerRange, type FingerValue } from '../../../features/part-measurement/selfInspectionFingerValues';
import { resolveSelfInspectionTemplateItemInputStatus, savedTemplateItemToleranceBounds } from '../../../features/part-measurement/selfInspectionTemplateItemInputStatus';

import type { PartMeasurementTemplateItemDto } from '../../../features/part-measurement/types';
import type { ReactNode } from 'react';

const preference = 'tablet-self-inspection-candidates';

type InputProps = {
  item: PartMeasurementTemplateItemDto;
  value: string;
  disabled: boolean;
  onCommit: (value: string, confirmed: boolean) => void;
  onStart: () => void;
  slots: ReactNode;
};

function readMode() {
  try { return localStorage.getItem(preference) === 'true'; }
  catch { return false; }
}

export function TabletMeasurementInput({ item, value, disabled, onCommit, onStart, slots }: InputProps) {
  const [board, setBoard] = useState(readMode);
  const [buffer, setBuffer] = useState('');
  const point = useMemo(() => templateItemToDrawingPoint(item), [item]);
  const displayed = buffer || value;
  const status = resolveSelfInspectionTemplateItemInputStatus(item, displayed);
  const tolerance = formatInspectionDrawingToleranceDisplay(point).replace(/^基準 /, '');
  const toggle = () => {
    setBuffer('');
    setBoard(!board);
    try { localStorage.setItem(preference, String(!board)); }
    catch { /* Storage may be unavailable. */ }
  };
  const commit = (next: string, confirmed = false) => {
    if (disabled) return;
    setBuffer('');
    onCommit(next, confirmed);
  };

  return <>
    <div className="tsi-controls">
      {slots}
      <div className="tsi-point">
        <b>{formatInspectionDrawingPointDisplayName(point)}（No.{point.markerNo}）</b>
        <span>{tolerance === '-' ? '' : tolerance}</span>
        <output className={status === 'ng' || status === 'invalid' ? 'text-red-300' : 'text-amber-200'}>
          {displayed === 'PASS' ? 'OK' : displayed === 'FAIL' ? 'NG' : displayed}
        </output>
      </div>
      <button className="tsi-btn tsi-toggle" aria-pressed={board} onClick={toggle}>候補</button>
    </div>
    <div className="tsi-input" onPointerDownCapture={disabled ? undefined : onStart}>
      {board ? <CandidateBoard item={item} disabled={disabled} onCommit={commit} /> :
        <DirectInput item={item} disabled={disabled} onCommit={commit} buffer={buffer} setBuffer={setBuffer} />}
    </div>
  </>;
}

type PanelProps = Pick<InputProps, 'item' | 'disabled' | 'onCommit'>;

function CandidateBoard({ item, disabled, onCommit }: PanelProps) {
  const [ranges, setRanges] = useState<FingerRange[]>([]);
  const [armed, setArmed] = useState<{ value: string; until: number } | null>(null);
  const range = ranges.at(-1);
  const rows = useMemo(() => buildSelfInspectionFingerValues(templateItemToDrawingPoint(item), item, range), [item, range]);
  const groups = Boolean(rows[0]?.values[0]?.range);
  const judgement = item.valueKind === 'judgement';

  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(null), Math.max(0, armed.until - Date.now()));
    return () => window.clearTimeout(timer);
  }, [armed]);

  function choose(tile: FingerValue) {
    if (tile.range) {
      setRanges([...ranges, tile.range]);
      return;
    }
    const now = Date.now();
    if (tile.outOfTolerance && (armed?.value !== tile.value || now >= armed.until)) {
      setArmed({ value: tile.value, until: now + 3000 });
      return;
    }
    setArmed(null);
    setRanges([]);
    onCommit(tile.value, tile.outOfTolerance);
  }

  return <>
    {range && <button className="tsi-btn self-end" onClick={() => {
      setArmed(null);
      setRanges(ranges.slice(0, -1));
    }}>戻る</button>}
    <div className={`tsi-board ${judgement ? 'tsi-judgement' : groups ? 'tsi-groups' : 'tsi-values'}`}
      style={{ '--rows': rows.length, '--pairs': Math.ceil(rows.flatMap(row => row.values).length / 2) } as React.CSSProperties}>
      {!groups && !judgement && rows.map((row, i) => <b key={row.prefix}
        style={{ '--row': i + 1, '--column': rows.length - i } as React.CSSProperties}>{row.prefix}</b>)}
      {rows.flatMap((row, i) => row.values.map(tile =>
        <button key={tile.value} className="press-color" disabled={disabled} data-nominal={tile.nominal}
          data-out={tile.outOfTolerance || tile.value === 'FAIL'} aria-pressed={armed?.value === tile.value}
          style={{ '--row': i + 1, '--digit': tile.column, '--column': rows.length - i } as React.CSSProperties}
          onClick={() => choose(tile)}>{tile.label}</button>))}
    </div>
  </>;
}

function DirectInput({ item, disabled, onCommit, buffer, setBuffer }: PanelProps & {
  buffer: string;
  setBuffer: (value: string) => void;
}) {
  const [base, setBase] = useState('');
  const [hundredth, setHundredth] = useState<number | null>(null);
  const judgement = item.valueKind === 'judgement';
  const { digits, options } = useMemo(() => {
    const point = templateItemToDrawingPoint(item);
    const bounds = savedTemplateItemToleranceBounds(item);
    const useDigits = !bounds.isThrough && item.decimalPlaces >= 2 &&
      resolveSelfInspectionMeasurementValueInputKind(point) === 'dimension_hundredths';
    const build = useDigits ? buildSelfInspectionDimensionTenthsOptions : buildSelfInspectionMeasurementValueOptions;
    const result = build(point, {}, bounds);
    return {
      digits: useDigits ? Math.min(item.decimalPlaces - 1, resolveSelfInspectionDimensionKeypadDigitCount(point)) : 0,
      options: result.mode === 'dropdown_and_free' ? result.options : []
    };
  }, [item]);
  const status = resolveSelfInspectionTemplateItemInputStatus(item, buffer);
  function submit(next: string) {
    setBase('');
    setHundredth(null);
    onCommit(next, false);
  }
  function selectDigit(digit: number) {
    if (digits === 2 && hundredth === null) {
      setHundredth(digit);
      return;
    }
    const next = hundredth === null ? applyHundredthsDigitToDimensionValue(base, digit) :
      applyThousandthsDigitToDimensionValue(base, hundredth, digit);
    if (next !== null) submit(next);
  }
  function type(key: TabletInspectionDrawingKey) {
    setBase('');
    setHundredth(null);
    switch (key) {
      case '次へ': return submit(buffer);
      case '⌫': return setBuffer(buffer.slice(0, -1));
      case 'C': return setBuffer('');
      case '−':
      case '±': return setBuffer(buffer.startsWith('-') ? buffer.slice(1) : '-' + buffer);
      case '.': return setBuffer(buffer.includes('.') ? buffer : (buffer || '0') + '.');
      default: return setBuffer(buffer + key);
    }
  }

  return <div className="tsi-direct">
    <div className="grid min-w-0 gap-1.5">
      <div className="grid grid-cols-2 gap-2">
        <label>測定値選択
          <select value={base} disabled={disabled} onChange={event => {
            const next = event.target.value;
            setBuffer('');
            setHundredth(null);
            if (next && !digits) submit(next);
            else setBase(next);
          }}>
            <option value="" />
            {judgement ? <><option value="PASS">OK</option><option value="FAIL">NG</option></> :
              options.map(option => <option key={option}>{option}</option>)}
          </select>
        </label>
        <label>測定値（直接入力）
          <input readOnly inputMode="none" value={buffer} className={buffer ? 'text-right !border-cyan-400' : ''} />
        </label>
      </div>
      {digits > 0 && !judgement && <div className="tsi-fraction">
        <div className="col-span-5 flex h-7 items-center justify-between text-[13px] font-semibold">
          {digits === 2 ? '百分台・千分台' : '百分台'}
          <span className="flex items-center gap-0.5 font-mono text-lg text-amber-200">{base}
            <i data-current={!!base && hundredth === null}>{hundredth}</i>
            {digits === 2 && <i data-current={hundredth !== null} />}
          </span>
        </div>
        {Array.from({ length: 10 }, (_, digit) =>
          <button key={digit} disabled={disabled || !base} onClick={() => selectDigit(digit)}>{digit}</button>)}
      </div>}
    </div>
    {!judgement && <TabletInspectionDrawingTenkey disabled={disabled} landscape={false}
      nextDisabled={disabled || (status !== 'ok' && status !== 'ng')} onKey={type} />}
  </div>;
}
