import { createHash } from 'node:crypto';

import { ApiError } from '../../../lib/errors.js';
import { logger } from '../../../lib/logger.js';
import { getNumber, isRecord } from '../../../lib/type-guards.js';
import { procedureManualGmailSender } from '../../assembly/procedure-manual-gmail-send.js';
import { isProcedureManualMailLocalPart } from '../../assembly/procedure-manual-mail-address.js';
import { getSharedChromium } from '../../signage/loan-grid/playwright/playwright-browser-pool.js';
import { buildWeeklySummaryJson } from './weekly-summary-json.js';
import { countWeeklySummaryPdfPages, renderWeeklySummaryPdf } from './weekly-summary-pdf.js';
import { loadWeeklySummaryPageData } from './weekly-summary-report.service.js';

export const WEEKLY_SUMMARY_ATTACHMENT_LIMIT = 14_000_000;

export function logWeeklySummaryError(reason: string, error?: unknown, periodEnd?: Date) {
  // Log only the first line, without request objects, Prisma arguments or recipient addresses.
  const message = error instanceof Error ? error.message.trimStart().split('\n', 1)[0]?.replace(/[^\s<>"(),;]+@[^\s<>"(),;]+/g, '[address]') : undefined;
  logger.warn({
    periodEnd: periodEnd?.toISOString().slice(0, 10),
    errorName: error instanceof Error ? error.name : undefined,
    errorMessage: message?.slice(0, 300),
    gmailStatus: error instanceof ApiError && isRecord(error.details) ? getNumber(error.details, 'gmailStatus') : undefined,
  }, reason);
}

export function parseWeeklySummaryRecipients(value: string, domain: string | undefined): string[] {
  const recipients = value.split(',').map((address) => address.trim());
  if (!domain || recipients.some((address) => {
    const [local, suffix, extra] = address.split('@');
    return !local || !isProcedureManualMailLocalPart(local) || suffix?.toLowerCase() !== domain || extra !== undefined;
  })) return [];
  return [...new Set(recipients.map((address) => address.slice(0, address.lastIndexOf('@') + 1) + domain))];
}

export async function prepareWeeklySummaryMail(sendDate: string, recipients: string[], signal?: AbortSignal) {
  const pageData = await loadWeeklySummaryPageData(sendDate);
  signal?.throwIfAborted();
  const browser = await getSharedChromium();
  signal?.throwIfAborted();
  const pdf = await renderWeeklySummaryPdf(browser, pageData, signal);
  const json = Buffer.from(JSON.stringify(buildWeeklySummaryJson(pageData)));
  const basename = `weekly-summary-${pageData.labels.asOf.replaceAll('/', '-')}`;
  const { asOf, selfPeriod, dailyPeriod } = pageData.labels;
  return {
    to: recipients,
    subject: `週次サマリー ${asOf}`,
    text: `自主検査（${selfPeriod}）、機種別自主検査状況（${asOf}時点）、日常点検（${dailyPeriod}）の PDF と JSON を添付しました。`,
    attachments: [
      { filename: `${basename}.pdf`, contentType: 'application/pdf', content: pdf },
      { filename: `${basename}.json`, contentType: 'application/json', content: json },
    ] as const,
  };
}

type WeeklySummaryMail = Awaited<ReturnType<typeof prepareWeeklySummaryMail>>;

export function weeklySummaryAttachmentBytes({ attachments }: WeeklySummaryMail): number {
  return attachments.reduce((bytes, { content }) => bytes + content.length, 0);
}

export function weeklySummaryAttachmentMetadata({ attachments: [pdf, json] }: WeeklySummaryMail) {
  const sha256 = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex');
  return {
    pdfSha256: sha256(pdf.content),
    jsonSha256: sha256(json.content),
    pageCount: countWeeklySummaryPdfPages(pdf.content),
    pdfByteSize: pdf.content.length,
    jsonByteSize: json.content.length,
  };
}

export async function sendWeeklySummaryTrial(sendDate: string, recipient: string) {
  const mail = await prepareWeeklySummaryMail(sendDate, [recipient]).catch((error: unknown) => {
    logWeeklySummaryError('週次サマリーの試し送信の添付を作成できませんでした', error);
    throw new ApiError(500, '週次サマリーの PDF と JSON を作成できませんでした');
  });
  if (weeklySummaryAttachmentBytes(mail) > WEEKLY_SUMMARY_ATTACHMENT_LIMIT) {
    throw new ApiError(422, 'PDF と JSON の合計が 14 MB を超えました');
  }

  let uploadMayHaveStarted = false;
  try {
    return await procedureManualGmailSender.send(mail, async () => { uploadMayHaveStarted = true; });
  } catch (error) {
    logWeeklySummaryError('週次サマリーの試し送信に失敗しました', error);
    if (uploadMayHaveStarted && !(error instanceof ApiError && error.code === 'GMAIL_SEND_REJECTED')) {
      throw new ApiError(504, '送信結果を確認できませんでした。Gmail の送信済みメールを確認してください');
    }
    throw new ApiError(502, 'Gmail で送信できませんでした');
  }
}

