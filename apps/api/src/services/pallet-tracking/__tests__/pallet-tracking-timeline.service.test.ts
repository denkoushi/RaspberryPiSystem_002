import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../lib/prisma.js', () => ({ prisma: {} }));

import { buildTimeline } from '../pallet-tracking-timeline.service.js';
import type { TimelineRepository } from '../pallet-tracking-timeline.service.js';

const person = { box: [0, 0, 1, 1], keypoints: Array(17).fill([0.1, 0.2, 0.5]) };
const from = new Date('2026-12-14T00:00:00Z');
const at = (sec: number) => new Date(from.getTime() + sec * 1000);
const calibration = [[0, 0, 0, 0], [1, 0, 1000, 0], [1, 1, 1000, 1000], [0, 1, 0, 1000]]
  .map(([x, y, X, Y]) => ({ image: [x, y], floor: [X, Y] }));

function repo(over: Partial<TimelineRepository> = {}): TimelineRepository {
  const object = (seq: number, firstSec: number, lastSec: number) => ({ seq, firstSeenAt: at(firstSec), lastSeenAt: at(lastSec) });
  const detection = (objectId: string, seq: number, sec: number, first: number, last: number) => ({
    cameraId: 'cam-b', capturedAt: at(sec), objectId, box: [0.1, 0.2, 0.3, 0.4], load: 0.12345, xMm: 100.4, yMm: null, object: object(seq, first, last),
  });
  return {
    listCameras: async () => [{ id: 'cam-a', name: 'A', floorCalibration: null }, { id: 'cam-b', name: 'B', floorCalibration: calibration }],
    listFrames: async () => [
      { id: 'f1', cameraId: 'cam-b', capturedAt: at(5), peopleMaskedAt: at(6), people: [{ box: [0, 0.0004, 0.9999, 1], keypoints: Array(17).fill([0.1004, 0.1999, 0.5001]) }] },
      { id: 'f2', cameraId: 'cam-a', capturedAt: at(10.04), peopleMaskedAt: null, people: [] },
    ],
    listDetections: async () => [
      detection('obj-2', 3, 20, 20, 400), detection('obj-1', 7, 10, -50, 100), detection('obj-1', 7, 15, -50, 100),
    ],
    ...over,
  };
}

describe('buildTimeline', () => {
  it('shapes compact arrays and orders objects by first appearance and labels them with the stable sequence', async () => {
    const result = await buildTimeline({ from, to: at(3600) }, repo(), at(7200));
    expect(result.cameras).toEqual([{ id: 'cam-a', name: 'A', calibrated: false }, { id: 'cam-b', name: 'B', calibrated: true }]);
    expect(result.objects.map((o) => [o.id, o.label])).toEqual([['obj-1', 'P7'], ['obj-2', 'P3']]);
    expect(result.frames).toEqual([[1, 5, 'f1', [person]], [0, 10, null, []]]);
    expect(result.samples[0]).toEqual([0, 1, 10, 0.1, 0.2, 0.3, 0.4, 0.123, 100, null]);
    expect(result.samples).toHaveLength(3);
    // obj-1 は時間帯の前から見えていたので「置かれた」は P2 だけ
    expect(result.events.placed).toEqual([{ object: 1, t: 20 }]);
    expect(result.events.removed.map((e) => e.object)).toEqual([0, 1]);
  });
  it('does not report removal for an object seen after the range', async () => {
    const result = await buildTimeline({ from, to: at(60) }, repo(), at(7200));
    expect(result.events.removed).toEqual([]);
  });
  it('rejects an empty or longer than 12 hour range', async () => {
    await expect(buildTimeline({ from, to: from }, repo())).rejects.toMatchObject({ statusCode: 400 });
    await expect(buildTimeline({ from, to: at(12 * 3600 + 1) }, repo())).rejects.toMatchObject({ statusCode: 400 });
  });
});
