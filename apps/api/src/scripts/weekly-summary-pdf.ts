/**
 * 週次サマリーの PDF を作って、指定のファイルに書くだけのスクリプト(送信はしない)。
 *
 * 使い方:
 *   pnpm exec tsx src/scripts/weekly-summary-pdf.ts --out /tmp/weekly-summary.pdf
 *   pnpm exec tsx src/scripts/weekly-summary-pdf.ts --date 2026-12-02 --out /tmp/weekly-summary.pdf
 * --date は送る日(YYYY-MM-DD)。省略すると今日(JST)。
 */

import { writeFile } from 'node:fs/promises';

import { prisma } from '../lib/prisma.js';
import { jstDate } from '../lib/jst-date.js';
import { loadWeeklySummaryPageData } from '../services/reports/weekly-summary/weekly-summary-report.service.js';
import { renderWeeklySummaryPdf } from '../services/reports/weekly-summary/weekly-summary-pdf.js';
import { closeSharedChromium, getSharedChromium } from '../services/signage/loan-grid/playwright/playwright-browser-pool.js';

function readOption(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`--${name} の値が必要です`);
  return value;
}

async function main() {
  const out = readOption('out');
  if (!out) throw new Error('--out <出力先のパス> が必要です');
  const date = readOption('date') ?? jstDate(new Date());
  const at = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== date) throw new Error('--date は YYYY-MM-DD で指定してください');

  const pageData = await loadWeeklySummaryPageData(date);
  const pdf = await renderWeeklySummaryPdf(await getSharedChromium(), pageData);
  await writeFile(out, pdf);
  console.log(`[weekly-summary-pdf] date=${date} bytes=${pdf.length} out=${out}`);
}

main()
  .catch((err) => {
    console.error('[weekly-summary-pdf] Error:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeSharedChromium();
    await prisma.$disconnect();
  });
