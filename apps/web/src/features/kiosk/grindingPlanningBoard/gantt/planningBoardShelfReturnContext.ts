import { createContext } from 'react';

import type { GanttBar } from './planningBoardGanttLayout';

/** Releases a bar over the seiban shelf: true when the manual arrival was undone. Absent where the shelf is elsewhere. */
export const PlanningBoardShelfReturnContext = createContext<((bar: GanttBar, x: number, y: number) => boolean) | undefined>(undefined);

/** True when (x, y) lies on the seiban shelf rendered inside root. */
export function isOverSeibanShelf(root: ParentNode | null | undefined, x: number, y: number) {
  const shelf = root?.querySelector('[data-testid="planning-seiban-shelf"]')?.getBoundingClientRect();
  return Boolean(shelf && x >= shelf.left && x < shelf.right && y >= shelf.top && y < shelf.bottom);
}
