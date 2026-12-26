import type { GrindingPlanningBoardCategory, GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import type { ProductionScheduleGrindingPlanningBoardOverride } from '@prisma/client';
import { projectGrindingPlanningBoard, sortGrindingPlanningBoardProjectionItems } from '../grinding-planning-board-projection.js';
import { resourceSeibanOrder } from './lane-revisions.js';
import { isCategoryResource, type CurrentProjection } from './shared.js';
import { stateOrder } from './state.js';

export function projectCurrentItems(current: CurrentProjection, overrides: ReadonlyMap<string, ProductionScheduleGrindingPlanningBoardOverride>, placementOnly = false): Map<string, GrindingPlanningBoardItem> {
  const common = {
    placementOnly, dueSource: current.dueSource, resourceMinutes: current.resourceMinutes,
    rows: current.rows,
    pieceSets: current.pieceSets,
    includePieces: true,
    details: current.details,
    ranks: current.ranks,
    overrides,
    progressRows: current.progressRows,
    seibanOrder: stateOrder(current.state),
    seibanOrderForResource: resourceSeibanOrder(current.state, current.policy),
    isResourceInCategory: (resourceCd: string, category: GrindingPlanningBoardCategory) => isCategoryResource(resourceCd, category, current.policy)
  };
  const byItemId = new Map<string, GrindingPlanningBoardItem>();
  for (const category of ['grinding', 'cutting'] as const) {
    for (const item of projectGrindingPlanningBoard({ ...common, category }).allItems) byItemId.set(item.itemId, item);
  }
  return byItemId;
}

// Both writers copy the map and replace only saved overrides. A parent or leading
// piece changes revisions throughout its source row, including later ranges.
export function projectChangedItems(current: CurrentProjection, overrides: CurrentProjection['overrides']) {
  const changed = (id: string) => current.overrides.get(id) !== overrides.get(id);
  const affected = new Set<string>();
  let changedBars = 0;
  for (const item of current.byItemId.values()) {
    if (changed(item.itemId) || (item.parentItemId && changed(item.parentItemId))) {
      affected.add(item.sourceRowId);
      changedBars++;
    }
  }
  if (!affected.size) return current.byItemId;
  if (changedBars * 2 > current.byItemId.size || affected.size * 2 > current.rows.length) return projectCurrentItems(current, overrides);
  const rows = current.rows.filter(row => affected.has(row.id));
  const updated = projectCurrentItems({ ...current, rows }, overrides);
  const grinding: GrindingPlanningBoardItem[] = [];
  const cutting: GrindingPlanningBoardItem[] = [];
  for (const before of current.byItemId.values()) {
    const item = updated.get(before.itemId) ?? before;
    // A linked piece may have its source on another row. Overrides never change its split points.
    if (item !== before && before.sourcePieceId) item.sourceItemId = before.sourceItemId;
    (isCategoryResource(item.originalResourceCd, 'grinding', current.policy) ? grinding : cutting).push(item);
  }
  const result = new Map<string, GrindingPlanningBoardItem>();
  const order = stateOrder(current.state);
  for (const group of [grinding, cutting]) {
    for (const item of sortGrindingPlanningBoardProjectionItems(group, order)) result.set(item.itemId, item);
  }
  return result;
}
