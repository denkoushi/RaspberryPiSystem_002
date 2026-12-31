import { memo, useMemo, useSyncExternalStore } from 'react';

import { PlanningBoardForwardGanttRow } from './PlanningBoardForwardGanttRow';
import { laneItem } from './planningBoardGanttReads';

import type { ForwardDragPreview } from './PlanningBoardForwardGanttRow';
import type { ForwardDragStore } from './usePlanningBoardSharedDrag';
import type { ComponentProps, HTMLAttributes, ReactNode } from 'react';

type RowProps = ComponentProps<typeof PlanningBoardForwardGanttRow>;

/** The preview a lane or row reacts to: the live drag, else a shelf selection. */
const effectivePreview = (store: ForwardDragStore, fallback: ForwardDragPreview | null) => store.get() ?? fallback;

/** A lane wrapper that dims or outlines itself from the drag store, so the Gantt view need not re-render. */
export const PlanningBoardForwardLaneFrame = memo(function PlanningBoardForwardLaneFrame({ store, fallback, laneResource: resource, children, ...rest }: {
  store: ForwardDragStore;
  fallback: ForwardDragPreview | null;
  laneResource: string | null | undefined;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLDivElement>, 'style'>) {
  const showOverlays = useSyncExternalStore(store.subscribeOrigin, () => Boolean(resource && effectivePreview(store, fallback)));
  const dimmed = useSyncExternalStore(store.subscribeOrigin, () => {
    const preview = effectivePreview(store, fallback);
    return Boolean(preview && resource && !preview.allowed.has(resource));
  });
  const outlined = useSyncExternalStore(store.subscribe, () => {
    const preview = effectivePreview(store, fallback);
    return preview?.drop?.resource === resource && resource !== preview?.bar.resource;
  });
  // Dim and outline on their own compositor layers: changing a lane's own opacity or outline repaints the whole
  // lane, which costs hundreds of milliseconds of GPU raster per lane crossing on a 4K kiosk. The layers exist only
  // while a drag or shelf preview is active, so idle lanes keep no extra GPU tiles. A dimmed lane is isolated,
  // so chain links drawn above the lanes stay bright; the outline sits under bars, labels and links like the old outline.
  return <div {...rest} className={dimmed ? 'relative isolate' : 'relative'}>{children}{showOverlays && <>
    <div aria-hidden="true" data-gantt-lane-dim={dimmed ? '' : undefined} className="pointer-events-none absolute inset-0 z-[25] bg-slate-900"
      style={{ opacity: dimmed ? 0.7 : 0, willChange: 'opacity' }} />
    <div aria-hidden="true" data-gantt-lane-outline={outlined ? '' : undefined} className="pointer-events-none absolute inset-0 z-[5] ring-[3px] ring-inset ring-emerald-300"
      style={{ opacity: outlined ? 1 : 0, willChange: 'opacity' }} />
  </>}</div>;
});

/** Pin the source row in the virtual window while its bar is held. */
export const PlanningBoardForwardRowBinding = memo(function PlanningBoardForwardRowBinding({ store, fallback, resource, folded, ...rowProps }:
  Omit<RowProps, 'draggedItemId' | 'dragStore' | 'selectionPreview' | 'laneResource'> & {
    store: ForwardDragStore;
    fallback: ForwardDragPreview | null;
    resource: string | null | undefined;
    folded: boolean;
  }) {
  const { row, machine } = rowProps;
  const barIds = useMemo(() => machine ? { has: (id: string) => !!laneItem(machine.reads, id, machine.resource) }
    : new Set(row.bars.map(bar => bar.item.itemId)), [row, machine]);
  const draggedItemId = useSyncExternalStore(store.subscribeOrigin, () => {
    const id = effectivePreview(store, fallback)?.bar.item.itemId;
    return id != null && barIds.has(id) ? id : null;
  });
  const selectionPreview = fallback && (barIds.has(fallback.bar.item.itemId)
    || (fallback.drop?.resource === resource && (!folded || fallback.drop?.rowKey === row.key))) ? fallback : null;
  return <PlanningBoardForwardGanttRow {...rowProps} draggedItemId={draggedItemId} laneResource={resource}
    dragStore={store} selectionPreview={selectionPreview} />;
});
