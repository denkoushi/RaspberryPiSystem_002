import { setTimeout as sleep } from 'node:timers/promises';
import type { Page } from 'playwright';
import { getSharedChromium } from './playwright-browser-pool.js';

export type HtmlJob = { html: string; width: number; height: number; deviceScaleFactor: number };

const IMAGE_WAIT_MS = 3000;

/** False when an image is broken or not ready in time; the caller still takes the screenshot. */
function waitForImages(page: Page): Promise<boolean> {
  const decoded = page.evaluate<boolean>(
    'Promise.all(Array.from(document.images, (image) => image.decode())).then(() => true, () => false)',
  ).catch(() => false);
  return Promise.race([decoded, sleep(IMAGE_WAIT_MS, false)]);
}

/** `complete` is false when an embedded image may be missing from the PNG. */
export async function renderHtml(
  { html, width, height, deviceScaleFactor }: HtmlJob,
): Promise<{ png: Buffer; complete: boolean }> {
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
    const complete = await waitForImages(page);
    const pngBuffer = await page.screenshot({
      type: 'png',
      omitBackground: true,
    });
    return { png: Buffer.isBuffer(pngBuffer) ? pngBuffer : Buffer.from(pngBuffer), complete };
  } finally {
    await page.close().catch(() => undefined);
    await context.close().catch(() => undefined);
  }
}
