import { isInspectionDrawingGaugeJudgement, isInspectionDrawingThroughDepthMode } from '@raspi-system/shared-types';
import clsx from 'clsx';
import { useEffect, useRef } from 'react';

import { inspectionDrawingPointHasCalloutTip } from './inspectionDrawingCalloutTip';
import {
  inspectionDrawingPointSummaryListSidebarCardClassName,
  inspectionDrawingPointSummaryListSidebarCardSelectedClassName,
  inspectionDrawingPointSummaryListSidebarClassName,
  inspectionDrawingPointSummaryListSidebarSectionClassName,
  inspectionDrawingPointSummaryListSidebarTitleClassName,
  inspectionDrawingPointSummaryListSidebarTwoColumnClassName,
  inspectionDrawingPointSummaryListSidebarTwoColumnSectionClassName
} from './inspectionDrawingKioskUi';
import { inspectionDrawingSopTargetProps } from './inspectionDrawingSopAnnotations';
import { formatInspectionDrawingToleranceDisplay } from './inspectionDrawingToleranceDisplay';
import {
  MEASUREMENT_POINT_INPUT_STATUS_LABEL,
  resolveMeasurementPointInputStatus,
  type MeasurementPointInputStatus
} from './measurementPointInputStatus';
import { formatInspectionDrawingPointDisplayName } from './measurementPointSupplement';

import type { InspectionDrawingPoint } from './types';

export type InspectionDrawingPointSummaryListLayout = 'oneColumn' | 'twoColumn';

type Props = {
  points: InspectionDrawingPoint[];
  selectedPointId: string | null;
  disabled?: boolean;
  onSelectPoint: (pointId: string) => void;
  /** 一覧タップ前に blur ガイド進行を抑止する（自主検査セッション向け） */
  onSelectPointerDownCapture?: () => void;
  /** 入力値と OK/NG 等の状態を表示（自主検査セッション向け・opt-in） */
  showMeasurementStatus?: boolean;
  inputStatusByPointId?: Record<string, MeasurementPointInputStatus>;
  /** 検査員画面向け: 点ID → 作業者の測定値（PASS/FAIL は OK/NG 表示）。指定時のみ表示 */
  operatorValues?: Record<string, string>;
  measurementStatusOverrides?: Record<
    string,
    { label: string; tone: 'danger' | 'warning' }
  >;
  variant: 'sidebar';
  /** 列数。自主検査セッション右ペインのみ twoColumn、作成/改版は oneColumn（既定） */
  layout?: InspectionDrawingPointSummaryListLayout;
  /** 選択が変わったら選択行を見える位置へ送る（検査図面の作成画面向け） */
  scrollSelectedIntoView?: boolean;
};

function sortByMarkerNo(points: InspectionDrawingPoint[]): InspectionDrawingPoint[] {
  return [...points].sort((a, b) => a.markerNo - b.markerNo);
}

function displayRaw(raw: string): string {
  const t = raw.trim();
  if (t === 'PASS') return 'OK';
  if (t === 'FAIL') return 'NG';
  return t.length > 0 ? t : '—';
}

const STATUS_CLASS: Record<string, string> = {
  empty: 'text-slate-400',
  ok: 'text-emerald-400',
  ng: 'text-red-400',
  tolerance_error: 'text-amber-300',
  invalid: 'text-amber-300'
};
const OVERRIDE_STATUS_CLASS = {
  danger: 'text-red-300',
  warning: 'text-amber-300'
} as const;

