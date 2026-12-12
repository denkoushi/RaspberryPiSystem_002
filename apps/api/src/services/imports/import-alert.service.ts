import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { deliverSystemNotice } from '../kiosk-inquiry/system-notice.service.js';

// A Gmail hiccup can fail several runs in one night; only a failure that outlasts that reaches the chat.
export const CSV_IMPORT_FAILURE_MIN_COUNT = 2;
export const CSV_IMPORT_FAILURE_MIN_SPAN_MS = 12 * 60 * 60 * 1000;
const LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
// These FAILED rows are not import failures: a 429 deferral, and a manual Gmail run with no new mail.
const NOT_A_FAILURE = [/^Gmail API is rate limited; deferred/, /^No matching Gmail message found for CSV dashboard import$/];

type ScheduleRef = { scheduleId: string; scheduleName?: string };
type FailureRow = { startedAt: Date; errorMessage: string | null };

export const csvImportNoticeKey = (scheduleId: string) => `csv-import:${scheduleId}:failed`;
const noticeTitle = (ref: ScheduleRef) => `CSV取込 ${ref.scheduleName || ref.scheduleId}`;

/**
 * CSV取込の失敗をフローティングチャットへ知らせる。
 * 連続失敗の長さは取込履歴から測るので、API の再起動で数え直しにならない。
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
    const lastSuccess = await this.db.csvImportHistory.findFirst({
      where: { scheduleId: params.scheduleId, status: 'COMPLETED' },
      orderBy: { startedAt: 'desc' }, select: { startedAt: true }
    });
    const since = lastSuccess?.startedAt ?? new Date(now.getTime() - LOOKBACK_MS);
    const rows: FailureRow[] = await this.db.csvImportHistory.findMany({
      where: { scheduleId: params.scheduleId, status: 'FAILED', startedAt: { gt: since } },
      orderBy: { startedAt: 'asc' }, select: { startedAt: true, errorMessage: true }, take: 1000
    });
    const failures = rows.filter((row) => !NOT_A_FAILURE.some((pattern) => pattern.test(row.errorMessage ?? '')));
    if (failures.length < CSV_IMPORT_FAILURE_MIN_COUNT) return;
    const spanMs = now.getTime() - failures[0].startedAt.getTime();
    if (spanMs < CSV_IMPORT_FAILURE_MIN_SPAN_MS) return;
    const name = params.scheduleName || params.scheduleId;
    const error = params.errorMessage.replace(/\s+/g, ' ').trim().slice(0, 300);
    await this.deliver({
      key: csvImportNoticeKey(params.scheduleId), title: noticeTitle(params), state: 'open',
      body: `「${name}」の取込が ${Math.floor(spanMs / 3_600_000)}時間 失敗し続けています（${failures.length}回）。最後のエラー: ${error}`
    }, now);
    logger?.warn({ scheduleId: params.scheduleId, failures: failures.length }, '[ImportAlertService] Persistent CSV import failure notice');
  }

  /** 取込が成功したら呼ぶ。開いている知らせが無ければ何もしない。 */
  async notifyRecovered(params: ScheduleRef & { now?: Date }): Promise<void> {
    await this.deliver({
      key: csvImportNoticeKey(params.scheduleId), title: noticeTitle(params), state: 'recovered', body: '復旧しました。'
    }, params.now ?? new Date());
  }
}
