import { addAbortListener } from 'node:events';
import type { WeeklySummaryDelivery } from '@prisma/client';

import { ApiError } from '../../../lib/errors.js';
import { DAY_MS, toJstDate } from '../../../lib/jst-date.js';
import { prisma } from '../../../lib/prisma.js';
import { procedureManualGmailSender } from '../../assembly/procedure-manual-gmail-send.js';
import { MEASURING_INSTRUMENT_LOANS_DASHBOARD_ID } from '../../measuring-instruments/constants.js';
import { RIGGING_SLINGS_INSPECTION_POWERAPPS_DASHBOARD_ID } from '../../rigging/constants.js';
import { resolveJstDayRange } from '../../visualization/data-sources/_shared/data-source-utils.js';
import { MACHINE_DAILY_INSPECTION_DASHBOARD_ID, type WeeklySummaryKind } from './weekly-summary.config.js';
import {
  ATTACHMENTS_TOO_LARGE, NO_PROCEDURE_MANUALS, NO_PROCEDURE_MANUAL_ZIPS,
  logWeeklySummaryError, notifySkippedProcedureManuals, notifyWeeklySummary, prepareWeeklySummaryBatch,
  weeklySummaryDate as ymd, weeklySummaryPreparationError,
} from './weekly-summary-mail.js';
import { latestWeeklySummarySchedule, loadWeeklySummarySendSettings } from './weekly-summary-send-settings.js';

export { logWeeklySummaryError } from './weekly-summary-mail.js';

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
const SEND_FAILED = 'Gmail で送信できませんでした。';
const RESULT_UNKNOWN = '送信中の記録が残っています。Gmail の送信済みメールを確認してください。';
type SendConfig = Awaited<ReturnType<typeof loadWeeklySummarySendSettings>>;

type DeliveryPeriod = { kind: WeeklySummaryKind; periodEnd: Date };
type MailBatch = Awaited<ReturnType<typeof prepareWeeklySummaryBatch>>;
// 複数通の送信は回復処理の上限（12分）と最後の Gmail 応答（80秒）まで待つ。
const staleSendingMs = (kind: WeeklySummaryKind) => kind === 'default' ? STALE_SENDING_MS : 14 * 60_000;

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

function sameFailedAttempt({ kind, periodEnd, attemptCount, updatedAt, manualRetryRequestedAt }: WeeklySummaryDelivery) {
  return { kind, periodEnd, status: 'FAILED' as const, attemptCount, updatedAt, manualRetryRequestedAt };
}

