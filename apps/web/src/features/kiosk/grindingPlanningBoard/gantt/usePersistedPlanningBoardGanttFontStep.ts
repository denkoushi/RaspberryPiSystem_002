import { useCallback, useEffect, useState } from 'react';

export const GANTT_FONT_STEPS = [10, 11, 12, 14, 16, 18, 20, 22] as const;
export const GANTT_FONT_DEFAULT = 11;
export const GANTT_FONT_STORAGE_KEY = 'kiosk-planning-board-gantt-font';
const CHANGE_EVENT = 'planning-board-gantt-font-change';

const isStep = (value: unknown): value is number => GANTT_FONT_STEPS.some((step) => step === value);

function loadStep(): number {
  try {
    const saved = JSON.parse(window.localStorage.getItem(GANTT_FONT_STORAGE_KEY) ?? 'null');
    if (saved?.schemaVersion === 1 && isStep(saved.step)) return saved.step;
  } catch { /* Storage is optional on kiosks. */ }
  return GANTT_FONT_DEFAULT;
}

/** The bar text size of this terminal, in px. Read it once where the rows are rendered and pass the number down. */
export function usePersistedPlanningBoardGanttFontStep() {
  const [step, setStep] = useState(loadStep);
  useEffect(() => {
    const change = (event: Event) => { const detail = (event as CustomEvent<number>).detail; if (isStep(detail)) setStep(detail); };
    const storage = (event: StorageEvent) => { if (event.key === GANTT_FONT_STORAGE_KEY || event.key === null) setStep(loadStep()); };
    window.addEventListener(CHANGE_EVENT, change);
    window.addEventListener('storage', storage);
    return () => { window.removeEventListener(CHANGE_EVENT, change); window.removeEventListener('storage', storage); };
  }, []);
  const changeStep = useCallback((next: number) => {
    if (!isStep(next)) return;
    try { window.localStorage.setItem(GANTT_FONT_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, step: next })); } catch { /* Applies to this session. */ }
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: next }));
  }, []);
  return [step, changeStep] as const;
}
