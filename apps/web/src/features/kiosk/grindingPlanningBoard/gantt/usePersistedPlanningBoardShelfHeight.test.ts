import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  clampShelfVisualHeight, isShelfHeightRatio, SEIBAN_SHELF_HEIGHT_STORAGE_KEY, shelfRatioToLayoutHeight, usePersistedPlanningBoardShelfHeight
} from './usePersistedPlanningBoardShelfHeight';

describe('shelf height persistence', () => {
  beforeEach(() => { window.localStorage.clear(); });

  it('accepts only a ratio between 0 and 1 or null', () => {
    expect(isShelfHeightRatio(null)).toBe(true);
    expect(isShelfHeightRatio(0.4)).toBe(true);
    for (const bad of [0, 1, '0.4', undefined]) expect(isShelfHeightRatio(bad)).toBe(false);
  });

  it('loads a saved ratio and ignores another schema version', () => {
    const put = (value: unknown) => window.localStorage.setItem(SEIBAN_SHELF_HEIGHT_STORAGE_KEY, JSON.stringify(value));
    put({ schemaVersion: 1, ratio: 0.4 });
    expect(renderHook(() => usePersistedPlanningBoardShelfHeight()).result.current.heightPx).not.toBeNull();
    put({ schemaVersion: 2, ratio: 0.4 });
    expect(renderHook(() => usePersistedPlanningBoardShelfHeight()).result.current.heightPx).toBeNull();
  });

  it('clamps to the minimum body height and to the space left for the header and the gantt', () => {
    expect(clampShelfVisualHeight(10, 1000, 1)).toBe(120);
    expect(clampShelfVisualHeight(900, 1000, 1)).toBe(604);
    expect(clampShelfVisualHeight(10, 1000, 0.7)).toBeCloseTo(84);
    expect(clampShelfVisualHeight(900, 1000, 0.7)).toBeCloseTo(722.8);
  });

  it('converts a visual ratio to a layout height under page zoom', () => {
    expect(shelfRatioToLayoutHeight(0.4, 1000, 1)).toBe(400);
    expect(shelfRatioToLayoutHeight(0.35, 2000, 0.7)).toBeCloseTo(1000);
    expect(shelfRatioToLayoutHeight(0.9, 1000, 1)).toBe(604);
  });

  it('saves the ratio of the window height', () => {
    const { result } = renderHook(() => usePersistedPlanningBoardShelfHeight());
    expect(result.current.heightPx).toBeNull();
    act(() => result.current.saveVisualHeight(window.innerHeight * 0.4));
    expect(JSON.parse(window.localStorage.getItem(SEIBAN_SHELF_HEIGHT_STORAGE_KEY) ?? 'null')).toEqual({ schemaVersion: 1, ratio: expect.closeTo(0.4, 5) });
    expect(result.current.heightPx).not.toBeNull();
  });
});
