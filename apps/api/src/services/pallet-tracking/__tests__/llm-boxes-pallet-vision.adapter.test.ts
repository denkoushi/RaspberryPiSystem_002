import { describe, expect, it, vi } from 'vitest';

import { LLM_BOXES_MODEL_ID, LlmBoxesPalletVisionAdapter } from '../llm-boxes-pallet-vision.adapter.js';
import type { PalletVisionResult } from '../pallet-vision.port.js';
import { trackStep } from '../tracker.js';
import type { TrackObjectState } from '../tracker.js';

const featureResult: PalletVisionResult = {
  modelId: LLM_BOXES_MODEL_ID,
  detections: [{ box: [0.1, 0.1, 0.5, 0.5], score: 1, load: 0.2, embedding: new Float32Array([1, 0]) }],
};

const people = [{ box: [0, 0, 1, 1] as [number, number, number, number], score: 0.6, keypoints: Array(17).fill([0.1, 0.2, 0.5]) }];

function thumbOf(base: number, changed = 0): Buffer {
  const b = Buffer.alloc(64 * 36, base);
  for (let i = 0; i < changed; i += 1) b[1000 + i] = base + 60;
  return b;
}

function setup(thumbs: Array<number | Buffer>, now: () => number = () => 0) {
  const detect = vi.fn().mockResolvedValue([[0.1, 0.1, 0.5, 0.5]]);
  const analyzeBoxes = vi.fn(async (_jpeg: Buffer, boxes: unknown[]): Promise<PalletVisionResult> =>
    boxes.length ? featureResult : { ...featureResult, detections: [] });
  const queue = [...thumbs];
  const thumbnail = vi.fn(async () => { const t = queue.shift() ?? 0; return typeof t === 'number' ? thumbOf(t) : t; });
  return { detect, analyzeBoxes, adapter: new LlmBoxesPalletVisionAdapter({ detect, features: { analyzeBoxes }, thumbnail, now }) };
}

