import { mkdtemp, rm } from 'fs/promises';
import os from 'os';
import path from 'path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const execFileMock = vi.hoisted(() => vi.fn());

vi.mock('child_process', () => ({
  execFile: (file: string, args: string[], options: unknown, callback: (error: Error | null, result: { stdout: string }) => void) => {
    callback(null, { stdout: execFileMock(file, args, options) ?? '' });
  }
}));

vi.mock('../logger.js', () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() }
}));

import { convertPdfToImages, PDF_CONVERT_DEFAULT_TIMEOUT_MS, readPdfPageLandscape } from '../pdf-converter.js';

describe('convertPdfToImages', () => {
  let tempDir: string | undefined;

  afterEach(async () => {
    execFileMock.mockReset();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  });

  it('applies the default timeout and converts every page when no limit is given', async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'pdf-converter-test-'));
    await convertPdfToImages('/tmp/in.pdf', tempDir, { prefix: 'page' });

    const [file, args, options] = execFileMock.mock.calls[0];
    expect(file).toBe('pdftoppm');
    expect(args).not.toContain('-l');
    expect(options).toEqual({ timeout: PDF_CONVERT_DEFAULT_TIMEOUT_MS });
  });

  it('passes the last page and timeout to pdftoppm', async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'pdf-converter-test-'));
    await convertPdfToImages('/tmp/in.pdf', tempDir, { prefix: 'page', lastPage: 41, timeoutMs: 120_000 });

    const [, args, options] = execFileMock.mock.calls[0];
    expect(args).toEqual(['-jpeg', '-r', '144', '-jpegopt', 'quality=85', '-l', '41', '/tmp/in.pdf', path.join(tempDir, 'page')]);
    expect(options).toEqual({ timeout: 120_000 });
  });

  it('uses the requested page MediaBox and rotation, even when the crop box has different proportions', async () => {
    execFileMock.mockReturnValue('Page    2 rot: 90\nPage    2 MediaBox: -10 0 600 800\nPage    2 CropBox: 0 0 600 500\n');
    await expect(readPdfPageLandscape('/tmp/in.pdf', 1)).resolves.toBe(true);
    expect(execFileMock.mock.calls[0].slice(0, 2)).toEqual(['pdfinfo', ['-f', '2', '-l', '2', '-box', '/tmp/in.pdf']]);
  });
});
