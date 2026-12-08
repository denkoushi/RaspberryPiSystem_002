import { createContext } from 'react';

import type { GanttBar } from './planningBoardGanttLayout';

/** Releases a bar over the seiban shelf: true when the manual arrival was undone. Absent where the shelf is elsewhere. */
export const PlanningBoardShelfReturnContext = createContext<((bar: GanttBar, x: number, y: number) => boolean) | undefined>(undefined);
