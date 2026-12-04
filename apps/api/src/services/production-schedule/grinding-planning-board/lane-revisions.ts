import { createHash } from 'node:crypto';

import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardLaneRevisions, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

import { ApiError } from '../../../lib/errors.js';
import type { CurrentProjection } from './shared.js';
import { stateOrder } from './state.js';

export const planningBarResource = (item: GrindingPlanningBoardBar) =>
  item.kind === 'test' ? item.resourceCd : item.effectiveResourceCd ?? item.originalResourceCd;

const laneKey = (resource: string | null) => resource ?? '未設定';
const hashLane = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const emptyPlanningLaneRevision = hashLane([]);

export function planningLaneRevisions(items: Iterable<GrindingPlanningBoardItem>, tests: readonly GrindingPlanningBoardTestBar[],
  order: readonly string[], resources?: readonly (string | null)[]): GrindingPlanningBoardLaneRevisions {
  const lanes = new Map(resources?.map((resource) => [laneKey(resource), [] as GrindingPlanningBoardBar[]]));
  const add = (item: GrindingPlanningBoardBar) => {
    const key = laneKey(planningBarResource(item));
    const lane = lanes.get(key);
    if (lane) lane.push(item);
    else if (!resources) lanes.set(key, [item]);
  };
  for (const item of items) if (!item.standardHoursMissing) add(item);
  for (const test of tests) if (!test.deletedAt) add(test);
  const positions = new Map(order.map((fseiban, index) => [fseiban, index]));
  const position = (item: GrindingPlanningBoardBar) => item.kind === 'test' ? Infinity : positions.get(item.fseiban) ?? Infinity;
  return Object.fromEntries([...lanes].map(([key, lane]) => [
    key, hashLane(lane.sort((a, b) => (position(a) - position(b)) || (a.itemId < b.itemId ? -1 : 1)).map((item) =>
      [item.itemId, item.itemRevision, item.alternateRank, item.kind !== 'test' && item.entered === true, item.isCompleted])
    )
  ]));
}

export function assertLaneRevisions(expected: GrindingPlanningBoardLaneRevisions | undefined, current: CurrentProjection,
  tests: readonly GrindingPlanningBoardTestBar[], resources: readonly (string | null)[]) {
  if (!expected) return;
  const revisions = planningLaneRevisions(current.byItemId.values(), tests, stateOrder(current.state), resources);
  if (Object.entries(revisions).some(([key, revision]) => !Object.hasOwn(expected, key) || expected[key] !== revision)) {
    throw new ApiError(409, '資源CD内の順番が更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_LANE');
  }
}

/** Every resource gets a revision, so an empty lane is still checked. */
export function boardLaneRevisions(resources: readonly string[], items: Iterable<GrindingPlanningBoardItem>,
  tests: readonly GrindingPlanningBoardTestBar[], order: readonly string[]): GrindingPlanningBoardLaneRevisions {
  return { ...Object.fromEntries(resources.map((resource) => [resource, emptyPlanningLaneRevision])), ...planningLaneRevisions(items, tests, order) };
}

/** Split rows appear in a lane as their pieces, never as the parent row. */
export function withSplitLaneItems(items: readonly GrindingPlanningBoardItem[], splitRows: readonly { id: string }[],
  pieces: readonly GrindingPlanningBoardItem[]): GrindingPlanningBoardItem[] {
  const splitIds = new Set(splitRows.map((row) => row.id));
  return [...items.filter((item) => !splitIds.has(item.sourceRowId)), ...pieces];
}
