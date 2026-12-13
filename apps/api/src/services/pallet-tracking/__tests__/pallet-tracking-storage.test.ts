import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../lib/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { getFileStorageRoot } from '../../file-storage/file-storage-config.js';
import { defaultBackupConfig } from '../../backup/backup-config.js';
import { getRecommendedBackupTargetCatalog } from '../../backup/backup-recommended-targets.catalog.js';
import { ImageBackupTarget } from '../../backup/targets/image-backup.target.js';
import { palletFrameKey, PALLET_FRAME_KEY_PREFIX } from '../pallet-tracking-storage.js';

const inside = (child: string, parent: string) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

describe('pallet tracking frame storage', () => {
  it('uses a key outside photos/ and thumbnails/', () => {
    expect(palletFrameKey(new Date('2026-12-14T01:02:03Z'), 'abc')).toBe('pallet-tracking/2026/12/14/abc.jpg');
    expect(PALLET_FRAME_KEY_PREFIX.startsWith('photos')).toBe(false);
  });

  it('is not covered by any backup target path', () => {
    const framePath = path.join(getFileStorageRoot(), palletFrameKey(new Date(), 'abc'));
    const image = new ImageBackupTarget().info.metadata as { photosDir: string; thumbnailsDir: string };
    const sources = [
      image.photosDir, image.thumbnailsDir,
      ...defaultBackupConfig.targets.map((t) => t.source),
      ...getRecommendedBackupTargetCatalog().map((t) => t.source),
    ].filter((p): p is string => typeof p === 'string' && path.isAbsolute(p));
    for (const source of sources) expect(inside(framePath, source)).toBe(false);
    // 画像バックアップの 'photo-storage' は、パスではなく photos/ と thumbnails/ を丸ごと対象にする
    expect(defaultBackupConfig.targets.some((t) => t.kind === 'image')).toBe(true);
  });
});
