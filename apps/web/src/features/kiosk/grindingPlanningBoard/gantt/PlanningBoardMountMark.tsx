import { ganttBarGeometry } from './planningBoardGanttGeometry';

import type { GanttBar } from './planningBoardGanttLayout';

export function PlanningBoardMountMark({ bar, start, dayWidth, forward = false, folded = false, verticalScale = 1 }: {
  bar: GanttBar; start: number; dayWidth: number; forward?: boolean; folded?: boolean; verticalScale?: number;
}) {
  if (bar.item.kind === 'test' || bar.item.isCompleted || bar.item.mountedResourceCd !== bar.resource || bar.continuesInNextWindow) return null;
  const rect = ganttBarGeometry(bar, start, dayWidth, forward, true, folded, verticalScale);
  if (!rect) return null;
  // The backward bar's coloured span starts 12px below its button.
  const top = forward ? (folded ? rect.top - 8 : 0) : rect.top + 12 - 8;
  const palletNo = bar.item.mountedPalletNo;
  if (palletNo == null) return <span aria-hidden="true" data-testid={`planning-gantt-mount-${bar.item.itemId}`}
    className="pointer-events-none absolute z-[9] h-4 w-4 border-2 border-[#0f172a] bg-white"
    style={{ left: rect.left + rect.width - 16, top }} />;
  // Same right edge and centre line as the plain square, enlarged to carry the number.
  return <span aria-hidden="true" data-testid={`planning-gantt-mount-${bar.item.itemId}`}
    className="pointer-events-none absolute z-[9] grid h-6 min-w-6 -translate-x-full place-items-center border-2 border-[#0f172a] bg-white px-0.5 text-[15px] font-extrabold leading-none tabular-nums text-[#0f172a]"
    style={{ left: rect.left + rect.width, top: Math.max(0, top - 4) }}>{palletNo}</span>;
}
