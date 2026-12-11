import { projectOverlayElementToCrop, type ProcedureManualPrintPage, type ProcedureManualPrintPayload } from '@raspi-system/shared-types';
import sharp from 'sharp';
import type { Browser } from 'playwright';

import { env } from '../../config/env.js';
import { AssemblyProcedureImageStorage } from '../../lib/assembly-procedure-image-storage.js';
import { ASSEMBLY_PROCEDURE_ASSET_URL_PREFIX } from '../assembly-procedure-assets/assembly-procedure-asset-storage.port.js';
import { getAssemblyProcedureAssetStorage } from '../assembly-procedure-assets/local-assembly-procedure-asset-storage.adapter.js';
import { getSharedChromium } from '../signage/loan-grid/playwright/playwright-browser-pool.js';

import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { PdfStorageRenderAdapter } from '../kiosk-documents/adapters/pdf-storage-render.adapter.js';
import { mapAssemblyProcedureSequenceItem } from './assembly-procedure-sequence-item.js';
import { buildProcedureSteps, toSequenceDocument } from './assembly-procedure-sequence.service.js';
import type { resolvePublished } from './procedure-manual.service.js';

export type PdfProfile = { quality: number; scale: number };
export type PdfPageImage = { jpeg: Buffer; landscape: boolean };
type ImageResponse = { buffer: Buffer; contentType: string };

export interface ProcedureManualPdfRenderer {
  render(pages: ProcedureManualPrintPayload[], profile: PdfProfile): Promise<Buffer>;
}

const maxPdfPages = 25;
const renderTimeoutMs = 75_000;
const targetPdfBytes = 12_000_000;
const maxPdfBytes = 14_000_000;
const pdfProfiles: PdfProfile[] = [
  { quality: 90, scale: 2 },
  { quality: 75, scale: 2 },
  { quality: 60, scale: 1.5 },
  { quality: 45, scale: 1.25 },
];

const imagePrefix = '/api/storage/assembly-procedure-images/';
const portraitViewport = { width: 794, height: 1123 };
const landscapeViewport = { width: 1123, height: 794 };

export async function assembleProcedureManualPdf(browser: Browser, images: PdfPageImage[]): Promise<Buffer> {
  const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block' });
  try {
    await context.route('**/*', (route) => route.abort());
    const page = await context.newPage();
    try {
      const tags = images.map(({ jpeg, landscape }) =>
        `<section class="${landscape ? 'landscape' : 'portrait'}"><img src="data:image/jpeg;base64,${jpeg.toString('base64')}"></section>`
      ).join('');
      await page.setContent(`<!doctype html><meta charset="utf-8"><style>
        @page portrait { size: A4 portrait; margin: 0; }
        @page landscape { size: A4 landscape; margin: 0; }
        html, body { margin: 0; padding: 0; }
        section { break-after: page; }
        section:last-child { break-after: auto; }
        .portrait { page: portrait; }
        .landscape { page: landscape; }
        img { display: block; width: 100%; height: 296.5mm; }
        .landscape img { height: 209.5mm; }
        </style>${tags}`, { waitUntil: 'load' });
      return await page.pdf({ preferCSSPageSize: true, printBackground: true, tagged: false, outline: false });
    } finally {
      await page.close().catch(() => undefined);
    }
  } finally {
    await context.close();
  }
}

