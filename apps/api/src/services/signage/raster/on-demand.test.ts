import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { env } from '../../../config/env.js';
import { logger } from '../../../lib/logger.js';
import { closeSharedChromium, getSharedChromium, withSignageChromium } from '../loan-grid/playwright/playwright-browser-pool.js';
import { SignageRenderScheduler } from '../signage-render-scheduler.js';
import { drawRaster, ScheduledRaster } from './raster.js';
import { executeSharp, type SharpJob } from './sharp-executor.js';
import { SharpProcess, SharpProcessError } from './sharp-process.js';
import { signageCanvasLayoutSchema } from '../signage-canvas.js';
import { SignageRenderer } from '../signage.renderer.js';
import { prisma } from '../../../lib/prisma.js';

const original = env.SIGNAGE_RENDER_RUNNER;
const job = { svg: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="5" height="5"/></svg>', format: 'png' } as const;
const browser = () => ({ once: vi.fn(), isConnected: () => true, close: vi.fn(async () => undefined) });
beforeEach(() => {
  env.SIGNAGE_RENDER_RUNNER = 'on_demand';
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(chromium, 'launch').mockResolvedValue(browser() as unknown as Browser);
});
afterEach(async () => {
  vi.useRealTimers();
  await closeSharedChromium();
  env.SIGNAGE_RENDER_RUNNER = original;
  vi.restoreAllMocks();
});

it('imports only the sharp executor and node builtins in the entry point', async () => {
  const source = await readFile(new URL('./sharp-child.ts', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/(?:\bfrom\s*|\b(?:import|require)\s*\(?\s*)['"]([^'"]+)['"]/g)].map(m => m[1]);
  expect(imports.filter(name => !name.startsWith('node:'))).toEqual(['./sharp-executor.js']);
});

it('matches concurrent SVG, file, buffer and composite jobs byte for byte in one real child', async () => {
  const child = new SharpProcess({});
  const dir = await mkdtemp(join(tmpdir(), 'sharp-test-'));
  const path = join(dir, 'image.svg');
  await writeFile(path, job.svg);
  try {
    const buffer = await executeSharp(job);
    const jobs: SharpJob[] = [job, { path, format: 'jpeg' }, { buffer, format: 'png' },
      { buffer, composite: [{ input: buffer, left: 0, top: 0 }], format: 'jpeg', quality: 80 }];
    const results = await Promise.all(jobs.map(input => child.execute(input)));
    expect(results.every(Buffer.isBuffer)).toBe(true);
    expect(results).toEqual(await Promise.all(jobs.map(executeSharp)));
    expect(child.metrics.sharpProcessStarts).toBe(1);
  } finally {
    await child.close();
    await unlink(path);
    await rmdir(dir);
  }
  expect(child.metrics.sharpMaxRssKiB).toBeGreaterThan(0);
  expect(child.pid).toBeNull();
});

it.each(['crash', 'timeout'])('rejects all pending work on %s and restarts for the next device', async mode => {
  const child = new SharpProcess({});
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const results = Promise.allSettled([child.execute(job), child.execute(job)]);
    const pid = child.pid!;
    if (mode === 'timeout') {
      process.kill(pid, 'SIGSTOP');
      vi.advanceTimersByTime(59_999);
      expect(child.pid).toBe(pid);
      vi.advanceTimersByTime(1);
    } else process.kill(pid, 'SIGKILL');
    vi.useRealTimers();
    expect((await results).map(x => x.status === 'rejected' && x.reason instanceof SharpProcessError)).toEqual([true, true]);
    expect(await child.execute(job)).toEqual(await executeSharp(job));
    expect(child.metrics.sharpProcessStarts).toBe(2);
  } finally {
    vi.useRealTimers();
    await child.close();
  }
});

it('finishes the update when the child cannot be spawned and emits no exit', async () => {
  const child = Object.assign(new EventEmitter(), { pid: undefined, connected: false, send: vi.fn() });
  vi.resetModules();
  vi.doMock('node:child_process', () => ({ fork: () => child }));
  try {
    const { SharpProcess: Isolated } = await import('./sharp-process.js');
    const failed = new Isolated({});
    const result = failed.execute(job);
    child.emit('error', new Error('spawn EMFILE'));
    await expect(result).rejects.toThrow('spawn EMFILE');
    await failed.close();
  } finally {
    vi.doUnmock('node:child_process');
    vi.resetModules();
  }
});

it.each([false, true])('closes at update end (failure=%s) and starts nothing on cache hits', async fail => {
  let pid: number | null = null;
  const renderCurrentContent = async () => {
    await drawRaster(job);
    pid = scheduler.getTelemetrySnapshot().workerPid;
    await drawRaster({ ...job, format: 'jpeg' });
    if (fail) throw new Error('render failed');
  };
  const scheduler = new SignageRenderScheduler({ renderCurrentContent } as never);
  const run = () => scheduler['runScheduledRender']('scheduled');
  await run();
  expect(pid).toEqual(expect.any(Number));
  expect(() => process.kill(pid!, 0)).toThrow();
  expect(scheduler.getTelemetrySnapshot()).toMatchObject({ runner: 'on_demand', workerPid: null, isRendering: false });
  if (!fail) {
    expect(logger.info).toHaveBeenLastCalledWith(expect.objectContaining({ sharpProcessStarts: 1 }), 'Scheduled signage render completed');
    await run();
    expect(logger.info).toHaveBeenLastCalledWith(expect.objectContaining({ sharpProcessStarts: 0 }), 'Scheduled signage render completed');
    expect(chromium.launch).not.toHaveBeenCalled();
  }
});

it('keeps admin capture and PDF alive across scheduled release', async () => {
  const pdf = browser();
  const capture = browser();
  vi.mocked(chromium.launch).mockResolvedValueOnce(pdf as unknown as Browser).mockResolvedValueOnce(capture as unknown as Browser);
  await getSharedChromium();
  let finish!: () => void;
  const hold = new Promise<void>(resolve => { finish = resolve; });
  let admin!: Promise<void>;
  const scheduler = new SignageRenderScheduler({ renderCurrentContent: async () => {
    admin = withSignageChromium(async get => {
      expect(await get()).toBe(capture);
      await hold;
    });
  } } as never, 30, () => withSignageChromium(get => get()));
  await scheduler['runScheduledRender']('scheduled');
  expect(capture.close).not.toHaveBeenCalled();
  finish();
  await admin;
  expect(capture.close).toHaveBeenCalledOnce();
  expect(await getSharedChromium()).toBe(pdf);
  expect(pdf.close).not.toHaveBeenCalled();
  expect(chromium.launch).toHaveBeenCalledTimes(2);
});

it('holds rendering through browser shutdown, drains on pause and resumes', async () => {
  const capture = browser();
  let finish!: () => void;
  capture.close.mockImplementationOnce(() => new Promise<undefined>(resolve => { finish = () => resolve(undefined); }));
  vi.mocked(chromium.launch).mockResolvedValue(capture as unknown as Browser);
  const renderCurrentContent = vi.fn(() => drawRaster(job));
  const scheduler = new SignageRenderScheduler({ renderCurrentContent } as never, 30, () => withSignageChromium(get => get()));
  try {
    await scheduler.resumeAfterDeploy();
    const pause = scheduler.pauseForDeploy();
    await vi.waitFor(() => expect(capture.close).toHaveBeenCalledOnce(), { timeout: 10000 });
    expect(scheduler.getTelemetrySnapshot()).toMatchObject({ isRendering: true, workerPid: null });
    finish();
    await pause;
    expect(scheduler.getTelemetrySnapshot()).toMatchObject({ isRendering: false, isRunning: false, workerPid: null });
    await scheduler.resumeAfterDeploy();
    expect(scheduler.isRunning()).toBe(true);
  } finally {
    finish?.();
    await scheduler.pauseForDeploy();
  }
  expect(renderCurrentContent).toHaveBeenCalledTimes(2);
});

it.each([
  ['lost child', new SharpProcessError('Sharp child exited'), true],
  ['broken picture', new Error('unsupported image format'), false],
])('keeps the previous image only when a part is missing because of a %s', async (_name, error, fails) => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const renderer = new SignageRenderer({} as never);
  renderer['visualizationService'].renderToBuffer = async () => { throw error; };
  const visualization = { kind: 'visualization', id: 'v', x: 0, y: 0, width: 100, height: 100, title: '進捗', dataSourceType: 'production_schedule', dataSourceConfig: { view: 'kpi' }, rendererType: 'kpi_cards', rendererConfig: {} };
  const sharp = async (input: SharpJob) => {
    if ('path' in input) throw error;
    return Buffer.from('drawn');
  };
  const draw = (render: () => Promise<unknown>) => new ScheduledRaster().measure(render, sharp).then(() => 'drawn', reason => reason);
  const file = new URL('./sharp-child.ts', import.meta.url).pathname;
  expect(await draw(() => renderer['encodeLocalImageAsBase64'](file, 10, 10, 'contain'))).toBe(fails ? error : 'drawn');
  const layout = signageCanvasLayoutSchema.parse({ layout: 'CANVAS', width: 1920, height: 1080, backgroundColor: '#000000', elements: [visualization] });
  expect(await draw(() => renderer['renderCanvasLayout'](layout))).toBe(fails ? error : 'drawn');
});

