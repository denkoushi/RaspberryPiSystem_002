import clsx from 'clsx';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { clampImageMarkerRatio, ImageMarkerCalloutOverlay } from '../../kiosk/image-canvas';

import { inspectionDrawingPointHasCalloutTip, removeInspectionDrawingCalloutDim } from './inspectionDrawingCalloutTip';
import {
  computeScrollToCenterMarker,
  pointerClientToImageRatios,
  zoomedLayoutMatchesCanvasZoom
} from './inspectionDrawingCanvasLayout';
import {
  INSPECTION_DRAWING_PLACE_POINTER_MOVE_THRESHOLD_PX,
  shouldConfirmPlacePointFromPointerMovement
} from './inspectionDrawingCanvasPointer';
import { InspectionDrawingDimensionLayer } from './InspectionDrawingDimensionLayer';
import { inspectionDrawingCanvasViewportBaseClassName } from './inspectionDrawingKioskUi';
import {
  inspectionDrawingMarkerButtonClass,
  inspectionDrawingMarkerInputTargetOutlineClass
} from './inspectionDrawingMarkerStyles';
import { INSPECTION_DRAWING_ZOOM_DEFAULT } from './inspectionDrawingZoom';
import { resolveMeasurementPointInputStatus, type MeasurementPointInputStatus } from './measurementPointInputStatus';
import { formatInspectionDrawingPointDisplayName } from './measurementPointSupplement';
import { useZoomedCanvasLayout } from './useZoomedCanvasLayout';

import type { InspectionDrawingPointToleranceOptions } from './markerNumbering';
import type { DrawingProposalMarker } from './proposalToDrawingPoint';
import type { InspectionDrawingPoint } from './types';

type Mode = 'place' | 'callout' | 'dimX' | 'dimY' | 'test';

type Props = InspectionDrawingPointToleranceOptions & {
  imageUrl: string;
  points: InspectionDrawingPoint[];
  inputStatusByPointId?: Record<string, MeasurementPointInputStatus>;
  mode: Mode;
  selectedPointId: string | null;
  onSelectPoint: (id: string) => void;
  proposalMarkers?: DrawingProposalMarker[];
  selectedProposalId?: string | null;
  onSelectProposal?: (id: string) => void;
  onProposalMove?: (id: string, position: Pick<InspectionDrawingPoint, 'xRatio' | 'yRatio'>) => void;
  /** 未指定時は図面上への新規配置を無効化（閲覧専用） */
  onAddPoint?: (xRatio: number, yRatio: number) => void;
  /** 丸数字をドラッグして位置を変更する（未指定時は閲覧専用） */
  onPointChange?: (pointId: string, patch: Pick<InspectionDrawingPoint, 'xRatio' | 'yRatio'>) => void;
  /** 指差しモード: 選択中点の先端を置く */
  onSetCalloutTip?: (xRatio: number, yRatio: number) => void;
  onCalloutDimsChange?: (pointId: string, dims: NonNullable<InspectionDrawingPoint['calloutDims']>) => void;
  onCalloutDimsAdjust?: (pointId: string, dims: NonNullable<InspectionDrawingPoint['calloutDims']>) => void;
  /** 1 = ビューポートにフィット。表示専用（保存座標は ratio のまま） */
  zoom?: number;
  /** 全面表示（fit）操作のたびに増える。スクロール位置リセット用 */
  fitGeneration?: number;
  /** 1 回限りのセンタリング要求（selectedPointId とは独立） */
  focusRequest?: { pointId: string; requestId: number; zoom: number } | null;
  /** プログラムスクロール中は scroll 由来の manual 通知を抑止 */
  onUserScroll?: () => void;
};

type PendingPlacePointer = {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  maxMovementPx: number;
};

type PendingMarkerDrag = {
  pointerId: number;
  kind: 'point' | 'proposal';
  markerId: string;
  startClientX: number;
  startClientY: number;
  maxMovementPx: number;
  dragging: boolean;
  markerElement: HTMLElement;
  originalStyleLeft: string;
  originalStyleTop: string;
  pendingRatios: { xRatio: number; yRatio: number } | null;
  frameId: number | null;
};