async function capturePages(
  browser: Browser,
  printUrl: URL,
  pages: ProcedureManualPrintPayload[],
  profile: PdfProfile
): Promise<PdfPageImage[]> {
  const context = await browser.newContext({
    viewport: portraitViewport,
    deviceScaleFactor: profile.scale,
    serviceWorkers: 'block',
    ignoreHTTPSErrors: printUrl.protocol === 'https:' && printUrl.hostname === 'gateway',
  });
  let sources = new Map<string, () => Promise<ImageResponse>>();
  let storageError: unknown;

  try {
    await context.routeWebSocket('**/*', (socket) => socket.close());
    await context.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== printUrl.origin || request.method() !== 'GET') return route.abort();

      const readImage = sources.get(url.pathname);
      if (readImage) {
        try {
          const { buffer, contentType } = await readImage();
          return await route.fulfill({ body: buffer, contentType });
        } catch (error) {
          storageError = error;
          return route.abort();
        }
      }

      if (url.href !== printUrl.href
        && !['script', 'stylesheet', 'font'].includes(request.resourceType())) return route.abort();
      if (url.pathname.startsWith('/api/')) return route.abort();

      // Keep redirects inside the same interception boundary.
      const response = await route.fetch({
        maxRedirects: 0,
        timeout: 15_000,
        // Avoid serving decompressed bytes with the Web slot's encoding header.
        headers: { ...request.headers(), 'accept-encoding': 'identity' },
      });
      try {
        if (response.status() >= 300 && response.status() < 400) return route.abort();
        await route.fulfill({ response });
      } finally {
        await response.dispose();
      }
    });

    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    try {
      await page.goto(printUrl.href, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => 'renderProcedureManualPrint' in window);
      const captures: PdfPageImage[] = [];
      for (const print of pages) {
        if (!print.pageUrl.startsWith(imagePrefix)) throw new Error('Invalid procedure page image URL');
        const image = await AssemblyProcedureImageStorage.readImage(print.pageUrl);
        const { width, height } = (await sharp(image.buffer).metadata()).autoOrient;
        const landscape = isProcedureManualPrintLandscape({ width, height }, print.crop);
        await page.setViewportSize(landscape ? landscapeViewport : portraitViewport);
        sources = new Map([[print.pageUrl, async () => image]]);
        const visibleImageIds: string[] = [];
        for (const overlay of print.overlays) {
          if (overlay.kind !== 'IMAGE' || !overlay.assetId) continue;
          if (print.crop && !projectOverlayElementToCrop(overlay, print.crop)) continue;

          const asset = print.assets[overlay.assetId];
          if (!asset?.url.startsWith(ASSEMBLY_PROCEDURE_ASSET_URL_PREFIX) || !asset.contentType.startsWith('image/')) {
            throw new Error('Missing procedure overlay image');
          }
          sources.set(asset.url, async () => ({
            buffer: await getAssemblyProcedureAssetStorage().read({ storageKey: asset.storageKey }),
            contentType: asset.contentType,
          }));
          visibleImageIds.push(overlay.id);
        }

        await page.evaluate((payload) => {
          (window as typeof window & {
            renderProcedureManualPrint: (page: typeof payload) => void;
          }).renderProcedureManualPrint(payload);
        }, print);
        await page.waitForFunction((overlayIds) => {
          const root = document.querySelector('[data-procedure-print]');
          const image = root?.querySelector<HTMLImageElement>('[data-testid="assembly-procedure-crop-view"] img, [data-testid="assembly-procedure-full-page-view"] img');
          // No named inner functions: tsx (dev) would inject a __name helper the page lacks.
          if (!(image?.complete && image.naturalWidth > 0)) return false;
          const overlays = new Map(Array.from(root!.querySelectorAll<HTMLElement>('[data-overlay-id]'),
            (element) => [element.dataset.overlayId, element]));
          return overlayIds.every((id) => {
            const img = overlays.get(id)?.querySelector('img');
            return Boolean(img?.complete && img.naturalWidth > 0);
          });
        }, visibleImageIds);
        await page.evaluate(async () => {
          await document.fonts.ready;
          await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        });
        const jpeg = await page.screenshot({ type: 'jpeg', quality: profile.quality, animations: 'disabled' });
        captures.push({ jpeg, landscape });
      }
      return captures;
    } catch (error) {
      throw storageError ?? error;
    } finally {
      await page.close().catch(() => undefined);
    }
  } finally {
    await context.close();
  }
}

export const procedureManualPdfRenderer: ProcedureManualPdfRenderer = {
  async render(pages, profile) {
    const baseUrl = env.SIGNAGE_WEB_CAPTURE_BASE_URL || process.env.BUSINESS_HERMES_WEB_BASE_URL?.trim();
    if (!baseUrl) throw new Error('Procedure print Web base URL is not configured');
    const printUrl = new URL('/assembly-procedure-print.html', baseUrl);
    const browser = await getSharedChromium();
    const images = await capturePages(browser, printUrl, pages, profile);
    return assembleProcedureManualPdf(browser, images);
  }
};

export function isProcedureManualPrintLandscape(
  { width, height }: { width: number; height: number },
  crop: ProcedureManualPrintPage['crop'],
): boolean {
  return width * (crop?.widthRatio ?? 1) > height * (crop?.heightRatio ?? 1);
}

