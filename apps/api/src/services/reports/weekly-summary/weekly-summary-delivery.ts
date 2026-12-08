import type { Prisma, WeeklySummaryDelivery } from '@prisma/client';

import { env } from '../../../config/env.js';
import { ApiError } from '../../../lib/errors.js';
import { DAY_MS, toJstDate } from '../../../lib/jst-date.js';
import { prisma } from '../../../lib/prisma.js';
import { procedureManualGmailSender } from '../../assembly/procedure-manual-gmail-send.js';
import { deliverSystemNotice } from '../../kiosk-inquiry/system-notice.service.js';
import { MEASURING_INSTRUMENT_LOANS_DASHBOARD_ID } from '../../measuring-instruments/constants.js';
import { RIGGING_SLINGS_INSPECTION_POWERAPPS_DASHBOARD_ID } from '../../rigging/constants.js';
import { resolveJstDayRange } from '../../visualization/data-sources/_shared/data-source-utils.js';
import { MACHINE_DAILY_INSPECTION_DASHBOARD_ID } from './weekly-summary.config.js';
import {
  parseWeeklySummaryRecipients,
  prepareWeeklySummaryMail,
  weeklySummaryAttachmentBytes,
  weeklySummaryAttachmentMetadata,
  WEEKLY_SUMMARY_ATTACHMENT_LIMIT,
} from './weekly-summary-mail.js';

const DASHBOARDS = [
  { id: MACHINE_DAILY_INSPECTION_DASHBOARD_ID, name: '加工機' },
  { id: RIGGING_SLINGS_INSPECTION_POWERAPPS_DASHBOARD_ID, name: '吊り具' },
  { id: MEASURING_INSTRUMENT_LOANS_DASHBOARD_ID, name: '計測機器' },
];
const RETRY_AFTER_MS = 30 * 60_000;
const MAX_ATTEMPTS = 3;
// Gmail送信の上限（80秒）より後に、別プロセスからも残留行を検出する。
const STALE_SENDING_MS = 2 * 60_000;
const SEND_FAILED = 'Gmail で送信できませんでした。';
const RESULT_UNKNOWN = '送信中の記録が残っています。Gmail の送信済みメールを確認してください。';
const ymd = (date: Date) => date.toISOString().slice(0, 10);
export const isWeeklySummaryEnabled = () => env.WEEKLY_SUMMARY_ENABLED === 'true';

async function notify(periodEnd: Date, kind: 'delivery' | 'review', body: string) {
  await deliverSystemNotice({
    key: `weekly-summary:${ymd(periodEnd)}:${kind}`,
    title: `週次サマリー（${ymd(periodEnd)} まで）`,
    body,
    state: 'open',
    ...(kind === 'review' ? { once: true } : { repeatMs: 0 }),
  });
}

async function missingDashboardNames(periodEnd: Date): Promise<string[]> {
  const { start, end } = resolveJstDayRange(ymd(periodEnd));
  const runs = await prisma.csvDashboardIngestRun.findMany({
    where: {
      csvDashboardId: { in: DASHBOARDS.map(({ id }) => id) },
      status: 'COMPLETED',
      completedAt: { gte: start, lt: end },
    },
    distinct: ['csvDashboardId'],
    select: { csvDashboardId: true },
  });
  const ingested = new Set(runs.map(({ csvDashboardId }) => csvDashboardId));
  return DASHBOARDS.filter(({ id }) => !ingested.has(id)).map(({ name }) => name);
}

function sameFailedAttempt({ periodEnd, attemptCount, updatedAt }: WeeklySummaryDelivery) {
  return { periodEnd, status: 'FAILED' as const, attemptCount, updatedAt };
}

async function askForReview(periodEnd: Date, attemptCount: number) {
  await notify(periodEnd, 'review', RESULT_UNKNOWN);
  await prisma.weeklySummaryDelivery.updateMany({
    where: { periodEnd, status: 'SENDING', attemptCount, lastError: null },
    data: { lastError: RESULT_UNKNOWN },
  });
}

