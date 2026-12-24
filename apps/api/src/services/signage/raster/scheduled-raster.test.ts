import { afterEach, expect, it, vi } from 'vitest';
import { logger } from '../../../lib/logger.js';
import { SignageRenderStorage } from '../../../lib/signage-render-storage.js';
import { PlaywrightLoanGridRasterizer } from '../loan-grid/playwright/playwright-loan-grid-rasterizer.js';
import * as chromium from '../loan-grid/playwright/render-html.js';
import { SignageRenderer } from '../signage.renderer.js';
import { SignageRenderScheduler } from '../signage-render-scheduler.js';
import * as executor from './sharp-executor.js';

afterEach(() => vi.restoreAllMocks());

it('saves every device on cache hits and redraws only the outer SVG for CPU changes', async () => {
  const devices = Array.from({ length: 19 }, (_, i) => String(i));
  const renderer = new SignageRenderer({
    listSignageRenderClientDeviceIds: async () => devices,
    getContent: async () => ({ contentType: 'TOOLS', displayMode: 'SINGLE', tools: [] }),
  } as never);
  const internals = renderer as unknown as {
    loanGridRasterizer: PlaywrightLoanGridRasterizer;
    getClientSystemMetricsText(): Promise<string>;
  };
  internals.loanGridRasterizer = new PlaywrightLoanGridRasterizer();
  const cpu = vi.spyOn(internals, 'getClientSystemMetricsText').mockResolvedValue('CPU 5% Temp 42°C');
  const html = vi.spyOn(chromium, 'renderHtml').mockResolvedValue({ png: Buffer.from('png'), complete: true });
  const sharp = vi.spyOn(executor, 'executeSharp').mockResolvedValue(Buffer.from('jpeg'));
  const save = vi.spyOn(SignageRenderStorage, 'saveRenderedImageForClient')
    .mockResolvedValue({ filename: 'current.jpg', filePath: 'current.jpg' });
  const log = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  const scheduler = new SignageRenderScheduler(renderer);
  const run = () => scheduler['runScheduledRender']('scheduled');
  const completed = 'Scheduled signage render completed';

  await run();
  expect(log).toHaveBeenCalledWith(expect.objectContaining({
    rasterCount: 2, rasterReuseCount: 0, rasterDurationMs: expect.any(Number), eventLoopDelayMaxMs: expect.any(Number),
  }), completed);
  expect(save.mock.calls.map(([, id]) => id)).toEqual(devices);
  save.mockClear();
  await run();
  expect(log).toHaveBeenCalledWith(expect.objectContaining({ rasterCount: 0, rasterReuseCount: 2 }), completed);
  expect(save.mock.calls.map(([, id]) => id)).toEqual(devices);
  expect(sharp).toHaveBeenCalledOnce();
  cpu.mockResolvedValue('CPU 9% Temp 42°C');
  await run();
  expect(log).toHaveBeenCalledWith(expect.objectContaining({ rasterCount: 1, rasterReuseCount: 1 }), completed);
  expect(html).toHaveBeenCalledOnce();
  expect(sharp).toHaveBeenCalledTimes(2);
  expect(sharp).toHaveBeenLastCalledWith(expect.objectContaining({ svg: expect.stringContaining('CPU 9%') }));
});
