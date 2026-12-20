import { useState } from 'react';

import { useKioskPlant } from '../plant/useKioskPlant';

import { usePlanningBoardOffline, useRestoredOverride } from './offline/planningBoardOfflineContext';
import { usePersistedPlanningBoardScawMode } from './usePersistedPlanningBoardScawMode';
import { usePlanningBoardCategory } from './usePlanningBoardCategory';
import { usePlanningBoardLargeScreen } from './usePlanningBoardLargeScreen';
import { usePlanningBoardScheduleSource } from './usePlanningBoardScheduleSource';

import type { PlanningBoardAllocation, PlanningBoardStatus, PLANNING_BOARD_VIEWS } from './types';

export function usePlanningBoardPagePreferences() {
  const { restored } = usePlanningBoardOffline();
  const [localPlant, setPlant] = useKioskPlant();
  const [plant, changePlant] = useRestoredOverride(restored?.scope.plant, localPlant, setPlant);
  const categoryChoice = usePlanningBoardCategory();
  const [category, changeCategory] = useRestoredOverride(restored?.scope.category, categoryChoice.category, categoryChoice.changeCategory);
  const source = usePlanningBoardScheduleSource();
  const [scheduleSource, changeScheduleSource] = useRestoredOverride(restored?.scope.scheduleSource, source.scheduleSource, source.changeScheduleSource);
  const [colorBySeiban, setColorBySeiban] = useState(restored?.display.colorBySeiban ?? true);
  const { largeScreen, changeLargeScreen } = usePlanningBoardLargeScreen();
  const [ganttEnabled, setGanttEnabled] = useState(restored?.display.ganttEnabled ?? true);
  const [view, setView] = useState<typeof PLANNING_BOARD_VIEWS[number]>(restored?.display.view ?? 'resource');
  const [status, setStatus] = useState<PlanningBoardStatus>(restored?.scope.completionFilter ?? 'incomplete');
  const [allocation, setAllocation] = useState<PlanningBoardAllocation>(restored?.display.allocation ?? 'alternate');
  const [focusedFseiban, setFocusedFseiban] = useState<string | null>(restored?.display.focusedFseiban ?? null);
  const scaw = usePersistedPlanningBoardScawMode();
  const [scawEnabled, changeScaw] = useRestoredOverride(restored && restored.scope.dueSource === 'scaw', scaw.scawEnabled,
    next => { if (next !== scaw.scawEnabled) scaw.toggleScawMode(); });
  const toggleScawMode = () => changeScaw(!scawEnabled);
  return {
    plant, changePlant, category, changeCategory, scheduleSource, changeScheduleSource, largeScreen, changeLargeScreen,
    colorBySeiban, setColorBySeiban, ganttEnabled, setGanttEnabled, view, setView, status, setStatus, allocation, setAllocation,
    focusedFseiban, setFocusedFseiban, scawEnabled, toggleScawMode
  };
}
