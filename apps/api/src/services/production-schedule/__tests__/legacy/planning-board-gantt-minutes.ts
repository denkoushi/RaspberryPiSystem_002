import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardResourceMinutesResponse } from '@raspi-system/shared-types';

export const isUnitPiece = (item: GrindingPlanningBoardBar): item is GrindingPlanningBoardItem & { kind: 'piece'; unitRequiredMinutes: number } => item.kind === 'piece' && typeof item.unitRequiredMinutes === 'number';
export const ganttRequiredMinutes = (item: GrindingPlanningBoardBar) => item.kind === 'test' ? item.minutes : isUnitPiece(item) ? item.unitRequiredMinutes! : item.requiredMinutes;

export function unitSetupMinutesByResource(data?: GrindingPlanningBoardResourceMinutesResponse) {
  const own = new Set(data?.ownSourceResourceCds);
  const result = new Map<string, Map<string, number>>();
  for (const value of data?.values ?? []) {
    if (!own.has(value.resourceCd)) continue;
    let parts = result.get(value.resourceCd);
    if (!parts) result.set(value.resourceCd, parts = new Map());
    parts.set(value.fhincd, value.setupMinutes);
  }
  return result;
}

/** Match lane setup accounting in both layouts and machine balancing. */
export function planningBoardUnitSetupMinutes(item: GrindingPlanningBoardBar, previousPart: string | undefined,
  previousPieceId: string | undefined, setupByPart?: ReadonlyMap<string, number>) {
  if (!isUnitPiece(item)) return 0;
  if (previousPart === item.fhincd && !(item.opRange && item.pieceId && previousPieceId === item.pieceId)) return 0;
  return item.opRange ? item.setupMinutes ?? 0 : setupByPart?.get(item.fhincd) ?? 0;
}

export function requiredMinutesUnknown(item: GrindingPlanningBoardBar): boolean {
  if (item.kind === 'test' || isUnitPiece(item)) return false;
  return !item.requiredMinutesKnown || (item.kind === 'piece' ? item.requiredMinutes == null : !item.requiredMinutes);
}
