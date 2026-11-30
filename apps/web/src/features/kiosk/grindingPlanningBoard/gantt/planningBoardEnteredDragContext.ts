import { createContext } from 'react';

import type { EnteredGanttDrag } from './planningBoardGanttViewTypes';

/** How a bar is dragged in the two-machine Gantt; absent elsewhere. */
export const PlanningBoardEnteredDragContext = createContext<EnteredGanttDrag | undefined>(undefined);
