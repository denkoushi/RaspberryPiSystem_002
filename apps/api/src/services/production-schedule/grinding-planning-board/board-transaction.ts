import { Prisma } from '@prisma/client';
import type { GrindingPlanningBoardProcess } from '@raspi-system/shared-types';

import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';

type Identity = { siteKey: string; clientDeviceId: string; operationId: string };
export type OperationRequest = { operationType: string; method: string; routePath: string; body: unknown };
export type BoardOperation = Identity & Pick<OperationRequest, 'operationType' | 'routePath'> & {
  process?: GrindingPlanningBoardProcess;
  resultRevisions?: Record<string, string>;
  expected: Record<string, string>;
  requestHash: string;
  replayed: boolean;
  responseStatus: number;
};

type Item = { itemId: string; itemRevision: string };
export type BoardRevisionInput = {
  process?: GrindingPlanningBoardProcess;
  sourceRevision?: string;
  expectedManualArrivalDate?: string | null;
  manualArrivalDate?: string | null;
  expectedFirstProcessState?: string | null;
  firstProcessState?: string | null;
  expectedSeibanOrder?: string[];
  seibanOrder?: string[];
  expectedUncheckedFseibans?: string[];
  uncheckedFseibans?: string[];
  expectedAlternatePartKeys?: string[];
  alternatePartKeys?: string[];
  laneRevisions?: Record<string, string>;
  items?: Item[];
  testBar?: Item;
  testBars?: Item[];
  itemId?: string;
  itemRevision?: string;
};

export function setRevision(values: string[]) {
  return JSON.stringify([...new Set(values)].sort());
}

export function revisionMap(result: BoardRevisionInput, expected = false, process = result.process) {
  const revisions: Record<string, string> = result.sourceRevision ? { board: result.sourceRevision } : {};
  for (const [lane, revision] of Object.entries(result.laneRevisions ?? {})) revisions['lane:' + lane] = revision;
  for (const item of [...result.items ?? [], ...result.testBars ?? []]) revisions['item:' + item.itemId] = item.itemRevision;
  if (result.testBar) revisions['item:' + result.testBar.itemId] = result.testBar.itemRevision;
  if (result.itemId && result.itemRevision) revisions['item:' + result.itemId] = result.itemRevision;
  const date = expected ? result.expectedManualArrivalDate : result.manualArrivalDate;
  const first = expected ? result.expectedFirstProcessState : result.firstProcessState;
  if (result.itemId && date !== undefined) revisions['arrival:' + result.itemId] = JSON.stringify(date);
  if (result.itemId && first !== undefined) revisions['first-process-arrival:' + result.itemId] = JSON.stringify(first);
  const order = expected ? result.expectedSeibanOrder : result.seibanOrder;
  const checks = expected ? result.expectedUncheckedFseibans : result.uncheckedFseibans;
  const alternate = expected ? result.expectedAlternatePartKeys : result.alternatePartKeys;
  if (order) revisions[`seiban:${process}:order`] = JSON.stringify(order);
  if (checks) revisions[`seiban:${process}:checks`] = setRevision(checks);
  if (alternate) revisions[`seiban:${process}:alternate`] = JSON.stringify(alternate);
  return revisions;
}

function identity({ siteKey, clientDeviceId, operationId }: BoardOperation) {
  return { siteKey, clientDeviceId, operationId };
}

export async function replayOperation(op: BoardOperation, tx: Prisma.TransactionClient = prisma) {
  const row = await tx.productionScheduleGrindingPlanningBoardOperationLedger.findUnique({
    where: { siteKey_clientDeviceId_operationId: identity(op) },
    select: { requestHash: true, responseStatus: true, responseBody: true }
  });
  if (!row) return;
  if (row.requestHash !== op.requestHash) {
    throw new ApiError(409, '操作IDは別の更新に使用済みです', { conflict: { kind: 'operation_id_reused', origin: 'unknown' } }, 'OPERATION_ID_REUSED');
  }
  op.replayed = true;
  op.responseStatus = row.responseStatus;
  return row.responseBody;
}

const options = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 30000, maxWait: 15000 };

export async function boardTransaction<T extends object | null>(
  op: BoardOperation | undefined, write: (tx: Prisma.TransactionClient) => Promise<T>, isolationLevel: Prisma.TransactionIsolationLevel = options.isolationLevel
): Promise<T> {
  if (!op) return prisma.$transaction(write, options);
  const key = identity(op);
  let inserting = false;
  try {
    return await prisma.$transaction(async tx => {
      const lock = 'planning-board-operation:' + JSON.stringify(key);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))`;
      const replay = await replayOperation(op, tx);
      if (replay !== undefined) return replay as T;
      const result = await write(tx);
      // A null probe releases board locks before the mixed-lane writer takes over.
      if (!result) return result;
      const revisions: Record<string, string> = 'countingStartedAt' in result ? {} : revisionMap(result as BoardRevisionInput, false, op.process);
      Object.assign(revisions, op.resultRevisions);
      // Responses also contain untouched neighbours and test bars from other lanes.
      const targetKeys = Object.keys(op.expected).filter(key => revisions[key] && revisions[key] !== op.expected[key]);
      inserting = true;
      await tx.productionScheduleGrindingPlanningBoardOperationLedger.create({
        data: { ...key, requestHash: op.requestHash, operationType: op.operationType, routePath: op.routePath,
          targetKeys, resultRevisions: revisions, responseStatus: op.responseStatus,
          responseBody: JSON.parse(JSON.stringify(result)) },
        select: { id: true }
      });
      return result;
    }, { ...options, isolationLevel });
  } catch (error) {
    // PostgreSQL aborts the losing transaction. Only read the winner after rollback.
    if (inserting && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const winner = await replayOperation(op);
      if (winner !== undefined) return winner as T;
    }
    throw error;
  }
}
