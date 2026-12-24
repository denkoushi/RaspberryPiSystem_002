import { getSharedChromium } from './playwright-browser-pool.js';

export type HtmlJob = { html: string; width: number; height: number; deviceScaleFactor: number };

export async function renderHtml({ html, width, height, deviceScaleFactor }: HtmlJob): Promise<Buffer> {
  const browser = await getSharedChromium();
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor,
  });

  const page = await context.newPage();
  try {
    await page.route('**/*', async (route) => {
      const protocol = new URL(route.request().url()).protocol;
      if (protocol === 'data:' || protocol === 'about:') await route.continue();
      else await route.abort();
    });
    await page.setContent(html, { waitUntil: 'domcontentloaded' });
    const pngBuffer = await page.screenshot({
      type: 'png',
      omitBackground: true,
    });
    return Buffer.isBuffer(pngBuffer) ? pngBuffer : Buffer.from(pngBuffer);
  } finally {
    await page.close().catch(() => undefined);
    await context.close().catch(() => undefined);
  }
}
