import { runInNewContext } from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
type InterceptedRoute = { request: () => { url: () => string }; abort: () => unknown; continue: () => unknown };
const mocks = vi.hoisted(() => ({ route: vi.fn<(pattern: string, handler: (route: InterceptedRoute) => Promise<void>) => Promise<void>>(), setContent: vi.fn(), evaluate: vi.fn(async (_expression: string): Promise<boolean> => true), close: vi.fn(async () => undefined), screenshot: vi.fn(async () => Buffer.from('png')) }));
vi.mock('../playwright-browser-pool.js', () => ({ withSignageChromium: (use: (getBrowser: () => Promise<unknown>) => unknown) => use(async () => ({ newContext: async () => ({ newPage: async () => mocks, close: mocks.close }) })) }));
vi.mock('../../html/loan-grid-document.js', () => ({ buildLoanGridHtmlDocument: () => '<html></html>' }));
import { PlaywrightLoanGridRasterizer } from '../playwright-loan-grid-rasterizer.js';
import { renderHtml } from '../render-html.js';
import type { LoanGridRenderRequest } from '../../loan-grid-rasterizer.port.js';

describe('loan grid image loading', () => {
  const job = { html: '<img>', width: 1, height: 1, deviceScaleFactor: 1 };
  const png = Buffer.from('png');
  it('takes the screenshot after images are ready', async () => {
    await expect(renderHtml(job)).resolves.toEqual({ png, complete: true });
    expect(mocks.evaluate.mock.invocationCallOrder[0]).toBeLessThan(mocks.screenshot.mock.invocationCallOrder[0]!);
  });
  it('waits for healthy photos even after another decode fails', async () => {
    let ready = false;
    const images = [
      { decode: async () => { throw new Error('broken'); } },
      { decode: async () => { await new Promise(resolve => setImmediate(resolve)); ready = true; } },
    ];
    mocks.evaluate.mockImplementationOnce((expression: string) => runInNewContext(expression, { document: { images } }));
    mocks.screenshot.mockImplementationOnce(async () => {
      expect(ready).toBe(true);
      return png;
    });
    await expect(renderHtml(job)).resolves.toEqual({ png, complete: false });
  });
  it.each([
    ['broken', async () => false],
    ['unavailable', async () => { throw new Error('page crashed'); }],
    ['never ready', () => new Promise<boolean>(() => undefined)],
  ])('still takes the screenshot when images are %s', async (_name, evaluate) => {
    mocks.evaluate.mockImplementationOnce(evaluate);
    await expect(renderHtml(job)).resolves.toEqual({ png, complete: false });
  }, 15_000);
});

describe('loan grid browser network isolation', () => {
  beforeEach(() => vi.clearAllMocks());
  it('installs interception before rendering and preserves screenshot output', async () => {
    const result = await new PlaywrightLoanGridRasterizer().render({ config: { width: 100, height: 50 }, layout: { overflowCount: 2 } } as LoanGridRenderRequest);
    expect(mocks.route.mock.invocationCallOrder[0]).toBeLessThan(mocks.setContent.mock.invocationCallOrder[0]!);
    expect(result).toMatchObject({ kind: 'raster_png', pngBuffer: Buffer.from('png'), overflowCount: 2 });
    const intercept = mocks.route.mock.calls[0]![1]!;
    for (const url of ['https://example.com/image', 'http://127.0.0.1/', 'file:///tmp/image']) {
      const route = { request: () => ({ url: () => url }), abort: vi.fn(), continue: vi.fn() };
      await intercept(route);
      expect(route.abort).toHaveBeenCalledOnce();
      expect(route.continue).not.toHaveBeenCalled();
    }
    for (const url of ['data:image/png;base64,AA==', 'about:blank']) {
      const route = { request: () => ({ url: () => url }), abort: vi.fn(), continue: vi.fn() };
      await intercept(route);
      expect(route.continue).toHaveBeenCalledOnce();
      expect(route.abort).not.toHaveBeenCalled();
    }
  });
});
