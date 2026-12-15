import { randomUUID } from 'node:crypto';

import { Prisma } from '@prisma/client';
import sharp from 'sharp';

import { prisma } from '../../lib/prisma.js';
import { getFileStorageRuntime } from '../file-storage/file-storage-runtime.js';

import { floorPositionOfBox, homographyFromJson } from './floor-calibration.js';
import type { PalletPerson, PalletVisionResult } from './pallet-vision.port.js';
import { DEFAULT_TRACKER_CONFIG, trackStep } from './tracker.js';
import type { Box, TrackObjectState } from './tracker.js';

/** seq の通し番号を一意に保つための固定キー(トランザクションの間だけ持つ)。 */
const SEQ_LOCK_KEY = 0x70616c6c; // 'pall'

export function embeddingToBytes(v: Float32Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(v.byteLength);
  out.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
  return out;
}

export function bytesToEmbedding(b: Uint8Array): Float32Array {
  return new Float32Array(Uint8Array.from(b).buffer);
}

function boxOf(value: unknown): Box {
  return value as Box;
}

async function maskPeople(fileKey: string, jpeg: Buffer, people: PalletPerson[]): Promise<number> {
  if (!people.length) return jpeg.length;
  const image = sharp(jpeg);
  const { width, height } = await image.metadata();
  const masks = people.map(({ box: [x1, y1, x2, y2] }) => {
    // 余白は palletTrackingDraw.ts と同じ値（横 8%、縦 5%）。
    const dx = (x2 - x1) * 0.08;
    const dy = (y2 - y1) * 0.05;
    const left = Math.max(0, Math.floor((x1 - dx) * width));
    const top = Math.max(0, Math.floor((y1 - dy) * height));
    const right = Math.min(width, Math.ceil((x2 + dx) * width));
    const bottom = Math.min(height, Math.ceil((y2 + dy) * height));
    return {
      left, top,
      input: { create: { width: right - left, height: bottom - top, channels: 3 as const, background: '#2b2e30' } },
    };
  });
  const data = await image.composite(masks).jpeg().toBuffer();
  await getFileStorageRuntime().store.writeBatch([{ key: fileKey, data, mode: 'replace', integrity: true }]);
  return data.length;
}

