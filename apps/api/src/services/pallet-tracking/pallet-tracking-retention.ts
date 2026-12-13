import type { Prisma } from '@prisma/client';

import { env } from '../../config/env.js';
import { DAY_MS } from '../../lib/jst-date.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { getFileStorageRuntime } from '../file-storage/file-storage-runtime.js';

import { DEFAULT_TRACKER_CONFIG } from './tracker.js';

/** 古い順に 200 件ずつ、ファイル→行の順に消す。ENOENT 以外で消せなかったコマは failedIds に積んで飛ばす。 */
export async function deletePalletFramesBatch(
  where: Prisma.PalletTrackingFrameWhereInput,
  options: { stopAfterBytes?: number } = {},
): Promise<{ deleted: number; freed: number; failedIds: string[] }> {
  const store = getFileStorageRuntime().store;
  const stop = options.stopAfterBytes ?? Infinity;
  const failedIds: string[] = [];
  let deleted = 0;
  let freed = 0;
  while (freed < stop) {
    const rows = await prisma.palletTrackingFrame.findMany({
      where: { ...where, ...(failedIds.length ? { id: { notIn: failedIds } } : {}) },
      select: { id: true, fileKey: true, byteSize: true }, orderBy: [{ capturedAt: 'asc' }, { id: 'asc' }], take: 200,
    });
    if (!rows.length) break;
    for (const row of rows) {
      if (freed >= stop) break;
      try { await store.delete(row.fileKey, { integrity: true }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          failedIds.push(row.id);
          logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError', failed: 1 }, 'Pallet tracking file deletion failed');
          continue;
        }
      }
      deleted += (await prisma.palletTrackingFrame.deleteMany({ where: { ...where, id: row.id } })).count;
      freed += row.byteSize;
    }
    if (rows.length < 200) break;
  }
  return { deleted, freed, failedIds };
}

/** 保存期間を過ぎたコマ(ファイル→行。検出は連鎖で消える)と、見えなくなった物を消す。 */
export async function prunePalletTracking(now = new Date()): Promise<{ deleted: number; failed: number; objects: number; lost: number }> {
  const cutoff = new Date(now.getTime() - env.PALLET_TRACKING_RETENTION_DAYS * DAY_MS);
  const where = { capturedAt: { lt: cutoff } };
  const { deleted, failedIds } = await deletePalletFramesBatch(where);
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
  return (await deletePalletFramesBatch({}, { stopAfterBytes: bytesToFree })).freed;
}
