import { createHash } from 'node:crypto';

import type { GrindingPlanningBoardBar, GrindingPlanningBoardCategory, GrindingPlanningBoardItem, GrindingPlanningBoardLaneRevisions, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';
import { grindingPlanningBoardLaneKey as laneKey } from '@raspi-system/shared-types';

import { BoardRevisionError } from './board-revision-error.js';
import type { CurrentProjection } from './shared.js';
import { sortGrindingPlanningBoardProjectionItems } from '../grinding-planning-board-projection.js';
import { isCategoryResource } from './shared.js';
import { checkedSeibanOrder } from './state.js';

export function resourceProcess(resourceCd: string | null, policy: CurrentProjection['policy']) {
  if (isCategoryResource(resourceCd, 'grinding', policy)) return 'grinding';
  if (isCategoryResource(resourceCd, 'cutting', policy)) return 'cutting';
  return undefined;
}

export function resourceSeibanOrder(state: CurrentProjection['state'], policy: CurrentProjection['policy'],
  category: GrindingPlanningBoardCategory = 'all') {
  const fallback = category === 'all' ? state : state.processStates[category];
  return (resourceCd: string | null): readonly string[] => {
    const process = resourceProcess(resourceCd, policy);
    return (process ? state.processStates[process] : fallback).seibanOrder;
  };
}

export function activePlanningItem(state: CurrentProjection['state'], policy: CurrentProjection['policy']) {
  const active = {
    grinding: new Set(checkedSeibanOrder(state.processStates.grinding)),
    cutting: new Set(checkedSeibanOrder(state.processStates.cutting)),
    all: new Set(checkedSeibanOrder(state))
  };
  return (item: GrindingPlanningBoardItem) =>
    active[resourceProcess(planningBarResource(item), policy) ?? 'all'].has(item.fseiban);
}

export const planningBarResource = (item: GrindingPlanningBoardBar) =>
  item.kind === 'test' ? item.resourceCd : item.effectiveResourceCd ?? item.originalResourceCd;

const hashLane = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const emptyPlanningLaneRevision = hashLane([]);

export function planningLaneRevisions(items: Iterable<GrindingPlanningBoardItem>, tests: readonly GrindingPlanningBoardTestBar[],
  orderForResource: ReturnType<typeof resourceSeibanOrder>, resources?: readonly (string | null)[]): GrindingPlanningBoardLaneRevisions {
  const lanes = new Map(resources?.map((resource) => [laneKey(resource), [] as GrindingPlanningBoardBar[]]));
  const add = (item: GrindingPlanningBoardBar) => {
    const key = laneKey(planningBarResource(item));
    const lane = lanes.get(key);
    if (lane) lane.push(item);
    else if (!resources) lanes.set(key, [item]);
  };
  for (const item of items) if (!item.standardHoursMissing) add(item);
  for (const test of tests) if (!test.deletedAt) add(test);
  return Object.fromEntries([...lanes].map(([key, lane]) => {
    const order = lane.length ? orderForResource(planningBarResource(lane[0]!)) : [];
    const items = sortGrindingPlanningBoardProjectionItems(lane.filter((bar) => bar.kind !== 'test'), order, 'resource', 'alternate');
    const tests = lane.filter((bar) => bar.kind === 'test').sort((a, b) => a.sequence - b.sequence);
    return [key, hashLane([...items, ...tests].map((item) =>
      [item.itemId, item.alternateRank, item.kind !== 'test' && item.entered === true, item.isCompleted]))];
  }));
}

export function laneRevisionVisibility(current: CurrentProjection, category: GrindingPlanningBoardCategory) {
  const visible = category === 'all' ? activePlanningItem(current.state, current.policy)
    : (item: GrindingPlanningBoardItem) => isCategoryResource(item.originalResourceCd, category, current.policy);
  return (bar: GrindingPlanningBoardBar) => bar.kind === 'test'
    ? !bar.deletedAt && (category === 'all' || isCategoryResource(bar.resourceCd, category, current.policy))
    : !bar.standardHoursMissing && visible(bar);
}

export function savedPlanningLaneRevisions(current: CurrentProjection, items: Iterable<GrindingPlanningBoardItem>,
  tests: readonly GrindingPlanningBoardTestBar[], resources: readonly (string | null)[], category: GrindingPlanningBoardCategory = 'all') {
  const visible = laneRevisionVisibility(current, category);
  return planningLaneRevisions([...items].filter(visible), tests.filter(visible), resourceSeibanOrder(current.state, current.policy, category), resources);
}

export function assertLaneRevisions(expected: GrindingPlanningBoardLaneRevisions | undefined, current: CurrentProjection,
  tests: readonly GrindingPlanningBoardTestBar[], resources: readonly (string | null)[], category?: GrindingPlanningBoardCategory) {
  if (!expected) return;
  const revisions = savedPlanningLaneRevisions(current, current.byItemId.values(), tests, resources, category);
  const mismatch = Object.entries(revisions).find(([key, revision]) => !Object.hasOwn(expected, key) || expected[key] !== revision);
  if (mismatch) {
    throw new BoardRevisionError('資源CD内の順番が更新されています。再読み込みしてください', 'STALE_PLANNING_BOARD_LANE', 'lane:' + mismatch[0], mismatch[1]);
  }
}

/** Every resource gets a revision, so an empty lane is still checked. */
export function boardLaneRevisions(resources: readonly string[], items: Iterable<GrindingPlanningBoardItem>,
  tests: readonly GrindingPlanningBoardTestBar[], orderForResource: ReturnType<typeof resourceSeibanOrder>): GrindingPlanningBoardLaneRevisions {
  return { ...Object.fromEntries(resources.map((resource) => [laneKey(resource), emptyPlanningLaneRevision])), ...planningLaneRevisions(items, tests, orderForResource) };
}