/** 1コマの検出を追跡に反映し、検出を保存してコマを analyzed にする。 */
export async function applyAnalysis(frame: PendingFrame, result: PalletVisionResult, jpeg: Buffer): Promise<void> {
  if (result.people?.length) {
    // 置換後に DB が落ちても塗った写真を再解析しない。保存成功時だけ analyzed に進める。
    await prisma.palletTrackingFrame.update({
      where: { id: frame.id, status: 'pending' }, data: { status: 'failed', analyzedAt: new Date() },
    });
  }
  const byteSize = result.people && await maskPeople(frame.fileKey, jpeg, result.people);
  const homography = homographyFromJson(frame.camera.floorCalibration);
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SEQ_LOCK_KEY})`;
    const rows = await tx.palletTrackingObject.findMany({
      where: { lastSeenAt: { gte: new Date(frame.capturedAt.getTime() - DEFAULT_TRACKER_CONFIG.reidKeepSec * 1000) } },
    });
    const objects: TrackObjectState[] = rows.map((r) => ({
      id: r.id, cameraId: r.cameraId ?? undefined, seq: r.seq, lastBox: boxOf(r.lastBox), lastSeenAt: r.lastSeenAt, embedding: bytesToEmbedding(r.embedding),
      hits: r.hits, confirmed: r.confirmed, state: r.state,
    }));
    const [{ max }] = await tx.$queryRaw<{ max: number }[]>`SELECT COALESCE(MAX(seq), 0)::int AS max FROM pallet_tracking_objects`;
    let seq = max;
    const step = trackStep({
      now: frame.capturedAt,
      detections: result.detections.map((d) => ({ box: d.box, embedding: d.embedding, load: d.load, score: d.score })),
      objects,
      newId: randomUUID,
      nextSeq: () => (seq += 1),
      cameraId: frame.cameraId,
      reused: result.reused,
    });

    const floor = result.detections.map((d) => floorPositionOfBox(homography, d.box));
    const floorOf = new Map<string, [number, number] | null>();
    step.assignments.forEach((id, i) => { if (id) floorOf.set(id, floor[i]); });

    if (step.deletes.length) await tx.palletTrackingObject.deleteMany({ where: { id: { in: step.deletes } } });
    for (const o of step.upserts) {
      if (!floorOf.has(o.id)) {
        // 今回見えなかった物(lost への変更だけ)
        await tx.palletTrackingObject.update({ where: { id: o.id }, data: { state: o.state } });
        continue;
      }
      const position = floorOf.get(o.id) ?? null;
      const seen = {
        cameraId: o.cameraId ?? frame.cameraId, lastSeenAt: o.lastSeenAt, lastBox: o.lastBox as Prisma.InputJsonValue,
        lastXmm: position?.[0] ?? null, lastYmm: position?.[1] ?? null,
        embedding: embeddingToBytes(o.embedding), hits: o.hits, confirmed: o.confirmed, state: o.state,
      };
      await tx.palletTrackingObject.upsert({
        where: { id: o.id }, update: seen,
        create: { id: o.id, seq: o.seq, firstSeenAt: frame.capturedAt, ...seen },
      });
    }
    if (result.detections.length) {
      await tx.palletTrackingDetection.createMany({ data: result.detections.map((d, i) => ({
        frameId: frame.id, cameraId: frame.cameraId, capturedAt: frame.capturedAt, objectId: step.assignments[i] ?? null,
        box: d.box as Prisma.InputJsonValue, score: d.score, load: d.load, xMm: floor[i]?.[0] ?? null, yMm: floor[i]?.[1] ?? null,
      })) });
    }
    if (result.people?.length) {
      await tx.palletTrackingPerson.createMany({ data: result.people.map((person) => ({
        frameId: frame.id, cameraId: frame.cameraId, capturedAt: frame.capturedAt, ...person,
      })) });
    }
    const analyzedAt = new Date();
    await tx.palletTrackingFrame.update({
      where: { id: frame.id },
      data: { status: 'analyzed', analyzedAt, byteSize, peopleMaskedAt: result.people ? analyzedAt : null },
    });
  }, { timeout: 30_000, maxWait: 10_000 });
}

export type PendingFrame = {
  id: string; cameraId: string; capturedAt: Date; fileKey: string; camera: { floorCalibration: unknown };
};

export interface PendingFrameRepository {
  /** 未解析のコマがあるカメラごとの、最も新しい撮影時刻 */
  newestPendingByCamera(): Promise<{ cameraId: string; capturedAt: Date }[]>;
  loadPending(cameraId: string, capturedAt: Date): Promise<PendingFrame | null>;
  /** そのカメラの、before より古い未解析のコマを skipped にする */
  skipOlderPending(cameraId: string, before: Date): Promise<void>;
}

export const prismaPendingFrameRepository: PendingFrameRepository = {
  newestPendingByCamera: async () => (await prisma.palletTrackingFrame.groupBy({
    by: ['cameraId'], where: { status: 'pending' }, _max: { capturedAt: true },
  })).flatMap((r) => (r._max.capturedAt ? [{ cameraId: r.cameraId, capturedAt: r._max.capturedAt }] : [])),
  loadPending: (cameraId, capturedAt) => prisma.palletTrackingFrame.findFirst({
    where: { cameraId, capturedAt, status: 'pending' },
    select: { id: true, cameraId: true, capturedAt: true, fileKey: true, camera: { select: { floorCalibration: true } } },
  }),
  skipOlderPending: async (cameraId, before) => {
    await prisma.palletTrackingFrame.updateMany({ where: { cameraId, status: 'pending', capturedAt: { lt: before } }, data: { status: 'skipped' } });
  },
};

/**
 * 各カメラの最も新しい未解析のコマを選ぶ(遅れずに時間順を保つ)。カメラが複数あるときは、新しいコマが最も古いカメラから。
 * 選んだら、そのカメラの古い未解析のコマは skipped にする。
 */
export async function pickNextPendingFrame(repo: PendingFrameRepository = prismaPendingFrameRepository): Promise<PendingFrame | null> {
  const newest = await repo.newestPendingByCamera();
  if (!newest.length) return null;
  const target = newest.reduce((a, b) => (b.capturedAt.getTime() < a.capturedAt.getTime() ? b : a));
  const frame = await repo.loadPending(target.cameraId, target.capturedAt);
  if (!frame) return null;
  await repo.skipOlderPending(frame.cameraId, frame.capturedAt);
  return frame;
}
