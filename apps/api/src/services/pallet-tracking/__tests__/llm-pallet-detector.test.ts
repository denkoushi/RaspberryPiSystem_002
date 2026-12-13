import { beforeEach, describe, expect, it, vi } from 'vitest';

import { InferenceDeferredError } from '../../inference/ports/text-completion.port.js';
import { detectPalletBoxes, PalletDetectionUnavailableError, parsePalletDetectionResponse } from '../llm-pallet-detector.js';

const inference = vi.hoisted(() => ({ complete: vi.fn(), configured: true, baseUrl: 'http://100.64.0.5:38081' }));
vi.mock('../../inference/inference-runtime.js', () => ({ getInferenceRuntime: () => ({
  isPhotoLabelInferenceConfigured: () => inference.configured, createVisionCompletionPort: () => inference,
  router: { resolve: () => ({ provider: { baseUrl: inference.baseUrl } }) },
}) }));

beforeEach(() => { inference.complete.mockReset(); inference.configured = true; inference.baseUrl = 'http://100.64.0.5:38081'; });

describe('parsePalletDetectionResponse', () => {
  it('reads boxes and normalises 0-1000 to 0-1', () => {
    expect(parsePalletDetectionResponse('{"trays":[{"bbox_2d":[100,200,500,800]}]}')).toEqual([[0.1, 0.2, 0.5, 0.8]]);
  });
  it('strips code fences', () => {
    expect(parsePalletDetectionResponse('```json\n{"trays":[{"bbox_2d":[100,200,500,800]}]}\n```')).toEqual([[0.1, 0.2, 0.5, 0.8]]);
  });
  it('accepts a bare array', () => {
    expect(parsePalletDetectionResponse('[{"bbox_2d":[100,200,500,800]}]')).toEqual([[0.1, 0.2, 0.5, 0.8]]);
  });
  it('clamps out-of-range values and orders the corners', () => {
    expect(parsePalletDetectionResponse('{"trays":[{"bbox_2d":[500,900,-50,100]}]}')).toEqual([[0, 0.1, 0.5, 0.9]]);
  });
  it('drops boxes that are too small', () => {
    expect(parsePalletDetectionResponse('{"trays":[{"bbox_2d":[100,100,110,110]},{"bbox_2d":[0,0,500,500]}]}')).toEqual([[0, 0, 0.5, 0.5]]);
  });
  it('reads the model\'s usual list with labels and broken brackets', () => {
    expect(parsePalletDetectionResponse('```json\n[\n\t{"bbox_2d": [428, 264, 598, 568], "label": "tray"}\n]\n```')).toEqual([[0.428, 0.264, 0.598, 0.568]]);
    expect(parsePalletDetectionResponse('{"trays":[{"bbox_2d":410,226,598,557]}]}')).toEqual([[0.41, 0.226, 0.598, 0.557]]);
  });
  it.each(['[]', '```json\n[]\n```'])('returns an empty list for no trays: %s', (text) => {
    expect(parsePalletDetectionResponse(text)).toEqual([]);
  });
  it('returns an empty list for no trays', () => {
    expect(parsePalletDetectionResponse('{"trays":[]}')).toEqual([]);
  });
  it('keeps at most 32 boxes', () => {
    const trays = Array.from({ length: 40 }, (_, i) => {
      const [x, y] = [(i % 8) * 120, Math.floor(i / 8) * 190];
      return { bbox_2d: [x, y, x + 100, y + 150] };
    });
    expect(parsePalletDetectionResponse(JSON.stringify({ trays }))).toHaveLength(32);
  });
  it('throws for a truncated answer', () => {
    expect(() => parsePalletDetectionResponse('```json\n[{"bbox_2d":[100,200,500,800]},{"bbox_2d":[600,200,')).toThrow();
  });
  it.each([
    '[{"bbox_2d":[100,200,500,800]}',
    '[\n  {"bbox_2d":[100,200,500,800]},\n  {"bbox_2d":[600,200]}\n]',
  ])('throws for an answer cut at an object boundary or with a short box: %s', (text) => {
    expect(() => parsePalletDetectionResponse(text)).toThrow();
  });
  it('throws when the model answered in pixels', () => {
    expect(() => parsePalletDetectionResponse('[{"bbox_2d":[100,200,1500,800]}]')).toThrow();
  });
  it('throws when the model answered in 0-1', () => {
    expect(() => parsePalletDetectionResponse('[{"bbox_2d":[0.1,0.2,0.5,0.8]}]')).toThrow();
  });
  it('throws when every box is invalid', () => {
    expect(() => parsePalletDetectionResponse('[{"bbox_2d":[100,100,110,110]},{"bbox_2d":[500,500,500,900]}]')).toThrow();
  });
  it('keeps one box for two heavily overlapping boxes', () => {
    expect(parsePalletDetectionResponse('[{"bbox_2d":[100,100,500,500]},{"bbox_2d":[110,110,510,510]}]')).toEqual([[0.1, 0.1, 0.5, 0.5]]);
  });
  it('drops a part box inside a tray box', () => {
    expect(parsePalletDetectionResponse('[{"bbox_2d":[300,300,400,400]},{"bbox_2d":[100,100,800,800]}]')).toEqual([[0.1, 0.1, 0.8, 0.8]]);
  });
  it.each(['not json', '{"foo":1}', '"text"', ''])('throws for an unreadable answer: %s', (text) => {
    expect(() => parsePalletDetectionResponse(text)).toThrow();
  });
});

describe('detectPalletBoxes', () => {
  it('asks the vision port with the fixed settings', async () => {
    inference.complete.mockResolvedValue({ rawText: '{"trays":[]}' });
    const jpeg = Buffer.from('jpeg');
    expect(await detectPalletBoxes(jpeg)).toEqual([]);
    expect(inference.complete.mock.calls[0][0]).toMatchObject({
      imageBytes: jpeg, mimeType: 'image/jpeg', background: true, temperature: 0, maxTokens: 1200, timeoutMs: 30_000,
    });
    expect(inference.complete.mock.calls[0][0].jsonOutput).toBeUndefined();
  });
  it('does not call the LLM when its destination is not in-house', async () => {
    inference.baseUrl = 'https://api.example.com/v1';
    await expect(detectPalletBoxes(Buffer.from('x'))).rejects.toThrow();
    expect(inference.complete).not.toHaveBeenCalled();
  });
  it('refuses redirects and turns a failed call into an unavailable error', async () => {
    inference.complete.mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    await expect(detectPalletBoxes(Buffer.from('x'))).rejects.toBeInstanceOf(PalletDetectionUnavailableError);
    expect(inference.complete.mock.calls[0][0].rejectRedirects).toBe(true);
    inference.complete.mockRejectedValue(new Error('Inference vision upstream error: HTTP 502'));
    await expect(detectPalletBoxes(Buffer.from('x'))).rejects.toBeInstanceOf(PalletDetectionUnavailableError);
  });
  it('passes a deferred (busy) answer through', async () => {
    inference.complete.mockRejectedValue(new InferenceDeferredError());
    await expect(detectPalletBoxes(Buffer.from('x'))).rejects.toBeInstanceOf(InferenceDeferredError);
  });
  it('throws when inference is not configured', async () => {
    inference.configured = false;
    await expect(detectPalletBoxes(Buffer.from('x'))).rejects.toThrow();
  });
});
