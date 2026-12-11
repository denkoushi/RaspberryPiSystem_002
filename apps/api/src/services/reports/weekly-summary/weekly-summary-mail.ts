import { createHash } from 'node:crypto';

import { ApiError } from '../../../lib/errors.js';
import { DAY_MS, JST_OFFSET_MS } from '../../../lib/jst-date.js';
import { logger } from '../../../lib/logger.js';
import { getNumber, isRecord } from '../../../lib/type-guards.js';
import { procedureManualGmailSender } from '../../assembly/procedure-manual-gmail-send.js';
import { isProcedureManualMailLocalPart } from '../../assembly/procedure-manual-mail-address.js';
import { loadMailDeliveryEnabledRevisionRootIds } from '../../assembly/procedure-manual-mail-delivery.service.js';
import { ProcedureManualWeeklyZipService } from '../../assembly/procedure-manual-weekly-zip.service.js';
import { deliverSystemNotice } from '../../kiosk-inquiry/system-notice.service.js';
import { getSharedChromium } from '../../signage/loan-grid/playwright/playwright-browser-pool.js';
import { buildWeeklySummaryJson } from './weekly-summary-json.js';
import { countWeeklySummaryPdfPages, renderWeeklySummaryPdf } from './weekly-summary-pdf.js';
import { loadWeeklySummaryPageData } from './weekly-summary-report.service.js';
import { WEEKLY_SUMMARY_ATTACHMENT_LIMIT, type WeeklySummaryKind } from './weekly-summary.config.js';

export { WEEKLY_SUMMARY_ATTACHMENT_LIMIT } from './weekly-summary.config.js';

export const NO_PROCEDURE_MANUALS = '配信する要領書なし';
export const NO_PROCEDURE_MANUAL_ZIPS = '配信する要領書の ZIP を作成できませんでした。';
export const ATTACHMENTS_TOO_LARGE = 'PDF と JSON の合計が 14 MB を超えました。';

const summaryNames = { default: '検査点検記録', 'procedure-manuals': '要領書' };
export const weeklySummaryDate = (date: Date) => date.toISOString().slice(0, 10);
const subjectFor = (kind: WeeklySummaryKind, asOf: string) => `週次サマリー_${summaryNames[kind]}_${asOf}`;

export function weeklySummaryPreparationError(kind: WeeklySummaryKind) {
  return kind === 'default' ? '週次サマリーの PDF と JSON を作成できませんでした。' : NO_PROCEDURE_MANUAL_ZIPS;
}

export async function notifyWeeklySummary(
  kind: WeeklySummaryKind, periodEnd: Date, notice: 'delivery' | 'review' | 'skipped' | 'trial-skipped', body: string,
  state: 'open' | 'recovered' = 'open', repeatMs = 0,
) {
  const date = weeklySummaryDate(periodEnd);
  const key = kind === 'default' ? 'weekly-summary' : `weekly-summary:${kind}`;
  await deliverSystemNotice({
    key: `${key}:${date}:${notice}`,
    title: `週次サマリー(${summaryNames[kind]})（${date} まで）`,
    body, state,
    ...(notice === 'delivery' ? { repeatMs } : { once: true }),
  });
}

export async function notifySkippedProcedureManuals(
  periodEnd: Date, skipped: Awaited<ReturnType<ProcedureManualWeeklyZipService['build']>>['skipped'],
  notice: 'skipped' | 'trial-skipped' = 'skipped',
) {
  if (!skipped.length) return;
  const details = skipped.map(({ name, reason }) => `・${name}：${reason}`).join('\n');
  await notifyWeeklySummary('procedure-manuals', periodEnd, notice, `添付できなかった要領書\n${details}`)
    .catch((error: unknown) => logWeeklySummaryError('要領書の通知を記録できませんでした。', error, periodEnd));
}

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

