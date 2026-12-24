import { withBoardActor } from '../grinding-planning-board/target-changes.js';
import { PLANNING_BOARD_OPERATION_HEADER } from '@raspi-system/shared-types';
import type { FastifyRequest } from 'fastify';

import { ApiError } from '../../../lib/errors.js';
import { planningBarResource, savedPlanningLaneRevisions } from '../grinding-planning-board/lane-revisions.js';
import { readState } from '../grinding-planning-board/state.js';
import { readPlanningLanes, readPlanningTestBars } from '../grinding-planning-board/test-bars.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { BoardRevisionError } from '../grinding-planning-board/board-revision-error.js';
import { boardTransaction, type BoardOperation } from '../grinding-planning-board/board-transaction.js';
import { boardOperation, classifyBoardError, replayOrWrite } from '../grinding-planning-board/operation-ledger.js';

import type { Prisma } from '@prisma/client';
import type { GrindingPlanningBoardCategory, SessakuPiecesMutationResponse } from '@raspi-system/shared-types';

export async function withPieceLedger(request: FastifyRequest, site: () => string, device: string | undefined,
  write: (op?: BoardOperation) => Promise<unknown>) {
  const header = request.headers[PLANNING_BOARD_OPERATION_HEADER];
  const routePath = request.routeOptions.url!;
  const suffix = routePath.split('/pieces/')[1];
  const action = suffix.startsWith(':') ? (suffix.includes('/ops/') ? 'op-completion' : 'completion') : suffix.replace('/', '-');
  const apply = (op?: BoardOperation) => withBoardActor(request, device, 'piece/' + action, () => write(op));
  if (header === undefined) return apply();
  const op = boardOperation(header, site(), device, { operationType: 'piece/' + action, method: request.method,
    routePath, body: { params: request.params, body: request.body } });
  try { return await replayOrWrite(op, apply); }
  catch (error) { return classifyBoardError(error, op); }
}

type Rows = SessakuPiecesMutationResponse['pieces'];

type Projection = { parents: Rows; pieces: Rows };

export async function capturePieceRevisions(tx: Prisma.TransactionClient, current: Projection, params: {
  siteKey: string; parentItemId: string; laneCategory?: GrindingPlanningBoardCategory; dueSource?: 'excel' | 'scaw';
}, op?: BoardOperation) {
  const { siteKey, parentItemId, laneCategory, dueSource } = params;
  const related = (projection: Projection) => [...projection.parents.filter(row => row.itemId === parentItemId),
    ...projection.pieces.filter(row => row.parentItemId === parentItemId)];
  const rows = related(current);
  const previousItemRevisions = Object.fromEntries(rows.map(row => [row.itemId, row.itemRevision]));
  if (!op) return { previousItemRevisions };
  for (const row of rows) op.expected['item:' + row.itemId] = row.itemRevision;
  const state = await readState(tx, siteKey);
  const policy = await getResourceCategoryPolicy({ siteKey }, tx);
  // Replacements inherit placement or fall back to the original resource.
  const resources = new Set(rows.flatMap(row => [planningBarResource(row), row.originalResourceCd]));
  const read = async () => {
    const cds = [...resources].filter((cd): cd is string => cd != null);
    const lane = await readPlanningLanes(tx, siteKey, state, policy, dueSource, cds, [],
      { placementOnly: true, category: laneCategory, lockRows: false });
    const { testBars } = await readPlanningTestBars(tx, siteKey, cds);
    return savedPlanningLaneRevisions(lane, lane.byItemId.values(), testBars, [...resources], laneCategory);
  };
  const previousLaneRevisions = await read();
  for (const [key, revision] of Object.entries(previousLaneRevisions)) op.expected['lane:' + key] = revision;
  return { previousItemRevisions, previousLaneRevisions, afterLanes: (after: Projection) => {
    for (const row of related(after)) resources.add(planningBarResource(row));
    return read();
  } };
}

export function assertRevision(item: { itemId: string; itemRevision: string } | undefined, expected: string | undefined, missingItemId?: string) {
  if (!item && missingItemId) stalePiece('item:' + missingItemId, 'deleted');
  if (!item) throw new ApiError(409, '片が更新されています。再読み込みしてください', undefined, 'STALE_SESSAKU_PIECES');
  if (item.itemRevision !== expected) stalePiece('item:' + item.itemId, item.itemRevision);
}

export function stalePiece(target: string, current: string | number): never {
  throw new BoardRevisionError('片が更新されています。再読み込みしてください', 'STALE_SESSAKU_PIECES', target, String(current));
}

export function pieceTransaction(op: BoardOperation, version: number) {
  return (write: (tx: Prisma.TransactionClient) => Promise<SessakuPiecesMutationResponse>) =>
    boardTransaction(op, async tx => {
      const result = await write(tx);
      const key = 'piece-set:' + result.parentItemId;
      op.expected[key] = String(version);
      op.resultRevisions = { ...op.resultRevisions, [key]: String(result.pieceSetVersion) };
      const remaining = new Set(result.pieces.map(item => 'item:' + item.itemId));
      for (const target of Object.keys(op.expected)) {
        if (target.startsWith('item:') && !remaining.has(target)) op.resultRevisions[target] = 'deleted';
      }
      if (result.parentItem) op.resultRevisions['item:' + result.parentItem.itemId] = result.parentItem.itemRevision;
      for (const item of result.pieces) {
        const target = 'item:' + item.itemId;
        op.expected[target] ??= '';
        op.resultRevisions[target] = item.itemRevision;
      }
      return result;
    });
}
