import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { buildCsvImportCrons, expandCronField } from './import-schedule-policy.js';
import { GMAIL_RECOVERY_STOPPED } from './import-alert.service.js';

const HOUR = 3_600_000;

export function dailyDueAt(now: Date, ...args: Parameters<typeof buildCsvImportCrons>): Date | undefined {
  const jst = new Date(now.getTime() + 9 * HOUR);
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
  const due = new Date(jst.setUTCHours(hour - 9, minute, 0, 0));
  if (due < now) return due;
}

export async function recoverGmailImport(
  scheduleId: string, due: Date, active: () => boolean, enqueue: () => void
): Promise<void> {
  try {
    const where = { scheduleId, startedAt: { gte: due } };
    const rows = await prisma.csvImportHistory.findMany({
      where, select: { status: true, startedAt: true }, orderBy: { startedAt: 'desc' }
    });
    if (!active() || rows.some(row => row.status === 'COMPLETED')) return;
    // A recently started run can still belong to the outgoing leader. Recheck after the watchdog window.
    if (rows.length >= 2) logger.warn({ scheduleId, due }, '[CsvImportScheduler] Gmail startup retry limit reached');
    const processing = rows.find(row => row.status === 'PROCESSING');
    const delay = processing ? processing.startedAt.getTime() + HOUR + 1 - Date.now() : 0;
    if (delay > 0) {
      setTimeout(() => {
        if (active()) void recoverGmailImport(scheduleId, due, active, enqueue);
      }, delay).unref();
      return;
    }
    if (rows.length < 2) {
      enqueue();
      return;
    }
    if (processing) {
      await prisma.csvImportHistory.updateMany({
        where: { scheduleId, status: 'PROCESSING', startedAt: { gte: due, lt: new Date(Date.now() - HOUR) } },
        data: { status: 'FAILED', errorMessage: GMAIL_RECOVERY_STOPPED, completedAt: new Date() }
      });
    }
  } catch (err) {
    logger.warn({ err, scheduleId }, '[CsvImportScheduler] Gmail startup recovery failed');
  }
}
