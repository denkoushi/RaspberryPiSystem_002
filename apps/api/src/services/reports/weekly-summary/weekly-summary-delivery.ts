import { addAbortListener } from 'node:events';
import type { WeeklySummaryDelivery } from '@prisma/client';

import { ApiError } from '../../../lib/errors.js';
import { DAY_MS, toJstDate } from '../../../lib/jst-date.js';
import { logger } from '../../../lib/logger.js';
import { prisma } from '../../../lib/prisma.js';
import { getNumber, isRecord } from '../../../lib/type-guards.js';
import { procedureManualGmailSender } from '../../assembly/procedure-manual-gmail-send.js';
import { deliverSystemNotice } from '../../kiosk-inquiry/system-notice.service.js';
import { MEASURING_INSTRUMENT_LOANS_DASHBOARD_ID } from '../../measuring-instruments/constants.js';
import { RIGGING_SLINGS_INSPECTION_POWERAPPS_DASHBOARD_ID } from '../../rigging/constants.js';
import { resolveJstDayRange } from '../../visualization/data-sources/_shared/data-source-utils.js';
import { MACHINE_DAILY_INSPECTION_DASHBOARD_ID } from './weekly-summary.config.js';
import {
  prepareWeeklySummaryMail,
  weeklySummaryAttachmentBytes,
  weeklySummaryAttachmentMetadata,
  WEEKLY_SUMMARY_ATTACHMENT_LIMIT,
} from './weekly-summary-mail.js';
import { latestWeeklySummarySchedule, loadWeeklySummarySendSettings } from './weekly-summary-send-settings.js';

const DASHBOARDS = [
  { id: MACHINE_DAILY_INSPECTION_DASHBOARD_ID, name: '加工機' },
  { id: RIGGING_SLINGS_INSPECTION_POWERAPPS_DASHBOARD_ID, name: '吊り具' },
  { id: MEASURING_INSTRUMENT_LOANS_DASHBOARD_ID, name: '計測機器' },
];
const RETRY_AFTER_MS = 30 * 60_000;
const MAX_ATTEMPTS = 3;
// Gmail送信の上限（80秒）より後に、別プロセスからも残留行を検出する。
const STALE_SENDING_MS = 10 * 60_000;
const INVALID_RECIPIENTS = '送信先が未設定か、許可ドメインのアドレス形式に合っていません。';
const ATTACHMENTS_TOO_LARGE = 'PDF と JSON の合計が 14 MB を超えました。';
const SEND_FAILED = 'Gmail で送信できませんでした。';
const RESULT_UNKNOWN = '送信中の記録が残っています。Gmail の送信済みメールを確認してください。';
const ymd = (date: Date) => date.toISOString().slice(0, 10);
type SendConfig = Awaited<ReturnType<typeof loadWeeklySummarySendSettings>>;

async function notify(periodEnd: Date, kind: 'delivery' | 'review', body: string, state: 'open' | 'recovered' = 'open') {
  await deliverSystemNotice({
    key: `weekly-summary:${ymd(periodEnd)}:${kind}`,
    title: `週次サマリー（${ymd(periodEnd)} まで）`,
    body,
    state,
    ...(kind === 'review' ? { once: true } : { repeatMs: body === INVALID_RECIPIENTS ? DAY_MS : 0 }),
  });
}

async function missingDashboardNames(periodEnd: Date, retryAt?: Date): Promise<string[]> {
  const { start, end } = resolveJstDayRange(ymd(periodEnd));
  const runs = await prisma.csvDashboardIngestRun.findMany({
    where: {
      csvDashboardId: { in: DASHBOARDS.map(({ id }) => id) },
      status: 'COMPLETED',
      completedAt: retryAt ? { gte: start, lte: retryAt } : { gte: start, lt: end },
    },
    distinct: ['csvDashboardId'],
    select: { csvDashboardId: true },
  });
  const ingested = new Set(runs.map(({ csvDashboardId }) => csvDashboardId));
  return DASHBOARDS.filter(({ id }) => !ingested.has(id)).map(({ name }) => name);
}

function sameFailedAttempt({ periodEnd, attemptCount, updatedAt, manualRetryRequestedAt }: WeeklySummaryDelivery) {
  return { periodEnd, status: 'FAILED' as const, attemptCount, updatedAt, manualRetryRequestedAt };
}

