import { createContext } from 'react';

export type PlanningBoardSeibanDrawer = { onOpenDrawer: () => void; registeredCount: number; disabled: boolean };

export const PlanningBoardSeibanDrawerContext = createContext<PlanningBoardSeibanDrawer | null>(null);
