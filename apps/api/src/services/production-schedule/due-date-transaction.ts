import type { Prisma } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { retryOnSerializationFailure } from '../../lib/serialization-failure.js';

const DUE_DATE_TRANSACTION_OPTIONS = { isolationLevel: 'Serializable', maxWait: 5_000, timeout: 15_000 } as const;

export async function acquireProductionScheduleSeibanDueDateLock(
  tx: Prisma.TransactionClient, fseiban: string
): Promise<void> {
  const key = JSON.stringify(['production-schedule-seiban-due-date', fseiban.trim()]);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

export async function runDueDateTransaction<T>(
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  options: { isolationLevel?: 'Serializable' | 'ReadCommitted' } = {}
): Promise<T> {
  const transactionOptions = {
    ...DUE_DATE_TRANSACTION_OPTIONS,
    isolationLevel: options.isolationLevel ?? DUE_DATE_TRANSACTION_OPTIONS.isolationLevel
  };
  return retryOnSerializationFailure(
    () => prisma.$transaction(work, transactionOptions),
    () => { throw new ApiError(409, '他の端末で同時に更新されました。もう一度お試しください'); }
  );
}