async function prepareWeeklySummaryMail(periodEnd: Date, recipients: string[], signal?: AbortSignal) {
  const sendDate = weeklySummaryDate(new Date(+periodEnd + DAY_MS));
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
    subject: subjectFor('default', weeklySummaryDate(periodEnd)),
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

export async function prepareWeeklySummaryBatch(
  kind: WeeklySummaryKind, periodEnd: Date, to: string[], signal?: AbortSignal,
) {
  if (kind === 'default') {
    const mail = await prepareWeeklySummaryMail(periodEnd, to, signal);
    const tooLarge = weeklySummaryAttachmentBytes(mail) > WEEKLY_SUMMARY_ATTACHMENT_LIMIT;
    return { mails: [mail], metadata: weeklySummaryAttachmentMetadata(mail), tooLarge, skipped: [] };
  }

  const asOf = weeklySummaryDate(periodEnd);
  const end = new Date(+periodEnd + DAY_MS - JST_OFFSET_MS);
  const start = new Date(+end - 7 * DAY_MS);
  const enabledRevisionRootIds = await loadMailDeliveryEnabledRevisionRootIds();
  signal?.throwIfAborted();
  const { zips, skipped } = await new ProcedureManualWeeklyZipService().build(
    { period: { start, end }, enabledRevisionRootIds, asOf }, signal,
  );
  const mails = zips.map(({ filename, buffer, documents }, index) => ({
    to,
    subject: subjectFor(kind, asOf) + (zips.length > 1 ? ` (${index + 1}/${zips.length})` : ''),
    text: [`先週分の要領書(${documents.length}件)を添付しました。`,
      ...documents.map(({ name, revisionNumber }) => `・${name} 第${revisionNumber}版`),
    ].join('\n'),
    attachments: [{ filename, content: buffer, contentType: 'application/zip' as const }],
  }));
  const metadata = {
    documentCount: zips.reduce((count, { documents }) => count + documents.length, 0),
    zipByteSize: zips.reduce((bytes, { buffer }) => bytes + buffer.length, 0),
  };
  return { mails, metadata, tooLarge: false, skipped };
}

export async function sendWeeklySummaryTrial(sendDate: string, recipient: string, kind: WeeklySummaryKind = 'default') {
  const periodEnd = new Date(Date.parse(`${sendDate}T00:00:00Z`) - DAY_MS);
  const { mails, tooLarge, skipped } = await prepareWeeklySummaryBatch(kind, periodEnd, [recipient]).catch((error: unknown) => {
    logWeeklySummaryError('週次サマリーの試し送信の添付を作成できませんでした', error);
    throw new ApiError(500, weeklySummaryPreparationError(kind).replace(/。$/, ''));
  });
  // 試し送信の通知は本番の送信の通知と別に出す(どちらも1回きりのため)。
  await notifySkippedProcedureManuals(periodEnd, skipped, 'trial-skipped');
  const [first, ...rest] = mails;
  if (!first) {
    if (skipped.length) throw new ApiError(500, NO_PROCEDURE_MANUAL_ZIPS);
    throw new ApiError(422, '先週分に配信する要領書がありません');
  }
  if (tooLarge) throw new ApiError(422, ATTACHMENTS_TOO_LARGE.replace(/。$/, ''));

  let uploadMayHaveStarted = false;
  try {
    const send = (mail: typeof first) => {
      uploadMayHaveStarted = false;
      return procedureManualGmailSender.send(mail, async () => { uploadMayHaveStarted = true; });
    };
    const result = await send(first);
    for (const mail of rest) await send(mail);
    return result;
  } catch (error) {
    logWeeklySummaryError('週次サマリーの試し送信に失敗しました', error);
    if (uploadMayHaveStarted && !(error instanceof ApiError && error.code === 'GMAIL_SEND_REJECTED')) {
      throw new ApiError(504, '送信結果を確認できませんでした。Gmail の送信済みメールを確認してください');
    }
    throw new ApiError(502, 'Gmail で送信できませんでした');
  }
}
