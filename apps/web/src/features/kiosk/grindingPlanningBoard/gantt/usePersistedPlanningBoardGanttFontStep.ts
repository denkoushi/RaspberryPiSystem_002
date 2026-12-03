import { usePersistedPlanningBoardSharedChoice } from '../usePersistedPlanningBoardFlag';

export const GANTT_FONT_STEPS = [10, 11, 12, 14, 16, 18, 20, 22] as const;
export const GANTT_FONT_DEFAULT = 11;
export const GANTT_FONT_STORAGE_KEY = 'kiosk-planning-board-gantt-font';

const isStep = (value: unknown): value is number => GANTT_FONT_STEPS.some((step) => step === value);
const CHOICE = { storageKey: GANTT_FONT_STORAGE_KEY, changeEvent: 'planning-board-gantt-font-change', field: 'step', defaultValue: GANTT_FONT_DEFAULT, accepts: isStep };

/** The bar text size of this terminal, in px. Read it once where the rows are rendered and pass the number down. */
export function usePersistedPlanningBoardGanttFontStep() {
  return usePersistedPlanningBoardSharedChoice(CHOICE);
}
