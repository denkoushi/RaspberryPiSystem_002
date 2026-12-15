import { describe, expect, it, vi } from 'vitest';

import { drawCamera } from './palletTrackingDraw';

import type { PalletTrackingPerson } from '../../api/client';

function context() {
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

describe('drawCamera', () => {
  it('draws the padded box and 14 bones over the photo without adding a pick target', () => {
    const ctx = context();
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
    const ctx = context();
    const keypoints = [...person.keypoints];
    keypoints[7] = [0.5, 0.35, 0.29];
    drawCamera(ctx, 400, 400, { ...frame, people: [{ box: [0, 0, 1, 1], keypoints }] });
    expect(ctx.strokeRect).toHaveBeenCalledWith(0, 0, 400, 400);
    expect(ctx.lineTo).toHaveBeenCalledTimes(12);
    expect(ctx.arc).toHaveBeenCalledTimes(12);
  });

  it('draws only the background for an unavailable photo', () => {
    const ctx = context();
    drawCamera(ctx, 400, 400, { ...frame, image: null });
    expect(ctx.fillRect).toHaveBeenCalledOnce();
    expect(ctx.strokeRect).not.toHaveBeenCalled();
    expect(ctx.fillText).not.toHaveBeenCalled();
  });
});
