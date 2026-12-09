/**
 * 週次サマリーを1宛先に試し送信する。定期送信の履歴は更新しない。
 * pnpm exec tsx src/scripts/weekly-summary-send.ts --date YYYY-MM-DD --to <宛先>
 */
import { parseArgs } from 'node:util';

import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';
import { assertWeeklySummarySendDate } from '../services/reports/weekly-summary/weekly-summary.config.js';
import {
  parseWeeklySummaryRecipients,
  sendWeeklySummaryTrial,
} from '../services/reports/weekly-summary/weekly-summary-mail.js';
import { closeSharedChromium } from '../services/signage/loan-grid/playwright/playwright-browser-pool.js';

async function main() {
  const { values: { date, to } } = parseArgs({ options: { date: { type: 'string' }, to: { type: 'string' } } });
  if (!date || !to) throw new Error('--date と --to を指定してください');
  assertWeeklySummarySendDate(date);
  const recipients = parseWeeklySummaryRecipients(to, env.ASSEMBLY_PROCEDURE_MAIL_DOMAIN);
  if (to.includes(',') || recipients.length !== 1) throw new Error('--to には許可ドメインの宛先を1件指定してください');

  const { id } = await sendWeeklySummaryTrial(date, recipients[0]!);
  console.log(`[weekly-summary-send] date=${date} gmailMessageId=${id}`);
}

main()
  .catch((error: Error) => {
    console.error('[weekly-summary-send]', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeSharedChromium();
    await prisma.$disconnect();
  });
