import { grindingPlanningBoardLaneKey as laneKey } from '@raspi-system/shared-types';

import { planningBoardItemResource } from '../planningBoardItemResource';
import { sortGrindingPlanningBoardItems } from '../sortGrindingPlanningBoardItems';

import { scopeKey } from './planningBoardProjection';
import { readRecoveryBoard } from './planningBoardResolution';

import type { OutboxData } from './planningBoardOutbox';
import type { GrindingPlanningBoardResponse as Board, PlanningBoardOperation as Operation } from '@raspi-system/shared-types';

// A placement names only its destination. A source-only order must also wait.
export function waitsForDeparture(data: OutboxData, placement: Operation, next: Operation) {
  const lanes = next.expected.laneRevisions;
  if (!lanes || placement.operationType !== 'placements' || placement.siteKey !== next.siteKey || placement.plant !== next.plant) return false;
  const moved = new Set(placement.expected.items.map(i => i.itemId));
  return data.bases[scopeKey(placement)]?.items.some(i => moved.has(i.itemId) && lanes[laneKey(planningBoardItemResource(i))]);
}

export function markPlacedLane(data: OutboxData, key: string, resource: string | null | undefined) {
  const lane = laneKey(resource), revision = data.bases[key].laneRevisions?.[lane];
  if (revision) ((data.placedLanes ??= {})[key] ??= {})[lane] = revision;
}

// Compare the acknowledged rows, including completed bars that still contribute to the lane revision.
function laneRows(board: Board, lane: string) {
  const rows = board.items.filter(i => !i.standardHoursMissing && laneKey(planningBoardItemResource(i)) === lane);
  const tests = board.testBars?.filter(t => !t.deletedAt && laneKey(t.resourceCd) === lane).sort((a, b) => a.sequence - b.sequence);
  return [...sortGrindingPlanningBoardItems(rows, board.registeredFseibans, 'resource', 'alternate', board), ...tests ?? []];
}

function matches(base: Board, board: Board, lane: string) {
  const before = laneRows(base, lane), after = laneRows(board, lane);
  return before.length === after.length && before.every((row, index) => {
    const other = after[index]!;
    return row.itemId === other.itemId && row.itemRevision === other.itemRevision && row.version === other.version &&
      row.alternateRank === other.alternateRank && row.isCompleted === other.isCompleted &&
      (row.kind !== 'test' && !!row.entered) === (other.kind !== 'test' && !!other.entered);
  });
}

export function placedGuards(data: OutboxData, op: Operation, key: string) {
  const marked = data.placedLanes?.[key];
  if (!marked || op.state !== 'pending' || op.firstSentAt != null || !('laneRevisions' in op.payload)) return [];
  return Object.keys(op.payload.laneRevisions ?? {}).filter(lane =>
    marked[lane] && marked[lane] === op.expected.laneRevisions?.[lane] && marked[lane] === data.bases[key].laneRevisions?.[lane]);
}

export async function checkPlacedLanes(data: OutboxData, op: Operation, key: string, lanes: string[]) {
  const base = data.bases[key];
  const board = await readRecoveryBoard(op, base, data.baseQueries?.[key]);
  if (lanes.some(lane => !board.laneRevisions?.[lane])) throw new Error('Missing lane revision');
  const conflict = lanes.some(lane => !matches(base, board, lane));
  return (d: OutboxData) => {
    if (conflict) {
      const current = d.operations.find(o => o.operationId === op.operationId)!;
      current.state = 'conflict';
      current.error = 'STALE_PLANNING_BOARD_LANE';
      current.conflict = { kind: 'version_conflict', origin: 'unknown' };
      return;
    }
    const revisions = { ...base.laneRevisions };
    for (const lane of lanes) {
      const revision = board.laneRevisions![lane];
      for (const next of d.operations) {
        if (next.state !== 'pending' || next.firstSentAt != null || scopeKey(next) !== key ||
            next.expected.laneRevisions?.[lane] !== revisions[lane] || !('laneRevisions' in next.payload) ||
            next.payload.laneRevisions?.[lane] !== revisions[lane]) continue;
        next.expected.laneRevisions[lane] = next.payload.laneRevisions[lane] = revision;
      }
      revisions[lane] = revision;
      delete d.placedLanes![key][lane];
    }
    if (!Object.keys(d.placedLanes![key]).length) delete d.placedLanes![key];
    d.bases[key] = { ...d.bases[key], laneRevisions: revisions };
  };
}