/** 測定点一覧 — 右ペイン縦スクロール・2行カード */
export function InspectionDrawingPointSummaryList({
  points,
  selectedPointId,
  disabled = false,
  onSelectPoint,
  onSelectPointerDownCapture,
  showMeasurementStatus = false,
  inputStatusByPointId,
  operatorValues,
  measurementStatusOverrides = {},
  variant,
  layout = 'oneColumn',
  scrollSelectedIntoView = false
}: Props) {
  const selectedItemRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scrollSelectedIntoView) selectedItemRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [scrollSelectedIntoView, selectedPointId]);
  if (variant !== 'sidebar') {
    return null;
  }

  const sorted = sortByMarkerNo(points);
  const isTwoColumn = layout === 'twoColumn';
  const listClassName = isTwoColumn
    ? inspectionDrawingPointSummaryListSidebarTwoColumnClassName
    : inspectionDrawingPointSummaryListSidebarClassName;

  return (
    <div
      {...inspectionDrawingSopTargetProps('point-list')}
      className={isTwoColumn
        ? inspectionDrawingPointSummaryListSidebarTwoColumnSectionClassName
        : inspectionDrawingPointSummaryListSidebarSectionClassName}
      data-self-inspection-point-summary-list
    >
      <p className={inspectionDrawingPointSummaryListSidebarTitleClassName}>測定点一覧</p>
      {sorted.length === 0 ? (
        <p className="px-1 text-[0.92rem] text-white/50">測定点がありません。図面上で点を置いてください。</p>
      ) : (
        <div className={listClassName} role="list" aria-label="測定点一覧">
          {sorted.map((pt) => {
            const selected = pt.id === selectedPointId;
            const isGauge = isInspectionDrawingGaugeJudgement({ valueKind: pt.valueKind, label: pt.name });
            const displayName = formatInspectionDrawingPointDisplayName(pt, '（名称未選択）');
            const inputStatus = showMeasurementStatus
              ? inputStatusByPointId?.[pt.id] ?? resolveMeasurementPointInputStatus(pt)
              : null;
            const testValueDisplay = showMeasurementStatus ? displayRaw(pt.testValue) : null;
            const statusOverride = measurementStatusOverrides[pt.id];
            const status = inputStatus ? (
              <span
                className={clsx(
                  'shrink-0 text-xs font-bold',
                  statusOverride
                    ? OVERRIDE_STATUS_CLASS[statusOverride.tone]
                    : STATUS_CLASS[inputStatus] ?? 'text-white/60'
                )}
                data-testid="measurement-point-summary-status"
              >
                {statusOverride?.label ?? MEASUREMENT_POINT_INPUT_STATUS_LABEL[inputStatus]}
              </span>
            ) : null;
            const operatorValue = operatorValues ? displayRaw(operatorValues[pt.id] ?? '') : null;
            const operatorValueLabel = operatorValue !== null ? (
              <span
                className={clsx('min-w-0 whitespace-nowrap text-white/75', isTwoColumn && 'truncate')}
                title={isTwoColumn ? `作業者 ${operatorValue}` : undefined}
                data-testid="measurement-point-summary-operator-value"
              >
                <span className="text-white/50">作業者</span>{' '}
                <span className="font-semibold text-sky-300 tabular-nums">{operatorValue}</span>
              </span>
            ) : null;
            return (
              <div key={pt.id} ref={selected ? selectedItemRef : undefined} role="listitem" className="min-w-0">
                <button
                  {...(selected ? inspectionDrawingSopTargetProps('select-point') : {})}
                  type="button"
                  disabled={disabled}
                  aria-current={selected ? 'true' : undefined}
                  aria-label={`測定点 No.${pt.markerNo} ${displayName} を選択`}
                  className={clsx(
                    inspectionDrawingPointSummaryListSidebarCardClassName,
                    selected &&
                      (isTwoColumn
                        ? inspectionDrawingPointSummaryListSidebarCardSelectedClassName
                        : 'border-cyan-300 bg-cyan-950/40 ring-2 ring-cyan-300/80')
                  )}
                  onPointerDownCapture={onSelectPointerDownCapture}
                  onClick={() => onSelectPoint(pt.id)}
                >
                  <span className={isTwoColumn ? 'flex w-full min-w-0 items-center justify-between gap-1' : undefined}>
                    <span className={isTwoColumn ? 'flex min-w-0 items-center' : 'break-all [overflow-wrap:anywhere]'}>
                      <span
                        className={isTwoColumn ? 'truncate' : undefined}
                        title={isTwoColumn ? `No.${pt.markerNo} ${displayName}` : undefined}
                      >
                        <span className={clsx('font-bold', selected ? (isTwoColumn ? 'text-cyan-100' : 'text-cyan-200') : 'text-white/80')}>
                          No.{pt.markerNo}
                        </span>
                        <span className="ml-1 font-semibold">{displayName}</span>
                      </span>
                      {inspectionDrawingPointHasCalloutTip(pt) ? (
                        <span className="ml-1 shrink-0 align-middle text-[0.62rem] font-extrabold text-amber-300">
                          {pt.calloutDims?.length
                            ? `寸${pt.calloutDims.map((dim) => dim.dir.toUpperCase()).sort().join('')}`
                            : '指'}
                        </span>
                      ) : null}
                    </span>
                    {isTwoColumn ? status : null}
                  </span>
                  {showMeasurementStatus ? (
                    <>
                      <span className={clsx(
                        'flex min-w-0 items-center justify-between',
                        isTwoColumn ? 'gap-1' : 'flex-wrap gap-x-2 text-white/75'
                      )}>
                        <span
                          className={clsx('min-w-0', isTwoColumn ? 'truncate font-semibold tabular-nums' : 'whitespace-nowrap')}
                          title={isTwoColumn ? testValueDisplay ?? undefined : undefined}
                        >
                          {!isTwoColumn ? <><span className="text-white/50">測定値</span>{' '}</> : null}
                          {testValueDisplay}
                        </span>
                        {isTwoColumn ? operatorValueLabel : status}
                      </span>
                      {!isTwoColumn ? operatorValueLabel : null}
                      {isGauge ? (
                        <span className="break-words text-white/75">{formatInspectionDrawingToleranceDisplay(pt)}</span>
                      ) : null}
                    </>
                  ) : pt.valueKind === 'judgement' && !isGauge ? (
                    <span className="break-all [overflow-wrap:anywhere] font-semibold text-cyan-100">OK/NG判定</span>
                  ) : isInspectionDrawingThroughDepthMode(pt.depthMode) ? (
                    <span className="break-all [overflow-wrap:anywhere] font-semibold text-cyan-100">通し</span>
                  ) : (
                    <span className="break-all [overflow-wrap:anywhere] text-white/75">
                      <span className="text-white/50">基準</span> {displayRaw(pt.nominalRaw)}
                      <span className="mx-1 text-white/30">·</span>
                      <span className="text-white/50">上限</span> {displayRaw(pt.upperToleranceRaw)}
                      <span className="mx-1 text-white/30">·</span>
                      <span className="text-white/50">下限</span> {displayRaw(pt.lowerToleranceRaw)}
                    </span>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
