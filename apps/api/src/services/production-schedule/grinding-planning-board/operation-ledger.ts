import type { Prisma } from '@prisma/client';
import {
  classifyPlanningBoardConflict, PLANNING_BOARD_OPERATION_ID,
  PLANNING_BOARD_OPERATION_LEDGER_RETENTION_DAYS, PLANNING_BOARD_OPERATION_LEDGER_RETENTION_MS,
  type GrindingPlanningBoardPlacementsRequest, type PlanningBoardConflictDetails
} from '@raspi-system/shared-types';

import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { sha256Hex } from '../../../lib/sha256.js';
import { BoardRevisionError } from './board-revision-error.js';
import { boardTransaction, replayOperation, revisionMap, type BoardOperation, type BoardRevisionInput, type OperationRequest } from './board-transaction.js';

export function operationHash(request: OperationRequest) {
  return sha256Hex(JSON.stringify(request, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value));
}

export function boardOperation(header: unknown, siteKey: string, clientDeviceId: string | undefined, request: OperationRequest, validatedBody: unknown = request.body): BoardOperation {
  if (typeof header !== 'string' || !PLANNING_BOARD_OPERATION_ID.test(header)) {
    throw new ApiError(400, '操作IDが不正です', undefined, 'INVALID_OPERATION_ID');
  }
  if (!clientDeviceId) throw new ApiError(403, '端末を確認できません');
  const body = validatedBody as BoardRevisionInput & { targetItemId?: string; targetItemRevision?: string };
  const expected = revisionMap(body, true);
  if (request.operationType === 'placements') {
    const { placements } = validatedBody as GrindingPlanningBoardPlacementsRequest;
    Object.assign(expected, revisionMap({ items: placements.flatMap(p => p.items) }, true));
  }
  // Rank/pin writes can legitimately ignore a stale board version. Only the
  // mixed-lane writer increments it, and supplies its locked pre-write value.
  if (!request.operationType.startsWith('seiban-')) delete expected.board;
  if (body.targetItemId && body.targetItemRevision) expected['item:' + body.targetItemId] = body.targetItemRevision;
  return { expected, process: body.process, siteKey, clientDeviceId, operationId: header, operationType: request.operationType,
    routePath: request.routePath, requestHash: operationHash(request), replayed: false, responseStatus: 200 };
}

export async function replayOrWrite<T>(op: BoardOperation, write: (op: BoardOperation) => Promise<T>) {
  const saved = await replayOperation(op);
  if (saved !== undefined) return saved;
  try {
    return await write(op);
  } catch (error) {
    // Discovery may fail before the writer takes the operation lock. Wait for
    // the winner and replay under that lock, or preserve the original error.
    return boardTransaction(op, async () => { throw error; });
  }
}

export async function classifyBoardError(error: unknown, op: BoardOperation): Promise<never> {
  if (!(error instanceof ApiError) || (error.statusCode !== 409 && error.statusCode !== 400)) throw error;
  const conflict: PlanningBoardConflictDetails = { kind: classifyPlanningBoardConflict(error.code), origin: 'unknown' };
  if (conflict.kind === 'version_conflict' && error instanceof BoardRevisionError && !error.target.startsWith('lane:')) {
    const latest = await prisma.productionScheduleGrindingPlanningBoardOperationLedger.findFirst({
      where: { siteKey: op.siteKey, targetKeys: { has: error.target } },
      orderBy: { createdAt: 'desc' },
      select: { clientDeviceId: true, createdAt: true, operationType: true, resultRevisions: true }
    });
    if (latest && latest.clientDeviceId !== op.clientDeviceId &&
        (latest.resultRevisions as Prisma.JsonObject)[error.target] === error.revision) {
      conflict.origin = 'other_terminal';
      conflict.lastUpdatedAt = latest.createdAt.toISOString();
      conflict.lastOperationType = latest.operationType;
    }
  }
  error.details = { ...(error.details ?? {}), conflict };
  throw error;
}

export { PLANNING_BOARD_OPERATION_LEDGER_RETENTION_DAYS };

export async function pruneExpiredPlanningBoardOperationLedger(now = new Date()) {
  await prisma.$executeRaw`DELETE FROM "PlanningBoardTargetChange" WHERE "operatedAt" < ${new Date(now.getTime() - 90 * 86_400_000)}`;
  const cutoff = new Date(now.getTime() - PLANNING_BOARD_OPERATION_LEDGER_RETENTION_MS);
  return prisma.productionScheduleGrindingPlanningBoardOperationLedger.deleteMany({
    where: { createdAt: { lt: cutoff } }
  });
}