async function askForReview({ kind, periodEnd }: DeliveryPeriod, attemptCount: number) {
  await notifyWeeklySummary(kind, periodEnd, 'review', RESULT_UNKNOWN);
  await prisma.weeklySummaryDelivery.updateMany({
    where: { kind, periodEnd, status: 'SENDING', attemptCount, lastError: null },
    data: { lastError: RESULT_UNKNOWN },
  });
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

const activePeriods = new Set<string>();

async function deliver(period: DeliveryPeriod, retry: WeeklySummaryDelivery | null, signal: AbortSignal, now: Date, config: SendConfig) {
  const periodKey = `${period.kind}:${ymd(period.periodEnd)}`;
  if (signal.aborted || activePeriods.has(periodKey)) return;
  activePeriods.add(periodKey);
  try {
    await attemptDelivery(period, retry, signal, now, config);
  } finally {
    activePeriods.delete(periodKey);
  }
}

async function attemptDelivery(period: DeliveryPeriod, retry: WeeklySummaryDelivery | null, signal: AbortSignal, now: Date, { to, cc }: SendConfig) {
  const { kind, periodEnd } = period;
  const attemptCount = (retry?.attemptCount ?? 0) + 1;
  const saveAttempt = (data: { status: 'SENDING' | 'FAILED' | 'SKIPPED'; lastError: string | null } & Partial<MailBatch['metadata']>) => {
    const attempt = { ...data, recipients: [...to, ...cc], attemptCount, manualRetryRequestedAt: null };
    return retry
      ? prisma.weeklySummaryDelivery.updateMany({ where: sameFailedAttempt(retry), data: attempt })
      : prisma.weeklySummaryDelivery.createMany({ data: { ...period, ...attempt }, skipDuplicates: true });
  };
  const notifyFailure = (reason: string) => notifyWeeklySummary(kind, periodEnd, 'delivery',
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
    await notifyWeeklySummary(kind, periodEnd, 'delivery', INVALID_RECIPIENTS, 'open', DAY_MS);
    return;
  }

  if (kind === 'default') {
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
  }

  let batch: MailBatch;
  try {
    batch = await waitForPreparation(signal, () => prepareWeeklySummaryBatch(kind, periodEnd, to, signal));
  } catch (error) {
    await preparationFailed(weeklySummaryPreparationError(kind), error);
    return;
  }
  const { mails, metadata, tooLarge, skipped } = batch;
  if (tooLarge) {
    await preparationFailed(ATTACHMENTS_TOO_LARGE);
    return;
  }
  if (signal.aborted) return;
  if (mails.length === 0) {
    if (skipped.length) {
      await preparationFailed(NO_PROCEDURE_MANUAL_ZIPS);
      await notifySkippedProcedureManuals(periodEnd, skipped);
    } else {
      await saveAttempt({ status: 'SKIPPED', lastError: null, ...metadata });
    }
    return;
  }

  // 新規は期間の一意制約、再送は失敗時の状態と試行回数・更新時刻で取得権を競合制御する。
  const { count } = await saveAttempt({ status: 'SENDING', lastError: null, ...metadata });
  if (!count) return;

  const claim = { kind_periodEnd: period, attemptCount, status: 'SENDING' as const };
  const attempt = { ...period, attemptCount, status: 'SENDING' as const };
  let uploadMayHaveStarted = false;
  let gmailMessageId: string | undefined;
  await notifySkippedProcedureManuals(periodEnd, skipped);
  try {
    for (const mail of mails) {
      uploadMayHaveStarted = false;
      signal.throwIfAborted();
      const result = await procedureManualGmailSender.send(cc.length ? { ...mail, cc } : mail, async () => {
        signal.throwIfAborted();
        uploadMayHaveStarted = true;
      });
      gmailMessageId = result.id;
    }
  } catch (error) {
    if (signal.aborted && !uploadMayHaveStarted && gmailMessageId === undefined) {
      if (retry) {
        const {
          status, recipients: previousRecipients, gmailMessageId: previousId, pdfSha256, jsonSha256,
          pageCount, pdfByteSize, jsonByteSize, documentCount, zipByteSize, attemptCount: previousAttempts, lastError, updatedAt, manualRetryRequestedAt,
        } = retry;
        await prisma.weeklySummaryDelivery.updateMany({
          where: attempt,
          data: {
            status, recipients: previousRecipients, gmailMessageId: previousId, pdfSha256, jsonSha256,
            pageCount, pdfByteSize, jsonByteSize, documentCount, zipByteSize, attemptCount: previousAttempts, lastError, updatedAt, manualRetryRequestedAt,
          },
        });
      } else {
        await prisma.weeklySummaryDelivery.deleteMany({ where: attempt });
      }
      return;
    }
    logWeeklySummaryError(SEND_FAILED, error, periodEnd);
    const rejected = error instanceof ApiError && error.code === 'GMAIL_SEND_REJECTED';
    if (uploadMayHaveStarted && !rejected) {
      await askForReview(period, attemptCount);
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
    await askForReview(period, attemptCount);
    return;
  }
  if (retry) {
    // deliverSystemNotice の recovered は定型文で閉じる。先にこの通知の復旧理由を投稿する。
    await notifyWeeklySummary(kind, periodEnd, 'delivery', '送り直しで週次サマリーが届きました。');
    await notifyWeeklySummary(kind, periodEnd, 'delivery', '', 'recovered');
  }
}

export async function runWeeklySummary(signal: AbortSignal, now = new Date(), loaded?: SendConfig, kind: WeeklySummaryKind = 'default'): Promise<void> {
  if (signal.aborted) return;
  const config = loaded ?? await loadWeeklySummarySendSettings(kind);
  if (!config.settings.enabled || (config.scheduleEffectiveFrom && now < config.scheduleEffectiveFrom) || signal.aborted) return;
  const periodEnd = new Date(toJstDate(now).getTime() - DAY_MS);
  const period = { kind, periodEnd };
  const existing = await prisma.weeklySummaryDelivery.findUnique({ where: { kind_periodEnd: period } });
  if (!existing) {
    await deliver(period, null, signal, now, config);
  } else if (existing.status === 'SENDING' && existing.lastError === null
    && existing.updatedAt.getTime() <= now.getTime() - staleSendingMs(kind)) {
    await askForReview(period, existing.attemptCount);
  }
}

const NO_AUTOMATIC_RETRY = [INVALID_RECIPIENTS, ATTACHMENTS_TOO_LARGE];
const automaticRetryPeriodStart = (now: Date) => new Date(+toJstDate(now) - 7 * DAY_MS);

// 元の期間末日を使って再送する。再起動や日付をまたいでも週次 cron の次回まで待たない。
export async function recoverWeeklySummaryDeliveries(signal: AbortSignal, now = new Date(), loaded?: SendConfig, kind: WeeklySummaryKind = 'default'): Promise<void> {
  if (signal.aborted) return;
  const config = loaded ?? await loadWeeklySummarySendSettings(kind);
  if (signal.aborted) return;
  const pending = await prisma.weeklySummaryDelivery.findMany({
    where: {
      kind,
      OR: [
        { status: 'FAILED', manualRetryRequestedAt: { not: null } },
        ...(config.settings.enabled ? [{
          status: 'FAILED' as const,
          attemptCount: { lt: MAX_ATTEMPTS },
          updatedAt: { lte: new Date(+now - RETRY_AFTER_MS) },
          periodEnd: { gte: automaticRetryPeriodStart(now) },
          lastError: { notIn: NO_AUTOMATIC_RETRY },
        }] : []),
        { status: 'SENDING', lastError: null, updatedAt: { lte: new Date(+now - staleSendingMs(kind)) } },
      ],
    },
    orderBy: { updatedAt: 'asc' },
  });
  for (const delivery of pending) {
    if (signal.aborted) return;
    const period = { kind, periodEnd: delivery.periodEnd };
    try {
      if (delivery.status === 'SENDING') {
        await askForReview(period, delivery.attemptCount);
      } else {
        await deliver(period, delivery, signal, now, config);
      }
    } catch (error) {
      logWeeklySummaryError('週次サマリーの送信記録を回復できませんでした。', error, delivery.periodEnd);
    }
  }
  if (!config.settings.enabled || signal.aborted) return;
  const scheduled = latestWeeklySummarySchedule(config.cron, now);
  if (scheduled) await runWeeklySummary(signal, scheduled, config, kind);
}

export async function listWeeklySummaryDeliveries(kind: WeeklySummaryKind = 'default', now = new Date()) {
  const { settings } = await loadWeeklySummarySendSettings(kind);
  const rows = await prisma.weeklySummaryDelivery.findMany({ where: { kind }, orderBy: { periodEnd: 'desc' }, take: 8 });
  const retryPeriodStart = automaticRetryPeriodStart(now);
  return rows.map((row) => {
    const manualRetry = row.status === 'FAILED' && row.manualRetryRequestedAt !== null;
    const waiting = manualRetry || (row.status === 'SENDING' && row.lastError === null)
      || (row.status === 'FAILED' && settings.enabled && row.attemptCount < MAX_ATTEMPTS
        && row.periodEnd >= retryPeriodStart && row.lastError !== null && !NO_AUTOMATIC_RETRY.includes(row.lastError));
    return {
      periodStart: ymd(new Date(+row.periodEnd - 6 * DAY_MS)),
      periodEnd: ymd(row.periodEnd),
      status: row.status === 'SENT' ? 'sent' as const : row.status === 'SKIPPED' ? 'skipped' as const : waiting ? 'waiting' as const : 'failed' as const,
      canRetry: row.status === 'FAILED' && !waiting,
      reason: row.status === 'SKIPPED' ? NO_PROCEDURE_MANUALS : manualRetry ? '次の1分以内に送ります' : row.lastError,
      attemptedAt: row.updatedAt.toISOString(),
      attachmentBytes: kind === 'procedure-manuals' ? (row.status === 'SKIPPED' ? null : row.zipByteSize)
        : row.pdfByteSize === null || row.jsonByteSize === null ? null : row.pdfByteSize + row.jsonByteSize,
      ...(kind === 'procedure-manuals' ? { documentCount: row.documentCount } : {}),
      attemptCount: row.attemptCount,
    };
  });
}

export async function requestWeeklySummaryRetry(periodEnd: Date, kind: WeeklySummaryKind = 'default') {
  const row = await prisma.weeklySummaryDelivery.findUnique({ where: { kind_periodEnd: { kind, periodEnd } } });
  if (!row) throw new ApiError(404, '週次サマリーの送信履歴が見つかりません');
  if (row.status !== 'FAILED' || row.manualRetryRequestedAt !== null) {
    throw new ApiError(409, 'この週次サマリーは送り直せません');
  }
  const { to } = await loadWeeklySummarySendSettings(kind);
  if (!to.length) throw new ApiError(400, INVALID_RECIPIENTS);
  const { count } = await prisma.weeklySummaryDelivery.updateMany({
    where: sameFailedAttempt(row),
    data: { manualRetryRequestedAt: new Date(), updatedAt: row.updatedAt },
  });
  if (!count) throw new ApiError(409, 'この週次サマリーは送り直せません');
}
