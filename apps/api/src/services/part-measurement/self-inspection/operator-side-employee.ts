import type { Prisma } from '@prisma/client';

import { ApiError } from '../../../lib/errors.js';

export async function assertInspectorIsNotOperator(
  tx: Prisma.TransactionClient,
  entry: { sessionId: string; entryIndex: number; createdByEmployeeId: string | null },
  employeeId: string
): Promise<void> {
  if (
    entry.createdByEmployeeId === employeeId ||
    await tx.selfInspectionMeasurementOperation.findFirst({
      where: {
        sessionId: entry.sessionId,
        entryIndex: entry.entryIndex,
        mode: 'OPERATOR',
        authentication: { employeeId }
      },
      select: { id: true }
    })
  ) {
    throw new ApiError(409, '検査員はオペレータ本人とは別の社員を登録してください');
  }
}
