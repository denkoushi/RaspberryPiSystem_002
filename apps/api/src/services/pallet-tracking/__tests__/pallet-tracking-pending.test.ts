import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../lib/prisma.js', () => ({ prisma: {} }));

import { pickNextPendingFrame } from '../pallet-tracking-analysis.js';
import type { PendingFrame, PendingFrameRepository } from '../pallet-tracking-analysis.js';

type Row = { id: string; cameraId: string; capturedAt: Date; status: 'pending' | 'analyzed' | 'skipped' };
const at = (sec: number) => new Date(Date.UTC(2026, 11, 14, 0, 0, sec));

function fakeRepo(rows: Row[]): PendingFrameRepository {
  return {
    newestPendingByCamera: async () => {
      const newest = new Map<string, Date>();
      for (const r of rows.filter((x) => x.status === 'pending')) {
        if (!newest.has(r.cameraId) || r.capturedAt > newest.get(r.cameraId)!) newest.set(r.cameraId, r.capturedAt);
      }
      return [...newest].map(([cameraId, capturedAt]) => ({ cameraId, capturedAt }));
    },
    loadPending: async (cameraId, capturedAt) => {
      const r = rows.find((x) => x.cameraId === cameraId && x.capturedAt.getTime() === capturedAt.getTime() && x.status === 'pending');
      return r ? ({ ...r, fileKey: `k/${r.id}`, camera: { floorCalibration: null } } as PendingFrame) : null;
    },
    skipOlderPending: async (cameraId, before) => {
      for (const r of rows) if (r.cameraId === cameraId && r.status === 'pending' && r.capturedAt < before) r.status = 'skipped';
    },
  };
}

describe('pickNextPendingFrame', () => {
  it('returns null when nothing is pending', async () => {
    expect(await pickNextPendingFrame(fakeRepo([{ id: 'a', cameraId: 'c1', capturedAt: at(0), status: 'analyzed' }]))).toBeNull();
  });
  it('picks the newest pending frame and skips the older pending ones of that camera', async () => {
    const rows: Row[] = [
      { id: 'a', cameraId: 'c1', capturedAt: at(0), status: 'pending' },
      { id: 'b', cameraId: 'c1', capturedAt: at(5), status: 'pending' },
      { id: 'c', cameraId: 'c1', capturedAt: at(10), status: 'pending' },
      { id: 'old', cameraId: 'c1', capturedAt: at(-5), status: 'analyzed' },
    ];
    expect((await pickNextPendingFrame(fakeRepo(rows)))?.id).toBe('c');
    expect(rows.map((r) => [r.id, r.status])).toEqual([['a', 'skipped'], ['b', 'skipped'], ['c', 'pending'], ['old', 'analyzed']]);
  });
  it('keeps each camera separate and serves the camera with the oldest newest frame first', async () => {
    const rows: Row[] = [
      { id: 'a1', cameraId: 'c1', capturedAt: at(0), status: 'pending' },
      { id: 'a2', cameraId: 'c1', capturedAt: at(20), status: 'pending' },
      { id: 'b1', cameraId: 'c2', capturedAt: at(10), status: 'pending' },
    ];
    const repo = fakeRepo(rows);
    expect((await pickNextPendingFrame(repo))?.id).toBe('b1');
    rows.find((r) => r.id === 'b1')!.status = 'analyzed';
    expect(rows.find((r) => r.id === 'a1')!.status).toBe('pending');
    expect((await pickNextPendingFrame(repo))?.id).toBe('a2');
    expect(rows.find((r) => r.id === 'a1')!.status).toBe('skipped');
  });
});