async function askForReview(periodEnd: Date, attemptCount: number) {
  await notify(periodEnd, 'review', RESULT_UNKNOWN);
  await prisma.weeklySummaryDelivery.updateMany({
    where: { periodEnd, status: 'SENDING', attemptCount, lastError: null },
    data: { lastError: RESULT_UNKNOWN },
  });
}

export function logWeeklySummaryError(reason: string, error?: unknown, periodEnd?: Date) {
  // Log only the first line, without request objects, Prisma arguments or recipient addresses.
  const message = error instanceof Error ? error.message.trimStart().split('\n', 1)[0]?.replace(/[^\s<>"(),;]+@[^\s<>"(),;]+/g, '[address]') : undefined;
  logger.warn({
    periodEnd: periodEnd && ymd(periodEnd),
    errorName: error instanceof Error ? error.name : undefined,
    errorMessage: message?.slice(0, 300),
    gmailStatus: error instanceof ApiError && isRecord(error.details) ? getNumber(error.details, 'gmailStatus') : undefined,
  }, reason);
}

async function waitForPreparation<T>(signal: AbortSignal, prepare: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let listener: ReturnType<typeof addAbortListener> | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    listener = addAbortListener(signal, () => reject(signal.reason));
  });
  try {
    return await Promise.race([prepare(), cancelled]);
  } finally {
    listener?.[Symbol.dispose]();
  }
}

const activePeriods = new Set<number>();

async function deliver(periodEnd: Date, retry: WeeklySummaryDelivery | null, signal: AbortSignal, now: Date, config: SendConfig) {
  const periodKey = periodEnd.getTime();
  if (signal.aborted || activePeriods.has(periodKey)) return;
  activePeriods.add(periodKey);
  try {
    await attemptDelivery(periodEnd, retry, signal, now, config);
  } finally {
    activePeriods.delete(periodKey);
  }
}

