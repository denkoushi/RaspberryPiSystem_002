import { useEffect, useRef } from 'react';

import { formatInspectionDrawingPointDisplayName } from './measurementPointSupplement';
import { tabletAction } from './tabletInspectionDrawingUi';

import type { InspectionDrawingPoint } from './types';
import type { InspectionDrawingPlacementProposals } from './useInspectionDrawingPlacementProposals';

const chip = 'flex min-h-12 shrink-0 items-center gap-1.5 rounded-full border border-inv-line2 bg-inv-s1 pl-1 pr-2.5 text-[15px]';
const number = 'grid size-7 shrink-0 place-items-center rounded-full font-extrabold';

type Props = {
  points: InspectionDrawingPoint[];
  selectedPointId: string | null;
  placement: InspectionDrawingPlacementProposals;
  showAi: boolean;
  swapping: boolean;
  disabled: boolean;
  onSelectPoint: (point: InspectionDrawingPoint) => void;
};

export function TabletInspectionDrawingPointStrip({
  points, selectedPointId, placement, showAi, swapping, disabled, onSelectPoint
}: Props) {
  const { proposals, unplaced } = placement;
  const lastMarker = proposals.at(-1)?.markerNo ?? points.at(-1)?.markerNo ?? 0;
  const selectedButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    selectedButton.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedPointId, showAi]);

  return (
    <div className="flex min-h-0 max-h-[334px] content-start flex-wrap gap-1.5 overflow-y-auto border-y border-inv-line p-2 landscape:max-h-none"
      role="group" aria-label="測定点一覧">
      {showAi ? (
        <>
          {proposals.length > 0 && (
            <button type="button" className={`${tabletAction} !border-emerald-400 !bg-emerald-700 text-white`}
              disabled={disabled || proposals.some((row) => placement.isReading(row.id))} onClick={placement.approveAll}>
              すべて承認
            </button>
          )}
          {proposals.length === 0 && unplaced.length === 0 && <span className="text-sm text-inv-muted">AI案はありません</span>}
          {proposals.map((row) => (
            <div className={`${chip} !gap-1 !pr-1 ${row.id === placement.selectedProposalId ? '!border-rose-400 !bg-rose-950' : ''}`}
              key={row.id}>
              <button type="button" className="flex min-h-12 items-center gap-1.5" onClick={() => placement.selectProposal(row.id)}>
                <span className={`${number} border-2 border-dashed border-rose-600 bg-white text-rose-700`}>{row.markerNo}</span>
                {row.measurementLabel} {row.nominalValue}
              </button>
              <button type="button" aria-label="却下" className="min-h-12 min-w-12 rounded-full bg-rose-950 font-bold text-rose-200 disabled:opacity-40"
                disabled={disabled} onClick={() => placement.reject(row)}>✕</button>
              <button type="button" aria-label="承認" className="min-h-12 min-w-12 rounded-full bg-emerald-700 font-bold text-white disabled:opacity-40"
                disabled={disabled || placement.isReading(row.id)} onClick={() => placement.approve(row)}>✓</button>
            </div>
          ))}
          {unplaced.map((row, index) => (
            <div className={`${chip} !pr-1 ${row.id === placement.armedId ? '!border-rose-400 !bg-rose-950' : ''}`} key={row.id}>
              <span className={`${number} border-2 border-dashed border-rose-600 bg-white text-rose-700`}>{lastMarker + index + 1}</span>
              {row.measurementLabel} {row.nominalValue}
              <small className="font-bold text-orange-300">未配置</small>
              <button type="button" className={`${tabletAction} !rounded-full !bg-emerald-700 text-white`}
                disabled={disabled} aria-pressed={row.id === placement.armedId} onClick={() => placement.arm(row)}>
                {row.id === placement.armedId ? '図面を押す' : '置く'}
              </button>
            </div>
          ))}
        </>
      ) : points.map((point) => {
        const selected = point.id === selectedPointId;
        return (
          <button type="button" key={point.id} ref={selected ? selectedButton : undefined} aria-pressed={selected} onClick={() => onSelectPoint(point)}
            className={`${chip} ${selected ? '!border-cyan-300 !bg-cyan-950' : swapping ? 'border-dashed !border-amber-300' : ''}`}>
            <span className={`${number} ${selected ? 'bg-cyan-700' : 'bg-rose-600'} text-white`}>{point.markerNo}</span>
            {formatInspectionDrawingPointDisplayName(point)}
            {point.nominalRaw ? <small className="text-inv-muted">{point.nominalRaw}</small>
              : point.valueKind !== 'judgement' && point.depthMode !== 'through' && !point.legacyAbsoluteBounds &&
                <small className="font-bold text-orange-300">未入力</small>}
          </button>
        );
      })}
    </div>
  );
}
