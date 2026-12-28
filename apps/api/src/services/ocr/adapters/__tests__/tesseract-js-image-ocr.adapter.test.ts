import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createWorker = vi.hoisted(() => vi.fn());
vi.mock('tesseract.js', () => ({ createWorker, PSM: { AUTO: '3', SPARSE_TEXT: '11' } }));

import { TesseractJsImageOcrAdapter } from '../tesseract-js-image-ocr.adapter.js';

const input = { imageBytes: Buffer.from('x'), mimeType: 'image/png' as const };
const dataHash = createHash('sha256').update('data').digest('base64');
const hashes = { eng: dataHash, jpn: dataHash };

describe('TesseractJsImageOcrAdapter worker setup', () => {
  let tmp: string;
  const download = vi.fn();
  beforeEach(async () => {
    createWorker.mockReset();
    tmp = await mkdtemp(join(tmpdir(), 'tesseract-adapter-test-'));
    vi.stubEnv('TMPDIR', tmp);
    download.mockReset().mockImplementation(async () => new Response('data'));
    vi.stubGlobal('fetch', download);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(tmp, { recursive: true, force: true });
  });

  it('does not start a worker while the language data cannot be downloaded, then recovers', async () => {
    download.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Response('', { status: 503 }));
    createWorker.mockResolvedValue({ setParameters: vi.fn(), recognize: vi.fn().mockResolvedValue({ data: { text: 'ok', words: [] } }), terminate: vi.fn() });
    const adapter = new TesseractJsImageOcrAdapter(hashes);
    const layout = { ...input, profile: 'partMeasurementDrawingDimensions' as const };

    await expect(adapter.runLayoutOcrOnImage(layout)).rejects.toThrow('offline');
    await expect(adapter.runLayoutOcrOnImage(layout)).rejects.toThrow('HTTP 503');
    expect(createWorker).not.toHaveBeenCalled();
    await adapter.runLayoutOcrOnImage(layout);
    expect(createWorker.mock.calls[0]![2]).toMatchObject({ cachePath: join(tmp, 'tesseract-lang') });
    expect(await readdir(join(tmp, 'tesseract-lang'))).toEqual(['eng.traineddata']);

    await new TesseractJsImageOcrAdapter(hashes).runLayoutOcrOnImage(layout);
    expect(download).toHaveBeenCalledTimes(3);
  });

  it('rejects a SHA-256 mismatch without writing files or starting a worker, then retries successfully', async () => {
    download.mockResolvedValueOnce(new Response('corrupt'));
    const recognize = vi.fn().mockResolvedValue({ data: { text: 'ok' } });
    createWorker.mockResolvedValue({ setParameters: vi.fn(), recognize, terminate: vi.fn() });
    const adapter = new TesseractJsImageOcrAdapter(hashes);
    const drawing = { ...input, profile: 'partMeasurementDrawingDimensions' as const };

    await expect(adapter.runOcrOnImage(drawing)).rejects.toThrow('SHA-256 mismatch');
    expect(await readdir(join(tmp, 'tesseract-lang'))).toEqual([]);
    expect(createWorker).not.toHaveBeenCalled();
    await expect(adapter.runOcrOnImage(drawing)).resolves.toEqual({ text: 'ok', engine: 'tesseract.js' });
    expect(download).toHaveBeenCalledTimes(2);
    expect(createWorker).toHaveBeenCalledTimes(1);
  });

  it('rejects only that OCR when errorHandler fires while createWorker never settles, then retries setup', async () => {
    createWorker.mockImplementationOnce((_langs, _oem, options) => {
      queueMicrotask(() => options.errorHandler('Network error while fetching language data'));
      return new Promise(() => {});
    });
    const recognize = vi.fn().mockResolvedValue({ data: { text: ' ok ', words: [] } });
    createWorker.mockResolvedValueOnce({ setParameters: vi.fn(), recognize, terminate: vi.fn() });
    const adapter = new TesseractJsImageOcrAdapter(hashes);

    await expect(adapter.runOcrOnImage(input)).rejects.toThrow('Network error while fetching language data');
    await expect(adapter.runOcrOnImage(input)).resolves.toEqual({ text: 'ok', engine: 'tesseract.js' });
    expect(createWorker).toHaveBeenCalledTimes(2);
    expect(createWorker.mock.calls[0]![0]).toBe('jpn+eng');
  });

  it('keeps the worker after a successful setup and passes recognize failures to the caller', async () => {
    const recognize = vi.fn().mockRejectedValue(new Error('recognize failed'));
    createWorker.mockResolvedValue({ setParameters: vi.fn(), recognize, terminate: vi.fn() });
    const adapter = new TesseractJsImageOcrAdapter(hashes);

    await expect(adapter.runLayoutOcrOnImage({ ...input, profile: 'partMeasurementDrawingDimensions' })).rejects.toThrow('recognize failed');
    await expect(adapter.runLayoutOcrOnImage({ ...input, profile: 'partMeasurementDrawingDimensions' })).rejects.toThrow('recognize failed');
    expect(createWorker).toHaveBeenCalledTimes(1);
    expect(createWorker.mock.calls[0]![0]).toBe('eng');
  });
});
