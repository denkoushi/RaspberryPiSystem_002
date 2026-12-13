import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { getFileStorageRuntime } from '../file-storage/file-storage-runtime.js';

/** 保存期間を過ぎたコマ(ファイル→行。検出は連鎖で消える)と、見えなくなった物を消す。 */
export async function prunePalletTracking(now = new Date()): Promise<{ deleted: number; failed: number; objects: number }> {
  const cutoff = new Date(now.getTime() - env.PALLET_TRACKING_RETENTION_DAYS * 86400000);
  const where = { capturedAt: { lt: cutoff } };
  const store = getFileStorageRuntime().store;
  let deleted = 0;
  const failedIds: string[] = [];
  while (true) {
    const rows = await prisma.palletTrackingFrame.findMany({
      where: { ...where, ...(failedIds.length ? { id: { notIn: failedIds } } : {}) },
      select: { id: true, fileKey: true }, orderBy: [{ capturedAt: 'asc' }, { id: 'asc' }], take: 200,
    });
    if (!rows.length) break;
    for (const row of rows) {
      try { await store.delete(row.fileKey, { integrity: true }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          failedIds.push(row.id);
          logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError', failed: 1 }, 'Pallet tracking file deletion failed');
          continue;
        }
      }
      deleted += (await prisma.palletTrackingFrame.deleteMany({ where: { ...where, id: row.id } })).count;
    }
    if (rows.length < 200) break;
  }
  const objects = (await prisma.palletTrackingObject.deleteMany({ where: { lastSeenAt: { lt: cutoff } } })).count;
  return { deleted, failed: failedIds.length, objects };
}
