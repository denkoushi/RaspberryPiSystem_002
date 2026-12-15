import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { applyAnalysis } from '../pallet-tracking-analysis.js';
import { readPalletFrame } from '../pallet-tracking-camera.service.js';
import { prunePalletTracking } from '../pallet-tracking-retention.js';
import type { PalletPerson } from '../pallet-vision.port.js';

const { store, frames, people } = vi.hoisted(() => ({
  store: { read: vi.fn(), writeBatch: vi.fn(), delete: vi.fn() },
  frames: { update: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
  people: { createMany: vi.fn() },
}));
vi.mock('../../../config/env.js', () => ({ env: { PALLET_TRACKING_RETENTION_DAYS: 7 } }));
vi.mock('../../../lib/logger.js', () => ({ logger: { warn: vi.fn() } }));
vi.mock('../../file-storage/file-storage-runtime.js', () => ({ getFileStorageRuntime: () => ({ store }) }));
vi.mock('../../../lib/prisma.js', () => {
  const tx = {
    palletTrackingFrame: frames, palletTrackingPerson: people,
    palletTrackingObject: {
      findMany: async () => [], deleteMany: async () => ({ count: 0 }), updateMany: async () => ({ count: 0 }),
    },
    $executeRaw: vi.fn(), $queryRaw: async () => [{ max: 0 }],
  };
  return { prisma: { ...tx, $transaction: (run: (client: typeof tx) => Promise<void>) => run(tx) } };
});

const frame = {
  id: 'f', fileKey: 'pallet-tracking/f.jpg', cameraId: 'c', capturedAt: new Date('2026-12-01'),
  camera: { floorCalibration: null },
};
const person: PalletPerson = {
  box: [0.25, 0.25, 0.75, 0.75], score: 0.6, keypoints: Array(17).fill([0.1, 0.2, 0.5]),
};
const result = { modelId: 'm', detections: [] };
const jpeg = () => sharp({ create: { width: 400, height: 400, channels: 3, background: 'white' } }).jpeg().toBuffer();

describe('pallet frame masking', () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it('replaces the JPEG with padded opaque masks before recording the marker and skeleton', async () => {
    await applyAnalysis(frame, { ...result, people: [person] }, await jpeg());
    const [write] = store.writeBatch.mock.calls[0][0];
    expect(write).toMatchObject({ key: frame.fileKey, mode: 'replace', integrity: true });
    expect(store.writeBatch).toHaveBeenCalledBefore(people.createMany);
    const pixels = await sharp(write.data).raw().toBuffer();
    const pixel = (x: number, y: number) => Array.from(pixels.subarray((400 * y + x) * 3, (400 * y + x) * 3 + 3));
    for (const [x, y] of [[200, 200], [92, 200], [308, 200], [200, 95], [200, 305]]) {
      pixel(x, y).forEach((v, i) => expect(Math.abs(v - [43, 46, 48][i])).toBeLessThan(6));
    }
    expect(pixel(70, 200)).toEqual([255, 255, 255]);
    expect(pixel(200, 75)).toEqual([255, 255, 255]);
    expect(people.createMany).toHaveBeenCalledWith({ data: [{
      ...person, frameId: frame.id, cameraId: frame.cameraId, capturedAt: frame.capturedAt,
    }] });
    expect(frames.update.mock.calls[1][0].data).toMatchObject({ status: 'analyzed', peopleMaskedAt: expect.any(Date), byteSize: write.data.length });
  });

  it('marks zero people without recompressing', async () => {
    await applyAnalysis(frame, { ...result, people: [] }, await jpeg());
    expect(store.writeBatch).not.toHaveBeenCalled();
    expect(frames.update.mock.calls[0][0].data.peopleMaskedAt).toBeInstanceOf(Date);
  });

  it('leaves a frame without pose results unavailable even when addressed directly', async () => {
    await applyAnalysis(frame, result, await jpeg());
    const data = frames.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ status: 'analyzed', peopleMaskedAt: null });
    frames.findUnique.mockResolvedValue({ ...frame, ...data });
    await expect(readPalletFrame(frame.id)).rejects.toMatchObject({ statusCode: 404 });
    expect(store.read).not.toHaveBeenCalled();
  });

  it('serves marked frames with integrity verification', async () => {
    frames.findUnique.mockResolvedValue({ ...frame, peopleMaskedAt: new Date() });
    const data = await jpeg();
    store.read.mockResolvedValue(data);
    expect(await readPalletFrame(frame.id)).toBe(data);
    expect(store.read).toHaveBeenCalledWith(frame.fileKey, { verifyIntegrity: true });
  });

  it('never marks a frame when replacement fails', async () => {
    store.writeBatch.mockRejectedValue(new Error('storage'));
    await expect(applyAnalysis(frame, { ...result, people: [person] }, await jpeg())).rejects.toThrow('storage');
    expect(frames.update).toHaveBeenCalledTimes(1);
    expect(frames.update.mock.calls[0][0].data.status).toBe('failed');
  });

  it('leaves the frame out of the pending queue if the DB fails after masking', async () => {
    people.createMany.mockRejectedValue(new Error('db'));
    await expect(applyAnalysis(frame, { ...result, people: [person] }, await jpeg())).rejects.toThrow('db');
    expect(frames.update).toHaveBeenCalledTimes(1);
    expect(frames.update.mock.calls[0][0]).toMatchObject({
      where: { id: frame.id, status: 'pending' }, data: { status: 'failed' },
    });
    expect(frames.update).toHaveBeenCalledBefore(store.writeBatch);
    expect(store.writeBatch).toHaveBeenCalledBefore(people.createMany);
  });

  it('cascades retention deletion to people through the migration foreign key', async () => {
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
    const db = new DatabaseSync(':memory:');
    try {
      db.exec("PRAGMA foreign_keys=ON; CREATE TABLE pallet_tracking_frames(id TEXT PRIMARY KEY);");
      db.exec(readFileSync(new URL('../../../../prisma/migrations/20261215160000_pallet_tracking_people/migration.sql', import.meta.url), 'utf8'));
      db.exec("INSERT INTO pallet_tracking_frames(id) VALUES ('f'), ('keep')");
      db.exec("INSERT INTO pallet_tracking_people VALUES ('p','f','c',1,'[]',1,'[]'), ('q','keep','c',2,'[]',1,'[]')");
      frames.findMany.mockResolvedValue([{ ...frame, byteSize: 100 }]);
      frames.deleteMany.mockImplementation(({ where }) => ({
        count: db.prepare('DELETE FROM pallet_tracking_frames WHERE id = ?').run(where.id).changes,
      }));
      expect(await prunePalletTracking(new Date('2026-12-15'))).toMatchObject({ deleted: 1 });
      expect(frames.deleteMany.mock.calls[0][0].where.capturedAt.lt).toEqual(new Date('2026-12-08'));
      expect(db.prepare('SELECT id FROM pallet_tracking_people').all()).toEqual([{ id: 'q' }]);
    } finally {
      db.close();
    }
  });
});
