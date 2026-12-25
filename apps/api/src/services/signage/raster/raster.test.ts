import { mkdtemp, readFile, rmdir, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, expect, it, vi } from 'vitest';
import { drawRaster, ScheduledRaster } from './raster.js';
import * as chromium from '../loan-grid/playwright/render-html.js';
import * as executor from './sharp-executor.js';

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="12"><circle cx="6" cy="6" r="5" fill="red"/></svg>';
const job = { svg, format: 'png' } as const;
afterEach(() => vi.restoreAllMocks());

it('keeps the sharp executor independent of application modules', async () => {
  const source = await readFile(new URL('./sharp-executor.ts', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/(?:\bfrom\s*|\b(?:import|require)\s*\(?\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
  expect(imports).toContain('sharp');
  expect(imports.every((name) => name === 'sharp' || name.startsWith('node:'))).toBe(true);
});

it('matches direct sharp pipelines byte for byte', async () => {
  const jpeg = { quality: 90, mozjpeg: true } as const;
  const input = Buffer.from(svg);
  const png = await sharp(input).png().toBuffer();
  expect((await drawRaster(job)).equals(png)).toBe(true);
  const cases: [executor.SharpJob, sharp.Sharp][] = [
    [{ svg, density: 300, resize: { width: 60, height: 40, fit: 'fill' }, format: 'jpeg', ...jpeg },
      sharp(input, { density: 300 }).resize(60, 40, { fit: 'fill' }).jpeg(jpeg)],
    [{ svg, density: 240, format: 'jpeg', ...jpeg }, sharp(input, { density: 240 }).jpeg(jpeg)],
    [{ buffer: png, resize: { width: 30, height: 30, fit: 'contain', background: '#020617' }, format: 'jpeg' },
      sharp(png).resize(30, 30, { fit: 'contain', background: '#020617' }).jpeg()],
    [{ svg, resize: { width: 50, height: 40 }, composite: [{ input: png, left: 3, top: 1 }], format: 'jpeg', ...jpeg },
      sharp(input).resize(50, 40).composite([{ input: png, left: 3, top: 1 }]).jpeg(jpeg)],
  ];
  for (const [request, direct] of cases) {
    expect((await drawRaster(request)).equals(await direct.toBuffer())).toBe(true);
  }
});

it('coalesces concurrent jobs, drops unused entries and never caches previews', async () => {
  const cycles = new ScheduledRaster();
  const spy = vi.spyOn(executor, 'executeSharp');
  const draw = () => drawRaster(job);
  await cycles.measure(() => Promise.all([draw(), draw()]));
  expect(spy).toHaveBeenCalledOnce();
  await cycles.measure(() => drawRaster({ ...job, density: 220 }));
  await cycles.measure(draw);
  expect(spy).toHaveBeenCalledTimes(3);
  await Promise.all([draw(), draw()]);
  expect(spy).toHaveBeenCalledTimes(5);
});

it('retries a failed job on the next update', async () => {
  const cycles = new ScheduledRaster();
  const spy = vi.spyOn(executor, 'executeSharp').mockRejectedValueOnce(new Error('failed'));
  await expect(cycles.measure(() => drawRaster(job))).rejects.toThrow('failed');
  await cycles.measure(() => drawRaster(job));
  expect(spy).toHaveBeenCalledTimes(2);
});

it('shares an incomplete HTML image within one update but redraws it on the next', async () => {
  const cycles = new ScheduledRaster();
  const png = Buffer.from('png');
  const spy = vi.spyOn(chromium, 'renderHtml')
    .mockResolvedValueOnce({ png, complete: false })
    .mockResolvedValue({ png, complete: true });
  const draw = () => drawRaster({ html: '<img>', width: 1, height: 1, deviceScaleFactor: 1 });
  expect(await cycles.measure(() => Promise.all([draw(), draw()])))
    .toMatchObject({ rasterCount: 1, rasterReuseCount: 1, rasterIncompleteCount: 1, rasterKeptBytes: 0 });
  expect(await cycles.measure(draw)).toMatchObject({ rasterCount: 1, rasterIncompleteCount: 0 });
  expect(await cycles.measure(draw)).toMatchObject({ rasterCount: 0, rasterReuseCount: 1 });
  expect(spy).toHaveBeenCalledTimes(2);
});

it('invalidates files on mtime or size changes and propagates missing files', async () => {
  const cycles = new ScheduledRaster();
  const dir = await mkdtemp(join(tmpdir(), 'signage-'));
  const path = join(dir, 'image.svg');
  const run = () => cycles.measure(() => drawRaster({ path, format: 'png' }));
  try {
    await writeFile(path, svg);
    await utimes(path, 100, 100);
    expect((await run()).rasterCount).toBe(1);
    expect((await run()).rasterCount).toBe(0);
    await writeFile(path, svg.replace('red', 'tan'));
    await utimes(path, 200, 200);
    expect((await run()).rasterCount).toBe(1);
    await writeFile(path, svg.replace('red', 'blue'));
    await utimes(path, 200, 200);
    expect((await run()).rasterCount).toBe(1);
  } finally {
    await unlink(path);
    await rmdir(dir);
  }
  await expect(run()).rejects.toMatchObject({ code: 'ENOENT' });
});
