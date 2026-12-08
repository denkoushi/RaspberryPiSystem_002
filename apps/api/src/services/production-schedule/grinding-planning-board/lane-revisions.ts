import { createHash } from 'node:crypto';

import type { GrindingPlanningBoardBar, GrindingPlanningBoardCategory, GrindingPlanningBoardItem, GrindingPlanningBoardLaneRevisions, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

import { ApiError } from '../../../lib/errors.js';
import type { CurrentProjection } from './shared.js';
import { sortGrindingPlanningBoardProjectionItems } from '../grinding-planning-board-projection.js';
import { normalizePlanningBoardLaneResourceCd } from './lane-versions.js';
import { isCategoryResource } from './shared.js';
import { stateOrder } from './state.js';

export const planningBarResource = (item: GrindingPlanningBoardBar) =>
  item.kind === 'test' ? item.resourceCd : item.effectiveResourceCd ?? item.originalResourceCd;

const hashLane = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const emptyPlanningLaneRevision = hashLane([]);

export function planningLaneRevisions(items: Iterable<GrindingPlanningBoardItem>, tests: readonly GrindingPlanningBoardTestBar[],
  order: readonly string[], resources?: readonly (string | null)[]): GrindingPlanningBoardLaneRevisions {
  const lanes = new Map(resources?.map((resource) => [normalizePlanningBoardLaneResourceCd(resource), [] as GrindingPlanningBoardBar[]]));
  const add = (item: GrindingPlanningBoardBar) => {
    const key = normalizePlanningBoardLaneResourceCd(planningBarResource(item));
    const lane = lanes.get(key);
    if (lane) lane.push(item);
    else if (!resources) lanes.set(key, [item]);
  };
  for (const item of items) if (!item.standardHoursMissing) add(item);
  for (const test of tests) if (!test.deletedAt) add(test);
  return Object.fromEntries([...lanes].map(([key, lane]) => {
    const items = sortGrindingPlanningBoardProjectionItems(lane.filter((bar) => bar.kind !== 'test'), order, 'resource', 'alternate');
    const tests = lane.filter((bar) => bar.kind === 'test').sort((a, b) => a.sequence - b.sequence);
    return [key, hashLane([...items, ...tests].map((item) =>
      [item.itemId, item.alternateRank, item.kind !== 'test' && item.entered === true, item.isCompleted]))];
  }));
}

export function savedPlanningLaneRevisions(current: CurrentProjection, items: Iterable<GrindingPlanningBoardItem>,
  tests: readonly GrindingPlanningBoardTestBar[], resources: readonly (string | null)[], category: GrindingPlanningBoardCategory = 'all') {
  return planningLaneRevisions(category === 'all' ? items : [...items].filter((item) => isCategoryResource(item.originalResourceCd, category, current.policy)),
    category === 'all' ? tests : tests.filter((test) => isCategoryResource(test.resourceCd, category, current.policy)), stateOrder(current.state), resources);
}

export function assertLaneRevisions(expected: GrindingPlanningBoardLaneRevisions | undefined, current: CurrentProjection,
  tests: readonly GrindingPlanningBoardTestBar[], resources: readonly (string | null)[], category?: GrindingPlanningBoardCategory) {
  if (!expected) return;
  const revisions = savedPlanningLaneRevisions(current, current.byItemId.values(), tests, resources, category);
  if (Object.entries(revisions).some(([key, revision]) => !Object.hasOwn(expected, key) || expected[key] !== revision)) {
    throw new ApiError(409, '資源CD内の順番が更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_LANE');
  }
}

/** Every resource gets a revision, so an empty lane is still checked. */
export function boardLaneRevisions(resources: readonly string[], items: Iterable<GrindingPlanningBoardItem>,
  tests: readonly GrindingPlanningBoardTestBar[], order: readonly string[]): GrindingPlanningBoardLaneRevisions {
  return { ...Object.fromEntries(resources.map((resource) => [normalizePlanningBoardLaneResourceCd(resource), emptyPlanningLaneRevision])), ...planningLaneRevisions(items, tests, order) };
}