export function InspectionDrawingCanvas({
  imageUrl,
  points,
  inputStatusByPointId,
  mode,
  selectedPointId,
  onSelectPoint,
  proposalMarkers,
  selectedProposalId,
  onSelectProposal,
  onProposalMove,
  onAddPoint,
  onPointChange,
  onSetCalloutTip,
  onCalloutDimsChange,
  onCalloutDimsAdjust,
  zoom = INSPECTION_DRAWING_ZOOM_DEFAULT,
  fitGeneration = 0,
  focusRequest = null,
  onUserScroll,
  measurementLabelSettings
}: Props) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const appliedFocusRequestIdRef = useRef<number | null>(null);
  const suppressScrollNotifyRef = useRef(false);
  const pendingPlaceRef = useRef<PendingPlacePointer | null>(null);
  const [draggingProposalId, setDraggingProposalId] = useState<string | null>(null);
  const pendingMarkerDragRef = useRef<PendingMarkerDrag | null>(null);
  const [naturalSize, setNaturalSize] = useState({ w: 0, h: 0 });
  const zoomedLayout = useZoomedCanvasLayout(viewportRef, naturalSize, zoom);

  const ratiosAtClient = useCallback(
    (clientX: number, clientY: number): { xRatio: number; yRatio: number } | null => {
      const viewport = viewportRef.current;
      if (!viewport || !zoomedLayout) return null;
      return pointerClientToImageRatios(
        clientX,
        clientY,
        viewport.getBoundingClientRect(),
        viewport.scrollLeft,
        viewport.scrollTop,
        zoomedLayout
      );
    },
    [zoomedLayout]
  );

  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    suppressScrollNotifyRef.current = true;
    el.scrollTo({ left: 0, top: 0, behavior: 'instant' });
    appliedFocusRequestIdRef.current = null;
    requestAnimationFrame(() => {
      suppressScrollNotifyRef.current = false;
    });
  }, [fitGeneration]);

  useLayoutEffect(() => {
    appliedFocusRequestIdRef.current = null;
  }, [zoom]);

  useLayoutEffect(() => {
    if (!focusRequest || !zoomedLayout) return;
    if (appliedFocusRequestIdRef.current === focusRequest.requestId) return;
    if (Math.abs(zoom - focusRequest.zoom) > 1e-6) return;
    const point = points.find((pt) => pt.id === focusRequest.pointId);
    const viewport = viewportRef.current;
    if (!point || !viewport || viewport.clientWidth <= 0 || viewport.clientHeight <= 0) return;
    if (
      naturalSize.w <= 0 ||
      naturalSize.h <= 0 ||
      !zoomedLayoutMatchesCanvasZoom(
        zoomedLayout,
        viewport.clientWidth,
        viewport.clientHeight,
        naturalSize.w,
        naturalSize.h,
        focusRequest.zoom
      )
    ) {
      return;
    }

    const scroll = computeScrollToCenterMarker({
      layout: zoomedLayout,
      xRatio: point.xRatio,
      yRatio: point.yRatio,
      viewportWidth: viewport.clientWidth,
      viewportHeight: viewport.clientHeight
    });
    suppressScrollNotifyRef.current = true;
    viewport.scrollTo({ left: scroll.scrollLeft, top: scroll.scrollTop, behavior: 'instant' });
    appliedFocusRequestIdRef.current = focusRequest.requestId;
    requestAnimationFrame(() => {
      suppressScrollNotifyRef.current = false;
    });
  }, [focusRequest, naturalSize.h, naturalSize.w, points, zoom, zoomedLayout]);

  useLayoutEffect(() => {
    setNaturalSize({ w: 0, h: 0 });
    pendingPlaceRef.current = null;
    appliedFocusRequestIdRef.current = null;
  }, [imageUrl]);

  const clearPendingPlace = useCallback((pointerId: number) => {
    const viewport = viewportRef.current;
    if (pendingPlaceRef.current?.pointerId === pointerId) {
      pendingPlaceRef.current = null;
    }
    if (viewport?.hasPointerCapture(pointerId)) {
      try {
        viewport.releasePointerCapture(pointerId);
      } catch {
        /* already released */
      }
    }
  }, []);

  const applyMarkerDragStyle = useCallback(
    (drag: PendingMarkerDrag, ratios: { xRatio: number; yRatio: number }) => {
      if (!zoomedLayout) return;
      drag.markerElement.style.left = `${zoomedLayout.image.offsetX + ratios.xRatio * zoomedLayout.image.width}px`;
      drag.markerElement.style.top = `${zoomedLayout.image.offsetY + ratios.yRatio * zoomedLayout.image.height}px`;
    },
    [zoomedLayout]
  );

  const cancelMarkerDragFrame = useCallback((drag: PendingMarkerDrag) => {
    if (drag.frameId === null) return;
    window.cancelAnimationFrame(drag.frameId);
    drag.frameId = null;
  }, []);

  const flushMarkerDragFrame = useCallback(() => {
    const drag = pendingMarkerDragRef.current;
    if (!drag) return;
    drag.frameId = null;
    if (drag.pendingRatios) {
      applyMarkerDragStyle(drag, drag.pendingRatios);
    }
  }, [applyMarkerDragStyle]);

  const scheduleMarkerDragFrame = useCallback(() => {
    const drag = pendingMarkerDragRef.current;
    if (!drag || drag.frameId !== null) return;
    drag.frameId = window.requestAnimationFrame(flushMarkerDragFrame);
  }, [flushMarkerDragFrame]);

  const restoreMarkerDrag = useCallback(
    (pointerId: number, cancelled: boolean) => {
      const drag = pendingMarkerDragRef.current;
      if (!drag || drag.pointerId !== pointerId) return;
      cancelMarkerDragFrame(drag);
      drag.pendingRatios = null;
      if (cancelled) {
        drag.markerElement.style.left = drag.originalStyleLeft;
        drag.markerElement.style.top = drag.originalStyleTop;
      }
      if (drag.kind === 'proposal') setDraggingProposalId(null);
      pendingMarkerDragRef.current = null;
      const viewport = viewportRef.current;
      if (viewport?.hasPointerCapture?.(pointerId)) {
        try {
          viewport.releasePointerCapture(pointerId);
        } catch {
          /* already released */
        }
      }
    },
    [cancelMarkerDragFrame]
  );

  const ratiosAtClientClamped = useCallback(
    (clientX: number, clientY: number): { xRatio: number; yRatio: number } | null => {
      const ratios = ratiosAtClient(clientX, clientY);
      if (ratios) {
        return {
          xRatio: clampImageMarkerRatio(ratios.xRatio),
          yRatio: clampImageMarkerRatio(ratios.yRatio)
        };
      }

      const viewport = viewportRef.current;
      if (!viewport || !zoomedLayout || zoomedLayout.image.width <= 0 || zoomedLayout.image.height <= 0) {
        return null;
      }
      const rect = viewport.getBoundingClientRect();
      return {
        xRatio: clampImageMarkerRatio(
          (clientX - rect.left + viewport.scrollLeft - zoomedLayout.image.offsetX) /
            zoomedLayout.image.width
        ),
        yRatio: clampImageMarkerRatio(
          (clientY - rect.top + viewport.scrollTop - zoomedLayout.image.offsetY) /
            zoomedLayout.image.height
        )
      };
    },
    [ratiosAtClient, zoomedLayout]
  );

  useEffect(() => {
    return () => {
      const drag = pendingMarkerDragRef.current;
      if (drag) cancelMarkerDragFrame(drag);
    };
  }, [cancelMarkerDragFrame]);

  const handleMarkerPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    kind: PendingMarkerDrag['kind'],
    markerId: string,
    markerElement: HTMLElement | null
  ) => {
    e.stopPropagation();
    if (e.button !== 0 || mode === 'test' || !(kind === 'point' ? onPointChange : onProposalMove)) return;
    const viewport = viewportRef.current;
    if (!viewport || !markerElement) return;
    pendingMarkerDragRef.current = {
      pointerId: e.pointerId,
      kind,
      markerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      maxMovementPx: 0,
      dragging: false,
      markerElement,
      originalStyleLeft: markerElement.style.left,
      originalStyleTop: markerElement.style.top,
      pendingRatios: null,
      frameId: null
    };
    viewport.setPointerCapture?.(e.pointerId);
  };

  const handleMarkerPointerMove = (e: React.PointerEvent<HTMLDivElement>): boolean => {
    const drag = pendingMarkerDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return false;
    drag.maxMovementPx = Math.max(
      drag.maxMovementPx,
      Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY)
    );
    if (!drag.dragging && drag.maxMovementPx < INSPECTION_DRAWING_PLACE_POINTER_MOVE_THRESHOLD_PX) {
      return true;
    }
    drag.dragging = true;
    if (drag.kind === 'proposal') setDraggingProposalId(drag.markerId);
    const ratios = ratiosAtClientClamped(e.clientX, e.clientY);
    if (ratios) {
      drag.pendingRatios = ratios;
      scheduleMarkerDragFrame();
    }
    e.preventDefault();
    e.stopPropagation();
    return true;
  };

  const handleMarkerPointerUp = (e: React.PointerEvent<HTMLDivElement>): boolean => {
    const drag = pendingMarkerDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return false;
    const shouldChange = drag.dragging;
    const ratios = shouldChange
      ? ratiosAtClientClamped(e.clientX, e.clientY) ?? drag.pendingRatios
      : null;
    if (ratios) {
      drag.pendingRatios = ratios;
      cancelMarkerDragFrame(drag);
      applyMarkerDragStyle(drag, ratios);
    }
    const onMove = drag.kind === 'point' ? onPointChange : onProposalMove;
    restoreMarkerDrag(e.pointerId, drag.kind === 'proposal');
    if (shouldChange && ratios) {
      onMove?.(drag.markerId, ratios);
      e.preventDefault();
      e.stopPropagation();
    }
    return true;
  };

  const handleMarkerPointerCancel = (e: React.PointerEvent<HTMLDivElement>): boolean => {
    if (!pendingMarkerDragRef.current || pendingMarkerDragRef.current.pointerId !== e.pointerId) {
      return false;
    }
    restoreMarkerDrag(e.pointerId, true);
    e.preventDefault();
    e.stopPropagation();
    return true;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const viewport = viewportRef.current;
    if (!viewport || !zoomedLayout) return;

    if (mode === 'place' || mode === 'callout' || mode === 'dimX' || mode === 'dimY') {
      if ((mode === 'dimX' || mode === 'dimY') && !onCalloutDimsChange) return;
      if (mode === 'place' && !onAddPoint) return;
      if (mode === 'callout' && !onSetCalloutTip) return;
      pendingPlaceRef.current = {
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        maxMovementPx: 0
      };
      viewport.setPointerCapture(e.pointerId);
      return;
    }

    const ratios = ratiosAtClient(e.clientX, e.clientY);
    if (!ratios) return;
    const hit = findNearestPoint(points, ratios.xRatio, ratios.yRatio);
    if (hit) onSelectPoint(hit.id);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (handleMarkerPointerMove(e)) return;
    const pending = pendingPlaceRef.current;
    if (!pending || pending.pointerId !== e.pointerId) return;
    pending.maxMovementPx = Math.max(
      pending.maxMovementPx,
      Math.hypot(e.clientX - pending.startClientX, e.clientY - pending.startClientY)
    );
  };

  const handlePlacePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const pending = pendingPlaceRef.current;
    if (!pending || pending.pointerId !== e.pointerId) return;

    const { maxMovementPx } = pending;
    clearPendingPlace(e.pointerId);

    if (!shouldConfirmPlacePointFromPointerMovement(maxMovementPx)) return;

    const ratios = ratiosAtClient(e.clientX, e.clientY);
    if (!ratios) return;
    if (mode === 'dimX' || mode === 'dimY') {
      const point = points.find((value) => value.id === selectedPointId);
      if (!point || !inspectionDrawingPointHasCalloutTip(point)) return;
      const dir = mode === 'dimX' ? 'x' : 'y';
      const offsetRatio = dir === 'x'
        ? Math.min(ratios.yRatio, point.calloutTipYRatio!) - 45 / 640
        : Math.max(ratios.xRatio, point.calloutTipXRatio!) + 45 / 1000;
      onCalloutDimsChange?.(point.id, [...removeInspectionDrawingCalloutDim(point.calloutDims, dir), {
        dir, baseXRatio: ratios.xRatio, baseYRatio: ratios.yRatio,
        offsetRatio: clampImageMarkerRatio(offsetRatio)
      }]);
      return;
    }
    if (mode === 'callout') {
      onSetCalloutTip?.(ratios.xRatio, ratios.yRatio);
      return;
    }
    onAddPoint?.(ratios.xRatio, ratios.yRatio);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (handleMarkerPointerUp(e)) return;
    handlePlacePointerUp(e);
  };

  const handlePlacePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pendingPlaceRef.current?.pointerId !== e.pointerId) return;
    clearPendingPlace(e.pointerId);
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (handleMarkerPointerCancel(e)) return;
    handlePlacePointerCancel(e);
  };

  const image = zoomedLayout?.image;
  const allowPan = zoom > INSPECTION_DRAWING_ZOOM_DEFAULT;
  const hasNaturalSize = naturalSize.w > 0 && naturalSize.h > 0;

  return (
    <div
      ref={viewportRef}
      className={clsx(
        inspectionDrawingCanvasViewportBaseClassName,
        allowPan ? 'touch-pan-x touch-pan-y' : 'touch-none'
      )}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onScroll={() => {
        if (suppressScrollNotifyRef.current || !onUserScroll) return;
        onUserScroll();
      }}
      role="presentation"
    >
      {!hasNaturalSize ? (
        <img
          src={imageUrl}
          alt=""
          className="pointer-events-none absolute inset-0 h-full w-full object-contain opacity-0 [image-orientation:none]"
          onLoad={(ev) => {
            const img = ev.currentTarget;
            setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
          }}
        />
      ) : zoomedLayout ? (
        <div
          className="relative"
          style={{
            width: zoomedLayout.contentWidth,
            height: zoomedLayout.contentHeight
          }}
        >
          <img
            src={imageUrl}
            alt=""
            className="pointer-events-none absolute [image-orientation:none]"
            style={
              image
                ? {
                    left: image.offsetX,
                    top: image.offsetY,
                    width: image.width,
                    height: image.height
                  }
                : undefined
            }
            onLoad={(ev) => {
              const img = ev.currentTarget;
              setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
            }}
          />
          {image ? (
            <InspectionDrawingDimensionLayer points={points} selectedPointId={selectedPointId}
              image={image} width={zoomedLayout.contentWidth} height={zoomedLayout.contentHeight}
              editable={mode === 'place' || mode === 'dimX' || mode === 'dimY'} onChange={onCalloutDimsAdjust} />
          ) : null}
          {image ? (
            <ImageMarkerCalloutOverlay
              items={points}
              selectedId={selectedPointId}
              layout={zoomedLayout}
            />
          ) : null}
          {image ? proposalMarkers?.map((proposal) => {
            const hasAnchor = proposal.anchorXRatio != null && proposal.anchorYRatio != null;
            const anchorX = image.offsetX + (hasAnchor ? proposal.anchorXRatio! : proposal.markerXRatio) * image.width;
            const anchorY = image.offsetY + (hasAnchor ? proposal.anchorYRatio! : proposal.markerYRatio) * image.height;
            const insetX = Math.min(22, image.width / 2);
            const insetY = Math.min(22, image.height / 2);
            const bubbleX = proposal.markerAtRatio ? image.offsetX + proposal.markerXRatio * image.width : anchorX + 34;
            const bubbleY = proposal.markerAtRatio ? image.offsetY + proposal.markerYRatio * image.height : anchorY - 34;
            const left = Math.max(image.offsetX + insetX, Math.min(image.offsetX + image.width - insetX, bubbleX));
            const top = Math.max(image.offsetY + insetY, Math.min(image.offsetY + image.height - insetY, bubbleY));
            return (
              <div key={proposal.id}>
                <svg aria-hidden="true" className="pointer-events-none absolute inset-0" width={zoomedLayout.contentWidth} height={zoomedLayout.contentHeight}>
                  {draggingProposalId !== proposal.id ? (
                    <line x1={anchorX} y1={anchorY} x2={left} y2={top} stroke="#d97706" strokeWidth={2} strokeDasharray="5 3" />
                  ) : null}
                </svg>
                <div className="absolute z-20 -translate-x-1/2 -translate-y-1/2" style={{ left, top }}>
                  <button
                    type="button"
                    aria-label={`AI案 ${proposal.markerNo} ${proposal.measurementLabel}`}
                    aria-pressed={selectedProposalId === proposal.id}
                    className={clsx(
                      'flex h-11 w-11 items-center justify-center rounded-full border-[3px] border-dashed border-[#d97706] bg-amber-100 font-bold text-amber-900',
                      mode !== 'test' && onProposalMove && 'touch-none cursor-move',
                      selectedProposalId === proposal.id && 'ring-4 ring-blue-500'
                    )}
                    onPointerDown={(event) => {
                      event.stopPropagation();
                      onSelectProposal?.(proposal.id);
                      handleMarkerPointerDown(event, 'proposal', proposal.id, event.currentTarget.parentElement);
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (event.detail === 0) onSelectProposal?.(proposal.id);
                    }}
                  >
                    {proposal.markerNo}
                  </button>
                </div>
              </div>
            );
          }) : null}
          {image
            ? points.map((pt) => {
                const status = inputStatusByPointId?.[pt.id] ??
                  resolveMeasurementPointInputStatus(pt, { measurementLabelSettings });
                const left = image.offsetX + pt.xRatio * image.width;
                const top = image.offsetY + pt.yRatio * image.height;
                const isInputTarget = pt.id === selectedPointId;
                const displayName = formatInspectionDrawingPointDisplayName(pt, `測定点 ${pt.markerNo}`);
                return (
                  <div
                    key={pt.id}
                    className={clsx(
                      'absolute z-10 -translate-x-1/2 -translate-y-1/2',
                      inspectionDrawingMarkerInputTargetOutlineClass(isInputTarget)
                    )}
                    style={{ left, top }}
                  >
                    <button
                      type="button"
                      aria-label={displayName}
                      className={clsx(
                        inspectionDrawingMarkerButtonClass(status),
                        mode !== 'test' && onPointChange && 'touch-none cursor-move'
                      )}
                      onPointerDown={(ev) => {
                        onSelectPoint(pt.id);
                        handleMarkerPointerDown(ev, 'point', pt.id, ev.currentTarget.parentElement);
                      }}
                    >
                      {pt.markerNo}
                    </button>
                  </div>
                );
              })
            : null}
        </div>
      ) : null}
    </div>
  );
}

function findNearestPoint(
  points: InspectionDrawingPoint[],
  xRatio: number,
  yRatio: number
): InspectionDrawingPoint | null {
  const threshold = 0.045;
  let best: InspectionDrawingPoint | null = null;
  let bestDist = Infinity;
  for (const pt of points) {
    const d = Math.hypot(pt.xRatio - xRatio, pt.yRatio - yRatio);
    if (d < threshold && d < bestDist) {
      best = pt;
      bestDist = d;
    }
  }
  return best;
}
