import clsx from 'clsx';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { clampImageMarkerRatio } from '../../kiosk/image-canvas';

import { inspectionDrawingPointHasCalloutTip, removeInspectionDrawingCalloutDim } from './inspectionDrawingCalloutTip';
import { computeDimensionGeometry } from './inspectionDrawingDimensionGeometry';
import { INSPECTION_DRAWING_MARKER_STATUS_CLASS } from './inspectionDrawingMarkerStyles';
import { resolveMeasurementPointInputStatus } from './measurementPointInputStatus';
import { formatInspectionDrawingPointDisplayName } from './measurementPointSupplement';
import { measureDrawingBounds } from './tabletInspectionDrawingGesture';
import { prepareDrawingZoom } from './useDrawingLayerPaint';
import { useTabletInspectionDrawingGesture } from './useTabletInspectionDrawingGesture';

import type { InspectionDrawingPointToleranceOptions } from './markerNumbering';
import type { DrawingProposalMarker } from './proposalToDrawingPoint';
import type { DrawingRatios, DrawingSize } from './tabletInspectionDrawingGesture';
import type { InspectionDrawingCalloutDim, InspectionDrawingPoint } from './types';
import type { TabletDrawingTarget } from './useTabletInspectionDrawingGesture';

type Props = InspectionDrawingPointToleranceOptions & {
  imageUrl: string;
  points: InspectionDrawingPoint[];
  mode: 'place' | 'callout' | 'dimX' | 'dimY' | 'test';
  fitGeneration: number;
  focusRequest: { pointId: string } | null;
  selectedPointId: string | null;
  proposalMarkers?: DrawingProposalMarker[];
  selectedProposalId?: string | null;
  onSelectPoint: (id: string) => void;
  onSelectProposal?: (id: string) => void;
  onProposalMove?: (id: string, position: DrawingRatios) => void;
  onAddPoint?: (xRatio: number, yRatio: number) => void;
  onPointChange?: (id: string, position: DrawingRatios) => void;
  onSetCalloutTip?: (xRatio: number, yRatio: number) => void;
  onCalloutDimsChange?: (id: string, dims: InspectionDrawingCalloutDim[]) => void;
  onCalloutDimsAdjust?: (id: string, dims: InspectionDrawingCalloutDim[]) => void;
};

const emptySize = { width: 0, height: 0 };
const inverse = 'var(--drawing-inverse-scale, 1)';
const markerClass = '[[data-drawing-live]_&]:will-change-transform absolute grid size-[30px] place-items-center rounded-full border-2 text-[15px] font-extrabold after:absolute after:-inset-2';

function overlayPosition({ xRatio, yRatio }: DrawingRatios) {
  return {
    left: `var(--drag-x, ${xRatio * 100}%)`,
    top: `var(--drag-y, ${yRatio * 100}%)`,
    transform: `translate(-50%, -50%) scale(${inverse})`
  };
}

