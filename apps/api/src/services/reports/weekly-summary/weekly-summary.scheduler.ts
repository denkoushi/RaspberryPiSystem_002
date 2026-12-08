import { env } from '../../../config/env.js';
import { CronBatchJob } from '../../../lib/cron-batch-job.js';
import {
  isWeeklySummaryEnabled, logWeeklySummaryError, recoverWeeklySummaryDeliveries, runWeeklySummary,
} from './weekly-summary-delivery.js';

const weekly = new CronBatchJob({
  enabled: isWeeklySummaryEnabled,
  cron: () => env.WEEKLY_SUMMARY_CRON,
  run: runWeeklySummary,
  onDone: () => {},
  timeoutMs: 10 * 60_000,
  onError: (error) => logWeeklySummaryError('[WeeklySummary] 定期送信を完了できませんでした', error),
});
const recovery = new CronBatchJob({
  enabled: isWeeklySummaryEnabled,
  cron: () => '* * * * *',
  run: recoverWeeklySummaryDeliveries,
  onDone: () => {},
  timeoutMs: 12 * 60_000,
  onError: (error) => logWeeklySummaryError('[WeeklySummary] 送信記録の回復処理を完了できませんでした', error),
});

export const weeklySummaryScheduler = {
  start() {
    weekly.start();
    recovery.start();
  },
  async stop() {
    await Promise.all([weekly.stop(), recovery.stop()]);
  },
};
