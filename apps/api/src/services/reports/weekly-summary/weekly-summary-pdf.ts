import { addAbortListener } from 'node:events';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Browser } from 'playwright';

import { escapedJson } from '../../../lib/escaped-json.js';
import { coverageMaps, type WeeklySummaryPageData } from './page-data.js';

const assetDir = join(dirname(fileURLToPath(import.meta.url)), 'assets');
let assets: { css: string; js: string } | undefined;
function readAssets() {
  assets ??= { css: readFileSync(join(assetDir, 'pages.css'), 'utf8'), js: readFileSync(join(assetDir, 'pages.js'), 'utf8') };
  return assets;
}

/** 画面と PDF で同じ見た目になる HTML。データは JSON で渡し、pages.js がページを組む。 */
export function buildWeeklySummaryHtml(pageData: WeeklySummaryPageData): string {
  const { css, js } = readAssets();
  if (/<\/script/i.test(js)) throw new Error('weekly-summary: pages.js に閉じタグが含まれている');
  const maps = coverageMaps(pageData.coverage.machines, pageData.resourceNames);
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>週次サマリー</title><style>${css}</style></head><body><div id="root"></div><script>window.weeklyPageData=JSON.parse(${escapedJson(JSON.stringify({ ...pageData, maps }))})</script><script>${js}</script></body></html>`;
}

/** 各ページを調べ、あふれたページ番号と種類だけを返す(データの中身は含めない)。 */
const CHECK_SCRIPT = `(() => {
  const sections = [...document.querySelectorAll('section.page')];
  const problems = [];
  sections.forEach((s, i) => {
    const n = i + 1;
    if (s.scrollHeight > s.clientHeight + 1) problems.push([n, 'height']);
    const foot = s.querySelector('.foot');
    if (foot) {
      const top = foot.getBoundingClientRect().top;
      if ([...s.children].some((c) => c !== foot && c.getBoundingClientRect().height > 0 && c.getBoundingClientRect().bottom > top + 0.5)) problems.push([n, 'footer']);
    }
    if ([...s.querySelectorAll('.n0,.n1,.toc a>*,.abr>*,.il,.fv,.name small,.m2')].some((e) => e.scrollWidth > e.clientWidth + 1)) problems.push([n, 'width']);
    if (window.weeklyOverlaps(s).length) problems.push([n, 'overlap']);
    if (window.weeklyClipped(s).length) problems.push([n, 'clipped']);
  });
  return { sections: sections.length, problems };
})()`;

const PAGE_TYPE = /\/Type\s*\/Page(?![\w])/g;

export function countWeeklySummaryPdfPages(pdf: Buffer): number {
  return pdf.toString('latin1').match(PAGE_TYPE)?.length ?? 0;
}

export async function renderWeeklySummaryPdf(browser: Browser, pageData: WeeklySummaryPageData, signal?: AbortSignal): Promise<Buffer> {
  const context = await browser.newContext({ viewport: { width: 900, height: 1200 }, serviceWorkers: 'block' });
  const stop = signal && addAbortListener(signal, () => { void context.close().catch(() => {}); });
  try {
    signal?.throwIfAborted();
    await context.routeWebSocket('**/*', (socket) => socket.close());
    await context.route('**/*', (route) => route.abort());
    const page = await context.newPage();
    try {
      page.setDefaultTimeout(120_000);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.name));
      await page.setContent(buildWeeklySummaryHtml(pageData), { waitUntil: 'load' });
      await page.evaluate('document.fonts.ready.then(() => true)');
      if (errors.length) throw new Error(`週次サマリー: ページのスクリプトでエラー(${errors[0]})`);
      const { sections, problems } = (await page.evaluate(CHECK_SCRIPT)) as { sections: number; problems: [number, string][] };
      if (problems.length) {
        const label = { height: '高さがあふれた', footer: 'フッターと重なった', width: '文字が横にはみ出した', overlap: '文字が重なった', clipped: '行の下で文字が切れた' } as Record<string, string>;
        throw new Error(`週次サマリー: ${problems.slice(0, 5).map(([n, kind]) => `${n}ページ目で${label[kind] ?? kind}`).join('、')}`);
      }
      const pdf = Buffer.from(
        await page.pdf({ format: 'A4', printBackground: true, margin: { top: '0', right: '0', bottom: '0', left: '0' }, tagged: false, outline: false }),
      );
      const pdfPages = countWeeklySummaryPdfPages(pdf);
      if (pdfPages !== sections) throw new Error(`週次サマリー: PDF が${pdfPages}ページで、ページ数(${sections})と合わない`);
      return pdf;
    } finally {
      await page.close();
    }
  } finally {
    stop?.[Symbol.dispose]();
    await context.close();
  }
}
