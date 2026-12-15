import { describe, expect, it, vi } from 'vitest';

import { drawCamera, drawMap, dropHit, partsByObject } from './palletTrackingDraw';

import type { Hit } from './palletTrackingDraw';
import type { PalletTrackingPerson } from '../../api/client';

const createdAt = '2026-12-15T01:00:00.000Z';
const a = { createdAt, partKey: 'A1\0BS\0P1', id: '1', objectId: 'p2', seiban: 'A1', partName: 'ベース', color: '#38bdf8' };
const b = { createdAt, partKey: 'B2\0GR\0P1', id: '2', objectId: 'p2', seiban: 'B2', partName: 'ギア', color: '#fbbf24' };
const mark = { index: 0, label: 'P2', color: '#123456', selected: false, parts: [a, b] };

function context() {
  const fills: string[] = [];
  const ctx = {
    drawImage: vi.fn(), strokeRect: vi.fn(), clearRect: vi.fn(), fillText: vi.fn(),
    measureText: (text: string) => ({ width: text.length * 10 }),
    fillRect() { fills.push(this.fillStyle); }, fillStyle: ''
  };
  return { canvas: ctx as unknown as CanvasRenderingContext2D, ctx, fills };
}

describe('pallet part tags and drop targets', () => {
  it('groups by stable object id while preserving attachment order including identical names', () => {
    const c = { ...a, objectId: 'p3', id: '3' };
    const d = { ...a, id: '4' };
    expect(partsByObject([a, c, b, d])).toEqual(new Map([['p2', [a, b, d]], ['p3', [c]]]));
  });

  it('keeps the frame, stacks colored tags next to P2 and accepts the edge of a large letterboxed image box', () => {
    const { canvas, ctx, fills } = context();
    const hits = drawCamera(canvas, 800, 400, {
      image: { naturalWidth: 400, naturalHeight: 400 } as HTMLImageElement, caption: 'cam', inset: null,
      boxes: [{ ...mark, currentFrame: true, x1: 0.25, y1: 0.25, x2: 0.75, y2: 0.75 }]
    });
    expect(ctx.strokeRect).toHaveBeenCalledWith(300, 100, 200, 200);
    expect(ctx.fillText.mock.calls.slice(0, 4)).toEqual([['P2', 306, 90], ['cam', 8, 15], ['A1 ベース', 508, 90], ['B2 ギア', 508, 114]]);
    expect(fills.slice(1, 5)).toEqual([mark.color, '#000b', a.color, b.color]);
    expect(dropHit(hits, 301, 299)).toBe(0);
    expect(dropHit(hits, 80, 200)).toBeNull();
  });

  it('excludes later attachments until their exact creation time', () => {
    const at = Date.parse(createdAt);
    const later = { ...b, createdAt: new Date(at + 1).toISOString() };
    expect(partsByObject([a, later], at).get('p2')).toEqual([a]);
    expect(partsByObject([a, later], at + 1).get('p2')).toEqual([a, later]);
    expect(partsByObject([a, later]).get('p2')).toEqual([a, later]);
  });

  it('rejects a prior detection and a point close to but outside a current box', () => {
    const { canvas } = context();
    const hits = drawCamera(canvas, 200, 200, {
      image: { naturalWidth: 200, naturalHeight: 200 } as HTMLImageElement, caption: 'cam', inset: null,
      boxes: [
        { ...mark, currentFrame: false, x1: 0.1, y1: 0.1, x2: 0.2, y2: 0.2 },
        { ...mark, index: 1, currentFrame: true, x1: 0.5, y1: 0.5, x2: 0.6, y2: 0.6 }
      ]
    });
    expect(dropHit(hits, 30, 30)).toBeNull();
    expect(dropHit(hits, 99, 110)).toBeNull();
    expect(dropHit(hits, 110, 110)).toBe(1);
  });

  it('shows codes before truncated duplicate names on both surfaces and fits left of a wide box', () => {
    const partName = '部品'.repeat(30);
    const parts = [{ ...a, partName }, { ...a, partName, id: '3', partKey: 'A1\0XY\0P1' }];
    const { canvas, ctx } = context();
    drawCamera(canvas, 600, 200, {
      image: { naturalWidth: 600, naturalHeight: 200 } as HTMLImageElement, caption: 'cam', inset: null,
      boxes: [{ ...mark, parts, currentFrame: true, x1: 0.5, y1: 0, x2: 0.95, y2: 0.5 }]
    });
    drawMap(canvas, 600, 200, {
      bounds: { x: 0, y: 0, w: 600, h: 200 }, markers: [{ ...mark, parts, x: 100, y: 100 }], trail: [], trailColor: '#fff'
    });
    const tags = ctx.fillText.mock.calls.filter(([text]) => text.startsWith('A1'));
    expect(tags.map(([text]) => text.slice(0, 5))).toEqual(['A1 BS', 'A1 XY', 'A1 BS', 'A1 XY']);
    for (const [text, x] of tags.slice(0, 2)) {
      expect(text).toMatch(/…$/);
      expect(x + text.length * 10 + 6).toBeLessThan(300);
    }
  });

  it('prioritizes the topmost camera box where two overlap', () => {
    expect(dropHit([[1, 100, 100, 90, 90], [2, 140, 100, 90, 90]], 100, 100)).toBe(2);
  });

  it('uses the nearest map marker inside the existing 45px radius', () => {
    const hits: Hit[] = [[0, 30, 40], [1, 90, 40]];
    expect(dropHit(hits, 65, 40)).toBe(1);
    expect(dropHit(hits, 30, 84)).toBe(0);
    expect(dropHit(hits, 30, 85)).toBeNull();
    expect(dropHit([], 30, 40)).toBeNull();
  });

  it('keeps tags inside the map at the right and bottom edges', () => {
    const { canvas, ctx, fills } = context();
    const hits = drawMap(canvas, 500, 300, {
      bounds: { x: 0, y: 0, w: 500, h: 300 }, markers: [{ ...mark, x: 480, y: 280 }], trail: [], trailColor: '#fff'
    });
    expect(ctx.fillText.mock.calls).toEqual([['P2', 480, 281], ['A1 ベース', 398, 264], ['B2 ギア', 408, 288]]);
    expect(fills.slice(-2)).toEqual([a.color, b.color]);
    expect(dropHit(hits, 480, 280)).toBe(0);
  });
});

