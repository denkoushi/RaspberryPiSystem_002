import { logger } from './logger.js';

export function resolveLoanReadAt(readAt?: Date, receivedAt = new Date()): { eventAt: Date; receivedAt: Date } {
  if (!readAt) return { eventAt: receivedAt, receivedAt };
  const delta = readAt.getTime() - receivedAt.getTime();
  if (!Number.isFinite(delta) || delta >= 5 * 60_000 || delta < -7 * 24 * 60 * 60_000) {
    logger.warn({ readAt, receivedAt }, 'Loan readAt outside allowed range; using server time');
    return { eventAt: receivedAt, receivedAt };
  }
  return { eventAt: readAt, receivedAt };
}
