import type { Prisma } from '@prisma/client';

import { logger } from '../../lib/logger.js';

export const NETWORK_LOG_RETENTION_DAYS = 30;
export const GENERAL_CLIENT_LOG_RETENTION_DAYS = 365;
export const NETWORK_LOG_BATCH_SIZE = 5000;
export const NETWORK_LOG_MAX_BATCHES = 10;

async function pruneClientLogsBatched(
  prisma: typeof import('../../lib/prisma.js')['prisma'],
  where: Prisma.ClientLogWhereInput
): Promise<number> {
  let deleted = 0;
  for (let batch = 0; batch < NETWORK_LOG_MAX_BATCHES; batch += 1) {
    const rows = await prisma.clientLog.findMany({
      where, select: { id: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: NETWORK_LOG_BATCH_SIZE
    });
    if (!rows.length) break;
    // Repeat the predicate at deletion, in addition to the selected IDs.
    const result = await prisma.clientLog.deleteMany({ where: { ...where, id: { in: rows.map((row) => row.id) } } });
    deleted += result.count;
    if (rows.length < NETWORK_LOG_BATCH_SIZE) break;
    if (batch === NETWORK_LOG_MAX_BATCHES - 1) {
      logger.warn({ event: 'client_log_retention_batch_limit', deleted, maxBatches: NETWORK_LOG_MAX_BATCHES }, 'ClientLog retention hit the batch limit; rows may remain');
    }
  }
  return deleted;
}

export async function pruneClientNetworkLogs(now = new Date()): Promise<number> {
  // Keep DB initialization out of module loading (including DB-less tests).
  const { prisma } = await import('../../lib/prisma.js');
  const cutoff = new Date(now.getTime() - NETWORK_LOG_RETENTION_DAYS * 86400000);
  const where: Prisma.ClientLogWhereInput = {
    createdAt: { lt: cutoff },
    OR: ['network_health', 'kiosk_net_stats', 'sessaku-pieces'].map((category) => ({
      context: { path: ['category'], equals: category }
    }))
  };
  let deleted = await pruneClientLogsBatched(prisma, where);
  const generalCutoff = new Date(now.getTime() - GENERAL_CLIENT_LOG_RETENTION_DAYS * 86400000);
  deleted += await pruneClientLogsBatched(prisma, { createdAt: { lt: generalCutoff } });
  const auditWhere = { createdAt: { lt: cutoff } };
  for (let batch = 0; batch < NETWORK_LOG_MAX_BATCHES; batch += 1) {
    const rows = await prisma.productionScheduleSessakuPieceAuditLog.findMany({
      where: auditWhere, select: { id: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: NETWORK_LOG_BATCH_SIZE
    });
    if (!rows.length) break;
    const result = await prisma.productionScheduleSessakuPieceAuditLog.deleteMany({ where: { ...auditWhere, id: { in: rows.map((row) => row.id) } } });
    deleted += result.count;
    if (rows.length < NETWORK_LOG_BATCH_SIZE) break;
  }
  return deleted;
}
