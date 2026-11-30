import type { ProductionScheduleGrindingPlanningBoardOverride } from '@prisma/client';

/**
 * The placement a piece shows: its own override, or its parent's while it has none.
 * `entered` is never inherited, so writers must keep taking it from the piece's own row.
 */
export function resolvePieceOverrideBase(
  overrides: ReadonlyMap<string, ProductionScheduleGrindingPlanningBoardOverride>, itemId: string, parentItemId?: string | null
): ProductionScheduleGrindingPlanningBoardOverride | undefined {
  return overrides.get(itemId) ?? (itemId.startsWith('piece:') && parentItemId ? overrides.get(parentItemId) : undefined);
}
