import type { GrindingPlanningBoardProcess } from '@raspi-system/shared-types';
import type { Prisma } from '@prisma/client';

import { ApiError } from '../../../lib/errors.js';
import type { PlanningState } from './shared.js';
import { BoardRevisionError } from './board-revision-error.js';
import { setRevision } from './board-transaction.js';
import { assertBoardRevision, readStateUncheckedFseibans, stateOrder, stateAlternatePartKeys } from './state.js';

export async function assertSeibanWriteRevision(client: Prisma.TransactionClient, current: PlanningState,
  params: { process: GrindingPlanningBoardProcess; sourceRevision: string; expectedSeibanOrder?: string[]; expectedUncheckedFseibans?: string[];
    alternateChange?: unknown; alternateOrder?: unknown; alternateMove?: unknown; expectedAlternatePartKeys?: string[] }) {
  if (!params.expectedSeibanOrder) assertBoardRevision(params.sourceRevision, current);
  else {
    const expectsAlternate = Boolean(params.alternateChange || params.alternateOrder || params.alternateMove);
    if (!params.expectedUncheckedFseibans || (expectsAlternate && !params.expectedAlternatePartKeys)) {
      throw new ApiError(400, '製番チェックの期待値が必要です');
    }
    const order = JSON.stringify(stateOrder(current));
    if (order !== JSON.stringify(params.expectedSeibanOrder)) {
      throw new BoardRevisionError('製番順が更新されています', 'STALE_PLANNING_BOARD', `seiban:${params.process}:order`, order);
    }
    if (expectsAlternate && params.expectedAlternatePartKeys) {
      const alternate = JSON.stringify(stateAlternatePartKeys(current));
      if (alternate !== JSON.stringify(params.expectedAlternatePartKeys)) {
        throw new BoardRevisionError('交互チェックが更新されています', 'STALE_PLANNING_BOARD', `seiban:${params.process}:alternate`, alternate);
      }
    }
  }
  if (!params.expectedUncheckedFseibans) return;
  const viewed = new Set(params.expectedUncheckedFseibans);
  const actual = await readStateUncheckedFseibans(current, client);
  if (viewed.size !== actual.length || actual.some((fseiban) => !viewed.has(fseiban))) {
    throw new BoardRevisionError('製番チェックが更新されています。再読み込みしてください', 'STALE_PLANNING_BOARD_ORDER', `seiban:${params.process}:checks`, setRevision(actual));
  }
}
