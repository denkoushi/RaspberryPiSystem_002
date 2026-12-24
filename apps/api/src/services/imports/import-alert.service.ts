import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { deliverSystemNotice } from '../kiosk-inquiry/system-notice.service.js';

// A Gmail hiccup can fail several runs in one night; only a failure that outlasts that reaches the chat.
export const CSV_IMPORT_FAILURE_MIN_COUNT = 2;
export const CSV_IMPORT_FAILURE_MIN_SPAN_MS = 12 * 60 * 60 * 1000;
export const GMAIL_RECOVERY_STOPPED = 'Gmail CSV取込が本日は再試行しても完了しなかったため、再試行を停止しました。';
const LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
// These FAILED rows are not import failures: a 429 deferral, and a manual Gmail run with no new mail.
const NOT_A_FAILURE = [/^Gmail API is rate limited; deferred/, /^No matching Gmail message found for CSV dashboard import$/];
export const isImportFailureMessage = (message: string | null) =>
  !NOT_A_FAILURE.some((pattern) => pattern.test(message ?? ''));

type ScheduleRef = { scheduleId: string; scheduleName?: string };
type FailureRow = { startedAt: Date; errorMessage: string | null };
type HistoryDb = Pick<typeof prisma, 'csvImportHistory'>;
export type PersistentImportFailure = { count: number; spanMs: number; lastError: string };

export const csvImportNoticeKey = (scheduleId: string) => `csv-import:${scheduleId}:failed`;
const noticeTitle = (ref: ScheduleRef) => `CSV取込 ${ref.scheduleName || ref.scheduleId}`;

/** 失敗が続いている知らせの本文。取込ごとの知らせと取込の知らせで同じ文面にする。 */
export const persistentFailureBody = (name: string, failure: PersistentImportFailure) =>
  `「${name}」の取込が ${Math.floor(failure.spanMs / 3_600_000)}時間 失敗し続けています（${failure.count}回）。最後のエラー: ${failure.lastError}`;

/** 最後の成功から失敗が続いているか。連続失敗の長さは取込履歴から測るので、API の再起動で数え直しにならない。 */
export async function findPersistentImportFailure(db: HistoryDb, scheduleId: string, now: Date): Promise<PersistentImportFailure | null> {
  const lastSuccess = await db.csvImportHistory.findFirst({
    where: { scheduleId, status: 'COMPLETED' },
    orderBy: { startedAt: 'desc' }, select: { startedAt: true }
  });
  const since = lastSuccess?.startedAt ?? new Date(now.getTime() - LOOKBACK_MS);
  const rows: FailureRow[] = await db.csvImportHistory.findMany({
    where: { scheduleId, status: 'FAILED', startedAt: { gt: since } },
    orderBy: { startedAt: 'asc' }, select: { startedAt: true, errorMessage: true }, take: 1000
  });
  const failures = rows.filter((row) => isImportFailureMessage(row.errorMessage));
  const stopped = failures.some((row) => row.errorMessage?.startsWith(GMAIL_RECOVERY_STOPPED));
  if (!stopped && failures.length < CSV_IMPORT_FAILURE_MIN_COUNT) return null;
  const spanMs = now.getTime() - failures[0].startedAt.getTime();
  if (!stopped && spanMs < CSV_IMPORT_FAILURE_MIN_SPAN_MS) return null;
  const lastError = (failures[failures.length - 1].errorMessage ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return { count: failures.length, spanMs, lastError };
}

/**
 * CSV取込の失敗をフローティングチャットへ知らせる。
 * CSVダッシュボードへの取込は、届かない・同じ中身と合わせて取込ごとの知らせ(csv-feed-freshness-evaluator)が1本で知らせるので、ここは使わない。
 */
export class ImportAlertService {
  constructor(private readonly deps: {
    deliver?: typeof deliverSystemNotice;
    db?: Pick<typeof prisma, 'csvImportHistory'>;
  } = {}) {}

  private get deliver() { return this.deps.deliver ?? deliverSystemNotice; }
  private get db() { return this.deps.db ?? prisma; }

  /** 定期実行の失敗の後に呼ぶ。失敗の履歴は記録済みであること。 */
  async notifyFailureIfPersistent(params: ScheduleRef & { errorMessage: string; now?: Date }): Promise<void> {
    const now = params.now ?? new Date();
    const failure = await findPersistentImportFailure(this.db, params.scheduleId, now);
    if (!failure) return;
    const name = params.scheduleName || params.scheduleId;
    await this.deliver({
      key: csvImportNoticeKey(params.scheduleId), title: noticeTitle(params), state: 'open',
      // The scheduler passes this run's error (it may carry more detail than the stored history row).
      body: persistentFailureBody(name, { ...failure, lastError: params.errorMessage.replace(/\s+/g, ' ').trim().slice(0, 300) })
    }, now);
    logger?.warn({ scheduleId: params.scheduleId, failures: failure.count }, '[ImportAlertService] Persistent CSV import failure notice');
  }

  /** 取込が成功したら呼ぶ。開いている知らせが無ければ何もしない。 */
  async notifyRecovered(params: ScheduleRef & { now?: Date }): Promise<void> {
    await this.deliver({
      key: csvImportNoticeKey(params.scheduleId), title: noticeTitle(params), state: 'recovered', body: '復旧しました。'
    }, params.now ?? new Date());
  }
}
