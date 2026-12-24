import { TRANSACTION_TIMEOUT_MS, TRANSACTION_MAX_WAIT_MS } from '../grinding-planning-board-load-without-jit.js';
import { Prisma } from '@prisma/client';
import { prisma } from '../../../lib/prisma.js';

/** Reads everything in one snapshot, so a commit in between cannot mix two points in time. */
export function readAsOf<T>(read: (client: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async client => {
    await client.$executeRaw`SET TRANSACTION READ ONLY`;
    return read(client);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: TRANSACTION_TIMEOUT_MS, maxWait: TRANSACTION_MAX_WAIT_MS });
}
