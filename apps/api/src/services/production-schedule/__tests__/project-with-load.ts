import { projectGrindingPlanningBoard, projectGrindingPlanningBoardLoad } from '../grinding-planning-board-projection.js';
import type { GrindingPlanningBoardProjectionInput } from '../grinding-planning-board-projection-input.types.js';

export function projectWithLoad(input: GrindingPlanningBoardProjectionInput) {
  return { ...projectGrindingPlanningBoard(input), ...projectGrindingPlanningBoardLoad(input) };
}
