import { grindingPlanningBoardLaneKey } from '@raspi-system/shared-types';

import type { PlacementOperation } from './planningBoardPlacements';
import type { PlanningBoardWrite } from './usePlanningBoardWriteQueue';
import type { AlternateRows, GrindingPlanningBoardItem, GrindingPlanningBoardLaneRevisions, GrindingPlanningBoardResponse } from '@raspi-system/shared-types';

export const PLANNING_BOARD_REFRESH_TIMEOUT_MS = 30_000;

export type RefreshedPlanningBoard = Pick<GrindingPlanningBoardResponse, 'items' | 'sourceRevision'> & { alternatePartKeys?: string[]; alternateRows?: AlternateRows } &
  Partial<Pick<GrindingPlanningBoardResponse, 'laneRevisions' | 'testBars' | 'nextTestBarSequence' |
    'registeredFseibans' | 'uncheckedFseibans' | 'excelNonMachineFseibans' | 'category' | 'resourceCategories' | 'processStates'>>;

export function readRefreshedBoard(result: unknown, requiredLanes: ReadonlySet<string>) {
  if (!result || typeof result !== 'object' || !('isError' in result) || result.isError !== false) {
    throw new Error('Planning board refresh failed');
  }
  const board = ('data' in result ? result.data : undefined) as Partial<RefreshedPlanningBoard> | undefined;
  if (typeof board?.sourceRevision !== 'string' || !board.sourceRevision || !Array.isArray(board.items) ||
    [...requiredLanes].some((lane) => !board.laneRevisions?.[lane]) ||
    [...board.items, ...board.testBars ?? []].some((item) => !item.itemRevision || !Number.isSafeInteger(item.version))) {
    throw new Error('Planning board refresh is missing revisions');
  }
  return board as RefreshedPlanningBoard;
}

export async function waitForPlanningBoardRead(read: () => Promise<unknown>, signal: AbortSignal) {
  signal.throwIfAborted();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(new Error('Planning board refresh interrupted'));
    signal.addEventListener('abort', abort, { once: true });
    timeout = setTimeout(() => reject(new Error('Planning board refresh timed out')), PLANNING_BOARD_REFRESH_TIMEOUT_MS);
  });
  try {
    return await Promise.race([interrupted, Promise.resolve().then(() => { signal.throwIfAborted(); return read(); })]);
  } finally {
    clearTimeout(timeout);
    if (abort) signal.removeEventListener('abort', abort);
  }
}

export const laneKey = grindingPlanningBoardLaneKey;

export function viewedLaneGuard(baseline: GrindingPlanningBoardLaneRevisions | undefined, sent: Map<string, string>) {
  return baseline && ((resources: readonly (string | null)[]) => Object.fromEntries(resources.flatMap(cd => {
    const key = laneKey(cd), revision = baseline[key];
    if (!revision) return [];
    sent.set(key, revision);
    return [[key, revision]];
  })));
}

export function requireViewedLanes(required: Set<string>, keys: Iterable<string>, viewed: GrindingPlanningBoardLaneRevisions | undefined) {
  for (const key of keys) if (viewed?.[key]) required.add(key);
}

type LaneWrite = Pick<PlanningBoardWrite, 'itemWrite' | 'laneBaseline' | 'laneResources'>;
export const guardsLane = (write: LaneWrite, key: string) =>
  !write.itemWrite && Boolean(write.laneBaseline?.[key] && write.laneResources?.some((cd) => laneKey(cd) === key));

export const sharesLane = (a: PlanningBoardWrite, b: PlanningBoardWrite) =>
  a.laneResources?.some((resource) => b.laneResources?.some((other) => laneKey(resource) === laneKey(other))) ?? false;

/** A placement names its own bars and is not checked against the whole lane, so after a completion only bars it changed without a known revision need the read. */
export function placesUnreadBars({ payload }: PlacementOperation, affected: ReadonlySet<string>, answered: readonly GrindingPlanningBoardItem[] = []) {
  const revisions = new Map(answered.map((piece) => [piece.itemId, piece.itemRevision]));
  return payload.placements.some((group) => group.items.some((bar) => affected.has(bar.itemId) && revisions.get(bar.itemId) !== bar.itemRevision));
}

/** A machine lane holds thousands of bars, so look the IDs up in a set. */
export function sharesId(a: readonly string[], b: readonly string[]) {
  const ids = new Set(b);
  return a.some((id) => ids.has(id));
}

export function overlap(a: PlanningBoardWrite, b: PlanningBoardWrite, scopedOrder = false) {
  return Boolean(a.order && b.order && (!scopedOrder || !a.laneResources?.length || !b.laneResources?.length || sharesLane(a, b))) ||
    sharesId(a.itemIds, b.itemIds) ||
    Boolean((a.wholeSeiban || b.wholeSeiban) && a.seibans.some((id) => b.seibans.includes(id)));
}

type BoardView = Pick<GrindingPlanningBoardResponse, 'items' | 'sourceRevision' | 'laneRevisions'> & { snapshotId?: string };
export function sameBoardView(a: BoardView, b: BoardView) {
  return a.items === b.items && a.sourceRevision === b.sourceRevision && a.laneRevisions === b.laneRevisions && a.snapshotId === b.snapshotId;
}
