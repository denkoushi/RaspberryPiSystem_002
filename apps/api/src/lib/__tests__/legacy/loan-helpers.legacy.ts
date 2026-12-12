import { Prisma } from '@prisma/client';
import { logger } from '../../logger.js';

// Copied verbatim from origin/main apps/api/src/services/loan/loan-event.ts and loan-concurrency.ts
export function resolveLegacyLoanReadAt(readAt?: Date, receivedAt = new Date()): { eventAt: Date; receivedAt: Date } {
  if (!readAt) return { eventAt: receivedAt, receivedAt };
  const delta = readAt.getTime() - receivedAt.getTime();
  if (!Number.isFinite(delta) || delta >= 5 * 60_000 || delta < -7 * 24 * 60 * 60_000) {
    logger.warn({ readAt, receivedAt }, 'Loan readAt outside allowed range; using server time');
    return { eventAt: receivedAt, receivedAt };
  }
  return { eventAt: readAt, receivedAt };
}

export function isLegacyUniqueConstraintViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
