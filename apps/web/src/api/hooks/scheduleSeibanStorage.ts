const STORAGE_KEY = 'mobile-schedule-seibans-v1';
const MAX_ENTRIES = 40;

type SavedSchedule<T = unknown> = { id: string; savedAt: number; data: T };

function readAll(): SavedSchedule[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((entry) => typeof entry?.id === 'string' && typeof entry.savedAt === 'number' && entry.data) : [];
  } catch { return []; /* Storage can be unavailable or contain an incomplete value. */ }
}

export const readSavedSchedule = <T>(id: string) => readAll().find((entry) => entry.id === id) as SavedSchedule<T> | undefined;

/** Keeps the most recently read lists and seibans. */
export function saveSchedule(id: string, data: unknown) {
  const entries = [{ id, savedAt: Date.now(), data }, ...readAll().filter((entry) => entry.id !== id)].slice(0, MAX_ENTRIES);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(entries)); } catch { /* Keep the live result if storage is full. */ }
}
