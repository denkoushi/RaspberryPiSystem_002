import { uniqueNonEmpty } from './unique-non-empty.js';

export function normalizeKioskProductionScheduleSearchHistory(items: string[]): string[] {
  return uniqueNonEmpty(items);
}