async function attemptDelivery(periodEnd: Date, retry: WeeklySummaryDelivery | null, signal: AbortSignal, now: Date, { to, cc }: SendConfig) {
  const attemptCount = (retry?.attemptCount ?? 0) + 1;
  const saveAttempt = (data: { status: 'SENDING' | 'FAILED'; lastError: string | null } & Partial<ReturnType<typeof weeklySummaryAttachmentMetadata>>) => {
    const attempt = { ...data, recipients: [...to, ...cc], attemptCount, manualRetryRequestedAt: null };
    return retry
      ? prisma.weeklySummaryDelivery.updateMany({ where: sameFailedAttempt(retry), data: attempt })
      : prisma.weeklySummaryDelivery.createMany({ data: { periodEnd, ...attempt }, skipDuplicates: true });
  };
  const notifyFailure = (reason: string) => notify(periodEnd, 'delivery',
    attemptCount === MAX_ATTEMPTS ? `${reason} 送り直しを打ち切りました。` : reason);
  const preparationFailed = async (reason: string, error?: unknown) => {
    if (signal.aborted && !(signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError')) return;
    logWeeklySummaryError(reason, error, periodEnd);
    const { count } = await saveAttempt({ status: 'FAILED', lastError: reason });
    if (count) await notifyFailure(reason);
  };

  if (!to.length) {
    logWeeklySummaryError(INVALID_RECIPIENTS, undefined, periodEnd);
    if (retry) {
      const { count } = await prisma.weeklySummaryDelivery.updateMany({
        where: sameFailedAttempt(retry), data: { lastError: INVALID_RECIPIENTS, manualRetryRequestedAt: null },
      });
      if (!count) return;
    }
    await notify(periodEnd, 'delivery', INVALID_RECIPIENTS);
    return;
  }

  let missing: string[];
  try {
    missing = await waitForPreparation(signal, () => missingDashboardNames(periodEnd, retry ? now : undefined));
  } catch (error) {
    await preparationFailed('CSV の取り込み履歴を確認できませんでした。', error);
    return;
  }
  if (missing.length) {
    await preparationFailed(`前日中に取り込みが成功した CSV がありません（${missing.join('、')}）。`);
    return;
  }

  let mail: Awaited<ReturnType<typeof prepareWeeklySummaryMail>>;
  let metadata: ReturnType<typeof weeklySummaryAttachmentMetadata>;
  try {
    mail = await waitForPreparation(signal, () => prepareWeeklySummaryMail(ymd(new Date(+periodEnd + DAY_MS)), to, signal));
    metadata = weeklySummaryAttachmentMetadata(mail);
  } catch (error) {
    await preparationFailed('週次サマリーの PDF と JSON を作成できませんでした。', error);
    return;
  }
  if (weeklySummaryAttachmentBytes(mail) > WEEKLY_SUMMARY_ATTACHMENT_LIMIT) {
    await preparationFailed(ATTACHMENTS_TOO_LARGE);
    return;
  }
  if (signal.aborted) return;

  // 新規は期間の一意制約、再送は失敗時の状態と試行回数・更新時刻で取得権を競合制御する。
  const { count } = await saveAttempt({ status: 'SENDING', lastError: null, ...metadata });
  if (!count) return;

  const claim = { periodEnd, attemptCount, status: 'SENDING' as const };
  let uploadMayHaveStarted = false;
  let gmailMessageId: string;
  try {
    signal.throwIfAborted();
    const result = await procedureManualGmailSender.send(cc.length ? { ...mail, cc } : mail, async () => {
      signal.throwIfAborted();
      uploadMayHaveStarted = true;
    });
    gmailMessageId = result.id;
  } catch (error) {
    if (signal.aborted && !uploadMayHaveStarted) {
      if (retry) {
        const {
          status, recipients: previousRecipients, gmailMessageId: previousId, pdfSha256, jsonSha256,
          pageCount, pdfByteSize, jsonByteSize, attemptCount: previousAttempts, lastError, updatedAt, manualRetryRequestedAt,
        } = retry;
        await prisma.weeklySummaryDelivery.updateMany({
          where: claim,
          data: {
            status, recipients: previousRecipients, gmailMessageId: previousId, pdfSha256, jsonSha256,
            pageCount, pdfByteSize, jsonByteSize, attemptCount: previousAttempts, lastError, updatedAt, manualRetryRequestedAt,
          },
        });
      } else {
        await prisma.weeklySummaryDelivery.deleteMany({ where: claim });
      }
      return;
    }
    logWeeklySummaryError(SEND_FAILED, error, periodEnd);
    const rejected = error instanceof ApiError && error.code === 'GMAIL_SEND_REJECTED';
    if (uploadMayHaveStarted && !rejected) {
      await askForReview(periodEnd, attemptCount);
      return;
    }
    await prisma.weeklySummaryDelivery.update({ where: claim, data: { status: 'FAILED', lastError: SEND_FAILED } });
    await notifyFailure(SEND_FAILED);
    return;
  }

  try {
    await prisma.weeklySummaryDelivery.update({ where: claim, data: { status: 'SENT', gmailMessageId } });
  } catch (error) {
    logWeeklySummaryError('週次サマリーの送信済み記録を保存できませんでした。', error, periodEnd);
    await askForReview(periodEnd, attemptCount);
    return;
  }
  if (retry) {
    // deliverSystemNotice の recovered は定型文で閉じる。先にこの通知の復旧理由を投稿する。
    await notify(periodEnd, 'delivery', '送り直しで週次サマリーが届きました。');
    await notify(periodEnd, 'delivery', '', 'recovered');
  }
}

export async function runWeeklySummary(signal: AbortSignal, now = new Date(), loaded?: SendConfig): Promise<void> {
  if (signal.aborted) return;
  const config = loaded ?? await loadWeeklySummarySendSettings();
  if (!config.settings.enabled || (config.savedAt && now < config.savedAt) || signal.aborted) return;
  const periodEnd = new Date(toJstDate(now).getTime() - DAY_MS);
  const existing = await prisma.weeklySummaryDelivery.findUnique({ where: { periodEnd } });
  if (!existing) {
    await deliver(periodEnd, null, signal, now, config);
  } else if (existing.status === 'SENDING' && existing.lastError === null
    && existing.updatedAt.getTime() <= now.getTime() - STALE_SENDING_MS) {
    await askForReview(periodEnd, existing.attemptCount);
  }
}

const NO_AUTOMATIC_RETRY = [INVALID_RECIPIENTS, ATTACHMENTS_TOO_LARGE];
const automaticRetryPeriodStart = (now: Date) => new Date(+toJstDate(now) - 7 * DAY_MS);

// 元の期間末日を使って再送する。再起動や日付をまたいでも週次 cron の次回まで待たない。
export async function recoverWeeklySummaryDeliveries(signal: AbortSignal, now = new Date(), loaded?: SendConfig): Promise<void> {
  if (signal.aborted) return;
  const config = loaded ?? await loadWeeklySummarySendSettings();
  if (signal.aborted) return;
  const pending = await prisma.weeklySummaryDelivery.findMany({
    where: {
      OR: [
        { status: 'FAILED', manualRetryRequestedAt: { not: null } },
        ...(config.settings.enabled ? [{
          status: 'FAILED' as const,
          attemptCount: { lt: MAX_ATTEMPTS },
          updatedAt: { lte: new Date(+now - RETRY_AFTER_MS) },
          periodEnd: { gte: automaticRetryPeriodStart(now) },
          lastError: { notIn: NO_AUTOMATIC_RETRY },
        }] : []),
        { status: 'SENDING', lastError: null, updatedAt: { lte: new Date(+now - STALE_SENDING_MS) } },
      ],
    },
    orderBy: { updatedAt: 'asc' },
  });
  for (const delivery of pending) {
    if (signal.aborted) return;
    try {
      if (delivery.status === 'SENDING') {
        await askForReview(delivery.periodEnd, delivery.attemptCount);
      } else {
        await deliver(delivery.periodEnd, delivery, signal, now, config);
      }
    } catch (error) {
      logWeeklySummaryError('週次サマリーの送信記録を回復できませんでした。', error, delivery.periodEnd);
    }
  }
  if (!config.settings.enabled || signal.aborted) return;
  const scheduled = latestWeeklySummarySchedule(config.cron, now);
  if (scheduled) await runWeeklySummary(signal, scheduled, config);
}

export async function listWeeklySummaryDeliveries(now = new Date()) {
  const { settings } = await loadWeeklySummarySendSettings();
  const rows = await prisma.weeklySummaryDelivery.findMany({ orderBy: { periodEnd: 'desc' } });
  const retryPeriodStart = automaticRetryPeriodStart(now);
  return rows.map((row) => {
    const manualRetry = row.status === 'FAILED' && row.manualRetryRequestedAt !== null;
    const waiting = manualRetry || (row.status === 'SENDING' && row.lastError === null)
      || (row.status === 'FAILED' && settings.enabled && row.attemptCount < MAX_ATTEMPTS
        && row.periodEnd >= retryPeriodStart && row.lastError !== null && !NO_AUTOMATIC_RETRY.includes(row.lastError));
    return {
      periodStart: ymd(new Date(+row.periodEnd - 6 * DAY_MS)),
      periodEnd: ymd(row.periodEnd),
      status: row.status === 'SENT' ? 'sent' as const : waiting ? 'waiting' as const : 'failed' as const,
      canRetry: row.status === 'FAILED' && !waiting,
      reason: manualRetry ? '次の1分以内に送ります' : row.lastError,
      attemptedAt: row.updatedAt.toISOString(),
      attachmentBytes: row.pdfByteSize === null || row.jsonByteSize === null ? null : row.pdfByteSize + row.jsonByteSize,
      attemptCount: row.attemptCount,
    };
  });
}

export async function requestWeeklySummaryRetry(periodEnd: Date) {
  const row = await prisma.weeklySummaryDelivery.findUnique({ where: { periodEnd } });
  if (!row) throw new ApiError(404, '週次サマリーの送信履歴が見つかりません');
  if (row.status !== 'FAILED' || row.manualRetryRequestedAt !== null) {
    throw new ApiError(409, 'この週次サマリーは送り直せません');
  }
  const { to } = await loadWeeklySummarySendSettings();
  if (!to.length) throw new ApiError(400, INVALID_RECIPIENTS);
  const { count } = await prisma.weeklySummaryDelivery.updateMany({
    where: sameFailedAttempt(row),
    data: { manualRetryRequestedAt: new Date(), updatedAt: row.updatedAt },
  });
  if (!count) throw new ApiError(409, 'この週次サマリーは送り直せません');
}