export async function getProcedureManualPrintPages(document: NonNullable<Awaited<ReturnType<typeof resolvePublished>>>): Promise<ProcedureManualPrintPage[]> {
  if (document.pages.length > maxPdfPages) {
    throw new ApiError(413, `要領書が ${maxPdfPages} ページを超えています`, undefined, 'PROCEDURE_MAIL_TOO_MANY_PAGES');
  }
  const item = mapAssemblyProcedureSequenceItem({
    id: document.id, sortOrder: 0, label: null,
    assemblyProcedureDocumentId: document.id, assemblyProcedureDocument: document,
    kioskDocumentId: null, kioskDocument: null,
  });
  const sequenceDocument = await toSequenceDocument(
    item, new PdfStorageRenderAdapter(), new Map([[document.id, document.pages]]), new Map([[document.id, document.overlayElements]])
  );
  if (!sequenceDocument?.pages.length) {
    throw new ApiError(422, '画像のある要領書だけ送信できます', undefined, 'PROCEDURE_MAIL_NO_PAGES');
  }
  // Like ProcedureManualService.getAssignments, the manuals viewer expands pages in order.
  const { steps } = buildProcedureSteps([sequenceDocument], []);
  const overlaysByPage = new Map(sequenceDocument.pages.map((page) => [page.pageIndex, page.overlays]));
  return steps.map((step) => ({
    pageUrl: step.pageUrl,
    crop: step.viewMode === 'CROP' ? {
      xRatio: step.cropXRatio!,
      yRatio: step.cropYRatio!,
      widthRatio: step.cropWidthRatio!,
      heightRatio: step.cropHeightRatio!,
    } : null,
    overlays: overlaysByPage.get(step.pageIndex) ?? [],
    assets: sequenceDocument.assets,
  }));
}

let activeRender: Promise<void> | undefined;

export function isProcedureManualPdfRendering() {
  return activeRender !== undefined;
}

export function procedureManualPdfBusyError() {
  return new ApiError(409, '要領書を送信中です。少し待ってからもう一度お試しください', undefined, 'PROCEDURE_MAIL_BUSY');
}

export async function renderProcedureManualPdf(
  pages: ProcedureManualPrintPayload[],
  renderer: ProcedureManualPdfRenderer,
  { wait = false, signal }: { wait?: boolean; signal?: AbortSignal } = {},
): Promise<Buffer> {
  while (activeRender) {
    if (!wait) throw procedureManualPdfBusyError();
    await activeRender;
    signal?.throwIfAborted();
  }
  signal?.throwIfAborted();
  let release!: () => void;
  activeRender = new Promise<void>((resolve) => {
    release = () => { activeRender = undefined; resolve(); };
  });

  let capture: Promise<Buffer> | undefined;
  const timeoutError = new ApiError(504, 'PDF の作成が時間切れになりました', undefined, 'PROCEDURE_MAIL_RENDER_TIMEOUT');
  const deadline = performance.now() + renderTimeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(timeoutError);
    }, renderTimeoutMs);
  });

  let acceptable: Buffer | undefined;
  let profileIndex = 0;
  try {
    while (profileIndex < pdfProfiles.length) {
      const profile = pdfProfiles[profileIndex]!;
      capture = renderer.render(pages, profile);
      const pdf = await Promise.race([capture, timeout]);
      if (performance.now() >= deadline) throw timeoutError;
      if (pdf.length <= targetPdfBytes) return pdf;
      if (pdf.length <= maxPdfBytes) acceptable ??= pdf;

      // Use pixel area and JPEG quality as a rough guide, then check the actual PDF size.
      const estimatedIndex = pdfProfiles.findIndex((next, index) =>
        index > profileIndex && pdf.length * (next.scale / profile.scale) ** 2 * next.quality / profile.quality <= targetPdfBytes
      );
      if (profileIndex === pdfProfiles.length - 1) break;
      profileIndex = estimatedIndex === -1 ? pdfProfiles.length - 1 : estimatedIndex;
    }
  } catch (error) {
    if (error === timeoutError || performance.now() >= deadline) throw timeoutError;
    logger?.error({ err: error }, 'Failed to render a procedure manual PDF');
    if (!acceptable) {
      throw new ApiError(503, '要領書の PDF を作成できませんでした', undefined, 'PROCEDURE_MAIL_RENDER_FAILED');
    }
  } finally {
    clearTimeout(timer);
    // A timed-out capture still holds the slot until the renderer settles.
    if (capture) void capture.then(release, release);
    else release();
  }
  if (acceptable) return acceptable;
  throw new ApiError(413, '要領書の PDF が添付上限の 14 MB を超えています', undefined, 'PROCEDURE_MAIL_PDF_TOO_LARGE');
}
