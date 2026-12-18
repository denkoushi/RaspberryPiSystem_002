import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  clampShelfVisualHeight, loadShelfHeightRatio, SEIBAN_SHELF_HEIGHT_STORAGE_KEY, shelfRatioToLayoutHeight, usePersistedPlanningBoardShelfHeight
} from './usePersistedPlanningBoardShelfHeight';

describe('shelf height persistence', () => {
  beforeEach(() => { window.localStorage.clear(); });

  it('loads a valid ratio and rejects invalid values', () => {
    const put = (value: string) => window.localStorage.setItem(SEIBAN_SHELF_HEIGHT_STORAGE_KEY, value);
    expect(loadShelfHeightRatio()).toBeNull();
    put(JSON.stringify({ schemaVersion: 1, ratio: 0.4 }));
    expect(loadShelfHeightRatio()).toBe(0.4);
    for (const bad of ['{', JSON.stringify({ schemaVersion: 2, ratio: 0.4 }), JSON.stringify({ schemaVersion: 1, ratio: 0 }),
      JSON.stringify({ schemaVersion: 1, ratio: 1 }), JSON.stringify({ schemaVersion: 1, ratio: '0.4' })]) {
      put(bad);
      expect(loadShelfHeightRatio()).toBeNull();
    }
  });

  it('clamps to the minimum body height and to the space left for the header and the gantt', () => {
    expect(clampShelfVisualHeight(10, 1000, 1)).toBe(120);
    expect(clampShelfVisualHeight(900, 1000, 1)).toBe(606);
    expect(clampShelfVisualHeight(10, 1000, 0.7)).toBeCloseTo(84);
    expect(clampShelfVisualHeight(900, 1000, 0.7)).toBeCloseTo(724.2);
  });

  it('converts a visual ratio to a layout height under page zoom', () => {
    expect(shelfRatioToLayoutHeight(0.4, 1000, 1)).toBe(400);
    expect(shelfRatioToLayoutHeight(0.35, 2000, 0.7)).toBeCloseTo(1000);
    expect(shelfRatioToLayoutHeight(0.9, 1000, 1)).toBe(606);
  });

  it('saves the ratio of the window height', () => {
    const { result } = renderHook(() => usePersistedPlanningBoardShelfHeight());
    expect(result.current.heightPx).toBeNull();
    act(() => result.current.saveVisualHeight(window.innerHeight * 0.4));
    expect(JSON.parse(window.localStorage.getItem(SEIBAN_SHELF_HEIGHT_STORAGE_KEY) ?? 'null')).toEqual({ schemaVersion: 1, ratio: expect.closeTo(0.4, 5) });
    expect(result.current.heightPx).not.toBeNull();
  });
});
