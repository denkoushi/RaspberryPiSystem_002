import { memo, useLayoutEffect, useRef, useState } from 'react';

import { inspectionDrawingPointHasCalloutTip } from '../../../features/part-measurement/inspection-drawing/inspectionDrawingCalloutTip';
import { computeDimensionGeometry } from '../../../features/part-measurement/inspection-drawing/inspectionDrawingDimensionGeometry';
import { formatInspectionDrawingPointDisplayName } from '../../../features/part-measurement/inspection-drawing/measurementPointSupplement';
import {
  constrainDrawingView, fitDrawingView, measureDrawingBounds, measureDrawingPinch, scaleDrawingView
} from '../../../features/part-measurement/inspection-drawing/tabletInspectionDrawingGesture';
import { prepareDrawingZoom, useDrawingLayerPaint } from '../../../features/part-measurement/inspection-drawing/useDrawingLayerPaint';

import type { MeasurementPointInputStatus } from '../../../features/part-measurement/inspection-drawing/measurementPointInputStatus';
import type { DrawingPosition, DrawingView } from '../../../features/part-measurement/inspection-drawing/tabletInspectionDrawingGesture';
import type { InspectionDrawingPoint } from '../../../features/part-measurement/inspection-drawing/types';
import type { PointerEvent } from 'react';

type Props = {
  imageUrl: string;
  points: InspectionDrawingPoint[];
  statuses: Record<string, MeasurementPointInputStatus>;
  selected: InspectionDrawingPoint;
  onSelect: (pointId: string) => void;
};

type Gesture = {
  startView: DrawingView;
  start: DrawingPosition;
  pinch?: ReturnType<typeof measureDrawingPinch>;
};

const emptySize = { width: 0, height: 0 };

function measureContacts(contacts: Map<number, DrawingPosition>) {
  const [first, second] = contacts.values();
  return measureDrawingPinch(first, second);
}