export function TabletInspectionDrawingCanvas({
  imageUrl, points, mode, fitGeneration, focusRequest, selectedPointId, proposalMarkers,
  selectedProposalId, measurementLabelSettings, onSelectPoint, onSelectProposal, onProposalMove,
  onAddPoint, onPointChange, onSetCalloutTip, onCalloutDimsChange, onCalloutDimsAdjust
}: Props) {
  const [viewportSize, setViewportSize] = useState<DrawingSize>(emptySize);
  const [naturalSize, setNaturalSize] = useState<DrawingSize>(emptySize);
  const [dimensionBase, setDimensionBase] = useState<DrawingRatios | null>(null);
  const previousFit = useRef(fitGeneration);
  const appliedFocus = useRef<Props['focusRequest']>(null);
  const arrow = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const selectedPoint = points.find((point) => point.id === selectedPointId);
  const focusPoint = points.find((point) => point.id === focusRequest?.pointId);
  const direction = mode === 'dimX' ? 'x' : mode === 'dimY' ? 'y' : null;
  const canAdjustDimension = Boolean(onCalloutDimsAdjust) && (mode === 'place' || direction !== null);
  const canPlaceDimension = Boolean(onCalloutDimsChange);
  const bounds = useMemo(() => measureDrawingBounds(viewportSize, naturalSize), [naturalSize, viewportSize]);

  const { viewportRef, layerRef, overlayRef, pointerHandlers, fitToWhole, focusOnPoint } = useTabletInspectionDrawingGesture(
    bounds, resolveTarget, handleImageTap
  );

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = viewport;
      setViewportSize((size) => size.width === width && size.height === height ? size : { width, height });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [viewportRef]);

  useLayoutEffect(() => {
    if (bounds && previousFit.current !== fitGeneration) {
      previousFit.current = fitGeneration;
      if (fitGeneration > 0) fitToWhole();
    }
  }, [bounds, fitGeneration, fitToWhole]);

  useLayoutEffect(() => {
    if (!focusRequest) appliedFocus.current = null;
    else if (bounds && focusPoint && appliedFocus.current !== focusRequest) {
      appliedFocus.current = focusRequest;
      focusOnPoint(focusPoint);
    }
  }, [bounds, focusOnPoint, focusPoint, focusRequest]);

  useLayoutEffect(() => {
    setDimensionBase(null);
  }, [direction, selectedPointId, canPlaceDimension]);

  function handleImageTap(position: DrawingRatios) {
    if (direction && selectedPoint && canPlaceDimension && inspectionDrawingPointHasCalloutTip(selectedPoint)) {
      if (!dimensionBase) {
        setDimensionBase(position);
        return;
      }
      onCalloutDimsChange?.(selectedPoint.id, [...removeInspectionDrawingCalloutDim(selectedPoint.calloutDims, direction), {
        dir: direction, baseXRatio: dimensionBase.xRatio, baseYRatio: dimensionBase.yRatio,
        offsetRatio: direction === 'x' ? position.yRatio : position.xRatio
      }]);
      setDimensionBase(null);
    } else if (mode === 'callout') {
      onSetCalloutTip?.(position.xRatio, position.yRatio);
    } else if (mode === 'place') {
      onAddPoint?.(position.xRatio, position.yRatio);
    }
  }

  function resolveTarget(element: HTMLElement): TabletDrawingTarget | null {
    const { pointId, proposalId, dimensionDir, dimensionHandle } = element.dataset;
    if (pointId && dimensionDir) {
      const dims = selectedPoint?.id === pointId ? selectedPoint.calloutDims : undefined;
      if (!canAdjustDimension || !dims?.some((dim) => dim.dir === dimensionDir)) return null;
      return {
        element, drag: 'move',
        onDrop: ({ xRatio, yRatio }) => onCalloutDimsAdjust?.(pointId, dims.map((dim) => {
          if (dim.dir !== dimensionDir) return dim;
          return dimensionHandle === 'base'
            ? { ...dim, baseXRatio: xRatio, baseYRatio: yRatio }
            : { ...dim, offsetRatio: dim.dir === 'x' ? yRatio : xRatio };
        }))
      };
    }
    if (pointId) {
      const canMove = mode !== 'test' && onPointChange;
      return {
        element, drag: canMove ? 'hold' : undefined, lift: true, onTap: () => onSelectPoint(pointId),
        onDrop: canMove ? (position) => { onPointChange(pointId, position); onSelectPoint(pointId); } : undefined
      };
    }
    if (proposalId) {
      const canMove = mode !== 'test' && onProposalMove;
      return {
        element, drag: canMove ? 'hold' : undefined, lift: true, onTap: () => onSelectProposal?.(proposalId),
        onDrop: canMove ? (position) => onProposalMove(proposalId, position) : undefined
      };
    }
    return null;
  }

  const image = bounds?.image;
  const callouts = points.filter(inspectionDrawingPointHasCalloutTip);
  const dimensions = image ? callouts.flatMap((point) => (point.calloutDims ?? []).map((dim) => ({
    pointId: point.id, dir: dim.dir, geometry: computeDimensionGeometry(dim, point.calloutTipXRatio!, point.calloutTipYRatio!, image)
  }))) : [];
  const proposals = proposalMarkers?.map((proposal) => {
    const anchorX = proposal.anchorXRatio ?? proposal.markerXRatio;
    const anchorY = proposal.anchorYRatio ?? proposal.markerYRatio;
    return {
      proposal, anchorX, anchorY,
      xRatio: proposal.markerAtRatio ? proposal.markerXRatio : clampImageMarkerRatio(anchorX + 0.03),
      yRatio: proposal.markerAtRatio ? proposal.markerYRatio : clampImageMarkerRatio(anchorY - 0.03)
    };
  });

  return (
    <div ref={viewportRef} {...pointerHandlers} role="presentation"
      className="relative min-h-0 flex-1 touch-none select-none overflow-clip bg-white"
      onContextMenu={(event) => event.preventDefault()}>
      <div ref={layerRef} className="absolute left-0 top-0 origin-top-left bg-white"
        style={{ width: image?.width ?? 0, height: image?.height ?? 0 }}>
        <img src={imageUrl} alt="" draggable={false}
          className="pointer-events-none absolute inset-0 size-full max-w-none [image-orientation:none]"
          onLoad={({ currentTarget }) => {
            setNaturalSize({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight });
            prepareDrawingZoom(currentTarget);
          }} />
        {image && (
          <div ref={overlayRef} className="absolute inset-0">
            <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full"
              style={{ strokeWidth: `calc(2px * ${inverse})` }}>
              <defs>
                <marker id={`${arrow}-tip`} viewBox="0 0 10 10" markerWidth="5" markerHeight="5"
                  refX="9" refY="5" orient="auto">
                  <path d="M0 1 L10 5 L0 9 z" fill="#0891b2" />
                </marker>
                <marker id={`${arrow}-dim`} viewBox="0 0 10 10" markerWidth="5" markerHeight="5"
                  refX="10" refY="5" orient="auto-start-reverse">
                  <path d="M0 1 L10 5 L0 9 z" fill="#0891b2" />
                </marker>
              </defs>
              {callouts.map((point) => (
                <line key={point.id} x1={point.xRatio * image.width} y1={point.yRatio * image.height}
                  x2={point.calloutTipXRatio! * image.width} y2={point.calloutTipYRatio! * image.height}
                  stroke="#0891b2" markerEnd={`url(#${arrow}-tip)`} />
              ))}
              {dimensions.map(({ pointId, dir, geometry }) => (
                <g key={`${pointId}-${dir}`} stroke="#0891b2">
                  {geometry.lines.map(({ start, end }, index) => (
                    <line key={index} x1={start.x} y1={start.y} x2={end.x} y2={end.y}
                      markerStart={index === 2 ? `url(#${arrow}-dim)` : undefined}
                      markerEnd={index === 2 ? `url(#${arrow}-dim)` : undefined} />
                  ))}
                </g>
              ))}
              {proposals?.map(({ proposal, anchorX, anchorY, xRatio, yRatio }) => (
                <line key={proposal.id} x1={anchorX * image.width} y1={anchorY * image.height}
                  x2={xRatio * image.width} y2={yRatio * image.height} stroke="#e11d48" />
              ))}
            </svg>
            {points.map((point) => {
              const selected = point.id === selectedPointId;
              const status = mode === 'test' ? resolveMeasurementPointInputStatus(point, { measurementLabelSettings }) : 'empty';
              return (
                <button key={point.id} type="button" data-tablet-drawing-hit data-point-id={point.id}
                  aria-label={formatInspectionDrawingPointDisplayName(point, `測定点 ${point.markerNo}`)}
                  aria-pressed={selected} style={overlayPosition(point)}
                  className={clsx(markerClass, 'z-10 border-white shadow-md',
                    selected && 'outline outline-[3px] outline-cyan-300',
                    status === 'empty' ? (selected ? 'bg-cyan-700 text-white' : 'bg-rose-600 text-white')
                      : INSPECTION_DRAWING_MARKER_STATUS_CLASS[status])}
                  onClick={(event) => { if (event.detail === 0) onSelectPoint(point.id); }}>
                  {point.markerNo}
                </button>
              );
            })}
            {proposals?.map(({ proposal, ...position }) => (
              <button key={proposal.id} type="button" data-tablet-drawing-hit data-proposal-id={proposal.id}
                aria-label={`AI案 ${proposal.markerNo} ${proposal.measurementLabel}`}
                aria-pressed={proposal.id === selectedProposalId} style={overlayPosition(position)}
                className={clsx(markerClass, 'z-20 border-dashed border-rose-600 bg-white text-rose-700',
                  proposal.id === selectedProposalId && 'outline outline-[3px] outline-rose-300')}
                onClick={(event) => { if (event.detail === 0) onSelectProposal?.(proposal.id); }}>
                {proposal.markerNo}
              </button>
            ))}
            {canAdjustDimension && dimensions.filter(({ pointId }) => pointId === selectedPointId)
              .map(({ pointId, dir, geometry }) => (['base', 'handle'] as const).map((handle) => (
                <span key={`${pointId}-${dir}-${handle}`} data-tablet-drawing-hit data-point-id={pointId}
                  data-dimension-dir={dir} data-dimension-handle={handle}
                  className="absolute z-20 size-[18px] rounded-full border-2 border-cyan-600 bg-cyan-300/40 after:absolute after:-inset-3"
                  style={overlayPosition({ xRatio: geometry[handle].x / image.width, yRatio: geometry[handle].y / image.height })} />
              )))}
            {dimensionBase && <span style={overlayPosition(dimensionBase)}
              className="pointer-events-none absolute z-20 size-3.5 rounded-full border-2 border-white bg-cyan-600" />}
          </div>
        )}
      </div>
    </div>
  );
}