it('waits for both split panes before reporting that one failed', async () => {
  vi.spyOn(prisma.visualizationDashboard, 'findUnique').mockImplementation((({ where }: { where: { id: string } }) =>
    Promise.resolve({ id: where.id, enabled: true, rendererType: where.id === 'left' ? 'measuring_instrument_loan_inspection' : 'uninspected_machines' })) as never);
  const renderer = new SignageRenderer({} as never);
  let finished = false;
  renderer['renderVisualizationDashboard'] = async (id: string) => {
    if (id === 'left') throw new Error('left failed');
    await new Promise(resolve => setTimeout(resolve, 20));
    finished = true;
    return Buffer.from('right');
  };
  await expect(renderer['renderSplitWithPanes'](
    { kind: 'visualization', visualizationDashboardId: 'left' }, { kind: 'visualization', visualizationDashboardId: 'right' },
  )).rejects.toThrow('left failed');
  expect(finished).toBe(true);
});

it('keeps a finished picture when closing Chromium fails', async () => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const capture = browser();
  capture.close.mockRejectedValueOnce(new Error('close failed'));
  vi.mocked(chromium.launch).mockResolvedValueOnce(capture as unknown as Browser);
  await expect(withSignageChromium(async get => { await get(); return 'picture'; })).resolves.toBe('picture');
});
