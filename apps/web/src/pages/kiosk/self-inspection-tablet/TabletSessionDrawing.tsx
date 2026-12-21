import { memo, useLayoutEffect, useRef, useState } from 'react';

import { inspectionDrawingPointHasCalloutTip } from '../../../features/part-measurement/inspection-drawing/inspectionDrawingCalloutTip';
import { computeDimensionGeometry } from '../../../features/part-measurement/inspection-drawing/inspectionDrawingDimensionGeometry';
import { formatInspectionDrawingPointDisplayName } from '../../../features/part-measurement/inspection-drawing/measurementPointSupplement';
import { fitDrawingView, measureDrawingBounds } from '../../../features/part-measurement/inspection-drawing/tabletInspectionDrawingGesture';

import type { MeasurementPointInputStatus } from '../../../features/part-measurement/inspection-drawing/measurementPointInputStatus';
import type { InspectionDrawingPoint } from '../../../features/part-measurement/inspection-drawing/types';

type Props = {
  imageUrl: string;
  points: InspectionDrawingPoint[];
  statuses: Record<string, MeasurementPointInputStatus>;
  selected: InspectionDrawingPoint;
  onSelect: (pointId: string) => void;
};

const emptySize = { width: 0, height: 0 };

export const TabletSessionDrawing = memo(function TabletSessionDrawing({ imageUrl, points, statuses, selected, onSelect }: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; dx: number; dy: number } | null>(null);
  const [size, setSize] = useState(emptySize);
  const [natural, setNatural] = useState(emptySize);
  const [mode, setMode] = useState<'whole' | 'height' | 'point'>('height');
  const bounds = measureDrawingBounds(size, natural);

  useLayoutEffect(() => {
    const element = viewport.current!;
    const resize = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const { id, xRatio, yRatio } = selected;
  const view = bounds && fitDrawingView(bounds, mode === 'whole' ? 'whole' : 'height');
  const scale = mode === 'point' ? 2 : view?.scale ?? 1;
  const image = bounds?.image;
  const x = !image || !view ? 0 : mode === 'point' ? size.width / 2 - xRatio * image.width * scale :
    mode === 'whole' ? view.x : Math.min(0, Math.max(size.width - image.width * scale, size.width / 2 - xRatio * image.width * scale));
  const y = image && mode === 'point' ? size.height / 2 - yRatio * image.height * scale : view?.y ?? 0;

  useLayoutEffect(() => {
    drag.current = null;
    layer.current!.style.transform = `translate(${x}px,${y}px) scale(${scale})`;
  }, [x, y, scale, id, mode]);

  return <div ref={viewport} className="absolute inset-0 touch-none select-none overflow-hidden bg-white"
    onPointerDown={event => {
      if (!event.isPrimary || (event.target as Element).closest('button')) return;
      const matrix = new DOMMatrix(getComputedStyle(layer.current!).transform);
      drag.current = { pointerId: event.pointerId, dx: event.clientX - matrix.e, dy: event.clientY - matrix.f };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      const start = drag.current;
      if (start?.pointerId !== event.pointerId) return;
      layer.current!.style.transform = `translate(${event.clientX - start.dx}px,${event.clientY - start.dy}px) scale(${scale})`;
    }}
    onLostPointerCapture={() => { drag.current = null; }}>
    <div ref={layer} className="absolute left-0 top-0 origin-top-left"
      style={{ width: image?.width ?? 0, height: image?.height ?? 0 }}>
      <img src={imageUrl} alt="" draggable={false} className="absolute inset-0 size-full max-w-none [image-orientation:none]"
        onLoad={({ currentTarget }) => setNatural({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })} />
      {image && <svg aria-hidden className="pointer-events-none absolute inset-0 size-full" stroke="#0891b2" strokeWidth={2 / scale}>
        <defs><marker id="tsi-tip" viewBox="0 0 10 10" markerWidth="5" markerHeight="5" refX="9" refY="5" orient="auto-start-reverse">
          <path d="M0 1 L10 5 L0 9 z" fill="#0891b2" />
        </marker></defs>
        {points.filter(inspectionDrawingPointHasCalloutTip).map(point => {
          const tipX = point.calloutTipXRatio!;
          const tipY = point.calloutTipYRatio!;
          return <g key={point.id}>
            <line x1={point.xRatio * image.width} y1={point.yRatio * image.height}
              x2={tipX * image.width} y2={tipY * image.height} markerEnd="url(#tsi-tip)" />
            {point.calloutDims?.map(dim =>
              <g key={dim.dir}>{computeDimensionGeometry(dim, tipX, tipY, { ...image, offsetX: 0, offsetY: 0 }).lines.map(({ start, end }, i) =>
                <line key={i} x1={start.x} y1={start.y} x2={end.x} y2={end.y}
                  markerStart={i === 2 ? 'url(#tsi-tip)' : undefined} markerEnd={i === 2 ? 'url(#tsi-tip)' : undefined} />)}</g>)}
          </g>;
        })}
      </svg>}
      {image && points.map(point => <button key={point.id} className="tsi-marker"
        aria-label={formatInspectionDrawingPointDisplayName(point, `No.${point.markerNo}`)}
        aria-pressed={point.id === id} data-status={statuses[point.id]}
        style={{ left: point.xRatio * image.width, top: point.yRatio * image.height,
          transform: `translate(-50%, -50%) scale(${Math.min(1.4, 1 / scale)})` }}
        onClick={() => { setMode('point'); onSelect(point.id); }}>{point.markerNo}</button>)}
    </div>
    <button className="tsi-btn absolute bottom-2 right-2 w-11 !bg-slate-900/80 !p-0 !text-xl" aria-label="全体を表示"
      onClick={() => setMode(mode === 'whole' ? 'height' : 'whole')}>⤢</button>
  </div>;
});
