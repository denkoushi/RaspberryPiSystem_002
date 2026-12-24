import { JST_OFFSET_MS } from '../../lib/jst-date.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { buildCsvImportCrons, expandCronField } from './import-schedule-policy.js';
import { GMAIL_RECOVERY_STOPPED, isImportFailureMessage } from './import-alert.service.js';
import { STALE_PROCESSING_MINUTES } from './import-history.service.js';

const STALE_MS = STALE_PROCESSING_MINUTES * 60_000;
const DAY_MS = 24 * 60 * 60_000;

export function dailyDueAt(now: Date, ...args: Parameters<typeof buildCsvImportCrons>): Date | undefined {
  const jst = new Date(now.getTime() + JST_OFFSET_MS);
  const crons = buildCsvImportCrons(...args);
  let time: [number, number] | undefined;
  for (const cron of crons ?? []) {
    const fields = cron.trim().split(/\s+/);
    if (fields.length !== 5) return;
    const [minutes, hours, days, months, weekdays] = fields;
    if (!expandCronField(days, 1, 31)?.has(jst.getUTCDate())
      || !expandCronField(months, 1, 12)?.has(jst.getUTCMonth() + 1)
      || !expandCronField(weekdays.replace(/\b7\b/g, '0'), 0, 6)?.has(jst.getUTCDay())) continue;
    const mm = expandCronField(minutes, 0, 59);
    const hh = expandCronField(hours, 0, 23);
    if (time || mm?.size !== 1 || hh?.size !== 1) return;
    time = [[...mm][0], [...hh][0]];
  }
  if (!time) return;
  const [minute, hour] = time;
  const due = new Date(jst.setUTCHours(hour, minute, 0, 0) - JST_OFFSET_MS);
  if (due < now) return due;
}

/** One retry per day. The check repeats until a run completes or the retry has ended without completing. */
export async function recoverGmailImport(scheduleId: string, due: Date, deps: {
  active: () => boolean; running: () => boolean; enqueue: () => void;
}): Promise<void> {
  const recheck = (delay: number) => {
    setTimeout(() => {
      // The next day's run replaces this one.
      if (deps.active() && Date.now() < due.getTime() + DAY_MS) void recoverGmailImport(scheduleId, due, deps);
    }, delay).unref();
  };
  try {
    const rows = (await prisma.csvImportHistory.findMany({
      where: { scheduleId, startedAt: { gte: due } },
      select: { id: true, status: true, startedAt: true, errorMessage: true }, orderBy: { startedAt: 'desc' }
    })).filter(row => row.status !== 'FAILED' || isImportFailureMessage(row.errorMessage));
    if (!deps.active() || rows.some(row => row.status === 'COMPLETED')) return;
    if (deps.running()) return recheck(STALE_MS);
    // A recently started run can still belong to the outgoing leader. Recheck after the watchdog window.
    const [last] = rows;
    const delay = last?.status === 'PROCESSING' ? last.startedAt.getTime() + STALE_MS + 1 - Date.now() : 0;
    if (delay > 0) return recheck(delay);
    if (rows.length < 2) {
      deps.enqueue();
      return recheck(STALE_MS);
    }
    if (last.errorMessage?.startsWith(GMAIL_RECOVERY_STOPPED)) return;
    logger.warn({ scheduleId, due }, '[CsvImportScheduler] Gmail startup retry limit reached');
    await prisma.csvImportHistory.updateMany({
      where: { id: last.id, status: last.status },
      data: { status: 'FAILED', completedAt: new Date(),
        errorMessage: [GMAIL_RECOVERY_STOPPED, last.errorMessage].filter(Boolean).join(' ') }
    });
  } catch (err) {
    logger.warn({ err, scheduleId }, '[CsvImportScheduler] Gmail startup recovery failed');
    recheck(STALE_MS);
  }
}