export const TabletSessionDrawing = memo(function TabletSessionDrawing({ imageUrl, points, statuses, selected, onSelect }: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const { layerRef, overlayRef, paintView } = useDrawingLayerPaint();
  const contacts = useRef(new Map<number, DrawingPosition>());
  const origin = useRef<DrawingPosition>({ x: 0, y: 0 });
  const gesture = useRef<Gesture | null>(null);
  const live = useRef<DrawingView>({ x: 0, y: 0, scale: 1 });
  const [size, setSize] = useState(emptySize);
  const [natural, setNatural] = useState(emptySize);
  const [mode, setMode] = useState<'whole' | 'height' | 'point' | (DrawingView & { id: string })>('height');
  const bounds = measureDrawingBounds(size, natural);

  useLayoutEffect(() => {
    const element = viewport.current!;
    const resize = () => {
      setSize({ width: element.clientWidth, height: element.clientHeight });
      setMode(current => typeof current === 'object' ? 'height' : current);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const { id, xRatio, yRatio } = selected;
  if (typeof mode === 'object' && mode.id !== id && bounds) {
    // 2本指で決めた倍率のまま、次に選ばれた点へ移る。
    setMode({ id, ...constrainDrawingView({
      scale: mode.scale,
      x: size.width / 2 - xRatio * bounds.image.width * mode.scale,
      y: size.height / 2 - yRatio * bounds.image.height * mode.scale
    }, bounds) });
  }
  const free = typeof mode === 'object' ? mode : null;
  const view = free ?? (bounds && fitDrawingView(bounds, mode === 'whole' ? 'whole' : 'height'));
  const scale = mode === 'point' ? 2 : view?.scale ?? 1;
  const image = bounds?.image;
  const x = !image || !view ? 0 : mode === 'point' ? size.width / 2 - xRatio * image.width * scale :
    free || mode === 'whole' ? view.x : Math.min(0, Math.max(size.width - image.width * scale, size.width / 2 - xRatio * image.width * scale));
  const y = image && mode === 'point' ? size.height / 2 - yRatio * image.height * scale : view?.y ?? 0;

  useLayoutEffect(() => {
    gesture.current = null;
    live.current = { x, y, scale };
    paintView(live.current);
  }, [x, y, scale, id, mode, paintView]);

  const positionOf = (event: PointerEvent<HTMLDivElement>) => (
    { x: event.clientX - origin.current.x, y: event.clientY - origin.current.y }
  );

  const release = (event: PointerEvent<HTMLDivElement>) => {
    if (!contacts.current.delete(event.pointerId)) return;
    const current = gesture.current;
    gesture.current = null;
    if (!current) return;
    paintView(live.current);
    // 途中で枠に合わせると、端の点を中央に出した図面が飛ぶので、離したときに合わせる。
    if (current.pinch && bounds && live.current !== current.startView) setMode({ ...constrainDrawingView(live.current, bounds), id });
  };

  return <div ref={viewport} className="absolute inset-0 touch-none select-none overflow-hidden bg-white"
    onPointerDown={event => {
      if (event.isPrimary) contacts.current.clear();
      if (contacts.current.size === 2) return;
      const onButton = !!(event.target as Element).closest('button');
      if (onButton && event.pointerType !== 'touch') return;
      if (contacts.current.size === 0) {
        const { left, top } = event.currentTarget.getBoundingClientRect();
        origin.current = { x: left, y: top };
      }
      const start = positionOf(event);
      contacts.current.set(event.pointerId, start);
      if (contacts.current.size === 2) {
        gesture.current = { startView: live.current, start, pinch: measureContacts(contacts.current) };
        // 点の上から始めた指も図面が受け取り、離したときに点を押した扱いにしない。
        for (const pointerId of contacts.current.keys()) event.currentTarget.setPointerCapture(pointerId);
      } else if (!onButton) {
        gesture.current = { startView: live.current, start };
        event.currentTarget.setPointerCapture(event.pointerId);
      }
    }}
    onPointerMove={event => {
      if (!contacts.current.has(event.pointerId)) return;
      const position = positionOf(event);
      contacts.current.set(event.pointerId, position);
      const current = gesture.current;
      if (!current) return;
      const { startView, start, pinch } = current;
      live.current = pinch ? scaleDrawingView(startView, pinch, measureContacts(contacts.current))
        : { ...startView, x: startView.x + position.x - start.x, y: startView.y + position.y - start.y };
      paintView(live.current, true);
    }}
    onPointerUp={release}
    onPointerCancel={release}
    onLostPointerCapture={event => { if (event.target === event.currentTarget) release(event); }}>
    <div ref={layerRef} className="absolute left-0 top-0 origin-top-left bg-white"
      style={{ width: image?.width ?? 0, height: image?.height ?? 0 }}>
      <img src={imageUrl} alt="" draggable={false} className="absolute inset-0 size-full max-w-none [image-orientation:none]"
        onLoad={({ currentTarget }) => {
          setNatural({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight });
          prepareDrawingZoom(currentTarget);
        }} />
      <div ref={overlayRef} className="absolute inset-0">
        {image && <svg aria-hidden className="pointer-events-none absolute inset-0 size-full" stroke="#0891b2" style={{ strokeWidth: 'calc(2px * var(--drawing-inverse-scale, 1))' }}>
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
            transform: 'translate(-50%, -50%) scale(min(1.4, var(--drawing-inverse-scale, 1)))' }}
          onClick={() => { setMode('point'); onSelect(point.id); }}>{point.markerNo}</button>)}
      </div>
    </div>
    <button className="tsi-btn absolute bottom-2 right-2 w-11 !bg-slate-900/80 !p-0 !text-xl" aria-label="全体を表示"
      onClick={() => setMode(mode === 'whole' ? 'height' : 'whole')}>⤢</button>
  </div>;
});
