import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { getFileStorageRuntime } from '../file-storage/file-storage-runtime.js';

import { DEFAULT_TRACKER_CONFIG } from './tracker.js';

/** 保存期間を過ぎたコマ(ファイル→行。検出は連鎖で消える)と、見えなくなった物を消す。 */
export async function prunePalletTracking(now = new Date()): Promise<{ deleted: number; failed: number; objects: number; lost: number }> {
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
  // reidKeepSec を過ぎても見えない物は、照合の対象外なので lost にする
  const lost = (await prisma.palletTrackingObject.updateMany({
    where: { state: 'active', lastSeenAt: { lt: new Date(now.getTime() - DEFAULT_TRACKER_CONFIG.reidKeepSec * 1000) } },
    data: { state: 'lost' },
  })).count;
  return { deleted, failed: failedIds.length, objects, lost };
}

/** 容量が上限に達したとき、古いコマから(ファイル→行の順に)少なくとも bytesToFree を消す。消した量を返す。 */
export async function pruneOldestPalletFrames(bytesToFree: number): Promise<number> {
  const store = getFileStorageRuntime().store;
  const failedIds: string[] = [];
  let freed = 0;
  while (freed < bytesToFree) {
    const rows = await prisma.palletTrackingFrame.findMany({
      where: failedIds.length ? { id: { notIn: failedIds } } : {},
      select: { id: true, fileKey: true, byteSize: true }, orderBy: [{ capturedAt: 'asc' }, { id: 'asc' }], take: 200,
    });
    if (!rows.length) break;
    for (const row of rows) {
      if (freed >= bytesToFree) break;
      try { await store.delete(row.fileKey, { integrity: true }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          failedIds.push(row.id);
          logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError', failed: 1 }, 'Pallet tracking file deletion failed');
          continue;
        }
      }
      await prisma.palletTrackingFrame.deleteMany({ where: { id: row.id } });
      freed += row.byteSize;
    }
  }
  return freed;
}
