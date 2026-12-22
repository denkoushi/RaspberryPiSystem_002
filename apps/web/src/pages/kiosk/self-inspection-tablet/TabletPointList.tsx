import { memo, useLayoutEffect, useRef } from 'react';

import { displayRaw } from '../../../features/part-measurement/inspection-drawing/InspectionDrawingPointSummaryList';

import type { MeasurementPointInputStatus } from '../../../features/part-measurement/inspection-drawing/measurementPointInputStatus';
import type { InspectionDrawingPoint } from '../../../features/part-measurement/inspection-drawing/types';

type Props = {
  entryIndex: number;
  points: InspectionDrawingPoint[];
  statuses: Record<string, MeasurementPointInputStatus>;
  selectedId: string;
  onSelect: (pointId: string) => void;
};

export const TabletPointList = memo(function TabletPointList({ entryIndex, points, statuses, selectedId, onSelect }: Props) {
  const list = useRef<HTMLDivElement>(null);

  // 指で送った位置は、選択か件か画面の大きさが変わるまで動かさない。
  useLayoutEffect(() => {
    const element = list.current!;
    const center = () => {
      const button = element.querySelector<HTMLElement>('[aria-pressed=true]');
      if (button) element.scrollLeft = button.offsetLeft + button.offsetWidth / 2 - element.clientWidth / 2;
    };
    center();
    window.addEventListener('resize', center);
    return () => window.removeEventListener('resize', center);
  }, [entryIndex, selectedId]);

  return <div ref={list} role="group" aria-label="測定点の一覧" className="tsi-points">
    {points.map(point => {
      const value = displayRaw(point.testValue);
      return <button key={point.id} aria-label={`No.${point.markerNo} ${value}`} data-status={statuses[point.id]}
        aria-pressed={point.id === selectedId} onClick={() => onSelect(point.id)}><i>{point.markerNo}</i><b>{value}</b></button>;
    })}
  </div>;
});
