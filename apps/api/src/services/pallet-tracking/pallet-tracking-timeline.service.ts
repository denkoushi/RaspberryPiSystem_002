import { z } from 'zod';

import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';

import { computeEvents } from './events.js';
import type { TimelineSample } from './events.js';
import { homographyFromJson } from './floor-calibration.js';
import type { Box } from './tracker.js';

export const MAX_TIMELINE_RANGE_MS = 12 * 3600_000;

export const timelineQuerySchema = z.object({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
});

export type TimelineCamera = { id: string; name: string; floorCalibration: unknown };
export type TimelineFrameRow = {
  id: string; cameraId: string; capturedAt: Date; peopleMaskedAt: Date | null;
  people: { box: unknown; keypoints: unknown }[];
};
export type TimelineDetectionRow = {
  cameraId: string; capturedAt: Date; objectId: string; box: unknown; load: number; xMm: number | null; yMm: number | null;
  object: { seq: number; firstSeenAt: Date; lastSeenAt: Date };
};

export interface TimelineRepository {
  listCameras(): Promise<TimelineCamera[]>;
  listFrames(from: Date, to: Date): Promise<TimelineFrameRow[]>;
  /** 確定した物に結び付いた検出だけ */
  listDetections(from: Date, to: Date): Promise<TimelineDetectionRow[]>;
}

export const prismaTimelineRepository: TimelineRepository = {
  listCameras: () => prisma.palletTrackingCamera.findMany({
    select: { id: true, name: true, floorCalibration: true }, orderBy: { createdAt: 'asc' },
  }),
  listFrames: (from, to) => prisma.palletTrackingFrame.findMany({
    where: { capturedAt: { gte: from, lte: to } },
    select: {
      id: true, cameraId: true, capturedAt: true, peopleMaskedAt: true,
      people: { select: { box: true, keypoints: true } },
    },
    orderBy: { capturedAt: 'asc' },
  }),
  listDetections: async (from, to) => {
    const rows = await prisma.palletTrackingDetection.findMany({
      where: { capturedAt: { gte: from, lte: to }, objectId: { not: null }, object: { is: { confirmed: true } } },
      select: {
        cameraId: true, capturedAt: true, objectId: true, box: true, load: true, xMm: true, yMm: true,
        object: { select: { seq: true, firstSeenAt: true, lastSeenAt: true } },
      },
      orderBy: { capturedAt: 'asc' },
    });
    return rows.flatMap((r) => (r.objectId && r.object ? [{ ...r, objectId: r.objectId, object: r.object }] : []));
  },
};

const round = (v: number, digits: number) => Math.round(v * 10 ** digits) / 10 ** digits;

function asBox(value: unknown): Box | null {
  return Array.isArray(value) && value.length === 4 && value.every((v) => typeof v === 'number' && Number.isFinite(v))
    ? (value as Box) : null;
}

export async function buildTimeline(
  query: { from: Date; to: Date },
  repo: TimelineRepository = prismaTimelineRepository,
  now: Date = new Date(),
) {
  const { from, to } = query;
  if (!(to.getTime() > from.getTime())) throw new ApiError(400, '終わりは始まりより後にしてください');
  if (to.getTime() - from.getTime() > MAX_TIMELINE_RANGE_MS) throw new ApiError(400, '時間帯は最大 12 時間です');

  const [allCameras, frames, detections] = await Promise.all([
    repo.listCameras(), repo.listFrames(from, to), repo.listDetections(from, to),
  ]);
  const cameras = allCameras.map((c) => ({ id: c.id, name: c.name, calibrated: homographyFromJson(c.floorCalibration) !== null }));
  const cameraIndex = new Map(cameras.map((c, i) => [c.id, i]));
  const tSec = (d: Date) => round((d.getTime() - from.getTime()) / 1000, 1);

  // 物の並びは時間帯の中で最初に見えた順。ラベルは通し番号(seq)から作り、時間帯を変えても同じ物は同じ名前
  const objects: { id: string; label: string; firstSeenAt: string; lastSeenAt: string }[] = [];
  const objectIndex = new Map<string, number>();
  const samples: TimelineSample[] = [];
  const seenBefore = new Set<number>();
  const seenAfter = new Set<number>();
  const usedCameras = new Set<number>();
  for (const d of [...detections].sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime())) {
    const camera = cameraIndex.get(d.cameraId);
    const box = asBox(d.box);
    if (camera === undefined || !box) continue;
    let index = objectIndex.get(d.objectId);
    if (index === undefined) {
      index = objects.length;
      objectIndex.set(d.objectId, index);
      objects.push({ id: d.objectId, label: `P${d.object.seq}`, firstSeenAt: d.object.firstSeenAt.toISOString(), lastSeenAt: d.object.lastSeenAt.toISOString() });
      if (d.object.firstSeenAt.getTime() < from.getTime()) seenBefore.add(index);
      if (d.object.lastSeenAt.getTime() > to.getTime()) seenAfter.add(index);
    }
    usedCameras.add(camera);
    samples.push({
      object: index, camera, t: tSec(d.capturedAt), box: box.map((v) => round(v, 4)) as Box, load: round(d.load, 3),
      xMm: d.xMm === null ? null : Math.round(d.xMm), yMm: d.yMm === null ? null : Math.round(d.yMm),
    });
  }

  const rangeSec = (to.getTime() - from.getTime()) / 1000;
  const events = computeEvents({
    samples,
    calibrated: usedCameras.size > 0 && [...usedCameras].every((i) => cameras[i].calibrated),
    rangeSec,
    rangeEndIsNow: to.getTime() >= now.getTime() - 60_000,
    seenBefore,
    seenAfter,
  });

  return {
    from: from.toISOString(),
    to: to.toISOString(),
    cameras,
    objects,
    frames: frames.flatMap((f) => {
      const camera = cameraIndex.get(f.cameraId);
      return camera === undefined ? [] : [
        [camera, tSec(f.capturedAt), f.peopleMaskedAt ? f.id : null, f.people.map(({ box, keypoints }) => ({
          box: (box as number[]).map((v) => round(v, 3)),
          keypoints: (keypoints as number[][]).map((point) => point.map((v) => round(v, 3))),
        }))] as const,
      ];
    }),
    samples: samples.map((s) => [s.object, s.camera, s.t, ...s.box, s.load, s.xMm, s.yMm]),
    events,
  };
}

export async function getTimeline(rawQuery: unknown) {
  const query = timelineQuerySchema.parse(rawQuery);
  return buildTimeline({ from: new Date(query.from), to: new Date(query.to) });
}
