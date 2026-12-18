import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  INSPECTION_DRAWING_LIBRARY_FILTERS_STORAGE_KEY as KEY,
  INSPECTION_DRAWING_LIBRARY_FILTERS_TTL_MS as TTL,
  loadPersistedInspectionDrawingLibraryFilters as load,
  usePersistedInspectionDrawingLibraryFilters
} from './usePersistedInspectionDrawingLibraryFilters';

import type { FilterValues } from './usePersistedInspectionDrawingLibraryFilters';

const NOW = 1_800_000_000_000;
const MIN = 60_000;

function store(value: Record<string, unknown>) {
  window.localStorage.setItem(KEY, JSON.stringify({ schemaVersion: 1, processFilter: 'cutting', resourceCd: 'R001', digitQuery: '71', savedAt: NOW, ...value }));
}

describe('loadPersistedInspectionDrawingLibraryFilters', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('reads a value within one hour and rejects it after', () => {
    store({});
    expect(load(NOW + 59 * MIN)).toMatchObject({ processFilter: 'cutting', resourceCd: 'R001', digitQuery: '71' });
    expect(load(NOW + 61 * MIN)).toBeNull();
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it('treats a future savedAt as expired', () => {
    store({ savedAt: NOW + MIN });
    expect(load(NOW)).toBeNull();
  });

  it('returns null for broken or invalid data', () => {
    expect(load(NOW)).toBeNull();
    window.localStorage.setItem(KEY, '{broken');
    expect(load(NOW)).toBeNull();
    store({ processFilter: 'welding' });
    expect(load(NOW)).toBeNull();
    store({ digitQuery: '7a' });
    expect(load(NOW)).toBeNull();
    store({ digitQuery: '1'.repeat(201) });
    expect(load(NOW)).toBeNull();
    store({ schemaVersion: 2 });
    expect(load(NOW)).toBeNull();
    store({ resourceCd: 'R'.repeat(121) });
    expect(load(NOW)).toBeNull();
  });

  it('does not throw when localStorage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('denied'); });
    expect(load(NOW)).toBeNull();
  });
});

describe('usePersistedInspectionDrawingLibraryFilters', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setup(values: FilterValues, initial: ReturnType<typeof load>) {
    const setters = { setProcessFilter: vi.fn(), setResourceCd: vi.fn(), setDigitQuery: vi.fn() };
    const hook = renderHook((props: FilterValues) => usePersistedInspectionDrawingLibraryFilters({ initial, ...props, ...setters }), {
      initialProps: values
    });
    return { ...hook, setters };
  }

  it('does not rewrite savedAt just by opening the page', () => {
    store({ savedAt: NOW - 10 * MIN });
    const initial = load(NOW);
    setup({ processFilter: 'cutting', resourceCd: 'R001', digitQuery: '71' }, initial);
    expect(JSON.parse(window.localStorage.getItem(KEY)!).savedAt).toBe(NOW - 10 * MIN);
  });

  it('saves on change and removes the key when all values return to defaults', () => {
    const { rerender } = setup({ processFilter: 'all', resourceCd: '', digitQuery: '' }, null);
    rerender({ processFilter: 'grinding', resourceCd: '', digitQuery: '' });
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual({
      schemaVersion: 1, processFilter: 'grinding', resourceCd: '', digitQuery: '', savedAt: NOW
    });
    rerender({ processFilter: 'all', resourceCd: '', digitQuery: '' });
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it('keeps a newer value saved by another tab when this tab returns to defaults', () => {
    const { rerender } = setup({ processFilter: 'all', resourceCd: '', digitQuery: '' }, null);
    rerender({ processFilter: 'grinding', resourceCd: '', digitQuery: '' });
    store({ processFilter: 'cutting', savedAt: NOW + 1 });
    rerender({ processFilter: 'all', resourceCd: '', digitQuery: '' });
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toMatchObject({ processFilter: 'cutting', savedAt: NOW + 1 });
  });

  it('resets the three values when the hour passes while the page stays open', () => {
    store({ savedAt: NOW - 50 * MIN });
    const { setters } = setup({ processFilter: 'cutting', resourceCd: 'R001', digitQuery: '71' }, load(NOW));
    act(() => { vi.advanceTimersByTime(9 * MIN); });
    expect(setters.setProcessFilter).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(2 * MIN); });
    expect(setters.setProcessFilter).toHaveBeenCalledWith('all');
    expect(setters.setResourceCd).toHaveBeenCalledWith('');
    expect(setters.setDigitQuery).toHaveBeenCalledWith('');
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(TTL).toBe(60 * MIN);
  });

  it('keeps working when localStorage throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    const { rerender } = setup({ processFilter: 'all', resourceCd: '', digitQuery: '' }, null);
    expect(() => rerender({ processFilter: 'cutting', resourceCd: '', digitQuery: '' })).not.toThrow();
  });
});
