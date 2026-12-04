import type { Prisma } from '@prisma/client';

import { ApiError } from '../../../lib/errors.js';
import type { PlanningState } from './shared.js';
import { assertBoardRevision, readStateUncheckedFseibans } from './state.js';

export async function assertSeibanWriteRevision(client: Prisma.TransactionClient, current: PlanningState,
  params: { sourceRevision: string; expectedUncheckedFseibans?: string[] }) {
  assertBoardRevision(params.sourceRevision, current);
  if (!params.expectedUncheckedFseibans) return;
  const viewed = new Set(params.expectedUncheckedFseibans);
  const actual = await readStateUncheckedFseibans(current, client);
  if (viewed.size !== actual.length || actual.some((fseiban) => !viewed.has(fseiban))) {
    throw new ApiError(409, '製番チェックが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ORDER');
  }
}
