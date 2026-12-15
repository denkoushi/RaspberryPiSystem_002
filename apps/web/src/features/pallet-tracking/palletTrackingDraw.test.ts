import { describe, expect, it, vi } from 'vitest';

import { drawCamera, drawMap, dropHit, partsByObject } from './palletTrackingDraw';

import type { Hit } from './palletTrackingDraw';

const a = { id: '1', objectId: 'p2', seiban: 'A1', partName: 'ベース', color: '#38bdf8' };
const b = { id: '2', objectId: 'p2', seiban: 'B2', partName: 'ギア', color: '#fbbf24' };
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
      boxes: [{ ...mark, x1: 0.25, y1: 0.25, x2: 0.75, y2: 0.75 }]
    });
    expect(ctx.strokeRect).toHaveBeenCalledWith(300, 100, 200, 200);
    expect(ctx.fillText.mock.calls.slice(0, 3)).toEqual([['P2', 306, 90], ['A1 ベース', 340, 90], ['B2 ギア', 340, 114]]);
    expect(fills.slice(1, 4)).toEqual([mark.color, a.color, b.color]);
    expect(dropHit(hits, 301, 299)).toBe(0);
    expect(dropHit(hits, 80, 200)).toBeNull();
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
