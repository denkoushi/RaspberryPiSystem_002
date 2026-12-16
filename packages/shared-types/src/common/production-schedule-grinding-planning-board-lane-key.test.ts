import { describe, expect, it } from 'vitest';

import { grindingPlanningBoardLaneKey } from './production-schedule-grinding-planning-board.js';

describe('grindingPlanningBoardLaneKey', () => {
  it('trims (including full-width spaces) and upper-cases resource CDs', () => {
    expect(grindingPlanningBoardLaneKey(' bkpl ')).toBe('BKPL');
    expect(grindingPlanningBoardLaneKey('　305　')).toBe('305');
  });

  it('uses 未設定 for missing or blank resource CDs', () => {
    expect(grindingPlanningBoardLaneKey(null)).toBe('未設定');
    expect(grindingPlanningBoardLaneKey(undefined)).toBe('未設定');
    expect(grindingPlanningBoardLaneKey('　\t')).toBe('未設定');
  });
});
