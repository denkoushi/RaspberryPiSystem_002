import { useEffect, useRef } from 'react';

import type { InspectionDrawingLibraryProcessFilter } from './InspectionDrawingLibraryFilterBar';

export const INSPECTION_DRAWING_LIBRARY_FILTERS_STORAGE_KEY = 'kiosk-inspection-drawing-library-filters';
export const INSPECTION_DRAWING_LIBRARY_FILTERS_TTL_MS = 3_600_000;
const DIGIT_QUERY_MAX_LENGTH = 200;

export type PersistedInspectionDrawingLibraryFilters = {
  processFilter: InspectionDrawingLibraryProcessFilter;
  resourceCd: string;
  digitQuery: string;
  savedAt: number;
};

type FilterValues = Omit<PersistedInspectionDrawingLibraryFilters, 'savedAt'>;

const DEFAULT_VALUES: FilterValues = { processFilter: 'all', resourceCd: '', digitQuery: '' };

function removeStored() {
  try {
    window.localStorage.removeItem(INSPECTION_DRAWING_LIBRARY_FILTERS_STORAGE_KEY);
  } catch { /* Device storage is optional. */ }
}

function isDefault(values: FilterValues): boolean {
  return (
    values.processFilter === DEFAULT_VALUES.processFilter &&
    values.resourceCd === DEFAULT_VALUES.resourceCd &&
    values.digitQuery === DEFAULT_VALUES.digitQuery
  );
}

function sameValues(a: FilterValues, b: FilterValues): boolean {
  return a.processFilter === b.processFilter && a.resourceCd === b.resourceCd && a.digitQuery === b.digitQuery;
}

export function loadPersistedInspectionDrawingLibraryFilters(
  now: number
): PersistedInspectionDrawingLibraryFilters | null {
  try {
    const raw = window.localStorage.getItem(INSPECTION_DRAWING_LIBRARY_FILTERS_STORAGE_KEY);
    if (raw === null) return null;
    const saved: unknown = JSON.parse(raw);
    const valid =
      typeof saved === 'object' && saved !== null &&
      (saved as { schemaVersion?: unknown }).schemaVersion === 1;
    if (valid) {
      const { processFilter, resourceCd, digitQuery, savedAt } = saved as Record<string, unknown>;
      if (
        (processFilter === 'all' || processFilter === 'cutting' || processFilter === 'grinding') &&
        typeof resourceCd === 'string' &&
        typeof digitQuery === 'string' &&
        /^\d*$/.test(digitQuery) &&
        digitQuery.length <= DIGIT_QUERY_MAX_LENGTH &&
        typeof savedAt === 'number' &&
        Number.isFinite(savedAt) &&
        savedAt <= now &&
        now - savedAt < INSPECTION_DRAWING_LIBRARY_FILTERS_TTL_MS
      ) {
        return { processFilter, resourceCd, digitQuery, savedAt };
      }
    }
  } catch { /* Fall through to initial values. */ }
  removeStored();
  return null;
}

type Params = FilterValues & {
  /** マウント時に読み込んだ値。無ければ null */
  initial: PersistedInspectionDrawingLibraryFilters | null;
  setProcessFilter: (value: InspectionDrawingLibraryProcessFilter) => void;
  setResourceCd: (value: string) => void;
  setDigitQuery: (value: string) => void;
};

/** 工程・資源CD・テンキー入力を、最後に変えた時から1時間だけ端末に覚える */
export function usePersistedInspectionDrawingLibraryFilters({
  initial, processFilter, resourceCd, digitQuery, setProcessFilter, setResourceCd, setDigitQuery
}: Params) {
  const lastSavedRef = useRef<FilterValues>(
    initial ? { processFilter: initial.processFilter, resourceCd: initial.resourceCd, digitQuery: initial.digitQuery } : DEFAULT_VALUES
  );
  const savedAtRef = useRef(initial?.savedAt ?? Date.now());
  const settersRef = useRef({ setProcessFilter, setResourceCd, setDigitQuery });
  settersRef.current = { setProcessFilter, setResourceCd, setDigitQuery };

  useEffect(() => {
    const values: FilterValues = { processFilter, resourceCd, digitQuery };
    if (sameValues(values, lastSavedRef.current)) return;
    lastSavedRef.current = values;
    if (isDefault(values)) {
      removeStored();
      return;
    }
    savedAtRef.current = Date.now();
    try {
      window.localStorage.setItem(
        INSPECTION_DRAWING_LIBRARY_FILTERS_STORAGE_KEY,
        JSON.stringify({ schemaVersion: 1, ...values, savedAt: savedAtRef.current })
      );
    } catch { /* Keep the page usable when storage is unavailable. */ }
  }, [processFilter, resourceCd, digitQuery]);

  useEffect(() => {
    if (isDefault({ processFilter, resourceCd, digitQuery })) return undefined;
    const delay = Math.max(0, savedAtRef.current + INSPECTION_DRAWING_LIBRARY_FILTERS_TTL_MS - Date.now());
    const timer = window.setTimeout(() => {
      lastSavedRef.current = DEFAULT_VALUES;
      removeStored();
      settersRef.current.setProcessFilter(DEFAULT_VALUES.processFilter);
      settersRef.current.setResourceCd(DEFAULT_VALUES.resourceCd);
      settersRef.current.setDigitQuery(DEFAULT_VALUES.digitQuery);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [processFilter, resourceCd, digitQuery]);
}
