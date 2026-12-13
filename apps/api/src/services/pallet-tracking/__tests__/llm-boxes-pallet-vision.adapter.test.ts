import { describe, expect, it, vi } from 'vitest';

import { LlmBoxesPalletVisionAdapter } from '../llm-boxes-pallet-vision.adapter.js';
import type { PalletVisionResult } from '../pallet-vision.port.js';

const featureResult: PalletVisionResult = {
  modelId: 'm',
  detections: [{ box: [0.1, 0.1, 0.5, 0.5], score: 1, load: 0.2, embedding: new Float32Array([1, 0]) }],
};

function thumbOf(base: number, changed = 0): Buffer {
  const b = Buffer.alloc(64 * 36, base);
  for (let i = 0; i < changed; i += 1) b[1000 + i] = base + 60;
  return b;
}

function setup(thumbs: Array<number | Buffer>, now: () => number = () => 0) {
  const detect = vi.fn().mockResolvedValue([[0.1, 0.1, 0.5, 0.5]]);
  const analyzeBoxes = vi.fn().mockResolvedValue(featureResult);
  const queue = [...thumbs];
  const thumbnail = vi.fn(async () => { const t = queue.shift() ?? 0; return typeof t === 'number' ? thumbOf(t) : t; });
  return { detect, analyzeBoxes, adapter: new LlmBoxesPalletVisionAdapter({ detect, features: { analyzeBoxes }, thumbnail, now }) };
}

describe('LlmBoxesPalletVisionAdapter', () => {
  it('does not call DGX when the LLM finds no tray', async () => {
    const { adapter, detect, analyzeBoxes } = setup([]);
    detect.mockResolvedValue([]);
    const result = await adapter.analyze(Buffer.from('a'));
    expect(result.detections).toEqual([]);
    expect(analyzeBoxes).not.toHaveBeenCalled();
  });
  it('sends the LLM boxes to DGX', async () => {
    const { adapter, analyzeBoxes } = setup([]);
    expect(await adapter.analyze(Buffer.from('a'))).toBe(featureResult);
    expect(analyzeBoxes.mock.calls[0][1]).toEqual([[0.1, 0.1, 0.5, 0.5]]);
  });
  it('reuses the previous result without calling the LLM when the frame is unchanged', async () => {
    const { adapter, detect } = setup([100, 102]);
    const first = await adapter.analyze(Buffer.from('a'), undefined, { cameraId: 'c1' });
    const second = await adapter.analyze(Buffer.from('b'), undefined, { cameraId: 'c1' });
    expect(second).toEqual({ ...first, reused: true });
    expect(first.reused).toBeUndefined();
    expect(detect).toHaveBeenCalledTimes(1);
  });
  it('analyses again when the frame changed or the camera differs', async () => {
    const { adapter, detect } = setup([100, 140, 100]);
    await adapter.analyze(Buffer.from('a'), undefined, { cameraId: 'c1' });
    await adapter.analyze(Buffer.from('b'), undefined, { cameraId: 'c1' });
    await adapter.analyze(Buffer.from('c'), undefined, { cameraId: 'c2' });
    expect(detect).toHaveBeenCalledTimes(3);
  });
  it('analyses again when a small part of the frame changed (a tray moved in a corner)', async () => {
    const { adapter, detect } = setup([thumbOf(100), thumbOf(100, 6)]);
    await adapter.analyze(Buffer.from('a'), undefined, { cameraId: 'c1' });
    await adapter.analyze(Buffer.from('b'), undefined, { cameraId: 'c1' });
    expect(detect).toHaveBeenCalledTimes(2);
  });
  it('analyses normally when the difference cannot be computed', async () => {
    const { detect } = setup([]);
    const failing = new LlmBoxesPalletVisionAdapter({
      detect, features: { analyzeBoxes: vi.fn().mockResolvedValue(featureResult) }, thumbnail: vi.fn().mockRejectedValue(new Error('x')),
    });
    await failing.analyze(Buffer.from('a'), undefined, { cameraId: 'c1' });
    await failing.analyze(Buffer.from('b'), undefined, { cameraId: 'c1' });
    expect(detect).toHaveBeenCalledTimes(2);
  });
  it('stops reusing after 60 seconds', async () => {
    let t = 0;
    const { adapter, detect } = setup([100, 100, 100], () => t);
    await adapter.analyze(Buffer.from('a'), undefined, { cameraId: 'c1' });
    t = 60_000;
    expect((await adapter.analyze(Buffer.from('b'), undefined, { cameraId: 'c1' })).reused).toBe(true);
    t = 60_001;
    expect((await adapter.analyze(Buffer.from('c'), undefined, { cameraId: 'c1' })).reused).toBeUndefined();
    expect(detect).toHaveBeenCalledTimes(2);
  });
  it('stops reusing an empty result after 15 seconds', async () => {
    let t = 0;
    const { adapter, detect } = setup([100, 100, 100], () => t);
    detect.mockResolvedValue([]);
    await adapter.analyze(Buffer.from('a'), undefined, { cameraId: 'c1' });
    t = 15_000;
    await adapter.analyze(Buffer.from('b'), undefined, { cameraId: 'c1' });
    expect(detect).toHaveBeenCalledTimes(1);
    t = 15_001;
    await adapter.analyze(Buffer.from('c'), undefined, { cameraId: 'c1' });
    expect(detect).toHaveBeenCalledTimes(2);
  });
});