describe('LlmBoxesPalletVisionAdapter', () => {
  it('receives people from DGX when the LLM finds no tray', async () => {
    const { adapter, detect, analyzeBoxes } = setup([]);
    detect.mockResolvedValue([]);
    analyzeBoxes.mockResolvedValue({ ...featureResult, detections: [], people });
    const result = await adapter.analyze(Buffer.from('a'));
    expect(result.detections).toEqual([]);
    expect(analyzeBoxes).toHaveBeenCalledWith(Buffer.from('a'), [], undefined);
    expect(result.people).toEqual(people);
  });
  it('sends the LLM boxes to DGX', async () => {
    const { adapter, analyzeBoxes } = setup([]);
    expect(await adapter.analyze(Buffer.from('a'))).toBe(featureResult);
    expect(analyzeBoxes.mock.calls[0][1]).toEqual([[0.1, 0.1, 0.5, 0.5]]);
  });
  it('refreshes people from the current JPEG while reusing pallets', async () => {
    const { adapter, analyzeBoxes, detect } = setup([]);
    const opts = { cameraId: 'c1' };
    await adapter.analyze(Buffer.from('a'), undefined, opts);
    await adapter.analyze(Buffer.from('b'), undefined, opts);
    analyzeBoxes.mockResolvedValueOnce({ ...featureResult, detections: [], people });
    const signal = new AbortController().signal;
    const result = await adapter.analyze(Buffer.from('c'), signal, opts);
    expect(analyzeBoxes).toHaveBeenLastCalledWith(Buffer.from('c'), [], signal);
    expect(result).toEqual({ ...featureResult, reused: true, people });
    expect(detect).toHaveBeenCalledTimes(2);
  });

  it('drops previous people on pose failure and still reuses pallets', async () => {
    const { adapter, analyzeBoxes } = setup([]);
    analyzeBoxes.mockResolvedValue({ ...featureResult, people });
    const analyze = () => adapter.analyze(Buffer.from('a'), undefined, { cameraId: 'c1' });
    await analyze();
    await analyze();
    analyzeBoxes.mockRejectedValueOnce(new Error('pose'));
    const result = await analyze();
    expect(result).not.toHaveProperty('people');
    expect(result).toEqual({ ...featureResult, reused: true });
  });

  it('reuses the previous result without calling the LLM once two real analyses agreed', async () => {
    const { adapter, detect } = setup([100, 101, 102]);
    const first = await adapter.analyze(Buffer.from('a'), undefined, { cameraId: 'c1' });
    const second = await adapter.analyze(Buffer.from('b'), undefined, { cameraId: 'c1' });
    const third = await adapter.analyze(Buffer.from('c'), undefined, { cameraId: 'c1' });
    expect(first.reused).toBeUndefined();
    expect(second.reused).toBeUndefined();
    expect(third).toEqual({ ...second, reused: true });
    expect(detect).toHaveBeenCalledTimes(2);
  });
  it('analyses again while the tray count is changing (a missed tray is not frozen)', async () => {
    const { adapter, detect } = setup([100, 100, 100, 100, 100]);
    detect.mockResolvedValueOnce([[0.1, 0.1, 0.5, 0.5]]).mockResolvedValueOnce([]).mockResolvedValue([[0.1, 0.1, 0.5, 0.5]]);
    for (const name of ['a', 'b', 'c']) await adapter.analyze(Buffer.from(name), undefined, { cameraId: 'c1' });
    expect(detect).toHaveBeenCalledTimes(3);
    expect((await adapter.analyze(Buffer.from('d'), undefined, { cameraId: 'c1' })).reused).toBeUndefined();
    expect((await adapter.analyze(Buffer.from('e'), undefined, { cameraId: 'c1' })).reused).toBe(true);
  });
  it('confirms a newly placed static tray on the second frame', async () => {
    const { adapter } = setup([100, 100, 100]);
    let objects: TrackObjectState[] = [];
    let n = 0;
    for (const t of [0, 5_000]) {
      const result = await adapter.analyze(Buffer.from(String(t)), undefined, { cameraId: 'c1' });
      const step = trackStep({
        now: new Date(t), detections: result.detections, objects, cameraId: 'c1', reused: result.reused,
        newId: () => `o${(n += 1)}`, nextSeq: () => n,
      });
      objects = step.upserts;
    }
    expect(objects).toHaveLength(1);
    expect(objects[0]).toMatchObject({ confirmed: true, hits: 2 });
  });
  it('rejects an old DGX that ignores the boxes', async () => {
    const { adapter, analyzeBoxes } = setup([]);
    analyzeBoxes.mockResolvedValue({ ...featureResult, modelId: 'owlv2+dinov3' });
    await expect(adapter.analyze(Buffer.from('a'))).rejects.toMatchObject({ code: 'model_mismatch' });
    analyzeBoxes.mockResolvedValue({ ...featureResult, detections: [...featureResult.detections, ...featureResult.detections] });
    await expect(adapter.analyze(Buffer.from('a'))).rejects.toMatchObject({ code: 'model_mismatch' });
  });
  it('does not reuse a result that was forgotten after a failed save', async () => {
    const { adapter, detect } = setup([100, 100, 100, 100]);
    for (const name of ['a', 'b']) await adapter.analyze(Buffer.from(name), undefined, { cameraId: 'c1' });
    adapter.forget('c1');
    expect((await adapter.analyze(Buffer.from('c'), undefined, { cameraId: 'c1' })).reused).toBeUndefined();
    expect(detect).toHaveBeenCalledTimes(3);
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
    const { adapter, detect } = setup([100, 100, 100, 100], () => t);
    await adapter.analyze(Buffer.from('a'), undefined, { cameraId: 'c1' });
    await adapter.analyze(Buffer.from('b'), undefined, { cameraId: 'c1' });
    t = 60_000;
    expect((await adapter.analyze(Buffer.from('c'), undefined, { cameraId: 'c1' })).reused).toBe(true);
    t = 60_001;
    expect((await adapter.analyze(Buffer.from('d'), undefined, { cameraId: 'c1' })).reused).toBeUndefined();
    expect(detect).toHaveBeenCalledTimes(3);
  });
  it('stops reusing an empty result after 15 seconds', async () => {
    let t = 0;
    const { adapter, detect } = setup([100, 100, 100, 100], () => t);
    detect.mockResolvedValue([]);
    await adapter.analyze(Buffer.from('a'), undefined, { cameraId: 'c1' });
    await adapter.analyze(Buffer.from('b'), undefined, { cameraId: 'c1' });
    t = 15_000;
    await adapter.analyze(Buffer.from('c'), undefined, { cameraId: 'c1' });
    expect(detect).toHaveBeenCalledTimes(2);
    t = 15_001;
    await adapter.analyze(Buffer.from('d'), undefined, { cameraId: 'c1' });
    expect(detect).toHaveBeenCalledTimes(3);
  });
});
