import { beforeEach, describe, expect, it, vi } from 'vitest';

const createWorker = vi.hoisted(() => vi.fn());
vi.mock('tesseract.js', () => ({ createWorker, PSM: { AUTO: '3', SPARSE_TEXT: '11' } }));

import { TesseractJsImageOcrAdapter } from '../tesseract-js-image-ocr.adapter.js';

const input = { imageBytes: Buffer.from('x'), mimeType: 'image/png' as const };

describe('TesseractJsImageOcrAdapter worker setup', () => {
  beforeEach(() => createWorker.mockReset());

  it('rejects only that OCR when errorHandler fires while createWorker never settles, then retries setup', async () => {
    createWorker.mockImplementationOnce((_langs, _oem, options) => {
      queueMicrotask(() => options.errorHandler('Network error while fetching language data'));
      return new Promise(() => {});
    });
    const recognize = vi.fn().mockResolvedValue({ data: { text: ' ok ', words: [] } });
    createWorker.mockResolvedValueOnce({ setParameters: vi.fn(), recognize, terminate: vi.fn() });
    const adapter = new TesseractJsImageOcrAdapter();

    await expect(adapter.runOcrOnImage(input)).rejects.toThrow('Network error while fetching language data');
    await expect(adapter.runOcrOnImage(input)).resolves.toEqual({ text: 'ok', engine: 'tesseract.js' });
    expect(createWorker).toHaveBeenCalledTimes(2);
    expect(createWorker.mock.calls[0]![0]).toBe('jpn+eng');
  });

  it('keeps the worker after a successful setup and passes recognize failures to the caller', async () => {
    const recognize = vi.fn().mockRejectedValue(new Error('recognize failed'));
    createWorker.mockResolvedValue({ setParameters: vi.fn(), recognize, terminate: vi.fn() });
    const adapter = new TesseractJsImageOcrAdapter();

    await expect(adapter.runLayoutOcrOnImage({ ...input, profile: 'partMeasurementDrawingDimensions' })).rejects.toThrow('recognize failed');
    await expect(adapter.runLayoutOcrOnImage({ ...input, profile: 'partMeasurementDrawingDimensions' })).rejects.toThrow('recognize failed');
    expect(createWorker).toHaveBeenCalledTimes(1);
    expect(createWorker.mock.calls[0]![0]).toBe('eng');
  });
});
