import { createHash } from 'node:crypto';
import sharp from 'sharp';

import { logger } from '../../lib/logger.js';
import type {
  DurableFileStorePort,
  StoredFileResult,
} from '../file-storage/durable-file-store.port.js';
import { getFileStorageRuntime } from '../file-storage/file-storage-runtime.js';
import type { WorkInstructionStagedAsset } from './domain/types.js';

export type WorkInstructionAssetBytes = ReadonlyMap<string, Buffer>;
export type SetupPhotoWidth = 320 | 1080;

function thumbnailKey(storageKey: string, width: SetupPhotoWidth) {
  const relativeKey = storageKey.slice(storageKey.indexOf('/') + 1);
  return `work-instruction-thumbnails/${relativeKey}/${width}.jpg`;
}

export interface WorkInstructionFileStorePort {
  writeStagedAssets(
    stagedAssets: ReadonlyArray<WorkInstructionStagedAsset>,
    bytesByAssetId: WorkInstructionAssetBytes
  ): Promise<ReadonlyArray<StoredFileResult>>;
  read(asset: { storageKey: string }, thumbnailWidth?: SetupPhotoWidth): Promise<Buffer>;
  delete(asset: { storageKey: string }): Promise<void>;
}

/**
 * Durable filesystem adapter for work-instruction originals. Database staging
 * is performed by the repository; this adapter only writes immutable bytes,
 * reads active bytes, and deletes files that the repository has released.
 */
export class WorkInstructionFileStoreAdapter implements WorkInstructionFileStorePort {
  private readonly thumbnails = new Map<string, Promise<Buffer>>();

  constructor(private readonly store: DurableFileStorePort = getFileStorageRuntime().store) {}

  async writeStagedAssets(
    stagedAssets: ReadonlyArray<WorkInstructionStagedAsset>,
    bytesByAssetId: WorkInstructionAssetBytes
  ): Promise<ReadonlyArray<StoredFileResult>> {
    const requests = stagedAssets.map((asset) => {
      const bytes = bytesByAssetId.get(asset.assetId);
      if (!bytes) throw new Error(`Missing bytes for staged work-instruction asset ${asset.assetId}`);
      const digest = createHash('sha256').update(bytes).digest('hex');
      if (digest !== asset.sha256 || bytes.length !== asset.sizeBytes) {
        throw new Error(`Staged work-instruction asset integrity mismatch: ${asset.assetId}`);
      }
      return {
        key: asset.storageKey,
        data: bytes,
        mode: 'create' as const,
        integrity: true,
      };
    });
    return this.store.writeBatch(requests);
  }

  async read(asset: { storageKey: string }, thumbnailWidth?: SetupPhotoWidth): Promise<Buffer> {
    if (!thumbnailWidth) return this.store.read(asset.storageKey, { verifyIntegrity: true });
    const key = thumbnailKey(asset.storageKey, thumbnailWidth);
    const pending = this.thumbnails.get(key);
    if (pending) return pending;
    const task = this.readThumbnail(key, asset, thumbnailWidth).finally(() => this.thumbnails.delete(key));
    this.thumbnails.set(key, task);
    return task;
  }

  private async readThumbnail(key: string, asset: { storageKey: string }, width: number) {
    try {
      return await this.store.read(key, { verifyIntegrity: false });
    } catch {
      const bytes = await sharp(await this.read(asset)).rotate()
        .resize({ width, withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
      try {
        await this.store.write({ key, data: bytes, mode: 'replace', integrity: false });
      } catch (err) {
        logger.warn({ err, key }, 'work_instruction_thumbnail_write_failed');
      }
      return bytes;
    }
  }

  async delete(asset: { storageKey: string }): Promise<void> {
    await this.store.delete(asset.storageKey, { integrity: true });
    for (const width of [320, 1080] as const) {
      await this.store.delete(thumbnailKey(asset.storageKey, width), { integrity: false, pruneEmptyParent: width === 1080 })
        .catch(() => { /* A leftover cache file must not fail releasing the original. */ });
    }
  }

}