async function deliver(periodEnd: Date, retry: WeeklySummaryDelivery | null, signal: AbortSignal) {
  const skip = async (reason: string) => {
    if (retry) {
      const { count } = await prisma.weeklySummaryDelivery.updateMany({
        where: sameFailedAttempt(retry),
        data: { lastError: reason, attemptCount: { increment: 1 } },
      });
      if (!count) return;
    }
    await notify(periodEnd, 'delivery', reason);
  };

  const recipients = parseWeeklySummaryRecipients(env.WEEKLY_SUMMARY_RECIPIENTS, env.ASSEMBLY_PROCEDURE_MAIL_DOMAIN);
  if (!recipients.length) {
    await skip('送信先が未設定か、許可ドメインのアドレス形式に合っていません。');
    return;
  }

  let missing: string[];
  try {
    missing = await missingDashboardNames(periodEnd);
  } catch {
    await skip('CSV の取り込み履歴を確認できませんでした。');
    return;
  }
  if (missing.length) {
    await skip(`前日中に取り込みが成功した CSV がありません（${missing.join('、')}）。`);
    return;
  }

  let mail: Awaited<ReturnType<typeof prepareWeeklySummaryMail>>;
  try {
    mail = await prepareWeeklySummaryMail(ymd(new Date(periodEnd.getTime() + DAY_MS)), recipients);
  } catch {
    await skip('週次サマリーの PDF と JSON を作成できませんでした。');
    return;
  }
  if (weeklySummaryAttachmentBytes(mail) > WEEKLY_SUMMARY_ATTACHMENT_LIMIT) {
    await skip('PDF と JSON の合計が 14 MB を超えました。');
    return;
  }
  if (signal.aborted) return;

  const attemptCount = (retry?.attemptCount ?? 0) + 1;
  const claim = {
    status: 'SENDING',
    recipients,
    attemptCount,
    lastError: null,
    ...weeklySummaryAttachmentMetadata(mail),
  } satisfies Prisma.WeeklySummaryDeliveryUpdateManyMutationInput;
  // 新規は期間の一意制約、再送は失敗時の状態と試行回数・更新時刻で取得権を競合制御する。
  const { count } = retry
    ? await prisma.weeklySummaryDelivery.updateMany({ where: sameFailedAttempt(retry), data: claim })
    : await prisma.weeklySummaryDelivery.createMany({ data: { periodEnd, ...claim }, skipDuplicates: true });
  if (!count) return;

  let uploadMayHaveStarted = false;
  let gmailMessageId: string;
  try {
    signal.throwIfAborted();
    const result = await procedureManualGmailSender.send(mail, async () => {
      signal.throwIfAborted();
      uploadMayHaveStarted = true;
    });
    gmailMessageId = result.id;
  } catch (error) {
    const rejected = error instanceof ApiError && error.code === 'GMAIL_SEND_REJECTED';
    if (uploadMayHaveStarted && !rejected) {
      await askForReview(periodEnd, attemptCount);
      return;
    }
    await prisma.weeklySummaryDelivery.update({
      where: { periodEnd, attemptCount, status: 'SENDING' },
      data: { status: 'FAILED', lastError: SEND_FAILED },
    });
    await notify(periodEnd, 'delivery', SEND_FAILED);
    return;
  }
  try {
    await prisma.weeklySummaryDelivery.update({
      where: { periodEnd, attemptCount, status: 'SENDING' },
      data: { status: 'SENT', gmailMessageId },
    });
  } catch {
    await askForReview(periodEnd, attemptCount);
  }
}

export async function runWeeklySummary(signal: AbortSignal, now = new Date()): Promise<void> {
  if (!isWeeklySummaryEnabled() || signal.aborted) return;
  const periodEnd = new Date(toJstDate(now).getTime() - DAY_MS);
  const existing = await prisma.weeklySummaryDelivery.findUnique({ where: { periodEnd } });
  if (!existing) {
    await deliver(periodEnd, null, signal);
  } else if (existing.status === 'SENDING' && existing.lastError === null
    && existing.updatedAt.getTime() <= now.getTime() - STALE_SENDING_MS) {
    await askForReview(periodEnd, existing.attemptCount);
  }
}

// 元の期間末日を使って再送する。再起動や日付をまたいでも週次 cron の次回まで待たない。
export async function recoverWeeklySummaryDeliveries(signal: AbortSignal, now = new Date()): Promise<void> {
  if (!isWeeklySummaryEnabled() || signal.aborted) return;
  const pending = await prisma.weeklySummaryDelivery.findMany({
    where: {
      OR: [
        { status: 'FAILED', attemptCount: { lt: MAX_ATTEMPTS }, updatedAt: { lte: new Date(now.getTime() - RETRY_AFTER_MS) } },
        { status: 'SENDING', lastError: null, updatedAt: { lte: new Date(now.getTime() - STALE_SENDING_MS) } },
      ],
    },
    orderBy: { updatedAt: 'asc' },
  });
  for (const delivery of pending) {
    if (signal.aborted) return;
    if (delivery.status === 'SENDING') {
      await askForReview(delivery.periodEnd, delivery.attemptCount);
    } else {
      await deliver(delivery.periodEnd, delivery, signal);
    }
  }
}
