import { describe, expect, it } from 'vitest';

import { planningBoardSharedBottomInset, planningBoardSheetGeometry } from './planningBoardSheetGeometry';

describe('planningBoardSheetGeometry', () => {
  it.each([
    { name: 'upper pane covered above the shelf', height: 800, top: 0, bottom: 300, open: true, overlap: 300, inset: 300, stripBottom: 500 },
    { name: 'lower pane covered above the shelf', height: 800, top: 300, bottom: 600, open: true, overlap: 300, inset: 300, stripBottom: 200 },
    { name: 'upper pane covered in a tall board', height: 1200, top: 0, bottom: 450, open: true, overlap: 450, inset: 450, stripBottom: 750 },
    { name: 'lower pane covered in a tall board', height: 1200, top: 450, bottom: 900, open: true, overlap: 450, inset: 450, stripBottom: 300 },
    { name: 'upper pane without sheet', height: 800, top: 40, bottom: 420, open: false, overlap: 0, inset: 64, stripBottom: 380 },
    { name: 'lower pane without sheet', height: 800, top: 420, bottom: 800, open: false, overlap: 0, inset: 64, stripBottom: 0 }
  ])('$name with an open chain strip', ({ height, top, bottom, open, overlap, inset, stripBottom }) => {
    const result = planningBoardSheetGeometry(height, top, bottom, open, 64);
    expect(result.sheetOverlap).toBeCloseTo(overlap);
    expect(result.bottomInset).toBeCloseTo(inset);
    expect(result.chainBottom).toBeCloseTo(stripBottom);
    expect(height - result.chainBottom - 64).toBeGreaterThanOrEqual(0);
  });
});

describe('planningBoardSharedBottomInset', () => {
  it.each([
    { name: 'strip ends at pane top', top: 300, bottom: 600, sheet: 0, chainTop: 240, height: 60, inset: 0 },
    { name: 'strip above pane with sheet', top: 300, bottom: 600, sheet: 300, chainTop: 204, height: 60, inset: 300 },
    { name: 'strip starts at pane bottom', top: 40, bottom: 300, sheet: 0, chainTop: 300, height: 60, inset: 0 },
    { name: 'strip crosses pane top', top: 300, bottom: 600, sheet: 0, chainTop: 280, height: 60, inset: 300 },
    { name: 'strip inside pane', top: 40, bottom: 300, sheet: 0, chainTop: 240, height: 60, inset: 60 },
    { name: 'lower strip above sheet overlaps upper pane', top: 40, bottom: 300, sheet: 36, chainTop: 204, height: 60, inset: 96 }
  ])('$name', ({ top, bottom, sheet, chainTop, height, inset }) => {
    expect(planningBoardSharedBottomInset(top, bottom, sheet, chainTop, height)).toBe(inset);
  });
});