function personContext() {
  return {
    save: vi.fn(), restore: vi.fn(), fillRect: vi.fn(), drawImage: vi.fn(),
    measureText: () => ({ width: 10 }), fillText: vi.fn(), strokeRect: vi.fn(),
    beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(),
    arc: vi.fn(), fill: vi.fn()
  } as unknown as CanvasRenderingContext2D;
}

const image = { naturalWidth: 400, naturalHeight: 400 } as HTMLImageElement;
const person: PalletTrackingPerson = {
  box: [0.25, 0.25, 0.75, 0.75],
  keypoints: Array.from({ length: 17 }, (_, i) => [0.5, i / 20, 0.3])
};
const frame = { image, caption: '', boxes: [], inset: null, people: [person] };

describe('drawCamera people', () => {
  it('draws the padded box and 14 bones over the photo without adding a pick target', () => {
    const ctx = personContext();
    expect(drawCamera(ctx, 600, 400, frame)).toEqual([]);
    expect(ctx.strokeRect).toHaveBeenCalledWith(184, 90, 232, 220);
    expect(ctx.strokeStyle).toBe('#d9ff3f');
    expect(ctx.lineWidth).toBe(3);
    expect(ctx.lineCap).toBe('round');
    expect(ctx.lineTo).toHaveBeenCalledTimes(14);
    expect(ctx.arc).toHaveBeenCalledTimes(13);
    expect(ctx.arc).toHaveBeenCalledWith(300, 0, 4.5, 0, Math.PI * 2);
    expect(ctx.arc).toHaveBeenCalledWith(300, 100, 3, 0, Math.PI * 2);
    expect(ctx.fillText).toHaveBeenCalledWith('人', 190, 80);
  });

  it('omits both edges of a low confidence elbow and clips padding at the edge', () => {
    const ctx = personContext();
    const keypoints = [...person.keypoints];
    keypoints[7] = [0.5, 0.35, 0.29];
    drawCamera(ctx, 400, 400, { ...frame, people: [{ box: [0, 0, 1, 1], keypoints }] });
    expect(ctx.strokeRect).toHaveBeenCalledWith(0, 0, 400, 400);
    expect(ctx.lineTo).toHaveBeenCalledTimes(12);
    expect(ctx.arc).toHaveBeenCalledTimes(12);
  });

  it('draws only the background for an unavailable photo', () => {
    const ctx = personContext();
    drawCamera(ctx, 400, 400, { ...frame, image: null });
    expect(ctx.fillRect).toHaveBeenCalledOnce();
    expect(ctx.strokeRect).not.toHaveBeenCalled();
    expect(ctx.fillText).not.toHaveBeenCalled();
  });
});
